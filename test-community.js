'use strict';
// node --test   Community features on the server: bug reports, release notes, status checks.
const fs = require('fs'), os = require('os'), path = require('path');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'byte-community-test-'));
process.env.BYTE_DATA = DATA;
process.env.NODE_ENV = 'test';
process.env.BYTE_OWNER_PASSWORD = 'test-owner-password-1';
const test = require('node:test');
const assert = require('node:assert/strict');
const { server, gamesServer, adminServer, reports, releases, status } = require('./server.js');
const community = require('./community.js');

let MAIN, ADMIN, token = '', cookie = '';
test.before(async () => {
  for (const s of [server, gamesServer, adminServer]) await new Promise(r => s.listen(0, '127.0.0.1', r));
  MAIN = `http://127.0.0.1:${server.address().port}`; ADMIN = `http://127.0.0.1:${adminServer.address().port}`;
  const r = await fetch(ADMIN + '/admin/api/login', { method: 'POST', headers: { 'x-byte-admin': '1' }, body: JSON.stringify({ password: 'test-owner-password-1' }) });
  token = (await r.json()).token;
});
test.after(() => { for (const s of [server, gamesServer, adminServer]) { s.close(); s.closeAllConnections(); } fs.rmSync(DATA, { recursive: true, force: true }); });

