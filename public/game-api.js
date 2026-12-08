// BYTE game helper. Added in front of every game page when it is played inside
// BYTE (never to the stored file, never to downloads). It gives the player real
// volume and mute control, an FPS reading and error reports, and offers games
// an optional API (window.BYTE) for pause, resume and restart. See docs/GAME-API.md.
// It adds no rendering layer: the game draws straight to the browser as usual.
(() => {
  'use strict';
  if (window.__byteGame || window.parent === window) return;      // opened on its own: do nothing
  window.__byteGame = true;
  const host = window.parent;
  const send = (type, extra) => { try { host.postMessage(Object.assign({ byte: 1, type }, extra), '*'); } catch (e) {} };

  // ---- sound: one master volume over everything the page plays ----
  let volume = 1, muted = false;
  const level = () => (muted ? 0 : volume);
  const masters = [];                                    // { ctx, gain } per AudioContext
  const Base = window.BaseAudioContext || window.AudioContext || window.webkitAudioContext;
  const destDesc = Base && Object.getOwnPropertyDescriptor(Base.prototype, 'destination');
  if (destDesc && destDesc.get) {
    Object.defineProperty(Base.prototype, 'destination', {
      configurable: true, enumerable: destDesc.enumerable,
      get() {
        const real = destDesc.get.call(this);
        if (window.OfflineAudioContext && this instanceof OfflineAudioContext) return real;
        let m = masters.find(x => x.ctx === this);
        if (!m) {
          try {
            const gain = this.createGain();
            gain.gain.value = level();
            gain.connect(real);
            Object.defineProperty(gain, 'maxChannelCount', { get: () => real.maxChannelCount });
            m = { ctx: this, gain };
            masters.push(m);
          } catch (e) { return real; }
        }
        return m.gain;
      },
    });
  }
  // <audio>/<video> and new Audio(): the game keeps its own volume; ours multiplies it.
  const media = new Set(), wanted = new WeakMap();
  const ME = window.HTMLMediaElement && HTMLMediaElement.prototype;
  const volDesc = ME && Object.getOwnPropertyDescriptor(ME, 'volume'), mutDesc = ME && Object.getOwnPropertyDescriptor(ME, 'muted');
  const state = el => { let s = wanted.get(el); if (!s) { s = { v: volDesc.get.call(el), m: mutDesc.get.call(el) }; wanted.set(el, s); } return s; };
  const applyTo = el => { const s = state(el); try { volDesc.set.call(el, Math.max(0, Math.min(1, s.v * volume))); mutDesc.set.call(el, s.m || muted); } catch (e) {} };
  if (volDesc && volDesc.set && mutDesc && mutDesc.set) {
    Object.defineProperty(ME, 'volume', { configurable: true, enumerable: true, get() { return state(this).v; }, set(v) { v = +v; if (!(v >= 0 && v <= 1)) return volDesc.set.call(this, v); state(this).v = v; applyTo(this); } });
    Object.defineProperty(ME, 'muted', { configurable: true, enumerable: true, get() { return state(this).m; }, set(v) { state(this).m = !!v; applyTo(this); } });
    const play = ME.play;
    ME.play = function () { if (!media.has(this)) { media.add(this); this.addEventListener('emptied', () => {}, { once: true }); } applyTo(this); return play.apply(this, arguments); };
    document.addEventListener('play', e => { const t = e.target; if (t && t.play && !media.has(t)) { media.add(t); applyTo(t); } }, true);
  }
  const handlers = { pause: [], resume: [], restart: [], volume: [] };
  function setAudio(v, m) {
    volume = Math.max(0, Math.min(1, +v)); muted = !!m;
    for (const x of masters) { try { x.gain.gain.value = level(); } catch (e) {} }
    for (const el of media) { if (!el.isConnected && el.paused && el.ended) media.delete(el); else applyTo(el); }
    for (const fn of handlers.volume) { try { fn(volume, muted); } catch (e) {} }
  }

  // ---- FPS: counts the frames the browser actually gives this page; off unless asked ----
  let fpsOn = false;
  function fpsLoop() {
    let frames = 0, last = performance.now();
    const tick = now => {
      if (!fpsOn) return;
      frames++;
      if (now - last >= 500) { send('fps', { value: Math.round(frames * 1000 / (now - last)) }); frames = 0; last = now; }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  // ---- what the game supports, errors, size ----
  let paused = false;
  const caps = () => ({ audio: !!(destDesc || volDesc), pause: handlers.pause.length > 0, restart: handlers.restart.length > 0 });
  const hello = () => send('hello', { api: 1, caps: caps() });
  let errors = 0;
  addEventListener('error', e => { if (errors++ < 5) send('error', { message: String((e && e.message) || (e && e.target && e.target.src && 'Could not load ' + e.target.src) || 'Error').slice(0, 300) }); }, true);
  addEventListener('unhandledrejection', e => { if (errors++ < 5) send('error', { message: String((e.reason && e.reason.message) || e.reason || 'Error').slice(0, 300) }); });
  function reportSize() {
    let best = null;
    for (const c of document.querySelectorAll('canvas')) if (!best || c.width * c.height > best.width * best.height) best = c;
    if (best && best.width >= 64 && best.height >= 64) send('size', { width: best.width, height: best.height });
  }
  addEventListener('DOMContentLoaded', () => send('loaded'));
  addEventListener('load', () => { setTimeout(reportSize, 1200); setTimeout(reportSize, 5000); });

  addEventListener('message', e => {
    const d = e.data;
    if (e.source !== host || !d || d.byte !== 1) return;
    if (d.type === 'audio') {
      setAudio(d.volume, d.muted);
      for (let i = 0; i < window.frames.length; i++) { try { window.frames[i].postMessage(d, '*'); } catch (err) {} }   // pages inside the game
    } else if (d.type === 'pause' && !paused) { paused = true; for (const fn of handlers.pause) { try { fn(); } catch (err) {} } }
    else if (d.type === 'resume' && paused) { paused = false; for (const fn of handlers.resume) { try { fn(); } catch (err) {} } }
    else if (d.type === 'restart') { for (const fn of handlers.restart) { try { fn(); } catch (err) {} } }
    else if (d.type === 'fps') { const on = !!d.on; if (on && !fpsOn) { fpsOn = true; fpsLoop(); } else fpsOn = on; }
    else if (d.type === 'focus') { try { window.focus(); } catch (err) {} }
    else if (d.type === 'hello') hello();
  });

  // ---- network: what the game asks of OTHER servers goes through a wisp server ----
  // Only when the server names one (GAMES_WISP). Covers fetch, XMLHttpRequest and WebSocket.
  // The game's own files, and anything on this device (localhost), are fetched as usual.
  // If the wisp server never answers, requests go direct as they did before.
  function net(wisp, file) {
    const NFetch = window.fetch, NXHR = window.XMLHttpRequest, NWS = window.WebSocket;
    if (!NFetch || !NWS || !window.Request || !window.ReadableStream) return;
    let down = false, worked = false, fails = 0;
    // Is the wisp server there at all? Asked once, up front, so a dead one costs a moment and not every request.
    const alive = new Promise((yes, no) => {
      let s;
      try { s = new NWS(wisp); } catch (e) { return no(e); }
      const t = setTimeout(() => { no(new Error('wisp: no answer')); try { s.close(); } catch (e) {} }, 8000);
      s.onopen = () => { clearTimeout(t); yes(); try { s.close(); } catch (e) {} };
      s.onerror = s.onclose = () => { clearTimeout(t); no(new Error('wisp: not reachable')); };
    });
    const transport = Promise.all([import(file), alive]).then(async ([m]) => { const t = new m.default({ wisp }); await t.init(); return t; });
    transport.catch(() => { down = true; });
    const failed = () => { if (!worked && ++fails >= 2) down = true; };
    const here = location.origin, wispHost = new URL(wisp).host;
    const outside = u => {
      try { u = u instanceof URL ? u : new URL(u, location.href); } catch (e) { return false; }
      if (!/^(https?|wss?):$/.test(u.protocol) || u.origin === here) return false;
      const h = u.hostname;
      if (u.host === wispHost) return false;                // the wisp server itself (the transport's own socket)
      return !(h === 'localhost' || h.endsWith('.localhost') || /^127\./.test(h) || h === '[::1]');
    };
    const extra = h => {                                    // what a browser would have added itself
      const has = n => h.some(x => x[0].toLowerCase() === n);
      if (!has('accept')) h.push(['Accept', '*/*']);
      if (!has('user-agent')) h.push(['User-Agent', navigator.userAgent]);
      if (!has('accept-language') && navigator.language) h.push(['Accept-Language', navigator.language]);
      if (!has('origin') && here !== 'null') h.push(['Origin', here]);
      return h;
    };
    const aborted = () => new DOMException('The operation was aborted.', 'AbortError');
    const PLAIN = ['cache-control', 'content-language', 'content-length', 'content-type', 'expires', 'last-modified', 'pragma'];

    async function through(req) {
      const t = await transport;
      let url = new URL(req.url), method = req.method, redirected = false;
      let body = method === 'GET' || method === 'HEAD' ? null : await req.arrayBuffer();
      if (body && !body.byteLength) body = null;
      let headers = extra([...req.headers]);
      for (let hop = 0; ; hop++) {
        if (req.signal.aborted) throw aborted();
        const r = await t.request(url, method, body, headers, req.signal);
        worked = true;
        const h = new Headers();
        for (const [k, v] of r.headers || []) { try { h.append(k, v); } catch (e) {} }
        const to = h.get('location');
        if ([301, 302, 303, 307, 308].includes(r.status) && to && req.redirect !== 'manual') {
          try { if (r.body && r.body.cancel) r.body.cancel(); } catch (e) {}
          if (req.redirect === 'error' || hop >= 20) throw new TypeError('Failed to fetch');
          url = new URL(to, url);
          if (!/^https?:$/.test(url.protocol)) throw new TypeError('Failed to fetch');
          if (r.status === 303 || (r.status < 303 && method === 'POST')) { method = 'GET'; body = null; headers = headers.filter(x => !/^content-/i.test(x[0])); }
          redirected = true;
          continue;
        }
        if (h.has('content-encoding')) { h.delete('content-encoding'); h.delete('content-length'); }   // already unpacked
        // Another server's answer shows a page only the headers a browser would show it (the plain ones, and
        // those the server lists in Access-Control-Expose-Headers). Games tell a block page from a real answer by that.
        const shown = (h.get('access-control-expose-headers') || '').toLowerCase().split(',').map(x => x.trim());
        if (!shown.includes('*')) for (const k of [...h.keys()]) if (!PLAIN.includes(k) && !shown.includes(k)) h.delete(k);
        const empty = method === 'HEAD' || [101, 204, 205, 304].includes(r.status);
        const res = new Response(empty ? null : r.body, { status: r.status >= 200 && r.status <= 599 ? r.status : 200, statusText: r.statusText || '', headers: h });
        Object.defineProperty(res, 'url', { value: url.href });
        Object.defineProperty(res, 'redirected', { value: redirected });
        return res;
      }
    }
    window.fetch = function fetch(input, init) {
      if (down) return NFetch.call(window, input, init);
      let req;
      try { req = new Request(input, init); } catch (e) { return Promise.reject(e); }
      if (!outside(req.url)) return NFetch.call(window, input, init);
      const spare = worked ? null : req.clone();            // until wisp has worked once, keep a copy to send direct
      const again = req.clone();
      // "Too many requests" through wisp: every visitor shares the wisp server's address there, so the limit
      // may not be this visitor's. Ask once more from the visitor's own connection; if that is not possible
      // (the other server does not allow it, or it is blocked here), the first answer stands.
      const busy = res => (res.status === 429 && !req.signal.aborted ? NFetch.call(window, again).then(r => r, () => res) : res);
      return through(req).then(busy).catch(e => {
        if (req.signal.aborted) throw aborted();
        if (spare && !worked) { failed(); return NFetch.call(window, spare); }
        throw e instanceof TypeError ? e : new TypeError('Failed to fetch');
      });
    };

    // -- WebSocket
    const EVENTS = ['open', 'message', 'error', 'close'];
    class ViaSocket extends EventTarget {
      constructor(url, protocols) {
        super();
        const list = protocols === undefined ? [] : [].concat(protocols).map(String);
        Object.assign(this, { url: url.href, readyState: 0, protocol: '', extensions: '', binaryType: 'blob', bufferedAmount: 0 });
        this._on = {}; this._link = null; this._chain = Promise.resolve(); this._opened = false;
        const open = () => { if (this.readyState !== 0) return; this.readyState = 1; this._opened = true; if (!this.protocol) this.protocol = list[0] || ''; this.dispatchEvent(new Event('open')); };
        const message = data => { if (this.readyState !== 1) return; if (data instanceof ArrayBuffer && this.binaryType === 'blob') data = new Blob([data]); else if (data instanceof Blob && this.binaryType === 'arraybuffer') return data.arrayBuffer().then(message); this.dispatchEvent(new MessageEvent('message', { data, origin: url.origin })); };
        const close = (code, reason, clean) => { if (this.readyState === 3) return; if (this._want && this._opened) { [code, reason] = this._want; clean = true; } this.readyState = 3; this.dispatchEvent(new CloseEvent('close', { code: code || 1006, reason: reason || '', wasClean: clean === undefined ? code === 1000 : clean })); };
        this._end = close;
        const direct = () => {                              // wisp never worked: the browser's own socket instead
          let s;
          try { s = list.length ? new NWS(url.href, list) : new NWS(url.href); } catch (e) { this.dispatchEvent(new Event('error')); return close(1006, ''); }
          s.binaryType = 'arraybuffer';
          s.onopen = () => { this.protocol = s.protocol; this.extensions = s.extensions; open(); };
          s.onmessage = e => message(e.data);
          s.onerror = () => this.dispatchEvent(new Event('error'));
          s.onclose = e => close(e.code, e.reason, e.wasClean);
          this._link = [d => s.send(d), (c, r) => (c === undefined ? s.close() : s.close(c, r))];
        };
        transport.then(t => {
          if (this.readyState !== 0) return;
          if (down) return direct();
          this._link = t.connect(url, list, extra([]),
            () => { worked = true; open(); }, message,
            (code, reason) => close(code, reason),
            () => {
              if (!this._opened && !worked && this.readyState === 0) { failed(); this._link = null; return direct(); }
              if (this.readyState < 3) { this.dispatchEvent(new Event('error')); close(1006, ''); }
            });
        }, () => { if (this.readyState === 0) direct(); });
      }
      send(data) {
        if (this.readyState === 0) throw new DOMException("Failed to execute 'send' on 'WebSocket': Still in CONNECTING state.", 'InvalidStateError');
        if (this.readyState !== 1 || !this._link) return;
        if (ArrayBuffer.isView(data)) data = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
        else if (!(data instanceof ArrayBuffer) && !(data instanceof Blob)) data = String(data);
        const link = this._link;
        this._chain = this._chain.then(async () => { if (this.readyState === 1) link[0](data instanceof Blob ? await data.arrayBuffer() : data); }).catch(() => {});
      }
      close(code, reason) {
        if (this.readyState >= 2) return;
        const was = this.readyState, link = this._link;
        this.readyState = 2;
        if (was === 0 || !link) return void setTimeout(() => { if (link) { try { link[1](1000, ''); } catch (e) {} } this._end(1006, '', false); }, 0);
        this._want = [code === undefined ? 1000 : code, reason || ''];
        this._chain.then(() => { try { link[1](...this._want); } catch (e) {} });
        setTimeout(() => this._end(), 3000);              // the far end did not confirm
      }
    }
    for (const type of EVENTS) {
      Object.defineProperty(ViaSocket.prototype, 'on' + type, { configurable: true, enumerable: true,
        get() { return this._on[type] || null; },
        set(fn) { if (this._on[type]) this.removeEventListener(type, this._on[type]); this._on[type] = typeof fn === 'function' ? fn : null; if (this._on[type]) this.addEventListener(type, this._on[type]); } });
    }
    function WebSocket(url, protocols) {
      if (!new.target) throw new TypeError("Failed to construct 'WebSocket': Please use the 'new' operator, this DOM object constructor cannot be called as a function.");
      const plain = () => (protocols === undefined ? new NWS(url) : new NWS(url, protocols));
      let u;
      try { u = new URL(url, location.href); } catch (e) { return plain(); }
      if (u.protocol === 'http:') u.protocol = 'ws:'; else if (u.protocol === 'https:') u.protocol = 'wss:';
      if (down || !outside(u) || u.hash) return plain();
      return new ViaSocket(u, protocols);
    }
    WebSocket.prototype = NWS.prototype;
    for (const [k, v] of [['CONNECTING', 0], ['OPEN', 1], ['CLOSING', 2], ['CLOSED', 3]]) { WebSocket[k] = v; ViaSocket.prototype[k] = v; }
    Object.defineProperty(WebSocket, Symbol.hasInstance, { value: o => o instanceof ViaSocket || NWS.prototype.isPrototypeOf(o) });
    window.WebSocket = WebSocket;

    // -- XMLHttpRequest: the same object as always; requests to other servers are carried by fetch above
    if (!NXHR) return;
    class XHR extends NXHR {
      #v = null;
      #fire(type, loaded, total) { this.dispatchEvent(type === 'readystatechange' ? new Event(type) : new ProgressEvent(type, { lengthComputable: total > 0, loaded: loaded || 0, total: total || 0 })); }
      open(method, url, isAsync, user, pass) {
        this.#v = null;
        let u = null;
        try { u = new URL(url, location.href); } catch (e) {}
        if (u && isAsync !== false && !down && outside(u)) {
          this.#v = { method: String(method).toUpperCase(), url: u, headers: new Headers(), state: 1, status: 0, statusText: '', got: null, text: '', buf: null, final: '', ctl: null, sent: false };
          return this.#fire('readystatechange');
        }
        return arguments.length > 2 ? super.open(method, url, isAsync, user, pass) : super.open(method, url);
      }
      setRequestHeader(k, val) { const v = this.#v; if (!v) return super.setRequestHeader(k, val); if (v.state !== 1 || v.sent) throw new DOMException('The object is in an invalid state.', 'InvalidStateError'); v.headers.append(k, val); }
      overrideMimeType(m) { if (!this.#v) return super.overrideMimeType(m); }
      getResponseHeader(k) { const v = this.#v; if (!v) return super.getResponseHeader(k); try { return v.got ? v.got.get(k) : null; } catch (e) { return null; } }
      getAllResponseHeaders() { const v = this.#v; if (!v) return super.getAllResponseHeaders(); return v.got ? [...v.got].map(([k, x]) => `${k}: ${x}\r\n`).join('') : ''; }
      get readyState() { return this.#v ? this.#v.state : super.readyState; }
      get status() { return this.#v ? this.#v.status : super.status; }
      get statusText() { return this.#v ? this.#v.statusText : super.statusText; }
      get responseURL() { return this.#v ? this.#v.final : super.responseURL; }
      get responseXML() { return this.#v ? null : super.responseXML; }
      get responseText() { const v = this.#v; if (!v) return super.responseText; if (!['', 'text'].includes(super.responseType)) throw new DOMException("The value is only accessible if the object's 'responseType' is '' or 'text'.", 'InvalidStateError'); return v.text; }
      get response() {
        const v = this.#v; if (!v) return super.response;
        const kind = super.responseType;
        if (kind === '' || kind === 'text') return v.text;
        if (v.state !== 4 || !v.buf) return null;
        if (kind === 'arraybuffer') return v.buf;
        if (kind === 'blob') return v.blob || (v.blob = new Blob([v.buf], { type: (v.got && v.got.get('content-type')) || '' }));
        if (kind === 'json') { if (v.json === undefined) { try { v.json = JSON.parse(new TextDecoder().decode(v.buf)); } catch (e) { v.json = null; } } return v.json; }
        return null;
      }
      send(body) {
        const v = this.#v; if (!v) return super.send(body);
        if (v.state !== 1 || v.sent) throw new DOMException('The object is in an invalid state.', 'InvalidStateError');
        v.sent = true; v.ctl = new AbortController();
        const init = { method: v.method, headers: v.headers, signal: v.ctl.signal, credentials: 'omit' };
        if (body != null && v.method !== 'GET' && v.method !== 'HEAD') init.body = window.Document && body instanceof Document ? new XMLSerializer().serializeToString(body) : body;
        const ms = super.timeout;
        if (ms > 0) v.timer = setTimeout(() => { v.timedOut = true; v.ctl.abort(); }, ms);
        this.#fire('loadstart');
        this.#run(v, init);
      }
      abort() { const v = this.#v; if (!v) return super.abort(); if (v.sent && v.state < 4) { v.aborted = true; v.ctl.abort(); } }
      async #run(v, init) {
        let loaded = 0, total = 0;
        try {
          const r = await window.fetch(v.url.href, init);
          if (this.#v !== v) return;
          Object.assign(v, { status: r.status, statusText: r.statusText, got: r.headers, final: r.url || v.url.href, state: 2 });
          this.#fire('readystatechange');
          total = +r.headers.get('content-length') || 0;
          const asText = ['', 'text'].includes(super.responseType), dec = new TextDecoder(), parts = [];
          if (r.body) {
            const rd = r.body.getReader();
            for (;;) {
              const { done, value } = await rd.read();
              if (this.#v !== v) return void rd.cancel().catch(() => {});
              if (done) break;
              parts.push(value); loaded += value.length;
              if (asText) v.text += dec.decode(value, { stream: true });
              v.state = 3; this.#fire('readystatechange'); this.#fire('progress', loaded, total);
            }
          }
          const all = new Uint8Array(loaded); let at = 0;
          for (const p of parts) { all.set(p, at); at += p.length; }
          v.buf = all.buffer; if (asText) v.text += dec.decode();
          clearTimeout(v.timer); v.state = 4;
          this.#fire('readystatechange'); this.#fire('load', loaded, total); this.#fire('loadend', loaded, total);
        } catch (e) {
          if (this.#v !== v || v.state === 4) return;
          clearTimeout(v.timer);
          Object.assign(v, { status: 0, statusText: '', state: 4, text: '', buf: null });
          this.#fire('readystatechange'); this.#fire(v.timedOut ? 'timeout' : v.aborted ? 'abort' : 'error'); this.#fire('loadend');
        }
      }
    }
    window.XMLHttpRequest = XHR;
  }
  const me = document.currentScript;
  if (me && me.dataset.wisp) { try { net(me.dataset.wisp, new URL('game-net.mjs', me.src).href); } catch (e) {} }

  // ---- optional API for games made for BYTE ----
  const on = kind => fn => { if (typeof fn === 'function') { handlers[kind].push(fn); hello(); } };
  if (window.BYTE === undefined) {
    window.BYTE = Object.freeze({
      version: 1,
      onPause: on('pause'), onResume: on('resume'), onRestart: on('restart'), onVolume: on('volume'),
      ready: () => send('ready'),
      get volume() { return volume; }, get muted() { return muted; }, get paused() { return paused; },
    });
  }
  hello();
})();
