'use strict';
// node --test    (starts a throwaway site on localhost and proxies it)
process.env.ALLOW_PRIVATE = '1';
process.env.BYTE_DATA = require('fs').mkdtempSync(require('path').join(require('os').tmpdir(), 'byte-test-'));
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const zlib = require('zlib');
const { server, rewriteHtml, rewriteCss, px, isBlockedIp, Jar, unproxy } = require('./server.js');

let site, sitePort, proxyPort, cookie = '';
const seen = [];

const PAGE = `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="default-src 'none'">
<title>T</title><link rel="stylesheet" href="/s.css" integrity="sha256-x"><script src="//cdn.example.com/a.js"></script>
<style>body{background:url(/bg.png)}</style></head><body>
<a href="/next?a=1&amp;b=2" target="_top">n</a><a href="rel.html">r</a><a href="#x">h</a><a href="mailto:a@b.c">m</a>
<img src="https://img.example.com/i.png" srcset="/a.png 1x, https://img.example.com/b.png 2x">
<form action="/post" method="post"></form><script>var s = "<a href='/untouched'>";</script></body></html>`;

test.before(async () => {
  site = http.createServer((req, res) => {
    seen.push({ url: req.url, headers: req.headers });
    if (req.url === '/') { res.setHeader('Set-Cookie', ['sid=abc; Path=/; HttpOnly', 'theme=dark; Path=/']); res.setHeader('X-Frame-Options', 'DENY'); res.setHeader('Content-Type', 'text/html'); return res.end(PAGE); }
    if (req.url === '/gz') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'content-encoding': 'gzip' }); return res.end(zlib.gzipSync('<html><head></head><body><a href="/z">é</a></body></html>')); }
    if (req.url === '/latin') { res.writeHead(200, { 'content-type': 'text/html; charset=iso-8859-1' }); return res.end(Buffer.from('<html><head></head><body>caf\xe9</body></html>', 'latin1')); }
    if (req.url === '/s.css') { res.setHeader('Content-Type', 'text/css'); return res.end('@import "/other.css"; a{background:url(img/x.png)}'); }
    if (req.url === '/bigheaders') { res.writeHead(200, { 'content-type': 'text/plain', 'set-cookie': Array.from({ length: 40 }, (_, i) => `big${i}=${'x'.repeat(1000)}; Path=/only-here`) }); return res.end('ok'); }
    if (req.url === '/redir') { res.writeHead(302, { location: '/landed' }); return res.end(); }
    if (req.url === '/bin') { res.setHeader('Content-Type', 'application/octet-stream'); return res.end(Buffer.from([0, 1, 2, 255])); }
    if (req.url === '/echo') { let b = ''; req.on('data', c => b += c); return req.on('end', () => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ method: req.method, body: b, cookie: req.headers.cookie || '', referer: req.headers.referer || '' })); }); }
    if (req.url === '/bomb') { res.writeHead(200, { 'content-type': 'text/css', 'content-encoding': 'gzip' }); return res.end(zlib.gzipSync(Buffer.alloc(120 * 1024 * 1024))); }
    if (req.url === '/cut') { res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': '1000000' }); res.write(Buffer.alloc(1000)); return void setTimeout(() => res.socket.destroy(), 150); }
    res.statusCode = 404; res.end('nope');
  });
  await new Promise(r => site.listen(0, '127.0.0.1', r));
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  sitePort = site.address().port; proxyPort = server.address().port;
});
test.after(() => { site.close(); server.close(); site.closeAllConnections(); server.closeAllConnections(); });

const S = () => `http://127.0.0.1:${sitePort}`;
async function get(path, opts = {}) {
  const r = await fetch(`http://127.0.0.1:${proxyPort}${path}`, { redirect: 'manual', ...opts, headers: { cookie, ...(opts.headers || {}) } });
  const sc = r.headers.get('set-cookie');
  if (sc && sc.startsWith('pxsid=')) cookie = sc.split(';')[0];
  return r;
}

