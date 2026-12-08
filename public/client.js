// Runs first inside every proxied page. Keeps requests, links and navigation
// going through the proxy and tells the browser UI where the page is.
(function main() {
  if (window.__pxInit) return;
  window.__pxInit = true;
  const SRC = '(' + main.toString() + ')()';
  // A blank frame has no origin of its own; it borrows the page's.
  const P = '/p/', O = location.origin !== 'null' ? location.origin : new URL(document.baseURI).origin;
  const HOST = new URL(O).host, SECURE = O.startsWith('https:');
  const SKIP = /^(?:data|javascript|mailto|tel|blob|about|sms|magnet|view-source):|^#/i;
  const ours = p => p.startsWith(P) || p.startsWith('/__px/');

  function realOf(href) {
    try {
      const u = new URL(href, location.href);
      if (u.origin !== O || !u.pathname.startsWith(P)) return null;
      return u.href.slice(O.length + P.length).replace(/^(https?:)\/+/i, '$1//');
    } catch { return null; }
  }
  const realBase = () => realOf(document.baseURI) || realOf(location.href);

  function toProxy(u) {
    if (u == null) return u;
    const s = String(u), t = s.trim();
    if (!t || SKIP.test(t)) return u;
    const rb = realBase();
    if (!rb) return u;
    try {
      const v = new URL(t, document.baseURI);
      if (v.origin === O && ours(v.pathname)) return v.href;
    } catch {}
    let a;
    try { a = new URL(t, rb); } catch { return u; }
    if (a.origin === O) { try { a = new URL(a.pathname + a.search + a.hash, rb); } catch { return u; } }
    if (a.protocol !== 'http:' && a.protocol !== 'https:') return u;
    return O + P + a.href;
  }

  function wsUrl(u) {
    const rb = realBase();
    try {
      const a = new URL(String(u), rb.replace(/^http/i, 'ws'));
      if (a.host === HOST) return u;
      if (a.protocol === 'http:') a.protocol = 'ws:'; else if (a.protocol === 'https:') a.protocol = 'wss:';
      return (SECURE ? 'wss://' : 'ws://') + HOST + '/__px/ws/' +
        encodeURIComponent(new URL(rb).origin) + '/' + a.href;
    } catch { return u; }
  }

  const srcset = v => String(v).split(',').map(part => {
    const t = part.trim(); if (!t) return part;
    const i = t.search(/\s/);
    return i < 0 ? toProxy(t) : toProxy(t.slice(0, i)) + t.slice(i);
  }).join(', ');

  const safe = fn => function (...a) { try { return fn.apply(this, a); } catch (e) { return undefined; } };

  // ---- where this window sits
  // PARENT is the real window above this one. UI is BYTE's own window when this
  // page fills a BYTE tab (not when it is a frame inside another page).
  const PARENT = window.parent !== window ? window.parent : null;
  let UI = null, TABWIN = null;                   // BYTE's window, and the window that fills the tab
  try { if (PARENT && PARENT.__byteLite && PARENT.location.origin === O) { UI = PARENT.__byteLite; TABWIN = window; } } catch {}
  if (!UI) try {                                  // a frame inside a page: the page that fills the tab knows BYTE
    for (let w = PARENT, i = 0; w && i < 12; i++) { const h = w.__pxTab; if (h) { UI = h.UI; TABWIN = h.win; break; } if (w.parent === w) break; w = w.parent; }
  } catch { UI = null; TABWIN = null; }
  const tabTop = !!UI && TABWIN === window;
  if (tabTop) try { Object.defineProperty(window, '__pxTab', { value: { UI, win: window } }); } catch {}
  // The page that fills a tab is a top-level page as far as the site can tell: no
  // frame around it, no parent. (Sign-in return pages look at both to decide whom to answer.)
  if (tabTop) {
    try { Object.defineProperty(window, 'frameElement', { get: () => null, configurable: true }); } catch {}
    try { Object.defineProperty(window, 'parent', { get: () => window, set() {}, configurable: true }); } catch {}
  }
  const realOriginOf = w => { try { const r = realOf(w.location.href) || realOf(w.document.baseURI); return r ? new URL(r).origin : null; } catch { return null; } };
  const beacon = navigator.sendBeacon ? navigator.sendBeacon.bind(navigator) : null;

  // ---- network
  // A Request is rebuilt with its body read into memory: copying one Request into
  // another turns the body into a stream, which browsers only send over HTTP/2.
  const R = window.Request;
  const rebuild = async (req, url) => {
    const o = { method: req.method, headers: req.headers, credentials: req.credentials, cache: req.cache,
      redirect: req.redirect, referrerPolicy: req.referrerPolicy, keepalive: req.keepalive, signal: req.signal,
      mode: req.mode === 'navigate' ? 'same-origin' : req.mode };
    if (req.method !== 'GET' && req.method !== 'HEAD') { const b = await req.arrayBuffer(); if (b.byteLength) o.body = b; }
    return new R(url, o);
  };
  const F = window.fetch;
  if (F) window.fetch = function (input, init) {
    try {
      if (input instanceof R) {
        const n = toProxy(input.url);
        if (n !== input.url) return rebuild(input, n).then(r => F.call(this, r, init));
      } else input = toProxy(String(input));
    } catch {}
    return F.call(this, input, init);
  };
  const xo = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (m, u, ...rest) { try { u = toProxy(String(u)); } catch {} return xo.call(this, m, u, ...rest); };
  if (beacon) navigator.sendBeacon = (u, d) => beacon(toProxy(String(u)), d);
  const wrapCtor = (name, map) => {
    const C = window[name]; if (!C) return;
    window[name] = new Proxy(C, { construct(t, args) { try { args[0] = map(args[0]); } catch {} return Reflect.construct(t, args); } });
  };
  wrapCtor('Request', u => (u instanceof R ? u : toProxy(String(u))));   // so request.url is proxied from the start
  wrapCtor('WebSocket', wsUrl);
  wrapCtor('EventSource', toProxy);
  // A worker started from a data: or blob: address runs code the server never saw.
  // It is started through a small wrapper that fixes its requests the same way.
  const WORKER_PRE = function (cfg) {
    const O = cfg[0], P = cfg[1], base = cfg[2], HOST = cfg[3], SECURE = cfg[4];
    const map = u => {
      try {
        const s = String(u); if (/^(?:data|blob|about):/i.test(s)) return s;
        let a = new URL(s, base);
        if (a.origin === O) { if (a.pathname.startsWith(P) || a.pathname.startsWith('/__px/')) return a.href; a = new URL(a.pathname + a.search + a.hash, base); }
        return a.protocol === 'http:' || a.protocol === 'https:' ? O + P + a.href : s;
      } catch (e) { return u; }
    };
    const F = self.fetch;
    self.fetch = function (i, init) {
      try { if (typeof i === 'string' || i instanceof URL) i = map(i); else if (i && i.url) { const n = map(i.url); if (n !== i.url) i = new Request(n, i); } } catch (e) {}
      return F.call(self, i, init);
    };
    if (self.XMLHttpRequest) { const xo = XMLHttpRequest.prototype.open; XMLHttpRequest.prototype.open = function (m, u, ...r) { return xo.call(this, m, map(u), ...r); }; }
    const IS = self.importScripts; if (IS) self.importScripts = (...u) => IS.apply(self, u.map(map));
    if (self.EventSource) self.EventSource = new Proxy(self.EventSource, { construct(t, a) { a[0] = map(a[0]); return Reflect.construct(t, a); } });
    if (self.WebSocket) self.WebSocket = new Proxy(self.WebSocket, { construct(t, a) {
      try {
        const x = new URL(String(a[0]), base.replace(/^http/i, 'ws'));
        if (x.host !== HOST) { if (x.protocol === 'http:') x.protocol = 'ws:'; else if (x.protocol === 'https:') x.protocol = 'wss:'; a[0] = (SECURE ? 'wss://' : 'ws://') + HOST + '/__px/ws/' + encodeURIComponent(new URL(base).origin) + '/' + x.href; }
      } catch (e) {}
      return Reflect.construct(t, a);
    } });
  };
  const workerUrl = (u, opts) => {
    const str = String(u);
    if (!/^\s*(?:data|blob):/i.test(str)) return toProxy(str);
    const rb = realBase(); if (!rb) return u;
    const pre = '(' + WORKER_PRE + ')(' + JSON.stringify([O, P, rb, HOST, SECURE]) + ');';
    let run = opts && opts.type === 'module' ? 'import(' + JSON.stringify(str.trim()) + ');' : 'importScripts(' + JSON.stringify(str.trim()) + ');';
    // Pages often throw a blob: address away right after starting the worker, so its code is copied in now.
    if (/^\s*blob:/i.test(str)) { try { const x = new XMLHttpRequest(); xo.call(x, 'GET', str.trim(), false); x.send(); if (x.status === 200 && typeof x.responseText === 'string') run = '\n' + x.responseText; } catch {} }
    return URL.createObjectURL(new Blob([pre + run], { type: 'text/javascript' }));
  };
  if (window.Worker) window.Worker = new Proxy(window.Worker, { construct(t, args) { try { args[0] = workerUrl(args[0], args[1]); } catch {} return Reflect.construct(t, args); } });
  wrapCtor('SharedWorker', toProxy);
  try { ServiceWorkerContainer.prototype.register = () => Promise.reject(new DOMException('Service workers are off here', 'SecurityError')); } catch {}

  // ---- DOM: anything that sets a URL
  const ATTRS = { href: 1, src: 1, action: 1, poster: 1, formaction: 1, background: 1 };
  // A frame filled from a string (srcdoc) starts with this script, like any proxied page.
  const withClient = html => { const h = String(html); return h.indexOf('/__px/client.js') >= 0 ? h : '<script src="/__px/client.js"></script>' + h; };
  const setAttr = Element.prototype.setAttribute;
  Element.prototype.setAttribute = function (n, v) {
    try {
      const l = String(n).toLowerCase();
      if (l === 'integrity') return;
      if (l === 'srcdoc' && this.nodeName === 'IFRAME') v = withClient(v);
      if (ATTRS[l] || (l === 'data' && this.tagName === 'OBJECT')) v = toProxy(String(v));
      else if (l === 'srcset' || l === 'imagesrcset') v = srcset(v);
    } catch {}
    return setAttr.call(this, n, v);
  };
  const patchProp = (ctorName, prop, map) => {
    const C = window[ctorName]; if (!C) return;
    const d = Object.getOwnPropertyDescriptor(C.prototype, prop);
    if (!d || !d.set) return;
    Object.defineProperty(C.prototype, prop, { ...d, set(v) { try { v = map(v); } catch {} d.set.call(this, v); } });
  };
  for (const [c, p] of [['HTMLAnchorElement', 'href'], ['HTMLAreaElement', 'href'], ['HTMLLinkElement', 'href'],
    ['HTMLScriptElement', 'src'], ['HTMLImageElement', 'src'], ['HTMLIFrameElement', 'src'], ['HTMLMediaElement', 'src'],
    ['HTMLSourceElement', 'src'], ['HTMLEmbedElement', 'src'], ['HTMLTrackElement', 'src'], ['HTMLInputElement', 'src'],
    ['HTMLFormElement', 'action'], ['HTMLObjectElement', 'data'], ['HTMLVideoElement', 'poster'],
    ['HTMLButtonElement', 'formAction'], ['HTMLInputElement', 'formAction']]) patchProp(c, p, toProxy);
  patchProp('HTMLIFrameElement', 'srcdoc', withClient);
  patchProp('HTMLImageElement', 'srcset', srcset);
  patchProp('HTMLSourceElement', 'srcset', srcset);

  // A blank same-origin frame gets a fresh, unpatched window (some scripts use one
  // on purpose to reach the original fetch). Patch it the first time it is touched.
  const cwGet = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'contentWindow').get;
  for (const prop of ['contentWindow', 'contentDocument']) {
    const d = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, prop);
    if (d && d.get) Object.defineProperty(HTMLIFrameElement.prototype, prop, { ...d, get() {
      const r = d.get.call(this);
      try {
        const w = prop === 'contentWindow' ? r : r && r.defaultView;
        if (w && !w.__pxInit && (w.location.href === 'about:blank' || w.location.origin === O)) w.eval(SRC);
      } catch {}
      return r;
    } });
  }

  // Styles written from script.
  const CSS_URL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]+))\s*\)/gi;
  const cssFix = css => typeof css !== 'string' || css.indexOf('url(') < 0 ? css : css.replace(CSS_URL, (m, a, b, c) => {
    const u = a ?? b ?? c;
    return needsFix(u) ? 'url("' + toProxy(u) + '")' : m;
  });
  for (const fn of ['insertRule', 'replaceSync', 'replace']) {
    const o = window.CSSStyleSheet && CSSStyleSheet.prototype[fn];
    if (o) CSSStyleSheet.prototype[fn] = function (css, ...r) { return o.call(this, cssFix(css), ...r); };
  }
  if (window.CSSStyleDeclaration) {
    const sp = CSSStyleDeclaration.prototype.setProperty;
    CSSStyleDeclaration.prototype.setProperty = function (k, v, ...r) { return sp.call(this, k, cssFix(v), ...r); };
    patchProp('CSSStyleDeclaration', 'cssText', cssFix);
  }
  const fixStyle = el => { const t = el.textContent, n = cssFix(t); if (n !== t) el.textContent = n; };

  // Markup added as a string (innerHTML and friends) never passes the setters above.
  const ESCAPES = /^(?:https?:)?\/\//i;
  const needsFix = v => v && (ESCAPES.test(v) ? !v.startsWith(O + P) && !v.startsWith(O + '/__px/') : v[0] === '/' && !ours(v));
  const fixEl = el => {
    for (const a of ['href', 'src', 'action', 'poster']) {
      const v = el.getAttribute(a);
      if (needsFix(v)) { const n = toProxy(v); if (n !== v) setAttr.call(el, a, n); }
    }
    const st = el.getAttribute('style');
    if (st && st.indexOf('url(') >= 0) { const n = cssFix(st); if (n !== st) setAttr.call(el, 'style', n); }
    const ss = el.getAttribute('srcset');
    if (ss && /(?:^|,\s*)(?:https?:)?\/\/|(?:^|,\s*)\/(?!p\/)/i.test(ss)) { const n = srcset(ss); if (n !== ss) setAttr.call(el, 'srcset', n); }
    if (el.hasAttribute('integrity')) el.removeAttribute('integrity');
    if (el.nodeName === 'IFRAME' && el.hasAttribute('srcdoc')) { const v = el.getAttribute('srcdoc'), n = withClient(v); if (n !== v) setAttr.call(el, 'srcdoc', n); }
  };
  // An empty frame is a clean window with the browser's own fetch. Give it this script at once.
  const patchFrame = f => { try {
    if (f.hasAttribute('srcdoc')) return;
    const src = f.getAttribute('src');
    if (src !== null && !/^\s*(?:about:blank|javascript:|$)/i.test(src)) return;
    const w = cwGet.call(f);
    if (w && !w.__pxInit) w.eval(SRC);
  } catch {} };
  const framesIn = n => !n || (n.nodeType !== 1 && n.nodeType !== 11) ? [] : n.nodeName === 'IFRAME' ? [n] : n.firstElementChild ? [...n.querySelectorAll('iframe')] : [];
  const SEL = '[href],[src],[action],[poster],[srcset],[style*="url("],iframe[srcdoc]';
  new MutationObserver(safe(list => {
    for (const m of list) {
      if (m.type === 'attributes') { fixEl(m.target); continue; }
      if (m.target.nodeName === 'STYLE') fixStyle(m.target);
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1) continue;
        if (n.nodeName === 'STYLE') fixStyle(n);
        else if (n.firstElementChild) for (const st of n.getElementsByTagName('style')) fixStyle(st);
        if (n.matches(SEL)) fixEl(n);
        for (const c of n.querySelectorAll(SEL)) fixEl(c);
        for (const f of framesIn(n)) patchFrame(f);
      }
    }
  })).observe(document, { subtree: true, childList: true, attributes: true, attributeFilter: ['href', 'src', 'action', 'poster', 'srcset', 'style'] });

  // ---- the same fixes at the moment something is added. The observer above only runs
  // a moment later, when the browser has already asked the site for the file.
  const fixTree = n => {
    if (n.nodeName === 'STYLE') fixStyle(n);
    if (n.nodeType === 1 && n.matches(SEL)) fixEl(n);
    if (n.firstElementChild) { for (const c of n.querySelectorAll(SEL)) fixEl(c); for (const st of n.querySelectorAll('style')) fixStyle(st); }
  };
  const prep = (parent, n) => {
    try {
      if (typeof n === 'string') return parent.nodeName === 'STYLE' ? cssFix(n) : n;
      if (!n || !n.nodeType) return n;
      if (n.nodeType === 3) { if (parent.nodeName === 'STYLE') { const t = n.data, c = cssFix(t); if (c !== t) n.data = c; } }
      else if (n.nodeType === 1 || n.nodeType === 11) fixTree(n);
    } catch {}
    return n;
  };
  const wrapInsert = (proto, name, count) => {
    const raw = proto && proto[name];
    if (typeof raw !== 'function') return;
    proto[name] = function (...args) {
      let frames = [];
      const host = name === 'after' || name === 'before' || name === 'replaceWith' ? this.parentNode || this : this;
      for (let i = 0; i < args.length && i < count; i++) {
        if (name === 'insertAdjacentElement' && i === 0) continue;
        args[i] = prep(host, args[i]);
        const f = framesIn(args[i]); if (f.length) frames = frames.concat(f);
      }
      const r = raw.apply(this, args);
      for (const f of frames) patchFrame(f);
      return r;
    };
  };
  for (const name of ['appendChild', 'insertBefore', 'replaceChild']) wrapInsert(Node.prototype, name, 1);
  for (const proto of [Element.prototype, Document.prototype, DocumentFragment.prototype]) for (const name of ['append', 'prepend', 'replaceChildren']) wrapInsert(proto, name, Infinity);
  for (const name of ['after', 'before', 'replaceWith']) { wrapInsert(Element.prototype, name, Infinity); wrapInsert(CharacterData.prototype, name, Infinity); }
  wrapInsert(Element.prototype, 'insertAdjacentElement', 2);
  // Text of a <style> changed in place.
  const inStyle = n => !!n.parentNode && n.parentNode.nodeName === 'STYLE';
  {
    const d = Object.getOwnPropertyDescriptor(CharacterData.prototype, 'data');
    if (d && d.set) Object.defineProperty(CharacterData.prototype, 'data', { ...d, set(v) { try { if (inStyle(this)) v = cssFix(String(v)); } catch {} d.set.call(this, v); } });
    for (const prop of ['nodeValue', 'textContent']) {
      const e = Object.getOwnPropertyDescriptor(Node.prototype, prop);
      if (e && e.set) Object.defineProperty(Node.prototype, prop, { ...e, set(v) { try { if (v != null && (this.nodeName === 'STYLE' || (this.nodeType === 3 && inStyle(this)))) v = cssFix(String(v)); } catch {} e.set.call(this, v); } });
    }
  }
  // Markup set as a string is first built in a document that loads nothing, fixed there, then moved in.
  const inert = document.implementation.createHTMLDocument('');
  const WORTH = /\b(?:src|href|srcset|poster|action|srcdoc|style)\s*=|url\(|<style|<iframe/i;
  const build = (ctx, html) => {
    const box = inert.createElementNS(ctx.namespaceURI || 'http://www.w3.org/1999/xhtml', ctx.localName || 'div');
    ihSet.call(box, html);
    fixTree(box);
    return box;
  };
  const ih = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML'), ihSet = ih && ih.set;
  if (ihSet) Object.defineProperty(Element.prototype, 'innerHTML', { ...ih, set(v) {
    try {
      if (this.nodeName === 'STYLE') v = cssFix(String(v));
      else if (this.localName !== 'template' && this.ownerDocument === document && WORTH.test(v)) {
        const box = build(this, String(v)), kids = [...box.childNodes];
        let frames = []; for (const k of kids) frames = frames.concat(framesIn(k));
        ihSet.call(this, '');
        for (const k of kids) this.appendChild(k);
        for (const f of frames) patchFrame(f);
        return;
      }
    } catch {}
    ihSet.call(this, v);
  } });
  const iah = Element.prototype.insertAdjacentHTML;
  if (iah && ihSet) Element.prototype.insertAdjacentHTML = function (where, html) {
    try {
      const pos = String(where).toLowerCase(), outside = pos === 'beforebegin' || pos === 'afterend', ctx = outside ? this.parentNode : this;
      if (ctx && ctx.nodeType === 1 && ctx.nodeName !== 'STYLE' && ctx.localName !== 'template' && this.ownerDocument === document && WORTH.test(html) && /^(?:beforebegin|afterbegin|beforeend|afterend)$/.test(pos)) {
        const box = build(ctx, String(html)), frag = document.createDocumentFragment();
        let frames = []; for (const k of [...box.childNodes]) { frames = frames.concat(framesIn(k)); frag.appendChild(k); }
        if (pos === 'beforebegin') ctx.insertBefore(frag, this); else if (pos === 'afterend') ctx.insertBefore(frag, this.nextSibling);
        else if (pos === 'afterbegin') this.insertBefore(frag, this.firstChild); else this.appendChild(frag);
        for (const f of frames) patchFrame(f);
        return;
      }
    } catch {}
    return iah.call(this, where, html);
  };
  wrapCtor('Audio', u => (u == null ? u : toProxy(String(u))));
  if (window.FontFace) window.FontFace = new Proxy(window.FontFace, { construct(t, args) { try { if (typeof args[1] === 'string') args[1] = cssFix(args[1]); } catch {} return Reflect.construct(t, args); } });
  // Federated sign-in built into the browser asks the provider directly, outside the page. Declined here.
  try {
    const cg = CredentialsContainer.prototype.get;
    CredentialsContainer.prototype.get = function (o) { return o && typeof o === 'object' && o.identity ? Promise.reject(new DOMException('Federated sign-in is not available here.', 'NetworkError')) : cg.apply(this, arguments); };
  } catch {}

  // ---- other windows (the page that opened this one, a pop-up, the page around a frame)
  // Every proxied page shares BYTE's address, so the browser's own check on a
  // message ("deliver only to https://site") can never pass. The page is handed a
  // stand-in for the other window that does the check on the real sites instead:
  // a message for "https://site" reaches a window showing that site and no other.
  // Sending stays in this window, so the receiver still sees who sent it. The
  // stand-in also keeps the other window inside the proxy when the page sends it
  // somewhere (a pop-up opened empty and pointed at the sign-in page afterwards).
  const rawPost = window.postMessage;
  const evOrigin = Object.getOwnPropertyDescriptor(MessageEvent.prototype, 'origin');
  const evSource = Object.getOwnPropertyDescriptor(MessageEvent.prototype, 'source');
  const originOfEvent = e => (evOrigin && evOrigin.get ? evOrigin.get.call(e) : e.origin);
  const sourceOfEvent = e => (evSource && evSource.get ? evSource.get.call(e) : e.source);
  const isWin = w => { try { return !!w && w.window === w; } catch { return false; } };
  const stand = new WeakMap();
  const bindTo = (t, cache, k, v) => {
    if (typeof v !== 'function' || 'prototype' in v) return v;       // constructors and page functions stay as they are
    let b = cache.get(k); if (!b || b.of !== v) { b = { of: v, fn: v.bind(t) }; cache.set(k, b); }
    return b.fn;
  };
  // Sending another window somewhere. A tab may not move another tab itself, so BYTE's window does it.
  const sendWin = (w, u, how) => {
    const to = toProxy(String(u)), real = realOf(to);
    try { if (UI && real && UI.go(w, real, window)) return; } catch {}
    if (how) w.location[how](to); else w.location.href = to;
  };
  const locStand = (w, l) => { const cache = new Map(); return new Proxy(l, {
    get(t, k) {
      if (k === 'assign' || k === 'replace') return u => sendWin(w, u, k);
      return bindTo(t, cache, k, Reflect.get(t, k, t));
    },
    set(t, k, v) { if (k === 'href') sendWin(w, v); else t[k] = v; return true; },
  }); };
  const winStand = w => {
    try { if (!isWin(w) || w === window || w.__byteLite) return w; void w.location.href; } catch { return w; }   // only windows this page may reach
    let p = stand.get(w); if (p) return p;
    const cache = new Map(); let loc = null;
    const post = function (msg, a, ...rest) {
      try {
        const opts = a && typeof a === 'object' && !Array.isArray(a) ? a : null;
        const to = opts ? opts.targetOrigin : a;
        if (typeof to === 'string' && /^https?:\/\//i.test(to) && new URL(to).origin !== O) {
          const theirs = realOriginOf(w);
          if (theirs && theirs !== new URL(to).origin) return;       // not for the site in that window: not delivered
          a = opts ? { ...opts, targetOrigin: O } : O;
        }
      } catch {}
      return rawPost.call(w, msg, a, ...rest);
    };
    p = new Proxy(w, {
      get(t, k) {
        if (k === 'postMessage') return post;
        if (k === 'location') return loc || (loc = locStand(t, t.location));
        return bindTo(t, cache, k, Reflect.get(t, k, t));
      },
      set(t, k, v) { if (k === 'location') sendWin(t, v); else t[k] = v; return true; },
    });
    stand.set(w, p);
    return p;
  };
  // The sender of a message is the same object the page already holds for that window: the
  // stand-in for the page that opened this one, a pop-up or the page around a frame, and the
  // window itself for a frame inside this page (pages compare it with frame.contentWindow).
  if (evSource && evSource.get) Object.defineProperty(MessageEvent.prototype, 'source', { ...evSource, get() {
    const w = evSource.get.call(this);
    try {
      if (!isWin(w) || w === window) return w;
      const known = stand.get(w); if (known) return known;
      if (w === PARENT ? !tabTop : tabTop && w === UI.openerOf(window)) return winStand(w);
    } catch {}
    return w;
  } });
  // The receiver is told the sender's real site.
  if (evOrigin && evOrigin.get) Object.defineProperty(MessageEvent.prototype, 'origin', { ...evOrigin, get() {
    const v = evOrigin.get.call(this);
    if (v !== O) return v;
    try { const src = sourceOfEvent(this); if (isWin(src)) return realOriginOf(src) || v; } catch {}
    return v;
  } });
  // A frame inside a page: the page around it.
  if (PARENT && !tabTop) try { Object.defineProperty(window, 'parent', { get: () => winStand(PARENT), set() {}, configurable: true }); } catch {}
  // Where the visitor came from, as the site would see it.
  try {
    const rd = Object.getOwnPropertyDescriptor(Document.prototype, 'referrer');
    if (rd && rd.get) Object.defineProperty(Document.prototype, 'referrer', { ...rd, get() {
      const v = rd.get.call(this);
      try {
        if (v && new URL(v).origin === O) {
          const r = realOf(v); if (r) return r;
          return (tabTop && this === document && UI.cameFrom(window)) || '';      // sent here by BYTE for another page
        }
      } catch {}
      return v;
    } });
  } catch {}

  // ---- navigation
  const inFrame = !!PARENT;
  const tell = msg => { if (inFrame) try { rawPost.call(PARENT, { __px: 1, ...msg }, O); } catch {} };
  const report = () => tell({ type: 'nav', url: realOf(location.href), title: document.title });

  for (const fn of ['pushState', 'replaceState']) {
    const orig = history[fn];
    history[fn] = function (state, title, url) {
      if (url != null) { try { url = toProxy(String(url)); } catch {} }
      const r = orig.call(this, state, title, url);
      report();
      return r;
    };
  }
  // New windows become BYTE tabs. The page gets the new tab's window back, and the
  // new page gets `opener`, as with a real pop-up: sign-in windows need both.
  const open = window.open;
  const ownTarget = name => { name = String(name || '').toLowerCase(); return name === '_self' || name === '_top' || name === '_parent' || (!!name && name !== '_blank' && name === window.name); };
  window.open = function (u, target, features, ...rest) {
    const blank = u == null || String(u) === '' || /^\s*about:blank\s*$/i.test(String(u));
    if (inFrame && ownTarget(target)) {
      // "Open in this window" is a plain navigation (a frame must not replace BYTE itself).
      if (!blank) { const to = toProxy(String(u)); if (String(target).toLowerCase() === '_self' || tabTop) location.href = to; else try { TABWIN.location.href = to; } catch { location.href = to; } }
      return window;
    }
    if (!inFrame) return open.call(this, blank ? u : toProxy(String(u)), target, features, ...rest);
    const real = blank ? '' : realOf(toProxy(String(u))) || String(u);
    if (real && !/^https?:/i.test(real)) return null;
    const noOpener = /(^|,)\s*(noopener|noreferrer)\s*(=|,|$)/i.test(String(features || ''));
    if (UI) {
      // As in a browser: only in answer to something the person did.
      if (navigator.userActivation && !navigator.userActivation.isActive) return null;
      let w = null;
      try { w = UI.open(TABWIN, real, noOpener); } catch {}
      if (!w) return null;
      // An empty window the page fills in later starts with this script too.
      if (!real) try { if (!w.__pxInit) w.eval(SRC); } catch {}
      return noOpener ? null : winStand(w);
    }
    if (real) tell({ type: 'open', url: real });
    return null;
  };
  if (tabTop) {
    // A tab that a page opened knows who opened it and can be closed by its page.
    try {
      let gone = false;
      Object.defineProperty(window, 'opener', { configurable: true, enumerable: true,
        get() { try { return gone ? null : winStand(UI.openerOf(window)); } catch { return null; } },
        set(v) { if (v === null) gone = true; } });
    } catch {}
    try { const close = window.close; window.close = function () { try { if (UI.byScript(window)) return UI.close(window); } catch {} return close.call(window); }; } catch {}
  }
  addEventListener('click', safe(e => {
    const a = e.target.closest && e.target.closest('a[href],area[href]');
    if (!a) return;
    const t = (a.getAttribute('target') || '').toLowerCase();
    if (t === '_top' || t === '_parent') a.setAttribute('target', '_self');
    const real = realOf(a.href);
    if (inFrame && real && (t === '_blank' || e.ctrlKey || e.metaKey || e.button === 1)) { e.preventDefault(); tell({ type: 'open', url: real }); }
  }), true);
  addEventListener('auxclick', safe(e => {
    const a = e.button === 1 && e.target.closest && e.target.closest('a[href]');
    const real = a && realOf(a.href);
    if (inFrame && real) { e.preventDefault(); tell({ type: 'open', url: real }); }
  }), true);
  addEventListener('submit', safe(e => {
    const f = e.target, t = (f.getAttribute('target') || '').toLowerCase();
    if (t === '_top' || t === '_parent' || t === '_blank') f.setAttribute('target', '_self');
  }), true);

  // Script-driven jumps (location.href = "https://...") would leave the proxy; catch them here.
  if (window.navigation && navigation.addEventListener) navigation.addEventListener('navigate', safe(e => {
    if (e.hashChange || e.downloadRequest != null || e.formData || !e.cancelable) return;
    const d = new URL(e.destination.url);
    let fix = null;
    if (d.origin !== O) { if (d.protocol === 'http:' || d.protocol === 'https:') fix = O + P + d.href; }
    else if (!ours(d.pathname) && d.pathname !== '/') fix = toProxy(d.pathname + d.search + d.hash);
    if (fix && fix !== e.destination.url) { e.preventDefault(); location.href = fix; }
  }));

  // ---- cookies: the server keeps them; this is the page's view of the non-HttpOnly ones
  const jar = new Map();
  for (const part of String((window.__pxc && window.__pxc.c) || '').split('; ')) {
    const i = part.indexOf('='); if (i > 0) jar.set(part.slice(0, i), part.slice(i + 1));
  }
  try {
    Object.defineProperty(document, 'cookie', {
      configurable: true,
      get: () => [...jar].map(([k, v]) => k + '=' + v).join('; '),
      set(v) {
        const s = String(v), first = s.split(';')[0], i = first.indexOf('=');
        if (i < 1) return;
        const name = first.slice(0, i).trim(), value = first.slice(i + 1).trim();
        const age = /;\s*max-age\s*=\s*(-?\d+)/i.exec(s), exp = /;\s*expires\s*=\s*([^;]+)/i.exec(s);
        const gone = age ? +age[1] <= 0 : exp ? Date.parse(exp[1]) <= Date.now() : false;
        if (gone) jar.delete(name); else jar.set(name, value);
        const real = realOf(location.href);
        if (real && beacon) beacon('/__px/cookie', new Blob([JSON.stringify({ url: real, cookie: s })], { type: 'text/plain' }));
      },
    });
  } catch {}

  // Frames inside the page report to the page; pass their "open in new tab" upward.
  addEventListener('message', e => {
    if (originOfEvent(e) === O && e.data && e.data.__px === 1 && e.data.type === 'open' && sourceOfEvent(e) !== window) tell(e.data);
  });

  // ---- keep the browser UI in step
  addEventListener('DOMContentLoaded', report);
  addEventListener('load', report);
  addEventListener('hashchange', report);
  addEventListener('popstate', report);
  addEventListener('DOMContentLoaded', safe(() => {
    const t = document.querySelector('title');
    if (t) new MutationObserver(report).observe(t, { childList: true, characterData: true, subtree: true });
  }));
  addEventListener('beforeunload', () => tell({ type: 'loading' }));
  // Browser-style shortcuts (Ctrl or Cmd + T, W, L, R, Shift+T, and Ctrl+Tab) pressed while this page has
  // the keyboard are handed to BYTE's window, unless the page used the key itself (a game, a web app).
  if (tabTop) addEventListener('keydown', e => {
    // Alt+H hides BYTE (black screen), from a website too, unless a text box has the keyboard.
    if (e.isTrusted && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.code === 'KeyH' && !(e.target && e.target.closest && e.target.closest('input, textarea, select, [contenteditable]'))) {
      e.preventDefault(); return tell({ type: 'key', key: e.key, code: e.code, ctrlKey: false, metaKey: false, altKey: true, shiftKey: false });
    }
    if (!e.isTrusted || e.altKey || !(e.ctrlKey || e.metaKey)) return;
    const k = /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : String(e.key).toLowerCase();
    if (!['t', 'w', 'l', 'r', 'tab'].includes(k) || (k !== 't' && k !== 'tab' && e.shiftKey)) return;
    const mac = /Mac|iPhone|iPad/.test(navigator.platform || '');
    if (k === 'tab' ? !e.ctrlKey : mac ? !e.metaKey : !e.ctrlKey) return;
    // This listener runs before the page's own. Stop the outer browser's action now (it would reload or
    // leave all of BYTE), see whether the page then claims the key, and tell BYTE only if it did not.
    let used = false;
    const stop = e.preventDefault, msg = { type: 'key', key: e.key, code: e.code, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: false, shiftKey: e.shiftKey };
    try { e.preventDefault = function () { used = true; }; } catch {}
    stop.call(e);
    setTimeout(() => { if (!used) tell(msg); }, 0);
  });
})();
