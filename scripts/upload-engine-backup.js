#!/usr/bin/env node
'use strict';
// Copies the full engine's files to the backup store (Cloudflare R2, bucket "byte-engine") so BYTE can
// load them from there when this server's copies do not arrive. Run after `npm ci` + scripts/patch-engine.js.
// Keys come from ~/.config/byte/r2.env (R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY); they are never printed.
const fs = require('fs'), path = require('path'), crypto = require('crypto'), os = require('os');
const ACCOUNT = process.env.R2_ACCOUNT_ID || '', BUCKET = process.env.R2_BUCKET || 'byte-engine', HOST = `${ACCOUNT}.r2.cloudflarestorage.com`;
if (!ACCOUNT) { console.error('Set R2_ACCOUNT_ID (your Cloudflare account id): nothing uploaded.'); process.exit(2); }
const env = {};
try { for (const l of fs.readFileSync(path.join(os.homedir(), '.config/byte/r2.env'), 'utf8').split('\n')) { const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(l); if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, ''); } } catch { console.error('No ~/.config/byte/r2.env: nothing uploaded.'); process.exit(2); }
const KEY = env.R2_ACCESS_KEY_ID, SECRET = env.R2_SECRET_ACCESS_KEY;
if (!KEY || !SECRET) { console.error('r2.env is missing a key: nothing uploaded.'); process.exit(2); }
const M = path.join(__dirname, '..', 'node_modules', '@mercuryworkshop');
const FILES = [
  ['engine/scram/scramjet.js', 'scramjet/dist/scramjet.js', 'text/javascript; charset=utf-8'],
  ['engine/scram/scramjet.wasm', 'scramjet/dist/scramjet.wasm', 'application/wasm'],
  ['engine/sjc/controller.api.js', 'scramjet-controller/dist/controller.api.js', 'text/javascript; charset=utf-8'],
  ['engine/sjc/controller.inject.js', 'scramjet-controller/dist/controller.inject.js', 'text/javascript; charset=utf-8'],
  ['engine/libcurl/index.mjs', 'libcurl-transport/dist/index.mjs', 'text/javascript; charset=utf-8'],
  ['engine/epoxy/index.mjs', 'epoxy-transport/dist/index.mjs', 'text/javascript; charset=utf-8'],
];
const sha = b => crypto.createHash('sha256').update(b).digest('hex'), hmac = (k, s) => crypto.createHmac('sha256', k).update(s).digest();
async function put(key, body, type) {
  const now = new Date().toISOString().replace(/[-:]|\.\d+/g, ''), day = now.slice(0, 8), hash = sha(body);
  const headers = { 'cache-control': 'public, max-age=300', 'content-type': type, host: HOST, 'x-amz-content-sha256': hash, 'x-amz-date': now };
  const names = Object.keys(headers).sort(), uri = '/' + BUCKET + '/' + key.split('/').map(encodeURIComponent).join('/');
  const canon = ['PUT', uri, '', ...names.map(n => n + ':' + headers[n]), '', names.join(';'), hash].join('\n');
  const scope = `${day}/auto/s3/aws4_request`, toSign = ['AWS4-HMAC-SHA256', now, scope, sha(canon)].join('\n');
  const sig = hmac(hmac(hmac(hmac(hmac('AWS4' + SECRET, day), 'auto'), 's3'), 'aws4_request'), toSign).toString('hex');
  const r = await fetch('https://' + HOST + uri, { method: 'PUT', body, headers: { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${KEY}/${scope}, SignedHeaders=${names.join(';')}, Signature=${sig}` } });
  if (!r.ok) throw new Error(`${key}: HTTP ${r.status} ${(await r.text()).replace(/<[^>]+>/g, ' ').slice(0, 160)}`);
}
(async () => {
  const main = fs.readFileSync(path.join(M, FILES[0][1]), 'utf8');
  if (!main.startsWith('/*byte-compat*/')) { console.error('The engine file is not patched. Run scripts/patch-engine.js first.'); process.exit(1); }
  for (const [key, file, type] of FILES) { const b = fs.readFileSync(path.join(M, file)); await put(key, b, type); console.log('uploaded', key, b.length, 'bytes'); }
})().catch(e => { console.error('Upload failed:', e.message); process.exit(1); });
