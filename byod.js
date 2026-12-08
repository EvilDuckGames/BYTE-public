'use strict';
// BYOD: "bring your own domain". Someone who owns a domain can point it at BYTE and use BYTE there.
//
// How a domain gets connected, and what stops abuse:
//   1. Claim     The person types a hostname. BYTE hands back a one-off TXT value and a manage key
//                (kept in their browser; only its hash is stored here).
//   2. Verify    They add  _byte-verify.<host>  TXT  byte-verify=<value>  at their DNS provider. BYTE
//                looks it up through public resolvers. Only someone who controls the domain's DNS can
//                pass, so nobody can claim a domain that is not theirs.
//   3. Activate  They point the hostname at BYTE (CNAME to BYOD_TARGET). BYTE checks that it does,
//                then asks the reverse proxy for the site over HTTPS, which makes the proxy fetch a
//                certificate (Caddy On-Demand TLS). The proxy first asks /__byod/ask whether the
//                hostname is allowed; only verified, not disabled hostnames are, so the proxy can
//                never be made to fetch certificates for arbitrary names.
//   4. Recheck   Active domains are looked at again every few hours. A domain whose TXT record is
//                gone or which no longer points here is suspended after repeated failures.
// A connected domain only ever reaches BYTE's public pages: the same server and the same rules as
// the main address. The owner dashboard, the bot API and /__byod/ask are not reachable through it.
//
// Modes (env BYOD): off (default; nothing here is reachable), invite (needs BYOD_INVITE_CODE), public.

const crypto = require('crypto');
const net = require('net');
const { jsonFile, clientIp, limiter, readBody, sameOrigin, json, httpError } = require('./community.js');

const MAX_ATTEMPTS = 6;
const BACKOFF = [60e3, 5 * 60e3, 15 * 60e3, 60 * 60e3, 6 * 3600e3];      // wait before attempt 2, 3, 4, 5, 6
const LEASE = 2 * 60e3;                       // a job handed to the bot comes back if no result arrives
const PENDING_DAYS = 7;                       // unverified claims are dropped after this
const RECHECK_FAILS = 3;                      // consecutive failed rechecks before suspension
const BOT_FRESH = 90e3;                       // the bot counts as connected if it called in this recently

const NEVER = ['localhost', 'local', 'localdomain', 'internal', 'intranet', 'lan', 'home', 'corp', 'home.arpa', 'arpa',
  'test', 'example', 'invalid', 'onion', 'example.com', 'example.net', 'example.org'];

const sha = s => crypto.createHash('sha256').update(String(s)).digest('hex');
const same = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

