'use strict';
// node --test   Games: uploads, hostile archives, owner-only access, isolation, downloads.
const fs = require('fs'), os = require('os'), path = require('path'), zlib = require('zlib'), crypto = require('crypto'), http = require('http');
const DATA = fs.mkdtempSync(path.join(os.tmpdir(), 'byte-games-test-'));
process.env.BYTE_DATA = DATA;
process.env.NODE_ENV = 'test';
process.env.ADMIN_ORIGIN = 'https://box.example.ts.net'; process.env.ADMIN_GAMES_ORIGIN = 'https://box.example.ts.net:8902';
process.env.BYTE_OWNER_PASSWORD = 'test-owner-password-1';
process.env.GAME_MAX_UPLOAD_MB = '1';
process.env.GAMES_WISP = 'wss://wisp.example.test';     // games reach other servers through this wisp server
const test = require('node:test');
const assert = require('node:assert/strict');
const { server, gamesServer, adminServer } = require('./server.js');
const { createGames, analyzeHtml } = require('./games.js');
const { crc32 } = require('./zip.js');

let MAIN, GAMES, ADMIN, token = '', cookie = '';
test.before(async () => {
  for (const s of [server, gamesServer, adminServer]) await new Promise(r => s.listen(0, '127.0.0.1', r));
  MAIN = `http://127.0.0.1:${server.address().port}`; GAMES = `http://127.0.0.1:${gamesServer.address().port}`; ADMIN = `http://127.0.0.1:${adminServer.address().port}`;
});
test.after(() => { for (const s of [server, gamesServer, adminServer]) { s.close(); s.closeAllConnections(); } fs.rmSync(DATA, { recursive: true, force: true }); });

// ---- helpers
async function main(p, opts = {}) {
  const r = await fetch(MAIN + p, { redirect: 'manual', ...opts, headers: { cookie, ...(opts.headers || {}) } });
  const sc = r.headers.get('set-cookie'); if (sc && sc.startsWith('pxsid=')) cookie = sc.split(';')[0];
  return r;
}
const admin = (p, opts = {}) => fetch(ADMIN + '/admin/api' + p, { ...opts, headers: { authorization: 'Bearer ' + token, 'x-byte-admin': '1', ...(opts.headers || {}) } });
const upload = (name, body, base = '/games/upload') => admin(`${base}?filename=${encodeURIComponent(name)}`, { method: 'POST', body, headers: { 'content-type': 'application/octet-stream' } });
const patch = (id, body) => admin('/games/' + id, { method: 'PATCH', body: JSON.stringify(body) });
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const publicList = async () => (await (await main('/__byte/games')).json()).games;
// Each game is served only on its own address (<id>.localhost). Tests connect to
// 127.0.0.1 and name that address in the Host header, as a browser would.
const plainFetch = globalThis.fetch;
const hostFetch = (url, host, o = {}) => new Promise((ok, no) => {
  const u = new URL(url);
  const r = require('http').request({ host: u.hostname, port: u.port, path: u.pathname + u.search, method: o.method || 'GET', headers: { ...(o.headers || {}), host } }, res => {
    const c = []; res.on('data', d => c.push(d)); res.on('end', () => ok(new Response([204, 304].includes(res.statusCode) ? null : Buffer.concat(c), { status: res.statusCode, headers: Object.entries(res.headers).flatMap(([k, v]) => [].concat(v).map(x => [k, x])) })));
  });
  r.on('error', no); r.end(o.body);
});
globalThis.fetch = (url, o = {}) => {
  const m = typeof url === 'string' && GAMES && url.startsWith(GAMES + '/g/') && /^\/g\/([a-z0-9-]+)\//.exec(url.slice(GAMES.length));
  return m ? hostFetch(url, `${m[1]}.localhost:${new URL(GAMES).port}`, o) : plainFetch(url, o);
};
const playUrl = async id => { const j = await (await main(`/__byte/games/${id}/play`)).json(); return GAMES + j.path; };
const gameDirs = () => fs.readdirSync(path.join(DATA, 'games')).filter(n => n !== 'index.json');

// A ZIP writer that can also lie, for the hostile cases.
function makeZip(entries) {
  const parts = [], cd = []; let off = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name), data = Buffer.from(e.data || '');
    const method = e.store ? 0 : 8, comp = e.store ? data : zlib.deflateRawSync(data);
    const usize = e.usize ?? data.length, flags = (e.flags || 0) | 0x800, crc = e.crc ?? crc32(data);
    const at = e.at ?? off;
    const lh = Buffer.alloc(30); lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(flags, 6); lh.writeUInt16LE(method, 8);
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(usize, 22); lh.writeUInt16LE(name.length, 26);
    if (e.at === undefined) { parts.push(lh, name, comp); off += 30 + name.length + comp.length; }
    const ch = Buffer.alloc(46); ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE((e.unix ? 3 : 0) << 8 | 20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(flags, 8);
    ch.writeUInt16LE(method, 10); ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(usize, 24); ch.writeUInt16LE(name.length, 28);
    ch.writeUInt32LE(((e.mode || 0) << 16) >>> 0, 38); ch.writeUInt32LE(at, 42);
    cd.push(ch, name);
  }
  const cdBuf = Buffer.concat(cd), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cdBuf.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...parts, cdBuf, end]);
}
const SOLO = '<!doctype html><html><head><meta charset="utf-8"><title>Solo</title><style>body{background:url(data:image/png;base64,AAAA)}</style></head><body><canvas id="c" width="320" height="240"></canvas><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw="><script>const c=document.getElementById("c").getContext("2d");c.fillRect(0,0,9,9);</script></body></html>';