test('rewrites a page so everything stays in the proxy', async () => {
  const r = await get(`/p/${S()}/`);
  const html = await r.text();
  assert.equal(r.status, 200);
  assert.equal(r.headers.get('x-frame-options'), null);
  assert.ok(!html.includes('Content-Security-Policy'));
  assert.ok(!html.includes('integrity='));
  assert.ok(html.indexOf('/__px/client.js') < html.indexOf('<title>'), 'client script comes first');
  assert.ok(html.includes(`href="/p/${S()}/s.css"`));
  assert.ok(html.includes('src="/p/http://cdn.example.com/a.js"'));
  assert.ok(html.includes(`url("/p/${S()}/bg.png")`));
  assert.ok(html.includes(`href="/p/${S()}/next?a=1&amp;b=2" target="_self"`));
  assert.ok(html.includes(`href="/p/${S()}/rel.html"`));
  assert.ok(html.includes('href="#x"') && html.includes('href="mailto:a@b.c"'));
  assert.ok(html.includes('src="/p/https://img.example.com/i.png"'));
  assert.ok(html.includes(`srcset="/p/${S()}/a.png 1x, /p/https://img.example.com/b.png 2x"`));
  assert.ok(html.includes(`action="/p/${S()}/post"`));
  assert.ok(html.includes(`"<a href='/untouched'>"`), 'script text is left alone');
});

test('cookies stay on the server; scripts only see non-HttpOnly ones', async () => {
  const html = await (await get(`/p/${S()}/`)).text();
  assert.match(html, /window\.__pxc=\{"c":"theme=dark"\}/);
  const j = await (await get(`/p/${S()}/echo`, { headers: { referer: `http://127.0.0.1:${proxyPort}/p/${S()}/page` } })).json();
  assert.equal(j.cookie, 'sid=abc; theme=dark');
  assert.equal(j.referer, `${S()}/page`);
  assert.ok(!seen.some(s => /pxsid/.test(s.headers.cookie || '')), 'the proxy session cookie never reaches a site');
  await get('/__px/cookie', { method: 'POST', body: JSON.stringify({ url: `${S()}/`, cookie: 'js=1; path=/' }) });
  await get('/__px/cookie', { method: 'POST', body: JSON.stringify({ url: `${S()}/`, cookie: 'sid=stolen; path=/' }) });
  const k = await (await get(`/p/${S()}/echo`)).json();
  assert.equal(k.cookie, 'sid=abc; theme=dark; js=1', 'a script cannot overwrite an HttpOnly cookie');
});

test('css, redirects, posts, binary, gzip and charsets', async () => {
  assert.equal(await (await get(`/p/${S()}/s.css`)).text(), `@import "/p/${S()}/other.css"; a{background:url("/p/${S()}/img/x.png")}`);
  const r = await get(`/p/${S()}/redir`);
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), `/p/${S()}/landed`);
  const p = await (await get(`/p/${S()}/echo`, { method: 'POST', body: 'a=1' })).json();
  assert.deepEqual([p.method, p.body], ['POST', 'a=1']);
  assert.deepEqual([...new Uint8Array(await (await get(`/p/${S()}/bin`)).arrayBuffer())], [0, 1, 2, 255]);
  const gz = await (await get(`/p/${S()}/gz`)).text();
  assert.ok(gz.includes(`href="/p/${S()}/z">é`));
  assert.ok((await (await get(`/p/${S()}/latin`)).text()).includes('café'));
});

test('at a public address /browse is not a page of its own: it lands on the home page', async () => {
  const ask = (p, headers) => new Promise((ok, no) => require('http').get({ host: '127.0.0.1', port: proxyPort, path: p, headers: { cookie, ...headers } }, r => { r.resume(); ok(r); }).on('error', no));
  const pub = { host: 'apps.example.test', 'sec-fetch-dest': 'document' };
  let r = await ask('/browse', pub); assert.equal(r.statusCode, 302); assert.equal(r.headers.location, '/');
  r = await ask('/browse?url=example.com', pub); assert.equal(r.headers.location, '/?url=example.com');
  assert.equal((await ask('/?url=example.com', pub)).statusCode, 200);                                     // the launcher, which opens it after the click
  assert.equal((await ask('/browse', { host: 'apps.example.test', 'sec-fetch-dest': 'iframe' })).statusCode, 200);   // inside the launcher's frame
  assert.equal((await ask('/browse', { host: '127.0.0.1:8900', 'sec-fetch-dest': 'document' })).statusCode, 200);    // on this machine
});