// A hostname as typed -> the plain lower-case ASCII form, or an error sentence.
function normalizeHost(input, { reserved = [], allowTestNames = false } = {}) {
  let h = String(input == null ? '' : input).trim().toLowerCase();
  if (!h) return { error: 'Type a domain name, like byte.example.com.' };
  if (h.length > 300) return { error: 'That is too long to be a domain name.' };
  if (/^[a-z][a-z0-9+.-]*:\/\//.test(h) || /[\/\\?#@:\s]/.test(h)) return { error: 'Type only the domain name, without https://, a path or a port.' };
  if (h.includes('*')) return { error: 'Wildcards are not allowed. Add each hostname on its own.' };
  h = h.replace(/\.$/, '');
  if (net.isIP(h) || /^\[.*\]$/.test(h) || /^[0-9.]+$/.test(h) || /^0x[0-9a-f]+$/i.test(h)) return { error: 'An IP address cannot be used. Use a domain name.' };
  let ascii;
  try { ascii = new URL('http://' + h + '/').hostname; } catch { return { error: 'That does not look like a domain name.' }; }
  if (!ascii || ascii.length > 253 || net.isIP(ascii)) return { error: 'That does not look like a domain name.' };
  const labels = ascii.split('.');
  if (labels.length < 2) return { error: 'Use a full domain name, like byte.example.com.' };
  for (const l of labels) if (!/^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/.test(l)) return { error: 'That does not look like a domain name.' };
  const tld = labels[labels.length - 1];
  if (!/^([a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(tld)) return { error: 'That does not look like a public domain name.' };
  const under = (name, base) => name === base || name.endsWith('.' + base);
  if (!allowTestNames && NEVER.some(n => under(ascii, n))) return { error: 'That name is not a public domain.' };
  for (const r of reserved) {
    const base = String(r).toLowerCase().trim();
    if (!base) continue;
    if (base.startsWith('.') ? under(ascii, base.slice(1)) : ascii === base) return { error: 'That domain belongs to BYTE itself and cannot be added.' };
  }
  return { host: ascii };
}

function isPrivateIp(ip) {
  const fam = net.isIP(ip);
  if (!fam) return true;
  if (fam === 4) {
    const [a, b] = ip.split('.').map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19));
  }
  const s = ip.toLowerCase();
  if (s.startsWith('::ffff:')) return isPrivateIp(s.slice(7));
  return s === '::' || s === '::1' || /^f[cd]/.test(s) || /^fe[89ab]/.test(s) || s.startsWith('ff') || s.startsWith('64:ff9b:');
}

// ---- the real DNS and HTTPS lookups (tests pass their own)
function realDns(servers) {
  const dns = require('dns');
  const r = new dns.promises.Resolver({ timeout: 4000, tries: 2 });
  r.setServers(servers);
  const quiet = p => p.catch(e => { if (['ENOTFOUND', 'ENODATA', 'NXDOMAIN', 'SERVFAIL'].includes(e.code)) return []; throw e; });
  return {
    txt: async name => (await quiet(r.resolveTxt(name))).map(parts => parts.join('')),
    addrs: async name => [...await quiet(r.resolve4(name)), ...await quiet(r.resolve6(name))],
    cname: async name => (await quiet(r.resolveCname(name))).map(x => x.toLowerCase().replace(/\.$/, '')),
  };
}
// Ask the reverse proxy on this machine for https://<host>/__byte/byod/echo. Proves three things at
// once: a certificate that browsers trust is in place, the proxy routes the name to this BYTE, and
// BYTE knows the name. The first try makes the proxy fetch the certificate, which takes a moment.
function realProbe({ addr = '127.0.0.1', port = 443, timeout = 25000 } = {}) {
  return (host, nonce) => new Promise(done => {
    let over = false; const end = v => { if (!over) { over = true; done(v); } };
    const req = require('https').request({ host: addr, port, servername: host, method: 'GET', path: '/__byte/byod/echo?n=' + nonce,
      headers: { host, 'user-agent': 'BYTE-domain-check' }, timeout, agent: false }, res => {
      const cert = res.socket.getPeerCertificate ? res.socket.getPeerCertificate() : null;
      let body = ''; res.setEncoding('utf8');
      res.on('data', d => { if (body.length < 2000) body += d; });
      res.on('end', () => { let j = null; try { j = JSON.parse(body); } catch {} end({ ok: res.statusCode === 200 && !!j && j.host === host && j.nonce === nonce, routed: res.statusCode === 200 && !!j, validTo: cert && cert.valid_to ? Date.parse(cert.valid_to) || 0 : 0 }); });
      res.on('error', () => end({ ok: false, error: 'read' }));
    });
    req.on('timeout', () => { req.destroy(); end({ ok: false, error: 'timeout' }); });
    req.on('error', e => end({ ok: false, error: /CERT|SSL|TLS|certificate|alert|self.signed|altnames/i.test(String(e.code) + e.message) ? 'cert' : 'connect' }));
    req.end();
  });
}

function createByod(opts) {
  const {
    dataDir, now = Date.now, mode: rawMode = 'off', target = '', inviteCode = '', reserved = [], botSecret = '',
    perIp = 3, maxDomains = 500, allowTestNames = false, minCheckGap = 10000,
    dns = realDns(['1.1.1.1', '8.8.8.8']), probe = realProbe(),
  } = opts;
  const targetHost = normalizeHost(target, { allowTestNames: true }).host || '';
  // Without a target address there is nothing to point a domain at: BYOD stays off.
  const mode = ['invite', 'public'].includes(rawMode) && targetHost && (rawMode !== 'invite' || inviteCode) ? rawMode : 'off';
  const hostOpts = { reserved: [targetHost, ...reserved], allowTestNames };
  const db = jsonFile(require('path').join(dataDir, 'byod.json'), { domains: [], announcements: [], bot: { paused: false, channelId: '', guildId: '', seenAt: 0, ready: false }, errors: [], log: [] });
  const d = db.value;
  for (const k of ['domains', 'announcements', 'errors', 'log']) if (!Array.isArray(d[k])) d[k] = [];
  if (!d.bot || typeof d.bot !== 'object') d.bot = { paused: false, channelId: '', guildId: '', seenAt: 0, ready: false };
  const save = () => { try { db.save(); return true; } catch { return false; } };
  const log = text => { d.log.push({ at: now(), text: String(text).slice(0, 300) }); if (d.log.length > 300) d.log.splice(0, d.log.length - 300); };
  const botError = text => { d.errors.push({ at: now(), text: String(text).replace(/[\r\n]+/g, ' ').slice(0, 300) }); if (d.errors.length > 50) d.errors.splice(0, d.errors.length - 50); };

  const createLimit = limiter(6, 3600e3, now), checkLimit = limiter(40, 3600e3, now), lookLimit = limiter(600, 3600e3, now);
  const take = (lim, key) => { if (lim.left(key) <= 0) return false; lim.hit(key); return true; };
  const ipTag = req => sha('byod-ip:' + clientIp(req)).slice(0, 16);

  const byId = id => d.domains.find(x => x.id === id);
  const liveFor = host => d.domains.find(x => x.host === host && x.state !== 'pending');
  // Does the proxy get a certificate for this name / does BYTE answer on it?
  const allowed = host => { const x = liveFor(String(host || '').toLowerCase().replace(/\.$/, '')); return !!x && mode !== 'off' && (x.state === 'verified' || x.state === 'active'); };
  const serves = host => { const x = liveFor(String(host || '').toLowerCase()); return !!x && mode !== 'off' && x.state === 'active'; };
  const botOnline = () => !!botSecret && d.bot.ready === true && now() - (d.bot.seenAt || 0) < BOT_FRESH;

  const annFor = x => d.announcements.find(a => a.domainId === x.id);
  function view(x) {
    const a = annFor(x);
    let discord = x.announce ? 'on' : 'off', note = '';
    if (x.state === 'active') {
      if (a && a.status === 'sent') { discord = 'posted'; note = 'Your domain is active. The Discord announcement was posted.'; }
      else if (a && ['pending', 'sending'].includes(a.status)) {
        discord = botOnline() && d.bot.channelId && !d.bot.paused ? 'queued' : 'waiting';
        note = discord === 'queued' ? 'Your domain is active. A Discord announcement is queued.' : 'Your domain is active. The Discord announcement is waiting for the bot to reconnect.';
      }
      else if (a && a.status === 'failed') { discord = 'failed'; note = 'Your domain is active. The Discord announcement could not be posted.'; }
      else if (a && ['deleting', 'deleted'].includes(a.status)) { discord = 'removed'; note = 'Your domain is active. Its Discord announcement was removed.'; }
      else if (a && a.status === 'suppressed') { discord = 'held'; note = 'Your domain is active. Its Discord announcement was held back by the BYTE team.'; }
      else { discord = 'off'; note = 'Your domain is active. Discord announcements are disabled for this domain.'; }
    }
    return { id: x.id, host: x.host, state: x.state, createdAt: x.createdAt, verifiedAt: x.verifiedAt || 0, activatedAt: x.activatedAt || 0, checkedAt: x.checkedAt || 0,
      problem: x.problem || '', announce: !!x.announce, discord, note,
      txtName: '_byte-verify.' + x.host, txtValue: 'byte-verify=' + x.token, target: targetHost, cert: x.cert ? { ok: !!x.cert.ok, validTo: x.cert.validTo || 0 } : null };
  }

  function remove(x, why) {
    const i = d.domains.indexOf(x); if (i >= 0) d.domains.splice(i, 1);
    const a = annFor(x);
    if (a) {
      if (a.status === 'sent' && a.messageId) { a.status = 'deleting'; a.attempts = 0; a.nextAt = now(); }      // the link is dead: take the post down
      else if (['pending', 'sending', 'failed'].includes(a.status)) a.status = 'suppressed';
      a.domainGone = true;
    }
    log(`${x.host}: removed (${why})`);
  }
  function queueAnnouncement(x) {
    if (annFor(x)) return;                                    // one event per domain record, whatever happens later
    d.announcements.push({ id: x.id + '-1', domainId: x.id, host: x.host, status: x.announce ? 'pending' : 'off', at: now(), attempts: 0, nextAt: now(), sentAt: 0, messageId: '', channelId: '', error: '' });
    if (d.announcements.length > 2000) d.announcements.splice(0, d.announcements.length - 2000);
  }

  // ---- the checks
  async function hasTxt(x) {
    const want = 'byte-verify=' + x.token;
    const got = await dns.txt('_byte-verify.' + x.host);
    return got.some(v => String(v).trim().replace(/^"|"$/g, '') === want);
  }
  async function pointsHere(x) {
    const [addrs, cn, mine] = await Promise.all([dns.addrs(x.host), dns.cname(x.host), dns.addrs(targetHost)]);
    if (!addrs.length) return { ok: false, why: `${x.host} does not point anywhere yet. Add the CNAME record, then check again. DNS changes can take a while to show.` };
    if (addrs.some(isPrivateIp)) return { ok: false, why: `${x.host} points at a private address. It has to point at ${targetHost}.` };
    if (cn.includes(targetHost) || addrs.some(a => mine.includes(a))) return { ok: true };
    return { ok: false, why: `${x.host} points somewhere else. It has to point at ${targetHost} (a CNAME record).` };
  }
  // While a check waits for DNS or the HTTPS test, the owner of BYTE may switch the domain off or it may be removed.
  const stopped = x => x.state === 'disabled' || !d.domains.includes(x);
  // One press of "Check": does the next step, and says in a sentence what is missing.
  async function advance(x) {
    x.checkedAt = now();
    if (x.state === 'disabled') { x.problem = 'This domain was switched off by the BYTE team.'; return x; }
    if (x.state === 'pending') {
      let ok = false;
      try { ok = await hasTxt(x); } catch { x.problem = 'The DNS lookup did not work just now. Try again in a minute.'; return x; }
      if (!ok) { x.problem = `The TXT record was not found yet. Add it exactly as shown, then check again. DNS changes can take a few minutes, sometimes longer.`; return x; }
      // A name the BYTE team switched off stays off, whoever claims it again.
      if (!d.domains.includes(x)) return x;
      if (d.domains.some(o => o.host === x.host && o !== x && o.state === 'disabled')) { x.problem = 'This domain was switched off by the BYTE team.'; return x; }
      // Ownership proven. Anyone else's record for this name gives way: the DNS owner decides.
      for (const other of d.domains.filter(o => o.host === x.host && o !== x)) remove(other, other.state === 'pending' ? 'another claim was verified' : 'the domain was verified again by its DNS owner');
      x.state = 'verified'; x.verifiedAt = now(); x.problem = ''; x.fails = 0;
      log(`${x.host}: ownership verified`);
    }
    if (x.state === 'suspended') {
      let ok = false;
      try { ok = await hasTxt(x); } catch { x.problem = 'The DNS lookup did not work just now. Try again in a minute.'; return x; }
      if (!ok) { x.problem = 'The TXT record is missing, so this domain is paused. Put the record back, then check again.'; return x; }
      if (stopped(x) || x.state !== 'suspended') return x;
      x.state = 'verified'; x.fails = 0; x.problem = '';
      log(`${x.host}: TXT record is back, resuming`);
    }
    if (x.state === 'verified' || x.state === 'active') {
      let p;
      try { p = await pointsHere(x); } catch { x.problem = 'The DNS lookup did not work just now. Try again in a minute.'; return x; }
      if (stopped(x)) return x;
      if (!p.ok) { if (x.state === 'verified') x.problem = p.why; return x; }
      const nonce = crypto.randomBytes(12).toString('hex');
      x.nonces = [...(x.nonces || []).slice(-3), nonce];       // an earlier check may still be on its way
      let r; try { r = await probe(x.host, nonce); } catch { r = { ok: false, error: 'connect' }; }
      x.nonces = (x.nonces || []).filter(n => n !== nonce);
      if (stopped(x) || (x.state !== 'verified' && x.state !== 'active')) return x;
      if (!r || !r.ok) {
        x.cert = { ok: false, validTo: 0, error: (r && r.error) || 'route' };
        if (x.state === 'verified') x.problem = r && r.error === 'timeout' || r && r.error === 'cert' ? 'The secure certificate for your domain is not ready yet. This usually takes under a minute: check again shortly.'
          : r && r.routed ? 'Your domain reaches a server, but not this BYTE. Check the CNAME record.'
          : 'BYTE could not open your domain over HTTPS yet. Check again in a minute.';
        return x;
      }
      x.cert = { ok: true, validTo: r.validTo || 0 };
      x.problem = ''; x.fails = 0;
      if (x.state !== 'active') {
        x.state = 'active'; x.activatedAt = x.activatedAt || now();
        log(`${x.host}: active`);
        queueAnnouncement(x);                                  // only now: ownership, HTTPS and routing are all proven
      }
    }
    return x;
  }
  // Every few hours: is each active domain still its owner's, and still pointing here?
  async function recheck() {
    for (const x of d.domains.filter(o => o.state === 'active')) {
      let ok = true, why = '';
      try {
        if (!await hasTxt(x)) { ok = false; why = 'The TXT record is gone.'; }
        else { const p = await pointsHere(x); if (!p.ok) { ok = false; why = 'The domain no longer points at BYTE.'; } }
      } catch { continue; }                                    // a DNS hiccup is not a strike
      if (stopped(x) || x.state !== 'active') continue;        // changed while the lookup ran
      x.checkedAt = now();
      if (ok) { x.fails = 0; x.problem = ''; continue; }
      x.fails = (x.fails || 0) + 1;
      if (x.fails >= RECHECK_FAILS) {
        x.state = 'suspended'; x.problem = why + ' This domain is paused until that is fixed. Then press Check.';
        const a = annFor(x); if (a && ['pending', 'sending'].includes(a.status)) a.status = 'suppressed';
        log(`${x.host}: suspended (${why})`);
      } else x.problem = why + ' Fix it soon or the domain will be paused.';
    }
    const old = now() - PENDING_DAYS * 86400e3;
    for (const x of d.domains.filter(o => o.state === 'pending' && o.createdAt < old)) remove(x, 'never verified');
    save();
  }

  // ---- public API, used by byte://domains
  function auth(req, id) {
    const x = byId(id), key = String(req.headers['x-byte-byod-key'] || '');
    // Same answer for "no such domain" and "wrong key": nothing to learn by guessing ids.
    if (!x || !key || !same(sha('byod-key:' + key), x.keyHash)) throw httpError(404, 'That domain was not found in this browser’s list.');
    return x;
  }
  const lastCheck = new Map();
  // A new claim, from the web page (tag = the visitor's address) or from Discord (tag = their Discord account).
  function create({ host, code, announce, tag, limitKey, discordId = '' }) {
    if (mode === 'invite' && !same(sha(String(code || '')), sha(inviteCode))) throw httpError(403, 'That invite code is not right.');
    const n = normalizeHost(host, hostOpts);
    if (n.error) throw httpError(400, n.error);
    if (d.domains.some(x => x.by === tag && x.host === n.host)) throw httpError(409, 'You already added that domain.');
    if (d.domains.filter(x => x.by === tag).length >= perIp) throw httpError(429, `You can connect up to ${perIp} domains. Remove one first.`);
    if (d.domains.length >= maxDomains) throw httpError(503, 'BYTE is not taking more custom domains right now.');
    if (!take(createLimit, limitKey)) throw httpError(429, 'Too many tries. Wait an hour and try again.');
    // (If the name is already connected by someone else, this claim only wins by passing the TXT check.)
    const key = crypto.randomBytes(24).toString('base64url');
    const x = { id: crypto.randomBytes(6).toString('hex'), host: n.host, state: 'pending', token: crypto.randomBytes(18).toString('base64url'), keyHash: sha('byod-key:' + key),
      by: tag, createdAt: now(), announce: announce !== false, problem: '', fails: 0, ...(discordId ? { discordId } : {}) };
    d.domains.push(x); log(`${x.host}: claimed${discordId ? ' from Discord' : ''}`); save();
    return { x, key };
  }
  function setAnnounce(x, on) {
    const a = annFor(x);
    if (!on) { x.announce = false; if (a && ['pending', 'sending'].includes(a.status)) { a.status = 'off'; log(`${x.host}: owner turned the announcement off`); } }
    // Turning it on only counts before activation: an active domain is not announced after the fact.
    else if (x.state !== 'active') x.announce = true;
    else throw httpError(409, 'This domain is already active, so it will not be announced now.');
  }
  async function checkNow(x, limitKey) {
    if (now() - (lastCheck.get(x.id) || 0) < minCheckGap) throw httpError(429, 'Just checked. Wait a few seconds and try again.');
    if (!take(checkLimit, limitKey)) throw httpError(429, 'Too many checks. Wait a while and try again.');
    lastCheck.set(x.id, now()); if (lastCheck.size > 5000) lastCheck.clear();
    await advance(x); save();
  }
  // Errors go back as { error: sentence }, the way the page expects.
  async function handlePublic(req, res, route) {
    try { return await pub(req, res, route); }
    catch (e) {
      if (res.headersSent) { res.destroy(); return true; }
      json(res, e.status || (e instanceof SyntaxError ? 400 : 500), { error: e.status ? e.message : e instanceof SyntaxError ? 'That request could not be read.' : 'Something went wrong on the server.' });
      return true;
    }
  }
  async function pub(req, res, route) {
    if (route === '/__byte/byod/echo') {
      // The reverse proxy's own check lands here, on the custom hostname itself.
      const host = String(req.headers.host || '').toLowerCase().split(':')[0], x = liveFor(host);
      const n = new URLSearchParams((req.url.split('?')[1] || '')).get('n') || '';
      if (!x || !allowed(host) || !/^[a-f0-9]{24}$/.test(n) || !(x.nonces || []).includes(n)) return json(res, 404, { error: 'Not found' }), true;
      return json(res, 200, { host, nonce: n }), true;
    }
    if (route === '/__byte/byod/info' && req.method === 'GET') {
      return json(res, 200, mode === 'off' ? { mode: 'off' } : { mode, target: targetHost, needsCode: mode === 'invite', limit: perIp, discord: !!botSecret }), true;
    }
    if (!route.startsWith('/__byte/byod/domains')) return false;
    if (mode === 'off') return json(res, 404, { error: 'Custom domains are not open yet.' }), true;
    const ip = clientIp(req);
    if (!take(lookLimit, ip)) throw httpError(429, 'Too many requests. Wait a little and try again.');
    if (req.method !== 'GET') {
      if (!sameOrigin(req) || req.headers['x-byte-byod'] !== '1') throw httpError(403, 'Not allowed');
    }
    if (route === '/__byte/byod/domains' && req.method === 'POST') {
      const b = JSON.parse((await readBody(req, 2000)) || '{}'); if (!b || typeof b !== 'object') throw new SyntaxError('not an object');
      const { x, key } = create({ host: b.host, code: b.code, announce: b.announce, tag: ipTag(req), limitKey: ip });
      return json(res, 200, { domain: view(x), key }), true;
    }
    const m = /^\/__byte\/byod\/domains\/([a-f0-9]{12})(\/check)?$/.exec(route);
    if (!m) return false;
    const x = auth(req, m[1]);
    if (m[2]) {
      if (req.method !== 'POST') return false;
      await checkNow(x, ip);
      return json(res, 200, { domain: view(x) }), true;
    }
    if (req.method === 'GET') return json(res, 200, { domain: view(x) }), true;
    if (req.method === 'PATCH') {
      const b = JSON.parse((await readBody(req, 500)) || '{}'); if (!b || typeof b !== 'object') throw new SyntaxError('not an object');
      if (typeof b.announce === 'boolean') setAnnounce(x, b.announce);
      save();
      return json(res, 200, { domain: view(x) }), true;
    }
    if (req.method === 'DELETE') {
      if (x.state === 'disabled') return json(res, 403, { error: 'This domain was switched off by the BYTE team. It cannot be removed or added again.' }), true;
      remove(x, 'by its owner'); save(); return json(res, 200, { ok: true }), true;
    }
    return false;
  }

  // ---- the reverse proxy's question: may I get a certificate for this name?
  // Only reachable from this machine itself; a request that came through the proxy from outside carries X-Forwarded-For.
  function handleAsk(req, res) {
    const a = req.socket.remoteAddress || '';
    const local = a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1';
    if (!local || req.headers['x-forwarded-for'] || req.headers.forwarded) { res.writeHead(404); return res.end(); }
    const host = new URLSearchParams(req.url.split('?')[1] || '').get('domain') || '';
    res.writeHead(allowed(host) ? 200 : 403, { 'content-type': 'text/plain', 'cache-control': 'no-store' });
    res.end();
  }

  // ---- owner dashboard
  async function admin(req, res, api, tools) {
    if (!api.startsWith('/byod')) return false;
    if (api === '/byod' && req.method === 'GET') {
      return json(res, 200, { mode, target: targetHost, limit: perIp, bot: { configured: !!botSecret, online: botOnline(), paused: !!d.bot.paused, channelId: d.bot.channelId || '', seenAt: d.bot.seenAt || 0 },
        domains: [...d.domains].reverse().map(x => ({ id: x.id, host: x.host, state: x.state, createdAt: x.createdAt, verifiedAt: x.verifiedAt || 0, cert: x.cert || null, checkedAt: x.checkedAt || 0, problem: x.problem || '', announce: !!x.announce })),
        announcements: [...d.announcements].reverse().slice(0, 300).map(a => ({ id: a.id, host: a.host, status: a.status, at: a.at, attempts: a.attempts, sentAt: a.sentAt, messageId: a.messageId, error: a.error })),
        errors: [...d.errors].reverse(), log: [...d.log].reverse().slice(0, 100) }), true;
    }
    if (api === '/byod/pause' && req.method === 'POST') {
      const b = await tools.readJson(req);
      d.bot.paused = b.paused === true; log(`owner: announcements ${d.bot.paused ? 'paused' : 'resumed'}`); save();
      return json(res, 200, { paused: d.bot.paused }), true;
    }
    let m = /^\/byod\/domains\/([a-f0-9]{12})(?:\/(enable|disable|check))?$/.exec(api);
    if (m) {
      const x = byId(m[1]);
      if (!x) return json(res, 404, { error: 'That domain is gone.' }), true;
      if (!m[2] && req.method === 'DELETE') { remove(x, 'by the owner of BYTE'); save(); return json(res, 200, { ok: true }), true; }
      if (req.method !== 'POST' || !m[2]) return false;
      if (m[2] === 'disable') {
        x.state = 'disabled'; x.problem = 'This domain was switched off by the BYTE team.';
        const a = annFor(x); if (a && ['pending', 'sending'].includes(a.status)) a.status = 'suppressed';
        log(`owner: disabled ${x.host}`);
      } else if (m[2] === 'enable') {
        if (x.state === 'disabled') { x.state = x.verifiedAt ? 'suspended' : 'pending'; x.problem = ''; log(`owner: allowed ${x.host} again`); await advance(x); }
      } else { log(`owner: checked ${x.host}`); await advance(x); }
      save();
      return json(res, 200, { ok: true }), true;
    }
    m = /^\/byod\/announcements\/([a-f0-9]{12}-\d+)\/(suppress|retry|unpost)$/.exec(api);
    if (m && req.method === 'POST') {
      const a = d.announcements.find(o => o.id === m[1]);
      if (!a) return json(res, 404, { error: 'That announcement is gone.' }), true;
      if (m[2] === 'suppress' && ['pending', 'sending', 'failed'].includes(a.status)) { a.status = 'suppressed'; log(`owner: held back the announcement for ${a.host}`); }
      else if (m[2] === 'retry' && ['failed', 'suppressed'].includes(a.status)) {
        const x = byId(a.domainId);
        if (!x || x.state !== 'active') return json(res, 409, { error: 'That domain is not active, so it cannot be announced.' }), true;
        a.status = 'pending'; a.attempts = 0; a.nextAt = now(); a.error = ''; log(`owner: queued the announcement for ${a.host} again`);
      }
      else if (m[2] === 'unpost' && a.status === 'sent' && a.messageId) { a.status = 'deleting'; a.attempts = 0; a.nextAt = now(); log(`owner: asked for the announcement for ${a.host} to be removed`); }
      else return json(res, 409, { error: 'That cannot be done in its current state.' }), true;
      save();
      return json(res, 200, { ok: true }), true;
    }
    return false;
  }

  // ---- the bot's side (its own service; talks to BYTE on the owner port with a shared secret)
  function claim(max = 5) {
    const t = now(), out = [];
    for (const a of d.announcements) {
      if (a.status === 'sending' && t - (a.leaseAt || 0) > LEASE) a.status = a.wasDeleting ? 'deleting' : 'pending';      // the bot went away mid-job
    }
    for (const a of d.announcements) {
      if (out.length >= max) break;
      if ((a.nextAt || 0) > t) continue;
      if (a.status === 'deleting') {
        a.status = 'sending'; a.wasDeleting = true; a.leaseAt = t;
        out.push({ id: a.id, type: 'delete', channelId: a.channelId, messageId: a.messageId });
      } else if (a.status === 'pending') {
        if (d.bot.paused || !d.bot.channelId) continue;         // stays queued
        const x = byId(a.domainId);
        if (!x || x.state !== 'active' || !x.announce) { a.status = x && !x.announce ? 'off' : 'suppressed'; continue; }
        a.status = 'sending'; a.wasDeleting = false; a.leaseAt = t;
        out.push({ id: a.id, type: 'announce', host: a.host, url: 'https://' + a.host + '/', channelId: d.bot.channelId, nonce: sha('byod-nonce:' + a.id).slice(0, 24), ...(x.discordId ? { addedBy: x.discordId } : {}) });
      }
    }
    return out;
  }
  function result(b) {
    const a = d.announcements.find(o => o.id === b.id);
    if (a && ['suppressed', 'off'].includes(a.status) && !a.messageId && b.ok === true && /^\d{5,30}$/.test(String(b.messageId || ''))) {
      // Called off while the bot was already posting it: remember the post and have it taken down.
      a.messageId = String(b.messageId); a.channelId = String(b.channelId || d.bot.channelId || '').replace(/\D/g, '').slice(0, 30);
      a.status = 'deleting'; a.attempts = 0; a.nextAt = now(); a.error = '';
      log(`${a.host}: posted after it was called off, removing it`);
      return { ok: true };
    }
    if (!a || a.status !== 'sending') return { ok: false };                    // late or repeated answer: ignored
    const del = a.wasDeleting === true;
    if (b.ok === true) {
      if (del) { a.status = 'deleted'; a.error = ''; log(`${a.host}: announcement removed from Discord`); }
      else if (/^\d{5,30}$/.test(String(b.messageId || ''))) {
        a.status = 'sent'; a.sentAt = now(); a.messageId = String(b.messageId); a.channelId = String(b.channelId || d.bot.channelId || '').replace(/\D/g, '').slice(0, 30); a.error = '';
        log(`${a.host}: announcement posted`);
      } else return fail(a, del, 'Discord did not confirm the message.', false);
      return { ok: true };
    }
    return fail(a, del, b.error, b.permanent === true);
  }
  function fail(a, del, error, permanent) {
    a.attempts = (a.attempts || 0) + 1;
    a.error = String(error || 'Unknown error').replace(/[\r\n]+/g, ' ').slice(0, 200);
    if (permanent || a.attempts >= MAX_ATTEMPTS) { a.status = del ? 'sent' : 'failed'; botError(`${a.host}: ${del ? 'could not remove' : 'could not post'} the announcement: ${a.error}`); }
    else { a.status = del ? 'deleting' : 'pending'; a.nextAt = now() + BACKOFF[Math.min(a.attempts - 1, BACKOFF.length - 1)]; }
    return { ok: true };
  }
  const counts = () => { const c = {}; for (const a of d.announcements) c[a.status] = (c[a.status] || 0) + 1; return c; };
  async function handleBot(req, res, route) {
    try { return await bot(req, res, route); }
    catch (e) { if (res.headersSent) res.destroy(); else json(res, e.status || 400, { error: e.status ? e.message : 'That request could not be read.' }); return true; }
  }
  async function bot(req, res, route) {
    if (!route.startsWith('/byod-bot/')) return false;
    const given = /^Bearer (.+)$/.exec(String(req.headers.authorization || ''));
    if (!botSecret) return json(res, 503, { error: 'The bot connection is not set up on this server.' }), true;
    if (!given || !same(sha(given[1]), sha(botSecret))) return json(res, 401, { error: 'Not allowed' }), true;
    const body = req.method === 'POST' ? JSON.parse((await readBody(req, 4000)) || '{}') : {};
    const snow = v => String(v || '').replace(/\D/g, '').slice(0, 30);
    const state = () => ({ mode, needsCode: mode === 'invite', target: targetHost, paused: !!d.bot.paused, channelId: d.bot.channelId || '', guildId: d.bot.guildId || '', counts: counts(), active: d.domains.filter(x => x.state === 'active').length });
    if (route === '/byod-bot/hello' && req.method === 'POST') { d.bot.seenAt = now(); d.bot.ready = body.ready === true; save(); return json(res, 200, state()), true; }
    if (route === '/byod-bot/status' && req.method === 'GET') return json(res, 200, state()), true;
    if (route === '/byod-bot/claim' && req.method === 'POST') { d.bot.seenAt = now(); d.bot.ready = true; const jobs = mode === 'off' ? [] : claim(Math.min(10, +body.max || 5)); save(); return json(res, 200, { jobs }), true; }
    if (route === '/byod-bot/result' && req.method === 'POST') { const r = result(body); save(); return json(res, 200, r), true; }
    if (route === '/byod-bot/channel' && req.method === 'POST') { d.bot.channelId = snow(body.channelId); d.bot.guildId = snow(body.guildId); log(`bot: announcement channel ${d.bot.channelId ? 'set' : 'cleared'} by a server admin`); save(); return json(res, 200, state()), true; }
    if (route === '/byod-bot/pause' && req.method === 'POST') { d.bot.paused = body.paused === true; log(`bot: announcements ${d.bot.paused ? 'paused' : 'resumed'} by a server admin`); save(); return json(res, 200, state()), true; }
    // People connecting a domain from Discord (button + pop-up). The Discord account is the owner: no manage key.
    if (route.startsWith('/byod-bot/domains/') && req.method === 'POST') {
      if (mode === 'off') throw httpError(404, 'Custom domains are not open yet.');
      const user = snow(body.userId);
      if (!/^\d{15,22}$/.test(user)) throw httpError(400, 'Bad request');
      const tag = 'discord:' + user, mine = () => d.domains.filter(x => x.by === tag);
      const act = route.slice('/byod-bot/domains/'.length);
      if (act === 'list') return json(res, 200, { domains: mine().map(view), limit: perIp }), true;
      if (act === 'add') { const { x } = create({ host: body.host, code: body.code, announce: body.announce, tag, limitKey: tag, discordId: user }); return json(res, 200, { domain: view(x) }), true; }
      const x = mine().find(o => o.id === String(body.id || ''));
      if (!x) throw httpError(404, 'That domain is not on your list any more.');
      if (act === 'check') { await checkNow(x, tag); return json(res, 200, { domain: view(x) }), true; }
      if (act === 'announce') { setAnnounce(x, body.announce === true); save(); return json(res, 200, { domain: view(x) }), true; }
      if (act === 'remove') {
        if (x.state === 'disabled') throw httpError(403, 'This domain was switched off by the BYTE team. It cannot be removed or added again.');
        remove(x, 'by its owner, from Discord'); save(); return json(res, 200, { ok: true }), true;
      }
      return json(res, 404, { error: 'Not found' }), true;
    }
    if (route === '/byod-bot/error' && req.method === 'POST') { botError(body.text); save(); return json(res, 200, { ok: true }), true; }
    return json(res, 404, { error: 'Not found' }), true;
  }

  let timer = null;
  const start = (everyMs = 6 * 3600e3) => { if (mode === 'off' || timer) return; timer = setInterval(() => recheck().catch(() => {}), everyMs); timer.unref(); };
  const stop = () => { clearInterval(timer); timer = null; };
  const health = () => {
    if (!save()) return { state: 'down', detail: 'Custom domains cannot be saved right now.' };
    const act = d.domains.filter(x => x.state === 'active'), bad = act.filter(x => x.fails > 0).length;
    if (act.length && bad * 2 > act.length) return { state: 'degraded', detail: 'Several connected domains did not pass their last check.' };
    return { state: 'ok', detail: act.length === 1 ? '1 custom domain is connected.' : `${act.length} custom domains are connected.` };
  };
  return { mode, target: targetHost, handlePublic, handleAsk, handleBot, admin, allowed, serves, recheck, start, stop, health, view,
    _db: d, _advance: advance, _claim: claim, _result: result, _save: save };
}

module.exports = { createByod, normalizeHost, isPrivateIp, realProbe, realDns, MAX_ATTEMPTS, BACKOFF };
