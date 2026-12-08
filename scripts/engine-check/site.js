'use strict';
// A small pretend website for checking BYTE's engines. It only listens on this
// machine. Each /t/<name>.html page runs checks in the browser and leaves the
// outcome in window.__results; run.py opens them through BYTE and reads it.
// Host A is 127.0.0.1:<port>, host B (another origin) is localhost:<port>.
const http = require('http');
const zlib = require('zlib');
const crypto = require('crypto');
const PORT = +process.env.SITE_PORT || 8961;
const WS_PORT = PORT + 5;
const A = `http://127.0.0.1:${PORT}`, B = `http://localhost:${PORT}`, WS = `ws://127.0.0.1:${WS_PORT}`;

// Shared by every test page: t(name, fn) records true, or the reason it failed.
const HARNESS = `
window.__results = {}; window.__done = false;
const A = ${JSON.stringify(A)}, B = ${JSON.stringify(B)}, WS = ${JSON.stringify(WS)};
const pending = [];
const loaded = new Promise(r => document.readyState === 'complete' ? r() : addEventListener('load', () => r(), { once: true }));
function t(name, fn) {
  pending.push((async () => {
    try {
      await loaded;                                // the whole page, including markup after this script
      const r = await Promise.race([fn(), new Promise((_, no) => setTimeout(() => no(new Error('timed out')), 8000))]);
      __results[name] = r === undefined || r === true ? true : String(r);
    } catch (e) { __results[name] = 'threw: ' + (e && e.message || e); }
  })());
}
const all = (...parts) => { for (const r of parts) if (r !== true) return r === false ? 'a part of this check failed' : r; return true; };
const eq = (got, want) => got === want ? true : 'got ' + JSON.stringify(got) + ', wanted ' + JSON.stringify(want);
const once = (target, type) => new Promise(r => target.addEventListener(type, r, { once: true }));
function finish() { Promise.all(pending).then(() => { window.__done = true; }); }
`;
const page = (title, body, head = '') => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title>${head}<script>${HARNESS}</script></head><body>${body}</body></html>`;

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFElEQVR4AWP8z8Dwn4EBCBgZoAwAHhYCAUeXEpkAAAAASUVORK5CYII=', 'base64');

const PAGES = {
  // What the page believes about its own address and place in the window tree.
  identity: () => page('identity', `<a id="rel" href="other.html?x=1#h">rel</a><img id="im" src="/pixel.png"><form id="f" action="/echo"></form>
<script id="s1" src="/plain.js"></script>
<script>
t('location.href', async () => eq(location.href, A + '/t/identity.html'));
t('location.origin', async () => eq(location.origin, A));
t('location.host', async () => eq(location.host, new URL(A).host));
t('location toString', async () => eq(String(location), A + '/t/identity.html'));
t('window.origin', async () => eq(window.origin, A));
t('document.URL', async () => eq(document.URL, A + '/t/identity.html'));
t('document.documentURI', async () => eq(document.documentURI, A + '/t/identity.html'));
t('document.baseURI', async () => eq(document.baseURI, A + '/t/identity.html'));
t('document.domain', async () => eq(document.domain, '127.0.0.1'));
t('top is self', async () => window.top === window && window.parent === window || 'the page can see an outer window');
t('frameElement is null', async () => eq(window.frameElement, null));
t('window.length is 0', async () => eq(window.length, 0));
t('a.href', async () => eq(document.getElementById('rel').href, A + '/t/other.html?x=1#h'));
t('a.getAttribute(href)', async () => eq(document.getElementById('rel').getAttribute('href'), 'other.html?x=1#h'));
t('a.pathname', async () => eq(document.getElementById('rel').pathname, '/t/other.html'));
t('img.src', async () => eq(document.getElementById('im').src, A + '/pixel.png'));
t('img.currentSrc', async () => { const i = document.getElementById('im'); if (!i.complete) await once(i, 'load'); return eq(i.currentSrc, A + '/pixel.png'); });
t('img loads', async () => { const i = document.getElementById('im'); if (!i.complete) await once(i, 'load'); return eq(i.naturalWidth, 2); });
t('form.action', async () => eq(document.getElementById('f').action, A + '/echo'));
t('script.src', async () => eq(document.getElementById('s1').src, A + '/plain.js'));
t('outerHTML does not leak', async () => { const h = document.documentElement.outerHTML; return /scramjet\\/|\\/p\\/http|__byte|\\$scramjet/.test(h.replace(/<script[^>]*>[\\s\\S]*?<\\/script>/g, '')) ? 'the page markup shows proxy addresses' : true; });
t('link element href after innerHTML', async () => { const d = document.createElement('div'); d.innerHTML = '<a href="/zz">z</a>'; return all(eq(d.firstChild.href, A + '/zz'), eq(d.innerHTML, '<a href="/zz">z</a>')); });
t('setAttribute round trip', async () => { const a = document.createElement('a'); a.setAttribute('href', B + '/q'); return all(eq(a.getAttribute('href'), B + '/q'), eq(a.href, B + '/q')); });
t('new URL(relative, location)', async () => eq(new URL('/x', location).href, A + '/x'));
t('document.referrer empty', async () => eq(document.referrer, ''));
t('error stack hides proxy', async () => { const s = new Error('x').stack || ''; return /\\/scramjet\\/|\\/p\\/http/.test(s) ? 'stack shows proxy address: ' + s.split('\\n')[1] : true; });
t('document.currentScript.src', async () => eq(window.__plainSrc, A + '/plain.js'));
t('navigator.userAgent sane', async () => /Mozilla/.test(navigator.userAgent) || 'odd user agent');
t('history.pushState', async () => { history.pushState({ a: 1 }, '', '/t/identity.html?pushed=1'); const r = eq(location.search, '?pushed=1'); history.replaceState(null, '', '/t/identity.html'); return r === true ? eq(location.href, A + '/t/identity.html') : r; });
t('location.hash', async () => { location.hash = 'abc'; const r = eq(location.href, A + '/t/identity.html#abc'); history.replaceState(null, '', '/t/identity.html'); return r; });
finish();
</script>`),

  // JavaScript that the engine has to rewrite without changing what it does.
  script: () => page('script', `<script>
