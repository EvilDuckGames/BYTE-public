'use strict';
// BYTE Games: storage, uploads, the owner API and the isolated game file server.
//
// Three separate web origins are involved (see README "Games"):
//   main   (PORT)        the BYTE UI. Read-only games API: list, thumbnails, play tickets, downloads.
//   admin  (ADMIN_PORT)  the owner dashboard and every write. Bearer token, never a cookie,
//                        because proxied sites share the main origin and its cookies.
//   games  (GAMES_PORT)  the uploaded game files. Its own origin, so a game cannot reach
//                        BYTE's storage or the dashboard.
// Game files are only served for a signed, expiring ticket in the address.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zip = require('./zip.js');

const MB = 1024 * 1024;
const num = (v, d) => (Number.isFinite(+v) && +v > 0 ? +v : d);

const TYPES = {
  html: 'text/html; charset=utf-8', htm: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8', json: 'application/json', map: 'application/json', wasm: 'application/wasm', txt: 'text/plain; charset=utf-8',
  xml: 'application/xml', csv: 'text/csv; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg',
  gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', ico: 'image/x-icon', bmp: 'image/bmp', mp3: 'audio/mpeg', ogg: 'audio/ogg',
  oga: 'audio/ogg', opus: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', mid: 'audio/midi',
  mp4: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg', ttf: 'font/ttf', otf: 'font/otf', woff: 'font/woff', woff2: 'font/woff2',
  glb: 'model/gltf-binary', gltf: 'model/gltf+json', webmanifest: 'application/manifest+json',
};
const THUMB_TYPES = [['png', 'image/png', b => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))],
  ['jpg', 'image/jpeg', b => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff],
  ['webp', 'image/webp', b => b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP'],
  ['gif', 'image/gif', b => /^GIF8[79]a$/.test(b.subarray(0, 6).toString('latin1'))]];

const httpError = (status, message) => Object.assign(new Error(message), { status });
const b64u = buf => buf.toString('base64url');
const json = (res, status, body, extra = {}) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra }); res.end(JSON.stringify(body)); };

