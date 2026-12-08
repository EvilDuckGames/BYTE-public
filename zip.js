'use strict';
// A small, strict ZIP reader for game uploads. No dependencies.
// It validates the whole archive from its central directory BEFORE anything is
// written, and refuses anything unusual rather than trying to cope with it:
// encryption, ZIP64, multi-disk archives, symlinks, absolute or ".." paths,
// duplicate names, overlapping entries (zip bombs), too many files, too much
// data, or sizes that do not match what the archive claims.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

class ZipError extends Error { constructor(m) { super(m); this.status = 400; } }

const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(buf) { if (zlib.crc32) return zlib.crc32(buf) >>> 0; let c = 0xffffffff; for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i;
// One safe relative path, with forward slashes, or an error.
function safeName(raw) {
  if (!raw || raw.length > 400) throw new ZipError('A file name in the archive is empty or too long');
  if (/[\0-\x1f\x7f]/.test(raw)) throw new ZipError('A file name in the archive contains control characters');
  const name = raw.replace(/\\/g, '/');
  if (name.startsWith('/') || /^[a-zA-Z]:/.test(name)) throw new ZipError(`Absolute path in archive: ${raw.slice(0, 80)}`);
  const parts = name.split('/').filter((p, i, a) => p !== '' || i === a.length - 1);
  for (const p of parts) {
    if (p === '') continue;                                  // trailing slash of a folder
    if (p === '.' || p === '..') throw new ZipError(`Path steps outside the archive: ${raw.slice(0, 80)}`);
    if (p.length > 200 || /[<>:"|?*]/.test(p) || /[. ]$/.test(p) || RESERVED.test(p)) throw new ZipError(`Unsafe file name: ${raw.slice(0, 80)}`);
  }
  if (parts.filter(Boolean).length > 24) throw new ZipError('Folders in the archive are nested too deeply');
  return parts.join('/');
}

// Reads and checks the central directory. Returns the files to extract.
function inspect(fd, size, limits) {
  if (size < 22) throw new ZipError('That is not a ZIP archive');
  const tailLen = Math.min(size, 65557);
  const tail = Buffer.alloc(tailLen);
  fs.readSync(fd, tail, 0, tailLen, size - tailLen);
  let e = -1;
  for (let i = tailLen - 22; i >= 0; i--) if (tail.readUInt32LE(i) === 0x06054b50 && i + 22 + tail.readUInt16LE(i + 20) === tailLen) { e = i; break; }
  if (e < 0) throw new ZipError('That is not a ZIP archive (or it is damaged)');
  const disk = tail.readUInt16LE(e + 4), cdDisk = tail.readUInt16LE(e + 6), here = tail.readUInt16LE(e + 8), total = tail.readUInt16LE(e + 10);
  const cdSize = tail.readUInt32LE(e + 12), cdOff = tail.readUInt32LE(e + 16);
  if (disk || cdDisk || here !== total) throw new ZipError('Multi-part archives are not supported');
  if (total === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff) throw new ZipError('ZIP64 archives are not supported (too large)');
  if (total > limits.maxFiles) throw new ZipError(`Too many files in the archive (limit ${limits.maxFiles})`);
  const eocdPos = size - tailLen + e;
  if (cdOff + cdSize > eocdPos || cdSize > 32 * 1024 * 1024) throw new ZipError('The archive is damaged');
  const cd = Buffer.alloc(cdSize);
  fs.readSync(fd, cd, 0, cdSize, cdOff);

  const files = [], seen = new Set(), dirs = new Set(), spans = [];
  let p = 0, totalOut = 0, totalIn = 0;
  for (let i = 0; i < total; i++) {
    if (p + 46 > cdSize || cd.readUInt32LE(p) !== 0x02014b50) throw new ZipError('The archive is damaged');
    const madeBy = cd.readUInt16LE(p + 4) >> 8, flags = cd.readUInt16LE(p + 8), method = cd.readUInt16LE(p + 10);
    const crc = cd.readUInt32LE(p + 16), csize = cd.readUInt32LE(p + 20), usize = cd.readUInt32LE(p + 24);
    const nlen = cd.readUInt16LE(p + 28), xlen = cd.readUInt16LE(p + 30), clen = cd.readUInt16LE(p + 32);
    const ext = cd.readUInt32LE(p + 38), off = cd.readUInt32LE(p + 42);
    if (p + 46 + nlen + xlen + clen > cdSize) throw new ZipError('The archive is damaged');
    const rawName = cd.subarray(p + 46, p + 46 + nlen).toString(flags & 0x800 ? 'utf8' : 'latin1');
    p += 46 + nlen + xlen + clen;
    if (flags & 0x1 || flags & 0x40) throw new ZipError('Password-protected archives are not supported');
    if (csize === 0xffffffff || usize === 0xffffffff || off === 0xffffffff) throw new ZipError('ZIP64 archives are not supported (too large)');
    const name = safeName(rawName);
    const isDir = name.endsWith('/') || (madeBy === 0 && ext & 0x10 && usize === 0);
    const mode = madeBy === 3 ? ext >>> 16 : 0;
    // Some tools record permissions without a file type (type bits 0): that is an ordinary file.
    const type = mode & 0xf000;
    if (type && type !== 0x8000 && type !== 0x4000) throw new ZipError(`Links and special files are not allowed: ${name}`);
    // Files added by macOS / Windows that are never part of a game.
    if (/^__MACOSX\//.test(name) || /(^|\/)(\.DS_Store|Thumbs\.db|desktop\.ini)$/i.test(name)) continue;
    if (isDir) continue;
    if (method !== 0 && method !== 8) throw new ZipError(`Unsupported compression in archive: ${name}`);
    if (method === 0 && csize !== usize) throw new ZipError('The archive is damaged');
    const key = name.toLowerCase();
    if (seen.has(key)) throw new ZipError(`The archive contains the same file twice: ${name}`);
    seen.add(key);
    for (let d = path.posix.dirname(key); d !== '.'; d = path.posix.dirname(d)) dirs.add(d);
    if (usize > limits.maxFileBytes) throw new ZipError(`A file in the archive is too large: ${name}`);
    totalOut += usize; totalIn += csize;
    if (totalOut > limits.maxTotalBytes) throw new ZipError('The archive is too large once unpacked');
    if (off + 30 + csize > cdOff) throw new ZipError('The archive is damaged');
    files.push({ name, method, crc, csize, usize, off });
    spans.push([off, csize]);
  }
  for (const k of seen) if (dirs.has(k)) throw new ZipError('The archive uses the same name for a file and a folder');
  if (!files.length) throw new ZipError('The archive is empty');
  // A real archive compresses a game maybe 20:1. Far more than that is a bomb.
  if (totalOut > 50 * 1024 * 1024 && totalOut > Math.max(totalIn, 1) * limits.maxRatio) throw new ZipError('The archive unpacks to an unreasonable size');
  // Entries must not share bytes (the classic way to hide a bomb in a small file).
  spans.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < spans.length; i++) if (spans[i][0] < spans[i - 1][0] + 30 + spans[i - 1][1]) throw new ZipError('The archive is damaged (entries overlap)');
  return { files, totalBytes: totalOut };
}

function readEntry(fd, f) {
  const lh = Buffer.alloc(30);
  fs.readSync(fd, lh, 0, 30, f.off);
  if (lh.readUInt32LE(0) !== 0x04034b50) throw new ZipError('The archive is damaged');
  const start = f.off + 30 + lh.readUInt16LE(26) + lh.readUInt16LE(28);
  const raw = Buffer.alloc(f.csize);
  if (f.csize && fs.readSync(fd, raw, 0, f.csize, start) !== f.csize) throw new ZipError('The archive is damaged');
  let out = raw;
  if (f.method === 8) {
    // maxOutputLength: never produce more than the archive promised.
    try { out = zlib.inflateRawSync(raw, { maxOutputLength: Math.max(f.usize, 1) }); }
    catch { throw new ZipError(`Could not unpack ${f.name} (damaged, or larger than the archive says)`); }
  }
  if (out.length !== f.usize || crc32(out) !== f.crc) throw new ZipError(`Could not unpack ${f.name} (it does not match its checksum)`);
  return out;
}

// Validates, then extracts into destDir (which must not exist yet or be empty).
// Returns [{ name, bytes }]. Every write is checked to land inside destDir.
function extract(zipFile, destDir, limits) {
  const fd = fs.openSync(zipFile, 'r');
  try {
    const { files } = inspect(fd, fs.fstatSync(fd).size, limits);
    const root = path.resolve(destDir);
    fs.mkdirSync(root, { recursive: true });
    const out = [];
    for (const f of files) {
      const target = path.resolve(root, f.name);
      if (target !== root && !target.startsWith(root + path.sep)) throw new ZipError(`Path steps outside the archive: ${f.name}`);
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, readEntry(fd, f), { flag: 'wx', mode: 0o644 });
      out.push({ name: f.name, bytes: f.usize });
    }
    return out;
  } finally { fs.closeSync(fd); }
}

function list(zipFile, limits) {
  const fd = fs.openSync(zipFile, 'r');
  try { return inspect(fd, fs.fstatSync(fd).size, limits); } finally { fs.closeSync(fd); }
}

module.exports = { extract, list, safeName, crc32, ZipError };
