'use strict';
// Test rig for scripts/check-game-wisp.py: a wisp server, an "outside" server a game talks to,
// and a page that frames a game page carrying BYTE's game helper. Prints its ports as JSON.
const http = require('http'), fs = require('fs'), path = require('path'), zlib = require('zlib'), os = require('os');
const { WebSocketServer } = require('ws');
const wisp = require('@mercuryworkshop/wisp-js/server');
wisp.server.options.allow_private_ips = true; wisp.server.options.allow_loopback_ips = true;
try { wisp.logging.set_level(wisp.logging.ERROR); } catch {}
const ROOT = path.join(__dirname, '..');
const lan = Object.values(os.networkInterfaces()).flat().find(a => a.family === 'IPv4' && !a.internal).address;
const seen = { http: 0, ws: 0, wisp: 0 };

// the outside server: no CORS headers except on /cors, so a browser could not read it directly
const outside = http.createServer((req, res) => {
  seen.http++;
  const u = new URL(req.url, 'http://x');
  if (u.pathname === '/seen') return res.end(JSON.stringify(seen));
  if (u.pathname === '/hello') return res.end('hello from outside');
  if (u.pathname === '/cors') { res.writeHead(200, { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }); return res.end('direct ok'); }
  if (u.pathname === '/busy') { const own = !!req.headers.referer; res.writeHead(own ? 200 : 429, { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' }); return res.end(own ? 'direct ok' : 'slow down'); }   // only a browser's own request is let in
  if (u.pathname === '/redirect') { res.writeHead(302, { location: '/hello?after=redirect' }); return res.end(); }
  if (u.pathname === '/gz') { res.writeHead(200, { 'content-encoding': 'gzip', 'content-type': 'application/json' }); return res.end(zlib.gzipSync(JSON.stringify({ packed: true, pad: 'x'.repeat(5000) }))); }
  if (u.pathname === '/slow') return void setTimeout(() => res.end('late'), 8000);
  if (u.pathname === '/none') { res.writeHead(204); return res.end(); }
  if (u.pathname === '/echo') { const c = []; req.on('data', d => c.push(d)); return req.on('end', () => { res.writeHead(201, { 'content-type': 'application/json', 'x-extra': 'yes', 'x-hidden': 'yes', 'server': 'rig', 'access-control-expose-headers': 'X-Extra' }); res.end(JSON.stringify({ method: req.method, body: Buffer.concat(c).toString(), type: req.headers['content-type'] || '', custom: req.headers['x-game'] || '', origin: req.headers.origin || '', ua: req.headers['user-agent'] || '' })); }); }
  res.writeHead(404); res.end('no');
});
// (its own port: curl offers an HTTP/2 upgrade on plain http, which Node would hand to the socket server)
const wsHttp = http.createServer((q, r) => { r.writeHead(404); r.end(); });
const wss = new WebSocketServer({ server: wsHttp, path: '/ws' });
wss.on('connection', (s, req) => { seen.ws++; s.send('welcome ' + (req.headers['sec-websocket-protocol'] || 'none')); s.on('message', (d, bin) => s.send(bin ? d : 'echo:' + d, { binary: bin })); });

const wispServer = http.createServer((q, r) => { r.writeHead(404); r.end(); });
wispServer.on('upgrade', (req, socket, head) => { seen.wisp++; wisp.server.routeRequest(req, socket, head); });

const WISP = () => process.env.RIG_WISP || (process.env.RIG_DEAD_WISP ? 'ws://127.0.0.1:9/' : null) || `ws://${lan}:${wispServer.address().port}/`;
const page = http.createServer((req, res) => {
  const p = req.url.split('?')[0];
  const js = f => { res.writeHead(200, { 'content-type': 'text/javascript', 'access-control-allow-origin': '*' }); fs.createReadStream(f).pipe(res); };
  if (p === '/__byte/game-api.js') return js(path.join(ROOT, 'public/game-api.js'));
  if (p === '/__byte/game-net.mjs') return js(require.resolve('@mercuryworkshop/libcurl-transport').replace(/index\.js$/, 'index.mjs'));
  res.writeHead(200, { 'content-type': 'text/html' });
  if (p === '/game.html') return res.end(`<!doctype html><script src="/__byte/game-api.js" data-wisp="${WISP()}"></script><title>game</title><p>game</p>`);
  if (p === '/own.txt') return res.end('own file');
  res.end('<!doctype html><title>host</title><iframe id="g" src="/game.html"></iframe>');
});
(async () => {
  for (const [s, h] of [[outside, '0.0.0.0'], [wsHttp, '0.0.0.0'], [wispServer, '0.0.0.0'], [page, '127.0.0.1']]) await new Promise(r => s.listen(0, h, r));
  console.log(JSON.stringify({ page: page.address().port, outside: `${lan}:${outside.address().port}`, ws: `${lan}:${wsHttp.address().port}`, wisp: wispServer.address().port }));
})();