// ünïcödé before a function used to break Function.prototype.toString
function plain() { return 1 + 1; }
function usesLocation() { /* é */ return location.href + "✓" + window.location.host; }
const arrow = (a, b) => { const top2 = a; return top2 + b + '日本'; };
t('toString plain', async () => eq(plain.toString(), 'function plain() { return 1 + 1; }'));
t('toString after non-ASCII', async () => eq(usesLocation.toString(), 'function usesLocation() { /* é */ return location.href + "✓" + window.location.host; }'));
t('toString arrow non-ASCII', async () => eq(arrow.toString(), "(a, b) => { const top2 = a; return top2 + b + '日本'; }"));
t('toString round trip runs', async () => eq(new Function('return (' + usesLocation.toString() + ')()')(), A + '/t/script.html✓' + location.host));
t('toString native', async () => /\\[native code\\]/.test(Function.prototype.toString.call(fetch)) && /\\[native code\\]/.test(fetch.toString()) && /\\[native code\\]/.test(Function.prototype.toString.toString()) || 'native functions do not look native: ' + fetch.toString().slice(0, 80));
t('toString class', async () => { class K { m() { return location.href; } } return eq(K.toString(), 'class K { m() { return location.href; } }'); });
t('eval sees location', async () => eq(eval('location.href'), A + '/t/script.html'));
t('indirect eval', async () => eq((0, eval)('window.location.origin'), A));
t('new Function', async () => eq(new Function('return location.pathname')(), '/t/script.html'));
t('setTimeout string', async () => { window.__st = null; setTimeout('window.__st = location.pathname', 0); await new Promise(r => setTimeout(r, 60)); return eq(window.__st, '/t/script.html'); });
t('computed location', async () => eq(window['loc' + 'ation'].href, A + '/t/script.html'));
t('destructured location', async () => { const { location: l } = window; return eq(l.href, A + '/t/script.html'); });
t('globalThis.location', async () => eq(globalThis.location.href, A + '/t/script.html'));
t('self.top via this', async () => { const g = (function () { return this; })(); return g.top === g || 'global this sees an outer top'; });
t('document.location', async () => eq(document.location.href, A + '/t/script.html'));
t('location in template', async () => eq(\`\${location.protocol}//x\`, 'http://x'));
t('optional chaining', async () => eq(window?.location?.host, new URL(A).host));
t('with getters/setters intact', async () => { const o = { get location() { return 'mine'; } }; return eq(o.location, 'mine'); });
t('local named location', async () => { function f(location) { return location.x; } return eq(f({ x: 5 }), 5); });
t('dynamic import', async () => { const m = await import('/mod.js'); return all(eq(m.where, A + '/mod.js'), eq(m.answer, 42)); });
t('script type=module', async () => { for (let i = 0; i < 50 && !window.__mod; i++) await new Promise(r => setTimeout(r, 50)); return eq(window.__mod, A + '/mod.js|42'); });
t('document.write', async () => eq(window.__written, 'yes'));
t('inline event handler', async () => { const b = document.getElementById('btn'); b.click(); return eq(window.__clicked, '/t/script.html'); });
t('javascript: href', async () => { const a = document.getElementById('jl'); a.click(); await new Promise(r => setTimeout(r, 50)); return eq(window.__jl, A); });
t('script with integrity', async () => eq(window.__sri, 'ok'));
t('JSON script untouched', async () => eq(JSON.parse(document.getElementById('data').textContent).location, 'x'));
t('async/generators/regex', async () => { async function* g() { yield /location/.test('location'); } for await (const v of g()) return v; });
t('large script parses', async () => eq(window.__big, 20000));
t('labelled/getter edge syntax', async () => { let r = 0; top: for (const parent of [1, 2]) { for (;;) { r += parent; continue top; } } return eq(r, 3); });
finish();
</script>
<button id="btn" onclick="window.__clicked = location.pathname">b</button>
<a id="jl" href="javascript:void(window.__jl = location.origin)">j</a>
<script>document.write('<scr' + 'ipt>window.__written = "yes"</scr' + 'ipt>');</script>
<script type="module">import { where, answer } from '/mod.js'; window.__mod = where + '|' + answer;</script>
<script src="/sri.js" integrity="${sri("window.__sri = 'ok';")}" crossorigin="anonymous"></script>
<script id="data" type="application/json">{"location":"x"}</script>
<script src="/big.js"></script>`),

  storage: () => page('storage', `<script>
const fresh = s => { s.clear(); return s; };
for (const name of ['localStorage', 'sessionStorage']) {
  t(name + ' set/get', async () => { const s = fresh(window[name]); s.setItem('a', '1'); return eq(s.getItem('a'), '1'); });
  t(name + ' length', async () => { const s = fresh(window[name]); s.setItem('a', '1'); s.setItem('b', '2'); return eq(s.length, 2); });
  t(name + ' key()', async () => { const s = fresh(window[name]); s.setItem('only', 'v'); return all(eq(s.key(0), 'only'), eq(s.key(5), null)); });
  t(name + ' clear()', async () => { const s = window[name]; s.setItem('a', '1'); s.clear(); return all(eq(s.length, 0), eq(s.getItem('a'), null)); });
  t(name + ' removeItem', async () => { const s = fresh(window[name]); s.setItem('a', '1'); s.removeItem('a'); return eq(s.getItem('a'), null); });
  t(name + ' property access', async () => { const s = fresh(window[name]); s.foo = 'bar'; return all(eq(s.getItem('foo'), 'bar'), eq(s.foo, 'bar'), eq(s['missing'], undefined)); });
  t(name + ' delete property', async () => { const s = fresh(window[name]); s.foo = 'bar'; delete s.foo; return eq(s.getItem('foo'), null); });
  t(name + ' in / Object.keys', async () => { const s = fresh(window[name]); s.setItem('k1', 'v'); return all(eq('k1' in s, true), eq('nope' in s, false), eq(JSON.stringify(Object.keys(s)), '["k1"]')); });
  t(name + ' JSON/entries', async () => { const s = fresh(window[name]); s.setItem('k1', 'v'); return eq(JSON.stringify(Object.entries(s)), '[["k1","v"]]'); });
  t(name + ' values become strings', async () => { const s = fresh(window[name]); s.setItem('n', 5); s.o = { a: 1 }; return all(eq(s.getItem('n'), '5'), eq(s.getItem('o'), '[object Object]')); });
  t(name + ' prototype call', async () => { const s = fresh(window[name]); Storage.prototype.setItem.call(s, 'p', 'q'); return eq(Storage.prototype.getItem.call(s, 'p'), 'q'); });
  t(name + ' instanceof Storage', async () => window[name] instanceof Storage || 'not a Storage');
  t(name + ' key named like a method', async () => { const s = fresh(window[name]); s.setItem('length', 'x'); s.setItem('getItem', 'y'); return all(eq(s.getItem('length'), 'x'), eq(typeof s.getItem, 'function'), eq(s.length, 2)); });
  t(name + ' starts empty of other sites', async () => { const s = fresh(window[name]); return all(eq(s.length, 0), eq(Object.keys(s).length, 0)); });
}
t('other host is separate', async () => {
  localStorage.setItem('shared-check', 'from-A');
  const f = document.createElement('iframe'); f.src = B + '/t/storage-peer.html'; document.body.append(f);
  const m = await new Promise(r => addEventListener('message', e => { if (e.data && e.data.peer) r(e.data); }));
  return all(eq(m.sawA, null), eq(m.len, 0));
});
t('host prefix is exact', async () => {
  // A host whose name merely starts with ours must not see our keys.
  localStorage.setItem('exact', '1');
  return eq(Object.keys(localStorage).filter(k => k.includes('@')).length, 0);
});
t('storage event to same-site frame', async () => {
  const f = document.createElement('iframe'); f.src = '/t/storage-writer.html'; document.body.append(f);
  const e = await once(window, 'storage');
  return all(eq(e.key, 'evt'), eq(e.newValue, 'fired'), eq(e.url, A + '/t/storage-writer.html'));
});
t('cookie set/get', async () => { document.cookie = 'ck=1; path=/'; return /(^|; )ck=1/.test(document.cookie) || 'cookie missing: ' + document.cookie; });
t('cookie sent to server', async () => { document.cookie = 'sent=yes; path=/'; const j = await (await fetch('/echo')).json(); return /sent=yes/.test(j.headers.cookie || '') || 'server saw: ' + j.headers.cookie; });
t('server cookie visible', async () => { await fetch('/setcookie'); return /srv=1/.test(document.cookie) || 'not visible: ' + document.cookie; });
t('HttpOnly cookie hidden but sent', async () => { await fetch('/setcookie'); const j = await (await fetch('/echo')).json(); return !/secret=/.test(document.cookie) && /secret=s3/.test(j.headers.cookie || '') || 'visible=' + /secret=/.test(document.cookie) + ' sent=' + /secret=s3/.test(j.headers.cookie || ''); });
t('cookie expiry removes', async () => { document.cookie = 'gone=1; path=/'; document.cookie = 'gone=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT'; return !/gone=/.test(document.cookie) || 'still there'; });
t('cookies not shared with other host', async () => { document.cookie = 'onlyA=1; path=/'; const j = await (await fetch(B + '/echo', { credentials: 'include' })).json(); return !/onlyA/.test(j.headers.cookie || '') || 'leaked to the other host'; });
t('indexedDB works', async () => { const db = await new Promise((ok, no) => { const r = indexedDB.open('chk', 1); r.onupgradeneeded = () => r.result.createObjectStore('s'); r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); }); const tx = db.transaction('s', 'readwrite'); tx.objectStore('s').put('v', 'k'); await new Promise(r => tx.oncomplete = r); const got = await new Promise(r => { const q = db.transaction('s').objectStore('s').get('k'); q.onsuccess = () => r(q.result); }); db.close(); return eq(got, 'v'); });
t('caches API', async () => { if (!window.caches) return true; const c = await caches.open('chk'); await c.put('/cached-thing', new Response('hi')); const r = await c.match('/cached-thing'); return eq(r && await r.text(), 'hi'); });
finish();
</script>`),
  'storage-peer': () => `<!doctype html><script>parent.postMessage({ peer: 1, sawA: localStorage.getItem('shared-check'), len: localStorage.length }, '*');</script>`,
  'storage-writer': () => `<!doctype html><script>localStorage.setItem('evt', 'fired');</script>`,

  network: () => page('network', `<script>
t('fetch json', async () => eq((await (await fetch('/json')).json()).ok, true));
t('fetch response.url', async () => eq((await fetch('/json')).url, A + '/json'));
t('fetch relative from subfolder', async () => eq((await (await fetch('sub/data.txt')).text()), 'sub-data'));
t('fetch redirect', async () => { const r = await fetch('/redir?to=/json'); return all(eq(r.url, A + '/json'), eq(r.redirected, true)); });
t('fetch POST body', async () => { const j = await (await fetch('/echo', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ a: 1 }) })).json(); return all(eq(j.method, 'POST'), eq(j.body, '{"a":1}')); });
t('fetch FormData', async () => { const fd = new FormData(); fd.append('f', new Blob(['hello']), 'a.txt'); fd.append('k', 'v'); const j = await (await fetch('/echo', { method: 'POST', body: fd })).json(); return /multipart\\/form-data/.test(j.headers['content-type']) && /hello/.test(j.body) || 'body lost'; });
t('fetch binary intact', async () => { const b = new Uint8Array(await (await fetch('/bytes')).arrayBuffer()); let ok = b.length === 256; for (let i = 0; i < 256 && ok; i++) ok = b[i] === i; return ok || 'bytes changed (' + b.length + ')'; });
t('fetch gzip', async () => eq(await (await fetch('/gzip')).text(), 'gzipped-text'));
t('fetch brotli', async () => eq(await (await fetch('/br')).text(), 'brotli-text'));
t('fetch streams', async () => { const r = (await fetch('/slow')).body.getReader(); let n = 0, first = 0; const t0 = performance.now(); for (;;) { const { done, value } = await r.read(); if (done) break; if (!first) first = performance.now() - t0; n += value.length; } return n === 6 && first < 700 || 'not streamed (first chunk after ' + Math.round(first) + ' ms, ' + n + ' bytes)'; });
t('fetch Range', async () => { const r = await fetch('/bytes', { headers: { range: 'bytes=10-19' } }); const b = new Uint8Array(await r.arrayBuffer()); return all(eq(r.status, 206), eq(b.length, 10), eq(b[0], 10)); });
t('fetch 404 passes through', async () => { const r = await fetch('/missing'); return all(eq(r.status, 404), eq(await r.text(), 'site 404')); });
t('fetch custom headers', async () => { const j = await (await fetch('/echo', { headers: { 'x-custom': 'yes', authorization: 'Bearer t' } })).json(); return all(eq(j.headers['x-custom'], 'yes'), eq(j.headers.authorization, 'Bearer t')); });
t('response headers readable', async () => eq((await fetch('/json')).headers.get('x-site'), 'engine-check'));
t('server sees real Origin', async () => { const j = await (await fetch('/echo', { method: 'POST', body: 'x' })).json(); return eq(j.headers.origin, A); });
t('server sees real Referer', async () => { const j = await (await fetch('/echo')).json(); return eq(j.headers.referer, A + '/t/network.html'); });
t('server sees real Host', async () => { const j = await (await fetch('/echo')).json(); return eq(j.headers.host, new URL(A).host); });
t('no proxy headers leak', async () => { const j = await (await fetch('/echo')).json(); const bad = Object.keys(j.headers).filter(h => /^(x-forwarded|via|forwarded|x-real-ip|x-byte|x-scramjet)/.test(h)); return bad.length ? 'server saw ' + bad.join(', ') : true; });
t('user agent matches', async () => { const j = await (await fetch('/echo')).json(); return eq(j.headers['user-agent'], navigator.userAgent); });
t('cross-origin with CORS', async () => eq((await (await fetch(B + '/cors')).json()).ok, true));
t('cross-origin Origin header', async () => eq((await (await fetch(B + '/cors')).json()).origin, A));
t('cross-origin without CORS is blocked', async () => { try { const r = await fetch(B + '/json'); await r.text(); return 'the page could read another site without permission'; } catch { return true; } });
t('no-cors is opaque', async () => { const r = await fetch(B + '/json', { mode: 'no-cors' }); return eq(r.type, 'opaque'); });
t('XHR', async () => { const x = new XMLHttpRequest(); x.open('GET', '/json'); x.send(); await once(x, 'load'); return all(eq(JSON.parse(x.responseText).ok, true), eq(x.responseURL, A + '/json'), eq(x.getResponseHeader('x-site'), 'engine-check')); });
t('XHR sync', async () => { const x = new XMLHttpRequest(); x.open('GET', '/json', false); x.send(); return eq(x.status, 200); });
t('XHR POST + progress', async () => { const x = new XMLHttpRequest(); x.open('POST', '/echo'); x.responseType = 'json'; x.send('abc'); await once(x, 'loadend'); return eq(x.response && x.response.body, 'abc'); });
t('sendBeacon', async () => { const id = 'b' + Math.random(); navigator.sendBeacon('/beacon?id=' + id, 'data'); for (let i = 0; i < 30; i++) { await new Promise(r => setTimeout(r, 100)); if ((await (await fetch('/beacon-seen?id=' + id)).text()) === 'yes') return true; } return 'beacon never arrived'; });
t('WebSocket echo', async () => { const ws = new WebSocket(WS + '/ws'); await once(ws, 'open'); ws.send('ping'); const m = await once(ws, 'message'); const r = eq(m.data, 'echo:ping') === true && eq(ws.url, WS + '/ws'); ws.close(); return r; });
t('WebSocket binary', async () => { const ws = new WebSocket(WS + '/ws'); ws.binaryType = 'arraybuffer'; await once(ws, 'open'); ws.send(new Uint8Array([1, 2, 255])); const m = await once(ws, 'message'); ws.close(); const b = new Uint8Array(m.data); return all(eq(b.length, 3), eq(b[2], 255)); });
t('WebSocket Origin + cookies', async () => { document.cookie = 'wsck=1; path=/'; const ws = new WebSocket(WS + '/ws?info=1'); const m = await once(ws, 'message'); ws.close(); const j = JSON.parse(m.data); return all(eq(j.origin, A), (/wsck=1/.test(j.cookie || '') || 'cookie not sent on socket')); });
t('WebSocket close code', async () => { const ws = new WebSocket(WS + '/ws?close=4001'); const e = await once(ws, 'close'); return eq(e.code, 4001); });
t('WebSocket refused', async () => { const ws = new WebSocket('ws://127.0.0.1:9/none'); const e = await Promise.race([once(ws, 'error'), once(ws, 'close')]); return true; });
t('EventSource', async () => { const es = new EventSource('/sse'); const m = await once(es, 'message'); es.close(); return all(eq(m.data, 'tick'), eq(m.origin, A)); });
t('image from other host', async () => { const i = new Image(); i.src = B + '/pixel.png'; await once(i, 'load'); return eq(i.naturalWidth, 2); });
t('stylesheet applies', async () => { for (let i = 0; i < 40; i++) { if (getComputedStyle(document.body).getPropertyValue('--loaded').trim() === '1') return true; await new Promise(r => setTimeout(r, 50)); } return 'stylesheet did not apply'; });
t('css @import + url()', async () => { for (let i = 0; i < 40; i++) { if (getComputedStyle(document.body).getPropertyValue('--imported').trim() === '1') break; await new Promise(r => setTimeout(r, 50)); } const bg = getComputedStyle(document.getElementById('bg')).backgroundImage; const j = await (await fetch('/hits?path=/bg.png')).text(); return all(eq(j, 'yes'), (!/scramjet|\\/p\\//.test(bg) || 'computed style shows proxy address: ' + bg)); });
t('font file requested', async () => { document.fonts.load('12px chk').catch(() => {}); for (let i = 0; i < 30; i++) { if ((await (await fetch('/hits?path=/font.woff2')).text()) === 'yes') return true; await new Promise(r => setTimeout(r, 100)); } return 'the font file was never requested'; });
t('srcset image', async () => { const i = document.getElementById('ss'); if (!i.complete) await once(i, 'load'); return eq(i.naturalWidth, 2); });
t('blob: fetch', async () => { const u = URL.createObjectURL(new Blob(['blobby'])); return eq(await (await fetch(u)).text(), 'blobby'); });
t('data: fetch', async () => eq(await (await fetch('data:text/plain,hi')).text(), 'hi'));
t('Request object', async () => { const q = new Request('/json', { headers: { 'x-a': 'b' } }); return all(eq(q.url, A + '/json'), eq((await (await fetch(q)).json()).ok, true)); });
t('performance entries hide proxy', async () => { await fetch('/json?perf=1'); const e = performance.getEntriesByType('resource').map(x => x.name); const bad = e.find(n => /\\/scramjet\\/|\\/p\\/http|\\/sjc\\/|\\/scram\\//.test(n)); return bad ? 'shows ' + bad : true; });
finish();
</script><link rel="stylesheet" href="/style.css"><div id="bg" class="bg">x</div><img id="ss" srcset="/pixel.png 1x, /pixel.png?2 2x">`),

  frames: () => page('frames', `<iframe id="same" src="/t/child.html"></iframe><iframe id="cross" src="${B}/t/child.html"></iframe><iframe id="doc" srcdoc="<script>parent.postMessage({srcdoc:1, href: location.href, origin: origin, top: top === parent}, '*')</scr${''}ipt>"></iframe>
<script>
const got = {}; const waiters = {};
addEventListener('message', e => { const k = e.data && (e.data.child ? 'child:' + e.data.host : e.data.srcdoc ? 'srcdoc' : e.data.kind); if (!k) return; got[k] = e; if (waiters[k]) waiters[k](e); });
const msg = k => got[k] ? Promise.resolve(got[k]) : new Promise(r => waiters[k] = r);
t('same-site frame address', async () => { const e = await msg('child:127.0.0.1'); return eq(e.data.href, A + '/t/child.html'); });
t('same-site message origin', async () => eq((await msg('child:127.0.0.1')).origin, A));
t('same-site frame sees parent', async () => { const e = await msg('child:127.0.0.1'); return all(eq(e.data.parentIsTop, true), eq(e.data.referrer, A + '/t/frames.html')); });
t('same-site contentWindow access', async () => { await msg('child:127.0.0.1'); const w = document.getElementById('same').contentWindow; return all(eq(w.location.href, A + '/t/child.html'), eq(w.document.title, 'child')); });
t('frame.src getter', async () => eq(document.getElementById('same').src, A + '/t/child.html'));
t('e.source is the frame', async () => (await msg('child:127.0.0.1')).source === document.getElementById('same').contentWindow || 'wrong source');
t('other-site frame address', async () => eq((await msg('child:localhost')).data.href, B + '/t/child.html'));
t('other-site message origin', async () => eq((await msg('child:localhost')).origin, B));
t('other-site frame is walled off', async () => { await msg('child:localhost'); try { const d = document.getElementById('cross').contentWindow.document; return d ? 'the page can read a frame from another site' : true; } catch { return true; } });
t('other-site frame cannot read us', async () => eq((await msg('child:localhost')).data.canReadParent, false));
t('targetOrigin respected', async () => { await msg('child:localhost'); const w = document.getElementById('cross').contentWindow; w.postMessage({ ask: 'wrong' }, 'http://wrong.example'); w.postMessage({ ask: 'right' }, B); const e = await msg('reply'); return eq(e.data.ask, 'right'); });
t('window.length counts frames', async () => eq(window.length, 3));
t('srcdoc frame', async () => { const e = await msg('srcdoc'); for (const r of [eq(e.data.href, 'about:srcdoc'), eq(e.data.origin, A), eq(e.data.top, true)]) if (r !== true) return r; });
t('about:blank frame scripting', async () => { const f = document.createElement('iframe'); document.body.append(f); const d = f.contentDocument; d.open(); d.write('<p id=x>w</p><script>window.me = location.href; window.par = parent.location.href</scr' + 'ipt>'); d.close(); for (const r of [eq(f.contentWindow.me, 'about:blank'), eq(f.contentWindow.par, A + '/t/frames.html')]) if (r !== true) return r; });
t('frame navigated by script', async () => { const f = document.createElement('iframe'); document.body.append(f); f.contentWindow.location.href = '/t/child.html?nav=1'; await once(f, 'load'); return eq(f.contentWindow.location.search, '?nav=1'); });
t('named frame target', async () => { const f = document.createElement('iframe'); f.name = 'tgt'; document.body.append(f); const a = document.createElement('a'); a.href = '/t/child.html?named=1'; a.target = 'tgt'; document.body.append(a); a.click(); await once(f, 'load'); return eq(f.contentWindow.location.search, '?named=1'); });
t('frame blocked by X-Frame-Options', async () => { const f = document.createElement('iframe'); f.src = B + '/xfo'; document.body.append(f); await Promise.race([once(f, 'load'), new Promise(r => setTimeout(r, 2500))]); try { return f.contentDocument && /framed-secret/.test(f.contentDocument.body.innerText) ? 'a page that forbids framing was shown in a frame' : true; } catch { return true; } });
t('MessageChannel across frames', async () => { await msg('child:127.0.0.1'); const ch = new MessageChannel(); document.getElementById('same').contentWindow.postMessage({ port: 1 }, A, [ch.port2]); const m = await new Promise(r => ch.port1.onmessage = r); return eq(m.data, 'port-ok'); });
t('BroadcastChannel same site only', async () => { const bc = new BroadcastChannel('chk'); const seen = []; bc.onmessage = e => seen.push(e.data); for (let i = 0; i < 20 && seen.length < 1; i++) { await new Promise(r => setTimeout(r, 100)); } bc.close(); return seen.includes('bc:127.0.0.1') && !seen.includes('bc:localhost') || 'saw ' + JSON.stringify(seen); });
finish();
</script>`),
  child: () => `<!doctype html><title>child</title><script>
let canReadParent = false; try { canReadParent = !!parent.document.title; } catch {}
const host = location.hostname;
addEventListener('message', e => { if (e.data && e.data.ask) parent.postMessage({ kind: 'reply', ask: e.data.ask }, '*'); if (e.data && e.data.port) e.ports[0].postMessage('port-ok'); });
parent.postMessage({ child: 1, host, href: location.href, parentIsTop: parent === top, referrer: document.referrer, canReadParent }, '*');
setInterval(() => { try { const b = new BroadcastChannel('chk'); b.postMessage('bc:' + host); b.close(); } catch {} }, 150);
</script>`,

  workers: () => page('workers', `<script>
const ask = (w, m) => new Promise((ok, no) => { w.onmessage = e => ok(e.data); w.onerror = e => no(new Error('worker error: ' + (e.message || 'failed to start'))); w.postMessage(m); });
t('worker from address', async () => { const w = new Worker('/worker.js'); const r = await ask(w, 'where'); w.terminate(); return all(eq(r.href, A + '/worker.js'), eq(r.origin, A)); });
t('worker fetch', async () => { const w = new Worker('/worker.js'); const r = await ask(w, 'fetch'); w.terminate(); return eq(r, true); });
t('worker importScripts', async () => { const w = new Worker('/worker.js'); const r = await ask(w, 'import'); w.terminate(); return eq(r, 'imported'); });
t('worker from blob', async () => { const u = URL.createObjectURL(new Blob(['onmessage = e => postMessage(typeof location.href + ":" + e.data)'], { type: 'text/javascript' })); const w = new Worker(u); URL.revokeObjectURL(u); const r = await ask(w, 'x'); w.terminate(); return eq(r, 'string:x'); });
t('blob worker fetches the site', async () => { const u = URL.createObjectURL(new Blob(['onmessage = async () => { try { const r = await fetch(' + JSON.stringify(A + '/json') + '); postMessage((await r.json()).ok); } catch (e) { postMessage(String(e)); } }'])); const w = new Worker(u); const r = await ask(w, 1); w.terminate(); return eq(r, true); });
t('module worker', async () => { const w = new Worker('/worker.mjs', { type: 'module' }); const r = await ask(w, 1); w.terminate(); return eq(r, 42); });
t('worker WebSocket', async () => { const w = new Worker('/worker.js'); const r = await ask(w, 'ws'); w.terminate(); return eq(r, 'echo:w'); });
t('worker transfer', async () => { const w = new Worker('/worker.js'); const b = new Uint8Array([1, 2, 3]).buffer; const r = await new Promise(ok => { w.onmessage = e => ok(e.data); w.postMessage({ buf: b }, [b]); }); w.terminate(); return eq(r, 3); });
t('SharedWorker', async () => { if (!window.SharedWorker) return true; const w = new SharedWorker('/shared.js'); const r = await new Promise((ok, no) => { w.port.onmessage = e => ok(e.data); w.onerror = () => no(new Error('failed to start')); w.port.start(); w.port.postMessage('hi'); }); return eq(r, 'shared:hi'); });
t('page service worker does not break the page', async () => { if (!navigator.serviceWorker) return true; try { await Promise.race([navigator.serviceWorker.register('/site-sw.js'), new Promise(r => setTimeout(r, 3000))]); } catch {} return eq((await (await fetch('/json')).json()).ok, true); });
t('wasm streaming', async () => { const m = await WebAssembly.instantiateStreaming(fetch('/add.wasm')); return eq(m.instance.exports.add(2, 3), 5); });
finish();
</script>`),

  // Every way a page can load something. Each must arrive at the site THROUGH BYTE:
  // run.py fails the page if the browser itself contacts the site. hit(n) says whether request n arrived at all.
  leaks: () => page('leaks', `<iframe id="pf" name="pf" width="1" height="1"></iframe><div id="host"></div><div id="h14">x</div><div id="h15">x</div><script>
const hit = async n => { for (let i = 0; i < 25; i++) { if ((await (await fetch('/hits?path=' + encodeURIComponent('/pixel.png?leak=' + n))).text()) === 'yes') return true; await new Promise(r => setTimeout(r, 120)); } return 'request ' + n + ' never reached the site'; };
const U = n => B + '/pixel.png?leak=' + n;
const frame = () => { const f = document.createElement('iframe'); f.name = 'fr' + Math.random().toString(36).slice(2); Node.prototype.appendChild.call(document.body, f); return f; };
t('style text node', async () => { const s = document.createElement('style'); s.appendChild(document.createTextNode('#host { background: url(' + U(1) + ') }')); document.head.appendChild(s); return hit(1); });
t('style text node changed later', async () => { const s = document.createElement('style'); const n = document.createTextNode(''); s.appendChild(n); document.head.appendChild(s); n.data = '#host { border-image: url(' + U(2) + ') }'; return hit(2); });
t('style.append(string)', async () => { const s = document.createElement('style'); s.append('#host { list-style-image: url(' + U(3) + ') }'); document.head.append(s); const li = document.createElement('li'); li.id = 'host3'; const s2 = document.createElement('style'); s2.append('#host3 { list-style-image: url(' + U(3) + ') }'); document.head.append(s2); document.body.append(li); return hit(3); });
t('fetch borrowed from an empty frame (by name)', async () => { const f = frame(); const w2 = window.frames[f.name]; const r = await w2.fetch.call(window, U(4)); return all(eq(r.status, 200), await hit(4)); });
t('fetch borrowed from an empty frame (by index)', async () => { const f = frame(); const w2 = window[window.length - 1]; const r = await w2.fetch(U(5)); return all(eq(r.status, 200), await hit(5)); });
t('fetch borrowed via contentWindow', async () => { const f = frame(); const r = await f.contentWindow.fetch(U(6)); return all(eq(r.status, 200), await hit(6)); });
t('Image from a frame', async () => { const f = frame(); const i = new f.contentWindow.Image(); i.src = U(7); await once(i, 'load'); return hit(7); });
t('element made in a frame document', async () => { const f = frame(); const i = f.contentDocument.createElement('img'); i.src = U(8); f.contentDocument.body.appendChild(i); return hit(8); });
t('XMLHttpRequest from a frame', async () => { const f = frame(); const x = new f.contentWindow.XMLHttpRequest(); x.open('GET', U(9)); x.send(); await once(x, 'loadend'); return hit(9); });
t('sendBeacon from a frame', async () => { const f = frame(); f.contentWindow.navigator.sendBeacon(U(10), 'x'); return hit(10); });
t('WebSocket from a frame', async () => { const f = frame(); const ws = new f.contentWindow.WebSocket(WS + '/ws'); await once(ws, 'open'); ws.send('f'); const m = await once(ws, 'message'); ws.close(); return eq(m.data, 'echo:f'); });
t('link preload / prefetch', async () => { for (const rel of ['preload', 'prefetch']) { const l = document.createElement('link'); l.rel = rel; l.as = 'image'; l.href = U(11); document.head.append(l); } return hit(11); });
t('video poster', async () => { const v = document.createElement('video'); v.poster = U(12); document.body.append(v); return hit(12); });
t('object data', async () => { const o = document.createElement('object'); o.type = 'image/png'; o.data = U(13); document.body.append(o); return hit(13); });
t('constructed stylesheet', async () => { const s = new CSSStyleSheet(); s.replaceSync('#h14 { background: url(' + U(14) + ') }'); document.adoptedStyleSheets = [...document.adoptedStyleSheets, s]; return hit(14); });
t('sheet.insertRule on a style element', async () => { const s = document.createElement('style'); document.head.append(s); s.sheet.insertRule('#h15 { background: url(' + U(15) + ') }'); return hit(15); });
t('style attribute / cssText / setProperty', async () => { const a = document.createElement('div'), b = document.createElement('div'), c = document.createElement('div'); a.setAttribute('style', 'background: url(' + U(16) + ')'); b.style.cssText = 'background: url(' + U(16) + '&b)'; c.style.setProperty('background-image', 'url(' + U(16) + '&c)'); document.body.append(a, b, c); return hit(16); });
t('svg image / use', async () => { document.getElementById('host').insertAdjacentHTML('beforeend', '<svg width="4" height="4"><image href="' + U(17) + '" width="2" height="2"/></svg>'); const NS = 'http://www.w3.org/2000/svg'; const svg = document.createElementNS(NS, 'svg'), im = document.createElementNS(NS, 'image'); im.setAttribute('href', U(17)); im.setAttribute('width', 2); im.setAttribute('height', 2); svg.append(im); document.body.append(svg); return hit(17); });
t('worker from a data: address', async () => { const w = new Worker('data:text/javascript,' + encodeURIComponent('fetch(' + JSON.stringify(U(18)) + ').then(r => postMessage(r.status), e => postMessage(String(e)))')); const r = await new Promise(ok => { w.onmessage = e => ok(e.data); w.onerror = () => ok('worker failed'); }); return all(eq(r, 200), await hit(18)); });
t('importScripts in a blob worker', async () => { const w = new Worker(URL.createObjectURL(new Blob(['try { importScripts(' + JSON.stringify(B + '/imported.js?leak=19') + '); postMessage(self.__imp); } catch (e) { postMessage(String(e)); }']))); const r = await new Promise(ok => { w.onmessage = e => ok(e.data); w.onerror = () => ok('worker failed'); }); return eq(r, 'imported'); });
t('fetch inside a srcdoc frame', async () => { const f = document.createElement('iframe'); f.srcdoc = '<script>fetch(' + JSON.stringify(U(20)) + ').then(r => parent.postMessage({ sd: r.status }, "*"), e => parent.postMessage({ sd: String(e) }, "*"))</scr' + 'ipt>'; document.body.append(f); const m = await new Promise(r => addEventListener('message', e => { if (e.data && e.data.sd) r(e.data.sd); })); return all(eq(m, 200), await hit(20)); });
t('built-in federated sign-in is declined', async () => { if (!navigator.credentials || !window.IdentityCredential) return true; try { await navigator.credentials.get({ identity: { providers: [{ configURL: B + '/fedcm.json', clientId: 'x' }] } }); return 'the browser was allowed to ask the provider directly'; } catch { return true; } });
t('script made in a frame document', async () => { const f = frame(); const sc = f.contentDocument.createElement('script'); sc.src = B + '/plain.js?leak=22'; f.contentDocument.head.appendChild(sc); await once(sc, 'load'); return true; });
t('EventSource from a frame', async () => { const f = frame(); const es = new f.contentWindow.EventSource('/sse'); const m = await once(es, 'message'); es.close(); return eq(m.data, 'tick'); });
t('Audio from a frame', async () => { const f = frame(); const a = new f.contentWindow.Audio(B + '/beep.wav?leak=24'); a.muted = true; a.preload = 'auto'; a.load(); await Promise.race([once(a, 'loadedmetadata'), once(a, 'error')]); return true; });
t('FontFace', async () => { new FontFace('lk', 'url(' + B + '/font.woff2?leak=25)').load().catch(() => {}); for (let i = 0; i < 25; i++) { if ((await (await fetch('/hits?path=' + encodeURIComponent('/font.woff2?leak=25'))).text()) === 'yes') return true; await new Promise(r => setTimeout(r, 120)); } return 'never requested'; });
t('srcset set by script', async () => { const i = document.createElement('img'); i.srcset = U(26) + ' 1x, ' + U(26) + '&2 2x'; document.body.append(i); return hit(26); });
t('fragment from Range', async () => { const fr = document.createRange().createContextualFragment('<img src="' + U(27) + '">'); document.body.append(fr); return hit(27); });
t('node from DOMParser', async () => { const d = new DOMParser().parseFromString('<img src="' + U(28) + '">', 'text/html'); document.body.append(document.importNode(d.body.firstChild, true)); return hit(28); });
t('template clone', async () => { const tp = document.createElement('template'); tp.innerHTML = '<img src="' + U(29) + '">'; document.body.append(tp.content.cloneNode(true)); return hit(29); });
t('img made in another document', async () => { const d = document.implementation.createHTMLDocument(''); const i = d.createElement('img'); i.setAttribute('src', U(30)); document.body.append(document.adoptNode(i)); return hit(30); });
t('attribute node / setAttributeNS', async () => { const i = document.createElement('img'); const at = document.createAttribute('src'); at.value = U(31); i.setAttributeNode(at); document.body.append(i); const j = document.createElement('img'); j.setAttributeNS(null, 'src', U(31) + '&b'); document.body.append(j); return hit(31); });
t('attribute node value changed', async () => { const i = document.createElement('img'); i.setAttribute('src', '/pixel.png?first'); document.body.append(i); i.getAttributeNode('src').value = U(33); await once(i, 'load'); return all(eq(i.src, U(33)), await hit(33)); });
t('frame written with document.write', async () => { const f = frame(); const d = f.contentDocument; d.open(); d.write('<img src="' + U(34) + '">'); d.close(); return hit(34); });
t('fetch borrowed from a frame in the page HTML', async () => { const r = await window[0].fetch(U(35)); return all(eq(r.status, 200), await hit(35)); });
t('meta refresh inside a frame stays inside BYTE', async () => { const f = document.createElement('iframe'); f.srcdoc = '<meta http-equiv="refresh" content="0; url=' + B + '/t/child.html?leak=32">'; document.body.append(f); await new Promise(r => setTimeout(r, 1500)); return true; });
finish();
</script>`),

  // Moving between pages. run.py drives these and checks the tab afterwards.
  nav: () => page('nav', `<a id="plain" href="/t/landed.html?via=link">link</a>
<a id="blank" href="/t/landed.html?via=blank" target="_blank">new tab</a>
<a id="cross" href="${B}/t/landed.html?via=cross">other site</a>
<form id="get" action="/t/landed.html"><input name="via" value="get"><input name="q" value="a b&c"></form>
<form id="post" method="post" action="/posted"><input name="via" value="post"><input name="q" value="ünï & co"></form>
<form id="multi" method="post" action="/posted" enctype="multipart/form-data"><input name="via" value="multi"></form>
<script>
window.go = how => {
  if (how === 'assign') location.assign('/t/landed.html?via=assign');
  else if (how === 'replace') location.replace('/t/landed.html?via=replace');
  else if (how === 'href') location.href = '/t/landed.html?via=href';
  else if (how === 'redirect') location.href = '/redir?to=/redir%3Fto%3D/t/landed.html%253Fvia%253Dredirect';
  else if (how === 'cross-redirect') location.href = '/redir?to=' + encodeURIComponent(B + '/t/landed.html?via=crossredirect');
  else if (how === 'open') window.__opened = window.open('/t/landed.html?via=open');
  else if (how === 'open-blank') { const w = window.open('', '_blank'); if (w) w.location = '/t/landed.html?via=openblank'; }
  else if (how === 'top') top.location.href = '/t/landed.html?via=top';
  else if (how === 'reload') location.reload();
  else if (how === 'meta') { const m = document.createElement('meta'); m.httpEquiv = 'refresh'; m.content = '0; url=/t/landed.html?via=meta'; document.head.append(m); }
  else if (how === 'push') history.pushState(null, '', '/t/nav.html?pushed=1');
  else if (how === 'hash') location.hash = 'here';
  else document.getElementById(how).tagName === 'FORM' ? document.getElementById(how).submit() : document.getElementById(how).click();
};
finish();
</script>`),
  landed: () => page('landed', `<script>window.__landed = { href: location.href, referrer: document.referrer, opener: !!window.opener, historyLength: history.length }; finish();</script><p id="p">landed</p>`),
  metarefresh: () => `<!doctype html><meta http-equiv="refresh" content="0; url=/t/landed.html?via=metahtml"><title>meta</title>`,

  // Odds and ends that sites depend on.
  misc: () => page('misc', `<base id="basetag"><script>
t('title', async () => eq(document.title, 'misc'));
t('document.cookie type', async () => eq(typeof document.cookie, 'string'));
t('window.name persists', async () => { window.name = 'nm'; return eq(window.name, 'nm'); });
t('URL.createObjectURL image', async () => { const png = await (await fetch('/pixel.png')).blob(); const i = new Image(); i.src = URL.createObjectURL(png); await once(i, 'load'); return eq(i.naturalWidth, 2); });
t('canvas reads same-site image', async () => { const i = new Image(); i.src = '/pixel.png'; await once(i, 'load'); const c = document.createElement('canvas'); c.width = c.height = 2; const x = c.getContext('2d'); x.drawImage(i, 0, 0); x.getImageData(0, 0, 1, 1); return true; });
t('canvas tainted by other site', async () => { const i = new Image(); i.src = B + '/pixel.png'; await once(i, 'load'); const c = document.createElement('canvas'); c.width = c.height = 2; const x = c.getContext('2d'); x.drawImage(i, 0, 0); try { x.getImageData(0, 0, 1, 1); return 'the page could read pixels of another site\\'s image'; } catch { return true; } });
t('canvas CORS image', async () => { const i = new Image(); i.crossOrigin = 'anonymous'; i.src = B + '/pixel.png?cors=1'; await once(i, 'load'); const c = document.createElement('canvas'); c.width = c.height = 2; const x = c.getContext('2d'); x.drawImage(i, 0, 0); x.getImageData(0, 0, 1, 1); return true; });
t('audio element loads', async () => { const a = new Audio('/beep.wav'); a.muted = true; await Promise.race([once(a, 'loadedmetadata'), once(a, 'error').then(() => { throw new Error('audio error'); })]); return a.duration > 0 || 'no duration'; });
t('video range requests', async () => { const v = document.createElement('video'); v.muted = true; v.src = '/beep.wav'; await Promise.race([once(v, 'loadedmetadata'), once(v, 'error').then(() => { throw new Error('media error'); })]); return eq(v.src, A + '/beep.wav'); });
t('MutationObserver sees real attributes', async () => { const a = document.createElement('a'); document.body.append(a); const seen = await new Promise(r => { new MutationObserver(m => r(m[0])).observe(a, { attributes: true, attributeOldValue: true }); a.setAttribute('href', '/first'); }); return eq(a.getAttribute('href'), '/first'); });
t('cloneNode keeps address', async () => { const a = document.createElement('a'); a.href = '/c'; return eq(a.cloneNode().href, A + '/c'); });
t('DOMParser document', async () => { const d = new DOMParser().parseFromString('<a href="/dp">x</a>', 'text/html'); return eq(d.querySelector('a').getAttribute('href'), '/dp'); });
t('template content', async () => { const tp = document.createElement('template'); tp.innerHTML = '<img src="/pixel.png">'; return eq(tp.content.firstChild.getAttribute('src'), '/pixel.png'); });
t('insertAdjacentHTML script-less', async () => { document.body.insertAdjacentHTML('beforeend', '<a id="iah" href="/iah">x</a>'); return eq(document.getElementById('iah').href, A + '/iah'); });
t('shadow DOM link', async () => { const h = document.createElement('div'); document.body.append(h); const s = h.attachShadow({ mode: 'open' }); s.innerHTML = '<a href="/sh">s</a>'; return eq(s.firstChild.href, A + '/sh'); });
t('style element url()', async () => { const s = document.createElement('style'); s.textContent = '#st { background: url(/bg2.png) }'; document.head.append(s); const d = document.createElement('div'); d.id = 'st'; document.body.append(d); for (let i = 0; i < 30; i++) { if ((await (await fetch('/hits?path=/bg2.png')).text()) === 'yes') return eq(s.textContent, '#st { background: url(/bg2.png) }'); await new Promise(r => setTimeout(r, 100)); } return 'image in a style element never loaded'; });
t('inline style url()', async () => { const d = document.createElement('div'); d.style.backgroundImage = 'url(/bg3.png)'; document.body.append(d); for (let i = 0; i < 30; i++) { if ((await (await fetch('/hits?path=/bg3.png')).text()) === 'yes') return /bg3\\.png/.test(d.style.backgroundImage) && !/scramjet|\\/p\\//.test(d.style.backgroundImage) || 'style shows ' + d.style.backgroundImage; await new Promise(r => setTimeout(r, 100)); } return 'never loaded'; });
t('CSSOM insertRule', async () => { const s = new CSSStyleSheet(); s.insertRule('.q { background: url(/bg4.png) }'); document.adoptedStyleSheets = [s]; const d = document.createElement('div'); d.className = 'q'; document.body.append(d); for (let i = 0; i < 30; i++) { if ((await (await fetch('/hits?path=/bg4.png')).text()) === 'yes') return true; await new Promise(r => setTimeout(r, 100)); } return 'never loaded'; });
t('link preload/prefetch harmless', async () => { const l = document.createElement('link'); l.rel = 'preload'; l.as = 'image'; l.href = '/pixel.png?pre'; document.head.append(l); return eq(l.href, A + '/pixel.png?pre'); });
t('svg image href', async () => { document.body.insertAdjacentHTML('beforeend', '<svg width="4" height="4"><image id="svgi" href="/pixel.png?svg" width="2" height="2"/></svg>'); for (let i = 0; i < 30; i++) { if ((await (await fetch('/hits?path=/pixel.png?svg')).text()) === 'yes') return true; await new Promise(r => setTimeout(r, 100)); } return 'never loaded'; });
t('clipboard/permissions do not throw', async () => { try { await navigator.permissions.query({ name: 'notifications' }); } catch {} return true; });
t('getOwnPropertyNames(window) sane', async () => { const bad = Object.getOwnPropertyNames(window).filter(n => /scramjet|__lb|__byte/i.test(n)); return bad.length ? 'page can see: ' + bad.slice(0, 6).join(', ') : true; });
t('non-UTF-8 page text', async () => { const f = document.createElement('iframe'); f.src = '/latin1'; document.body.append(f); await once(f, 'load'); return eq(f.contentDocument.body.textContent.trim(), 'café ñ'); });
t('non-UTF-8 by meta', async () => { const f = document.createElement('iframe'); f.src = '/sjis'; document.body.append(f); await once(f, 'load'); return eq(f.contentDocument.body.textContent.trim(), '日本語'); });
t('xml/svg document', async () => { const f = document.createElement('iframe'); f.src = '/doc.svg'; document.body.append(f); await once(f, 'load'); return eq(f.contentDocument.documentElement.tagName, 'svg'); });
t('strict CSP page still runs', async () => { const f = document.createElement('iframe'); f.src = '/csp'; document.body.append(f); const e = await new Promise(r => addEventListener('message', ev => { if (ev.data && ev.data.csp) r(ev.data); })); return eq(e.ran, true); });
t('CSP still blocks what the site blocks', async () => { const f = document.createElement('iframe'); f.src = '/csp'; document.body.append(f); const e = await new Promise(r => addEventListener('message', ev => { if (ev.data && ev.data.csp) r(ev.data); })); return eq(e.inlineRan, false); });
t('print/alert exist', async () => typeof alert === 'function' && typeof print === 'function');
t('requestAnimationFrame', async () => { await new Promise(r => requestAnimationFrame(r)); return true; });
finish();
</script>`),
};

