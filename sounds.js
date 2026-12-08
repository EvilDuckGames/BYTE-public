'use strict';
// BYTE soundboard: looks sounds up on MyInstants when a visitor asks, and passes
// the audio through. Nothing from that site is stored here; BYTE keeps only a
// short-lived copy of search results in memory so repeat visits do not hit it again.
// Only two fixed kinds of address on one fixed site are ever fetched.
const { Readable } = require('stream');

const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36';
const ITEM = /background-color:\s*(#[0-9a-fA-F]{3,8})[^>]*><\/div>\s*<button class="small-button" onclick="play\('\/media\/sounds\/([^']+)'[^>]*><\/button>[\s\S]{0,400}?<a href="[^"]*" class="instant-link[^"]*">([^<]*)<\/a>/g;
// Left out of results: sexual or hateful sound names.
const BLOCK = /porn|hentai|nsfw|\bsex|sexo|sexy|moan|gemid|orgasm|\bcum\b|cumming|nude|naked|dick|penis|pussy|\bcock\b|vagina|boob|\btits?\b|\brape|nigg|fagg|\bfag\b|retard|hitler|nazi|\bkys\b|suicide|onlyfans|horny|blowjob|\banal\b|18\+/i;
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const unent = s => s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e) => {
  if (e[0] !== '#') return ENT[e.toLowerCase()] || m;
  const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
  return n > 31 && n < 0x110000 ? String.fromCodePoint(n) : '';
});
const text = s => unent(s).replace(/\s+/g, ' ').trim();
// A sound's file name as that site writes it: one path part, mp3 only.
function safeFile(raw) {
  let f;
  try { f = decodeURIComponent(String(raw)); } catch { return null; }
  if (f.length < 5 || f.length > 200 || /[\/\\\0-\x1f\x7f]/.test(f) || f.includes('..') || !/\.mp3$/i.test(f)) return null;
  return f;
}
function parse(html) {
  const out = [], seen = new Set();
  for (const m of String(html).matchAll(ITEM)) {
    const file = safeFile(unent(m[2])), name = text(m[3]).slice(0, 80);
    if (!file || !name || seen.has(file) || BLOCK.test(name) || BLOCK.test(file.replace(/[-_.]/g, ' '))) continue;
    seen.add(file);
    out.push({ name, file, color: m[1].toLowerCase() });
  }
  return out;
}

function createSounds(opts = {}) {
  const base = (opts.base || 'https://www.myinstants.com').replace(/\/$/, '');
  const cache = new Map();                    // address -> { at, list, more }
  const waiting = new Map();                  // address -> promise (one fetch per address at a time)
  const used = new WeakMap();                 // session -> { search: [times], play: [times] }
  let lastFetch = 0;
  const allow = (sess, kind, max) => {
    let u = used.get(sess); if (!u) used.set(sess, u = { search: [], play: [] });
    const now = Date.now(); u[kind] = u[kind].filter(t => now - t < 60000);
    if (u[kind].length >= max) return false;
    u[kind].push(now); return true;
  };
  async function page(address) {
    const hit = cache.get(address);
    if (hit && Date.now() - hit.at < 15 * 60000) return hit;
    if (waiting.has(address)) return waiting.get(address);
    const job = (async () => {
      const wait = lastFetch + 400 - Date.now();           // never more than a few requests a second in total
      lastFetch = Date.now() + Math.max(0, wait);
      if (wait > 0) await new Promise(r => setTimeout(r, wait));
      const r = await fetch(base + address, { headers: { 'user-agent': UA, accept: 'text/html' }, signal: AbortSignal.timeout(12000) });
      if (r.status === 404) return { at: Date.now(), list: [], more: false };
      if (!r.ok) throw Object.assign(new Error('The sound site did not answer'), { status: 502 });
      const html = await r.text();
      const entry = { at: Date.now(), list: parse(html), more: (html.match(/class="instant"/g) || []).length >= 30 };
      cache.set(address, entry);
      if (cache.size > 300) cache.delete(cache.keys().next().value);
      return entry;
    })().finally(() => waiting.delete(address));
    waiting.set(address, job);
    return job;
  }
  const json = (res, status, body) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }); res.end(JSON.stringify(body)); };

  // Returns true when the request was one of ours.
  function handle(req, res, url, sess) {
    const [route, query = ''] = url.split('?');
    if (route === '/__byte/sounds') {
      if (req.method !== 'GET') { json(res, 405, { error: 'Not allowed' }); return true; }
      const p = new URLSearchParams(query), q = (p.get('q') || '').trim().slice(0, 60), n = Math.min(20, Math.max(1, parseInt(p.get('page'), 10) || 1));
      if (q && BLOCK.test(q)) { json(res, 200, { sounds: [], more: false }); return true; }
      if (!allow(sess, 'search', 40)) { json(res, 429, { error: 'Slow down a little, then try again.' }); return true; }
      const address = (q ? '/en/search/?name=' + encodeURIComponent(q) + '&' : '/en/index/us/?') + 'page=' + n;
      page(address).then(e => json(res, 200, { sounds: e.list, more: e.more }), e => json(res, e.status || 502, { error: 'Could not reach the sound site. Try again in a moment.' }));
      return true;
    }
    if (route.startsWith('/__byte/sound/')) {
      const file = safeFile(route.slice('/__byte/sound/'.length));
      if (!file || (req.method !== 'GET' && req.method !== 'HEAD')) { res.writeHead(file ? 405 : 404, { 'cache-control': 'no-store' }); res.end(); return true; }
      if (!allow(sess, 'play', 150)) { res.writeHead(429, { 'cache-control': 'no-store' }); res.end(); return true; }
      fetch(base + '/media/sounds/' + encodeURIComponent(file), { headers: { 'user-agent': UA, accept: 'audio/*' }, redirect: 'error', signal: AbortSignal.timeout(20000) }).then(r => {
        const type = (r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase(), size = +r.headers.get('content-length') || 0;
        if (!r.ok || !/^audio\/(mpeg|mp3)$/.test(type) || size > 8 * 1024 * 1024) { if (r.body) r.body.cancel().catch(() => {}); res.writeHead(r.status === 404 ? 404 : 502, { 'cache-control': 'no-store' }); return res.end(); }
        const h = { 'content-type': 'audio/mpeg', 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff', 'content-disposition': 'inline' };
        if (size) h['content-length'] = size;
        res.writeHead(200, h);
        if (req.method === 'HEAD') { r.body.cancel().catch(() => {}); return res.end(); }
        let sent = 0;
        const body = Readable.fromWeb(r.body);
        body.on('data', c => { sent += c.length; if (sent > 8 * 1024 * 1024) { body.destroy(); res.destroy(); } });
        body.on('error', () => res.destroy());
        res.on('close', () => body.destroy());
        body.pipe(res);
      }).catch(() => { if (!res.headersSent) res.writeHead(502, { 'cache-control': 'no-store' }); res.end(); });
      return true;
    }
    return false;
  }
  return { handle };
}

module.exports = { createSounds, parse, safeFile };