// ---- owner-only access
test('nothing can be changed without the owner signing in', async () => {
  for (const [p, o] of [['/games', {}], ['/games/upload?filename=a.html', { method: 'POST', body: SOLO }], ['/games/x-abc', { method: 'DELETE' }], ['/games/x-abc', { method: 'PATCH', body: '{}' }], ['/games/order', { method: 'POST', body: '{"ids":[]}' }]]) {
    assert.equal((await fetch(ADMIN + '/admin/api' + p, { ...o, headers: { 'x-byte-admin': '1' } })).status, 401, p);
    assert.equal((await fetch(ADMIN + '/admin/api' + p, { ...o, headers: { 'x-byte-admin': '1', authorization: 'Bearer ' + 'A'.repeat(48) } })).status, 401, p + ' (made-up token)');
  }
  // The visitor side has no write operations at all.
  for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
    assert.equal((await main('/__byte/games', { method, body: method === 'DELETE' ? undefined : SOLO })).status, 405);
    assert.equal((await main('/__byte/games/upload?filename=a.html', { method })).status, 405);
  }
  assert.equal(gameDirs().length, 0);
  // Wrong address (another site's name pointed at the dashboard port).
  const st = await new Promise(ok => http.get({ host: '127.0.0.1', port: adminServer.address().port, path: '/admin/games', headers: { host: 'evil.example:1' } }, r => { r.resume(); ok(r.statusCode); }));
  assert.equal(st, 421);
  // The dashboard page itself: locked down, never framed, no cookie.
  const page = await fetch(ADMIN + '/admin/games');
  assert.equal(page.status, 200);
  assert.match(page.headers.get('content-security-policy'), /frame-ancestors 'none'/);
  assert.equal(page.headers.get('x-frame-options'), 'DENY');
  assert.equal(page.headers.get('set-cookie'), null);
  assert.ok(!(await page.text()).includes(process.env.BYTE_OWNER_PASSWORD));
});

test('signing in: no owner set, wrong password, missing header, then success', async () => {
  const pw = process.env.BYTE_OWNER_PASSWORD;
  delete process.env.BYTE_OWNER_PASSWORD;
  assert.equal((await admin('/login', { method: 'POST', body: JSON.stringify({ password: pw }) })).status, 503, 'no default owner account');
  process.env.BYTE_OWNER_PASSWORD = pw;
  assert.equal((await admin('/login', { method: 'POST', body: JSON.stringify({ password: 'nope' }) })).status, 401);
  assert.equal((await fetch(ADMIN + '/admin/api/login', { method: 'POST', body: JSON.stringify({ password: pw }) })).status, 400, 'needs the header other sites cannot send');
  const r = await admin('/login', { method: 'POST', body: JSON.stringify({ password: pw }) });
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('set-cookie'), null, 'no cookie: proxied sites share cookies with BYTE');
  assert.equal(r.headers.get('access-control-allow-origin'), null);
  token = (await r.json()).token;
  assert.equal((await admin('/games')).status, 200);
  const red = await main('/admin/games');
  assert.equal(red.status, 302);
  assert.equal(red.headers.get('location'), ADMIN + '/admin/games', 'on this machine: the local dashboard');
});

