'use strict';
// node --test    (a pretend sound site on localhost; the real one is never contacted)
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const { createSounds, parse, safeFile } = require('./sounds.js');

const item = (color, file, name) => `<div class="instant">
<div class="circle small-button-background" style="background-color:${color};"></div>
<button class="small-button" onclick="play('/media/sounds/${file}', 'loader-1', 'x')" title="Play ${name} sound" type="button"></button>
<div id="loader-1" class="loader"></div>
<div class="small-button-shadow"></div>
<a href="/en/instant/x/" class="instant-link link-secondary">${name}</a></div>`;
const PAGE = '<html><body>' + item('#FF0000', 'vine-boom.mp3', 'VINE BOOM') + item('#00ff00', 'tom &amp; jerry.mp3', 'Tom &amp; Jerry &#128512;')
  + item('#123456', 'vine-boom.mp3', 'Same file twice') + item('#000000', 'bad.mp3', 'Hot sexy moan') + item('#000000', '../../etc/passwd.mp3', 'Sneaky') + item('#000000', 'x.exe', 'Not audio') + '</body></html>';

let site, app, seen = [];
const sess = {};
test.before(async () => {
  site = http.createServer((req, res) => {
    seen.push(req.url);
    if (req.url.startsWith('/en/index/us/') || req.url.startsWith('/en/search/')) { res.writeHead(200, { 'content-type': 'text/html' }); return res.end(PAGE); }
    if (req.url === '/media/sounds/vine-boom.mp3') { res.writeHead(200, { 'content-type': 'audio/mpeg', 'content-length': 4 }); return res.end(Buffer.from([1, 2, 3, 4])); }
    if (req.url === '/media/sounds/page.mp3') { res.writeHead(200, { 'content-type': 'text/html' }); return res.end('<script>1</script>'); }
    if (req.url === '/media/sounds/away.mp3') { res.writeHead(302, { location: 'http://127.0.0.1:1/x.mp3' }); return res.end(); }
    res.writeHead(404); res.end();
  });
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  const sounds = createSounds({ base: `http://127.0.0.1:${site.address().port}` });
  app = http.createServer((req, res) => { if (!sounds.handle(req, res, req.url, sess)) { res.writeHead(418); res.end(); } });
  await new Promise(r => app.listen(0, '127.0.0.1', r));
});
test.after(() => { site.close(); app.close(); site.closeAllConnections(); app.closeAllConnections(); });
const get = (p, o) => fetch(`http://127.0.0.1:${app.address().port}${p}`, o);

test('reads sounds from a results page, leaving out unsafe and explicit ones', () => {
  const list = parse(PAGE);
  assert.deepEqual(list, [{ name: 'VINE BOOM', file: 'vine-boom.mp3', color: '#ff0000' }, { name: 'Tom & Jerry 😀', file: 'tom & jerry.mp3', color: '#00ff00' }]);
  assert.equal(safeFile('a/b.mp3'), null); assert.equal(safeFile('..%2Fb.mp3'), null); assert.equal(safeFile('b.wav'), null); assert.equal(safeFile('%E0%A4%A.mp3'), null);
  assert.equal(safeFile('ok%20one.mp3'), 'ok one.mp3');
});
test('search and trending answer as JSON and are fetched once', async () => {
  const a = await (await get('/__byte/sounds')).json();
  assert.equal(a.sounds.length, 2);
  const b = await (await get('/__byte/sounds?q=vine%20boom&page=2')).json();
  assert.equal(b.sounds[0].file, 'vine-boom.mp3');
  await get('/__byte/sounds?q=vine%20boom&page=2');
  assert.deepEqual(seen.filter(u => u.startsWith('/en/')), ['/en/index/us/?page=1', '/en/search/?name=vine%20boom&page=2']);
  assert.deepEqual((await (await get('/__byte/sounds?q=porn')).json()).sounds, [], 'explicit searches are not sent on');
  assert.equal((await get('/__byte/sounds', { method: 'POST' })).status, 405);
});
test('audio passes through only when it is a sound on that site', async () => {
  const r = await get('/__byte/sound/vine-boom.mp3');
  assert.equal(r.status, 200); assert.equal(r.headers.get('content-type'), 'audio/mpeg'); assert.equal(r.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual([...new Uint8Array(await r.arrayBuffer())], [1, 2, 3, 4]);
  assert.equal((await get('/__byte/sound/page.mp3')).status, 502, 'not audio');
  assert.equal((await get('/__byte/sound/away.mp3')).status, 502, 'redirects are not followed');
  assert.equal((await get('/__byte/sound/missing.mp3')).status, 404);
  assert.equal((await get('/__byte/sound/..%2F..%2Fsecret.mp3')).status, 404);
  assert.equal((await get('/__byte/sound/thing.html')).status, 404);
  assert.equal((await get('/__byte/other')).status, 418, 'other addresses are left alone');
});
test('a visitor cannot hammer the sound site', async () => {
  const s2 = createSounds({ base: `http://127.0.0.1:${site.address().port}` }), me = {};
  let limited = 0;
  for (let i = 0; i < 45; i++) { const res = { writeHead(c) { if (c === 429) limited++; }, end() {} }; s2.handle({ method: 'GET' }, res, '/__byte/sounds?q=same', me); }
  assert.equal(limited, 5);
});
