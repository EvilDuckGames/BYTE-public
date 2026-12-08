'use strict';
// BYTE: a web proxy with its own browser UI.
//   node server.js            -> http://127.0.0.1:8900
// Env: PORT, HOST, PROXY_PASSWORD (required before binding anything but
// localhost), ALLOW_PRIVATE=1 (tests only: lets the proxy reach LAN/loopback).
// Games: GAMES_PORT (default PORT+2, game files on their own origin; 0 = off),
// ADMIN_PORT (default PORT+1, owner dashboard; 0 = off), ADMIN_HOST (default
// 127.0.0.1), GAMES_ORIGIN / ADMIN_ORIGIN (public addresses when behind a
// reverse proxy), BYTE_DATA (where uploads live, default ./data).
const http = require('http');
const https = require('https');
const net = require('net');
const tls = require('tls');
const dns = require('dns');
const zlib = require('zlib');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const PORT = +(process.env.PORT || 8900);
const HOST = process.env.HOST || '127.0.0.1';
const PASSWORD = process.env.PROXY_PASSWORD || '';
const portEnv = (v, d) => (v === undefined || v === '' ? d : Math.max(0, +v || 0));
const GAMES_PORT = portEnv(process.env.GAMES_PORT, PORT + 2);
const ADMIN_PORT = portEnv(process.env.ADMIN_PORT, PORT + 1);
const ADMIN_HOST = process.env.ADMIN_HOST || '127.0.0.1';
const GAMES_HOST = process.env.GAMES_HOST || HOST;      // set with ADMIN_HOST=0.0.0.0 so previews load on other devices
const originEnv = v => { try { return v ? new URL(v).origin : null; } catch { return null; } };
const GAMES_ORIGIN = originEnv(process.env.GAMES_ORIGIN), ADMIN_ORIGIN = originEnv(process.env.ADMIN_ORIGIN);
// Where the dashboard frames previews from when it is opened through ADMIN_ORIGIN
// (an https front such as Tailscale Serve): must be https too, or browsers block it.
const ADMIN_GAMES_ORIGIN = originEnv(process.env.ADMIN_GAMES_ORIGIN);
// When the landing page lives on another site (for example https://example.com/apps/), "/" and "/apps" here go to it.
const LANDING_URL = /^https:\/\/[^\s]+$/.test(process.env.LANDING_URL || '') ? process.env.LANDING_URL : '';
const ALLOW_PRIVATE = process.env.ALLOW_PRIVATE === '1';
const P = '/p/';
const MAX_REWRITE = 25 * 1024 * 1024;
const MAX_HEADERS = 512 * 1024;
const UA = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36';

// ------------------------------------------------------------- full engine
// Scramjet runs in the visitor's browser (service worker + rewriter). The server
// only hands out its files and carries the traffic over the /wisp/ WebSocket, so
// every byte still leaves from this machine. Optional: without the packages the
// built-in /p/ engine keeps working.
let wisp = null;
const ENGINE = {};
try {
  ENGINE['/scram/'] = require('@mercuryworkshop/scramjet/path').scramjetPath;
  ENGINE['/sjc/'] = require('@mercuryworkshop/scramjet-controller/path').controllerPath;
  // The transports are only handed to the browser, never run here: find their folders without loading them.
  ENGINE['/epoxy/'] = path.dirname(require.resolve('@mercuryworkshop/epoxy-transport'));
  ENGINE['/libcurl/'] = path.dirname(require.resolve('@mercuryworkshop/libcurl-transport'));
  wisp = require('@mercuryworkshop/wisp-js/server').server;
  // Same rule as the built-in engine: never a way into this machine or its network.
  wisp.options.allow_private_ips = ALLOW_PRIVATE;
  wisp.options.allow_loopback_ips = ALLOW_PRIVATE;
  wisp.options.hostname_blacklist = ALLOW_PRIVATE ? null : [/(^|\.)(localhost|local|internal|lan|home\.arpa)$/i];
  try { require('@mercuryworkshop/wisp-js/server').logging.set_level(require('@mercuryworkshop/wisp-js/server').logging[process.env.PROXY_DEBUG ? 'DEBUG' : 'ERROR']); } catch {}
} catch (e) { wisp = null; }
const MIME = { '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.cjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm', '.map': 'application/json', '.json': 'application/json' };

// ------------------------------------------------------------ target safety
// The proxy must never be a way into the server's own network.
const blocked = new net.BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['224.0.0.0', 4], ['240.0.0.0', 4]]) blocked.addSubnet(a, n, 'ipv4');
for (const [a, n] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
  ['64:ff9b::', 96]]) blocked.addSubnet(a, n, 'ipv6');

function isBlockedIp(ip) {
  const fam = net.isIP(ip);
  if (!fam) return true;
  if (fam === 4) return blocked.check(ip, 'ipv4');
  // IPv4 written inside IPv6 (::ffff:127.0.0.1 or ::ffff:7f00:1) is judged as IPv4.
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (m) return blocked.check(m[1], 'ipv4');
  const h = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i.exec(ip);
  if (h) {
    const hi = parseInt(h[1], 16), lo = parseInt(h[2], 16);
    return blocked.check([hi >> 8, hi & 255, lo >> 8, lo & 255].join('.'), 'ipv4');
  }
  return blocked.check(ip, 'ipv6');
}

// Checked at connect time, on the address actually used, so a hostname that
// resolves to a private address (or changes between lookups) is refused.
function safeLookup(hostname, options, cb) {
  if (typeof options === 'function') { cb = options; options = {}; }
  dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return cb(err);
    const ok = ALLOW_PRIVATE ? addrs : addrs.filter(a => !isBlockedIp(a.address));
    if (!ok.length) return cb(Object.assign(new Error('That address is not allowed'), { code: 'EBLOCKED' }));
    if (options.all) cb(null, ok); else cb(null, ok[0].address, ok[0].family);
  });
}

function checkTarget(u) {
  if (!/^(https?|wss?):$/.test(u.protocol)) throw httpError(400, 'Only http and https pages can be opened');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host) throw httpError(400, 'Missing host');
  if (!ALLOW_PRIVATE && (net.isIP(host) ? isBlockedIp(host) : /(^|\.)(localhost|local|internal|lan|home\.arpa)$/i.test(host)))
    throw httpError(403, 'That address is not allowed');
}

function httpError(status, message) { return Object.assign(new Error(message), { status }); }

// ------------------------------------------------------------------ cookies
// Cookies live on the server, per visitor, keyed by the real site. The browser
// never stores them, so one site cannot read another's through the shared origin.
class Jar {
  constructor() { this.items = []; }
  set(line, url, fromScript) {
    const parts = String(line).split(';');
    const first = parts.shift();
    const eq = first.indexOf('=');
    if (eq < 1) return;
    const c = { name: first.slice(0, eq).trim(), value: first.slice(eq + 1).trim(), domain: url.hostname,
      hostOnly: true, path: url.pathname.replace(/\/[^/]*$/, '') || '/', expires: 0, secure: false, httpOnly: false };
    for (const p of parts) {
      const i = p.indexOf('=');
      const k = (i < 0 ? p : p.slice(0, i)).trim().toLowerCase();
      const v = i < 0 ? '' : p.slice(i + 1).trim();
      if (k === 'domain' && v) {
        const d = v.replace(/^\./, '').toLowerCase();
        if (url.hostname !== d && !url.hostname.endsWith('.' + d)) return;
        c.domain = d; c.hostOnly = false;
      } else if (k === 'path' && v.startsWith('/')) c.path = v;
      else if (k === 'max-age' && /^-?\d+$/.test(v)) c.expires = Date.now() + Number(v) * 1000 || 1;
      else if (k === 'expires' && !c.expires) { const t = Date.parse(v); if (!isNaN(t)) c.expires = t || 1; }
      else if (k === 'secure') c.secure = true;
      else if (k === 'httponly' && !fromScript) c.httpOnly = true;
    }
    const same = x => x.name === c.name && x.domain === c.domain && x.path === c.path;
    if (fromScript && this.items.some(x => same(x) && x.httpOnly)) return;
    this.items = this.items.filter(x => !same(x));
    if (!c.expires || c.expires > Date.now()) this.items.push(c);
    if (this.items.length > 3000) this.items.splice(0, this.items.length - 3000);
  }
  get(url, forScript) {
    const now = Date.now(), host = url.hostname, secure = /^(https|wss):$/.test(url.protocol);
    this.items = this.items.filter(c => !c.expires || c.expires > now);
    return this.items.filter(c =>
      (c.hostOnly ? host === c.domain : host === c.domain || host.endsWith('.' + c.domain)) &&
      (url.pathname === c.path || url.pathname.startsWith(c.path.endsWith('/') ? c.path : c.path + '/') || c.path === '/') &&
      (!c.secure || secure) && !(forScript && c.httpOnly))
      .sort((a, b) => b.path.length - a.path.length)
      .map(c => c.name + '=' + c.value).join('; ');
  }
}