async function main(p, opts = {}) {
  const r = await fetch(MAIN + p, { redirect: 'manual', ...opts, headers: { cookie, ...(opts.headers || {}) } });
  const sc = r.headers.get('set-cookie'); if (sc && sc.startsWith('pxsid=')) cookie = sc.split(';')[0];
  return r;
}
const admin = (p, opts = {}) => fetch(ADMIN + '/admin/api' + p, { ...opts, headers: { authorization: 'Bearer ' + token, 'x-byte-admin': '1', ...(opts.headers || {}) } });
const ticket = async () => (await (await main('/__byte/report/ticket')).json()).ticket;
const send = async (body, headers = {}) => main('/__byte/report', { method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json', 'x-byte-report': '1', origin: MAIN, ...headers } });

test('bug report: saved with only safe details, shown to the owner, resolved and deleted', async () => {
  const r = await send({ ticket: await ticket(), kind: 'site', text: 'The page stays white after I log in.\npassword: hunter2 and my token=abc123',
    steps: '1. open it', url: 'https://user:pw@example.com/account/page?session=SECRET&code=1#frag',
    diag: { engine: 'server', browser: 'Chrome 131 on ChromeOS', screen: '1366x768', cookies: 'a=b', extra: { x: 1 } }, cookie: 'pxsid=1', history: ['https://private.example/'] });
  assert.equal(r.status, 200);
  const { id } = await r.json();
  assert.match(id, /^[a-f0-9]{12}$/);
  const saved = JSON.parse(fs.readFileSync(path.join(DATA, 'reports.json'), 'utf8')).reports;
  assert.equal(saved.length, 1);
  const s = saved[0];
  assert.equal(s.url, 'https://example.com/account/page', 'no sign-in name, no query, no fragment');
  assert.ok(!/hunter2|abc123|SECRET|pxsid|private\.example/.test(JSON.stringify(s)), 'pasted secrets and unknown fields are not kept');
  assert.deepEqual(Object.keys(s.diag).sort(), ['browser', 'category', 'engine', 'screen', 'version']);
  assert.equal(s.diag.version, releases.version());
  assert.equal(s.diag.engine, 'server');
  assert.ok(!('ip' in s) && !/127\.0\.0\.1/.test(JSON.stringify(s)), 'the visitor address is not stored');
  assert.equal(fs.statSync(path.join(DATA, 'reports.json')).mode & 0o777, 0o600);

  const list = await (await admin('/reports')).json();
  assert.equal(list.open, 1); assert.equal(list.reports[0].id, id);
  assert.equal((await admin('/reports/' + id, { method: 'PATCH', body: JSON.stringify({ status: 'resolved' }) })).status, 200);
  assert.equal((await (await admin('/reports')).json()).open, 0);
  assert.equal((await admin('/reports/' + id, { method: 'DELETE' })).status, 200);
  assert.equal((await (await admin('/reports')).json()).reports.length, 0);
});

test('bug report: the review list is for the signed-in owner only and is not on the public address', async () => {
  assert.equal((await fetch(ADMIN + '/admin/api/reports', { headers: { 'x-byte-admin': '1' } })).status, 401);
  assert.equal((await fetch(ADMIN + '/admin/api/reports', { headers: { 'x-byte-admin': '1', authorization: 'Bearer ' + 'x'.repeat(48) } })).status, 401);
  const r = await main('/admin/api/reports');
  assert.ok(r.status === 302 || r.status === 404, 'the public address only points at the dashboard, it never answers for it');
  assert.notEqual((await main('/__byte/reports')).status, 200);
});

test('bug report: spam protection', async () => {
  const good = { kind: 'ui', text: 'The settings window does not open at all.' };
  assert.equal((await send({ ...good })).status, 400, 'no ticket');
  assert.equal((await send({ ...good, ticket: '1700000000000.aaaaaaaaaaaaaaaaaaaaaa' })).status, 400, 'made-up ticket');
  const t = await ticket();
  assert.equal((await send({ ...good, ticket: t }, { origin: 'https://evil.example' })).status, 400, 'another site');
  assert.equal((await send({ ...good, ticket: t }, { 'x-byte-report': '' })).status, 400, 'a plain form post');
  assert.equal((await main('/__byte/report', { method: 'POST', body: 'kind=ui', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-byte-report': '1', origin: MAIN } })).status, 400);
  assert.equal((await send({ ...good, ticket: t, text: 'short' })).status, 400, 'too short to be a report');
  const hp = await send({ ...good, ticket: await ticket(), website: 'http://spam.example' });
  assert.equal(hp.status, 200, 'a filled trap field is answered politely');
  assert.equal(reports._list().length, 0, 'but nothing is kept');
  assert.equal((await send({ ...good, ticket: await ticket(), text: 'x'.repeat(9000) })).status, 413);
  const t2 = await ticket();
  assert.equal((await send({ ...good, ticket: t2 })).status, 200);
  assert.equal((await send({ ...good, ticket: t2 })).status, 400, 'a ticket works once');
  let last;
  for (let i = 0; i < 6; i++) last = await send({ ...good, ticket: await ticket() });
  assert.equal(last.status, 429, 'more than five an hour from one visitor is refused');
  assert.equal(reports._list().length, 4, 'one of the five allowed this hour was used by the first test');
});

test('bug report: a ticket must be a few seconds old, and old reports make room', () => {
  let now = 1e12;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'byte-rep-'));
  const r = community.createReports({ dataDir: dir, now: () => now, version: () => '9.9.9' });
  const t = r.ticket();
  const res = () => { const o = { status: 0, body: '' }; o.writeHead = s => { o.status = s; }; o.end = b => { o.body = b; }; return o; };
  const req = body => { const { Readable } = require('stream'); const q = Readable.from([Buffer.from(JSON.stringify(body))]); q.method = 'POST'; q.headers = { origin: 'http://h', host: 'h', 'x-byte-report': '1', 'content-type': 'application/json' }; q.socket = { remoteAddress: '203.0.113.' + (now % 250) }; return q; };
  return (async () => {
    let o = res(); await r.handlePublic(req({ ticket: t, kind: 'other', text: 'Something is wrong with it.' }), o, '/__byte/report');
    assert.equal(o.status, 400, 'sent the instant the form opened');
    now += 5000;
    o = res(); await r.handlePublic(req({ ticket: r.ticket(), kind: 'other', text: 'Something is wrong with it.' }), o, '/__byte/report');
    assert.equal(o.status, 400);
    const t3 = r.ticket(); now += 4000;
    o = res(); await r.handlePublic(req({ ticket: t3, kind: 'nonsense', text: 'Something is wrong with it.' }), o, '/__byte/report');
    assert.equal(o.status, 200);
    assert.equal(r._list()[0].kind, 'other', 'an unknown kind becomes "other"');
    now += 3 * 3600e3;
    o = res(); await r.handlePublic(req({ ticket: t3, kind: 'other', text: 'Something is wrong with it.' }), o, '/__byte/report');
    assert.equal(o.status, 400, 'an old ticket is refused');
    for (let i = 0; i < 1005; i++) r._add({ kind: 'ui', text: 'report number ' + i + ' is here' });
    assert.equal(r._list().length, 1000, 'at most 1000 are kept');
    fs.rmSync(dir, { recursive: true, force: true });
  })();
});

test('report addresses: only web and byte:// addresses, trimmed to site and page', () => {
  const c = community.cleanUrl;
  assert.equal(c('example.com/a b?x=1'), 'https://example.com/a%20b');
  assert.equal(c('byte://play/some-game'), 'byte://play/some-game');
  for (const bad of ['javascript:alert(1)', 'file:///etc/passwd', 'data:text/html,x', 'localhost', '', 'not a url at all']) assert.equal(c(bad), '', bad);
});

test('release notes: one file, newest first, served to the pages', async () => {
  const j = await (await main('/__byte/releases')).json();
  assert.ok(j.releases.length >= 2);
  assert.match(j.releases[0].version, /^\d+\.\d+\.\d+$/);
  assert.equal(releases.version(), j.releases[0].version);
  const v = s => s.split('.').map(Number);
  for (let i = 1; i < j.releases.length; i++) { const [a, b] = [v(j.releases[i - 1].version), v(j.releases[i].version)]; assert.ok(a[0] > b[0] || (a[0] === b[0] && (a[1] > b[1] || (a[1] === b[1] && a[2] > b[2]))), 'newest first'); }
  for (const r of j.releases) { assert.match(r.date, /^\d{4}-\d\d-\d\d$/); assert.ok(r.title); assert.ok(['added', 'fixed', 'faster', 'known'].some(k => Array.isArray(r[k]) && r[k].length)); }
});

test('new pages are served', async () => {
  for (const p of ['report', 'changelog', 'status', 'domains']) assert.equal((await main('/__byte/page/' + p)).status, 200, p);
});

// ---- live status
test('status: real checks, kept for a minute, nothing private', async () => {
  const http = require('http');
  let up = true, hits = 0;
  const web = http.createServer((q, r) => { hits++; r.writeHead(up || q.url === '/a' ? 200 : 503); r.end('ok'); });
  await new Promise(r => web.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${web.address().port}`;
  process.env.BYTE_STATUS_TARGETS = `${base}/a,${base}/b`;
  try {
    status._reset();
    let j = await (await main('/__byte/status')).json();
    const by = () => Object.fromEntries(j.checks.map(c => [c.id, c]));
    assert.deepEqual(j.checks.map(c => c.id), ['app', 'basic', 'full', 'games', 'reports']);
    assert.equal(j.version, releases.version());
    assert.equal(by().app.state, 'ok'); assert.equal(by().basic.state, 'ok'); assert.equal(by().reports.state, 'ok');
    assert.equal(by().full.state, 'ok');
    const before = hits;
    await main('/__byte/status'); await main('/__byte/status');
    assert.equal(hits, before, 'asking again within a minute does not repeat the checks');
    up = false; status._reset();
    j = await (await main('/__byte/status')).json();
    assert.equal(by().basic.state, 'degraded');
    await new Promise(r => web.close(r)); web.closeAllConnections();
    status._reset();
    j = await (await main('/__byte/status')).json();
    assert.equal(by().basic.state, 'down');
    assert.equal(by().basic.probe, undefined);
    // nothing about the machine: no addresses, folders or error texts
    const text = JSON.stringify(j).replace(/"probe":"[^"]*"/, '');
    assert.doesNotMatch(text, /127\.0\.0\.1|10\.0\.|\/home\/|\/srv\/|ECONN|ENOENT|\.json/);
    assert.equal((await main('/__byte/status', { method: 'POST' })).status, 405);
  } finally { delete process.env.BYTE_STATUS_TARGETS; status._reset(); }
});
test('status: a check that throws or hangs is Unknown, not a wrong answer', async () => {
  const st = community.createStatus({ version: () => '1', keepMs: 0, checks: [
    { id: 'a', name: 'A', run: () => { throw new Error('secret /path'); } },
    { id: 'b', name: 'B', run: () => ({ state: 'weird', detail: 'x' }) },
    { id: 'c', name: 'C', run: async () => ({ state: 'down', detail: 'd' }) },
  ] });
  const j = await st.get();
  assert.deepEqual(j.checks.map(c => c.state), ['unknown', 'unknown', 'down']);
  assert.doesNotMatch(JSON.stringify(j), /secret/);
});
test('status: bug reports show Unavailable when they cannot be saved', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'byte-st-'));
  const r = community.createReports({ dataDir: dir, version: () => '1' });
  assert.equal(r.healthy(), true);
  // the folder is replaced by a plain file: nothing can be written inside it any more
  fs.rmSync(dir, { recursive: true, force: true }); fs.writeFileSync(dir, 'x');
  try { assert.equal(r.healthy(), false); } finally { fs.rmSync(dir, { force: true }); }
});

test('bug report: many reports started at once and finished later do not get past the hourly limit', async () => {
  const http = require('http'), who = { 'x-forwarded-for': '203.0.113.77' };
  const tickets = []; for (let i = 0; i < 12; i++) tickets.push((await (await main('/__byte/report/ticket', { headers: who })).json()).ticket);
  await new Promise(r => setTimeout(r, 3100));                          // tickets must be a few seconds old
  const u = new URL(MAIN);
  // every request sends its headers first and holds the text back
  const started = tickets.map(t => {
    const body = JSON.stringify({ ticket: t, kind: 'other', text: 'burst report number ' + t.slice(0, 6) });
    let done; const answer = new Promise(ok => { done = ok; });
    const req = http.request({ host: u.hostname, port: u.port, path: '/__byte/report', method: 'POST',
      headers: { ...who, cookie, origin: MAIN, 'content-type': 'application/json', 'x-byte-report': '1', 'content-length': Buffer.byteLength(body) } }, res => { res.resume(); res.on('end', () => done(res.statusCode)); });
    req.on('error', () => done(0)); req.flushHeaders();
    return { req, body, answer };
  });
  await new Promise(r => setTimeout(r, 300));
  for (const s of started) s.req.end(s.body);
  const codes = await Promise.all(started.map(s => s.answer));
  const through = codes.filter(c => c === 200).length;                                // (fewer than five when the machine is busy: some are refused for arriving at the same moment)
  assert.ok(through >= 1 && through <= 5, 'never more than five an hour, however they are sent: ' + codes.join(' '));
  assert.ok(codes.every(c => [200, 400, 429].includes(c)), codes.join(' '));          // the rest are refused (limit, or too many at the same moment)
});