// ---- standalone HTML
let soloId;
test('standalone game: draft is invisible, publishing shows it, download is the exact file', async () => {
  const r = await upload('My Solo-Game.html', SOLO);
  assert.equal(r.status, 201);
  const g = (await r.json()).game; soloId = g.id;
  assert.deepEqual([g.title, g.kind, g.published, g.analysis.selfContained, g.entry], ['My Solo Game', 'html', false, 'yes', 'My Solo-Game.html']);
  assert.equal((await publicList()).length, 0, 'drafts are not listed');
  for (const p of ['play', 'download', 'thumb']) assert.equal((await main(`/__byte/games/${g.id}/${p}`)).status, 404, 'draft ' + p);
  assert.equal((await (await patch(g.id, { published: true, description: 'Fun', category: 'Arcade', tags: ['a', 'a', 'b'], featured: true })).json()).game.published, true);
  const list = await publicList();
  assert.equal(list.length, 1);
  assert.deepEqual(Object.keys(list[0]).sort(), ['added', 'category', 'description', 'download', 'featured', 'height', 'id', 'tags', 'thumb', 'title', 'updated', 'width']);
  assert.ok(!/html|zip|kind|original|entry|sha/i.test(JSON.stringify(list).replace(/"description":"[^"]*"/, '')), 'nothing technical reaches visitors');
  assert.deepEqual([list[0].download, list[0].tags, list[0].featured], [true, ['a', 'b'], true]);
  const d = await main(`/__byte/games/${g.id}/download`);
  assert.equal(d.status, 200);
  assert.match(d.headers.get('content-disposition'), /^attachment; filename="My Solo Game\.html"/);
  assert.equal(sha(Buffer.from(await d.arrayBuffer())), sha(SOLO), 'byte for byte');
  assert.equal(sha(fs.readFileSync(path.join(DATA, 'games', g.id, 'original', 'My Solo-Game.html'))), sha(SOLO), 'stored untouched');
  // Played: same page plus the player helper, from the games origin.
  const url = await playUrl(g.id);
  const pj = await (await main(`/__byte/games/${g.id}/play`)).json();
  assert.equal(pj.origin, `http://${g.id}.localhost:${new URL(GAMES).port}`, 'each game is given its own address');
  assert.equal((await plainFetch(url)).status, 404, 'not served on the shared address');
  assert.equal((await hostFetch(url, `other-game.localhost:${new URL(GAMES).port}`)).status, 404, 'not served on another game\'s address');
  const page = await fetch(url);
  const html = await page.text();
  assert.equal(page.status, 200);
  assert.ok(html.startsWith('<!doctype html><script src="/__byte/game-api.js" data-wisp="wss://wisp.example.test/"></script>'));
  assert.equal(html.replace('<script src="/__byte/game-api.js" data-wisp="wss://wisp.example.test/"></script>', ''), SOLO);
  assert.equal(page.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(page.headers.get('set-cookie'), null);
  assert.equal((await fetch(GAMES + '/__byte/game-api.js')).status, 200);
  const net = await fetch(GAMES + '/__byte/game-net.mjs');      // the transport games use for GAMES_WISP
  assert.equal(net.status, 200); assert.match(net.headers.get('content-type'), /javascript/); assert.equal(net.headers.get('access-control-allow-origin'), '*');
  assert.ok((await net.arrayBuffer()).byteLength > 100000);
  assert.equal((await main('/__byte/game-net.mjs')).status, 200);
  // Unpublish: gone for visitors at once, including an address handed out earlier.
  await patch(g.id, { published: false });
  assert.equal((await publicList()).length, 0);
  assert.equal((await fetch(url)).status, 404);
  assert.equal((await main(`/__byte/games/${g.id}/download`)).status, 404);
  await patch(g.id, { published: true });
});

test('download is offered only when the file is truly complete on its own', async () => {
  assert.equal(analyzeHtml(SOLO).selfContained, 'yes');
  for (const bad of ['<script src="engine.js"></script>', '<link rel="stylesheet" href="https://cdn.example.com/x.css">', '<img src="sprites/hero.png">', '<style>@import "a.css";</style>',
    '<style>b{background:url(img/bg.png)}</style>', '<audio src="music.ogg"></audio>', '<a href="level2.html">next</a>', '<script type="module">import x from "./m.js";</script>',
    '<div style="background:url(tile.png)"></div>', '<img srcset="a.png 1x, b.png 2x">', '<iframe src="inner.html"></iframe>', '<video poster="p.jpg"></video>'])
    assert.equal(analyzeHtml('<!doctype html><body>' + bad).selfContained, 'no', bad);
  for (const maybe of ['<script>fetch(levelUrl)</script>', '<script>var x=new XMLHttpRequest()</script>', '<script>new WebSocket(u)</script>', '<script>var s="https://example.com/api/";</script>', '<script>new Worker(w)</script>'])
    assert.equal(analyzeHtml('<!doctype html><body>' + maybe).selfContained, 'unsure', maybe);
  for (const fine of ['<a href="https://example.com/">credits</a>', '<a href="#top">top</a>', '<link rel="icon" href="favicon.ico">', '<script>fetch("data:application/wasm;base64,AA")</script>',
    '<script type="application/json">{"u":"https://x.example/a"}</script>', '<svg xmlns="http://www.w3.org/2000/svg"><use href="#a"/></svg>', '<script>new Worker(URL.createObjectURL(b))</script>', '<!-- <script src="x.js"></script> -->'])
    assert.equal(analyzeHtml('<!doctype html><body>' + fine).selfContained, 'yes', fine);

  const ext = (await (await upload('needs-files.html', '<!doctype html><script src="engine.js"></script>')).json()).game;
  await patch(ext.id, { published: true });
  assert.equal((await publicList()).find(x => x.id === ext.id).download, false);
  assert.equal((await main(`/__byte/games/${ext.id}/download`)).status, 404);
  assert.equal((await patch(ext.id, { downloadConfirmed: true })).status, 400, 'cannot be forced on');

  // "Unsure": the owner can allow it, but only after a clean offline check.
  const src = '<!doctype html><title>u</title><script>function later(u){return fetch(u)}</script>';
  const un = (await (await upload('unsure.html', src)).json()).game;
  await patch(un.id, { published: true });
  assert.equal((await publicList()).find(x => x.id === un.id).download, false);
  assert.equal((await patch(un.id, { downloadConfirmed: true })).status, 409, 'offline check first');
  let pv = await (await admin(`/games/${un.id}/preview?offline=1`)).json();
  const off = await fetch(GAMES + pv.path);
  assert.match(off.headers.get('content-security-policy'), /default-src data: blob: 'unsafe-inline'.*report-uri/);
  assert.equal(await off.text(), src, 'the offline check runs the exact file');
  await fetch(GAMES + pv.path.replace(/[^/]+$/, '__csp'), { method: 'POST', body: JSON.stringify({ 'csp-report': { 'blocked-uri': 'https://cdn.example.com/lib.js' } }) });
  const blocked = await patch(un.id, { downloadConfirmed: true });
  assert.equal(blocked.status, 409, 'it tried to load something: no download');
  assert.deepEqual((await (await admin('/games/' + un.id)).json()).game.offlineCheck.blocked, ['https://cdn.example.com/lib.js']);
  pv = await (await admin(`/games/${un.id}/preview?offline=1`)).json();
  await fetch(GAMES + pv.path);
  assert.equal((await patch(un.id, { downloadConfirmed: true })).status, 200);
  assert.equal((await publicList()).find(x => x.id === un.id).download, true);
  assert.equal(sha(Buffer.from(await (await main(`/__byte/games/${un.id}/download`)).arrayBuffer())), sha(src));
  // New files reset the decision.
  const rep = await (await upload('unsure2.html', src + '<!-- v2 -->', `/games/${un.id}/files`)).json();
  assert.deepEqual([rep.game.downloadConfirmed, rep.game.rev, rep.game.published], [false, 2, true]);
  assert.equal((await fetch(GAMES + pv.path)).status, 410, 'old addresses stop working after new files');
  for (const id of [ext.id, un.id]) assert.equal((await admin('/games/' + id, { method: 'DELETE' })).status, 200);
});

// ---- archives
let zipId;
test('game archive: folders kept, start page found, files served with the right types', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  const z = makeZip([{ name: 'mygame/' }, { name: 'mygame/index.html', data: '<!DOCTYPE html><script src="js/main.js"></script><img src="assets/img/a.png">' },
    { name: 'mygame/js/main.js', data: 'console.log(1)' }, { name: 'mygame/assets/img/a.png', data: png, store: true }, { name: 'mygame/assets/deep/er/level 1.json', data: '{"a":1}' },
    { name: 'mygame/code.wasm', data: Buffer.from([0, 97, 115, 109]) }, { name: 'mygame/docs/readme.html', data: '<p>readme' }, { name: '__MACOSX/mygame/._index.html', data: 'x' }, { name: 'mygame/.DS_Store', data: 'x' }]);
  const r = await upload('My Game.zip', z);
  assert.equal(r.status, 201);
  const g = (await r.json()).game; zipId = g.id;
  assert.deepEqual([g.kind, g.entry, g.fileCount, g.entries], ['zip', 'mygame/index.html', 6, ['mygame/docs/readme.html', 'mygame/index.html']]);
  const root = path.join(DATA, 'games', g.id, 'files');
  assert.ok(fs.existsSync(path.join(root, 'mygame/assets/deep/er/level 1.json')), 'not flattened');
  assert.ok(!fs.existsSync(path.join(root, '__MACOSX')));
  assert.equal(sha(fs.readFileSync(path.join(DATA, 'games', g.id, 'original', 'My Game.zip'))), sha(z), 'original archive kept');
  await patch(g.id, { published: true });
  const pub = (await publicList()).find(x => x.id === g.id);
  assert.equal(pub.download, false);
  assert.equal((await main(`/__byte/games/${g.id}/download`)).status, 404, 'archives are never downloads');
  const url = await playUrl(g.id), base = url.replace(/index\.html$/, '');
  assert.ok(url.endsWith('/mygame/index.html'));
  const html = await (await fetch(url)).text();
  assert.ok(html.startsWith('<!DOCTYPE html><script src="/__byte/game-api.js" data-wisp="wss://wisp.example.test/"></script><script src="js/main.js">'));
  for (const [f, type] of [['js/main.js', /^text\/javascript/], ['assets/img/a.png', /^image\/png/], ['assets/deep/er/level%201.json', /^application\/json/], ['code.wasm', /^application\/wasm/]]) {
    const x = await fetch(base + f);
    assert.equal(x.status, 200, f); assert.match(x.headers.get('content-type'), type);
  }
  assert.equal(sha(Buffer.from(await (await fetch(base + 'assets/img/a.png')).arrayBuffer())), sha(png));
  const part = await fetch(base + 'assets/img/a.png', { headers: { range: 'bytes=0-7' } });
  assert.equal(part.status, 206);
  // Nothing outside the game's own folder, however it is asked for.
  for (const bad of ['../../index.json', '..%2f..%2findex.json', '%2e%2e/%2e%2e/index.json', '../original/My%20Game.zip', '..%5c..%5cindex.json', '%00', 'js/../../../../../../etc/passwd'])
    assert.notEqual((await fetch(base + bad)).status, 200, bad);
  assert.equal((await fetch(base + 'nope/missing.png')).status, 404);
  const seen = (await (await admin('/games/' + g.id)).json()).game.errors;
  assert.ok(seen.some(e => e.type === 'missing' && e.detail === 'mygame/nope/missing.png'), 'missing files show up for the owner');
  // Tickets: tampering fails.
  const parts = url.split('/'); parts[5] = parts[5].replace(/.$/, c => (c === 'A' ? 'B' : 'A'));
  assert.notEqual((await fetch(parts.join('/'))).status, 200);
  assert.notEqual((await fetch(url.replace(g.id, soloId))).status, 200, 'a ticket only opens its own game');
});

test('several start pages: the owner chooses before it can be published', async () => {
  const g = (await (await upload('two.zip', makeZip([{ name: 'menu.html', data: '<p>a' }, { name: 'game.html', data: '<p>b' }]))).json()).game;
  assert.deepEqual([g.entry, g.entries], [null, ['game.html', 'menu.html']]);
  assert.equal((await patch(g.id, { published: true })).status, 409);
  assert.equal((await admin(`/games/${g.id}/preview`)).status, 409);
  assert.equal((await patch(g.id, { entry: '../../etc/passwd' })).status, 400);
  assert.equal((await patch(g.id, { entry: 'game.html', published: true })).status, 200);
  assert.ok((await playUrl(g.id)).endsWith('/game.html'));
  await admin('/games/' + g.id, { method: 'DELETE' });
});

test('hostile and broken archives are refused and leave nothing behind', async () => {
  const before = gameDirs().length;
  const ok = { name: 'index.html', data: '<p>x' };
  const zeros = Buffer.alloc(60 * 1024 * 1024);
  const twice = makeZip([ok, { name: 'big.bin', data: 'aaaa' }]);
  const cases = {
    'path traversal': makeZip([ok, { name: '../escape.txt', data: 'x' }]),
    'deep traversal': makeZip([ok, { name: 'a/b/../../../escape.txt', data: 'x' }]),
    'absolute path': makeZip([ok, { name: '/tmp/byte-escape.txt', data: 'x' }]),
    'windows drive': makeZip([ok, { name: 'C:/escape.txt', data: 'x' }]),
    'backslash traversal': makeZip([ok, { name: '..\\..\\escape.txt', data: 'x' }]),
    'control characters': makeZip([ok, { name: 'a\nb.txt', data: 'x' }]),
    'reserved name': makeZip([ok, { name: 'CON.txt', data: 'x' }]),
    'symlink': makeZip([ok, { name: 'link', data: '/etc/passwd', unix: true, mode: 0o120777 }]),
    'encrypted': makeZip([{ ...ok, flags: 1 }]),
    'duplicate names': makeZip([ok, { name: 'INDEX.html', data: '<p>y' }]),
    'file and folder share a name': makeZip([ok, { name: 'a', data: 'x' }, { name: 'a/b.txt', data: 'y' }]),
    'bomb (claims to be small)': makeZip([ok, { name: 'bomb.bin', data: zeros, usize: 10 }]),
    'bomb (unreasonable ratio)': makeZip([ok, { name: 'bomb.bin', data: zeros }]),
    'overlapping entries': makeZip([ok, { name: 'big.bin', data: 'aaaa' }, { name: 'again.bin', data: 'aaaa', at: 30 + 10 + zlib.deflateRawSync(Buffer.from('<p>x')).length }]),
    'bad checksum': makeZip([ok, { name: 'a.txt', data: 'hello', crc: 1 }]),
    'no page inside': makeZip([{ name: 'readme.txt', data: 'x' }]),
    'empty': makeZip([]),
    'cut short': twice.subarray(0, twice.length - 30),
    'not an archive': Buffer.from('this is not a zip file at all, just text'),
  };
  for (const [name, body] of Object.entries(cases)) {
    const r = await upload('bad.zip', body);
    assert.equal(r.status, 400, name);
    assert.ok((await r.json()).error.length > 5, name);
    assert.equal(gameDirs().length, before, name + ': nothing left behind');
  }
  assert.ok(!fs.existsSync(path.join(DATA, 'escape.txt')) && !fs.existsSync(path.join(DATA, 'games', 'escape.txt')) && !fs.existsSync('/tmp/byte-escape.txt'));
  assert.deepEqual(fs.readdirSync(path.join(DATA, 'tmp')), [], 'no temp files left');
  // Wrong kinds of file.
  assert.equal((await upload('game.exe', 'MZ')).status, 400);
  assert.equal((await upload('game.html', makeZip([ok]))).status, 400, 'an archive renamed .html');
  assert.equal((await upload('game.html', Buffer.from([0, 1, 2, 3, 0, 0]))).status, 400);
  assert.equal((await upload('../../evil.html', SOLO)).status, 201, 'a hostile upload name is reduced to a plain file name');
  const evil = (await (await admin('/games')).json()).games.find(x => x.originalName === 'evil.html');
  assert.ok(evil && fs.existsSync(path.join(DATA, 'games', evil.id, 'original', 'evil.html')));
  await admin('/games/' + evil.id, { method: 'DELETE' });
});

test('oversized uploads are stopped', async () => {
  const before = gameDirs().length;
  assert.equal((await upload('huge.html', '<!doctype html>' + 'x'.repeat(2 * 1024 * 1024))).status, 413);
  // Without a declared length (streamed), it is cut off while arriving.
  const st = await new Promise(ok => {
    const rq = http.request({ host: '127.0.0.1', port: adminServer.address().port, path: '/admin/api/games/upload?filename=huge.zip', method: 'POST', headers: { authorization: 'Bearer ' + token, 'x-byte-admin': '1', 'transfer-encoding': 'chunked' } }, r => { r.resume(); ok(r.statusCode); });
    rq.on('error', () => ok(0));
    const chunk = Buffer.alloc(256 * 1024, 65); let n = 0;
    const go = () => { if (n++ < 12 && rq.write(chunk)) setImmediate(go); else if (n <= 12) rq.once('drain', go); else rq.end(); };
    go();
  });
  assert.equal(st, 413);
  assert.equal(gameDirs().length, before);
  assert.deepEqual(fs.readdirSync(path.join(DATA, 'tmp')), []);
});

test('thumbnails, editing, order, deleting, and storage that survives a restart', async () => {
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
  assert.equal((await admin(`/games/${zipId}/thumb`, { method: 'POST', body: '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>' })).status, 400);
  assert.equal((await admin(`/games/${zipId}/thumb`, { method: 'POST', body: png })).status, 200);
  const pub = (await publicList()).find(x => x.id === zipId);
  const th = await main(pub.thumb);
  assert.deepEqual([th.status, th.headers.get('content-type'), th.headers.get('x-content-type-options')], [200, 'image/png', 'nosniff']);
  assert.equal(sha(Buffer.from(await th.arrayBuffer())), sha(png));
  assert.equal((await fetch(ADMIN + `/admin/api/games/${zipId}/thumb`)).status, 401);
  assert.equal((await patch(zipId, { title: '   ' })).status, 400);
  assert.equal((await (await patch(zipId, { title: 'Renamed <b>', width: 800, height: 600 })).json()).game.title, 'Renamed <b>');
  assert.equal((await admin('/games/order', { method: 'POST', body: JSON.stringify({ ids: [zipId, soloId] }) })).status, 200);
  assert.deepEqual((await publicList()).map(g => g.id), [zipId, soloId]);
  const st = (await (await admin('/games')).json()).storage;
  assert.ok(st.used > 0 && st.limit > st.used);
  // A second instance reading the same folder sees the same library (as after a restart).
  const again = createGames({ dataDir: fs.cpSync(DATA, DATA + '-copy', { recursive: true }) || DATA + '-copy', publicDir: path.join(__dirname, 'public') });
  assert.deepEqual(again._list().map(g => [g.id, g.published]).sort(), [[soloId, true], [zipId, true]].sort());
  fs.rmSync(DATA + '-copy', { recursive: true, force: true });
  assert.equal((await admin(`/games/${zipId}/thumb`, { method: 'DELETE' })).status, 200);
  assert.equal((await main(pub.thumb)).status, 404);
  assert.equal((await admin('/games/' + zipId, { method: 'DELETE' })).status, 200);
  assert.ok(!fs.existsSync(path.join(DATA, 'games', zipId)), 'files are removed');
  assert.equal((await main(`/__byte/games/${zipId}/play`)).status, 404);
  assert.deepEqual((await publicList()).map(g => g.id), [soloId]);
});

test('without a games port, games run from the main address in a locked sandbox', async () => {
  const j = await (await main(`/__byte/games/${soloId}/play`)).json();
  const r = await main(j.path);
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-security-policy'), /^sandbox allow-scripts/);
  assert.ok(!/allow-same-origin|allow-top-navigation|allow-popups/.test(r.headers.get('content-security-policy')));
});

test('dashboard behind an https front: previews come from the https games address, never plain http', async () => {
  const up = await upload('Front Test.html', '<!doctype html><title>f</title><canvas></canvas>');
  const uj = await up.json(); assert.equal(up.status, 201, JSON.stringify(uj));
  const g = uj.game;
  const H = { authorization: 'Bearer ' + token, 'x-byte-admin': '1' };
  // through the front (its name arrives in Host)
  const page = await hostFetch(ADMIN + '/admin/games', 'box.example.ts.net');
  assert.equal(page.status, 200);
  const csp = page.headers.get('content-security-policy');
  assert.match(csp, /frame-src https:\/\/box\.example\.ts\.net:8902;/);
  assert.ok(!/frame-src[^;]*http:/.test(csp), 'no plain-http frame source');
  assert.ok(page.headers.get('strict-transport-security'));
  const pv = await (await hostFetch(ADMIN + `/admin/api/games/${g.id}/preview`, 'box.example.ts.net', { headers: H })).json();
  assert.equal(pv.origin, 'https://box.example.ts.net:8902');
  assert.equal((await hostFetch(ADMIN + `/admin/api/games/${g.id}/preview`, 'box.example.ts.net')).status, 401, 'still needs the owner sign-in');
  // the front may also pass its name on instead
  const pv2 = await (await hostFetch(ADMIN + `/admin/api/games/${g.id}/preview`, '127.0.0.1', { headers: { ...H, 'x-forwarded-host': 'box.example.ts.net' } })).json();
  assert.equal(pv2.origin, 'https://box.example.ts.net:8902');
  // the game file itself is served for that address
  assert.equal((await hostFetch(GAMES + pv.path, 'box.example.ts.net:8902')).status, 200);
  // opened locally: unchanged
  const local = await (await admin(`/games/${g.id}/preview`)).json();
  assert.match(local.origin, /^http:\/\/[a-z0-9-]+\.localhost:\d+$/);
  await admin(`/games/${g.id}`, { method: 'DELETE' });
});

test('game pack: one archive, a folder per game, with picture and source', async () => {
  const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(40, 7)]);
  const pack = makeZip([
    { name: 'Space Race/' }, { name: 'Space Race/index.html', data: '<!doctype html><title>Space Race</title><script src="js/a.js"></script>' },
    { name: 'Space Race/js/a.js', data: 'var a=1' }, { name: 'Space Race/cover.png', data: PNG }, { name: 'Space Race/source.txt', data: 'https://example.com/space-race\n' },
    { name: 'Tiny_Solo/game.html', data: '<!doctype html><title>t</title><canvas></canvas><script>1</script>' }, { name: 'Tiny_Solo/Tiny_Solo.png', data: PNG },
    { name: 'Tiny_Solo/Website.url', data: '[InternetShortcut]\r\nURL=https://example.org/tiny\r\n' },
    { name: 'Uses Its Icon/index.html', data: '<!doctype html><img src="icon.png"><script src="x.js"></script>' }, { name: 'Uses Its Icon/x.js', data: '1' }, { name: 'Uses Its Icon/icon.png', data: PNG },
    { name: 'No Page Here/readme.txt', data: 'nothing' }, { name: 'No Page Here/pic.png', data: PNG },
    { name: 'Two Starts/menu.html', data: '<p>a' }, { name: 'Two Starts/play.html', data: '<p>b' },
    { name: 'notes.txt', data: 'loose file at the top is ignored' },
  ]);
  const before = (await (await admin('/games')).json()).games.length;
  const r = await upload('my pack.zip', pack); const j = await r.json();
  assert.equal(r.status, 201, JSON.stringify(j));
  assert.ok(j.pack, 'recognised as a pack');
  const by = Object.fromEntries(j.pack.added.map(g => [g.title, g]));
  assert.deepEqual(Object.keys(by).sort(), ['Space Race', 'Tiny Solo', 'Two Starts', 'Uses Its Icon']);
  assert.deepEqual(j.pack.skipped.map(x => x.name), ['No Page Here']);
  assert.match(j.pack.skipped[0].reason, /No HTML page/);
  for (const g of j.pack.added) assert.equal(g.published, false, 'packs arrive as drafts');
  // folder with several files
  const sr = by['Space Race'];
  assert.equal(sr.source, 'https://example.com/space-race'); assert.equal(sr.thumb, 'thumb.png'); assert.equal(sr.entry, 'index.html'); assert.equal(sr.kind, 'zip');
  const files = fs.readdirSync(path.join(DATA, 'games', sr.id, 'files'), { recursive: true }).map(String).sort();
  assert.deepEqual(files, ['index.html', 'js', 'js/a.js'], 'picture and source note are not left among the game files');
  // one page only: a single-file game, picture named after the folder, source from a shortcut
  const ts = by['Tiny Solo'];
  assert.equal(ts.kind, 'html'); assert.equal(ts.source, 'https://example.org/tiny'); assert.equal(ts.thumb, 'thumb.png'); assert.equal(ts.analysis.selfContained, 'yes');
  assert.equal(sha(fs.readFileSync(path.join(DATA, 'games', ts.id, 'original', 'game.html'))), ts.originalSha256);
  // a picture the game itself shows stays with the game
  assert.ok(fs.existsSync(path.join(DATA, 'games', by['Uses Its Icon'].id, 'files', 'icon.png')));
  assert.equal(by['Uses Its Icon'].thumb, 'thumb.png');
  // two possible start pages: saved, owner chooses
  assert.equal(by['Two Starts'].entry, null); assert.equal(by['Two Starts'].source, '');
  // source is for the owner only; games play
  await admin(`/games/${sr.id}`, { method: 'PATCH', body: JSON.stringify({ published: true }) });
  const list = await (await main('/__byte/games')).json();
  assert.ok(!JSON.stringify(list).includes('example.com/space-race'), 'visitors never see the source');
  assert.equal((await fetch(await playUrl(sr.id))).status, 200);
  assert.equal((await main(`/__byte/games/${sr.id}/thumb`)).status, 200);
  assert.equal((await (await admin(`/games/${sr.id}`, { method: 'PATCH', body: JSON.stringify({ source: 'edited by owner' }) })).json()).game.source, 'edited by owner');
  // publish many at once: those without a start page are skipped and named
  const ids = j.pack.added.map(g => g.id);
  const bp = await (await admin('/games/publish', { method: 'POST', body: JSON.stringify({ ids, published: true }) })).json();
  assert.equal(bp.changed, 2); assert.deepEqual(bp.skipped, ['Two Starts']);
  assert.equal((await (await main('/__byte/games')).json()).games.filter(g => ids.includes(g.id)).length, 3);
  assert.equal((await (await admin('/games/publish', { method: 'POST', body: JSON.stringify({ ids, published: false }) })).json()).changed, 3);
  assert.equal((await main('/__byte/games/publish', { method: 'POST', body: '{}' })).status, 405, 'not possible from the public site');
  await admin(`/games/${sr.id}`, { method: 'PATCH', body: JSON.stringify({ published: true }) });
  // the same pack again adds nothing twice
  const again = (await (await upload('my pack.zip', pack)).json()).pack;
  assert.equal(again.added.length, 0); assert.equal(again.skipped.length, 5);
  assert.equal((await (await admin('/games')).json()).games.length, before + 4);
  // inside one outer folder works the same
  const wrapped = (await (await upload('w.zip', makeZip([{ name: 'All Games/Alpha One/index.html', data: '<p>a' }, { name: 'All Games/Beta Two/index.html', data: '<p>b' }]))).json()).pack;
  assert.deepEqual(wrapped.added.map(g => g.title).sort(), ['Alpha One', 'Beta Two']);
  // archives from tools that store permissions without a file type (Python, some web zippers) are fine
  const typeless = await (await upload('Typeless Perms.zip', makeZip([{ name: 'index.html', data: '<p>t', unix: true, mode: 0o600 }, { name: 'a.js', data: '1', unix: true, mode: 0o644 }]))).json();
  assert.ok(typeless.game, JSON.stringify(typeless)); await admin(`/games/${typeless.game.id}`, { method: 'DELETE' });
  // an ordinary game archive is still one game
  const single = await (await upload('Plain Game.zip', makeZip([{ name: 'plain/index.html', data: '<p>x' }, { name: 'plain/js/a.js', data: '1' }]))).json();
  assert.ok(single.game && !single.pack); assert.equal(single.game.title, 'Plain Game');
  // nothing left in the temp folder
  assert.deepEqual(fs.readdirSync(path.join(DATA, 'tmp')), []);
  for (const g of [...j.pack.added, ...wrapped.added, single.game]) await admin(`/games/${g.id}`, { method: 'DELETE' });
});