const sessions = new Map();
const SESSION_IDLE = 24 * 3600 * 1000;
function getSession(req, res) {
  // Two names: pxsid (the ordinary one) and pxsidp (the one used inside a page on another site, see below).
  const m = /(?:^|;\s*)pxsidp?=([a-f0-9]{48})/.exec(req.headers.cookie || '');
  let s = m && sessions.get(m[1]);
  if (!s) {
    const id = crypto.randomBytes(24).toString('hex');
    s = { id, jar: new Jar(), authed: !PASSWORD, last: 0, hits: 0 };
    sessions.set(id, s);
    // Shown inside a page on another site (the unpkg launcher)? A normal cookie is not sent back there, so
    // every request would start a new session. A "partitioned" cookie is: it exists only inside that one
    // embedding site, so other sites cannot use it to act as the visitor.
    // Only a frame counts: someone arriving by a link from another site is also "cross-site" and gets the ordinary cookie.
    // A partitioned cookie whose session has ended (restart, a day unused) is replaced by another partitioned one:
    // requests from inside the frame are same-origin, and the ordinary cookie would be refused there.
    const embedded = (req.headers['sec-fetch-site'] === 'cross-site' && ['iframe', 'frame'].includes(req.headers['sec-fetch-dest'])) || /(?:^|;\s*)pxsidp=/.test(req.headers.cookie || '');
    if (res) res.setHeader('Set-Cookie', `${embedded ? 'pxsidp' : 'pxsid'}=${id}; Path=/; HttpOnly; ${embedded ? 'SameSite=None; Secure; Partitioned' : 'SameSite=Lax'}; Max-Age=2592000`);
  }
  s.last = Date.now(); s.hits++;
  return s;
}
// Visitors that never came back with their cookie (bots, one-off fetches) are
// dropped after ten minutes; everyone else after a day idle. Hard cap on top.
function pruneSessions() {
  const now = Date.now();
  for (const [id, s] of sessions) if (s.last < now - SESSION_IDLE || (s.hits <= 1 && s.last < now - 600000)) sessions.delete(id);
  if (sessions.size > 20000) { const old = [...sessions.values()].sort((a, b) => a.last - b.last); for (const s of old.slice(0, sessions.size - 15000)) sessions.delete(s.id); }
  for (const [ip, t] of tries) if (!t.some(x => now - x < 300000)) tries.delete(ip);
}
setInterval(pruneSessions, 300000).unref();

// ------------------------------------------------------------ URL rewriting
const SKIP = /^(?:data|javascript|mailto|tel|blob|about|sms|magnet|view-source):|^#/i;

function px(u, base) {
  if (u == null) return u;
  const t = u.trim();
  if (!t || SKIP.test(t)) return u;
  let a;
  try { a = new URL(t, base); } catch { return u; }
  if (a.protocol !== 'http:' && a.protocol !== 'https:') return u;
  return P + a.href;
}

// "/p/https://site/path?x" -> URL. Tolerates a collapsed "https:/" and an encoded target.
function parseTarget(reqUrl, prefix = P) {
  let rest = reqUrl.slice(prefix.length);
  if (/^https?%3A/i.test(rest)) { try { rest = decodeURIComponent(rest); } catch { throw httpError(400, 'That is not a valid address'); } }
  rest = rest.replace(/^(https?|wss?):\/+/i, '$1://');
  if (!/^(https?|wss?):\/\//i.test(rest)) {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(rest)) throw httpError(400, 'Only http and https pages can be opened');
    rest = 'https://' + rest;
  }
  let u;
  try { u = new URL(rest); } catch { throw httpError(400, 'That is not a valid address'); }
  checkTarget(u);
  return u;
}

function realFromProxyUrl(href) {
  if (!href) return null;
  try {
    const u = new URL(href, 'http://x');
    if (!u.pathname.startsWith(P)) return null;
    return parseTarget(u.pathname + u.search);
  } catch { return null; }
}

const ENT = { amp: '&', quot: '"', apos: "'", lt: '<', gt: '>' };
const unescapeAttr = s => s.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(amp|quot|apos|lt|gt));/gi,
  (m, d, h, n) => d ? String.fromCodePoint(+d) : h ? String.fromCodePoint(parseInt(h, 16)) : ENT[n.toLowerCase()]);
const escapeAttr = s => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');

function rewriteCss(css, base) {
  return css
    .replace(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)"'\s]+))\s*\)/gi,
      (m, a, b, c) => 'url("' + px(a ?? b ?? c, base).replace(/"/g, '%22') + '")')
    .replace(/@import\s+(?:"([^"]+)"|'([^']+)')/gi, (m, a, b) => '@import "' + px(a ?? b, base) + '"');
}

