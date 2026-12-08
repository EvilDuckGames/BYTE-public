// Runs inside every worker a proxied page starts, right after the engine has
// set the worker up. Repairs what the engine (Scramjet 2.1.0) leaves broken in
// workers. A plain script: it must work in classic and module workers alike.
(() => {
  'use strict';
  const client = self[Symbol.for('scramjet client global')];
  if (!client || self.__byteWorker) return;
  Object.defineProperty(self, '__byteWorker', { value: true });
  const real = () => client.url;                                   // the worker script's own address on the site

  // 1. self.origin said "BYTE" instead of the site.
  try { Object.defineProperty(self, 'origin', { get() { return real().origin; }, set() {}, configurable: true, enumerable: true }); } catch {}

  // 2. WebSocket. The engine gives workers no way to reach the network except
  // fetch, so every socket opened in a worker failed. Here the BYTE window that
  // owns this page opens the socket on the worker's behalf (ui.js, "worker
  // sockets") and the two talk over a channel named after that window's engine.
  if (!self.WebSocket || !self.BroadcastChannel) return;
  let owner = '';
  try { owner = new URL(String(client.context.prefix), self.location.origin).pathname.split('/')[2] || ''; } catch {}
  if (!owner) return;
  const bc = new BroadcastChannel('byte:ws:' + owner), live = new Map();          // socket id -> handlers
  // The engine wraps what pages post on a channel; accept either form.
  const plain = d => d && d.$scramjet$data !== undefined ? d.$scramjet$data : d;
  bc.onmessage = e => { const m = plain(e.data), h = m && live.get(m.id); if (h && h[m.t]) h[m.t](m); };
  setInterval(() => { if (live.size) bc.postMessage({ t: 'alive', ids: [...live.keys()] }); }, 10000);
  let seq = 0;
  // Same shape as the engine's own transports: returns [send, close].
  const connect = (url, protocols, origin, onopen, onmessage, onclose, onerror) => {
    const id = owner + ':' + Date.now().toString(36) + ':' + Math.random().toString(36).slice(2) + ':' + (seq++);
    live.set(id, {
      opened: m => onopen(m.protocol, m.extensions),
      data: m => onmessage(m.data),
      closed: m => { live.delete(id); onclose(m.code, m.reason); },
      error: () => { live.delete(id); onerror(); },
    });
    bc.postMessage({ t: 'open', id, url: url.href, protocols, origin });
    return [data => bc.postMessage({ t: 'send', id, data }), (code, reason) => { bc.postMessage({ t: 'close', id, code, reason }); }];
  };
  const state = new WeakMap();
  const fire = (ws, ev) => { const s = state.get(ws), h = s && s['on' + ev.type]; ws.dispatchEvent(ev); if (typeof h === 'function') { try { h.call(ws, ev); } catch (e) { setTimeout(() => { throw e; }); } } };
  class WebSocket extends EventTarget {
    constructor(url, protocols) {
      super();
      let u;
      try { u = new URL(String(url), real().href); } catch { throw new DOMException(`Failed to construct 'WebSocket': The URL '${url}' is invalid.`, 'SyntaxError'); }
      if (u.protocol === 'http:') u.protocol = 'ws:'; else if (u.protocol === 'https:') u.protocol = 'wss:';
      if (u.protocol !== 'ws:' && u.protocol !== 'wss:') throw new DOMException(`Failed to construct 'WebSocket': The URL's scheme must be either 'http', 'https', 'ws', or 'wss'.`, 'SyntaxError');
      u.hash = '';
      const list = protocols === undefined ? [] : Array.isArray(protocols) ? protocols.map(String) : [String(protocols)];
      const s = { url: u.href, readyState: 0, protocol: '', extensions: '', binaryType: 'blob', send: null, close: null };
      state.set(this, s);
      const done = (code, reason, clean) => { if (s.readyState === 3) return; s.readyState = 3; fire(this, new CloseEvent('close', { code, reason: reason || '', wasClean: !!clean })); };
      const [send, close] = connect(u, list, real().origin,
        (protocol, extensions) => { if (s.readyState !== 0) return; s.readyState = 1; s.protocol = protocol || ''; s.extensions = extensions || ''; fire(this, new Event('open')); },
        data => {
          if (s.readyState !== 1) return;
          if (typeof data !== 'string' && s.binaryType === 'blob') data = new Blob([data]);
          fire(this, new MessageEvent('message', { data, origin: new URL(s.url).origin.replace(/^ws/, 'http') }));
        },
        (code, reason) => done(code || 1005, reason, true),
        () => { if (s.readyState !== 3) fire(this, new Event('error')); done(1006, '', false); });
      s.send = send; s.close = close;
    }
    get url() { return state.get(this).url; }
    get readyState() { return state.get(this).readyState; }
    get protocol() { return state.get(this).protocol; }
    get extensions() { return state.get(this).extensions; }
    get bufferedAmount() { return 0; }
    get binaryType() { return state.get(this).binaryType; }
    set binaryType(v) { if (v === 'blob' || v === 'arraybuffer') state.get(this).binaryType = v; }
    send(data) {
      const s = state.get(this);
      if (s.readyState === 0) throw new DOMException(`Failed to execute 'send' on 'WebSocket': Still in CONNECTING state.`, 'InvalidStateError');
      if (s.readyState !== 1) return;
      if (ArrayBuffer.isView(data)) data = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
      else if (data instanceof Blob) { data.arrayBuffer().then(b => { if (s.readyState === 1) s.send(b); }); return; }
      else if (typeof data !== 'string' && !(data instanceof ArrayBuffer)) data = String(data);
      s.send(data);
    }
    close(code, reason) {
      const s = state.get(this);
      if (code !== undefined && code !== 1000 && !(code >= 3000 && code <= 4999)) throw new DOMException(`Failed to execute 'close' on 'WebSocket': The close code must be either 1000, or between 3000 and 4999. ${code} is neither.`, 'InvalidAccessError');
      if (s.readyState >= 2) return;
      const was = s.readyState; s.readyState = 2;
      if (s.close) { try { s.close(code === undefined ? 1000 : code, reason || ''); } catch {} }
      // The far end may never confirm: finish on our side shortly after.
      setTimeout(() => { if (s.readyState !== 3) { s.readyState = 3; fire(this, new CloseEvent('close', { code: was === 0 ? 1006 : (code === undefined ? 1005 : code), reason: reason || '', wasClean: was === 1 })); } }, was === 0 ? 0 : 1500);
    }
  }
  for (const ev of ['open', 'message', 'error', 'close']) Object.defineProperty(WebSocket.prototype, 'on' + ev, { get() { return state.get(this)['on' + ev] || null; }, set(f) { state.get(this)['on' + ev] = typeof f === 'function' ? f : null; }, configurable: true, enumerable: true });
  for (const [k, v] of [['CONNECTING', 0], ['OPEN', 1], ['CLOSING', 2], ['CLOSED', 3]]) { Object.defineProperty(WebSocket, k, { value: v, enumerable: true }); Object.defineProperty(WebSocket.prototype, k, { value: v, enumerable: true }); }
  Object.defineProperty(self, 'WebSocket', { value: WebSocket, writable: true, configurable: true });
})();
