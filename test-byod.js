'use strict';
// node --test   Custom domains (BYOD) and the Discord announcement bot, with pretend DNS, a pretend
// reverse proxy check and a pretend Discord. Nothing here talks to the internet or to Discord.
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const test = require('node:test');
const assert = require('node:assert/strict');
const { createByod, normalizeHost, isPrivateIp, MAX_ATTEMPTS } = require('./byod.js');
const { createBot, createApi, loadConfig, buildAnnouncement, safeError } = require('./byod-bot/core.js');
const { createMockDiscord } = require('./byod-bot/mock-discord.js');

const TARGET = 'byte.example.test', TARGET_IP = '203.0.113.10', SECRET = 'test-bot-secret-0123456789';
const GUILD = '111111111111111111', CHANNEL = '222222222222222222';
const open = [];
test.after(() => { for (const s of open) { s.close(); s.closeAllConnections(); } });

// One throwaway BYTE-side BYOD with its own clock, DNS and proxy check.
async function mk(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'byte-byod-test-'));
  const w = { t: 1800000000000, txt: {}, addrs: { [TARGET]: [TARGET_IP] }, cname: {}, probe: { ok: true, validTo: 1900000000000 }, probes: 0, dnsDown: false, dir };
  w.dns = {
    txt: async n => { if (w.dnsDown) throw new Error('dns'); return w.txt[n] || []; },
    addrs: async n => { if (w.dnsDown) throw new Error('dns'); return w.addrs[n] || []; },
    cname: async n => w.cname[n] || [],
  };
  w.byod = createByod({ dataDir: dir, now: () => w.t, mode: 'public', target: TARGET, botSecret: SECRET, allowTestNames: true, minCheckGap: 0, dns: w.dns,
    probe: async (host, nonce) => { w.probes++; return typeof w.probe === 'function' ? w.probe(host, nonce) : w.probe; }, ...extra });
  const readJson = req => new Promise(ok => { let b = ''; req.on('data', d => b += d); req.on('end', () => ok(b ? JSON.parse(b) : {})); });
  const srv = http.createServer(async (req, res) => {
    const route = req.url.split('?')[0];
    try {
      if (route.startsWith('/__byod/')) return w.byod.handleAsk(req, res);
      if (route.startsWith('/byod-bot/')) return void await w.byod.handleBot(req, res, route);
      if (route.startsWith('/admin/api')) { if (await w.byod.admin(req, res, route.slice(10), { readJson }) !== true) { res.writeHead(404); res.end('{}'); } return; }
      if (await w.byod.handlePublic(req, res, route) !== true) { res.writeHead(404); res.end('{}'); }
    } catch (e) { res.writeHead(500); res.end(JSON.stringify({ error: String(e.message) })); }
  });
  await new Promise(r => srv.listen(0, '127.0.0.1', r)); open.push(srv);
  w.base = `http://127.0.0.1:${srv.address().port}`;
  w.ip = '198.51.100.7';
  w.call = async (method, p, body, headers = {}) => {
    const r = await fetch(w.base + p, { method, body: body ? JSON.stringify(body) : undefined,
      headers: { origin: w.base, 'x-byte-byod': '1', 'content-type': 'application/json', 'x-forwarded-for': w.ip, ...headers } });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  w.claim = async (host, o = {}) => { const r = await w.call('POST', '/__byte/byod/domains', { host, ...o }); assert.equal(r.status, 200, JSON.stringify(r.body)); return { ...r.body.domain, key: r.body.key }; };
  w.check = async dm => (await w.call('POST', `/__byte/byod/domains/${dm.id}/check`, null, { 'x-byte-byod-key': dm.key })).body.domain;
  w.setDns = (dm, { txt = true, point = true } = {}) => { w.txt[dm.txtName] = txt ? [dm.txtValue] : []; w.addrs[dm.host] = point ? [TARGET_IP] : []; };
  w.activate = async (host, o) => { const dm = await w.claim(host, o); w.setDns(dm); const v = await w.check(dm); assert.equal(v.state, 'active', v.problem); return { ...v, key: dm.key }; };
  w.admin = async (method, p, body) => { const r = await fetch(w.base + '/admin/api' + p, { method, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, body: await r.json().catch(() => ({})) }; };
  w.ann = host => w.byod._db.announcements.find(a => a.host === host);
  // the bot, with a pretend Discord
  w.discord = createMockDiscord({ channels: { [CHANNEL]: { guildId: GUILD, type: 'text' } } });
  w.logs = [];
  w.newBot = (o = {}) => createBot({ api: createApi({ api: w.base, secret: SECRET }), discord: w.discord, config: { guildId: GUILD, token: 'tok', stateFile: path.join(dir, 'bot-state.json') }, log: x => w.logs.push(x), now: () => w.t, ...o });
  w.bot = w.newBot();
  w.setChannel = () => w.bot.handleCommand({ sub: 'setchannel', isAdmin: true, guildId: GUILD, channelId: CHANNEL });
  return w;
}

// ------------------------------------------------------------ hostnames
test('hostnames: normal names are accepted and normalised', () => {
  assert.equal(normalizeHost('Byte.Mysite.COM.').host, 'byte.mysite.com');
  assert.equal(normalizeHost(' My-Site.Dev ').host, 'my-site.dev');
  assert.equal(normalizeHost('games.school-club.org.').host, 'games.school-club.org');
  assert.equal(normalizeHost('bücher.de').host, 'xn--bcher-kva.de');
});
test('hostnames: invalid and malicious ones are refused', () => {
  const bad = ['', ' ', 'localhost', 'byte', '127.0.0.1', '10.0.0.9', '[::1]', '2130706433', '0x7f000001', '192.168.1.1.', 'printer.local', 'nas.lan', 'thing.internal', 'router.home.arpa',
    'https://evil.com', 'evil.com/path', 'evil.com:8443', 'user@evil.com', 'evil.com?x=1', 'evil.com#x', '*.evil.com', 'a..b.com', '-bad.com', 'bad-.com', 'bad_name.com', 'evil.com\nhost: other',
    'evil.com evil.org', '@everyone.com/../', '<script>.com', 'a.' + 'b'.repeat(64) + '.com', 'x'.repeat(250) + '.com', 'site.123', 'example.com', 'foo.onion', 'evil.com\\@good.com', '..', '.com'];
  for (const h of bad) assert.ok(normalizeHost(h).error, 'should refuse ' + JSON.stringify(h));
  assert.ok(normalizeHost('Apps.Mine.net', { reserved: ['apps.mine.net'] }).error, 'BYTE’s own address');
  assert.ok(normalizeHost('x.games.mine.net', { reserved: ['.games.mine.net'] }).error, 'anything under a reserved name');
  assert.equal(normalizeHost('other.mine.net', { reserved: ['apps.mine.net', '.games.mine.net'] }).host, 'other.mine.net');
  for (const ip of ['10.1.2.3', '127.0.0.1', '192.168.0.9', '172.20.1.1', '169.254.1.1', '100.64.0.1', '::1', 'fe80::1', 'fd00::1', '::ffff:10.0.0.1', '0.0.0.0', 'nonsense']) assert.equal(isPrivateIp(ip), true, ip);
  for (const ip of ['203.0.113.10', '8.8.8.8', '2606:4700::1111']) assert.equal(isPrivateIp(ip), false, ip);
});

// ------------------------------------------------------------ connecting a domain
test('off by default: nothing is reachable and nothing is allowed', async () => {
  for (const extra of [{ mode: 'off' }, { mode: undefined }, { mode: 'public', target: '' }, { mode: 'invite', inviteCode: '' }, { mode: 'nonsense' }]) {
    const w = await mk(extra);
    assert.equal(w.byod.mode, 'off');
    assert.deepEqual((await w.call('GET', '/__byte/byod/info')).body, { mode: 'off' });
    assert.equal((await w.call('POST', '/__byte/byod/domains', { host: 'mine.test' })).status, 404);
    w.byod._db.domains.push({ id: 'aaaaaaaaaaaa', host: 'old.test', state: 'active' });
    assert.equal(w.byod.allowed('old.test'), false); assert.equal(w.byod.serves('old.test'), false);
    assert.equal((await fetch(w.base + '/__byod/ask?domain=old.test')).status, 403);
  }
});
test('the whole path: claim, TXT check, pointing, HTTPS, active, announcement queued', async () => {
  const w = await mk();
  const info = (await w.call('GET', '/__byte/byod/info')).body;
  assert.deepEqual(info, { mode: 'public', target: TARGET, needsCode: false, limit: 3, discord: true });
  const dm = await w.claim('Play.Mine.TEST');
  assert.equal(dm.host, 'play.mine.test'); assert.equal(dm.state, 'pending'); assert.equal(dm.announce, true);
  assert.equal(dm.txtName, '_byte-verify.play.mine.test'); assert.match(dm.txtValue, /^byte-verify=[\w-]{20,}$/); assert.equal(dm.target, TARGET);
  assert.ok(dm.key.length >= 30);
  assert.ok(!JSON.stringify(w.byod._db).includes(dm.key), 'the manage key itself is not stored, only its hash');
  assert.equal(w.byod.allowed(dm.host), false, 'no certificate for an unverified name');
  // no TXT yet
  let v = await w.check(dm);
  assert.equal(v.state, 'pending'); assert.match(v.problem, /TXT record was not found/); assert.equal(w.probes, 0);
  // a wrong TXT value
  w.txt[dm.txtName] = ['byte-verify=someone-elses-value']; v = await w.check(dm);
  assert.equal(v.state, 'pending');
  // right TXT, not pointed yet
  w.setDns(dm, { point: false }); v = await w.check(dm);
  assert.equal(v.state, 'verified'); assert.match(v.problem, /does not point anywhere yet/); assert.equal(w.probes, 0);
  assert.equal(w.byod.allowed(dm.host), true, 'verified: the proxy may now fetch its certificate');
  assert.equal(w.byod.serves(dm.host), false, 'but BYTE is not served there yet');
  assert.equal(w.ann(dm.host), undefined, 'nothing announced before the domain really works');
  // pointed somewhere else
  w.addrs[dm.host] = ['198.51.100.99']; v = await w.check(dm);
  assert.equal(v.state, 'verified'); assert.match(v.problem, /points somewhere else/);
  // pointed at a private address
  w.addrs[dm.host] = ['10.0.0.9']; v = await w.check(dm);
  assert.equal(v.state, 'verified'); assert.match(v.problem, /private address/); assert.equal(w.probes, 0);
  // pointed right, certificate not there yet (failed HTTPS)
  w.setDns(dm); w.probe = { ok: false, error: 'cert' }; v = await w.check(dm);
  assert.equal(v.state, 'verified'); assert.match(v.problem, /certificate for your domain is not ready/); assert.deepEqual(v.cert, { ok: false, validTo: 0 });
  assert.equal(w.ann(dm.host), undefined);
  // routed to some other server
  w.probe = { ok: false, routed: true }; v = await w.check(dm);
  assert.equal(v.state, 'verified'); assert.match(v.problem, /not this BYTE/);
  // all good
  w.probe = { ok: true, validTo: 1900000000000 }; v = await w.check(dm);
  assert.equal(v.state, 'active'); assert.equal(v.problem, ''); assert.deepEqual(v.cert, { ok: true, validTo: 1900000000000 });
  assert.equal(w.byod.serves(dm.host), true);
  assert.equal(w.ann(dm.host).status, 'pending');
  assert.equal(v.note, 'Your domain is active. The Discord announcement is waiting for the bot to reconnect.', 'no bot has called in yet');
  // a CNAME to the target counts as pointing here even when the addresses differ
  const d2 = await w.claim('cname.mine.test'); w.setDns(d2); w.addrs[d2.host] = ['198.51.100.5']; w.cname[d2.host] = [TARGET];
  assert.equal((await w.check(d2)).state, 'active');
});
test('the proxy’s own check: the nonce echo only works for that domain and that check', async () => {
  const w = await mk();
  const dm = await w.claim('echo.mine.test'); w.setDns(dm);
  let seen = null;
  w.probe = async (host, nonce) => {
    const ok = await fetch(w.base + '/__byte/byod/echo?n=' + nonce, { headers: { host } }).catch(() => null);
    // fetch cannot set Host, so ask the handler the way the proxy would: straight over http
    seen = await new Promise(done => http.get({ host: '127.0.0.1', port: new URL(w.base).port, path: '/__byte/byod/echo?n=' + nonce, headers: { host } }, r => { let b = ''; r.on('data', x => b += x); r.on('end', () => done({ status: r.statusCode, body: JSON.parse(b) })); }));
    const wrong = await new Promise(done => http.get({ host: '127.0.0.1', port: new URL(w.base).port, path: '/__byte/byod/echo?n=' + 'a'.repeat(24), headers: { host } }, r => { r.resume(); done(r.statusCode); }));
    const other = await new Promise(done => http.get({ host: '127.0.0.1', port: new URL(w.base).port, path: '/__byte/byod/echo?n=' + nonce, headers: { host: 'other.mine.test' } }, r => { r.resume(); done(r.statusCode); }));
    assert.equal(wrong, 404); assert.equal(other, 404); void ok;
    return { ok: seen.status === 200 && seen.body.host === host && seen.body.nonce === nonce, validTo: 1 };
  };
  assert.equal((await w.check(dm)).state, 'active');
  assert.equal(seen.status, 200);
});
test('failed verification never activates, never announces, never allows a certificate', async () => {
  const w = await mk();
  const dm = await w.claim('nope.mine.test'); w.addrs[dm.host] = [TARGET_IP];
  for (let i = 0; i < 5; i++) assert.equal((await w.check(dm)).state, 'pending');
  assert.equal(w.byod.allowed(dm.host), false); assert.equal(w.probes, 0); assert.equal(w.byod._db.announcements.length, 0);
  w.dnsDown = true;
  assert.match((await w.check(dm)).problem, /DNS lookup did not work/);
});
test('the manage key: without it (or with someone else’s) a domain cannot be seen, checked, changed or removed', async () => {
  const w = await mk();
  const a = await w.claim('a.mine.test'), b = await w.claim('b.mine.test');
  for (const key of [undefined, '', 'guess', b.key]) {
    const h = key === undefined ? {} : { 'x-byte-byod-key': key };
    assert.equal((await w.call('GET', `/__byte/byod/domains/${a.id}`, null, h)).status, 404);
    assert.equal((await w.call('POST', `/__byte/byod/domains/${a.id}/check`, null, h)).status, 404);
    assert.equal((await w.call('PATCH', `/__byte/byod/domains/${a.id}`, { announce: false }, h)).status, 404);
    assert.equal((await w.call('DELETE', `/__byte/byod/domains/${a.id}`, null, h)).status, 404);
  }
  assert.equal((await w.call('GET', `/__byte/byod/domains/${a.id}`, null, { 'x-byte-byod-key': a.key })).body.domain.host, 'a.mine.test');
  // other websites cannot drive this for a visitor
  assert.equal((await w.call('POST', '/__byte/byod/domains', { host: 'c.mine.test' }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await w.call('POST', '/__byte/byod/domains', { host: 'c.mine.test' }, { 'x-byte-byod': '' })).status, 403);
  assert.equal((await w.call('DELETE', `/__byte/byod/domains/${a.id}`, null, { 'x-byte-byod-key': a.key, origin: 'https://evil.example' })).status, 403);
  assert.equal((await w.call('DELETE', `/__byte/byod/domains/${a.id}`, null, { 'x-byte-byod-key': a.key })).status, 200);
  assert.equal(w.byod._db.domains.length, 1);
});
test('takeover: claiming someone else’s connected domain changes nothing unless you control its DNS', async () => {
  const w = await mk();
  const owner = await w.activate('club.mine.test');
  w.ip = '198.51.100.66';
  const thief = await w.claim('club.mine.test');
  assert.notEqual(thief.txtValue, owner.txtValue, 'every claim gets its own value');
  for (let i = 0; i < 3; i++) assert.equal((await w.check(thief)).state, 'pending');
  assert.equal(w.byod.serves('club.mine.test'), true);
  assert.equal((await w.call('GET', `/__byte/byod/domains/${owner.id}`, null, { 'x-byte-byod-key': owner.key })).body.domain.state, 'active');
  assert.equal((await w.call('DELETE', `/__byte/byod/domains/${owner.id}`, null, { 'x-byte-byod-key': thief.key })).status, 404);
  // the domain is sold: the new DNS owner publishes their own value and takes over; the old record goes
  w.txt['_byte-verify.club.mine.test'] = [thief.txtValue];
  assert.equal((await w.check(thief)).state, 'active');
  assert.equal(w.byod._db.domains.filter(x => x.host === 'club.mine.test').length, 1);
  assert.equal((await w.call('GET', `/__byte/byod/domains/${owner.id}`, null, { 'x-byte-byod-key': owner.key })).status, 404);
});
test('BYTE’s own addresses and unrelated domains cannot be affected', async () => {
  const w = await mk({ reserved: ['apps.mine.test', '.games.mine.test'] });
  for (const h of [TARGET, 'apps.mine.test', 'x.games.mine.test', 'games.mine.test']) assert.equal((await w.call('POST', '/__byte/byod/domains', { host: h })).status, 400, h);
  const dm = await w.activate('one.mine.test');
  // the certificate question: only this exact, verified name
  const ask = async (h, headers = {}) => (await fetch(w.base + '/__byod/ask?domain=' + encodeURIComponent(h), { headers })).status;
  assert.equal(await ask('one.mine.test'), 200);
  for (const h of ['two.mine.test', 'sub.one.mine.test', 'mine.test', 'apps.mine.test', TARGET, 'ONE.MINE.TEST.evil.com', '', '*.mine.test', '10.0.0.9', 'localhost']) assert.equal(await ask(h), 403, h);
  assert.equal(await ask('ONE.mine.test.'), 200, 'same name, written differently');
  // someone on the internet asking through the proxy gets nothing, even for a real domain
  assert.equal(await ask('one.mine.test', { 'x-forwarded-for': '198.51.100.7' }), 404);
  assert.equal(await ask('one.mine.test', { forwarded: 'for=198.51.100.7' }), 404);
  assert.equal((await w.call('GET', `/__byte/byod/domains/${dm.id}`, null, { 'x-byte-byod-key': dm.key })).body.domain.state, 'active');
});
test('limits: domains per person, tries per hour, body size', async () => {
  const w = await mk({ perIp: 2 });
  await w.claim('l1.mine.test'); await w.claim('l2.mine.test');
  const r = await w.call('POST', '/__byte/byod/domains', { host: 'l3.mine.test' });
  assert.equal(r.status, 429); assert.match(r.body.error, /up to 2 domains/);
  w.ip = '198.51.100.8';
  let last;
  for (let i = 0; i < 8; i++) { last = await w.call('POST', '/__byte/byod/domains', { host: 'not a host' }); }
  assert.equal(last.status, 400, 'bad names do not use up tries');
  const a = await w.claim('m1.mine.test');
  await w.call('DELETE', `/__byte/byod/domains/${a.id}`, null, { 'x-byte-byod-key': a.key });
  for (let i = 0; i < 5; i++) { const x = await w.claim(`n${i}.mine.test`); await w.call('DELETE', `/__byte/byod/domains/${x.id}`, null, { 'x-byte-byod-key': x.key }); }
  assert.equal((await w.call('POST', '/__byte/byod/domains', { host: 'm9.mine.test' })).status, 429, 'more than 6 new domains an hour from one address');
  w.t += 3700e3;
  await w.claim('m9.mine.test');
  assert.equal((await w.call('POST', '/__byte/byod/domains', { host: 'x'.repeat(5000) + '.test' })).status, 413);
  const w2 = await mk({ minCheckGap: 10000 });
  const dm = await w2.claim('gap.mine.test');
  await w2.check(dm);
  assert.equal((await w2.call('POST', `/__byte/byod/domains/${dm.id}/check`, null, { 'x-byte-byod-key': dm.key })).status, 429, 'checks cannot be hammered');
});
test('invite mode needs the code', async () => {
  const w = await mk({ mode: 'invite', inviteCode: 'let-me-in-42' });
  assert.equal((await w.call('GET', '/__byte/byod/info')).body.needsCode, true);
  assert.equal((await w.call('POST', '/__byte/byod/domains', { host: 'i.mine.test' })).status, 403);
  assert.equal((await w.call('POST', '/__byte/byod/domains', { host: 'i.mine.test', code: 'wrong' })).status, 403);
  await w.claim('i.mine.test', { code: 'let-me-in-42' });
});
test('recheck: a domain that loses its TXT record or stops pointing here is suspended, and comes back when fixed', async () => {
  const w = await mk();
  const dm = await w.activate('keep.mine.test');
  await w.byod.recheck(); assert.equal(w.byod._db.domains[0].state, 'active');
  w.dnsDown = true; for (let i = 0; i < 5; i++) await w.byod.recheck();
  assert.equal(w.byod._db.domains[0].state, 'active', 'a DNS outage on our side is not held against the domain');
  w.dnsDown = false; w.txt[dm.txtName] = [];
  await w.byod.recheck(); await w.byod.recheck();
  assert.equal(w.byod._db.domains[0].state, 'active'); assert.match(w.byod._db.domains[0].problem, /TXT record is gone/);
  await w.byod.recheck();
  assert.equal(w.byod._db.domains[0].state, 'suspended');
  assert.equal(w.byod.serves(dm.host), false); assert.equal(w.byod.allowed(dm.host), false, 'no certificate renewals either');
  assert.equal((await w.check(dm)).state, 'suspended');
  w.setDns(dm);
  assert.equal((await w.check(dm)).state, 'active');
  assert.equal(w.byod._db.announcements.length, 1, 'coming back is not announced a second time');
  // unverified claims are tidied away after a week
  const p = await w.claim('stale.mine.test'); w.t += 8 * 86400e3; await w.byod.recheck();
  assert.equal(w.byod._db.domains.some(x => x.id === p.id), false);
});

// ------------------------------------------------------------ announcements and the bot
test('activation with announcements on: queued, posted by the bot, recorded only after Discord confirms', async () => {
  const w = await mk();
  await w.bot.tick();
  assert.match(await w.setChannel(), /will be announced in <#222222222222222222>/);
  const dm = await w.activate('yes.mine.test');
  assert.equal(dm.note, 'Your domain is active. A Discord announcement is queued.'); assert.equal(dm.discord, 'queued');
  assert.equal(w.ann(dm.host).status, 'pending'); assert.equal(w.ann(dm.host).messageId, '');
  assert.equal(await w.bot.tick(), 'ok');
  assert.equal(w.discord.sent.length, 1);
  const a = w.ann(dm.host), msg = w.discord.sent[0];
  assert.equal(a.status, 'sent'); assert.equal(a.messageId, msg.id); assert.equal(a.channelId, CHANNEL); assert.equal(a.sentAt, w.t); assert.equal(a.attempts, 0);
  const saved = JSON.parse(fs.readFileSync(path.join(w.dir, 'byod.json'), 'utf8')).announcements[0];
  assert.equal(saved.status, 'sent'); assert.equal(saved.messageId, msg.id);
  const v = (await w.call('GET', `/__byte/byod/domains/${dm.id}`, null, { 'x-byte-byod-key': dm.key })).body.domain;
  assert.equal(v.note, 'Your domain is active. The Discord announcement was posted.'); assert.equal(v.discord, 'posted');
  // what was posted
  const e = msg.message.embeds[0];
  assert.equal(e.title, '🌐 New BYTE BYOD Link!'); assert.equal(e.color, 0x22d3ee);
  assert.deepEqual(e.fields.map(f => [f.name, f.value]), [['Website', 'https://yes.mine.test/'], ['Status', '✅ Verified and online'], ['Powered by', 'BYTE']]);
  assert.match(e.footer.text, /Community-submitted.*Not run or endorsed by BYTE/);
  assert.deepEqual(msg.message.components[0].components[0], { type: 2, style: 5, label: 'Open BYTE', url: 'https://yes.mine.test/' });
  assert.deepEqual(msg.message.allowedMentions, { parse: [] });
  const text = JSON.stringify(msg.message);
  for (const secret of [dm.key, dm.txtValue, w.ip, SECRET, dm.id]) assert.ok(!text.includes(secret), 'nothing private in the post');
  // nothing more happens on later ticks
  await w.bot.tick(); await w.bot.tick();
  assert.equal(w.discord.sent.length, 1);
});
test('activation with announcements off: nothing is ever posted', async () => {
  const w = await mk();
  await w.bot.tick(); await w.setChannel();
  const dm = await w.activate('quiet.mine.test', { announce: false });
  assert.equal(dm.note, 'Your domain is active. Discord announcements are disabled for this domain.'); assert.equal(dm.discord, 'off');
  assert.equal(w.ann(dm.host).status, 'off');
  await w.bot.tick();
  assert.equal(w.discord.sent.length, 0);
  // and it cannot be switched on after the fact
  assert.equal((await w.call('PATCH', `/__byte/byod/domains/${dm.id}`, { announce: true }, { 'x-byte-byod-key': dm.key })).status, 409);
});
test('the toggle can be changed before activation, and turning it off afterwards cancels a waiting post', async () => {
  const w = await mk();
  const a = await w.claim('t1.mine.test', { announce: false });
  assert.equal((await w.call('PATCH', `/__byte/byod/domains/${a.id}`, { announce: true }, { 'x-byte-byod-key': a.key })).body.domain.announce, true);
  w.setDns(a); assert.equal((await w.check(a)).state, 'active');
  assert.equal(w.ann(a.host).status, 'pending');
  assert.equal((await w.call('PATCH', `/__byte/byod/domains/${a.id}`, { announce: false }, { 'x-byte-byod-key': a.key })).body.domain.discord, 'off');
  assert.equal(w.ann(a.host).status, 'off');
  await w.bot.tick(); await w.setChannel(); await w.bot.tick();
  assert.equal(w.discord.sent.length, 0);
});
test('duplicate activation events: one domain, one announcement, however often it is checked or claimed', async () => {
  const w = await mk();
  await w.bot.tick(); await w.setChannel();
  const dm = await w.activate('once.mine.test');
  for (let i = 0; i < 4; i++) await w.check(dm);
  await w.admin('POST', `/byod/domains/${dm.id}/check`);
  assert.equal(w.byod._db.announcements.length, 1);
  // two bots (or one bot twice) asking at the same moment: the job is handed out once
  const [j1, j2] = [w.byod._claim(5), w.byod._claim(5)];
  assert.equal(j1.length, 1); assert.equal(j2.length, 0);
  assert.equal(w.byod._result({ id: j1[0].id, ok: true, messageId: '123456789012345678', channelId: CHANNEL }).ok, true);
  assert.equal(w.byod._result({ id: j1[0].id, ok: true, messageId: '999999999999999999', channelId: CHANNEL }).ok, false, 'a repeated result is ignored');
  assert.equal(w.ann(dm.host).messageId, '123456789012345678');
  for (let i = 0; i < 3; i++) { await w.check(dm); await w.bot.tick(); }
  assert.equal(w.discord.sent.length, 0); assert.equal(w.byod._db.announcements.length, 1);
});
test('Discord outage: activation is not blocked, the post waits and goes out when Discord is back', async () => {
  const w = await mk();
  await w.bot.tick(); await w.setChannel();
  w.discord.online = false;
  assert.equal(await w.bot.tick(), 'no-discord');
  const dm = await w.activate('storm.mine.test');
  assert.equal(dm.state, 'active');
  assert.equal(dm.note, 'Your domain is active. The Discord announcement is waiting for the bot to reconnect.');
  for (let i = 0; i < 3; i++) { w.t += 30000; assert.equal(await w.bot.tick(), 'no-discord'); }
  assert.equal(w.ann(dm.host).status, 'pending'); assert.equal(w.ann(dm.host).attempts, 0, 'waiting for Discord does not use up tries');
  w.discord.online = true; await w.bot.tick();
  assert.equal(w.ann(dm.host).status, 'sent'); assert.equal(w.discord.sent.length, 1);
});
test('no bot at all (no credentials yet): domains still activate, posts wait in the queue', async () => {
  const w = await mk({ botSecret: '' });
  const dm = await w.activate('early.mine.test');
  assert.equal(dm.note, 'Your domain is active. The Discord announcement is waiting for the bot to reconnect.');
  assert.equal(w.ann(dm.host).status, 'pending');
  assert.equal((await fetch(w.base + '/byod-bot/claim', { method: 'POST', headers: { authorization: 'Bearer anything' } })).status, 503);
});
test('queue retry: failures back off, give up after the limit, are visible to the owner and can be retried', async () => {
  const w = await mk();
  await w.bot.tick(); await w.setChannel();
  const dm = await w.activate('retry.mine.test');
  w.discord.failWith = Object.assign(new Error('Missing Permissions'), { code: 50013 });
  await w.bot.tick();
  let a = w.ann(dm.host);
  assert.equal(a.status, 'pending'); assert.equal(a.attempts, 1); assert.equal(a.nextAt, w.t + 60000); assert.match(a.error, /50013.*Missing Permissions/);
  await w.bot.tick(); assert.equal(a.attempts, 1, 'not tried again before its time');
  const waits = [];
  for (let i = 2; i <= MAX_ATTEMPTS; i++) { waits.push(a.nextAt - w.t); w.t = a.nextAt + 1; await w.bot.tick(); assert.equal(a.attempts, i); }
  assert.deepEqual(waits, [60e3, 5 * 60e3, 15 * 60e3, 3600e3, 6 * 3600e3], 'each wait is longer than the last');
  assert.equal(a.status, 'failed');
  w.t += 86400e3; await w.bot.tick(); assert.equal(a.attempts, MAX_ATTEMPTS, 'no more tries after giving up');
  const dash = (await w.admin('GET', '/byod')).body;
  assert.equal(dash.announcements[0].status, 'failed'); assert.match(dash.errors[0].text, /retry\.mine\.test: could not post/);
  const v = (await w.call('GET', `/__byte/byod/domains/${dm.id}`, null, { 'x-byte-byod-key': dm.key })).body.domain;
  assert.equal(v.state, 'active'); assert.equal(v.discord, 'failed'); assert.equal(v.note, 'Your domain is active. The Discord announcement could not be posted.');
  // the owner fixes the permission and presses "Try again"
  w.discord.failWith = null;
  assert.equal((await w.admin('POST', `/byod/announcements/${a.id}/retry`)).status, 200);
  await w.bot.tick();
  assert.equal(a.status, 'sent'); assert.equal(w.discord.sent.length, 1);
});
test('bot restart: a post made just before a crash is not made twice', async () => {
  const w = await mk();
  await w.bot.tick(); await w.setChannel();
  const dm = await w.activate('crash.mine.test');
  // the bot posts, then BYTE cannot be told (BYTE restarting, bot killed...)
  const api = createApi({ api: w.base, secret: SECRET }); let block = true;
  const flaky = { ...api, result: r => (block ? Promise.reject(new Error('BYTE answered 502')) : api.result(r)) };
  const b1 = w.newBot({ api: flaky });
  await b1.tick();
  assert.equal(w.discord.sent.length, 1); assert.equal(w.ann(dm.host).status, 'sending', 'BYTE does not know yet, and does not claim it was posted');
  assert.equal(Object.keys(b1._done()).length, 1);
  // a brand new bot process starts, reads what the old one wrote down, and reports instead of posting again
  block = false;
  const b2 = w.newBot();
  assert.equal(Object.keys(b2._done()).length, 1);
  w.t += 5 * 60e3;                                           // long enough that BYTE would hand the job out again
  await b2.tick(); await b2.tick();
  assert.equal(w.discord.sent.length, 1); assert.equal(w.ann(dm.host).status, 'sent'); assert.equal(w.ann(dm.host).messageId, w.discord.sent[0].id);
  // and if even the note on disk is lost, Discord's own repeat protection (the nonce) is the last line
  const d3 = await w.activate('crash2.mine.test');
  const b3 = w.newBot({ api: { ...api, result: () => Promise.reject(new Error('down')) }, config: { guildId: GUILD, stateFile: '' } });
  await b3.tick(); assert.equal(w.discord.sent.length, 2);
  w.t += 5 * 60e3;
  const b4 = w.newBot({ config: { guildId: GUILD, stateFile: '' } });
  await b4.tick();
  assert.equal(w.discord.sent.length, 2); assert.equal(w.ann(d3.host).status, 'sent');
});
test('missing channel: posts wait until an admin picks one; a channel the bot cannot post in is refused', async () => {
  const w = await mk();
  await w.bot.tick();
  const dm = await w.activate('nochan.mine.test');
  assert.equal(dm.note, 'Your domain is active. The Discord announcement is waiting for the bot to reconnect.');
  for (let i = 0; i < 3; i++) await w.bot.tick();
  assert.equal(w.ann(dm.host).status, 'pending'); assert.equal(w.ann(dm.host).attempts, 0); assert.equal(w.discord.sent.length, 0);
  assert.match(await w.bot.handleCommand({ sub: 'test', isAdmin: true, guildId: GUILD }), /No channel is set yet/);
  assert.match(await w.bot.handleCommand({ sub: 'status', isAdmin: true, guildId: GUILD }), /Channel: not set/);
  w.discord.channels['333333333333333333'] = { guildId: GUILD, type: 'text', missing: ['SendMessages', 'EmbedLinks'] };
  assert.match(await w.bot.handleCommand({ sub: 'setchannel', isAdmin: true, guildId: GUILD, channelId: '333333333333333333' }), /missing: SendMessages, EmbedLinks/);
  w.discord.channels['444444444444444444'] = { guildId: GUILD, type: 'voice' };
  assert.match(await w.bot.handleCommand({ sub: 'setchannel', isAdmin: true, guildId: GUILD, channelId: '444444444444444444' }), /normal text or announcement channel/);
  w.discord.channels['555555555555555555'] = { guildId: '999999999999999999', type: 'text' };
  assert.match(await w.bot.handleCommand({ sub: 'setchannel', isAdmin: true, guildId: GUILD, channelId: '555555555555555555' }), /in this server/);
  assert.match(await w.bot.handleCommand({ sub: 'setchannel', isAdmin: true, guildId: GUILD, channelId: '666666666666666666' }), /cannot post there/);
  assert.equal(w.byod._db.bot.channelId, '');
  await w.setChannel(); await w.bot.tick();
  assert.equal(w.ann(dm.host).status, 'sent');
  // the channel is deleted later: the next post fails, is retried, and shows up for the owner
  delete w.discord.channels[CHANNEL];
  const d2 = await w.activate('nochan2.mine.test'); await w.bot.tick();
  assert.equal(w.ann(d2.host).status, 'pending'); assert.match(w.ann(d2.host).error, /10003/);
  assert.match(await w.bot.handleCommand({ sub: 'status', isAdmin: true, guildId: GUILD }), /Problem: I cannot post in the channel/);
});
test('missing credentials: the bot says what is missing and does not start', () => {
  let c = loadConfig({});
  assert.equal(c.ok, false); assert.deepEqual(c.missing, ['DISCORD_BOT_TOKEN', 'DISCORD_APPLICATION_ID', 'DISCORD_GUILD_ID', 'BYOD_BOT_SECRET']);
  c = loadConfig({ DISCORD_BOT_TOKEN: 'x', DISCORD_APPLICATION_ID: 'not-a-number', DISCORD_GUILD_ID: GUILD, BYOD_BOT_SECRET: 's', BYTE_API: 'ftp://x' });
  assert.equal(c.ok, false); assert.deepEqual(c.bad, ['DISCORD_APPLICATION_ID', 'BYTE_API']);
  c = loadConfig({ DISCORD_BOT_TOKEN: ' tok ', DISCORD_APPLICATION_ID: '123456789012345678', DISCORD_GUILD_ID: GUILD, BYOD_BOT_SECRET: 's' });
  assert.equal(c.ok, true); assert.equal(c.config.token, 'tok'); assert.equal(c.config.api, 'http://127.0.0.1:8901'); assert.equal(c.config.pollMs, 20000);
  const r = require('child_process').spawnSync(process.execPath, [path.join(__dirname, 'byod-bot', 'index.js')], { env: { PATH: process.env.PATH, BYOD_BOT_STATE: path.join(os.tmpdir(), 'x') }, cwd: os.tmpdir(), encoding: 'utf8' });
  if (!fs.existsSync(path.join(__dirname, 'byod-bot', '.env'))) { assert.equal(r.status, 78); assert.match(r.stderr, /not set up yet/); assert.match(r.stderr, /Missing DISCORD_BOT_TOKEN/); }
  // no secrets in the repository's example file
  const ex = fs.readFileSync(path.join(__dirname, 'byod-bot', '.env.example'), 'utf8');
  for (const line of ex.split('\n')) { const m = /^(DISCORD_BOT_TOKEN|DISCORD_APPLICATION_ID|DISCORD_GUILD_ID|BYOD_BOT_SECRET)=(.*)$/.exec(line); if (m) assert.equal(m[2], '', m[1] + ' must be empty in .env.example'); }
});
test('the bot API needs the shared secret', async () => {
  const w = await mk();
  for (const h of [{}, { authorization: 'Bearer wrong' }, { authorization: SECRET }, { authorization: 'Bearer ' }]) {
    for (const [m, p] of [['POST', 'claim'], ['POST', 'hello'], ['GET', 'status'], ['POST', 'channel'], ['POST', 'pause'], ['POST', 'result']]) {
      assert.equal((await fetch(w.base + '/byod-bot/' + p, { method: m, headers: h })).status, 401, p);
    }
  }
  assert.equal((await fetch(w.base + '/byod-bot/status', { headers: { authorization: 'Bearer ' + SECRET } })).status, 200);
  assert.equal((await fetch(w.base + '/byod-bot/nothing', { headers: { authorization: 'Bearer ' + SECRET } })).status, 404);
});
test('unauthorized commands: only admins of the BYTE server can use /byod', async () => {
  const w = await mk();
  await w.bot.tick();
  for (const sub of ['setchannel', 'status', 'test', 'pause', 'resume']) {
    assert.match(await w.bot.handleCommand({ sub, isAdmin: false, guildId: GUILD, channelId: CHANNEL }), /Only server admins/);
    assert.match(await w.bot.handleCommand({ sub, guildId: GUILD, channelId: CHANNEL }), /Only server admins/);
    assert.match(await w.bot.handleCommand({ sub, isAdmin: 'yes', guildId: GUILD, channelId: CHANNEL }), /Only server admins/);
    assert.match(await w.bot.handleCommand({ sub, isAdmin: true, guildId: '999999999999999999', channelId: CHANNEL }), /only works in the BYTE server/);
    assert.match(await w.bot.handleCommand({ sub, isAdmin: true, channelId: CHANNEL }), /only works in the BYTE server/);
  }
  assert.equal(w.byod._db.bot.channelId, ''); assert.equal(w.byod._db.bot.paused, false); assert.equal(w.discord.sent.length, 0);
});
test('/byod pause, resume, status and test', async () => {
  const w = await mk();
  await w.bot.tick(); await w.setChannel();
  assert.match(await w.bot.handleCommand({ sub: 'pause', isAdmin: true, guildId: GUILD }), /paused/);
  const dm = await w.activate('paused.mine.test');
  assert.equal(dm.discord, 'waiting');
  await w.bot.tick(); await w.bot.tick();
  assert.equal(w.discord.sent.length, 0); assert.equal(w.ann(dm.host).status, 'pending');
  const st = await w.bot.handleCommand({ sub: 'status', isAdmin: true, guildId: GUILD });
  assert.match(st, /Announcements: paused/); assert.match(st, /waiting 1/); assert.match(st, /open \(1 active\)/);
  assert.match(await w.bot.handleCommand({ sub: 'test', isAdmin: true, guildId: GUILD }), /Test message posted/);
  assert.equal(w.discord.sent.length, 1); assert.match(w.discord.sent[0].message.embeds[0].title, /bot test/); assert.deepEqual(w.discord.sent[0].message.allowedMentions, { parse: [] });
  assert.match(await w.bot.handleCommand({ sub: 'resume', isAdmin: true, guildId: GUILD }), /running again/);
  await w.bot.tick();
  assert.equal(w.ann(dm.host).status, 'sent'); assert.equal(w.discord.sent.length, 2);
  assert.match(w.byod._db.log.map(l => l.text).join('\n'), /bot: announcements paused by a server admin/);
});
test('suppression: the owner can hold a post back, and remove one that was posted', async () => {
  const w = await mk();
  await w.bot.tick(); await w.setChannel();
  const a = await w.activate('hold.mine.test');
  assert.equal((await w.admin('POST', `/byod/announcements/${w.ann(a.host).id}/suppress`)).status, 200);
  await w.bot.tick();
  assert.equal(w.discord.sent.length, 0); assert.equal(w.ann(a.host).status, 'suppressed');
  assert.match((await w.call('GET', `/__byte/byod/domains/${a.id}`, null, { 'x-byte-byod-key': a.key })).body.domain.note, /held back/);
  // a posted one is taken down
  const b = await w.activate('gone.mine.test'); await w.bot.tick();
  assert.equal(w.discord.sent.length, 1);
  assert.equal((await w.admin('POST', `/byod/announcements/${w.ann(b.host).id}/unpost`)).status, 200);
  assert.equal(w.ann(b.host).status, 'deleting');
  await w.bot.tick();
  assert.equal(w.discord.sent.length, 0); assert.deepEqual(w.discord.removed.length, 1); assert.equal(w.ann(b.host).status, 'deleted');
  // already deleted by hand in Discord: still ends as removed
  const c = await w.activate('gone2.mine.test'); await w.bot.tick();
  w.discord.sent.length = 0;
  await w.admin('POST', `/byod/announcements/${w.ann(c.host).id}/unpost`); await w.bot.tick();
  assert.equal(w.ann(c.host).status, 'deleted');
  // disabling a domain stops its waiting post and stops serving it; removing a domain takes its post down
  w.ip = '198.51.100.9';
  const e = await w.activate('bad.mine.test');
  assert.equal((await w.admin('POST', `/byod/domains/${e.id}/disable`)).status, 200);
  assert.equal(w.byod.serves(e.host), false); assert.equal(w.byod.allowed(e.host), false); assert.equal(w.ann(e.host).status, 'suppressed');
  assert.equal((await w.check(e)).state, 'disabled', 'its owner cannot switch it back on');
  await w.bot.tick(); assert.equal(w.discord.sent.length, 0);
  assert.equal((await w.admin('POST', `/byod/announcements/${w.ann(e.host).id}/retry`)).status, 409, 'a disabled domain cannot be announced');
  await w.admin('POST', `/byod/domains/${e.id}/enable`);
  assert.equal(w.byod.serves(e.host), true);
  const f = await w.activate('bye.mine.test'); await w.bot.tick();
  assert.equal(w.discord.sent.length, 1);
  assert.equal((await w.admin('DELETE', `/byod/domains/${f.id}`)).status, 200);
  await w.bot.tick();
  assert.equal(w.discord.sent.length, 0); assert.equal(w.byod.serves(f.host), false);
  // pause everything from the dashboard
  await w.admin('POST', '/byod/pause', { paused: true });
  await w.admin('POST', `/byod/announcements/${w.ann(e.host).id}/retry`); await w.bot.tick();
  assert.equal(w.discord.sent.length, 0);
  const log = (await w.admin('GET', '/byod')).body.log.map(l => l.text).join('\n');
  for (const want of [/owner: disabled bad\.mine\.test/, /owner: allowed bad\.mine\.test again/, /owner: held back the announcement for hold\.mine\.test/, /owner: asked for the announcement for gone\.mine\.test to be removed/, /bye\.mine\.test: removed \(by the owner of BYTE\)/, /owner: announcements paused/]) assert.match(log, want);
});
test('a domain the owner switched off stays off: its owner cannot remove it and claim it again', async () => {
  const w = await mk();
  const a = await w.activate('off.mine.test');
  assert.equal((await w.admin('POST', `/byod/domains/${a.id}/disable`)).status, 200);
  assert.equal((await w.call('DELETE', `/__byte/byod/domains/${a.id}`, null, { 'x-byte-byod-key': a.key })).status, 403, 'removing it would wipe the block');
  // the same DNS owner, as a "new" person, claims it again and passes the TXT check: still not served
  w.ip = '198.51.100.99';
  const again = await w.claim('off.mine.test'); w.setDns(again);
  const v = await w.check(again);
  assert.equal(v.state, 'pending'); assert.match(v.problem, /switched off by the BYTE team/);
  assert.equal(w.byod.serves('off.mine.test'), false); assert.equal(w.byod.allowed('off.mine.test'), false);
  // "Allow again" asks for the TXT record again instead of trusting an old check
  w.txt[a.txtName] = [];
  await w.admin('POST', `/byod/domains/${a.id}/enable`);
  assert.equal(w.byod.serves('off.mine.test'), false, 'no TXT record: not served');
  w.txt[a.txtName] = [a.txtValue];
  assert.equal((await w.check(a)).state, 'active');
});
test('a check that is still waiting does not undo what the owner did meanwhile', async () => {
  const w = await mk();
  const dm = await w.claim('slow.mine.test'); w.setDns(dm);
  let let_go; w.probe = () => new Promise(ok => { let_go = () => ok({ ok: true, validTo: 1900000000000 }); });
  const pending = w.check(dm);
  for (let i = 0; i < 200 && !let_go; i++) await new Promise(r => setTimeout(r, 5));
  assert.equal((await w.admin('POST', `/byod/domains/${dm.id}/disable`)).status, 200);     // while the HTTPS test is on its way
  let_go(); const v = await pending;
  assert.equal(v.state, 'disabled'); assert.equal(w.byod.serves('slow.mine.test'), false); assert.equal(w.ann('slow.mine.test'), undefined, 'nothing is announced');
});
test('a post that went out just as it was called off is taken down again', async () => {
  const w = await mk();
  await w.bot.tick(); await w.setChannel();
  const a = await w.activate('late.mine.test');
  const [job] = w.byod._claim(5);                                   // the bot has picked it up…
  assert.equal((await w.call('DELETE', `/__byte/byod/domains/${a.id}`, null, { 'x-byte-byod-key': a.key })).status, 200);   // …the owner removes the domain…
  assert.equal(w.ann(a.host).status, 'suppressed');
  assert.deepEqual(w.byod._result({ id: job.id, ok: true, messageId: '333333333333333333', channelId: CHANNEL }), { ok: true });   // …and the post went out anyway
  assert.equal(w.ann(a.host).status, 'deleting'); assert.equal(w.ann(a.host).messageId, '333333333333333333');
  await w.bot.tick();
  assert.equal(w.ann(a.host).status, 'deleted');
});
test('one IPv6 household is one person for the limits', async () => {
  const w = await mk();
  for (let i = 1; i <= 3; i++) { w.ip = '2001:db8:7:7::' + i; await w.claim(`v6-${i}.mine.test`); }
  w.ip = '2001:db8:7:7:aaaa:bbbb:cccc:dddd';
  assert.equal((await w.call('POST', '/__byte/byod/domains', { host: 'v6-4.mine.test' })).status, 429, 'the fourth from the same /64');
  w.ip = '2001:db8:7:8::1';
  assert.equal((await w.call('POST', '/__byte/byod/domains', { host: 'v6-5.mine.test' })).status, 200, 'a different household');
  assert.equal((await w.call('POST', '/__byte/byod/domains', null, {})).status, 400);
  assert.equal((await fetch(w.base + '/__byte/byod/domains', { method: 'POST', body: 'null', headers: { origin: w.base, 'x-byte-byod': '1', 'content-type': 'application/json' } })).status, 400, 'a body of null is a bad request, not a crash');
});
test('Discord buttons: a known answer opens the pop-up at once; an error leaves the card alone; Check may take long', async () => {
  const w = await mk();
  // a bot that has checked in once opens the pop-up without waiting for a slow BYTE
  let slow = false;
  const api = createApi({ api: w.base, secret: SECRET, fetchImpl: async (...a) => { if (slow && String(a[0]).endsWith('/status')) await new Promise(r => setTimeout(r, 2500)); return fetch(...a); } });
  const bot = w.newBot({ api });
  await bot.tick(); slow = true;
  const t0 = Date.now();
  const r = await bot.handleAction({ id: 'byod:add', userId: '444444444444444444', guildId: GUILD });
  assert.ok(r.modal, 'the pop-up'); assert.ok(Date.now() - t0 < 500, 'without waiting: ' + (Date.now() - t0) + ' ms');
  slow = false;
  // an error on a card button is marked, so the card (records and buttons) is not replaced by it
  const e = await bot.handleAction({ id: 'byod:check:aaaaaaaaaaaa', userId: '444444444444444444', guildId: GUILD });
  assert.equal(e.error, true); assert.match(e.reply.content, /❌|did not work/);
  // the check call is given long enough for a first certificate
  const waits = []; const api2 = createApi({ api: w.base, secret: SECRET, fetchImpl: async (u, o) => { waits.push([String(u).split('/byod-bot/')[1], o.signal]); return fetch(u, o); } });
  await api2.domain('list', { userId: '444444444444444444' }); await api2.domain('check', { userId: '444444444444444444', id: 'aaaaaaaaaaaa' }).catch(() => {});
  assert.deepEqual(waits.map(x => x[0]), ['domains/list', 'domains/check']);
});

test('the owner dashboard data: domains, announcements, bot state; nothing secret', async () => {
  const w = await mk();
  await w.bot.tick(); await w.setChannel();
  const dm = await w.activate('dash.mine.test'); await w.bot.tick();
  const j = (await w.admin('GET', '/byod')).body;
  assert.equal(j.mode, 'public'); assert.equal(j.bot.channelId, CHANNEL); assert.equal(j.bot.paused, false); assert.equal(j.bot.online, true);
  assert.deepEqual(Object.keys(j.domains[0]).sort(), ['announce', 'cert', 'checkedAt', 'createdAt', 'host', 'id', 'problem', 'state', 'verifiedAt']);
  assert.equal(j.announcements[0].status, 'sent'); assert.equal(j.announcements[0].messageId, w.discord.sent[0].id);
  const text = JSON.stringify(j);
  for (const s of [dm.key, dm.txtValue.slice(12), SECRET, 'keyHash']) assert.ok(!text.includes(s));
});
test('mention injection and odd names never reach Discord', async () => {
  for (const host of ['@everyone', 'evil.com @everyone', '<@&123456789012345678>.com', 'a.com\n@here', 'https://a.com', 'a.com/x', 'A.COM', '[click](https://evil.com).com', '1.2.3.4', 'a_b.com', '', null, undefined, 42, {}])
    assert.throws(() => buildAnnouncement({ host, nonce: 'n' }), /not a plain hostname/, String(host));
  const m = buildAnnouncement({ host: 'everyone.here.mine.test', nonce: 'x'.repeat(40) });
  assert.deepEqual(m.allowedMentions, { parse: [] }); assert.equal(m.nonce.length, 25); assert.equal(m.enforceNonce, true);
  assert.ok(!JSON.stringify(m).includes('@'));
  // even if BYTE's data were tampered with, the bot refuses and BYTE records a failure, not a post
  const w = await mk();
  await w.bot.tick(); await w.setChannel();
  const dm = await w.activate('ok.mine.test');
  w.ann(dm.host).host = '@everyone free nitro https://evil.example';
  await w.bot.tick();
  assert.equal(w.discord.sent.length, 0); assert.equal(w.ann('@everyone free nitro https://evil.example').status, 'failed');
  // BYTE never stores a host that is not a plain name in the first place
  for (const h of ['@everyone.mine.test', 'a.mine.test @here', '<@1>.mine.test']) assert.equal((await w.call('POST', '/__byte/byod/domains', { host: h })).status, 400);
});
test('errors sent to logs never contain the bot token', () => {
  const tok = 'ExampleFakeTokenPart1234.AbCdEf.' + 'x'.repeat(30);
  assert.ok(!safeError(new Error('request failed with ' + tok), tok).includes(tok));
  assert.ok(!safeError(new Error('Authorization: Bot ' + tok)).includes('x'.repeat(27)));
  assert.match(safeError(Object.assign(new Error('Missing Access'), { code: 50001 })), /^Discord error 50001: Missing Access$/);
});

test('connecting a domain from Discord: panel, pop-up, records, Check, announcement with who added it', async () => {
  const w = await mk();
  await w.bot.tick(); await w.setChannel();
  const U = '777777777777777777', act = (id, fields) => w.bot.handleAction({ id, userId: U, guildId: GUILD, fields });
  // the panel: admins only
  assert.match(await w.bot.handleCommand({ sub: 'panel', isAdmin: false, guildId: GUILD, hereId: CHANNEL }), /Only server admins/);
  assert.match(await w.bot.handleCommand({ sub: 'panel', isAdmin: true, guildId: GUILD, hereId: CHANNEL }), /panel was posted/);
  const p = w.discord.sent.pop().message;
  assert.deepEqual(p.components[0].components.map(b => [b.custom_id, b.label]), [['byod:add', 'Connect a domain'], ['byod:mine', 'My domains']]);
  // the button opens a pop-up asking for the name (no invite code in public mode)
  const m = (await act('byod:add')).modal;
  assert.equal(m.custom_id, 'byod:submit'); assert.deepEqual(m.components.map(r => r.components[0].custom_id), ['host']);
  assert.match((await act('byod:mine')).reply.content, /not connected a domain yet/);
  // bad names come back as BYTE's own sentence
  assert.match((await act('byod:submit', { host: 'https://evil.com/x' })).reply.content, /^❌ Type only the domain name/);
  assert.match((await act('byod:submit', { host: '@everyone' })).reply.content, /^❌/);
  // a good one: the records to add, and buttons
  let r = (await act('byod:submit', { host: 'Disc.Mine.TEST' })).reply;
  const dm = w.byod._db.domains[0];
  assert.equal(dm.host, 'disc.mine.test'); assert.equal(dm.discordId, U); assert.equal(dm.by, 'discord:' + U);
  const text = JSON.stringify(r.embeds);
  assert.ok(text.includes('_byte-verify.disc.mine.test') && text.includes('byte-verify=' + dm.token) && text.includes(TARGET) && text.includes('Waiting for the TXT record'));
  assert.deepEqual(r.components[0].components.map(b => b.custom_id), [`byod:check:${dm.id}`, `byod:announce:${dm.id}:0`, `byod:remove:${dm.id}`]);
  assert.match((await act('byod:submit', { host: 'disc.mine.test' })).reply.content, /already added that domain/);
  // Check without DNS, then with
  r = (await act('byod:check:' + dm.id)).reply;
  assert.match(JSON.stringify(r.embeds), /TXT record was not found/);
  w.txt['_byte-verify.disc.mine.test'] = ['byte-verify=' + dm.token]; w.addrs['disc.mine.test'] = [TARGET_IP];
  r = (await act('byod:check:' + dm.id)).reply;
  assert.match(JSON.stringify(r.embeds), /✅ Active/); assert.match(JSON.stringify(r.embeds), /https:\/\/disc\.mine\.test\//); assert.match(JSON.stringify(r.embeds), /announcement is queued/);
  assert.equal(w.byod.serves('disc.mine.test'), true);
  await w.bot.tick();
  const post = w.discord.sent.pop().message;
  assert.deepEqual(post.embeds[0].fields.find(f => f.name === 'Added by'), { name: 'Added by', value: `<@${U}>`, inline: true });
  assert.deepEqual(post.allowedMentions, { parse: [] }, 'the name is shown, nobody is pinged');
  // My domains, show
  r = (await act('byod:mine')).reply; assert.equal(r.components[0].components[0].custom_id, 'byod:show:' + dm.id);
  assert.match(JSON.stringify((await act('byod:show:' + dm.id)).reply.embeds), /posted/);
  // someone else cannot touch it; other servers cannot use the buttons
  const other = id => w.bot.handleAction({ id, userId: '888888888888888888', guildId: GUILD });
  for (const id of [`byod:check:${dm.id}`, `byod:remove:${dm.id}`, `byod:announce:${dm.id}:0`]) assert.match((await other(id)).reply.content, /not on your list/);
  assert.match((await other('byod:show:' + dm.id)).reply.content, /not on your list/);
  assert.match((await w.bot.handleAction({ id: 'byod:add', userId: U, guildId: '999999999999999999' })).reply.content, /only works in the BYTE server/);
  assert.equal(w.byod.serves('disc.mine.test'), true);
  // the announce switch before activation, the per-person limit, remove
  const a2 = (await act('byod:submit', { host: 'two.mine.test' })).reply; const d2 = w.byod._db.domains.find(x => x.host === 'two.mine.test');
  assert.match(a2.components[0].components[1].label, /ON/);
  assert.match((await act(`byod:announce:${d2.id}:0`)).reply.components[0].components[1].label, /OFF/); assert.equal(d2.announce, false);
  await act('byod:submit', { host: 'three.mine.test' });
  assert.match((await act('byod:submit', { host: 'four.mine.test' })).reply.content, /up to 3 domains/);
  assert.match((await act('byod:remove:' + dm.id)).reply.content, /Removed/);
  assert.equal(w.byod.serves('disc.mine.test'), false);
  await w.bot.tick(); assert.equal(w.discord.sent.length, 0, 'its announcement is taken down');
  // invite mode asks for the code in the pop-up; off says so
  const wi = await mk({ mode: 'invite', inviteCode: 'code-1' }); await wi.bot.tick();
  const ai = (id, fields) => wi.bot.handleAction({ id, userId: U, guildId: GUILD, fields });
  assert.deepEqual((await ai('byod:add')).modal.components.map(x => x.components[0].custom_id), ['host', 'code']);
  assert.match((await ai('byod:submit', { host: 'inv.mine.test', code: 'nope' })).reply.content, /invite code is not right/);
  assert.match(JSON.stringify((await ai('byod:submit', { host: 'inv.mine.test', code: 'code-1' })).reply.embeds), /inv\.mine\.test/);
  const wo = await mk({ mode: 'off' });
  assert.match((await wo.bot.handleAction({ id: 'byod:add', userId: U, guildId: GUILD })).reply.content, /not open yet/);
});

// ------------------------------------------------------------ through the real server
test('real server: proxy gate, certificate question, bot API on the owner port, owner sign-in', async () => {
  const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'byte-byod-srv-'));
  Object.assign(process.env, { BYTE_DATA: DATA, NODE_ENV: 'test', BYTE_OWNER_PASSWORD: 'test-owner-password-1', BYOD: 'public', BYOD_TARGET: TARGET, BYOD_BOT_SECRET: SECRET, BYOD_RESERVED: 'apps.mine.test' });
  const world = { txt: {}, addrs: { [TARGET]: [TARGET_IP] } };
  global.__byodTest = { dns: { txt: async n => world.txt[n] || [], addrs: async n => world.addrs[n] || [], cname: async () => [] }, probe: async () => ({ ok: true, validTo: 5 }) };
  const { server, gamesServer, adminServer, byod } = require('./server.js');
  for (const s of [server, gamesServer, adminServer]) await new Promise(r => s.listen(0, '127.0.0.1', r));
  try {
    const port = server.address().port, MAIN = `http://127.0.0.1:${port}`, ADMIN = `http://127.0.0.1:${adminServer.address().port}`;
    const get = (p, headers = {}, method = 'GET') => new Promise(done => { const q = http.request({ host: '127.0.0.1', port, path: p, method, headers }, r => { let b = ''; r.on('data', x => b += x); r.on('end', () => done({ status: r.statusCode, body: b })); }); q.end(); });
    const post = async (p, body, headers = {}) => { const r = await fetch(MAIN + p, { method: 'POST', body: JSON.stringify(body || {}), headers: { origin: MAIN, 'x-byte-byod': '1', 'content-type': 'application/json', ...headers } }); return { status: r.status, body: await r.json() }; };
    assert.equal((await get('/__byte/page/domains')).status, 200);
    assert.equal((await post('/__byte/byod/domains', { host: 'apps.mine.test' })).status, 400, 'BYTE’s own address');
    const c = (await post('/__byte/byod/domains', { host: 'kid.mine.test' })).body;
    world.txt[c.domain.txtName] = [c.domain.txtValue]; world.addrs['kid.mine.test'] = [TARGET_IP];
    // before it is active: the proxy side gets "not connected", never BYTE
    const viaProxy = h => ({ host: h, 'x-byte-custom-domain': '1', 'x-forwarded-for': '198.51.100.7' });
    assert.equal((await get('/browse', viaProxy('kid.mine.test'))).status, 421);
    assert.equal((await get('/__byod/ask?domain=kid.mine.test')).status, 403);
    const v = (await post(`/__byte/byod/domains/${c.domain.id}/check`, null, { 'x-byte-byod-key': c.key })).body.domain;
    assert.equal(v.state, 'active');
    assert.equal((await get('/__byod/ask?domain=kid.mine.test')).status, 200);
    assert.equal((await get('/__byod/ask?domain=kid.mine.test', { 'x-forwarded-for': '198.51.100.7' })).status, 404, 'not from outside');
    assert.equal((await get('/__byod/other')).status, 404);
    // active: BYTE is served on the custom name; unknown names and private paths are not
    const page = await get('/browse', viaProxy('kid.mine.test'));
    assert.equal(page.status, 200); assert.match(page.body, /BYTE/);
    assert.equal((await get('/__byte/releases', viaProxy('kid.mine.test'))).status, 200);
    for (const h of ['stranger.mine.test', 'sub.kid.mine.test', 'apps.mine.test', '10.0.0.9', 'localhost']) { const r = await get('/browse', viaProxy(h)); assert.equal(r.status, 421, h); assert.match(r.body, /not connected to BYTE/); }
    for (const p of ['/admin', '/admin/', '/admin/api/byod', '/admin/community']) assert.equal((await get(p, viaProxy('kid.mine.test'))).status, 404, p);
    assert.equal((await get('/__byod/ask?domain=kid.mine.test', viaProxy('kid.mine.test'))).status, 404);
    assert.notEqual((await get('/byod-bot/status', { ...viaProxy('kid.mine.test'), authorization: 'Bearer ' + SECRET })).status, 200, 'the bot API is not on the public port');
    assert.equal((await get('/browse')).status, 200, 'the normal address is untouched');
    // the status page gets a custom-domains line
    const st = await (await fetch(MAIN + '/__byte/status')).json();
    assert.deepEqual(st.checks.find(x => x.id === 'domains'), { id: 'domains', name: 'Custom domains', state: 'ok', detail: '1 custom domain is connected.' });
    // owner dashboard: sign-in required; bot API: its own secret, and the owner token does not open it
    assert.equal((await fetch(ADMIN + '/admin/api/byod', { headers: { 'x-byte-admin': '1' } })).status, 401);
    const token = (await (await fetch(ADMIN + '/admin/api/login', { method: 'POST', headers: { 'x-byte-admin': '1' }, body: JSON.stringify({ password: 'test-owner-password-1' }) })).json()).token;
    const own = { authorization: 'Bearer ' + token, 'x-byte-admin': '1' };
    const dash = await (await fetch(ADMIN + '/admin/api/byod', { headers: own })).json();
    assert.equal(dash.domains[0].host, 'kid.mine.test'); assert.equal(dash.announcements[0].status, 'pending');
    assert.equal((await fetch(ADMIN + '/byod-bot/status', { headers: own })).status, 401);
    assert.equal((await fetch(ADMIN + '/byod-bot/status', { headers: { authorization: 'Bearer ' + SECRET } })).status, 200);
    // the bot, against the real server
    const discord = createMockDiscord({ channels: { [CHANNEL]: { guildId: GUILD, type: 'text' } } });
    const bot = createBot({ api: createApi({ api: ADMIN, secret: SECRET }), discord, config: { guildId: GUILD } });
    await bot.tick(); await bot.handleCommand({ sub: 'setchannel', isAdmin: true, guildId: GUILD, channelId: CHANNEL }); await bot.tick();
    assert.equal(discord.sent.length, 1); assert.equal(discord.sent[0].message.embeds[0].fields[0].value, 'https://kid.mine.test/');
    assert.equal((await (await fetch(ADMIN + '/admin/api/byod', { headers: own })).json()).announcements[0].status, 'sent');
    // the owner disables it: gone from the proxy side at once
    assert.equal((await fetch(ADMIN + `/admin/api/byod/domains/${c.domain.id}/disable`, { method: 'POST', headers: own, body: '{}' })).status, 200);
    assert.equal((await get('/browse', viaProxy('kid.mine.test'))).status, 421);
    assert.equal((await get('/__byod/ask?domain=kid.mine.test')).status, 403);
    void byod;
  } finally { for (const s of [server, gamesServer, adminServer]) { s.close(); s.closeAllConnections(); } fs.rmSync(DATA, { recursive: true, force: true }); }
});