test('old ?url= links open the browser', async () => {
  const r = await get('/?url=example.com', { redirect: 'manual' });
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/browse?url=example.com');
});

test('theme media: listed themes only, no path tricks', async () => {
  const list = await (await get('/__byte/themes')).json();
  assert.equal(list.themes.length, 14);
  assert.ok(!JSON.stringify(list).includes('.mp4'), 'original file names are not exposed');
  for (const bad of ['/theme/nope/poster.jpg', '/theme/blue/other.mp4', '/theme/blue/../../server.js', '/theme/..%2f..%2fserver.js/poster.jpg'])
    assert.equal((await get(bad)).status, 404, bad);
  if (list.themes[0].ready) {
    const r = await get(`/theme/${list.themes[0].id}/thumb.jpg`);
    assert.equal(r.status, 200);
    assert.match(r.headers.get('cache-control'), /private/);
    const part = await get(`/theme/${list.themes[0].id}/loop.mp4`, { headers: { range: 'bytes=0-99' } });
    assert.equal(part.status, 206);
    assert.equal((await part.arrayBuffer()).byteLength, 100);
  }
});

test('responses with very large headers still load', async () => {
  const r = await get(`/p/${S()}/bigheaders`);
  assert.equal(r.status, 200);
  assert.equal(await r.text(), 'ok');
});

test('a stray root path is sent back to the page\'s own site', async () => {
  const r = await get('/api/data?x=1', { headers: { referer: `http://127.0.0.1:${proxyPort}/p/${S()}/deep/page` } });
  assert.equal(r.status, 307);
  assert.equal(r.headers.get('location'), `/p/${S()}/api/data?x=1`);
  assert.equal((await get('/api/data')).status, 404);
});

test('accepts sloppy addresses and serves the UI', async () => {
  assert.equal((await get(`/p/http:/127.0.0.1:${sitePort}/bin`)).status, 200);
  assert.equal((await get(`/p/${encodeURIComponent(S() + '/bin')}`)).status, 200);
  assert.equal((await get('/p/ftp://example.com/')).status, 400);
  assert.match(await (await get('/browse')).text(), /<title>BYTE<\/title>/);
  const home = await (await get('/')).text();                       // the launcher: black until clicked, apps open from this same address
  assert.match(home, /id="cover"/); assert.match(home, /var BYTE_SITE = '';/);
  require('child_process').execFileSync(process.execPath, [require('path').join(__dirname, 'scripts/build-launcher.js'), '--check']);
  assert.match(await (await get('/apps')).text(), /href="\/browse"[\s\S]*<h2>BYTE<\/h2>/);
  assert.match(await (await get('/__px/client.js')).text(), /__pxInit/);
});

test('BYTE\'s own address in a sign-in request is put back to the site\'s', async () => {
  const B = `http://127.0.0.1:${proxyPort}`, page = `${B}/p/${S()}/app/`;
  // What a page computes from location.origin: BYTE's address. The site must receive its own.
  const cb = encodeURIComponent(B + '/redirect/back.html');
  await get(`/p/${S()}/authorize?client_id=abc&redirect_uri=${cb}&state=xyz`, { headers: { referer: page } });
  assert.equal(seen.at(-1).url, '/authorize?client_id=abc&redirect_uri=' + encodeURIComponent(S() + '/redirect/back.html') + '&state=xyz');
  // A full proxied address becomes the real one; everything else in the query is untouched.
  await get(`/p/${S()}/go?next=${encodeURIComponent(B + '/p/https://other.example/a?b=1')}&q=a+b%20c`, { headers: { referer: page } });
  assert.equal(seen.at(-1).url, '/go?next=' + encodeURIComponent('https://other.example/a?b=1') + '&q=a+b%20c');
  // The same in a form body (the token request) and in JSON, with the length corrected.
  const form = 'grant_type=authorization_code&code=c1&redirect_uri=' + B + '/redirect/back.html';
  let r = await (await get(`/p/${S()}/echo`, { method: 'POST', body: form, headers: { referer: page, 'content-type': 'application/x-www-form-urlencoded' } })).json();
  assert.equal(r.body, 'grant_type=authorization_code&code=c1&redirect_uri=' + S() + '/redirect/back.html');
  r = await (await get(`/p/${S()}/echo`, { method: 'POST', body: JSON.stringify({ origin: B, n: 'é' }), headers: { referer: page, 'content-type': 'application/json' } })).json();
  assert.deepEqual(JSON.parse(r.body), { origin: S(), n: 'é' });
  // Without a proxied page behind the request nothing is changed, and other bodies pass through as they are.
  await get(`/p/${S()}/authorize?redirect_uri=${cb}`);
  assert.equal(seen.at(-1).url, '/authorize?redirect_uri=' + cb);
  r = await (await get(`/p/${S()}/echo`, { method: 'POST', body: 'plain ' + B, headers: { referer: page, 'content-type': 'application/octet-stream' } })).json();
  assert.equal(r.body, 'plain ' + B);
});