// ---------------------------------------------------------------- analysis
// Is a single HTML file complete on its own? Used to decide whether it may be
// offered as a download. Answers 'yes', 'no' (it names other files or sites) or
// 'unsure' (it contains code that could load something; a person has to check).
const LOCAL_REF = /^(?:#|data:|blob:|javascript:|about:|mailto:|tel:)/i;
const isLocalRef = v => { const t = String(v == null ? '' : v).trim(); return !t || LOCAL_REF.test(t); };
const H_TOKEN = /<!--[\s\S]*?-->|<(script|style)\b((?:"[^"]*"|'[^']*'|[^>"'])*)>([\s\S]*?)<\/\1\s*>|<([a-zA-Z][^\s>\/]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;
const H_ATTR = /([^\s"'=<>\/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
const COSMETIC_REL = /\b(icon|apple-touch-icon|canonical|alternate|author|license|manifest|me|help)\b/i;
function attrsOf(text) { const o = {}; for (const m of text.matchAll(H_ATTR)) o[m[1].toLowerCase()] = (m[2] ?? m[3] ?? m[4] ?? '').replace(/&amp;/g, '&'); return o; }
function cssRefs(css) {
  const out = [];
  for (const m of css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]*))\s*\)/gi)) out.push(m[1] ?? m[2] ?? m[3]);
  for (const m of css.matchAll(/@import\s+(?:"([^"]+)"|'([^']+)')/gi)) out.push(m[1] ?? m[2]);
  return out.filter(v => !isLocalRef(v));
}
function analyzeHtml(text) {
  const no = new Set(), unsure = new Set();
  const short = v => String(v).trim().slice(0, 70);
  for (const m of text.matchAll(H_TOKEN)) {
    const [, block, battrs, body, tag, attrs] = m;
    if (block) {
      const a = attrsOf(battrs), b = block.toLowerCase();
      if (b === 'style') { for (const r of cssRefs(body)) no.add(`Stylesheet loads ${short(r)}`); continue; }
      if (a.src !== undefined && !isLocalRef(a.src)) { no.add(`Script file ${short(a.src)}`); continue; }
      const type = (a.type || '').toLowerCase();
      if (type === 'importmap') { if (/"[^"]*"\s*:\s*"(?!data:|blob:)[^"]+"/.test(body)) no.add('Import map points at other files'); continue; }
      if (type && !/javascript|ecmascript|module|babel|jsx/.test(type)) continue;       // data, shaders, templates
      const js = body;
      for (const x of js.matchAll(/\bimport\s*(?:[\w${},*\s]+\s*from\s*)?["']([^"']+)["']/g)) if (!isLocalRef(x[1])) no.add(`Script imports ${short(x[1])}`);
      for (const x of js.matchAll(/\bimportScripts\s*\(\s*["']([^"']+)["']/g)) if (!isLocalRef(x[1])) no.add(`Script loads ${short(x[1])}`);
      for (const x of js.matchAll(/\.(?:src|href)\s*=\s*["']([^"']+)["']/g)) if (!isLocalRef(x[1])) unsure.add(`Script sets an address: ${short(x[1])}`);
      for (const x of js.matchAll(/\bfetch\s*\(\s*(["'`]?)([^,)]{0,40})/g)) if (!(x[1] && /^(data:|blob:)/i.test(x[2]))) { unsure.add('Uses fetch()'); break; }
      if (/\bXMLHttpRequest\b/.test(js)) unsure.add('Uses XMLHttpRequest');
      if (/\bnew\s+WebSocket\b|\bEventSource\s*\(|\bsendBeacon\s*\(/.test(js)) unsure.add('Opens a network connection');
      if (/\bimport\s*\(/.test(js)) unsure.add('Loads code with import()');
      if (/\bnew\s+(?:Shared)?Worker\s*\(\s*(?!(?:window\.)?URL\.createObjectURL)/.test(js)) unsure.add('Starts a worker');
      const sites = new Set();
      for (const x of js.matchAll(/["'`](https?:)?\/\/([a-z0-9.-]+\.[a-z]{2,})[/"'`?:#]/gi)) if (!/(^|\.)w3\.org$/i.test(x[2])) sites.add(x[2].toLowerCase());
      if (sites.size) unsure.add(`Mentions other sites: ${[...sites].slice(0, 4).join(', ')}`);
      continue;
    }
    if (!tag) continue;
    const t = tag.toLowerCase(), a = attrsOf(attrs);
    if (t === 'a' || t === 'area') {
      if (a.href !== undefined && !isLocalRef(a.href) && !/^(https?:)?\/\//i.test(a.href.trim())) no.add(`Links to another file: ${short(a.href)}`);
      continue;
    }
    if (t === 'base') continue;
    if (t === 'link') {
      if (a.href !== undefined && !isLocalRef(a.href) && !(COSMETIC_REL.test(a.rel || '') && !/stylesheet|preload|modulepreload/i.test(a.rel || ''))) no.add(`Loads ${short(a.href)}`);
      continue;
    }
    if (t === 'meta') { if (/refresh/i.test(a['http-equiv'] || '') && /url\s*=/i.test(a.content || '')) no.add('Redirects to another page'); continue; }
    for (const k of ['src', 'poster', 'background', 'xlink:href']) if (a[k] !== undefined && !isLocalRef(a[k])) no.add(`Loads ${short(a[k])}`);
    if (t === 'object' && a.data !== undefined && !isLocalRef(a.data)) no.add(`Loads ${short(a.data)}`);
    if ((t === 'use' || t === 'image' || t === 'feimage') && a.href !== undefined && !isLocalRef(a.href)) no.add(`Loads ${short(a.href)}`);
    for (const k of ['srcset', 'imagesrcset']) if (a[k]) for (const part of a[k].split(',')) { const u = part.trim().split(/\s+/)[0]; if (u && !isLocalRef(u) && !/^data:/i.test(part.trim())) no.add(`Loads ${short(u)}`); }
    if (a.style) for (const r of cssRefs(a.style)) no.add(`Loads ${short(r)}`);
  }
  const reasons = [...no, ...unsure].slice(0, 12);
  return { selfContained: no.size ? 'no' : unsure.size ? 'unsure' : 'yes', reasons };
}

// ------------------------------------------------------------------- create
function createGames(opts) {
  const DATA = path.resolve(opts.dataDir);
  const GDIR = path.join(DATA, 'games'), TMP = path.join(DATA, 'tmp'), INDEX = path.join(GDIR, 'index.json'), OWNER = path.join(DATA, 'owner.json');
  const PUB = opts.publicDir;
  const env = opts.env || process.env;
  const LIMITS = {
    upload: num(env.GAME_MAX_UPLOAD_MB, 512) * MB,
    thumb: 5 * MB,
    library: num(env.GAMES_MAX_TOTAL_GB, 50) * 1024 * MB,
    zip: { maxFiles: 20000, maxFileBytes: 1024 * MB, maxTotalBytes: num(env.GAME_MAX_UNPACKED_MB, 2048) * MB, maxRatio: 200 },
  };
  const KEY = crypto.randomBytes(32);                    // signs play tickets; new on every start
  let games = [];
  let saveTimer = null;
  const adminExtra = [];

  fs.mkdirSync(GDIR, { recursive: true, mode: 0o700 });
  fs.rmSync(TMP, { recursive: true, force: true });       // unfinished uploads from a previous run
  fs.mkdirSync(TMP, { recursive: true, mode: 0o700 });
  try { const v = JSON.parse(fs.readFileSync(INDEX, 'utf8')); if (Array.isArray(v.games)) games = v.games; } catch (e) { if (e.code !== 'ENOENT') { fs.copyFileSync(INDEX, INDEX + '.damaged-' + Date.now()); console.error('BYTE games: index.json could not be read; kept a copy and started empty.'); } }
  // Leftovers from an interrupted "replace files".
  for (const g of games) for (const d of ['original.new', 'files.new', 'original.old', 'files.old']) fs.rmSync(path.join(GDIR, g.id, d), { recursive: true, force: true });

  function saveNow() {
    clearTimeout(saveTimer); saveTimer = null;
    const tmp = INDEX + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ version: 1, games }, null, 1), { mode: 0o600 });
    fs.renameSync(tmp, INDEX);
  }
  const saveSoon = () => { if (!saveTimer) saveTimer = setTimeout(() => { try { saveNow(); } catch {} }, 4000).unref(); };
  const find = id => games.find(g => g.id === id);
  const dirOf = g => path.join(GDIR, g.id);
  const rootOf = g => path.join(dirOf(g), g.kind === 'html' ? 'original' : 'files');
  const sorted = list => [...list].sort((a, b) => a.order - b.order || a.added - b.added);
  const downloadable = g => g.published && g.kind === 'html' && (g.analysis.selfContained === 'yes' || (g.analysis.selfContained === 'unsure' && g.downloadConfirmed === true));
  function note(g, type, detail) {                       // "View game errors"
    g.errors = g.errors || [];
    const hit = g.errors.find(e => e.type === type && e.detail === detail);
    if (hit) { hit.count++; hit.at = Date.now(); } else g.errors.unshift({ type, detail: String(detail).slice(0, 300), at: Date.now(), count: 1 });
    g.errors.length = Math.min(g.errors.length, 40);
    saveSoon();
  }

  // ---------------------------------------------------------------- tickets
  const sign = (id, body) => b64u(crypto.createHmac('sha256', KEY).update(id + '\n' + body).digest().subarray(0, 18));
  function ticket(g, flags) {
    const slot = 6 * 3600 * 1000;                         // same address for a few hours, so the browser can cache
    const exp = (Math.floor(Date.now() / slot) + 2) * slot;
    const body = `${g.rev}.${exp.toString(36)}.${flags || 'p'}`;
    return `${body}.${sign(g.id, body)}`;
  }
  function readTicket(id, t) {
    const m = /^(\d+)\.([a-z0-9]+)\.([a-z]+)\.([A-Za-z0-9_-]+)$/.exec(t);
    if (!m) return null;
    const body = `${m[1]}.${m[2]}.${m[3]}`, want = Buffer.from(sign(id, body)), got = Buffer.from(m[4]);
    if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return null;
    if (parseInt(m[2], 36) < Date.now()) return null;
    return { rev: +m[1], flags: m[3] };
  }
  const playPath = (g, flags) => `/g/${g.id}/${ticket(g, flags)}/${g.entry.split('/').map(encodeURIComponent).join('/')}`;

  // ----------------------------------------------------------------- files
  function sendFile(req, res, file, headers) {
    let st;
    try { st = fs.statSync(file); } catch { res.writeHead(404, { 'cache-control': 'no-store' }); return res.end(); }
    const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
    const h = { 'accept-ranges': 'bytes', etag, ...headers };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, h); return res.end(); }
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (m && (m[1] || m[2])) {
      const start = m[1] ? +m[1] : Math.max(0, st.size - +m[2]);
      const end = m[1] && m[2] ? Math.min(+m[2], st.size - 1) : st.size - 1;
      if (start > end || start >= st.size) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, { ...h, 'content-range': `bytes ${start}-${end}/${st.size}`, 'content-length': end - start + 1 });
      return req.method === 'HEAD' ? res.end() : fs.createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { ...h, 'content-length': st.size });
    return req.method === 'HEAD' ? res.end() : fs.createReadStream(file).pipe(res);
  }
  function typeOf(name) {
    let n = name.toLowerCase(), enc = null;
    if (n.endsWith('.gz')) { enc = 'gzip'; n = n.slice(0, -3); } else if (n.endsWith('.br')) { enc = 'br'; n = n.slice(0, -3); }
    return { type: TYPES[n.slice(n.lastIndexOf('.') + 1)] || 'application/octet-stream', enc };
  }
  const SANDBOX = 'sandbox allow-scripts allow-pointer-lock allow-forms allow-modals allow-orientation-lock';
  const OFFLINE = "default-src data: blob: 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'";
  // GAMES_WISP: a wisp server (wss://...) that carries what games ask of other servers
  // (fetch, XMLHttpRequest, WebSocket), instead of the visitor's own connection. Empty = direct, as before.
  const WISP = (() => {
    try { const u = new URL(String(opts.wisp ?? env.GAMES_WISP ?? '').trim()); if (!/^wss?:$/.test(u.protocol) || u.username || u.search || u.hash) return ''; if (!u.pathname.endsWith('/')) u.pathname += '/'; return u.href; } catch { return ''; }
  })();
  let NET = null;                                         // the transport games use for that (libcurl.js over wisp)
  if (WISP) { try { NET = path.join(path.dirname(require.resolve('@mercuryworkshop/libcurl-transport')), 'index.mjs'); if (!fs.existsSync(NET)) NET = null; } catch { NET = null; } }
  const SHIM = `<script src="/__byte/game-api.js"${WISP && NET ? ` data-wisp="${WISP.replace(/&/g, '&amp;').replace(/"/g, '&quot;')}"` : ''}></script>`;
  const SHARED = { 'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin', 'x-content-type-options': 'nosniff' };

  // GET /g/<id>/<ticket>/<path>. `shared` = served from the main origin (no games
  // port available): the page is then forced into a sandbox with no origin of its own.
  // Each game gets its own address where the setup allows it (a *.localhost name
  // on this machine, or a wildcard GAMES_ORIGIN), so games cannot read each
  // other's saved data. Otherwise they share the one games address.
  const hostOnly = h => String(h || '').toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
  const isLocal = h => h === 'localhost' || h === '127.0.0.1' || h === '::1' || h.endsWith('.localhost');
  function originFor(id, info, reqHost) {
    if (info.gamesOrigin) return info.gamesOrigin.replace('*', id);
    if (!info.gamesPort) return null;
    const h = hostOnly(reqHost);
    return isLocal(h) ? `http://${id}.localhost:${info.gamesPort}` : `http://${String(reqHost).replace(/:\d+$/, '')}:${info.gamesPort}`;
  }
  function hostFits(id, req) {
    const h = hostOnly(req.headers.host), wild = opts.gamesOrigin && opts.gamesOrigin.includes('*');
    if (wild) return h === hostOnly(new URL(opts.gamesOrigin.replace('*', id)).host);
    if (opts.gamesOrigin) return true;
    return isLocal(h) ? h === `${id}.localhost` : true;
  }
  function serveGame(req, res, pathname, shared) {
    if (pathname === '/__byte/game-api.js') {
      res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-cache', ...SHARED });
      return res.end(fs.readFileSync(path.join(PUB, 'game-api.js')));
    }
    if (pathname === '/__byte/game-net.mjs') {
      if (!NET) { res.writeHead(404, { 'cache-control': 'no-store', ...SHARED }); return res.end(); }
      return sendFile(req, res, NET, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'public, max-age=3600', ...SHARED });
    }
    const m = /^\/g\/([a-z0-9-]{3,64})\/([A-Za-z0-9_.-]{10,120})\/(.*)$/.exec(pathname);
    const g = m && find(m[1]);
    const t = g && readTicket(g.id, m[2]);
    const deny = code => { res.writeHead(code, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*' }); res.end(code === 404 ? 'Not found' : 'This game link has expired. Open the game again from the library.'); };
    if (!g || !t || t.rev !== g.rev) return deny(g ? 410 : 404);
    if (!shared && !hostFits(g.id, req)) return deny(404);          // a game is only served on its own address
    const draftOk = t.flags.includes('d'), offline = t.flags.includes('o');
    if (!g.published && !draftOk) return deny(404);
    if (m[3] === '__csp' && req.method === 'POST') {
      let body = '';
      req.on('data', c => { if (body.length < 8192) body += c; });
      req.on('end', () => {
        try {
          const r = JSON.parse(body)['csp-report'] || {};
          const what = String(r['blocked-uri'] || 'unknown').slice(0, 200);
          if (offline && g.offlineCheck && g.offlineCheck.rev === g.rev && !g.offlineCheck.blocked.includes(what) && g.offlineCheck.blocked.length < 30) { g.offlineCheck.blocked.push(what); saveSoon(); }
        } catch {}
        res.writeHead(204, { 'access-control-allow-origin': '*' }); res.end();
      });
      return;
    }
    if (req.method === 'OPTIONS') { res.writeHead(204, { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-max-age': '600' }); return res.end(); }
    if (req.method !== 'GET' && req.method !== 'HEAD') return deny(404);
    let rel;
    try { rel = decodeURIComponent(m[3]); } catch { return deny(404); }
    if (rel.includes('\0') || rel.includes('\\')) return deny(404);
    if (rel === '' || rel.endsWith('/')) rel += 'index.html';
    const root = rootOf(g), file = path.resolve(root, rel);
    let st = null;
    if (file.startsWith(root + path.sep)) { try { st = fs.lstatSync(file); } catch {} }
    if (!st || !st.isFile()) {
      if (!/(^|\/)favicon\.ico$|\.map$/i.test(rel)) note(g, 'missing', rel);
      return deny(404);
    }
    const { type, enc } = typeOf(rel);
    const h = { 'content-type': type, 'x-content-type-options': 'nosniff', 'cache-control': 'private, no-cache', 'referrer-policy': 'no-referrer',
      'access-control-allow-origin': '*', 'cross-origin-resource-policy': 'cross-origin', 'x-robots-tag': 'noindex' };
    if (enc) h['content-encoding'] = enc;
    if (!/^text\/html/.test(type)) return sendFile(req, res, file, h);
    const csp = [];
    if (shared) csp.push(SANDBOX);
    if (offline) csp.push(OFFLINE, `report-uri /g/${g.id}/${m[2]}/__csp`);
    if (csp.length) h['content-security-policy'] = csp.join('; ');
    h['cache-control'] = 'no-cache';
    if (offline) {
      if (!g.offlineCheck || g.offlineCheck.rev !== g.rev) { g.offlineCheck = { rev: g.rev, at: Date.now(), blocked: [] }; saveSoon(); }
      return sendFile(req, res, file, h);                 // exactly the uploaded file, nothing added
    }
    // The player's helper script goes in front of the page (only in what is
    // served for playing; the stored file is never changed).
    let html = fs.readFileSync(file);
    const head = html.subarray(0, 512).toString('latin1'), dt = /^\s*(?:\xef\xbb\xbf)?\s*<!doctype[^>]*>/i.exec(head);
    const at = dt ? dt[0].length : 0;
    html = Buffer.concat([html.subarray(0, at), Buffer.from(SHIM), html.subarray(at)]);
    res.writeHead(200, { ...h, 'content-length': html.length });
    return req.method === 'HEAD' ? res.end() : res.end(html);
  }

  // ---------------------------------------------------------------- uploads
  function receive(req, limit) {                          // request body -> a temp file, with a hard size limit
    return new Promise((ok, bad) => {
      const declared = +req.headers['content-length'];
      if (declared > limit) { req.resume(); return bad(httpError(413, `That file is too large (limit ${Math.round(limit / MB)} MB)`)); }
      const file = path.join(TMP, crypto.randomBytes(12).toString('hex') + '.upload');
      const out = fs.createWriteStream(file, { flags: 'wx', mode: 0o600 });
      const hash = crypto.createHash('sha256');
      let n = 0, done = false;
      const stop = e => { if (done) return; done = true; req.unpipe(out); req.resume(); out.once('close', () => { fs.rmSync(file, { force: true }); bad(e); }); out.destroy(); };
      req.on('data', c => { n += c.length; if (n > limit) stop(httpError(413, `That file is too large (limit ${Math.round(limit / MB)} MB)`)); else hash.update(c); });
      req.on('aborted', () => stop(httpError(400, 'The upload was interrupted')));
      req.on('error', stop); out.on('error', stop);
      out.on('finish', () => { if (!done) { done = true; ok({ file, bytes: n, sha256: hash.digest('hex') }); } });
      req.pipe(out);
    });
  }
  const dirBytes = dir => { let n = 0; try { for (const e of fs.readdirSync(dir, { withFileTypes: true, recursive: true })) if (e.isFile()) n += fs.statSync(path.join(e.parentPath || e.path, e.name)).size; } catch {} return n; };
  const cleanName = name => path.basename(String(name || '').replace(/\\/g, '/')).replace(/[\0-\x1f\x7f<>:"|?*]/g, '').replace(/^\.+/, '').slice(0, 120);
  function pickEntry(htmlFiles, keep) {
    if (keep && htmlFiles.includes(keep)) return { entry: keep, sure: true };
    if (htmlFiles.length === 1) return { entry: htmlFiles[0], sure: true };
    const depth = f => f.split('/').length;
    const idx = htmlFiles.filter(f => /(^|\/)index\.html?$/i.test(f)).sort((a, b) => depth(a) - depth(b));
    if (idx.length && (idx.length === 1 || depth(idx[0]) < depth(idx[1]))) return { entry: idx[0], sure: true };
    return { entry: null, sure: false };
  }
  // Unpack / check an upload into <dir>/original(.new) and <dir>/files(.new). Returns the facts about it.
  function ingest(up, filename, dir, suffix, keepEntry) {
    const name = cleanName(filename);
    const ext = name.toLowerCase().split('.').pop();
    const head = Buffer.alloc(4096), fd = fs.openSync(up.file, 'r');
    const got = fs.readSync(fd, head, 0, 4096, 0); fs.closeSync(fd);
    const isZip = got >= 4 && head.readUInt32LE(0) === 0x04034b50;
    if (!name || !['html', 'htm', 'zip'].includes(ext)) throw httpError(400, 'Upload one .html file or one .zip archive');
    if (ext === 'zip' && !isZip) throw httpError(400, 'That file is not a ZIP archive');
    if (ext !== 'zip' && (isZip || head.subarray(0, got).includes(0))) throw httpError(400, 'That file is not an HTML page');
    const orig = path.join(dir, 'original' + suffix), files = path.join(dir, 'files' + suffix);
    fs.rmSync(orig, { recursive: true, force: true }); fs.rmSync(files, { recursive: true, force: true });
    const info = { originalName: name, originalBytes: up.bytes, originalSha256: up.sha256 };
    try {
      if (ext === 'zip') {
        const list = zip.extract(up.file, files, LIMITS.zip);
        info.kind = 'zip';
        info.entries = list.map(f => f.name).filter(f => /\.html?$/i.test(f)).sort();
        info.fileCount = list.length;
        if (!info.entries.length) throw httpError(400, 'The archive has no HTML page to start the game from');
        Object.assign(info, pickEntry(info.entries, keepEntry));
        info.analysis = { selfContained: 'no', reasons: [] };
      } else {
        const text = fs.readFileSync(up.file, 'utf8');
        if (!/<[a-z!]/i.test(text)) throw httpError(400, 'That file is not an HTML page');
        info.kind = 'html'; info.entries = [name]; info.entry = name; info.sure = true; info.fileCount = 1;
        info.analysis = analyzeHtml(text);
      }
      fs.mkdirSync(orig, { recursive: true });
      fs.renameSync(up.file, path.join(orig, name));       // the upload itself, untouched
    } catch (e) {
      fs.rmSync(orig, { recursive: true, force: true }); fs.rmSync(files, { recursive: true, force: true });
      throw e;
    }
    return info;
  }
  const titleFrom = name => name.replace(/\.(html?|zip)$/i, '').replace(/[-_.]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/\b[a-z]/g, c => c.toUpperCase()).slice(0, 80) || 'Untitled game';
  function newId(title) {
    const slug = title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 36) || 'game';
    let id; do { id = `${slug}-${crypto.randomBytes(3).toString('hex')}`; } while (find(id));
    return id;
  }
  const libraryBytes = () => games.reduce((n, g) => n + (g.bytes || 0), 0);

  // ---- game packs: one archive, one folder per game. The folder name is the
  // title; a picture in the folder becomes the thumbnail; a source note
  // (source.txt, a .url shortcut, ...) is kept with the game for the owner.
  const SOURCE_FILE = /^(sources?|link|url|from|credits?|origin|website)\.(txt|url|md)$/i, IMAGE_FILE = /\.(png|jpe?g|webp|gif)$/i;
  function groupTop(names) {
    const root = [], tops = new Map();
    for (const n of names) { const i = n.indexOf('/'); if (i < 0) root.push(n); else { const t = n.slice(0, i); if (!tops.has(t)) tops.set(t, []); tops.get(t).push(n.slice(i + 1)); } }
    return { root, tops };
  }
  // Is this archive a pack? Returns { prefix, folders } or null.
  function packLayout(names) {
    let g = groupTop(names), prefix = '';
    if (!g.root.length && g.tops.size === 1) {            // everything inside one outer folder
      const [outer, rest] = [...g.tops][0], inner = groupTop(rest);
      if (!inner.root.length && inner.tops.size) { g = inner; prefix = outer + '/'; }
    }
    if (g.root.some(n => /\.html?$/i.test(n))) return null;                 // a game at the top: an ordinary game archive
    const withGame = [...g.tops].filter(([, f]) => f.some(n => /\.html?$/i.test(n)));
    const marked = withGame.some(([, f]) => f.some(n => !n.includes('/') && SOURCE_FILE.test(n)));
    if (withGame.length < 2 && !(withGame.length === 1 && marked)) return null;
    return { prefix, folders: [...g.tops.keys()] };
  }
  function importFolder(src, title, packName) {
    const here = fs.readdirSync(src, { withFileTypes: true }).filter(e => e.isFile()).map(e => e.name);
    let source = '';
    const sf = here.find(n => SOURCE_FILE.test(n)) || here.find(n => /\.url$/i.test(n));
    if (sf) {
      const raw = fs.readFileSync(path.join(src, sf)).subarray(0, 4096).toString('utf8'), m = /^URL=(.+)$/mi.exec(raw);
      source = text(m ? m[1] : raw, 2000).replace(/\s+/g, ' ').slice(0, 500);
      fs.rmSync(path.join(src, sf));
    }
    // The picture: a file named for the job, or the only picture in the folder.
    const base = n => n.replace(/\.[^.]+$/, '').toLowerCase(), imgs = here.filter(n => IMAGE_FILE.test(n));
    const names = ['thumb', 'thumbnail', 'cover', 'image', 'picture', 'icon', 'logo', 'screenshot', 'preview', 'banner', 'art', title.toLowerCase()];
    const img = imgs.find(n => names.includes(base(n))) || (imgs.length === 1 ? imgs[0] : null);
    let thumbFrom = null, thumbKind = null;
    if (img && fs.statSync(path.join(src, img)).size <= LIMITS.thumb) {
      const head = Buffer.alloc(16), fd = fs.openSync(path.join(src, img), 'r'); fs.readSync(fd, head, 0, 16, 0); fs.closeSync(fd);
      thumbKind = THUMB_TYPES.find(k => k[2](head));
      if (thumbKind) thumbFrom = path.join(src, img);
    }
    const id = newId(title), dir = path.join(GDIR, id);
    fs.mkdirSync(dir, { mode: 0o700 });
    try {
      let thumb = null;
      if (thumbFrom) {
        thumb = 'thumb.' + thumbKind[0];
        fs.copyFileSync(thumbFrom, path.join(dir, thumb));
        // Leave the picture with the game only if the game itself uses it.
        const used = here.filter(n => /\.(html?|js|css|json|webmanifest)$/i.test(n) && fs.statSync(path.join(src, n)).size < 5 * MB).some(n => fs.readFileSync(path.join(src, n), 'latin1').includes(img));
        if (!used) fs.rmSync(thumbFrom);
      }
      const all = fs.readdirSync(src, { withFileTypes: true, recursive: true }).filter(e => e.isFile()).map(e => path.relative(src, path.join(e.parentPath || e.path, e.name)).split(path.sep).join('/'));
      const entries = all.filter(f => /\.html?$/i.test(f)).sort();
      if (!entries.length) throw httpError(400, 'No HTML page to start the game from');
      const info = { entries, fileCount: all.length };
      if (all.length === 1 && !all[0].includes('/')) {      // one page and nothing else: a single-file game
        const name = cleanName(all[0]), buf = fs.readFileSync(path.join(src, all[0]));
        if (buf.includes(0) || !/<[a-z!]/i.test(buf.toString('utf8'))) throw httpError(400, 'Its page is not an HTML page');
        fs.mkdirSync(path.join(dir, 'original'));
        fs.renameSync(path.join(src, all[0]), path.join(dir, 'original', name));
        Object.assign(info, { kind: 'html', originalName: name, originalBytes: buf.length, originalSha256: crypto.createHash('sha256').update(buf).digest('hex'), entries: [name], entry: name, analysis: analyzeHtml(buf.toString('utf8')) });
      } else {
        fs.renameSync(src, path.join(dir, 'files'));
        Object.assign(info, { kind: 'zip', originalName: cleanName(packName), originalBytes: dirBytes(path.join(dir, 'files')), originalSha256: '', analysis: { selfContained: 'no', reasons: [] } }, pickEntry(entries, null));
      }
      const now = Date.now();
      const g = { id, title, description: '', category: '', tags: [], featured: false, published: false,
        order: games.reduce((n, x) => Math.max(n, x.order), 0) + 1, kind: info.kind, originalName: info.originalName,
        originalBytes: info.originalBytes, originalSha256: info.originalSha256, entry: info.entry || null, entries: info.entries,
        fileCount: info.fileCount, bytes: dirBytes(dir), thumb, thumbRev: thumb ? 1 : 0, rev: 1, analysis: info.analysis, downloadConfirmed: false,
        offlineCheck: null, width: 0, height: 0, added: now, updated: now, errors: [], source };
      games.push(g);
      return g;
    } catch (e) { fs.rmSync(dir, { recursive: true, force: true }); throw e; }
  }
  function importPack(up, filename, layout) {
    const tmp = path.join(TMP, crypto.randomBytes(12).toString('hex') + '.pack');
    const added = [], skipped = [];
    try {
      zip.extract(up.file, tmp, LIMITS.zip);
      for (const folder of layout.folders) {
        const title = text(folder.replace(/_/g, ' '), 80);
        try {
          if (!title) throw httpError(400, 'The folder has no usable name');
          if (games.some(x => x.title.toLowerCase() === title.toLowerCase())) throw httpError(409, 'A game with this name is already in the library');
          if (libraryBytes() >= LIMITS.library) throw httpError(507, 'The games library is full');
          added.push(importFolder(path.join(tmp, layout.prefix, folder), title, filename));
        } catch (e) {
          if (!e.status) console.error('pack', folder, e);
          skipped.push({ name: folder, reason: e.status ? e.message : 'Could not be read' });
        }
      }
      if (added.length) saveNow();
      return { added, skipped };
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  }

  async function upload(req, filename) {
    if (libraryBytes() >= LIMITS.library) throw httpError(507, 'The games library is full');
    const up = await receive(req, LIMITS.upload);
    if (/\.zip$/i.test(cleanName(filename))) {
      let layout = null;
      try { layout = packLayout(zip.list(up.file, LIMITS.zip).files.map(f => f.name)); } catch {}     // a bad archive is reported by the normal path below
      if (layout) { try { return { pack: importPack(up, filename, layout) }; } finally { fs.rmSync(up.file, { force: true }); } }
    }
    const title = titleFrom(cleanName(filename));
    const id = newId(title), dir = path.join(GDIR, id);
    try {
      fs.mkdirSync(dir, { mode: 0o700 });
      const info = ingest(up, filename, dir, '', null);
      const now = Date.now();
      const g = { id, title, description: '', category: '', tags: [], featured: false, published: false,
        order: games.reduce((n, x) => Math.max(n, x.order), 0) + 1, kind: info.kind, originalName: info.originalName,
        originalBytes: info.originalBytes, originalSha256: info.originalSha256, entry: info.entry, entries: info.entries,
        fileCount: info.fileCount, bytes: dirBytes(dir), thumb: null, rev: 1, analysis: info.analysis, downloadConfirmed: false,
        offlineCheck: null, width: 0, height: 0, added: now, updated: now, errors: [] };
      games.push(g); saveNow();
      return g;
    } catch (e) { fs.rmSync(dir, { recursive: true, force: true }); throw e; }
    finally { fs.rmSync(up.file, { force: true }); }
  }
  async function replaceFiles(g, req, filename) {
    const up = await receive(req, LIMITS.upload);
    const dir = dirOf(g);
    try {
      const info = ingest(up, filename, dir, '.new', g.entry);
      for (const d of ['original', 'files']) {
        fs.rmSync(path.join(dir, d + '.old'), { recursive: true, force: true });
        if (fs.existsSync(path.join(dir, d))) fs.renameSync(path.join(dir, d), path.join(dir, d + '.old'));
        if (fs.existsSync(path.join(dir, d + '.new'))) fs.renameSync(path.join(dir, d + '.new'), path.join(dir, d));
        fs.rmSync(path.join(dir, d + '.old'), { recursive: true, force: true });
      }
      Object.assign(g, { kind: info.kind, originalName: info.originalName, originalBytes: info.originalBytes, originalSha256: info.originalSha256,
        entry: info.entry, entries: info.entries, fileCount: info.fileCount, analysis: info.analysis, downloadConfirmed: false, offlineCheck: null,
        rev: g.rev + 1, updated: Date.now(), errors: [], bytes: dirBytes(dir) });
      if (!g.entry) g.published = false;                  // nothing to start from until the owner picks a page
      saveNow();
      return g;
    } finally { fs.rmSync(up.file, { force: true }); }
  }
  async function setThumb(g, req) {
    const up = await receive(req, LIMITS.thumb);
    try {
      const head = Buffer.alloc(16), fd = fs.openSync(up.file, 'r'); fs.readSync(fd, head, 0, 16, 0); fs.closeSync(fd);
      const kind = THUMB_TYPES.find(k => k[2](head));
      if (!kind) throw httpError(400, 'Thumbnails must be PNG, JPEG, WebP or GIF images');
      if (g.thumb) fs.rmSync(path.join(dirOf(g), g.thumb), { force: true });
      g.thumb = 'thumb.' + kind[0];
      fs.renameSync(up.file, path.join(dirOf(g), g.thumb));
      g.thumbRev = (g.thumbRev || 0) + 1; g.updated = Date.now(); g.bytes = dirBytes(dirOf(g));
      saveNow();
    } finally { fs.rmSync(up.file, { force: true }); }
  }
  function sendThumb(req, res, g, cache) {
    if (!g.thumb) { res.writeHead(404, { 'cache-control': 'no-store' }); return res.end(); }
    const kind = THUMB_TYPES.find(k => g.thumb.endsWith('.' + k[0]));
    return sendFile(req, res, path.join(dirOf(g), g.thumb), { 'content-type': kind[1], 'x-content-type-options': 'nosniff', 'cache-control': cache, 'content-disposition': 'inline' });
  }
  const text = (v, max) => String(v == null ? '' : v).replace(/[\0-\x08\x0b\x0c\x0e-\x1f]/g, '').trim().slice(0, max);
  function edit(g, b) {
    if ('title' in b) { const t = text(b.title, 80); if (!t) throw httpError(400, 'A game needs a title'); g.title = t; }
    if ('description' in b) g.description = text(b.description, 2000);
    if ('category' in b) g.category = text(b.category, 40);
    if ('tags' in b) { if (!Array.isArray(b.tags)) throw httpError(400, 'Bad tags'); g.tags = [...new Set(b.tags.map(t => text(t, 30)).filter(Boolean))].slice(0, 12); }
    if ('featured' in b) g.featured = b.featured === true;
    if ('source' in b) g.source = text(b.source, 500);
    for (const k of ['width', 'height']) if (k in b) { const n = Math.round(+b[k]); g[k] = n >= 64 && n <= 8192 ? n : 0; }
    if ('entry' in b) {
      if (!g.entries.includes(b.entry)) throw httpError(400, 'That page is not in this game');
      if (g.entry !== b.entry) { g.entry = b.entry; g.rev++; }
    }
    if ('downloadConfirmed' in b) {
      if (b.downloadConfirmed === true) {
        if (g.kind !== 'html' || g.analysis.selfContained !== 'unsure') throw httpError(400, 'Downloads cannot be turned on for this game');
        const c = g.offlineCheck;
        if (!c || c.rev !== g.rev) throw httpError(409, 'Run the offline check first');
        if (c.blocked.length) throw httpError(409, 'The offline check found that this game loads other files, so it cannot be offered as a download');
        g.downloadConfirmed = true;
      } else g.downloadConfirmed = false;
    }
    if ('published' in b) {
      if (b.published === true && !g.entry) throw httpError(409, 'Choose the page the game starts from before publishing');
      g.published = b.published === true;
    }
    g.updated = Date.now();
    saveNow();
  }
  function remove(g) {
    games = games.filter(x => x !== g);
    saveNow();
    fs.rmSync(dirOf(g), { recursive: true, force: true });
  }

  // What visitors may know about a game. Nothing about files or formats.
  const pub = g => ({ id: g.id, title: g.title, description: g.description, category: g.category, tags: g.tags, featured: !!g.featured,
    thumb: g.thumb ? `/__byte/games/${g.id}/thumb?v=${g.thumbRev || 0}` : null, download: downloadable(g), width: g.width || 0, height: g.height || 0,
    added: g.added, updated: g.updated });
  const full = g => ({ ...g, downloadable: downloadable(g), hasThumb: !!g.thumb });

  // --------------------------------------------------- main origin (visitors)
  // Returns true when it answered. Read-only: nothing here changes anything.
  function handlePublic(req, res, route, info) {
    if (route === '/g' || route.startsWith('/g/') || route === '/__byte/game-api.js' || route === '/__byte/game-net.mjs') { serveGame(req, res, route, true); return true; }
    if (!route.startsWith('/__byte/games')) return false;
    if (req.method !== 'GET' && req.method !== 'HEAD') { json(res, 405, { error: 'Not allowed' }); return true; }
    if (route === '/__byte/games') {
      const list = sorted(games.filter(g => g.published));
      json(res, 200, { games: list.map(pub), origin: info.gamesOrigin, port: info.gamesPort }, { 'cache-control': 'no-cache' });
      return true;
    }
    const m = /^\/__byte\/games\/([a-z0-9-]{3,64})\/(thumb|play|download)$/.exec(route);
    const g = m && find(m[1]);
    if (!g || !g.published) { json(res, 404, { error: 'That game is not available' }); return true; }
    if (m[2] === 'thumb') { sendThumb(req, res, g, 'private, max-age=86400'); return true; }
    if (m[2] === 'play') { json(res, 200, { game: pub(g), path: playPath(g, 'p'), origin: originFor(g.id, info, req.headers.host), port: info.gamesPort }); return true; }
    if (!downloadable(g)) { json(res, 404, { error: 'That game is not available' }); return true; }
    const nice = (g.title.replace(/[^\w .()-]+/g, '').trim() || 'game') + '.html';
    sendFile(req, res, path.join(dirOf(g), 'original', g.originalName), { 'content-type': 'text/html; charset=utf-8', 'x-content-type-options': 'nosniff',
      'content-disposition': `attachment; filename="${nice.replace(/"/g, '')}"; filename*=UTF-8''${encodeURIComponent(nice)}`, 'cache-control': 'no-store', 'content-security-policy': "sandbox" });
    return true;
  }

  // ------------------------------------------------------- owner (admin port)
  // The owner password exists only as a salted scrypt hash in a file that only
  // this server's user can read. A plain password from the environment is
  // accepted in automated tests only (NODE_ENV=test), never on a real server.
  if (env.BYTE_OWNER_PASSWORD && env.NODE_ENV !== 'test') console.warn('BYTE: BYTE_OWNER_PASSWORD is ignored. Set the owner password with scripts/set-owner-password.js.');
  function ownerSecret() {
    if (env.BYTE_OWNER_PASSWORD && env.NODE_ENV === 'test') return { plain: env.BYTE_OWNER_PASSWORD };
    try {
      const st = fs.statSync(OWNER);
      if (st.mode & 0o077) fs.chmodSync(OWNER, 0o600);
      const o = JSON.parse(fs.readFileSync(OWNER, 'utf8')); if (o.salt && o.hash) return o;
    } catch {}
    return null;
  }
  function checkPassword(given) {
    const s = ownerSecret();
    if (!s) return false;
    if (s.plain) return crypto.timingSafeEqual(crypto.createHash('sha256').update(given).digest(), crypto.createHash('sha256').update(s.plain).digest());
    const want = Buffer.from(s.hash, 'base64');
    const got = crypto.scryptSync(given, Buffer.from(s.salt, 'base64'), want.length, { N: s.N || 32768, r: 8, p: 1, maxmem: 128 * MB });
    return crypto.timingSafeEqual(want, got);
  }
  const tokens = new Map();                               // sha256(token) -> expiry
  const tries = new Map();
  let allFails = [];                                      // wrong passwords from anywhere
  const tokenHash = t => crypto.createHash('sha256').update(t).digest('hex');
  function authed(req) {
    const m = /^Bearer ([A-Za-z0-9_-]{40,80})$/.exec(req.headers.authorization || '');
    if (!m) return false;
    const exp = tokens.get(tokenHash(m[1]));
    if (!exp || exp < Date.now()) return false;
    return true;
  }
  function readJson(req) {
    return new Promise((ok, bad) => {
      let s = '', n = 0;
      req.on('data', c => { n += c.length; if (n > 65536) { bad(httpError(413, 'Too large')); req.destroy(); } else s += c; });
      req.on('end', () => { try { const v = JSON.parse(s || '{}'); if (!v || typeof v !== 'object' || Array.isArray(v)) throw 0; ok(v); } catch { bad(httpError(400, 'Bad request')); } });
      req.on('error', bad);
    });
  }
  const ADMIN_FILES = { '/admin': ['admin.html', 'text/html; charset=utf-8'], '/admin/': ['admin.html', 'text/html; charset=utf-8'], '/admin/games': ['admin.html', 'text/html; charset=utf-8'],
    '/admin/community': ['admin-community.html', 'text/html; charset=utf-8'], '/admin/community.js': ['admin-community.js', 'text/javascript; charset=utf-8'],
    '/admin/admin.js': ['admin.js', 'text/javascript; charset=utf-8'], '/admin/admin.css': ['admin.css', 'text/css; charset=utf-8'], '/admin/base.css': ['base.css', 'text/css; charset=utf-8'] };

  function privateAddress(a) {
    a = String(a || '').toLowerCase().replace(/^::ffff:/, '').replace(/%.*$/, '');
    if (a === '::1' || /^127\./.test(a)) return true;
    if (/^10\./.test(a) || /^192\.168\./.test(a) || /^172\.(1[6-9]|2\d|3[01])\./.test(a) || /^169\.254\./.test(a)) return true;
    return /^f[cd][0-9a-f]{2}:/.test(a) || /^fe[89ab][0-9a-f]:/.test(a);       // IPv6 private and link-local
  }
  async function handleAdmin(req, res, info) {
    const u = new URL(req.url, 'http://x'), route = u.pathname;
    // Only answer on the dashboard's own address (stops other sites pointing a name at this port).
    const host = String(req.headers.host || '').replace(/:\d+$/, '').replace(/^\[|\]$/g, '').toLowerCase();
    if (!info.adminHosts.includes(host)) { res.writeHead(421, { 'content-type': 'text/plain' }); return res.end('Wrong address'); }
    // The dashboard is for this machine and its own network only, never the internet.
    if (!privateAddress(req.socket.remoteAddress)) { res.writeHead(403, { 'content-type': 'text/plain' }); return res.end('Not available from this network'); }
    const sec = { 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'referrer-policy': 'no-referrer', 'cross-origin-opener-policy': 'same-origin',
      'cross-origin-resource-policy': 'same-origin', 'x-robots-tag': 'noindex', 'cache-control': 'no-store',
      'content-security-policy': `default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' blob: data:; connect-src 'self'; frame-src ${info.frameSrc}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'` };
    if (info.secure) sec['strict-transport-security'] = 'max-age=31536000';
    else if (!isLocal(host)) delete sec['cross-origin-opener-policy'];   // browsers ignore it (and complain) on a plain-http network address
    for (const [k, v] of Object.entries(sec)) res.setHeader(k, v);
    if (ADMIN_FILES[route] && (req.method === 'GET' || req.method === 'HEAD')) {
      res.writeHead(200, { 'content-type': ADMIN_FILES[route][1] });
      return res.end(fs.readFileSync(path.join(PUB, ADMIN_FILES[route][0])));
    }
    if (!route.startsWith('/admin/api/')) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Not found'); }
    const api = route.slice('/admin/api'.length);
    // A page on another site can make a browser send requests here, but it cannot
    // add this header without permission that is never given (no CORS).
    if (req.method !== 'GET' && req.headers['x-byte-admin'] !== '1') return json(res, 400, { error: 'Bad request' });

    if (api === '/status' && req.method === 'GET') return json(res, 200, { configured: !!ownerSecret(), signedIn: authed(req) });
    if (api === '/login' && req.method === 'POST') {
      const ip = req.socket.remoteAddress || '', now = Date.now();
      const mine = (tries.get(ip) || []).filter(t => now - t < 900000);
      allFails = allFails.filter(t => now - t < 900000);
      if (mine.length >= 6 || allFails.length >= 20) return json(res, 429, { error: 'Too many tries. Wait 15 minutes.' });
      if (!ownerSecret()) return json(res, 503, { error: 'Owner access has not been set up on this server yet.' });
      const b = await readJson(req);
      if (typeof b.password !== 'string' || b.password.length > 1024 || !checkPassword(b.password)) {
        mine.push(now); tries.set(ip, mine); allFails.push(now);
        await new Promise(r => setTimeout(r, 400));
        return json(res, 401, { error: 'Wrong password.' });
      }
      tries.delete(ip);
      for (const [k, exp] of tokens) if (exp < now) tokens.delete(k);
      while (tokens.size >= 8) tokens.delete(tokens.keys().next().value);
      const token = b64u(crypto.randomBytes(36));
      tokens.set(tokenHash(token), now + 12 * 3600 * 1000);
      return json(res, 200, { token, hours: 12 });
    }
    if (!authed(req)) return json(res, 401, { error: 'Sign in first.' });
    if (api === '/logout' && req.method === 'POST') { tokens.delete(tokenHash(req.headers.authorization.slice(7))); return json(res, 200, { ok: true }); }

    // Other parts of the dashboard (bug reports, custom domains) answer their own addresses here, after the sign-in check.
    for (const extra of adminExtra) if (await extra(req, res, api, { readJson, json, url: u }) === true) return;

    if (api === '/games' && req.method === 'GET') {
      let free = null;
      try { const s = fs.statfsSync(GDIR); free = s.bavail * s.bsize; } catch {}
      return json(res, 200, { games: sorted(games).map(full), storage: { used: libraryBytes(), limit: LIMITS.library, free }, limits: { uploadMB: LIMITS.upload / MB },
        gamesOrigin: info.gamesBase, gamesPort: info.gamesPort, sandboxed: !!info.sandboxed, categories: [...new Set(games.map(g => g.category).filter(Boolean))].sort() });
    }
    if (api === '/games/upload' && req.method === 'POST') {
      const r = await upload(req, u.searchParams.get('filename'));
      return json(res, 201, r.pack ? { pack: { added: r.pack.added.map(full), skipped: r.pack.skipped } } : { game: full(r) });
    }
    if (api === '/games/publish' && req.method === 'POST') {          // many at once
      const b = await readJson(req);
      if (!Array.isArray(b.ids) || b.ids.length > 5000 || typeof b.published !== 'boolean') throw httpError(400, 'Bad request');
      let changed = 0; const skipped = [];
      for (const id of b.ids) {
        const g = find(String(id));
        if (!g) continue;
        if (b.published && !g.entry) { skipped.push(g.title); continue; }
        if (g.published !== b.published) { g.published = b.published; g.updated = Date.now(); changed++; }
      }
      saveNow();
      return json(res, 200, { changed, skipped });
    }
    if (api === '/games/order' && req.method === 'POST') {
      const b = await readJson(req);
      if (!Array.isArray(b.ids)) throw httpError(400, 'Bad request');
      b.ids.forEach((id, i) => { const g = find(id); if (g) g.order = i + 1; });
      let n = b.ids.length;
      for (const g of sorted(games)) if (!b.ids.includes(g.id)) g.order = ++n;
      saveNow();
      return json(res, 200, { ok: true });
    }
    const m = /^\/games\/([a-z0-9-]{3,64})(?:\/(files|thumb|preview|errors))?$/.exec(api);
    const g = m && find(m[1]);
    if (!g) return json(res, 404, { error: 'No such game' });
    const part = m[2] || '';
    if (!part && req.method === 'GET') return json(res, 200, { game: full(g) });
    if (!part && req.method === 'PATCH') { edit(g, await readJson(req)); return json(res, 200, { game: full(g) }); }
    if (!part && req.method === 'DELETE') { remove(g); return json(res, 200, { ok: true }); }
    if (part === 'files' && req.method === 'POST') return json(res, 200, { game: full(await replaceFiles(g, req, u.searchParams.get('filename'))) });
    if (part === 'thumb' && req.method === 'GET') return sendThumb(req, res, g, 'no-store');
    if (part === 'thumb' && req.method === 'POST') { await setThumb(g, req); return json(res, 200, { game: full(g) }); }
    if (part === 'thumb' && req.method === 'DELETE') {
      if (g.thumb) fs.rmSync(path.join(dirOf(g), g.thumb), { force: true });
      g.thumb = null; g.bytes = dirBytes(dirOf(g)); saveNow();
      return json(res, 200, { game: full(g) });
    }
    if (part === 'preview' && req.method === 'GET') {
      if (!g.entry) return json(res, 409, { error: 'Choose the page the game starts from first' });
      const offline = u.searchParams.get('offline') === '1';
      if (offline) { g.offlineCheck = { rev: g.rev, at: Date.now(), blocked: [] }; saveSoon(); }
      return json(res, 200, { path: playPath(g, offline ? 'do' : 'd'), origin: originFor(g.id, info, req.headers.host) });
    }
    if (part === 'errors' && req.method === 'DELETE') { g.errors = []; saveNow(); return json(res, 200, { game: full(g) }); }
    return json(res, 405, { error: 'Not allowed' });
  }

  return { adminExtra, privateAddress, handlePublic, handleAdmin, serveGame, flush: () => { if (saveTimer) saveNow(); }, ownerConfigured: () => !!ownerSecret(), _list: () => games };
}

module.exports = { createGames, analyzeHtml };
