// Service worker for the full engine (Scramjet 2). The rewriting happens in the
// BYTE window; this worker hands each request made by a proxied page to it.
importScripts('/sjc/controller.sw.js');
const PREFIX = '/scramjet/';
const { shouldRoute, route } = $scramjetController;
const sleep = ms => new Promise(r => setTimeout(r, ms));

self.addEventListener('fetch', event => {
  let u;
  try { u = new URL(event.request.url); } catch { return; }
  if (u.origin !== self.location.origin || !u.pathname.startsWith(PREFIX)) return;     // BYTE's own files: straight to the server
  event.respondWith((async () => {
    // Browsers stop an idle worker and start it again with nothing remembered. The BYTE
    // window reconnects within a moment: wait for it instead of failing the request.
    for (let i = 0; i < 40 && !shouldRoute(event); i++) await sleep(100);
    if (shouldRoute(event)) return route(event);
    // No BYTE window knows this address any more (it was closed or reloaded).
    if (event.request.mode === 'navigate' && event.request.destination === 'document') return Response.redirect('/browse', 302);
    return new Response('This page is no longer open in BYTE.', { status: 410, headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' } });
  })());
});