test('address restoring: encodings and look-alike addresses', () => {
  const B = 'https://byte.example', SITE = 'https://play.site.example';
  assert.equal(unproxy('?a=https%3A%2F%2Fbyte.example%2Fcb', B, SITE), '?a=https%3A%2F%2Fplay.site.example%2Fcb');
  assert.equal(unproxy('?a=https%3a%2f%2fbyte.example%2fcb', B, SITE), '?a=https%3A%2F%2Fplay.site.example%2fcb');
  assert.equal(unproxy('?a=https%253A%252F%252Fbyte.example%252Fcb', B, SITE), '?a=https%253A%252F%252Fplay.site.example%252Fcb');
  assert.equal(unproxy('?a=https://byte.example', B, SITE), '?a=https://play.site.example');
  assert.equal(unproxy('?a=https%3A%2F%2Fbyte.example%2Fp%2Fhttps%3A%2F%2Fx.example%2Fy', B, SITE), '?a=https%3A%2F%2Fx.example%2Fy');
  // Not BYTE's address: a longer host, another port, a path that only starts like the proxy's.
  for (const other of ['?a=https://byte.example.evil/x', '?a=https://byte.example:8443/x', '?a=https://byte.examples', '?a=http://byte.example/x'])
    assert.equal(unproxy(other, B, SITE), other);
  assert.equal(unproxy('?a=https://byte.example/p/notes', B, SITE), '?a=https://play.site.example/p/notes');
  assert.equal(unproxy('?a=1', B, B), '?a=1');
  assert.equal(unproxy('', B, SITE), '');
});

test('private and loopback addresses are refused', () => {
  for (const ip of ['127.0.0.1', '10.0.0.9', '192.168.1.1', '172.16.5.5', '169.254.169.254', '0.0.0.0', '100.64.0.1',
    '::1', '::', 'fe80::1', 'fd00::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::7f00:1', 'not-an-ip'])
    assert.equal(isBlockedIp(ip), true, ip);
  for (const ip of ['1.1.1.1', '93.184.216.34', '2606:4700:4700::1111', '::ffff:1.1.1.1']) assert.equal(isBlockedIp(ip), false, ip);
});

test('rewriter edge cases', () => {
  const b = 'https://a.com/d/p.html';
  assert.equal(px('  ../x  ', b), '/p/https://a.com/x');
  assert.equal(px('javascript:void(0)', b), 'javascript:void(0)');
  assert.equal(px('data:image/png;base64,AA', b), 'data:image/png;base64,AA');
  assert.equal(rewriteCss("a{b:url( 'x.png' )}", b), 'a{b:url("/p/https://a.com/d/x.png")}');
  assert.equal(rewriteHtml('<p>no head</p>', b, '<I>'), '<I><p>no head</p>');
  assert.equal(rewriteHtml('<!DOCTYPE html><p>x</p>', b, '<I>'), '<!DOCTYPE html><I><p>x</p>');
  assert.equal(rewriteHtml('<head><base href="https://b.com/q/"><a href="r">', b, ''), '<head><base href="/p/https://b.com/q/"><a href="/p/https://b.com/q/r">');
  assert.equal(rewriteHtml('<head><meta http-equiv="refresh" content="3; url=/go">', b, ''), '<head><meta http-equiv="refresh" content="3; url=/p/https://a.com/go">');
  assert.equal(rewriteHtml('<head><!-- <a href="/c"> --><a title="a>b" href=/q>', b, ''), '<head><!-- <a href="/c"> --><a title="a>b" href="/p/https://a.com/q">');
});