function sri(text) { return 'sha256-' + crypto.createHash('sha256').update(text).digest('base64'); }
// A tiny valid WAV: 0.1 s of silence.
function wav() { const n = 800, b = Buffer.alloc(44 + n); b.write('RIFF', 0); b.writeUInt32LE(36 + n, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(8000, 24); b.writeUInt32LE(8000, 28); b.writeUInt16LE(1, 32); b.writeUInt16LE(8, 34); b.write('data', 36); b.writeUInt32LE(n, 40); b.fill(128, 44); return b; }
const WASM = Buffer.from('AGFzbQEAAAABBwFgAn9/AX8DAgEABwcBA2FkZAAACgkBBwAgACABagsACgRuYW1lAgMBAAA=', 'base64');
const hits = new Set(), beacons = new Set();

const server = http.createServer((req, res) => {
  const u = new URL(req.url, A), p = u.pathname;
  hits.add(p); hits.add(p + u.search);
  const send = (status, type, body, extra = {}) => { res.writeHead(status, { 'content-type': type, 'cache-control': 'no-store', 'x-site': 'engine-check', ...extra }); res.end(body); };
  const body = () => new Promise(r => { const c = []; req.on('data', d => c.push(d)); req.on('end', () => r(Buffer.concat(c))); });
  const m = p.match(/^\/t\/([\w-]+)\.html$/);
  if (m && PAGES[m[1]]) return send(200, 'text/html; charset=utf-8', PAGES[m[1]]());
  if (p === '/t/sub/data.txt') return send(200, 'text/plain', 'sub-data');
  if (p === '/plain.js') return send(200, 'text/javascript', 'window.__plainSrc = document.currentScript.src;');
  if (p === '/sri.js') return send(200, 'text/javascript', "window.__sri = 'ok';", { 'access-control-allow-origin': '*' });
  if (p === '/mod.js') return send(200, 'text/javascript', 'export const where = import.meta.url; export const answer = 42;');
  if (p === '/big.js') return send(200, 'text/javascript', 'window.__big = 0;\n' + 'window.__big += (function (a) { return a ? 1 : location.href.length; })(1);\n'.repeat(20000));
  if (p === '/worker.js') return send(200, 'text/javascript', `onmessage = async e => {
  if (e.data === 'where') postMessage({ href: location.href, origin: self.origin });
  else if (e.data === 'fetch') { const r = await fetch('/json'); postMessage((await r.json()).ok); }
  else if (e.data === 'import') { importScripts('/imported.js'); postMessage(self.__imp); }
  else if (e.data === 'ws') { const ws = new WebSocket(${JSON.stringify(WS + '/ws')}); ws.onopen = () => ws.send('w'); ws.onmessage = m => { postMessage(m.data); ws.close(); }; ws.onerror = () => postMessage('socket error'); }
  else if (e.data && e.data.buf) postMessage(e.data.buf.byteLength);
};`);
  if (p === '/imported.js') return send(200, 'text/javascript', "self.__imp = 'imported';");
  if (p === '/worker.mjs') return send(200, 'text/javascript', "import { answer } from '/mod.js'; onmessage = () => postMessage(answer);");
  if (p === '/shared.js') return send(200, 'text/javascript', "onconnect = e => { const port = e.ports[0]; port.onmessage = m => port.postMessage('shared:' + m.data); };");
  if (p === '/site-sw.js') return send(200, 'text/javascript', "self.addEventListener('fetch', () => {});");
  if (p === '/add.wasm') return send(200, 'application/wasm', WASM);
  if (p === '/json') return send(200, 'application/json', '{"ok":true}');
  if (p === '/cors') return send(200, 'application/json', JSON.stringify({ ok: true, origin: req.headers.origin || null }), { 'access-control-allow-origin': req.headers.origin || '*', 'access-control-allow-credentials': 'true' });
  if (p === '/echo') return body().then(b => send(200, 'application/json', JSON.stringify({ method: req.method, headers: req.headers, body: b.toString('utf8') }), u.hostname === 'localhost' ? { 'access-control-allow-origin': req.headers.origin || '*', 'access-control-allow-credentials': 'true' } : {}));
  if (p === '/posted') return body().then(b => send(200, 'text/html; charset=utf-8', page('posted', `<script>window.__landed = { href: location.href, method: ${JSON.stringify(req.method)}, type: ${JSON.stringify(req.headers['content-type'] || '')}, body: ${JSON.stringify(b.toString('utf8')).replace(/</g, '\\u003c')}, origin: ${JSON.stringify(req.headers.origin || '')}, referrer: document.referrer }; finish();</script>`)));
  if (p === '/setcookie') { res.setHeader('set-cookie', ['srv=1; Path=/', 'secret=s3; Path=/; HttpOnly']); return send(200, 'text/plain', 'ok'); }
  if (p === '/redir') { res.writeHead(302, { location: u.searchParams.get('to'), 'cache-control': 'no-store' }); return res.end(); }
  if (p === '/bytes') {
    const all = Buffer.from(Array.from({ length: 256 }, (_, i) => i)), r = /bytes=(\d+)-(\d+)/.exec(req.headers.range || '');
    if (r) return send(206, 'application/octet-stream', all.subarray(+r[1], +r[2] + 1), { 'content-range': `bytes ${r[1]}-${r[2]}/256`, 'accept-ranges': 'bytes' });
    return send(200, 'application/octet-stream', all, { 'accept-ranges': 'bytes' });
  }
  if (p === '/gzip') return send(200, 'text/plain', zlib.gzipSync('gzipped-text'), { 'content-encoding': 'gzip' });
  if (p === '/br') return send(200, 'text/plain', zlib.brotliCompressSync('brotli-text'), { 'content-encoding': 'br' });
  if (p === '/slow') { res.writeHead(200, { 'content-type': 'text/plain', 'cache-control': 'no-store', 'x-accel-buffering': 'no' }); res.write('one'); return setTimeout(() => res.end('two'), 1200); }
  if (p === '/sse') { res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store' }); res.write('data: tick\n\n'); const iv = setInterval(() => res.write('data: tick\n\n'), 500); return req.on('close', () => clearInterval(iv)); }
  if (p === '/beacon') return body().then(() => { beacons.add(u.searchParams.get('id')); send(204, 'text/plain', ''); });
  if (p === '/beacon-seen') return send(200, 'text/plain', beacons.has(u.searchParams.get('id')) ? 'yes' : 'no');
  if (p === '/hits') return send(200, 'text/plain', hits.has(u.searchParams.get('path')) ? 'yes' : 'no');
  if (p === '/pixel.png' || /^\/bg\d?\.png$/.test(p)) return send(200, 'image/png', PNG, u.searchParams.has('cors') ? { 'access-control-allow-origin': '*' } : {});
  if (p === '/font.woff2') return send(200, 'font/woff2', Buffer.alloc(8));
  if (p === '/style.css') return send(200, 'text/css', `@import url("/imported.css"); body { --loaded: 1 } .bg { background-image: url("/bg.png") } @font-face { font-family: chk; src: url(/font.woff2) format("woff2") }`);
  if (p === '/imported.css') return send(200, 'text/css', 'body { --imported: 1 }');
  if (p === '/beep.wav') {
    const all = wav(), r = /bytes=(\d+)-(\d*)/.exec(req.headers.range || '');
    if (r) { const end = r[2] ? +r[2] : all.length - 1; return send(206, 'audio/wav', all.subarray(+r[1], end + 1), { 'content-range': `bytes ${r[1]}-${end}/${all.length}`, 'accept-ranges': 'bytes' }); }
    return send(200, 'audio/wav', all, { 'accept-ranges': 'bytes' });
  }
  if (p === '/latin1') return send(200, 'text/html; charset=iso-8859-1', Buffer.from('<!doctype html><body>caf\xe9 \xf1</body>', 'latin1'));
  if (p === '/sjis') return send(200, 'text/html', Buffer.concat([Buffer.from('<!doctype html><meta charset="shift_jis"><body>'), Buffer.from([0x93, 0xfa, 0x96, 0x7b, 0x8c, 0xea]), Buffer.from('</body>')]));
  if (p === '/doc.svg') return send(200, 'image/svg+xml', '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>');
  if (p === '/xfo') return send(200, 'text/html', '<!doctype html><body>framed-secret</body>', { 'x-frame-options': 'DENY' });
  if (p === '/csp') { const nonce = 'n0nce'; return send(200, 'text/html', `<!doctype html><script>window.__inline = true;</script><script nonce="${nonce}">parent.postMessage({ csp: 1, ran: true, inlineRan: !!window.__inline }, '*');</script>`, { 'content-security-policy': `default-src 'self'; script-src 'nonce-${nonce}'` }); }
  if (p === '/download') return send(200, 'application/octet-stream', 'file-body', { 'content-disposition': 'attachment; filename="thing.bin"' });
  if (p === '/hang') return;                       // never answers
  send(404, 'text/plain', 'site 404');
});

// WebSocket echo on its own port (so ordinary requests that offer an HTTP/2
// upgrade are not mistaken for sockets), using the copy of "ws" the proxy's transport depends on.
try {
  const { WebSocketServer } = require('ws');
  const wss = new WebSocketServer({ host: '127.0.0.1', port: WS_PORT });
  wss.on('connection', (ws, req) => {
    const u = new URL(req.url, A);
    if (u.searchParams.has('info')) ws.send(JSON.stringify({ origin: req.headers.origin || null, cookie: req.headers.cookie || null }));
    if (u.searchParams.has('close')) return ws.close(+u.searchParams.get('close'), 'bye');
    ws.on('message', (d, bin) => ws.send(bin ? d : 'echo:' + d, { binary: bin }));
  });
} catch (e) { console.error('WebSocket checks unavailable: ' + e.message); }

server.listen(PORT, '127.0.0.1', () => console.log('engine-check site on ' + A));
// "localhost" may mean ::1 on this machine: answer there as well.
const six = http.createServer((q, r) => server.emit('request', q, r));
six.on('error', () => {});
six.listen(PORT, '::1');