// Module imports are fetched by the browser itself, so absolute ones are rewritten in the source.
function rewriteJs(js, base) {
  if (!js.includes('import') && !js.includes('from')) return js;
  return js.replace(/(\bfrom\s*|\bimport\s*\(?\s*)(["'])((?:https?:)?\/\/[^"'\s\\]+)\2/g, (m, a, q, u) => a + q + px(u, base) + q);
}

function rewriteImportMap(text, base) {
  try {
    const map = JSON.parse(text);
    const fix = o => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k, typeof v === 'string' ? px(v, base) : v]));
    if (map.imports) map.imports = fix(map.imports);
    if (map.scopes) map.scopes = Object.fromEntries(Object.entries(map.scopes).map(([k, v]) => [px(k, base), fix(v)]));
    return JSON.stringify(map).replace(/</g, '\\u003c');
  } catch { return text; }
}

function rewriteSrcset(v, base) {
  return v.split(',').map(part => {
    const t = part.trim();
    if (!t) return part;
    const i = t.search(/\s/);
    return i < 0 ? px(t, base) : px(t.slice(0, i), base) + t.slice(i);
  }).join(', ');
}

const URL_ATTRS = new Set(['href', 'src', 'action', 'poster', 'formaction', 'background', 'xlink:href', 'manifest']);
const ATTR = /([^\s"'=<>\/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;

function rewriteAttrs(tag, attrs, base) {
  return attrs.replace(ATTR, (m, name, dq, sq, bare) => {
    const n = name.toLowerCase();
    const raw = dq ?? sq ?? bare;
    if (n === 'integrity' || n === 'nonce') return '';
    if (raw === undefined) return m;
    let v = unescapeAttr(raw);
    if (URL_ATTRS.has(n) || (n === 'data' && tag === 'object')) v = px(v, base);
    else if (n === 'srcset' || n === 'imagesrcset') v = rewriteSrcset(v, base);
    else if (n === 'style') v = rewriteCss(v, base);
    else if (n === 'target' && /^_(top|parent)$/i.test(v)) v = '_self';
    else return m;
    return name + '="' + escapeAttr(v) + '"';
  });
}

const attrValue = (attrs, name) => {
  const m = new RegExp('(?:^|\\s)' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s"\'>]+))', 'i').exec(attrs);
  return m ? unescapeAttr(m[1] ?? m[2] ?? m[3]) : null;
};

const TOKEN = /<!--[\s\S]*?-->|<(script|style)\b((?:"[^"]*"|'[^']*'|[^>"'])*)>([\s\S]*?)<\/\1\s*>|<([a-zA-Z][^\s>\/]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>/gi;

function rewriteHtml(html, pageUrl, inject) {
  let base = pageUrl, injected = false;
  const out = html.replace(TOKEN, (m, block, battrs, body, tag, attrs) => {
    if (block) {
      const b = block.toLowerCase();
      let inner = b === 'style' ? rewriteCss(body, base) : body;
      if (b === 'script' && /^importmap$/i.test(attrValue(battrs, 'type') || '')) inner = rewriteImportMap(body, base);
      const head = `<${block}${rewriteAttrs(b, battrs, base)}>`;
      const pre = injected ? '' : (injected = true, inject);      // a script before <head>
      return pre + head + inner + `</${block}>`;
    }
    if (!tag) return m;
    const t = tag.toLowerCase();
    if (t === 'meta') {
      const he = (attrValue(attrs, 'http-equiv') || '').toLowerCase();
      const nm = (attrValue(attrs, 'name') || '').toLowerCase();
      if (he === 'content-security-policy' || he === 'content-security-policy-report-only' || nm === 'referrer') return '';
      if (he === 'refresh') {
        const c = attrValue(attrs, 'content') || '';
        const r = /^(\s*[\d.]+\s*[;,]?\s*)(?:url\s*=\s*)?['"]?([^'"]*)['"]?\s*$/i.exec(c);
        if (r && r[2]) return `<meta http-equiv="refresh" content="${escapeAttr(r[1].replace(/[;,]?\s*$/, '') + '; url=' + px(r[2], base))}">`;
      }
      return m;
    }
    if (t === 'base') {
      const h = attrValue(attrs, 'href');
      if (h) { try { base = new URL(h, base).href; } catch {} }
    }
    let res = `<${tag}${rewriteAttrs(t, attrs, base)}>`;
    if (!injected && (t === 'head' || t === 'body')) { injected = true; res += inject; }
    return res;
  });
  if (injected) return out;
  const dt = /^\s*<!doctype[^>]*>/i.exec(out);          // keep the doctype first, or the page drops to quirks mode
  return dt ? dt[0] + inject + out.slice(dt[0].length) : inject + out;
}

// ------------------------------------------------- BYTE's address in requests
// A page shown through /p/ runs on BYTE's address, and a script cannot be given
// another one: location.origin is BYTE's. Sites build addresses from it and send
// them to servers ("come back to <my address>/callback" in a sign-in request is
// the common case), and the server on the other end refuses an address it has
// never heard of. Before a request leaves, BYTE's address in its query or body
// is put back to what the page would have sent on its real site:
//   <byte>/p/https://site/path  ->  https://site/path
//   <byte>/path                 ->  <the page's own site>/path
// Nothing is made up: the result is the page's real address, in the same encoding.
const reEsc = s => s.replace(/[.*+?^${}()|[\]\\\/-]/g, '\\$&');
const encAlt = s => s.replace(/[^A-Za-z0-9]/g, c => '(?:' + reEsc(c) + '|%(?:25)?' + c.charCodeAt(0).toString(16).padStart(2, '0') + ')');
const unproxyRe = new Map();
function unproxy(text, byteOrigin, pageOrigin) {
  if (!text || !byteOrigin || !pageOrigin || byteOrigin === pageOrigin) return text;
  let re = unproxyRe.get(byteOrigin);
  if (!re) {
    if (unproxyRe.size > 50) unproxyRe.clear();
    re = new RegExp(encAlt(byteOrigin) + '(?![A-Za-z0-9.-])(?!(?::|%(?:25)?3a)\\d)(' + encAlt(P) + '(?=https?(?::|%(?:25)?3a)))?', 'gi');
    unproxyRe.set(byteOrigin, re);
  }
  return text.replace(re, (m, viaP) => {
    if (viaP) return '';                                     // the real address follows as it is
    return /%25/i.test(m) ? encodeURIComponent(encodeURIComponent(pageOrigin)) : m.includes('%') ? encodeURIComponent(pageOrigin) : pageOrigin;
  });
}
// Where BYTE itself is, as the visitor's browser sees it (taken from the page that made the request).
function byteOriginOf(req) {
  try { const u = new URL(req.headers.referer); return u.pathname.startsWith(P) ? u.origin : null; } catch { return null; }
}
const BODY_TEXT = /json|x-www-form-urlencoded|text\/plain|xml|graphql/i;
const MAX_BODY_FIX = 2 * 1024 * 1024;

// ------------------------------------------------------------ upstream fetch
const DROP_REQ = new Set(['host', 'cookie', 'referer', 'origin', 'accept-encoding', 'connection', 'keep-alive',
  'proxy-connection', 'transfer-encoding', 'upgrade', 'te', 'trailer', 'forwarded', 'x-forwarded-for',
  'x-forwarded-host', 'x-forwarded-proto', 'x-real-ip', 'via', 'sec-fetch-site', 'sec-fetch-mode',
  'sec-fetch-dest', 'sec-fetch-user', 'upgrade-insecure-requests', 'content-length']);
const DROP_RES = new Set(['content-security-policy', 'content-security-policy-report-only', 'x-frame-options',
  'strict-transport-security', 'set-cookie', 'cross-origin-opener-policy', 'cross-origin-embedder-policy',
  'cross-origin-resource-policy', 'report-to', 'nel', 'alt-svc', 'link', 'referrer-policy', 'connection',
  'keep-alive', 'transfer-encoding', 'public-key-pins', 'expect-ct', 'origin-agent-cluster', 'clear-site-data']);

// Unpacked size is capped too: a few hundred kilobytes of packed zeros would otherwise fill the memory.
const CAP = { maxOutputLength: 3 * MAX_REWRITE };
function decode(buf, enc) {
  for (const e of String(enc || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean).reverse()) {
    if (e === 'gzip' || e === 'x-gzip') buf = zlib.gunzipSync(buf, CAP);
    else if (e === 'br') buf = zlib.brotliDecompressSync(buf, CAP);
    else if (e === 'deflate') { try { buf = zlib.inflateSync(buf, CAP); } catch { buf = zlib.inflateRawSync(buf, CAP); } }
    else if (e === 'zstd' && zlib.zstdDecompressSync) buf = zlib.zstdDecompressSync(buf, CAP);
    else if (e !== 'identity') throw new Error('Unsupported encoding ' + e);
  }
  return buf;
}

function toText(buf, contentType) {
  let cs = (/charset\s*=\s*["']?([\w-]+)/i.exec(contentType || '') || [])[1];
  if (!cs) cs = (/<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(buf.subarray(0, 4096).toString('latin1')) || [])[1];
  try { return new TextDecoder(cs || 'utf-8').decode(buf); } catch { return buf.toString('utf8'); }
}

function proxyRequest(req, res, sess, target) {
  const lib = target.protocol === 'https:' ? https : http;
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) if (!DROP_REQ.has(k)) headers[k] = v;
  if (!headers['user-agent']) headers['user-agent'] = UA;
  headers['accept-encoding'] = zlib.zstdDecompressSync ? 'gzip, deflate, br, zstd' : 'gzip, deflate, br';
  let ref = realFromProxyUrl(req.headers.referer);
  let byteOrigin = ref && byteOriginOf(req);
  // A tab that BYTE's own window sent here for a page (a pop-up): that page is where the visitor came from.
  const hint = !ref && sess.cameFrom && sess.cameFrom.get(target.href);
  if (hint) {
    sess.cameFrom.delete(target.href);
    if (Date.now() - hint.at < 60000) { ref = new URL(hint.ref); try { byteOrigin = new URL(req.headers.referer).origin; } catch {} }
  }
  if (byteOrigin && target.search.length > 8) {
    const fixed = unproxy(target.search, byteOrigin, ref.origin);
    if (fixed !== target.search) {
      try { const t = new URL(target.origin + target.pathname + fixed); checkTarget(t); target = t; } catch {}
      if (process.env.PROXY_DEBUG) console.error('address restored in query', target.host + target.pathname);
    }
  }
  if (ref) headers.referer = ref.href;
  if (req.headers.origin) headers.origin = (ref || target).origin;
  const cookie = sess.jar.get(target);
  if (cookie) headers.cookie = cookie;
  if (req.headers['content-length']) headers['content-length'] = req.headers['content-length'];

  // Big sites send far more header data than Node's 16 KB default allows
  // (YouTube's cookies and policies alone come close), so allow plenty.
  const up = lib.request(target, { method: req.method, headers, lookup: safeLookup, timeout: 30000, maxHeaderSize: MAX_HEADERS }, ur => {
    for (const line of ur.headers['set-cookie'] || []) sess.jar.set(line, target);
    const out = {};
    for (const [k, v] of Object.entries(ur.headers)) if (!DROP_RES.has(k)) out[k] = v;
    out['referrer-policy'] = 'same-origin';       // keeps the proxy address away from real sites
    out['x-robots-tag'] = 'noindex';
    if (out.location) out.location = px(out.location, target.href);
    if (out.refresh) out.refresh = out.refresh.replace(/(url\s*=\s*)(.+)$/i, (m, a, b) => a + px(b.trim(), target.href));

    const type = String(ur.headers['content-type'] || '').toLowerCase();
    const isHtml = /text\/html|application\/xhtml/.test(type);
    const isCss = /text\/css/.test(type);
    const isJs = /javascript|ecmascript/.test(type);
    const hasBody = req.method !== 'HEAD' && ![204, 206, 304].includes(ur.statusCode) && ur.statusCode >= 200;
    if (!hasBody || (!isHtml && !isCss && !isJs)) {
      res.writeHead(ur.statusCode, out);
      ur.on('close', () => { if (!ur.complete) res.destroy(); });     // the site hung up half way: do not leave the browser waiting
      return ur.pipe(res);
    }
    const chunks = []; let size = 0;
    ur.on('data', c => {
      size += c.length;
      if (size > MAX_REWRITE) { ur.destroy(); return fail(req, res, httpError(502, 'That page is too large')); }
      chunks.push(c);
    });
    ur.on('error', e => fail(req, res, e));
    ur.on('end', () => {
      if (res.headersSent) return;
      try {
        const text = toText(decode(Buffer.concat(chunks), ur.headers['content-encoding']), type);
        let body;
        if (isHtml) {
          const cfg = JSON.stringify({ c: sess.jar.get(target, true) }).replace(/</g, '\\u003c');
          body = rewriteHtml(text, target.href, `<script>window.__pxc=${cfg}</script><script src="/__px/client.js"></script>`);
          out['content-type'] = 'text/html; charset=utf-8';
        } else if (isCss) {
          body = rewriteCss(text, target.href);
          out['content-type'] = 'text/css; charset=utf-8';
        } else {
          body = rewriteJs(text, target.href);
          out['content-type'] = 'text/javascript; charset=utf-8';
        }
        const buf = Buffer.from(body, 'utf8');
        delete out['content-encoding']; delete out['content-range']; delete out.etag; delete out['accept-ranges'];
        out['content-length'] = buf.length;
        res.writeHead(ur.statusCode, out);
        res.end(buf);
      } catch (e) { fail(req, res, e); }
    });
  });
  up.on('timeout', () => up.destroy(Object.assign(new Error('The site took too long to answer'), { status: 504 })));
  up.on('error', e => fail(req, res, e));
  req.on('aborted', () => up.destroy());
  res.on('close', () => { if (!res.writableFinished) up.destroy(); });   // tab closed or page left mid-download
  // A small text body (form, JSON) is read first so BYTE's address in it can be put back; anything else streams.
  const len = +req.headers['content-length'];
  if (byteOrigin && len > 0 && len <= MAX_BODY_FIX && BODY_TEXT.test(req.headers['content-type'] || '') && !req.headers['content-encoding']) {
    const parts = [];
    req.on('data', c => parts.push(c));
    req.on('end', () => {
      let body = Buffer.concat(parts);
      const text = body.toString('utf8');
      if (Buffer.byteLength(text) === body.length) {          // only when it really was text
        const fixed = unproxy(text, byteOrigin, ref.origin);
        if (fixed !== text) { body = Buffer.from(fixed, 'utf8'); if (process.env.PROXY_DEBUG) console.error('address restored in body', target.host + target.pathname); }
      }
      up.setHeader('content-length', body.length);
      up.end(body);
    });
    req.on('error', () => up.destroy());
  } else req.pipe(up);
}

// One file fetched as it is for the full engine (see the '/scramjet/' route): no cookies, nothing rewritten.
function passThrough(req, res, url, hops = 0) {
  const end = status => { if (!res.headersSent) res.writeHead(status, { 'cache-control': 'no-store' }); res.end(); };
  let target;
  try {
    const m = /^\/scramjet\/[a-z0-9]+\/[a-z0-9]+\/([^?#]+)/i.exec(url);
    target = new URL(decodeURIComponent(m[1]));
    if (!/^https?:$/.test(target.protocol)) throw new Error('scheme');
    checkTarget(target);
  } catch { return end(404); }
  const headers = { 'user-agent': req.headers['user-agent'] || UA, accept: req.headers.accept || '*/*', 'accept-language': req.headers['accept-language'] || 'en-US,en;q=0.9', 'accept-encoding': 'identity' };
  if (req.headers.range) headers.range = req.headers.range;
  const up = (target.protocol === 'https:' ? https : http).request(target, { method: req.method, headers, lookup: safeLookup, timeout: 30000, maxHeaderSize: MAX_HEADERS }, ur => {
    if (ur.statusCode >= 300 && ur.statusCode < 400 && ur.headers.location) {
      ur.resume();
      if (hops >= 5) return end(502);
      let next; try { next = new URL(ur.headers.location, target).href; } catch { return end(502); }
      return passThrough(req, res, url.replace(/^(\/scramjet\/[a-z0-9]+\/[a-z0-9]+\/).*/i, (all, pre) => pre + encodeURIComponent(next)), hops + 1);
    }
    const out = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex' };
    for (const k of ['content-type', 'content-length', 'content-range', 'accept-ranges', 'last-modified']) if (ur.headers[k]) out[k] = ur.headers[k];
    if (/text\/html|xhtml/i.test(out['content-type'] || '')) { ur.destroy(); return end(415); }      // a page is never shown from here
    res.writeHead(ur.statusCode, out);
    ur.on('close', () => { if (!ur.complete) res.destroy(); });
    ur.pipe(res);
  });
  up.on('timeout', () => up.destroy());
  up.on('error', () => (res.headersSent ? res.destroy() : end(502)));
  res.on('close', () => { if (!res.writableFinished) up.destroy(); });
  up.end();
}

const FRIENDLY = { ENOTFOUND: 'That site could not be found', EBLOCKED: 'That address is not allowed',
  ECONNREFUSED: 'The site refused the connection', ECONNRESET: 'The site closed the connection',
  ETIMEDOUT: 'The site took too long to answer', EAI_AGAIN: 'The address lookup failed, try again',
  CERT_HAS_EXPIRED: 'The site has an expired security certificate',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'The site has an untrusted security certificate' };

function fail(req, res, e) {
  if (process.env.PROXY_DEBUG) console.error('fail', req.method, req.url.slice(0, 90), e.code || '', e.message);
  if (res.headersSent) return res.destroy();
  const status = e.status || (e.code === 'EBLOCKED' ? 403 : 502);
  const msg = e.status ? e.message : FRIENDLY[e.code] || 'The page could not be loaded' + (e.code ? ` (${e.code})` : '');
  if (!/text\/html/.test(req.headers.accept || '')) { res.writeHead(status, { 'content-type': 'text/plain; charset=utf-8' }); return res.end(msg); }
  res.writeHead(status, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
  res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Can't open page</title><script src="/__px/client.js"></script>
<style>body{font:15px/1.5 system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#070c18;color:#eef3ff}
main{max-width:440px;padding:28px;text-align:center}h1{font-size:21px;margin:0 0 8px}p{margin:0;color:#a9b6d0}small{display:block;margin-top:14px;color:#6f7d99}
button{margin-top:20px;font:inherit;font-weight:600;padding:10px 22px;border:0;border-radius:12px;color:#03101d;background:linear-gradient(#4d96ff,#1f9fdb);cursor:pointer}</style>
<main><h1>Can't open this page</h1><p>${escapeAttr(msg)}.</p><button onclick="location.reload()">Try again</button><small>${status === 403 ? 'BYTE does not open addresses on private networks.' : status === 504 ? 'The site may be slow or down.' : 'Check the address for typos.'}</small></main>`);
}

// ------------------------------------------------------------------- server
const PUB = path.join(__dirname, 'public');
const games = require('./games.js').createGames({ dataDir: process.env.BYTE_DATA || path.join(__dirname, 'data'), publicDir: PUB, gamesOrigin: GAMES_ORIGIN });
const community = require('./community.js');
const DATA_DIR = process.env.BYTE_DATA || path.join(__dirname, 'data');
const releases = community.createReleases(path.join(PUB, 'releases.json'));
const reports = community.createReports({ dataDir: DATA_DIR, version: releases.version, minSeconds: process.env.NODE_ENV === 'test' ? 0 : 3 });
games.adminExtra.push(reports.admin);
// byte://status asks this. Every line is a real check made now (kept for a minute).
const TESTING = process.env.NODE_ENV === 'test';
const statusTargets = () => (TESTING && process.env.BYTE_STATUS_TARGETS ? process.env.BYTE_STATUS_TARGETS.split(',') : ['https://example.com/', 'https://www.wikipedia.org/']);
const statusChecks = [
  { id: 'app', name: 'BYTE', run: () => ({ state: 'ok', detail: 'BYTE’s server is answering.' }) },
  { id: 'basic', name: 'Basic engine (Server rewrite)', run: async () => {
    const targets = statusTargets(), got = await community.reachWeb(targets), n = got.filter(Boolean).length;
    const probe = targets[got.indexOf(true)] || '';
    return n === got.length ? { state: 'ok', detail: 'The server can fetch pages from the web.', extra: { probe } }
      : n ? { state: 'degraded', detail: 'The server reached some test sites but not all.', extra: { probe } }
      : { state: 'down', detail: 'The server could not reach the web just now.' };
  } },
  { id: 'full', name: 'Full engine', run: () => {
    if (!wisp) return { state: 'down', detail: 'The Full engine is not installed on this server.' };
    const need = [['/scram/', 'scramjet.js'], ['/scram/', 'scramjet.wasm'], ['/sjc/', 'controller.api.js'], ['/sjc/', 'controller.inject.js']];
    const missing = need.filter(([m, f]) => !ENGINE[m] || !fs.existsSync(path.join(ENGINE[m], f))).length;
    return missing ? { state: 'down', detail: 'Some Full engine files are missing on the server.' } : { state: 'ok', detail: 'Engine files and the connection service are in place.' };
  } },
  { id: 'games', name: 'Games', run: () => {
    const n = games._list().filter(g => g.published).length;
    if (!gamesServer.listening && !GAMES_ORIGIN) return { state: 'degraded', detail: `${n} games. The separate games address is off, so games run in a more limited mode.`, extra: { games: n } };
    return { state: 'ok', detail: n === 1 ? '1 game in the library.' : `${n} games in the library.`, extra: { games: n } };
  } },
  { id: 'reports', name: 'Bug reports', run: () => (reports.healthy() ? { state: 'ok', detail: 'Reports can be received.' } : { state: 'down', detail: 'Reports cannot be saved right now.' }) },
];                                                        // other parts (custom domains) add their own line
// Tests only: pretend DNS and a pretend proxy check, read from a file the test rewrites.
function byodTestFile() {
  const f = process.env.BYOD_TEST_WORLD;
  if (!f) return {};
  const w = () => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return {}; } };
  return { dns: { txt: async n => (w().txt || {})[n] || [], addrs: async n => (w().addrs || {})[n] || [], cname: async n => (w().cname || {})[n] || [] }, probe: async () => w().probe || { ok: false, error: 'cert' } };
}
// Custom domains (BYOD). Off unless BYOD=invite or BYOD=public is set, together with BYOD_TARGET.
const byod = require('./byod.js').createByod({
  dataDir: DATA_DIR, mode: process.env.BYOD || 'off', target: process.env.BYOD_TARGET || '', inviteCode: process.env.BYOD_INVITE_CODE || '',
  reserved: (process.env.BYOD_RESERVED || '').split(',').map(x => x.trim()).filter(Boolean), botSecret: process.env.BYOD_BOT_SECRET || '',
  perIp: Math.max(1, +process.env.BYOD_PER_PERSON || 3),
  ...(process.env.BYOD_PROBE_ADDR ? { probe: require('./byod.js').realProbe({ addr: process.env.BYOD_PROBE_ADDR.split(':')[0], port: +process.env.BYOD_PROBE_ADDR.split(':')[1] || 443 }) } : {}),
  ...(TESTING ? { allowTestNames: true, minCheckGap: 0, ...(global.__byodTest || {}), ...byodTestFile() } : {}),
});
games.adminExtra.push(byod.admin);
if (byod.mode !== 'off') statusChecks.push({ id: 'domains', name: 'Custom domains', run: byod.health });
const NOT_CONNECTED = '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Not connected</title><body style="font:16px system-ui;margin:12vh auto;max-width:34em;padding:0 20px;background:#0b1020;color:#dbe4ff"><h1 style="font-size:22px">This domain is not connected to BYTE</h1><p>If it is yours, open BYTE and look at Custom domains (byte://domains) to see what is missing.</p>';
const status = community.createStatus({ version: releases.version, checks: statusChecks, keepMs: TESTING && process.env.BYTE_STATUS_KEEP ? +process.env.BYTE_STATUS_KEEP : 60000 });
const sounds = require('./sounds.js').createSounds({ base: process.env.NODE_ENV === 'test' ? process.env.BYTE_SOUNDS_BASE : undefined });
const HTML = 'text/html; charset=utf-8', JS = 'text/javascript; charset=utf-8', CSS = 'text/css; charset=utf-8';
const STATIC = { '/__byte/page/games': ['games.html', HTML], '/__byte/page/play': ['play.html', HTML], '/__byte/page/about': ['about.html', HTML], '/__byte/page/apps': ['byte-apps.html', HTML], '/__byte/page/soundboard': ['soundboard.html', HTML],
  '/__byte/page/missing': ['missing.html', HTML], '/__byte/page/report': ['report.html', HTML], '/__byte/page/changelog': ['changelog.html', HTML], '/__byte/page/domains': ['domains.html', HTML], '/__byte/page/status': ['status.html', HTML],
  '/__byte/releases': ['releases.json', 'application/json; charset=utf-8'], '/__byte/pages.css': ['pages.css', CSS], '/__byte/pages.js': ['pages.js', JS],
  '/__byte/library.js': ['library.js', JS], '/__byte/play.js': ['play.js', JS], '/': ['launcher.html', 'text/html; charset=utf-8'], '/__byte/home': ['landing.html', 'text/html; charset=utf-8'], '/apps': ['apps.html', 'text/html; charset=utf-8'],
  '/browse': ['ui.html', 'text/html; charset=utf-8'], '/site.css': ['site.css', 'text/css; charset=utf-8'], '/base.css': ['base.css', 'text/css; charset=utf-8'],
  '/boot.js': ['boot.js', 'text/javascript; charset=utf-8'], '/__px/client.js': ['client.js', 'text/javascript; charset=utf-8'],
  '/sw.js': ['sw.js', 'text/javascript; charset=utf-8'], '/__byte/sw.js': ['sw.js', 'text/javascript; charset=utf-8'], '/engine-worker.js': ['engine-worker.js', 'text/javascript; charset=utf-8'], '/ui.css': ['ui.css', 'text/css; charset=utf-8'], '/ui.js': ['ui.js', 'text/javascript; charset=utf-8']};
// Theme backgrounds. Made from licensed originals by scripts/build-themes.sh and
// kept outside public/ (and out of git and the npm package); only signed-in
// sessions can fetch them, and only the files listed here.
const THEMES = JSON.parse(fs.readFileSync(path.join(__dirname, 'themes.json'), 'utf8'));
const THEME_DIR = process.env.THEME_DIR || path.join(__dirname, 'media', 'themes');
const THEME_FILES = { 'loop.mp4': 'video/mp4', 'preview.mp4': 'video/mp4', 'poster.jpg': 'image/jpeg', 'thumb.jpg': 'image/jpeg', 'soft.jpg': 'image/jpeg' };
const themeIds = new Set(THEMES.themes.map(t => t.id));
function themeList() {
  return { default: THEMES.default, themes: THEMES.themes.map(t => ({
    id: t.id, name: t.name, mode: t.mode || 'dark', accent: t.accent, accent2: t.accent2,
    ready: fs.existsSync(path.join(THEME_DIR, t.id, 'poster.jpg')),
    video: fs.existsSync(path.join(THEME_DIR, t.id, 'loop.mp4')),
  })) };
}
// Files with byte-range support, so video can stream and seek.
function sendFile(req, res, file, type, cache) {
  let size;
  try { size = fs.statSync(file).size; } catch { res.writeHead(404, { 'cache-control': 'no-store' }); return res.end(); }
  const h = { 'content-type': type, 'accept-ranges': 'bytes', 'cache-control': cache, 'x-content-type-options': 'nosniff', 'content-disposition': 'inline', 'x-robots-tag': 'noindex' };
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (m && (m[1] || m[2])) {
    const start = m[1] ? +m[1] : Math.max(0, size - +m[2]);
    const end = m[1] && m[2] ? Math.min(+m[2], size - 1) : size - 1;
    if (start > end || start >= size) { res.writeHead(416, { 'content-range': `bytes */${size}` }); return res.end(); }
    res.writeHead(206, { ...h, 'content-range': `bytes ${start}-${end}/${size}`, 'content-length': end - start + 1 });
    return req.method === 'HEAD' ? res.end() : fs.createReadStream(file, { start, end }).pipe(res);
  }
  res.writeHead(200, { ...h, 'content-length': size });
  return req.method === 'HEAD' ? res.end() : fs.createReadStream(file).pipe(res);
}
const tries = new Map();

// Files that are part of BYTE itself (UI, engine). Read once per version, kept
// compressed in memory, and sent with an ETag so a reload costs a 304, not the file.
const staticCache = new Map();
function sendStatic(req, res, file, type, cache, extra = {}) {
  let st;
  try { st = fs.statSync(file); } catch { res.writeHead(404, { 'cache-control': 'no-store' }); return res.end(); }
  let e = staticCache.get(file);
  if (!e || e.mtime !== st.mtimeMs || e.size !== st.size) {
    e = { mtime: st.mtimeMs, size: st.size, etag: `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`, raw: fs.readFileSync(file) };
    staticCache.set(file, e);
  }
  const h = { 'content-type': type, 'cache-control': cache, etag: e.etag, vary: 'Accept-Encoding', 'x-content-type-options': 'nosniff', ...extra };
  if (req.headers['if-none-match'] === e.etag) { res.writeHead(304, h); return res.end(); }
  let body = e.raw;
  const ae = String(req.headers['accept-encoding'] || '');
  if (e.raw.length > 1024 && /^text\/|javascript|json|wasm|xml/.test(type)) {
    if (/\bbr\b/.test(ae)) { body = e.br || (e.br = zlib.brotliCompressSync(e.raw, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: e.raw.length } })); h['content-encoding'] = 'br'; }
    else if (/\bgzip\b/.test(ae)) { body = e.gz || (e.gz = zlib.gzipSync(e.raw, { level: 6 })); h['content-encoding'] = 'gzip'; }
  }
  h['content-length'] = body.length;
  res.writeHead(200, h);
  return req.method === 'HEAD' ? res.end() : res.end(body);
}

function readBody(req, limit = 65536) {
  return new Promise((ok, bad) => {
    const chunks = []; let n = 0;
    req.on('data', c => { n += c.length; if (n > limit) { bad(httpError(413, 'Too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => ok(Buffer.concat(chunks).toString('utf8')));
    req.on('error', bad);
  });
}

const LOGIN = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>BYTE</title>
<style>body{font:16px system-ui,sans-serif;margin:0;display:grid;place-items:center;height:100vh;background:#fff;color:#111}
@media(prefers-color-scheme:dark){body{background:#0b0b0c;color:#eee}input{background:#161618;color:#eee;border-color:#333}}
form{display:grid;gap:10px;width:260px}input,button{font:inherit;padding:9px 11px;border-radius:8px;border:1px solid #ccc}
button{background:#1f3a6b;color:#fff;border-color:#1f3a6b;cursor:pointer}p{margin:0;color:#b3261e;font-size:14px}</style>
<form method="post" action="/__px/login"><strong>BYTE</strong><input type="password" name="password" placeholder="Password" autofocus required><button>Open</button>__MSG__</form>`;

async function handle(req, res) {
  const url = req.url;
  // The reverse proxy asking whether it may fetch a certificate for a custom domain (this machine only).
  if (url.startsWith('/__byod/')) return url.startsWith('/__byod/ask?') ? byod.handleAsk(req, res) : (res.writeHead(404), res.end());
  // A request that came in on the custom-domain side of the reverse proxy: only connected, active domains get BYTE.
  if (req.headers['x-byte-custom-domain']) {
    const host = String(req.headers.host || '').toLowerCase().split(':')[0], path0 = url.split('?')[0];
    if (path0 === '/__byte/byod/echo') return void await byod.handlePublic(req, res, path0);
    if (!byod.serves(host)) { res.writeHead(421, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' }); return res.end(NOT_CONNECTED); }
    if (path0 === '/admin' || path0.startsWith('/admin/')) { res.writeHead(404); return res.end(); }
  }
  const sess = getSession(req, res);

  if (url === '/__px/login' && req.method === 'POST') {
    const ip = community.clientIp(req), now = Date.now();        // behind the reverse proxy every socket is 127.0.0.1
    const t = (tries.get(ip) || []).filter(x => now - x < 300000);
    if (t.length >= 8) { res.writeHead(429, { 'content-type': 'text/html; charset=utf-8' }); return res.end(LOGIN.replace('__MSG__', '<p>Too many tries. Wait a few minutes.</p>')); }
    const given = new URLSearchParams(await readBody(req)).get('password') || '';
    const a = crypto.createHash('sha256').update(given).digest(), b = crypto.createHash('sha256').update(PASSWORD).digest();
    if (PASSWORD && crypto.timingSafeEqual(a, b)) { sess.authed = true; res.writeHead(303, { location: '/' }); return res.end(); }
    t.push(now); tries.set(ip, t);
    res.writeHead(401, { 'content-type': 'text/html; charset=utf-8' });
    return res.end(LOGIN.replace('__MSG__', '<p>Wrong password.</p>'));
  }
  if (!sess.authed) {
    res.writeHead(url === '/' ? 200 : 401, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    return res.end(LOGIN.replace('__MSG__', ''));
  }

  const route = url.split('?')[0];
  if (route.startsWith('/theme/') && (req.method === 'GET' || req.method === 'HEAD')) {
    const m = /^\/theme\/([a-z0-9-]+)\/([a-z]+\.(?:mp4|jpg))$/.exec(route);
    if (!m || !themeIds.has(m[1]) || !THEME_FILES[m[2]]) { res.writeHead(404, { 'cache-control': 'no-store' }); return res.end(); }
    return sendFile(req, res, path.join(THEME_DIR, m[1], m[2]), THEME_FILES[m[2]], 'private, max-age=604800');
  }
  if (games.handlePublic(req, res, route, gamesInfo())) return;
  if (sounds.handle(req, res, url, sess)) return;
  if (route.startsWith('/__byte/report') && await reports.handlePublic(req, res, route)) return;
  if (route === '/__byte/status') return status.handle(req, res);
  if (route.startsWith('/__byte/byod/') && await byod.handlePublic(req, res, route)) return;
  // The owner dashboard lives on its own port (its own origin). Only point at it from this machine.
  if (route === '/admin' || route.startsWith('/admin/')) {
    const host = String(req.headers.host || '').replace(/:\d+$/, '');
    // Opened on this machine: go to the local dashboard (the secure name may not resolve here). Otherwise the secure address.
    const to = (adminServer.listening && ['localhost', '127.0.0.1', '[::1]'].includes(host) ? `http://${host}:${adminServer.address().port}` : null) || ADMIN_ORIGIN;
    if (!to) { res.writeHead(404, { 'content-type': 'text/plain' }); return res.end('Not found'); }
    res.writeHead(302, { location: to + '/admin/games', 'cache-control': 'no-store' }); return res.end();
  }
  if (route === '/__byte/themes') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-cache' });
    return res.end(JSON.stringify(themeList()));
  }
  // The home page is the launcher (black until clicked), at BYTE's own address and at connected custom domains alike.
  if (LANDING_URL && route === '/apps') { res.writeHead(302, { location: LANDING_URL, 'cache-control': 'no-store' }); return res.end(); }
  // BYTE has one front door: the home page. Typing or bookmarking /browse lands there (the launcher then shows BYTE in
  // a frame, which is still /browse underneath). Left alone on this machine itself, where BYTE is developed and tested.
  const frontDoor = req.headers['sec-fetch-dest'] === 'document' && !['localhost', '127.0.0.1', '[::1]'].includes(String(req.headers.host || '').replace(/:\d+$/, ''));
  // Shown at another site's address (that site hands BYTE's addresses to this server and names its own
  // launcher page in X-Byte-Front): the front door is that page, not "/", which is that site's own home page.
  const front = /^\/[a-z0-9_\-/]{0,60}$/.test(req.headers['x-byte-front'] || '') && !String(req.headers['x-byte-front']).includes('//') ? req.headers['x-byte-front'] : '/';
  if (route === '/browse' && frontDoor && req.method === 'GET') { res.writeHead(302, { location: front + url.slice(route.length), 'cache-control': 'no-store' }); return res.end(); }
  // Links made before the landing page existed: /?url=… opens the browser.
  if (route === '/' && /[?&]url=/.test(url) && !frontDoor) { res.writeHead(302, { location: '/browse' + url.slice(1), 'cache-control': 'no-store' }); return res.end(); }
  if (STATIC[url.split('?')[0]] && (req.method === 'GET' || req.method === 'HEAD')) {
    const [file, type] = STATIC[url.split('?')[0]];
    return sendStatic(req, res, path.join(PUB, file), type, 'no-cache', { 'x-robots-tag': 'noindex', 'service-worker-allowed': '/' });
  }
  if (url === '/__px/info') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    return res.end(JSON.stringify({ full: !!wisp }));
  }
  for (const [mount, dir] of Object.entries(ENGINE)) {
    if (!url.startsWith(mount) || !wisp) continue;
    let name; try { name = decodeURIComponent(url.slice(mount.length).split('?')[0]); } catch { break; }
    const file = path.join(dir, path.normalize(name));
    if (!file.startsWith(dir + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) break;
    return sendStatic(req, res, file, MIME[path.extname(file)] || 'application/octet-stream', 'public, max-age=3600');
  }
  // A proxied address opened before the service worker is in charge (bookmark, new device): start at the UI.
  if (url.startsWith('/scramjet/')) {
    // Something a page loads from a place the service worker does not cover (Chrome leaves
    // empty frames and <object>/<embed> out): pass that one file through instead of failing it.
    const dest = req.headers['sec-fetch-dest'];
    if (wisp && (req.method === 'GET' || req.method === 'HEAD') && dest && !['document', 'iframe', 'frame', 'serviceworker', 'sharedworker', 'worker'].includes(dest)) return passThrough(req, res, url);
    res.writeHead(302, { location: '/browse', 'cache-control': 'no-store' }); return res.end();
  }
  if (url === '/__px/cookie' && req.method === 'POST') {
    if (req.headers.origin && !community.sameOrigin(req)) { res.writeHead(403); return res.end(); }      // never from a form on another site
    try {
      const b = JSON.parse(await readBody(req));
      const u = new URL(b.url); checkTarget(u);
      sess.jar.set(String(b.cookie).slice(0, 8192), u, true);
    } catch {}
    res.writeHead(204); return res.end();
  }
  // A page opened a new window. BYTE's window makes the tab and sends it here, saying which page asked;
  // the site then sees that page as where the visitor came from, as it would with a real pop-up.
  if (route === '/__px/go' && req.method === 'GET') {
    let to, from;
    try {
      const q = new URL(url, 'http://x').searchParams;
      to = new URL(q.get('to')); from = new URL(q.get('from'));
      if (!/^https?:$/.test(to.protocol) || !/^https?:$/.test(from.protocol)) throw 0;
      checkTarget(to); checkTarget(from);
      if (new URL(req.headers.referer).pathname !== '/browse') throw 0;        // only BYTE's own window may say so
    } catch { res.writeHead(400, { 'content-type': 'text/plain' }); return res.end('Bad request'); }
    const m = sess.cameFrom || (sess.cameFrom = new Map());
    if (m.size >= 20) m.delete(m.keys().next().value);
    m.set(to.href, { ref: from.href, at: Date.now() });
    res.writeHead(302, { location: P + to.href, 'cache-control': 'no-store', 'referrer-policy': 'same-origin' }); return res.end();
  }
  if (url === '/favicon.ico') { res.writeHead(204); return res.end(); }
  if (url.startsWith(P)) return proxyRequest(req, res, sess, parseTarget(url));

  // A page asked for "/something" on the proxy itself: it meant its own site.
  const ref = !url.startsWith('/__px/') && realFromProxyUrl(req.headers.referer);
  if (ref) { res.writeHead(307, { location: P + new URL(url, ref).href, 'cache-control': 'no-store' }); return res.end(); }
  res.writeHead(404, { 'content-type': 'text/plain' }); res.end('Not found');
}

const server = http.createServer({ maxHeaderSize: 128 * 1024 }, (req, res) => {
  handle(req, res).catch(e => fail(req, res, e));
});

// Game files: their own port, so their own origin in the browser. A game can
// keep saves there but cannot touch BYTE's storage, cookies it can read, or pages.
const gamesServer = http.createServer((req, res) => {
  try { games.serveGame(req, res, req.url.split('?')[0], false); }
  catch (e) { if (!res.headersSent) res.writeHead(500); res.end(); }
});
// Owner dashboard: its own port too. Signed in with a token the page keeps, never a cookie.
const adminServer = http.createServer((req, res) => {
  // The Discord bot's side of custom domains: its own shared secret, never the owner's sign-in.
  const first = req.url.startsWith('/byod-bot/') ? byod.handleBot(req, res, req.url.split('?')[0]) : Promise.resolve(false);
  first.then(done => done || games.handleAdmin(req, res, adminInfo(req))).catch(e => {
    if (res.headersSent) return res.destroy();
    res.writeHead(e.status || 500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ error: e.status ? e.message : 'Something went wrong on the server' }));
    if (!e.status) console.error('admin', e);
  });
});
// This machine's addresses on its networks (refreshed now and then: Wi-Fi and DHCP change them).
let ownAddr = { at: 0, list: [] };
function ownAddresses() {
  if (Date.now() - ownAddr.at > 30000) {
    const list = [];
    for (const a of Object.values(require('os').networkInterfaces()).flat()) if (a && !a.internal) list.push(a.address.toLowerCase().replace(/%.*$/, ''));
    ownAddr = { at: Date.now(), list };
  }
  return ownAddr.list;
}
const gamesInfo = () => ({ gamesOrigin: GAMES_ORIGIN, gamesPort: gamesServer.listening ? gamesServer.address().port : 0 });
function adminInfo(req) {
  const hostname = String(req.headers.host || '').replace(/:\d+$/, '');
  const gi = gamesInfo();
  // Opened through the secure front? (Its name in Host, or passed on by the front itself, which connects from this machine.)
  const front = ADMIN_ORIGIN && new URL(ADMIN_ORIGIN).host.toLowerCase();
  const fwd = /^(127\.|::1$|::ffff:127\.)/.test(req.socket.remoteAddress || '') ? String(req.headers['x-forwarded-host'] || '').toLowerCase() : '';
  const viaFront = !!front && (String(req.headers.host || '').toLowerCase() === front || hostname.toLowerCase() === new URL(ADMIN_ORIGIN).hostname || fwd === front || fwd.replace(/:\d+$/, '') === new URL(ADMIN_ORIGIN).hostname);
  if (viaFront && ADMIN_GAMES_ORIGIN) return { ...gi, gamesOrigin: ADMIN_GAMES_ORIGIN, gamesBase: ADMIN_GAMES_ORIGIN, sandboxed: false, secure: true,
    adminHosts: ['localhost', '127.0.0.1', '::1', new URL(ADMIN_ORIGIN).hostname], frameSrc: ADMIN_GAMES_ORIGIN };
  // Where previews are framed from: the games origin, or (no games port) the main one, sandboxed.
  const base = gi.gamesOrigin || `http://${hostname}:${gi.gamesPort || (server.listening ? server.address().port : PORT)}`;
  const hosts = ['localhost', '127.0.0.1', '::1'];
  if (ADMIN_ORIGIN) hosts.push(new URL(ADMIN_ORIGIN).hostname.replace(/^\[|\]$/g, ''));
  if (!['0.0.0.0', '::'].includes(ADMIN_HOST)) hosts.push(ADMIN_HOST);
  else hosts.push(...ownAddresses());            // open to the network: answer on this machine's own addresses only
  // Each game has its own address under the games one, so previews may be framed from any of them.
  const local = !gi.gamesOrigin && gi.gamesPort && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(hostname);
  return { ...gi, gamesBase: base, sandboxed: !gi.gamesOrigin && !gi.gamesPort, adminHosts: hosts, frameSrc: local ? `${base} http://*.localhost:${gi.gamesPort}` : base };
}

// WebSockets: /__px/ws/<page origin>/<ws url>, tunnelled byte for byte.
server.on('upgrade', (req, socket, head) => {
  const deny = code => { socket.write(`HTTP/1.1 ${code} Denied\r\nConnection: close\r\n\r\n`); socket.destroy(); };
  try {
    // Same rule as for pages: on the custom-domain side, only connected, active domains.
    if (req.headers['x-byte-custom-domain'] && !byod.serves(String(req.headers.host || '').toLowerCase().split(':')[0])) return deny(421);
    const sess = getSession(req, null);
    if (req.url.startsWith('/wisp/')) {
      if (!sess.authed || !wisp) return deny(403);
      return wisp.routeRequest(req, socket, head);
    }
    const m = /^\/__px\/ws\/([^/]+)\/(.+)$/.exec(req.url);
    if (!sess.authed || !m) return deny(403);
    const origin = new URL(decodeURIComponent(m[1])).origin;
    const target = parseTarget(m[2], '');
    if (!/^wss?:$/.test(target.protocol)) return deny(400);
    const secure = target.protocol === 'wss:';
    const host = target.hostname.replace(/^\[|\]$/g, ''), port = +target.port || (secure ? 443 : 80);
    const opts = { host, port, lookup: safeLookup };
    const up = secure ? tls.connect({ ...opts, servername: net.isIP(host) ? undefined : host, ALPNProtocols: ['http/1.1'] }) : net.connect(opts);
    up.setTimeout(30000, () => up.destroy());
    up.once(secure ? 'secureConnect' : 'connect', () => {
      up.setTimeout(0);
      const h = [`GET ${target.pathname}${target.search} HTTP/1.1`, `Host: ${target.host}`, 'Upgrade: websocket',
        'Connection: Upgrade', `Origin: ${origin}`, `User-Agent: ${String(req.headers['user-agent'] || UA).replace(/[\r\n]/g, '')}`];
      for (const k of ['sec-websocket-key', 'sec-websocket-version', 'sec-websocket-protocol', 'sec-websocket-extensions'])
        if (req.headers[k]) h.push(`${k}: ${String(req.headers[k]).replace(/[\r\n]/g, '')}`);
      const cookie = sess.jar.get(target);
      if (cookie) h.push(`Cookie: ${cookie}`);
      up.write(h.join('\r\n') + '\r\n\r\n');
      if (head && head.length) up.write(head);
      up.pipe(socket); socket.pipe(up);
    });
    up.on('error', () => socket.destroy());
    socket.on('error', () => up.destroy());
    socket.on('close', () => up.destroy());
    up.on('close', () => socket.destroy());
  } catch { deny(400); }
});

if (require.main === module) {
  const local = ['127.0.0.1', 'localhost', '::1'].includes(HOST);
  if (!local && !PASSWORD) {
    console.error('Refusing to listen on ' + HOST + ' without PROXY_PASSWORD: that would be an open proxy.');
    process.exit(1);
  }
  const quiet = name => e => console.error(`BYTE: ${name} could not start (${e.code || e.message}). ${name === 'games port' ? 'Games fall back to the main address.' : 'The owner dashboard is unavailable.'}`);
  server.listen(PORT, HOST, () => console.log(`BYTE on http://${HOST}:${PORT}/browse`));
  byod.start();
  if (GAMES_PORT) gamesServer.on('error', quiet('games port')).listen(GAMES_PORT, GAMES_HOST);
  if (ADMIN_PORT) adminServer.on('error', quiet('owner dashboard')).listen(ADMIN_PORT, ADMIN_HOST, () =>
    console.log(`Owner dashboard on http://${ADMIN_HOST}:${ADMIN_PORT}/admin/games` + (games.ownerConfigured() ? '' : '  (no owner password yet: run scripts/set-owner-password.js)')));
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { games.flush(); process.exit(0); });
}

module.exports = { server, gamesServer, adminServer, games, reports, releases, status, statusChecks, byod, unproxy, rewriteHtml, rewriteCss, rewriteJs, px, parseTarget, isBlockedIp, Jar };