test('cookie jar scoping', () => {
  const j = new Jar(), u = s => new URL(s);
  j.set('a=1; Domain=example.com; Path=/', u('https://www.example.com/'));
  j.set('b=2; Path=/app', u('https://www.example.com/app/x'));
  j.set('c=3; Secure', u('https://www.example.com/'));
  j.set('evil=1; Domain=other.com', u('https://www.example.com/'));
  j.set('old=1; Max-Age=0', u('https://www.example.com/'));
  assert.equal(j.get(u('https://www.example.com/app/y')), 'b=2; a=1; c=3');
  assert.equal(j.get(u('http://sub.example.com/')), 'a=1');
  assert.equal(j.get(u('https://other.com/')), '');
  assert.equal(j.get(u('https://notexample.com/')), '');
});

test('hostile and broken sites: packed "bombs" are refused, a download cut off half way ends instead of hanging', async () => {
  const before = process.memoryUsage().rss;
  const r = await get(`/p/${S()}/bomb`);
  assert.equal(r.status, 502); await r.arrayBuffer();
  assert.ok(process.memoryUsage().rss - before < 300 * 1024 * 1024, 'the 120 MB of zeros were not unpacked');
  const t0 = Date.now();
  await assert.rejects(async () => { const c = await get(`/p/${S()}/cut`); await c.arrayBuffer(); });
  assert.ok(Date.now() - t0 < 5000, 'ended promptly');
  assert.equal((await get('/p/https%3A%ZZ')).status, 400);
  assert.equal((await get('/scram/%ZZ')).status, 404);
});
test('the session cookie: ordinary by a link from another site, partitioned only inside a frame, and renewed in kind', async () => {
  const ask = headers => fetch(`http://127.0.0.1:${proxyPort}/`, { headers }).then(r => r.headers.get('set-cookie') || '');
  assert.match(await ask({ 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'document' }), /^pxsid=[a-f0-9]{48}; .*SameSite=Lax/, 'arriving by a link');
  const framed = await ask({ 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'iframe' });
  assert.match(framed, /^pxsidp=[a-f0-9]{48}; .*SameSite=None; Secure; Partitioned/);
  assert.equal(await ask({ cookie: framed.split(';')[0], 'sec-fetch-site': 'same-origin' }), '', 'the framed session is recognised');
  // its session is gone (restart): requests from inside the frame are same-origin, and still get a cookie that works in a frame
  assert.match(await ask({ cookie: 'pxsidp=' + 'ab'.repeat(24), 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'empty' }), /^pxsidp=.*Partitioned/);
  // a form on another site cannot plant cookies
  const plant = await fetch(`http://127.0.0.1:${proxyPort}/__px/cookie`, { method: 'POST', headers: { cookie, origin: 'https://evil.example', 'content-type': 'text/plain' }, body: JSON.stringify({ url: S() + '/', cookie: 'x=1' }) });
  assert.equal(plant.status, 403);
});
test('custom domains: a WebSocket on a domain that is not connected is refused like a page is', async () => {
  const net = require('net');
  const first = await new Promise(ok => {
    const c = net.connect(proxyPort, '127.0.0.1', () => c.write(`GET /__px/ws/${encodeURIComponent(S())}/ws://127.0.0.1:${sitePort}/x HTTP/1.1\r\nHost: not-connected.example\r\nX-Byte-Custom-Domain: 1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n`));
    let b = ''; c.on('data', d => { b += d; }); c.on('close', () => ok(b.split('\r\n')[0])); c.on('error', () => ok('error')); setTimeout(() => { c.destroy(); }, 3000);
  });
  assert.match(first, /^HTTP\/1\.1 421/);
});
