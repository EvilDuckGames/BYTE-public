'use strict';
// BYTE community features on the server: bug reports (visitors send, the owner reviews on the
// dashboard), the release notes file, and the live status checks.
// Nothing here stores a visitor's address, cookies or anything they browsed: a report holds
// only what the visitor typed plus a few words about their setup.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const json = (res, status, body, extra = {}) => { res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...extra }); res.end(JSON.stringify(body)); };
const httpError = (status, message) => Object.assign(new Error(message), { status });

// One JSON file, written whole and swapped into place, readable by this server's user only.
function jsonFile(file, fallback) {
  let value = fallback;
  try { const v = JSON.parse(fs.readFileSync(file, 'utf8')); if (v && typeof v === 'object') value = v; }
  catch (e) { if (e.code !== 'ENOENT') { try { fs.copyFileSync(file, file + '.damaged-' + Date.now()); } catch {} console.error('BYTE: ' + path.basename(file) + ' could not be read; starting empty (a copy was kept).'); } }
  return {
    get value() { return value; },
    save() {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      const tmp = file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(value, null, 1), { mode: 0o600 });
      fs.renameSync(tmp, file);
    },
  };
}
// The visitor's address, used for limits only and never stored. Behind the web server in front
// (which connects from this machine) the real address arrives in X-Forwarded-For.
// One household or phone gets a whole block of IPv6 addresses (a /64), so that block counts as one visitor.
function person(ip) {
  ip = String(ip || '');
  if (!ip.includes(':') || !require('net').isIPv6(ip.split('%')[0])) return ip;
  let [head, tail = null] = ip.split('%')[0].split('::');
  head = head ? head.split(':') : []; tail = tail ? tail.split(':') : [];
  const full = tail === null && !ip.includes('::') ? head : [...head, ...Array(Math.max(0, 8 - head.length - tail.length)).fill('0'), ...tail];
  return full.slice(0, 4).map(h => (parseInt(h, 16) || 0).toString(16)).join(':') + '::/64';
}
function clientIp(req) {
  const a = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  if (a === '127.0.0.1' || a === '::1') { const f = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim(); if (f && f.length < 64) return person(f.replace(/^::ffff:/, '')); }
  return person(a);
}
// "At most n in this many milliseconds", per key. Old entries are forgotten.
function limiter(max, ms, now = Date.now) {
  const seen = new Map();
  return {
    left(key) { const t = (seen.get(key) || []).filter(x => now() - x < ms); if (t.length) seen.set(key, t); else seen.delete(key); return max - t.length; },
    hit(key) { const t = (seen.get(key) || []).filter(x => now() - x < ms); t.push(now()); seen.set(key, t); if (seen.size > 5000) seen.delete(seen.keys().next().value); },
  };
}
function readBody(req, limit) {
  return new Promise((ok, bad) => {
    const chunks = []; let n = 0;
    // A little too long: read it out and say so. Far too long: hang up.
    req.on('data', c => { n += c.length; if (n > limit * 16) { bad(httpError(413, 'That is too long.')); req.destroy(); } else if (n <= limit) chunks.push(c); });
    req.on('end', () => (n > limit ? bad(httpError(413, 'That is too long.')) : ok(Buffer.concat(chunks).toString('utf8'))));
    req.on('error', bad);
  });
}
// A request made by BYTE's own pages on this address (not a form or script on another site).
function sameOrigin(req) {
  const o = req.headers.origin;
  if (!o) return false;
  try { return new URL(o).host.toLowerCase() === String(req.headers.host || '').toLowerCase(); } catch { return false; }
}