test('signing out ends the session; guessing passwords is slowed down', async () => {
  assert.equal((await admin('/logout', { method: 'POST' })).status, 200);
  assert.equal((await admin('/games')).status, 401);
  let last = 0;
  for (let i = 0; i < 8; i++) last = (await admin('/login', { method: 'POST', body: JSON.stringify({ password: 'guess' + i }) })).status;
  assert.equal(last, 429);
  assert.equal((await admin('/login', { method: 'POST', body: JSON.stringify({ password: process.env.BYTE_OWNER_PASSWORD }) })).status, 429, 'even the right password waits');
});

test('dashboard on the network: private addresses only, and only on this machine\'s own name', async () => {
  const { games } = require('./server.js');
  for (const a of ['127.0.0.1', '::1', '10.0.0.5', '192.168.1.20', '172.16.0.9', '172.31.255.1', '::ffff:10.0.0.7', 'fd12:3456::1', 'fe80::1%eth0']) assert.ok(games.privateAddress(a), a);
  for (const a of ['8.8.8.8', '172.32.0.1', '172.15.0.1', '100.64.0.1', '193.168.1.1', '::ffff:1.2.3.4', '2001:db8::1', '', undefined]) assert.ok(!games.privateAddress(a), String(a));
  assert.equal((await hostFetch(ADMIN + '/admin/games', 'evil.example.com')).status, 421, 'a foreign name pointed at the port is refused');
});

test('GAMES_WISP: only a plain ws/wss address is accepted; without one nothing is added', async () => {
  for (const [value, want] of [['', null], ['https://wisp.example.test/', null], ['wss://user:pw@wisp.example.test/', null], ['not an address', null], ['wss://wisp.example.test/?x=1', null],
    ['ws://wisp.example.test:8080/w', 'ws://wisp.example.test:8080/w/'], ['  wss://wisp.example.test/  ', 'wss://wisp.example.test/']]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'byte-games-wisp-'));
    const g = createGames({ dataDir: dir, publicDir: path.join(__dirname, 'public'), env: {}, wisp: value });
    const res = { code: 0, writeHead(c) { this.code = c; }, end() {}, on() {}, once() {}, emit() {}, write() {} };
    g.serveGame({ method: 'HEAD', headers: {}, url: '/__byte/game-net.mjs' }, res, '/__byte/game-net.mjs', false);
    assert.equal(res.code, want ? 200 : 404, value);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