// ------------------------------------------------------------------ reports
const KINDS = { site: 'A website does not work', game: 'A game does not work', ui: 'Something in BYTE looks or acts wrong', other: 'Something else' };
const ENGINES = ['full', 'server', 'basic', 'unknown'];
// Lines that look like a secret someone pasted by mistake.
const SECRET = /\b(pass(?:word|wd)?|pwd|token|secret|cookie|authorization|api[_ -]?key|session(?:id)?)\b(\s*(?:is|[:=])\s*)(\S+)/gi;
const clean = (v, max) => String(v == null ? '' : v).replace(/[\0-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').replace(SECRET, '$1$2[removed]').trim().slice(0, max);
// Where the problem happened: the site and page only. Anything after "?" or "#" can carry sign-in codes, so it is dropped.
function cleanUrl(v) {
  v = String(v == null ? '' : v).trim().slice(0, 2000);
  if (!v) return '';
  if (/^byte:\/\/[a-z0-9/-]{1,80}$/i.test(v)) return v.toLowerCase();
  try { const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(v) ? v : 'https://' + v); if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.')) return ''; return (u.origin + u.pathname).slice(0, 300); } catch { return ''; }
}

function createReports({ dataDir, version = () => '', now = Date.now, minSeconds = 3 }) {
  const db = jsonFile(path.join(dataDir, 'reports.json'), { reports: [] });
  if (!Array.isArray(db.value.reports)) db.value.reports = [];
  const KEY = crypto.randomBytes(32);
  const MAX_KEPT = 1000, MAX_BODY = 8192;
  const perHour = limiter(5, 3600e3, now), perDay = limiter(15, 86400e3, now), everyone = limiter(300, 86400e3, now), tickets = limiter(40, 3600e3, now);
  const used = new Map();                                  // tickets already spent -> when they stop mattering
  const sign = t => crypto.createHmac('sha256', KEY).update(String(t)).digest('base64url').slice(0, 22);
  // The form asks for a ticket when it opens; a report is accepted only with a ticket that is a few
  // seconds old (a person typed something) and has not been used. A script that posts blindly has none.
  const ticket = () => { const t = now(); return t + '.' + sign(t); };
  function spend(tk) {
    const m = /^(\d{10,16})\.([A-Za-z0-9_-]{22})$/.exec(String(tk || ''));
    if (!m || sign(m[1]) !== m[2]) return 'Reload this page and try again.';
    const age = now() - +m[1];
    if (age > 2 * 3600e3) return 'This form was open for a long time. Reload the page and send it again.';
    if (age < minSeconds * 1000) return 'That was very quick. Wait a moment and send it again.';
    for (const [k, exp] of used) if (exp < now()) used.delete(k);
    if (used.has(tk)) return 'This report was already sent.';
    used.set(tk, +m[1] + 2 * 3600e3);
    return '';
  }
  function add(b) {
    const kind = Object.hasOwn(KINDS, b.kind) ? b.kind : 'other';
    const d = b.diag && typeof b.diag === 'object' ? b.diag : {};
    const r = {
      id: crypto.randomBytes(6).toString('hex'), at: now(), status: 'open', kind,
      text: clean(b.text, 2000), steps: clean(b.steps, 2000), url: cleanUrl(b.url),
      diag: {
        version: clean(version(), 20),
        engine: ENGINES.includes(d.engine) ? d.engine : 'unknown',
        browser: /^[\w .()/-]{0,60}$/.test(String(d.browser || '')) ? String(d.browser || '') : '',
        screen: /^\d{2,5}x\d{2,5}$/.test(String(d.screen || '')) ? d.screen : '',
        category: kind,
      },
    };
    if (r.text.length < 10) throw httpError(400, 'Please describe the problem in a sentence or two.');
    const list = db.value.reports;
    list.push(r);
    while (list.length > MAX_KEPT) { const i = list.findIndex(x => x.status === 'resolved'); list.splice(i < 0 ? 0 : i, 1); }
    db.save();
    return r;
  }
  async function handlePublic(req, res, route) {
    if (route === '/__byte/report/ticket' && req.method === 'GET') {
      const ip = clientIp(req);
      if (tickets.left(ip) <= 0) return json(res, 429, { error: 'Too many tries. Wait a while.' }), true;
      tickets.hit(ip);
      return json(res, 200, { ticket: ticket(), kinds: KINDS }), true;
    }
    if (route !== '/__byte/report') return false;
    if (req.method !== 'POST') return json(res, 405, { error: 'Not allowed' }), true;
    if (!sameOrigin(req) || req.headers['x-byte-report'] !== '1' || !/^application\/json/i.test(req.headers['content-type'] || '')) return json(res, 400, { error: 'Bad request' }), true;
    const ip = clientIp(req);
    // Asked again after the text has arrived (below): many reports started at once and finished later must not all get through.
    const full = () => perHour.left(ip) <= 0 || perDay.left(ip) <= 0 ? 'You have sent several reports already. Thank you! Please wait a while before sending more.'
      : everyone.left('all') <= 0 ? 'BYTE has received a lot of reports today. Please try again tomorrow.' : '';
    if (full()) return json(res, 429, { error: full() }), true;
    let b;
    try { b = JSON.parse(await readBody(req, MAX_BODY)); if (!b || typeof b !== 'object' || Array.isArray(b)) throw 0; }
    catch (e) { return json(res, e && e.status === 413 ? 413 : 400, { error: e && e.status === 413 ? 'That report is too long. Shorten it and send again.' : 'Bad request' }), true; }
    if (b.website) return json(res, 200, { ok: true }), true;           // a field people never see; only scripts fill it in
    if (full()) return json(res, 429, { error: full() }), true;
    const why = spend(b.ticket);
    if (why) return json(res, 400, { error: why }), true;
    try {
      const r = add(b);
      perHour.hit(ip); perDay.hit(ip); everyone.hit('all');
      json(res, 200, { ok: true, id: r.id });
    } catch (e) { if (!e.status) console.error('BYTE report', e.message); json(res, e.status || 500, { error: e.status ? e.message : 'The report could not be saved. Try again later.' }); }
    return true;
  }
  // Owner dashboard (already signed in when this runs).
  async function admin(req, res, api, tools) {
    if (api === '/reports' && req.method === 'GET') {
      const list = [...db.value.reports].reverse();
      return json(res, 200, { reports: list, open: list.filter(r => r.status === 'open').length, kinds: KINDS }), true;
    }
    const m = /^\/reports\/([a-f0-9]{12})$/.exec(api);
    if (!m) return false;
    const r = db.value.reports.find(x => x.id === m[1]);
    if (!r) return json(res, 404, { error: 'That report is gone.' }), true;
    if (req.method === 'PATCH') {
      const b = await tools.readJson(req);
      if (b.status === 'open' || b.status === 'resolved') r.status = b.status;
      if (typeof b.note === 'string') r.note = clean(b.note, 500);
      db.save();
      return json(res, 200, { report: r }), true;
    }
    if (req.method === 'DELETE') { db.value.reports.splice(db.value.reports.indexOf(r), 1); db.save(); return json(res, 200, { ok: true }), true; }
    return false;
  }
  return { handlePublic, admin, ticket, _add: add, _list: () => db.value.reports, healthy: () => { try { db.save(); return true; } catch { return false; } } };
}

// ------------------------------------------------------------------ release notes
// public/releases.json is the one place release notes are written. The newest entry is the
// BYTE version shown everywhere (About, the changelog, the "what's new" notice, bug reports).
function createReleases(file) {
  let cache = { at: 0, mtime: 0, list: [] };
  function list() {
    if (Date.now() - cache.at < 5000) return cache.list;
    try {
      const st = fs.statSync(file);
      if (st.mtimeMs !== cache.mtime) {
        const v = JSON.parse(fs.readFileSync(file, 'utf8'));
        cache.list = (Array.isArray(v.releases) ? v.releases : []).filter(r => r && /^\d+\.\d+(\.\d+)?$/.test(r.version));
        cache.mtime = st.mtimeMs;
      }
    } catch (e) { if (!cache.list.length) cache.list = []; }
    cache.at = Date.now();
    return cache.list;
  }
  return { list, version: () => (list()[0] || {}).version || '' };
}

// ------------------------------------------------------------------ live status
// Real checks, made when someone asks and kept for a minute so the page cannot be used to
// hammer anything. Each check answers one of: ok, degraded, down, unknown, plus a short plain
// sentence. Nothing internal (addresses, paths, error texts) leaves this function.
function createStatus({ checks, version, now = Date.now, keepMs = 60000 }) {
  let cache = null, running = null;
  async function run() {
    const out = [];
    for (const c of checks) {
      let r;
      try { r = await Promise.race([Promise.resolve().then(c.run), new Promise(ok => setTimeout(() => ok({ state: 'unknown', detail: 'The check took too long.' }), 9000).unref())]); }
      catch { r = { state: 'unknown', detail: 'The check could not be run.' }; }
      out.push({ id: c.id, name: c.name, state: ['ok', 'degraded', 'down', 'unknown'].includes(r && r.state) ? r.state : 'unknown', detail: String((r && r.detail) || '').slice(0, 200), ...(r && r.extra ? r.extra : {}) });
    }
    return { at: now(), version: version(), checks: out };
  }
  async function get() {
    if (cache && now() - cache.at < keepMs) return cache;
    if (!running) running = run().then(v => { cache = v; running = null; return v; }, e => { running = null; throw e; });
    return running;
  }
  async function handle(req, res) {
    if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Not allowed' });
    try { json(res, 200, await get()); } catch { json(res, 200, { at: now(), version: version(), checks: [] }); }
  }
  return { get, handle, _reset: () => { cache = null; } };
}
// Can this server reach the web? Asks well-known sites for their front page (first bytes only).
function reachWeb(targets, timeout = 6000) {
  const ask = url => new Promise(ok => {
    let done = false; const end = v => { if (!done) { done = true; ok(v); } };
    try {
      const u = new URL(url), lib = u.protocol === 'https:' ? require('https') : require('http');
      const req = lib.request(u, { method: 'GET', timeout, headers: { 'user-agent': 'Mozilla/5.0 (BYTE status check)', accept: 'text/html' } }, res => { end(res.statusCode < 500); res.destroy(); });
      req.on('timeout', () => { req.destroy(); end(false); });
      req.on('error', () => end(false));
      req.end();
    } catch { end(false); }
  });
  return Promise.all(targets.map(ask));
}

module.exports = { createStatus, reachWeb, createReports, createReleases, jsonFile, clientIp, person, limiter, readBody, sameOrigin, json, httpError, cleanUrl, clean, KINDS };
