'use strict';
// BYTE browser UI: tabs, address bar, bookmarks, settings.
// The page-loading parts (engines, transport, focus hold) are unchanged from
// before the redesign; everything else is presentation.

const P = '/p/';
const GEFORCE_ORIGIN = 'https://play.geforcenow.com';
// Search engines the visitor can pick in Settings: [name, address, address for the basic engine].
const SEARCHES = {
  duckduckgo: ['DuckDuckGo', 'https://duckduckgo.com/?q=', 'https://duckduckgo.com/html/?q='],
  google: ['Google', 'https://www.google.com/search?q='],
  bing: ['Bing', 'https://www.bing.com/search?q='],
  brave: ['Brave Search', 'https://search.brave.com/search?q='],
  startpage: ['Startpage', 'https://www.startpage.com/do/search?q='],
  ecosia: ['Ecosia', 'https://www.ecosia.org/search?q='],
};
// First-run bookmarks (these were the fixed quick links before bookmarks existed).
const QUICK = [['YouTube', 'https://www.youtube.com/'], ['Wikipedia', 'https://en.wikipedia.org/'],
  ['GeForce NOW', GEFORCE_ORIGIN + '/'], ['Reddit', 'https://www.reddit.com/'],
  ['GitHub', 'https://github.com/'], ['Discord', 'https://discord.com/app']];
const $ = id => document.getElementById(id);
const store = { get: k => { try { return localStorage.getItem(k); } catch { return null; } }, set: (k, v) => { try { localStorage.setItem(k, v); } catch {} }, remove: k => { try { localStorage.removeItem(k); } catch {} } };
// Has this browser used BYTE before? Decided here, before this visit saves anything.
const returning = ['byte:settings', 'byte:theme', 'byte:bookmarks', 'byte:history', 'byte:session', 'byte:games:fav', 'byte:games:recent'].some(k => store.get(k) != null);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const EXIT_MS = () => reduceMotion.matches ? 0 : 320;     // longest exit animation in ui.css
const tabs = [];
let active = null, nextId = 1;

// ---------- icons ----------
const ICONS = {
  back: '<path d="M15 5l-7 7 7 7"/>', fwd: '<path d="M9 5l7 7-7 7"/>',
  reload: '<path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v4.5h-4.5"/>', home: '<path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>', x: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  star: '<path d="M12 3.6l2.55 5.2 5.75.83-4.16 4.05.98 5.72L12 16.7l-5.12 2.7.98-5.72L3.7 9.63l5.75-.83z"/>',
  menu: '<path d="M12 5.5h.01M12 12h.01M12 18.5h.01" stroke-width="3.2"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>',
  globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.4 2.5 3.4 5.3 3.4 8.5s-1 6-3.4 8.5c-2.4-2.5-3.4-5.3-3.4-8.5s1-6 3.4-8.5z"/>',
  folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h3.8l2.2 2.3h7a2 2 0 0 1 2 2v7.7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  folderPlus: '<path d="M3.5 7.5a2 2 0 0 1 2-2h3.8l2.2 2.3h7a2 2 0 0 1 2 2v7.7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2zM12 11v5M9.5 13.5h5"/>',
  grip: '<path d="M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01"/>',
  edit: '<path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17z"/>',
  trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 12.5h9l1-12.5"/>',
  chev: '<path d="M9 6l6 6-6 6"/>',
  sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  bookmarks: '<path d="M7 3.5h10a1 1 0 0 1 1 1v16l-6-4-6 4v-16a1 1 0 0 1 1-1z"/>',
  newWin: '<path d="M14 4h6v6M20 4l-8.5 8.5M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5"/>',
  tabs: '<rect x="3.5" y="5.5" width="17" height="14" rx="2"/><path d="M3.5 9.5h17M9 5.5v4"/>',
  gear: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  grid: '<rect x="4.5" y="4.5" width="6" height="6" rx="1.6"/><rect x="13.5" y="4.5" width="6" height="6" rx="1.6"/><rect x="4.5" y="13.5" width="6" height="6" rx="1.6"/><rect x="13.5" y="13.5" width="6" height="6" rx="1.6"/>',
  sound: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
  pad: '<path d="M7.5 8h9a4.5 4.5 0 0 1 4.4 5.3l-.5 2.7a2.4 2.4 0 0 1-4.2 1.1L14.5 15h-5l-1.7 2.1a2.4 2.4 0 0 1-4.2-1.1l-.5-2.7A4.5 4.5 0 0 1 7.5 8z"/><path d="M8 11v2.5M6.75 12.25h2.5M15.5 11.5h.01M17.5 13.5h.01"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5M12 8h.01"/>',
  warn: '<path d="M12 4.5l8.5 14.5h-17z"/><path d="M12 10.5v4M12 17.3h.01"/>',
  full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  spark: '<path d="M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9-1.9 5.1-1.9-5.1-5.1-1.9 5.1-1.9zM18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/>',
  pulse: '<path d="M3.5 12h4l2.5-6 4 12 2.5-6h4"/>',
  bug: '<rect x="8" y="7.5" width="8" height="12" rx="4"/><path d="M12 11v8.5M9.5 5l1.3 2.6M14.5 5l-1.3 2.6M8 11.5H4.5M8 15.5H4.5M16 11.5h3.5M16 15.5h3.5"/>',
};
const icon = n => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[n]}</svg>`;
const iconEl = n => { const t = document.createElement('template'); t.innerHTML = icon(n); return t.content.firstChild; };
for (const [id, n] of [['back', 'back'], ['fwd', 'fwd'], ['reload', 'reload'], ['homeBtn', 'home'], ['new', 'plus'], ['engineBtn', 'warn'], ['fsBtn', 'full'],
  ['star', 'star'], ['menuBtn', 'menu'], ['gamesBtn', 'pad'], ['panelClose', 'x'], ['fab', 'gear'], ['setClose', 'x']]) $(id).innerHTML = icon(n);
document.querySelector('#homeGo .lead').innerHTML = icon('search');
$('tileAdd').querySelector('.plus').innerHTML = icon('plus');

// ---------- settings ----------
// One place for every setting: its default, how it is stored and how it is
// applied. The settings window is built from these definitions.
const root = document.documentElement;
// The outer browser tab. BLANK is the about:blank window around BYTE when BYTE was opened that way
// (Settings > Browser tab); it was made by BYTE itself, so BYTE may set its title and icon.
const BLANK = (() => { try { return parent !== window && parent.__byteBlank === true ? parent : null; } catch { return null; } })();
const ICON_LINK = document.querySelector('link[rel~="icon"]'), ICON_DEFAULT = ICON_LINK.getAttribute('href');
const ICON_NONE = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E";
const TAB_ICONS = [['globe', '#2563eb'], ['folder', '#d97706'], ['bookmarks', '#059669'], ['edit', '#7c3aed']].map(([n, bg]) => [n,
  'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="14" fill="${bg}"/><g transform="translate(10 10) scale(1.84)" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${ICONS[n]}</g></svg>`)]);
function paintTab() {
  const own = Settings.get('tabTitle').trim(), ic = Settings.get('tabIcon'), t = active;
  const hid = typeof Hide !== 'undefined' && Hide.active;          // hidden: no name and no icon either
  const title = hid ? '\u200e' : own || (t && t.url ? (t.title || hostOf(t.url)) + ' — BYTE' : 'BYTE');
  const href = hid ? ICON_NONE : ic || ICON_DEFAULT;
  if (document.title !== title) document.title = title;
  if (ICON_LINK.getAttribute('href') !== href) ICON_LINK.setAttribute('href', href);
  if (!BLANK) return;
  try {       // an about:blank tab keeps the browser's own blank look unless a title or icon was chosen
    const d = BLANK.document;
    if (d.title !== own) d.title = own;
    let l = d.querySelector('link[rel="icon"]');
    if (ic) { if (!l) { l = d.createElement('link'); l.rel = 'icon'; d.head.append(l); } if (l.getAttribute('href') !== ic) l.setAttribute('href', ic); }
    else if (l) l.remove();
  } catch {}
}
// Opens an empty about:blank window and shows BYTE in a frame that fills it. This changes what the
// tab and the address bar show, nothing else: requests still go to BYTE's address as before.
function openBlank() {
  let w = null;
  try { w = window.open('about:blank', '_blank'); } catch {}
  if (!w) return toast('Your browser blocked the new window. Allow pop-ups for BYTE, then try again.', null, null, 9000);
  try {
    const d = w.document;
    w.__byteBlank = true;
    const st = d.createElement('style');
    st.textContent = 'html,body{margin:0;height:100%;background:#03060e;overflow:hidden}iframe{position:fixed;inset:0;width:100%;height:100%;border:0}';
    d.head.append(st);
    const f = d.createElement('iframe');
    f.allow = 'fullscreen; autoplay; clipboard-read; clipboard-write; gamepad; encrypted-media; picture-in-picture';
    f.allowFullscreen = true;
    f.src = location.origin + '/browse';
    d.body.append(f);
  } catch { try { w.close(); } catch {} toast('This browser did not let BYTE fill the new window.'); }
}
const leaveBlank = () => { try { BLANK.location.href = location.origin + '/browse'; } catch { window.open(location.origin + '/browse', '_blank'); } };
function readIcon(file) {      // any image -> a 64 px PNG small enough to keep in this browser
  return new Promise((ok, no) => {
    if (!file || !/^image\//.test(file.type) || file.size > 8e6) return no();
    const u = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      try {
        const c = document.createElement('canvas'); c.width = c.height = 64;
        const iw = img.naturalWidth || 64, ih = img.naturalHeight || 64, k = Math.min(64 / iw, 64 / ih), w = iw * k, h = ih * k;
        c.getContext('2d').drawImage(img, (64 - w) / 2, (64 - h) / 2, w, h);
        ok(c.toDataURL('image/png'));
      } catch { no(); } finally { URL.revokeObjectURL(u); }
    };
    img.onerror = () => { URL.revokeObjectURL(u); no(); };
    img.src = u;
  });
}
const Settings = (() => {
  const KEY = 'byte:settings';
  const defs = {
    theme: { kind: 'theme', default: () => 'blue', valid: v => typeof v === 'string', apply: v => useTheme(v) },
    glass: {
      kind: 'switch', label: 'Liquid Glass',
      help: 'See-through, blurred surfaces with soft reflections. Off gives solid surfaces with the same layout and animations, and is lighter on older computers and Chromebooks.',
      default: () => !matchMedia('(prefers-reduced-transparency: reduce)').matches, valid: v => typeof v === 'boolean',
      apply: () => applyLook(),
    },
    background: {
      kind: 'choice', label: 'Background',
      help: 'Animated plays the theme video behind the whole window. Still shows one frame of it: much less GPU and memory, best on Chromebooks and older computers.',
      options: [['video', 'Animated'], ['static', 'Still']],
      default: () => 'video', valid: v => v === 'video' || v === 'static',
      apply: v => { root.dataset.bg = v; bgSync(); },
    },
    wallpaper: {
      kind: 'wall', label: 'Background picture',
      help: 'Show a simple picture or your own image behind BYTE instead of the theme background. No video plays while a picture is chosen. Your image is shrunk and kept in this browser only; it is never uploaded.',
      default: () => '', valid: v => v === '' || v === 'own' || WALLS.some(w => w[0] === v),
      apply: () => applyWall(true),
    },
    gamePerf: {
      kind: 'switch', label: 'Game performance mode',
      help: 'While a game is open, the animated background stops and the interface switches to solid surfaces, so the game gets the whole graphics card. Everything comes back when you leave the game.',
      default: () => true, valid: v => typeof v === 'boolean',
      apply: () => applyLook(),
    },
    search: {
      kind: 'select', section: 'Search', label: 'Search engine',
      help: 'Used when you type words instead of an address. Some search sites ask proxy visitors to prove they are human; if one does, try another.',
      options: () => Object.entries(SEARCHES).map(([k, v]) => [k, v[0]]),
      default: () => 'duckduckgo', valid: v => typeof v === 'string' && Object.hasOwn(SEARCHES, v),
      apply: () => {},
    },
    browseMode: {
      kind: 'select', section: 'Engine', label: 'Browsing mode',
      help: 'Full works with more sites. Server rewrites pages on BYTE’s server and never loads the Full engine files. Changing this setting reloads BYTE.',
      options: () => [['full', 'Full compatibility'], ['server', 'Server rewrite']],
      default: () => 'full', valid: v => v === 'full' || v === 'server',
      apply: () => setTimeout(() => location.reload(), 250),
    },
    engineFiles: {
      kind: 'select', label: 'Load Full engine files from',
      help: 'Used when a tab needs Full. Automatic uses the main server and switches to the Cloudflare copy only if the files do not arrive. The page reloads when you change this.',
      options: () => [['auto', 'Automatic'], ['cloudflare', 'Cloudflare'], ['home', 'Main server']],
      default: () => 'auto', valid: v => v === 'auto' || v === 'cloudflare' || v === 'home',
      apply: () => { try { toast('Reloading to load the engine from there...'); } catch {} setTimeout(() => location.reload(), 700); },
    },
    restoreTabs: {
      kind: 'switch', section: 'Start-up', label: 'Reopen my tabs',
      help: 'When BYTE is reloaded or opened again, the tabs from last time come back. Only their addresses and titles are kept, in this browser. Turn this off on a shared computer.',
      default: () => true, valid: v => typeof v === 'boolean',
      apply: () => Session.save(),
    },
    tabTitle: {
      kind: 'text', section: 'Browser tab', label: 'Tab title', placeholder: 'BYTE',
      help: 'The name shown on this browser tab. Leave it empty for BYTE’s own title, which follows the page you are on.',
      default: () => '', valid: v => typeof v === 'string' && v.length <= 60,
      apply: () => paintTab(),
    },
    tabIcon: {
      kind: 'icon', label: 'Tab icon',
      help: 'The small picture on this browser tab. Pick one or upload any image; it is shrunk and kept in this browser only.',
      default: () => '', valid: v => typeof v === 'string' && v.length < 300000 && (v === '' || /^data:image\/(png|svg\+xml)[;,]/.test(v)),
      apply: () => paintTab(),
    },
    aboutBlank: {
      kind: 'action', label: BLANK ? 'This is an about:blank tab' : 'Open in about:blank',
      help: BLANK
        ? 'BYTE is showing inside an empty about:blank tab. Reloading this tab empties it. Open BYTE normally to go back to its usual address.'
        : 'Opens a new tab whose address reads about:blank, with BYTE inside it. Only the tab’s address and name change: it does not hide what you do from your network, school, employer or browser extensions, and it does not get around any block. Some sites and full screen can behave differently there, and reloading that tab empties it.',
      button: BLANK ? 'Open BYTE normally' : 'Open in about:blank',
      run: () => (BLANK ? leaveBlank() : openBlank()),
      default: () => null, valid: () => false, apply: () => {},
    },
  };
  let saved = {};
  try { saved = JSON.parse(store.get(KEY) || '{}') || {}; } catch {}
  const get = k => (defs[k].valid(saved[k]) ? saved[k] : defs[k].default());
  const set = (k, v) => { saved[k] = v; store.set(KEY, JSON.stringify(saved)); defs[k].apply(v); };
  return { defs, get, set };
})();

// ---- engines. Full is the default; Server uses BYTE's built-in /p/ rewriter.
// Full's page bundles are loaded only when the first web page is opened.
let scramjet = null, fullReady = null, fullError = '';
let engine = Settings.get('browseMode') === 'server' ? 'lite' : 'full';

// ---------- themes ----------
// The theme list comes from the server (/__byte/themes). Media is served from
// /theme/<id>/… : poster.jpg (still), loop.mp4 (1080p background), preview.mp4
// (small clip for the picker), thumb.jpg. Only one background video is loaded
// at a time; the still frame always sits underneath it, so nothing is ever blank.
let THEMES = [], THEME_BY = {}, DEFAULT_THEME = 'blue', themeId = root.dataset.theme || 'blue', previewId = null;
const themeUrl = (id, f) => `/theme/${encodeURIComponent(id)}/${f}`;
const noMotion = () => reduceMotion.matches;
async function loadThemes() {
  try {
    const j = await (await fetch('/__byte/themes', { cache: 'no-cache' })).json();
    THEMES = j.themes.filter(t => t.ready);
    THEME_BY = Object.fromEntries(THEMES.map(t => [t.id, t]));
    DEFAULT_THEME = j.default || 'blue';
  } catch { THEMES = []; THEME_BY = {}; }
}
const preloaded = new Set();
function preload(url) { if (preloaded.has(url)) return; preloaded.add(url); const i = new Image(); i.decoding = 'async'; i.src = url; }
function decoded(url) { const i = new Image(); i.src = url; return (i.decode ? i.decode() : Promise.resolve()).catch(() => {}); }
// Switch the colours and backgrounds. With preview, nothing is saved and no big video loads.
function useTheme(id, preview = false) {
  const t = THEME_BY[id] || THEME_BY[DEFAULT_THEME] || THEMES[0];
  if (!t) return;
  BYTE.applyTheme(t);
  if (!preview) {
    themeId = t.id;
    store.set('byte:theme', JSON.stringify({ id: t.id, accent: t.accent, accent2: t.accent2, mode: t.mode }));
  }
  setBackdrop(t, !preview);
  lookSig = ''; applyLook();
}
// One background for the whole window. #backdrop holds a still layer per theme
// (crossfaded on a theme change) and at most one <video>, inside the top layer.
// The toolbar, the new tab page and BYTE's own pages are see-through above it,
// so the animation is continuous from edge to edge.
let statusTimer = null;
function bgStatus(text) {
  clearTimeout(statusTimer);
  const el = $('bgStatus');
  if (!text) { el.hidden = true; return; }
  statusTimer = setTimeout(() => { el.lastElementChild.textContent = text; el.hidden = false; }, 350);
}
function freeVideo(v) { try { v.pause(); v.removeAttribute('src'); v.load(); } catch {} v.remove(); }
function setBackdrop(t, allowVideo) {
  const box = $('backdrop');
  let top = box.lastElementChild;
  if (!top || top.dataset.id !== t.id) {
    const url = themeUrl(t.id, 'poster.jpg');
    top = document.createElement('div');
    top.className = 'layer'; top.dataset.id = t.id;
    top.style.backgroundImage = `url("${url}")`;
    box.appendChild(top);
    const el = top;
    decoded(url).then(() => {
      if (!el.isConnected) return;
      requestAnimationFrame(() => el.classList.add('in'));
      setTimeout(() => {
        for (const o of [...box.children]) if (o !== el && o.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) { o.querySelectorAll('video').forEach(freeVideo); o.remove(); }
      }, 950);
    });
  }
  top.dataset.video = allowVideo ? '1' : '';
  bgSync();
}
// Decides whether the background video should be loaded and playing right now.
// Called when the theme, a setting, the tab or the window's visibility changes.
let gameMode = false;
function bgSync() {
  const box = $('backdrop'), top = box.lastElementChild;
  for (const v of box.querySelectorAll('video')) if (!top || !top.contains(v)) v.pause();
  if (!top) return;
  const v = top.querySelector('video');
  const still = root.dataset.bg === 'static' || noMotion();
  const wall = root.dataset.wall === '1';
  const want = top.dataset.video === '1' && !still && !wall && !gameMode && !document.hidden && !settingsOpen;   // Settings plays its own small preview: never two videos at once
  if (!want) {
    if (v) { if (still || wall || gameMode) freeVideo(v); else v.pause(); }   // still mode and games: free the decoder too
    bgStatus(null);
    return;
  }
  if (v) { v.play().catch(() => {}); return; }
  const t = THEME_BY[top.dataset.id] || { name: 'background' };
  const nv = document.createElement('video');
  nv.muted = true; nv.loop = true; nv.playsInline = true; nv.preload = 'auto'; nv.disablePictureInPicture = true;
  nv.setAttribute('aria-hidden', 'true');
  nv.addEventListener('playing', () => { nv.classList.add('playing'); bgStatus(null); }, { once: true });
  nv.addEventListener('error', () => { freeVideo(nv); bgStatus(null); }, { once: true });
  nv.src = themeUrl(top.dataset.id, 'loop.mp4');
  top.appendChild(nv);
  bgStatus(`Loading ${t.name}…`);
  nv.play().catch(() => bgStatus(null));         // autoplay refused: the still stays
}
addEventListener('visibilitychange', bgSync);
// A picture over the theme background (Settings > Background picture): one of the simple
// built-in ones (drawn by the browser, no files) or the visitor's own image, kept in this browser.
const WALLS = [
  ['midnight', 'Midnight', 'linear-gradient(160deg, #0b1226, #1c2f5c 55%, #0a1020)'],
  ['ocean', 'Ocean', 'linear-gradient(160deg, #04263b, #0b6a8a 55%, #052a44)'],
  ['sunset', 'Sunset', 'linear-gradient(160deg, #2a0f3a, #b2443f 55%, #e89a4b)'],
  ['forest', 'Forest', 'linear-gradient(160deg, #06201a, #17603f 55%, #0a2a1c)'],
  ['grape', 'Grape', 'linear-gradient(160deg, #170b33, #5a2a9a 55%, #1b0d3a)'],
  ['ember', 'Ember', 'linear-gradient(160deg, #1d0707, #a32a16 55%, #2a0b08)'],
  ['aurora', 'Aurora', 'radial-gradient(60% 70% at 20% 25%, #1fb6a6aa, transparent 70%), radial-gradient(55% 65% at 80% 30%, #6d4dffaa, transparent 70%), radial-gradient(70% 60% at 55% 90%, #1f6fdbaa, transparent 70%), #060b1a'],
  ['dusk', 'Dusk', 'radial-gradient(60% 70% at 80% 80%, #ff7e4d99, transparent 70%), radial-gradient(60% 70% at 15% 20%, #a14dff99, transparent 70%), #120a1f'],
  ['grid', 'Grid', 'linear-gradient(#ffffff0f 1px, transparent 1px) 0 0 / 44px 44px, linear-gradient(90deg, #ffffff0f 1px, transparent 1px) 0 0 / 44px 44px, #0a0f1c'],
  ['dots', 'Dots', 'radial-gradient(#ffffff26 1.5px, transparent 2px) 0 0 / 28px 28px, #0b1020'],
  ['graphite', 'Graphite', 'linear-gradient(160deg, #1b1d22, #2c3038 55%, #15171b)'],
  ['black', 'Black', '#000'],
];
const WALL_KEY = 'byte:wallpaper';
const ownWall = () => { const d = store.get(WALL_KEY); return d && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(d) ? d : ''; };
function wallCss(v) {
  if (v === 'own') { const d = ownWall(); return d ? `url("${d}") center / cover no-repeat #02040a` : ''; }
  const w = WALLS.find(x => x[0] === v);
  return w ? w[2] : '';
}
function applyWall(sync) {
  const el = $('wallpaper'), css = wallCss(Settings.get('wallpaper'));
  el.style.background = css; el.hidden = !css;
  root.dataset.wall = css ? '1' : '';
  if (sync) bgSync();
}
// Shrinks any image to at most a full-HD picture and keeps it as a JPEG in this browser.
function readWall(file) {
  return new Promise((ok, no) => {
    if (!file || !/^image\//.test(file.type)) return no();
    const u = URL.createObjectURL(file), img = new Image();
    img.onload = () => {
      try {
        const k = Math.min(1, 1920 / img.naturalWidth, 1200 / img.naturalHeight);
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * k)); c.height = Math.max(1, Math.round(img.naturalHeight * k));
        const g = c.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, c.width, c.height); g.drawImage(img, 0, 0, c.width, c.height);
        let d = '';
        for (const q of [0.86, 0.72, 0.55]) { d = c.toDataURL('image/jpeg', q); if (d.length < 1400000) break; }
        if (!/^data:image\/jpeg;base64,/.test(d) || d.length >= 1400000) return no();
        try { localStorage.setItem(WALL_KEY, d); } catch { return no('full'); }   // this browser's storage is full
        ok(d);
      } catch { no(); } finally { URL.revokeObjectURL(u); }
    };
    img.onerror = () => { URL.revokeObjectURL(u); no(); };
    img.src = u;
  });
}
applyWall(false);
function wispUrl() { return (location.protocol === 'https:' ? 'wss://' : 'ws://') + location.host + '/wisp/'; }
// The full engine (Scramjet 2). The page itself fetches and rewrites what a
// site asks for; the service worker only passes requests here. Traffic goes
// over this server's /wisp/ socket.
const SJ_PREFIX = '/scramjet/';
let transportKind = '';
// A second copy of the engine's files (Cloudflare R2, filled by scripts/upload-engine-backup.js).
// Used only when this server's copies do not arrive. The service worker always comes from here.
// Empty = no second copy. To use one, put its public https address here (no trailing slash).
const ENGINE_BACKUP = '';
let engineBase = '';                     // '' = this server; ENGINE_BACKUP once the backup had to be used
const addScript = src => new Promise((ok, no) => { const el = document.createElement('script'); el.src = src; if (src.startsWith('https://')) el.crossOrigin = 'anonymous'; el.onload = ok; el.onerror = () => no(new Error('not loaded: ' + src)); document.head.append(el); });
// Which copy the visitor picked in Settings: 'auto', 'cloudflare' or 'home'.
const engineSource = () => Settings.get('engineFiles');
async function engineFromBackup() {
  if (!ENGINE_BACKUP || engineSource() === 'home') return false;
  try {
    if (!window.$scramjet) await addScript(ENGINE_BACKUP + '/scram/scramjet.js');
    if (!window.$scramjetController) await addScript(ENGINE_BACKUP + '/sjc/controller.api.js');
  } catch { return false; }
  if (!window.$scramjet || !window.$scramjetController) return false;
  engineBase = ENGINE_BACKUP;
  console.warn('BYTE: engine files loaded from the backup copy');
  return true;
}
async function loadFullScripts() {
  window.__engineDone = 0;
  try {
    if (ENGINE_BACKUP && engineSource() === 'cloudflare') {
      engineBase = ENGINE_BACKUP;
      try {
        if (!window.$scramjet) await addScript(ENGINE_BACKUP + '/scram/scramjet.js');
        if (!window.$scramjetController) await addScript(ENGINE_BACKUP + '/sjc/controller.api.js');
      } catch {}
      if (!window.$scramjet || !window.$scramjetController)
        throw new Error('Settings > Engine is set to Cloudflare only; ' + await engineFault(ENGINE_BACKUP));
    } else {
      try {
        if (!window.$scramjet) await addScript('/scram/scramjet.js');
        if (!window.$scramjetController) await addScript('/sjc/controller.api.js');
      } catch {}
      if ((!window.$scramjet || !window.$scramjetController) && !(await engineFromBackup()))
        throw new Error((engineSource() === 'home' ? 'Settings > Engine is set to Main server only; ' : '') + await engineFault());
    }
  } finally { window.__engineDone = 1; }
}
async function makeTransport() {
  const kind = store.get('transport') === 'epoxy' ? 'epoxy' : 'libcurl';
  const file = kind === 'epoxy' ? '/epoxy/index.mjs' : '/libcurl/index.mjs';
  let mod;
  try { mod = await import(engineBase + file); }
  catch (e) { if (engineBase || !ENGINE_BACKUP || engineSource() === 'home') throw e; mod = await import(ENGINE_BACKUP + file); }
  transportKind = kind;
  return guardTransport(new mod.default({ wisp: wispUrl() }));
}
// The transport reports a socket as open before the far end has answered, and
// the engine drops any error that comes after "open". A socket to a server that
// is down therefore looked connected for ever. Turn a late error into a close.
function guardTransport(tr) {
  const connect = tr.connect.bind(tr);
  tr.connect = (url, protocols, headers, onopen, onmessage, onclose, onerror) => {
    let opened = false, closed = false;
    return connect(url, protocols, headers,
      (...a) => { opened = true; onopen(...a); }, onmessage,
      (code, reason) => { if (!closed) { closed = true; onclose(code, reason); } },
      err => { if (!opened) return onerror(err); if (!closed) { closed = true; onclose(1006, ''); } });
  };
  return tr;
}
// Optional: an address of your own that receives the reason the full engine did not start, the browser's
// name and version, and a few feature checks (no addresses visited, no cookies). Empty = nothing is sent.
const ENGINE_DIAG = '';
function engineReport(reason) {
  if (!ENGINE_DIAG) return;
  try {
    const has = (name, fn) => { try { return name + '=' + (fn() ? 'y' : 'n'); } catch (e) { return name + '=ERR(' + String(e.message).slice(0, 60) + ')'; } };
    const feats = [
      has('regexMod', () => new RegExp('(?i:a)').test('A')), has('regexV', () => new RegExp('[\\p{L}--[a-z]]', 'v').test('A')), has('lookbehind', () => new RegExp('(?<=a)b').test('ab')),
      has('URL.canParse', () => !!URL.canParse), has('hasOwn', () => !!Object.hasOwn), has('at', () => !![].at), has('structuredClone', () => !!window.structuredClone), has('findLast', () => !![].findLast),
      has('toSorted', () => !![].toSorted), has('groupBy', () => !!Object.groupBy), has('withResolvers', () => !!Promise.withResolvers), has('fromAsync', () => !!Array.fromAsync), has('setUnion', () => !!Set.prototype.union),
      has('classStatic', () => (0, eval)('class A { static { } } 1')), has('privateIn', () => (0, eval)('class B { #x; static t(o) { return #x in o; } } 1')), has('topAwaitMod', () => 'noModule' in HTMLScriptElement.prototype),
      has('wasm', () => !!window.WebAssembly), has('wasmStreaming', () => !!WebAssembly.instantiateStreaming), has('sw', () => 'serviceWorker' in navigator), has('BroadcastChannel', () => !!window.BroadcastChannel),
      has('navigationApi', () => !!window.navigation), has('CompressionStream', () => !!window.CompressionStream), has('ReadableStreamAsyncIter', () => !!ReadableStream.prototype[Symbol.asyncIterator]), has('WeakRef', () => !!window.WeakRef),
      has('scramjet', () => !!window.$scramjet), has('controller', () => !!window.$scramjetController),
    ];
    const text = JSON.stringify({ reason, log: window.__engineLog || [], ua: navigator.userAgent, mem: navigator.deviceMemory, cores: navigator.hardwareConcurrency, source: Settings.get('engineFiles'), host: location.host, feats: feats.join(' ') });
    navigator.sendBeacon(ENGINE_DIAG, new Blob([text.slice(0, 2900)], { type: 'text/plain' }));
  } catch {}
}
// Why the engine's files did not start on this device, in words the visitor can pass on.
async function engineFault(base = '') {
  const log = (window.__engineLog || []).slice(0, 3);
  const ver = (/Chrom(?:e|ium)\/(\d+)/.exec(navigator.userAgent) || /Firefox\/(\d+)/.exec(navigator.userAgent) || /Version\/(\d+)/.exec(navigator.userAgent) || [])[0] || 'unknown browser';
  const probe = [];
  for (const f of ['/scram/scramjet.js', '/sjc/controller.api.js']) {
    if (f === '/scram/scramjet.js' ? window.$scramjet : window.$scramjetController) continue;
    try {
      const r = await fetch(base + f, { cache: 'no-store' }), t = await r.text();
      probe.push(f.split('/').pop() + (r.ok && /scramjet/i.test(t.slice(0, 4000)) && t.length > 5000 ? ' downloads fine' : ' answered ' + r.status + ' with ' + (/^\s*</.test(t) ? 'a web page instead of the file' : t.length + ' characters')));
    } catch (e) { probe.push(f.split('/').pop() + ' could not be downloaded'); }
  }
  const blocked = probe.some(p => !p.endsWith('downloads fine'));
  return (blocked ? 'something on this device or its network is stopping the engine files' : 'the engine files arrive but this browser cannot run them') + ' [' + log.concat(probe).join('; ') + '; ' + ver + ']';
}
// The worker that will answer for this page: the newest one, once it is in charge.
async function engineWorker() {
  const reg = await navigator.serviceWorker.register('/sw.js', { scope: '/', updateViaCache: 'none' });
  const fresh = reg.installing || reg.waiting;
  if (fresh && fresh.state !== 'activated') await new Promise(r => { const f = () => { if (fresh.state === 'activated' || fresh.state === 'redundant') { fresh.removeEventListener('statechange', f); r(); } }; fresh.addEventListener('statechange', f); f(); setTimeout(r, 6000); });
  await navigator.serviceWorker.ready;
  if (!navigator.serviceWorker.controller) await new Promise(r => { navigator.serviceWorker.addEventListener('controllerchange', r, { once: true }); setTimeout(r, 3000); });
  const sw = navigator.serviceWorker.controller || reg.active;
  if (!sw) throw new Error('the service worker did not start');
  return sw;
}
// The Full engine could not be used. BYTE carries on with the Basic engine, and always says so:
// a notice with Retry, and a button in the toolbar that stays until Full works again.
function engineFell(why) {
  fullError = why; engine = 'lite'; console.warn('BYTE: using the basic engine: ' + why);
  engineNote();
  if (Settings.get('browseMode') !== 'full') return;
  try { toast('The Full engine could not start, so BYTE is using the Basic engine (' + why + ').', 'Retry', retryFull, why.length > 60 ? 45000 : 15000); } catch {}
}
function engineNote() {
  const b = $('engineBtn'), on = !!fullError && Settings.get('browseMode') === 'full';
  b.hidden = !on;
  b.title = on ? 'Using the Basic engine: the Full engine could not start. Click for details.' : '';
}
let retrying = false;
function retryFull() {
  if (retrying || Settings.get('browseMode') !== 'full') return;
  retrying = true; fullReady = null; fullError = ''; engine = 'full'; engineNote();
  toast('Starting the Full engine again…', null, null, 20000);
  startFull().then(() => {
    retrying = false;
    toast('The Full engine is working.');
    if (active && active.kind === 'lite' && /^https?:/i.test(active.url)) navigate(active, active.url);
  }, () => { retrying = false; });               // engineFell has already said why
}
function startFull() {
  if (fullReady) return fullReady;
  fullReady = (async () => {
    await loadFullScripts();
    if (!('serviceWorker' in navigator)) throw new Error('this address is not secure (needs https or localhost)');
    const [sw, transport] = await Promise.all([engineWorker(), makeTransport()]);
    scramjet = new $scramjetController.Controller({ serviceworker: sw, transport,
      // Worker code inline, not wrapped in a data: address: module workers could not import anything from inside one.
      scramjetConfig: { flags: { encapsulateWorkers: false } },
      config: { prefix: SJ_PREFIX, scramjetPath: engineBase + '/scram/scramjet.js', injectPath: engineBase + '/sjc/controller.inject.js', wasmPath: engineBase + '/scram/scramjet.wasm' } });
    await scramjet.wait();
    workerSockets();
    fetch('/engine-worker.js').then(r => r.ok ? r.text() : '').then(t => { if (/^[\x00-\x7f]*$/.test(t)) workerShimSrc = t; }).catch(() => {});
    // A new worker took over (an update): give it the line to this page again, or every request would stall.
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      const now = navigator.serviceWorker.controller;
      if (!now || now === scramjet.serviceWorkerController) return;
      scramjet.serviceWorkerController = now;
      try { scramjet.setupMessagePort(); } catch (e) { console.warn('BYTE: could not reconnect to the service worker', e); }
    });
  })();
  // A blocked or stuck service worker must not leave every tab waiting forever.
  const started = fullReady;
  // A slow connection gets longer the first time: the engine's files are a few megabytes.
  fullReady = Promise.race([started, new Promise((_, no) => setTimeout(() => no(new Error('the full engine is still starting')), 20000))]);
  fullReady.catch(e => {
    engineReport(e.message || String(e));
    engineFell(e.message || String(e));
  });
  // Late is fine: once the engine is up, use it from the next page on instead of staying on the basic one.
  started.then(() => {
    if (!fullError) return;
    if (Settings.get('browseMode') === 'full') engine = 'full';
    fullError = ''; fullReady = started; engineNote();
    try { toast('The Full engine is ready. Reload the page to use it.', 'Reload page', () => active && /^https?:/i.test(active.url) && navigate(active, active.url)); } catch {}
  }, () => { fullReady = null; });  // A later visit can retry a failed startup.
  return fullReady;
}
// Coming back to the window after the connection was dropped (sleep, network change): start a fresh one.
let transportAt = Date.now();
addEventListener('online', () => { transportAt = 0; });
addEventListener('visibilitychange', () => {
  if (document.hidden || !scramjet || Date.now() - transportAt < 10 * 60000) return;
  transportAt = Date.now();
  makeTransport().then(t => scramjet.setTransport(t)).catch(() => {});
});
// A page asked for a new window (window.open, or a link meant for a new tab):
// it becomes a BYTE tab instead of a browser window outside BYTE.
// Returns the new tab's window, as window.open would.
function pageOpens(url, openerWin, fromGeForce) {
  if (tabs.length >= 40) return null;
  const t = newTab();
  t.byScript = true; t.openerWin = openerWin || null;
  t.geforceSession = fromGeForce || isGeForcePlay(url);
  if (!makeFrame(t, 'full')) {
    if (url) navigate(t, url, t.geforceSession);
    return null;
  }
  if (url) navigate(t, url, t.geforceSession);
  return t.frame.contentWindow;
}
// The same for a Server rewrite tab. Its page calls this directly (client.js): the
// new tab's window is handed back at once, so the page that asked can talk to it
// and the new page knows who opened it. Sign-in windows depend on both.
// The server is told which page asked, so the site sees it as where the visitor came from (the frame itself is moved by BYTE).
function liteSend(t, url, fromWin) {
  const from = realOf(fromWin);
  t.url = url; t.title = hostOf(url); t.loading = true; t.oldDoc = null; t.navAt = performance.now();
  t.cameFrom = /^https?:/i.test(from) ? from : '';
  t.frame.src = t.cameFrom ? '/__px/go?to=' + encodeURIComponent(url) + '&from=' + encodeURIComponent(t.cameFrom) : P + url;
  setIcon(t); render(t);
}
function liteTabOf(win) { return tabs.find(x => x.kind === 'lite' && x.frame && x.frame.contentWindow === win) || null; }
window.__byteLite = {
  open(fromWin, url, noOpener) {
    const from = liteTabOf(fromWin);
    if (!from || tabs.length >= 40) return null;
    if (url && !/^https?:\/\//i.test(url)) return null;
    const t = newTab();
    t.byScript = true; t.openerWin = noOpener ? null : fromWin;
    t.geforceSession = !!from.geforceSession || isGeForcePlay(url);
    makeFrame(t, 'lite');
    t.frame.hidden = t !== active; t.frame.inert = false;
    if (url) liteSend(t, url, fromWin); else { setIcon(t); render(t); }
    return t.frame.contentWindow;
  },
  // A page sends another tab somewhere (the pop-up it opened, usually to the sign-in page).
  go(win, url, fromWin) {
    const t = liteTabOf(win);
    if (!t || !/^https?:\/\//i.test(url)) return false;
    liteSend(t, url, fromWin);
    return true;
  },
  cameFrom(win) { const t = liteTabOf(win); return (t && t.cameFrom) || ''; },
  // Who opened this tab (null for a tab the person opened), and whether a page may close it.
  openerOf(win) { const t = liteTabOf(win); try { return t && t.openerWin && !t.openerWin.closed ? t.openerWin : null; } catch { return null; } },
  byScript(win) { const t = liteTabOf(win); return !!(t && t.byScript); },
  close(win) { const t = liteTabOf(win); if (t && t.byScript) setTimeout(() => closeTab(t), 0); },
};
// Every worker a page starts also loads BYTE's repairs for workers (engine-worker.js).
// Worker sockets: a worker inside a proxied page cannot reach the network
// itself (engine-worker.js), so this window opens its WebSockets for it.
function workerSockets() {
  if (!window.BroadcastChannel) return;
  const bc = new BroadcastChannel('byte:ws:' + scramjet.id), socks = new Map();    // id -> { send, close, seen }
  const drop = (id, how) => { const s = socks.get(id); if (!s) return; socks.delete(id); if (how) { try { s.close(1001, ''); } catch {} } };
  bc.onmessage = async e => {
    const m = e.data && e.data.$scramjet$data !== undefined ? e.data.$scramjet$data : e.data;      // the engine wraps what a worker posts
    if (!m || typeof m !== 'object') return;
    if (m.t === 'alive' && Array.isArray(m.ids)) { for (const id of m.ids) { const s = socks.get(id); if (s) s.seen = Date.now(); } return; }
    if (typeof m.id !== 'string') return;
    const id = m.id;
    if (m.t === 'open') {
      let u, origin = '';
      try { u = new URL(m.url); origin = new URL(m.origin).origin; } catch {}
      if (!u || !/^wss?:$/.test(u.protocol) || !/^https?:/.test(origin) || socks.has(id) || socks.size >= 200) return bc.postMessage({ t: 'error', id });
      const headers = [['User-Agent', navigator.userAgent], ['Origin', origin]];
      try { const ck = scramjet.cookieJar.getCookies(new URL(u.href.replace(/^ws/, 'http')), false); if (ck) headers.push(['Cookie', ck]); } catch {}
      try {
        const [send, close] = scramjet.transport.connect(u, Array.isArray(m.protocols) ? m.protocols.map(String) : [], headers,
          (protocol, extensions) => bc.postMessage({ t: 'opened', id, protocol, extensions }),
          async data => { if (data instanceof Blob) data = await data.arrayBuffer(); if (socks.has(id)) bc.postMessage({ t: 'data', id, data }); },
          (code, reason) => { drop(id); bc.postMessage({ t: 'closed', id, code, reason }); },
          () => { drop(id); bc.postMessage({ t: 'error', id }); });
        socks.set(id, { send, close, seen: Date.now() });
      } catch (err) { console.warn('BYTE: worker socket not opened', err); bc.postMessage({ t: 'error', id }); }
    } else if (m.t === 'send') { const s = socks.get(id); if (s) { try { s.send(m.data); } catch {} } }
    else if (m.t === 'close') { const s = socks.get(id); if (s) { try { s.close(m.code === undefined ? 1000 : m.code, m.reason || ''); } catch {} } }
  };
  // A worker that was shut down cannot say goodbye: close what it left open.
  setInterval(() => { const old = Date.now() - 35000; for (const [id, s] of socks) if (s.seen < old) drop(id, true); }, 15000);
}
// The repairs are added to the end of the engine's own start-up script for the
// worker: anything loaded later would be treated as one of the site's files.
let workerShimSrc = '';
function workerShim(sj) {
  const wrap = c => {
    const make = c && c.interface && c.interface.getWorkerInjectScripts;
    if (!make || make.byte) return c;
    c.interface.getWorkerInjectScripts = (meta, type, script) => {
      const out = make(meta, type, script);
      if (!workerShimSrc) return out;
      const mark = 'data:text/javascript;charset=utf-8;base64,', at = out.lastIndexOf(mark);
      if (at < 0) return out;
      const end = out.indexOf('"', at);
      try { return out.slice(0, at + mark.length) + btoa(atob(out.slice(at + mark.length, end)) + '\n;' + workerShimSrc) + out.slice(end); } catch { return out; }
    };
    c.interface.getWorkerInjectScripts.byte = true;
    return c;
  };
  try { wrap(sj.fetchHandler.context); } catch {}                 // the copy the engine made when the frame was created
  const d = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(sj), 'context');
  if (d && d.get) Object.defineProperty(sj, 'context', { configurable: true, get() { return wrap(d.get.call(this)); } });
}
// The page shown in a tab when the full engine could not load a site.
function fullErrorPage(err) {
  const raw = String((err && err.message) || err || '');
  const [msg, hint] =
    /resolve|ENOTFOUND|name not|dns/i.test(raw) ? ['That site could not be found', 'Check the address for typos.'] :
    /timed? ?out|timeout/i.test(raw) ? ['The site took too long to answer', 'The site may be slow or down.'] :
    /refused|connect|unreachable|reset|closed|ECONN/i.test(raw) ? ['The site refused the connection', 'The site may be down, or it may not exist at that address.'] :
    /block|private|forbidden|not allowed/i.test(raw) ? ['BYTE does not open that address', 'BYTE does not open addresses on private networks.'] :
    /ssl|tls|certificate/i.test(raw) ? ['A secure connection to the site could not be made', 'The site\'s security certificate may be out of date.'] :
    ['The page could not be loaded', 'Check the address for typos.'];
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Can't open page</title>
<style>body{font:15px/1.5 system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;background:#070c18;color:#eef3ff}
main{max-width:440px;padding:28px;text-align:center}h1{font-size:21px;margin:0 0 8px}p{margin:0;color:#a9b6d0}small{display:block;margin-top:14px;color:#6f7d99}
button{margin-top:20px;font:inherit;font-weight:600;padding:10px 22px;border:0;border-radius:12px;color:#03101d;background:linear-gradient(#4d96ff,#1f9fdb);cursor:pointer}</style>
<main><h1>Can't open this page</h1><p>${msg}.</p><button onclick="location.reload()">Try again</button><small>${hint}</small></main>`;
}
// The real address a full-engine tab is showing.
function fullUrl(t) {
  try { return sjReal(t.frame.contentWindow.location.href, t.sj); } catch { return ''; }
}
// Turns one of the engine's internal addresses back into the site's own. A
// window that a page opened empty and then filled is served through the frame
// of the page that opened it, so every frame is tried, the tab's own first.
function sjReal(href, own) {
  for (const f of [own, ...(scramjet ? scramjet.frames : [])]) {
    if (!f) continue;
    try { if (href.startsWith(location.origin + f.prefix) || href.startsWith(String(f.prefix))) return $scramjet.unrewriteUrl(href, f.context); } catch {}
  }
  return '';
}
// ---- Repairs to the engine itself (Scramjet 2.1.0), applied to every page and frame ----
// Kept here, outside the engine's files, so an engine update cannot silently drop them.
const fixedWins = new WeakSet(), natives = new WeakMap();
// Before the engine changes the page's window: keep the browser's own versions.
function engineKeep(w) {
  // Keyed by the document: a frame keeps the same window object from one page to the next.
  if (natives.has(w.document)) return;
  const keep = { toString: w.Function.prototype.toString, open: w.open, close: w.close };
  try { keep.xhrOpen = w.XMLHttpRequest.prototype.open; keep.xhrSend = w.XMLHttpRequest.prototype.send; keep.xhrUrlGet = Object.getOwnPropertyDescriptor(w.XMLHttpRequest.prototype, 'responseURL').get; } catch {}
  try { const d = Object.getOwnPropertyDescriptor(w.Element.prototype, 'innerHTML'); keep.innerGet = d.get; keep.innerSet = d.set; } catch {}
  try { keep.cwGet = Object.getOwnPropertyDescriptor(w.HTMLIFrameElement.prototype, 'contentWindow').get; const d = Object.getOwnPropertyDescriptor(w.CharacterData.prototype, 'data'); keep.dataGet = d.get; keep.dataSet = d.set; } catch {}
  for (const [P2, names] of [[w.Node.prototype, ['appendChild', 'insertBefore', 'replaceChild']], [w.Element.prototype, ['append', 'prepend', 'replaceChildren', 'after', 'before', 'replaceWith', 'insertAdjacentElement']]]) for (const n of names) keep['ins:' + n] = P2[n];
  try { keep.swGet = Object.getOwnPropertyDescriptor(w.Navigator.prototype, 'serviceWorker').get; keep.fetch = w.fetch; keep.beacon = w.Navigator.prototype.sendBeacon; } catch {}
  keep.getAttr = w.Element.prototype.getAttribute; keep.setAttr = w.Element.prototype.setAttribute;
  try { keep.cookieSet = Object.getOwnPropertyDescriptor(w.Document.prototype, 'cookie').set; } catch {}
  try { keep.referrerGet = Object.getOwnPropertyDescriptor(w.Document.prototype, 'referrer').get; keep.referrer = keep.referrerGet.call(w.document); } catch {}
  try { keep.local = w.localStorage; keep.localStorageGet = (Object.getOwnPropertyDescriptor(w, 'localStorage') || {}).get; } catch {}
  try { keep.session = w.sessionStorage; keep.sessionStorageGet = (Object.getOwnPropertyDescriptor(w, 'sessionStorage') || {}).get; } catch {}
  natives.set(w.document, keep);
}
// After the engine has set the window up.
function engineRepair(ctx, tab) {
  const w = ctx.window, client = ctx.client, keep = natives.get(w.document);
  if (!keep || keep.done) return;
  keep.done = true;
  if (ctx.isTopLevel) try { EventTarget.prototype.addEventListener.call(w, 'keydown', e => { if (tab === active) pageKey(e); }); } catch {}
  if (window.__engineDebug && ctx.isTopLevel) window.__engineDebug.client = client;      // only for scripts/engine-check
  const looks = new w.WeakMap();                 // our stand-in -> the browser function it replaces
  // Our functions are made in BYTE's window; give them the page's own Function prototype so they are indistinguishable there.
  const stand = (fn, native) => { try { w.Object.setPrototypeOf(fn, w.Function.prototype); } catch {} looks.set(fn, native); return fn; };
  const getter = (name, fn) => w.Object.getOwnPropertyDescriptor({ get [name]() { return fn.call(this); } }, name).get;

  // 1. Function text. The engine undoes its own changes when a page reads a
  // function's source, but counts in bytes where the text is counted in
  // characters, so any function containing an accented letter, a symbol or an
  // emoji came back mangled. Sites that cache or re-run their own source broke.
  const nativeText = keep.toString, engineText = w.Function.prototype.toString;
  const enc = new TextEncoder();
  const TAG = '/*scramtag ';
  const unrewrite = (raw) => {
    const at = raw.indexOf(TAG), close = at < 0 ? -1 : raw.indexOf('*/', at);
    if (close < 0) return null;
    const parts = raw.slice(at + 2, close).split(' ');
    if (parts.length !== 3 || !Number.isSafeInteger(+parts[1])) return null;
    const maps = client.box && client.box.sourcemaps && client.box.sourcemaps[parts[2]];
    if (!maps) return null;
    // Character position for every byte position inside this function.
    const bytes = enc.encode(raw), toChar = new Uint32Array(bytes.length + 1);
    for (let i = 0, b = 0; i < raw.length; i++) {
      const c = raw.charCodeAt(i);
      const n = c < 0x80 ? 1 : c < 0x800 ? 2 : (c >= 0xd800 && c <= 0xdbff && i + 1 < raw.length) ? 4 : 3;
      for (let k = 0; k < n; k++) toChar[b + k] = i;
      b += n;
      if (n === 4) i++;
      toChar[b] = i + 1;
    }
    const byteAt = i => { let lo = 0, hi = bytes.length; while (lo < hi) { const m = (lo + hi) >> 1; if (toChar[m] < i) lo = m + 1; else hi = m; } return lo; };
    const start = +parts[1] - byteAt(at), end = start + bytes.length;
    let out = '', last = 0;
    for (const r of maps) {
      if (r.start < start) continue;
      const rEnd = r.type === 0 ? r.start + r.size : r.end;
      if (rEnd >= end) break;
      out += raw.slice(last, toChar[r.start - start]);
      if (r.type === 1) out += r.str;
      last = toChar[rEnd - start];
    }
    return (out + raw.slice(last)).replace(TAG + parts[1] + ' ' + parts[2] + '*/', '');
  };
  const fixedText = stand({ toString() {
    if (looks.has(this)) return nativeText.call(looks.get(this));
    let raw;
    try { raw = nativeText.call(this); } catch { return engineText.call(this); }      // not a function, or one of the engine's stand-ins
    if (raw.indexOf(TAG) < 0) return engineText.call(this);
    let plain = true;
    for (let i = 0; i < raw.length; i++) if (raw.charCodeAt(i) > 127) { plain = false; break; }
    if (plain) return engineText.call(this);                                            // the engine gets these right
    try { const fixed = unrewrite(raw); return fixed === null ? engineText.call(this) : fixed; } catch { return engineText.call(this); }
  } }.toString, nativeText);
  try { w.Object.defineProperty(w.Function.prototype, 'toString', { value: fixedText, writable: true, configurable: true, enumerable: false }); } catch (e) { console.warn('BYTE: function text repair not applied', e); }

  // 2. Site storage. Every site's localStorage lives in BYTE's own, under
  // "host@key". The engine's version returned a value from key(), cleared
  // nothing on clear(), could not delete, gave null for unknown properties and
  // let "a.com" see keys of "a.com.other". This one behaves like the real thing.
  const SP = w.Storage && w.Storage.prototype;
  if (SP && (keep.local || keep.session)) {
    const prefix = () => client.url.host + '@';
    const real = new w.WeakMap();                // our stand-in -> the browser's storage
    const mine = t => { const p = prefix(), out = []; for (let i = 0; i < t.length; i++) { const k = t.key(i); if (k !== null && k.startsWith(p)) out.push(k.slice(p.length)); } return out; };
    const orig = { getItem: SP.getItem, setItem: SP.setItem, removeItem: SP.removeItem, clear: SP.clear, key: SP.key, length: w.Object.getOwnPropertyDescriptor(SP, 'length') };
    const ops = {
      getItem(t, k) { return orig.getItem.call(t, prefix() + k); },
      setItem(t, k, v) { orig.setItem.call(t, prefix() + k, v); },
      removeItem(t, k) { orig.removeItem.call(t, prefix() + k); },
      clear(t) { for (const k of mine(t)) orig.removeItem.call(t, prefix() + k); },
      key(t, n) { const ks = mine(t); n = n >>> 0; return n < ks.length ? ks[n] : null; },
    };
    // Storage.prototype methods also work when called on our stand-in directly.
    for (const name of w.Object.keys(ops)) {
      const native = orig[name], need = native.length;
      const fn = { [name](...args) {
        const t = real.get(this);
        if (!t) return native.apply(this, args);
        if (args.length < need) throw new w.TypeError(`Failed to execute '${name}' on 'Storage': ${need} argument${need > 1 ? 's' : ''} required, but only ${args.length} present.`);
        return ops[name](t, ...(name === 'key' ? [args[0]] : args.slice(0, need).map(String)));
      } }[name];
      try { w.Object.defineProperty(SP, name, { value: stand(fn, native), writable: true, configurable: true, enumerable: true }); } catch {}
    }
    try { w.Object.defineProperty(SP, 'length', { configurable: true, enumerable: true, get: stand(getter('length', function () { const t = real.get(this); return t ? mine(t).length : orig.length.get.call(this); }), orig.length.get) }); } catch {}
    const handler = {
      get(t, prop, self) {
        if (typeof prop === 'symbol') return w.Reflect.get(t, prop);
        if (prop in SP) return prop === 'length' ? mine(t).length : w.Reflect.get(SP, prop, self);     // the real methods win over stored keys, as in a browser
        const v = ops.getItem(t, prop);
        return v === null ? undefined : v;
      },
      set(t, prop, value) { if (typeof prop === 'symbol') return w.Reflect.set(t, prop, value); ops.setItem(t, prop, String(value)); return true; },
      has(t, prop) { return typeof prop === 'symbol' ? w.Reflect.has(t, prop) : prop in SP || ops.getItem(t, prop) !== null; },
      deleteProperty(t, prop) { if (typeof prop !== 'symbol') ops.removeItem(t, prop); return true; },
      ownKeys(t) { return mine(t); },
      getOwnPropertyDescriptor(t, prop) {
        if (typeof prop === 'symbol') return undefined;
        const v = ops.getItem(t, prop);
        return v === null ? undefined : { value: v, writable: true, enumerable: true, configurable: true };
      },
      defineProperty(t, prop, d) { if (typeof prop === 'symbol') return false; ops.setItem(t, prop, String(d.value)); return true; },
    };
    for (const [name, t] of [['localStorage', keep.local], ['sessionStorage', keep.session]]) {
      if (!t) continue;
      const px = new w.Proxy(t, handler); real.set(px, t);
      const g = stand(getter(name, () => px), keep[name + 'Get'] || nativeText);
      try { w.Object.defineProperty(w, name, { get: g, set: undefined, configurable: true, enumerable: true }); } catch (e) { console.warn('BYTE: storage repair not applied', e); }
    }
  }

  // 2b. Cookies a page sets itself. The engine tells its request side about
  // them a moment later, so a request made straight after (a login form's
  // anti-forgery cookie, a consent choice) went out without the cookie.
  try {
    const cd = w.Object.getOwnPropertyDescriptor(w.Document.prototype, 'cookie');
    w.Object.defineProperty(w.Document.prototype, 'cookie', { configurable: true, enumerable: true, get: cd.get,
      set: stand(w.Object.getOwnPropertyDescriptor({ set cookie(v) { cd.set.call(this, v); try { scramjet.cookieJar.setCookies(String(v), client.url); } catch {} } }, 'cookie').set, keep.cookieSet || nativeText) });
  } catch {}

  // 2c. Requests that make the page wait for the answer (old-style
  // "synchronous" ones). The engine cannot do these at all and threw an
  // error. They go through BYTE's server-side fetcher instead.
  try {
    const XP = w.XMLHttpRequest.prototype, eOpen = XP.open, eSend = XP.send, syncUrl = new w.WeakMap();
    const urlD = w.Object.getOwnPropertyDescriptor(XP, 'responseURL');
    XP.open = stand({ open(method, url, async) {
      if (arguments.length < 3 || async !== false) { syncUrl.delete(this); return eOpen.apply(this, arguments); }
      const to = new URL(String(url), client.url.href);
      if (!/^https?:$/.test(to.protocol)) return eOpen.apply(this, arguments);
      syncUrl.set(this, to.href);
      return keep.xhrOpen.call(this, method, location.origin + P + to.href, false);
    } }.open, keep.xhrOpen);
    XP.send = stand({ send(body) { return syncUrl.has(this) ? keep.xhrSend.call(this, body) : eSend.apply(this, arguments); } }.send, keep.xhrSend);
    if (urlD && urlD.get) w.Object.defineProperty(XP, 'responseURL', { configurable: true, enumerable: true, get: stand(getter('responseURL', function () { return syncUrl.has(this) ? syncUrl.get(this) : urlD.get.call(this); }), keep.xhrUrlGet || nativeText) });
  } catch (e) { console.warn('BYTE: waiting-request repair not applied', e); }

  // 2d. Shadow roots. Markup put into one with innerHTML was not prepared by
  // the engine, so its links and pictures pointed at BYTE instead of the site.
  try {
    const SRP = w.ShadowRoot.prototype, sd = w.Object.getOwnPropertyDescriptor(SRP, 'innerHTML');
    const through = () => w.document.createElement('template');
    if (sd && sd.set && keep.innerGet && keep.innerSet) {
      w.Object.defineProperty(SRP, 'innerHTML', { configurable: true, enumerable: true,
        get: stand(getter('innerHTML', function () { const t = through(); keep.innerSet.call(t, sd.get.call(this)); return t.innerHTML; }), sd.get),
        set: stand(w.Object.getOwnPropertyDescriptor({ set innerHTML(v) { const t = through(); t.innerHTML = v; sd.set.call(this, keep.innerGet.call(t)); } }, 'innerHTML').set, sd.set) });
      if (SRP.setHTMLUnsafe) { const raw = SRP.setHTMLUnsafe; SRP.setHTMLUnsafe = stand({ setHTMLUnsafe(v) { const t = through(); t.innerHTML = v; return raw.call(this, keep.innerGet.call(t)); } }.setHTMLUnsafe, raw); }
    }
  } catch (e) { console.warn('BYTE: shadow root repair not applied', e); }

  // 2e. A "refresh" instruction a script adds to the page (meta http-equiv)
  // sent the tab to BYTE's own address instead of the site's.
  try {
    const fixRefresh = el => {
      if ((keep.getAttr.call(el, 'http-equiv') || '').toLowerCase() !== 'refresh') return;
      const m = /^(\s*\d+(?:\.\d*)?\s*[;,]?\s*(?:url\s*=\s*)?)(['"]?)(.*?)\2\s*$/i.exec(keep.getAttr.call(el, 'content') || '');
      if (!m || !m[3] || m[3].startsWith(location.origin + SJ_PREFIX)) return;
      try { keep.setAttr.call(el, 'content', m[1] + client.rewriteUrl(new URL(m[3], client.url.href).href)); } catch {}
    };
    const eSet = w.Element.prototype.setAttribute;
    w.Element.prototype.setAttribute = stand({ setAttribute(name, value) {
      const r = eSet.apply(this, arguments);
      if (this.localName === 'meta') { const n = String(name).toLowerCase(); if (n === 'content' || n === 'http-equiv') fixRefresh(this); }
      return r;
    } }.setAttribute, keep.setAttr);
    for (const prop of ['content', 'httpEquiv']) {
      const d = w.Object.getOwnPropertyDescriptor(w.HTMLMetaElement.prototype, prop);
      if (!d || !d.set) continue;
      w.Object.defineProperty(w.HTMLMetaElement.prototype, prop, { configurable: true, enumerable: true, get: d.get,
        set: stand(w.Object.getOwnPropertyDescriptor({ set [prop](v) { d.set.call(this, v); fixRefresh(this); } }, prop).set, d.set) });
    }
  } catch (e) { console.warn('BYTE: refresh repair not applied', e); }

  // 2f. Ways around the proxy. Anything a page loads must go through BYTE;
  // these three slipped out and were fetched by the visitor's own browser,
  // straight from the site (seen on Wikipedia and on a games site).
  try {
    const SJ = Symbol.for('scramjet client global');
    const css = text => { try { return $scramjet.rewriteCss(String(text), client.context, client.meta); } catch { return String(text); } };
    const inStyle = n => { const p = n && n.parentNode; return !!p && p.localName === 'style' && p.namespaceURI === 'http://www.w3.org/1999/xhtml'; };
    // (a) A fresh, empty frame is a clean window: scripts add one to borrow
    // its untouched fetch. Hand it to the engine the moment it exists.
    const blank = f => { const src = keep.getAttr.call(f, 'src'); return !keep.getAttr.call(f, 'srcdoc') && (src === null || /^\s*(about:blank|javascript:|$)/i.test(src)); };
    const adopt = f => { try { if (!blank(f)) return; const cw = keep.cwGet.call(f); if (cw && !(SJ in cw)) client.init.hookSubcontext(cw); } catch {} };
    const framesIn = n => !n || (n.nodeType !== 1 && n.nodeType !== 11) ? [] : n.localName === 'iframe' ? [n] : n.firstElementChild ? [...n.querySelectorAll('iframe')] : [];
    // Chrome does not put an empty frame under the service worker, so what it
    // loads never reaches the engine. Its request tools become the page's own.
    const routed = new WeakSet();
    const reroute = cw => { try {
      const doc = cw.document;
      if (routed.has(doc)) return;
      const sw = keep.swGet && keep.swGet.call(cw.navigator);
      if (sw && sw.controller) return;
      routed.add(doc);
      for (const n of ['XMLHttpRequest', 'WebSocket', 'EventSource', 'Image', 'Audio', 'Worker', 'SharedWorker', 'Request']) if (w[n]) cw[n] = w[n];
      cw.fetch = stand({ fetch() { return w.fetch.apply(w, arguments); } }.fetch, keep.fetch);
      cw.Navigator.prototype.sendBeacon = stand({ sendBeacon() { return w.navigator.sendBeacon.apply(w.navigator, arguments); } }.sendBeacon, keep.beacon);
    } catch {} };
    const adoptAll = f => { adopt(f); try { if (blank(f)) { const cw = keep.cwGet.call(f); if (cw) reroute(cw); } } catch {} };
    for (const prop of ['contentWindow', 'contentDocument']) {
      const d = w.Object.getOwnPropertyDescriptor(w.HTMLIFrameElement.prototype, prop);
      if (d && d.get) w.Object.defineProperty(w.HTMLIFrameElement.prototype, prop, { configurable: true, enumerable: true, get: stand(getter(prop, function () { const r = d.get.call(this); if (r) adoptAll(this); return r; }), d.get) });
    }
    // Frames the page's own HTML brings. The observer is built inside the page on purpose:
    // if BYTE's code is the first to touch one of a page's elements, Chrome builds that
    // element with BYTE's untouched functions and the engine never sees what it does.
    try {
      const watch = new w.Function('each', 'return new MutationObserver(function (list) { for (var i = 0; i < list.length; i++) { var a = list[i].addedNodes; for (var j = 0; j < a.length; j++) each(a[j]); } });');
      watch(n => { for (const f of framesIn(n)) adoptAll(f); }).observe(w.document, { childList: true, subtree: true });
    } catch {}
    // Setters the engine does not watch: the address went in as written.
    const URLISH = new Set(['src', 'href', 'srcset', 'imagesrcset', 'data', 'poster', 'action', 'formaction', 'style', 'srcdoc', 'background', 'ping', 'content', 'http-equiv']);
    for (const C of ['HTMLImageElement', 'HTMLSourceElement']) {
      const d = w[C] && w.Object.getOwnPropertyDescriptor(w[C].prototype, 'srcset');
      if (d && d.set) w.Object.defineProperty(w[C].prototype, 'srcset', { configurable: true, enumerable: true, get: d.get, set: stand(w.Object.getOwnPropertyDescriptor({ set srcset(v) { this.setAttribute('srcset', v); } }, 'srcset').set, d.set) });
    }
    for (const name of ['setAttributeNode', 'setAttributeNodeNS']) {
      const raw = w.Element.prototype[name];
      w.Element.prototype[name] = stand({ [name](attr) {
        try { if (attr && attr.namespaceURI === null && !attr.ownerElement && URLISH.has(attr.name)) { const old = this.getAttributeNode(attr.name); this.setAttribute(attr.name, attr.value); return old; } } catch {}
        return raw.apply(this, arguments);
      } }[name], raw);
    }
    {
      const d = w.Object.getOwnPropertyDescriptor(w.Attr.prototype, 'value');
      w.Object.defineProperty(w.Attr.prototype, 'value', { configurable: true, enumerable: true, get: d.get, set: stand(w.Object.getOwnPropertyDescriptor({ set value(v) { const el = this.ownerElement; if (el && this.namespaceURI === null && URLISH.has(this.name)) el.setAttribute(this.name, v); else d.set.call(this, v); } }, 'value').set, d.set) });
    }
    // (b) Styles written into a <style> element as text nodes kept the site's real addresses.
    const styleText = (parent, n) => { if (parent.localName !== 'style' || parent.namespaceURI !== 'http://www.w3.org/1999/xhtml') return n; if (typeof n === 'string') return css(n); if (n && n.nodeType === 3) { try { keep.dataSet.call(n, css(keep.dataGet.call(n))); } catch {} } return n; };
    const wrapInsert = (proto, name, nodeArgs) => {
      const raw = proto[name];
      if (typeof raw !== 'function') return;
      proto[name] = stand({ [name](...args) {
        let found = [];
        for (let i = 0; i < args.length; i++) { if (nodeArgs !== 'all' && i >= nodeArgs) break; args[i] = styleText(this, args[i]); const f = framesIn(args[i]); if (f.length) found = found.concat(f); }
        const r = raw.apply(this, args);
        for (const f of found) adoptAll(f);
        return r;
      } }[name], natives.get(w.document)['ins:' + name] || raw);
    };
    wrapInsert(w.Node.prototype, 'appendChild', 1); wrapInsert(w.Node.prototype, 'insertBefore', 1); wrapInsert(w.Node.prototype, 'replaceChild', 1);
    for (const P2 of [w.Element.prototype, w.Document.prototype, w.DocumentFragment.prototype]) for (const name of ['append', 'prepend', 'replaceChildren']) wrapInsert(P2, name, 'all');
    for (const name of ['after', 'before', 'replaceWith']) wrapInsert(w.Element.prototype, name, 'all');
    wrapInsert(w.Element.prototype, 'insertAdjacentElement', 2);
    // Text already inside a <style> that a script then changes.
    const CD = w.CharacterData.prototype;
    w.Object.defineProperty(CD, 'data', { configurable: true, enumerable: true, get: keep.dataGet, set: stand(w.Object.getOwnPropertyDescriptor({ set data(v) { keep.dataSet.call(this, inStyle(this) ? css(v) : v); } }, 'data').set, keep.dataSet) });
    const rawAppend = CD.appendData;
    CD.appendData = stand({ appendData(v) { return rawAppend.call(this, inStyle(this) ? css(v) : v); } }.appendData, rawAppend);
    for (const prop of ['nodeValue', 'textContent']) {
      const d = w.Object.getOwnPropertyDescriptor(w.Node.prototype, prop);
      w.Object.defineProperty(w.Node.prototype, prop, { configurable: true, enumerable: true, get: d.get, set: stand(w.Object.getOwnPropertyDescriptor({ set [prop](v) { d.set.call(this, this.nodeType === 3 && inStyle(this) && v !== null ? css(v) : v); } }, prop).set, d.set) });
    }
    // (c) "Sign in with Google" built into the browser itself asks Google
    // directly, outside any page. It cannot go through BYTE, so it is declined;
    // sites then fall back to their ordinary sign-in button.
    if (w.CredentialsContainer && w.CredentialsContainer.prototype.get) {
      const rawGet = w.CredentialsContainer.prototype.get;
      w.CredentialsContainer.prototype.get = stand({ get(options) {
        if (options && typeof options === 'object' && options.identity) return w.Promise.reject(new w.DOMException('Federated sign-in is not available here.', 'NetworkError'));
        return rawGet.apply(this, arguments);
      } }.get, rawGet);
    }
  } catch (e) { console.warn('BYTE: proxy-bypass repairs not applied', e); }

  // 3. Where the visitor came from. The engine only knew the address when the
  // same document asked twice, so document.referrer was always empty. The
  // browser itself still knows the previous page: translate its address back.
  if (keep.referrer !== undefined) {
    let ref = '';
    try {
      if (keep.referrer.startsWith(location.origin + SJ_PREFIX)) {
        const from = new URL(sjReal(keep.referrer, tab && tab.sj)), here = client.url;
        from.hash = ''; from.username = ''; from.password = '';
        // The browser's default rule: the whole address within a site, only the site's name across sites, nothing from https to http.
        if (/^https?:$/.test(from.protocol) && !(from.protocol === 'https:' && here.protocol === 'http:')) ref = from.origin === here.origin ? from.href : from.origin + '/';
      }
    } catch {}
    const d = w.Object.getOwnPropertyDescriptor(w.Document.prototype, 'referrer');
    try { w.Object.defineProperty(w.Document.prototype, 'referrer', { get: stand(getter('referrer', function () { return this === w.document ? ref : d.get.call(this); }), keep.referrerGet), configurable: true, enumerable: true }); } catch {}
  }

  // 4. New windows. window.open and links meant for a new tab used to open a
  // real browser window showing the engine's internal address, outside BYTE.
  const engineOpen = w.open, real = u => { try { return new URL(String(u), client.url.href).href; } catch { return ''; } };
  const ownTarget = name => { name = String(name || '').toLowerCase(); return name === '_self' || name === '_top' || name === '_parent' || name === '_unfencedtop'; };
  const framed = name => { try { return !!name && name !== '_blank' && (w.name === name || !!w.document.querySelector('iframe[name="' + w.CSS.escape(name) + '"],frame[name="' + w.CSS.escape(name) + '"]')); } catch { return false; } };
  try {
    w.open = stand({ open(url, target, features) {
      if (ownTarget(target) || framed(String(target || ''))) return engineOpen.apply(this, arguments);
      // As in a browser: only in answer to something the person did (stops pop-up spam).
      if (w.navigator.userActivation && !w.navigator.userActivation.isActive) return null;
      const to = url === undefined || url === null || String(url) === '' || String(url) === 'about:blank' ? '' : real(url);
      if (to && !/^https?:/i.test(to)) return null;
      const noOpener = /(^|,)\s*(noopener|noreferrer)\s*(=|,|$)/i.test(String(features || ''));
      const win = pageOpens(to, noOpener ? null : w, tab?.geforceSession);
      if (!win) return null;
      // An empty window the page fills in later: let the engine look after it too.
      if (!to) { try { client.init.hookSubcontext(win); const made = tabs.find(x => x.frame && x.frame.contentWindow === win); if (made && tab) made.viaSj = tab.sj; } catch (e) { console.warn('BYTE: empty new window not prepared', e); } }
      return noOpener ? null : win;
    } }.open, keep.open);
  } catch (e) { console.warn('BYTE: new-window repair not applied', e); }
  const linkClick = e => {
    if (e.defaultPrevented || (e.type === 'click' ? e.button !== 0 : e.button !== 1)) return;
    let a = null;
    for (const n of e.composedPath()) { if (n && n.nodeType === 1 && (n.localName === 'a' || n.localName === 'area') && n.hasAttribute('href')) { a = n; break; } }
    if (!a) return;
    let target = a.getAttribute('target');
    if (target === null) { const b = w.document.querySelector('base[target]'); target = b ? b.getAttribute('target') : ''; }
    const aside = e.type === 'auxclick' || e.ctrlKey || e.metaKey || e.shiftKey;
    if (!aside && (!target || ownTarget(target) || framed(target))) return;
    const to = real(a.getAttribute('href'));
    if (!/^https?:/i.test(to) || a.hasAttribute('download')) return;
    e.preventDefault();
    const rel = (a.getAttribute('rel') || '').toLowerCase().split(/\s+/);
    const prev = active, win = pageOpens(to, rel.includes('opener') && !aside ? w : null, tab?.geforceSession);
    if (aside && !e.shiftKey && win && prev) show(prev);                // Ctrl-click and middle-click open in the background
  };
  w.addEventListener('click', linkClick); w.addEventListener('auxclick', linkClick);
  // A tab that a page opened can be closed by a page, and knows who opened it.
  if (ctx.isTopLevel && tab && tab.byScript) {
    try { w.close = stand({ close() { closeTab(tab); } }.close, keep.close); } catch {}
    const from = tab.openerWin;
    if (from) { let gone = false; try { w.Object.defineProperty(w, 'opener', { get: stand(getter('opener', () => { try { return gone || from.closed ? null : from; } catch { return null; } }), nativeText), set: stand(w.Object.getOwnPropertyDescriptor({ set opener(v) { if (v === null) gone = true; } }, 'opener').set, nativeText), configurable: true, enumerable: true }); } catch {} }
  }
}

// Fixes applied to every page (and frame inside it) the full engine shows, before the page's own scripts run.
function fullFix(w) {
  if (!w || !w.document || fixedWins.has(w.document)) return;
  fixedWins.add(w.document);
  engineKeep(w);
  // While the person is typing in the browser's address bar, the page may not
  // pull keyboard focus back to itself (GeForce NOW does, many times a second).
  const winFocus = w.focus;
  w.focus = function () { if (!holding) return winFocus.apply(this, arguments); };
  for (const C of [w.HTMLElement, w.SVGElement]) {
    if (!C || !C.prototype.focus) continue;
    const f = C.prototype.focus;
    C.prototype.focus = function () { if (!holding) return f.apply(this, arguments); };
  }
  // Pages often start a worker from a blob: address and revoke it straight away.
  // The worker's script is fetched a moment later, when the blob would be gone. Keep blobs alive for a while.
  const revoke = w.URL.revokeObjectURL.bind(w.URL);
  w.URL.revokeObjectURL = url => { w.setTimeout(() => { try { revoke(url); } catch {} }, 120000); };
  // "Now playing" artwork is downloaded by the browser itself, straight from the
  // real site. Point it at this server's own fetcher so nothing skips the proxy.
  if (w.MediaMetadata) {
    const MM = w.MediaMetadata;
    const viaServer = list => Array.isArray(list) ? list.map(a => {
      const src = a && typeof a.src === 'string' ? a.src : '';
      return /^https?:\/\//i.test(src) && !src.startsWith(location.origin + '/') ? { ...a, src: location.origin + '/p/' + src } : a;
    }) : list;
    w.MediaMetadata = new w.Proxy(MM, { construct(t, args, nt) {
      const init = args[0] && typeof args[0] === 'object' && args[0].artwork ? { ...args[0], artwork: viaServer(args[0].artwork) } : args[0];
      return w.Reflect.construct(t, [init], nt);
    } });
    const d = Object.getOwnPropertyDescriptor(MM.prototype, 'artwork');
    if (d && d.set) Object.defineProperty(MM.prototype, 'artwork', { ...d, set(v) { d.set.call(this, viaServer(v)); } });
  }
}

function toUrl(text) {
  const t = text.trim();
  if (!t) return null;
  if (/^byte:/i.test(t)) return byteUrl(t) || t;
  if (/^https?:\/\//i.test(t)) return t;
  if (!/\s/.test(t) && /^[^\s/]+\.[a-z]{2,}(?::\d+)?(?:[/?#].*)?$/i.test(t)) return 'https://' + t;
  const s = SEARCHES[Settings.get('search')] || SEARCHES.duckduckgo;
  return ((engine !== 'full' && s[2]) || s[1]) + encodeURIComponent(t);
}
function realOf(win) {
  try {
    const l = win.location;
    if (!l.pathname.startsWith(P)) return '';
    return (l.pathname + l.search + l.hash).slice(P.length).replace(/^(https?:)\/+/i, '$1//');
  } catch { return ''; }
}
const hostOf = u => { try { return new URL(u).host; } catch { return ''; } };
// Some pages wrap their own address in the proxy's address again; show the real one.
function unwrap(u) {
  const pre = location.origin + '/scramjet/';
  u = String(u || '');
  for (let i = 0; i < 8 && u.startsWith(pre); i++) { try { u = decodeURIComponent(u.slice(pre.length)); } catch { break; } }
  return u;
}

// ---------- small animation helpers ----------
function reveal(el) {
  if (!el) return;
  el.classList.remove('reveal'); void el.offsetWidth; el.classList.add('reveal');
  el.addEventListener('animationend', () => el.classList.remove('reveal'), { once: true });
}
const nextFrame = fn => requestAnimationFrame(() => requestAnimationFrame(fn));
function openPop(el, before) {
  clearTimeout(el._t);
  el.hidden = false;
  if (before) before();
  void el.offsetWidth;
  el.classList.add('open');
}
function closePop(el) {
  if (el.hidden) return;
  el.classList.remove('open');
  clearTimeout(el._t);
  el._t = setTimeout(() => { if (!el.classList.contains('open')) el.hidden = true; }, reduceMotion.matches ? 0 : 230);
}
function place(el, anchor, align = 'start') {
  const r = anchor instanceof Element ? anchor.getBoundingClientRect() : { left: anchor.x, right: anchor.x, top: anchor.y, bottom: anchor.y };
  const w = el.offsetWidth, h = el.offsetHeight;
  const x = Math.max(8, Math.min(align === 'end' ? r.right - w : r.left, innerWidth - w - 8));
  let y = r.bottom + 6, up = false;
  if (y + h > innerHeight - 8 && r.top - h - 6 >= 8) { y = r.top - h - 6; up = true; }
  y = Math.max(8, Math.min(y, innerHeight - h - 8));
  el.style.left = x + 'px'; el.style.top = y + 'px';
  el.style.transformOrigin = `${align === 'end' ? 'right' : 'left'} ${up ? 'bottom' : 'top'}`;
}
function leave(el) {
  const r = el.getBoundingClientRect();
  el.style.maxWidth = r.width + 'px'; el.style.maxHeight = r.height + 'px';
  void el.offsetWidth;
  el.classList.add('leaving');
  setTimeout(() => el.remove(), EXIT_MS());
}
// Keyed list update: keeps existing elements (so nothing flickers), animates
// new ones in and removed ones out, and only moves elements that are out of place.
function reconcile(box, entries, before = null) {
  const old = new Map();
  for (const el of box.children) if (el.dataset.key && !el.classList.contains('leaving')) old.set(el.dataset.key, el);
  const animate = !!box.dataset.ready, fresh = [];
  let ref = box.firstElementChild;
  for (const e of entries) {
    let el = old.get(e.key);
    if (el && el.dataset.sig !== e.sig) {
      const n = e.make(); n.dataset.key = e.key; n.dataset.sig = e.sig;
      if (ref === el) ref = n;
      el.replaceWith(n); el = n;
    } else if (!el) {
      el = e.make(); el.dataset.key = e.key; el.dataset.sig = e.sig;
      if (animate) { el.classList.add('entering'); fresh.push(el); }
    }
    old.delete(e.key);
    while (ref && ref !== before && ref.classList.contains('leaving')) ref = ref.nextElementSibling;
    if (el === ref) ref = ref.nextElementSibling;
    else box.insertBefore(el, ref || before);
  }
  for (const el of old.values()) leave(el);
  box.dataset.ready = 1;
  if (fresh.length) nextFrame(() => fresh.forEach(el => el.classList.remove('entering')));
}

// ---------- favicons ----------
// One request per site, shared by every place its icon shows; sites without an
// icon are remembered for a week so they are not asked again on every load.
const favState = new Map();
const favBad = (() => { try { let v = JSON.parse(store.get('byte:nofav') || '{}'); if (!v || typeof v !== 'object' || Array.isArray(v)) v = {}; const now = Date.now(); for (const k in v) if (now - v[k] > 6048e5) delete v[k]; return v; } catch { return {}; } })();
function favLoad(origin) {
  if (favBad[origin]) return Promise.resolve(false);
  if (!favState.has(origin)) favState.set(origin, new Promise(done => {
    const img = new Image();
    img.onload = () => done(img.naturalWidth > 1);
    img.onerror = () => { favBad[origin] = Date.now(); store.set('byte:nofav', JSON.stringify(favBad)); done(false); };
    img.src = P + origin + '/favicon.ico';        // fetched by the server
  }));
  return favState.get(origin);
}
function favEl(url) {
  if (/^byte:/i.test(url)) return byteFav();
  const s = document.createElement('span');
  s.className = 'fav';
  let origin = '';
  try { origin = new URL(url).origin; } catch {}
  const name = hostOf(url).replace(/^www\./, '');
  const b = document.createElement('b');
  b.textContent = (name[0] || '?').toUpperCase();
  s.appendChild(b);
  let h = 0;
  for (const c of name) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  s.style.setProperty('--h', h % 360);
  if (origin && origin !== 'null') favLoad(origin).then(ok => {
    if (!ok) return;
    const img = new Image();
    img.alt = ''; img.decoding = 'async'; img.src = P + origin + '/favicon.ico';   // from the browser cache
    s.appendChild(img); s.classList.add('has-img');
  });
  return s;
}
function byteFav() { const s = document.createElement('span'); s.className = 'fav home'; s.innerHTML = '<b>B</b>'; return s; }

// ---------- session: the open tabs are remembered and come back ----------
// Kept in this browser only: each tab's address and title, and which one was showing. No cookies,
// page contents or form data. Addresses that carry sign-in codes are cut down to the page.
const SECRET_PARAM = /(?:^|[?&#])(?:code|token|access_token|id_token|refresh_token|auth|authorization|session|sessionid|sid|key|apikey|api_key|password|passwd|pass|secret|signature|sig|ticket|otp|state)=/i;
function keepUrl(u) {
  if (/^byte:\/\//i.test(u)) return /^byte:\/\/(report|missing)/.test(u) ? '' : u;
  try {
    const x = new URL(u);
    if (!/^https?:$/.test(x.protocol)) return '';
    x.username = x.password = '';
    if (SECRET_PARAM.test(x.search) || SECRET_PARAM.test(x.hash)) { x.search = ''; x.hash = ''; }
    return x.href.length > 2000 ? x.origin + x.pathname : x.href;
  } catch { return ''; }
}
const Session = {
  KEY: 'byte:session', GUARD: 'byte:session:starts', timer: 0, ready: false, previous: null,
  snapshot() {
    const list = tabs.filter(t => !t.byScript).slice(0, 30);
    return { v: 1, at: Date.now(), active: Math.max(0, list.indexOf(active)), tabs: list.map(t => ({ url: keepUrl(t.url || ''), title: String(t.title || '').slice(0, 200) })) };
  },
  touch() { if (!this.ready) return; clearTimeout(this.timer); this.timer = setTimeout(() => this.save(), 700); },
  save() {
    clearTimeout(this.timer);
    if (!this.ready) return;
    if (!Settings.get('restoreTabs')) return store.remove(this.KEY);
    // Tabs held back after a bad start stay saved until they are reopened or the visitor has opened something else.
    if (this.previous) { if (!tabs.some(t => t.url)) return; this.previous = null; }
    store.set(this.KEY, JSON.stringify(this.snapshot()));
  },
  read() {
    try {
      const v = JSON.parse(store.get(this.KEY));
      const list = (v && Array.isArray(v.tabs) ? v.tabs : []).filter(t => t && typeof t.url === 'string').slice(0, 30)
        .map(t => ({ url: keepUrl(t.url), title: typeof t.title === 'string' ? t.title.slice(0, 200) : '' }));
      return list.some(t => t.url) ? { active: Number.isInteger(v.active) && v.active >= 0 && v.active < list.length ? v.active : 0, tabs: list } : null;
    } catch { return null; }
  },
  // Open the saved tabs. Only the one that was showing loads now; the others load when they are opened,
  // so a long list costs nothing and one bad page cannot take the rest down with it.
  open(v) {
    const before = tabs.filter(t => !t.url && !t.frame);
    let want = null;
    v.tabs.forEach((x, i) => {
      const t = newTab();
      if (x.url) { t.url = x.url; t.title = x.title || hostOf(x.url) || x.url; t.asleep = true; setIcon(t); render(t); }
      if (i === v.active) want = t;
    });
    show(want || tabs[tabs.length - 1]);
    for (const t of before) if (tabs.length > 1 && t !== active) closeTab(t);
    this.previous = null;
  },
  // Start-up. If BYTE did not stay up the last two times it tried to bring tabs back, it stops trying
  // by itself and asks instead, so a tab that breaks BYTE cannot do so on every start.
  start(extraUrl) {
    const v = Settings.get('restoreTabs') ? this.read() : null;
    let n = 0; try { n = +JSON.parse(store.get(this.GUARD)).n || 0; } catch {}
    if (v && n >= 2) {
      this.previous = v; newTab(extraUrl);
      store.set(this.GUARD, JSON.stringify({ n: 0 }));
      setTimeout(() => toast('BYTE did not start properly the last few times, so your tabs were not reopened.', 'Reopen tabs', () => this.previous && this.open(this.previous), 30000), 900);
    } else if (v) {
      store.set(this.GUARD, JSON.stringify({ n: n + 1 }));
      this.open(v);
      if (extraUrl) newTab(extraUrl);
    } else newTab(extraUrl);
    this.ready = true;
    // The start counts as fine once BYTE is still answering after the tab that was brought back has finished
    // loading (or after 30 s). A fixed 3 s was too short: a heavy page can freeze the browser later than that.
    const began = Date.now();
    const settle = () => {
      if (active && active.loading && Date.now() - began < 30000) return void setTimeout(settle, 1000);
      setTimeout(() => store.set(this.GUARD, JSON.stringify({ n: 0 })), 3000);
    };
    setTimeout(settle, 3000);
    addEventListener('pagehide', () => this.save());
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.save(); });
  },
};
// Tabs closed in this visit, newest last, for "Reopen closed tab".
const closedTabs = [];
function reopenTab() {
  const c = closedTabs.pop();
  if (!c) return toast('No closed tab to reopen.');
  const t = newTab(c.url);
  const i = tabs.indexOf(t), at = Math.min(c.index, tabs.length - 1);
  if (i !== at) { tabs.splice(i, 1); tabs.splice(at, 0, t); const next = tabs[at + 1]; $('tabs').insertBefore(t.el, next ? next.el : $('new')); trackInd(380); }
}

// ---------- tabs ----------
function newTab(url) {
  const t = { id: nextId++, url: '', title: 'New tab', frame: null, sj: null, kind: '', loading: false };
  t.el = document.createElement('div');
  t.el.className = 'tab entering';
  t.el.setAttribute('role', 'tab');
  t.el.innerHTML = `<span class="fav-slot"></span><span class="title"></span><button class="x" type="button" title="Close tab (Alt+W)" aria-label="Close tab">${icon('x')}</button>`;
  t.el.addEventListener('mousedown', e => { if (e.button === 1) { e.preventDefault(); closeTab(t); } else if (e.button === 0 && !e.target.closest('.x')) show(t); });
  t.el.querySelector('.x').addEventListener('click', e => { e.stopPropagation(); closeTab(t); });
  t.el.dataset.key = t.id;
  $('tabs').insertBefore(t.el, $('new'));
  tabs.push(t);
  setIcon(t);
  nextFrame(() => t.el.classList.remove('entering'));
  show(t);
  trackInd(380);
  if (url) navigate(t, url);
  return t;
}
function closeTab(t) {
  const i = tabs.indexOf(t);
  if (i < 0) return;
  if (t.url && !t.byScript && keepUrl(t.url)) { closedTabs.push({ url: keepUrl(t.url), index: i }); if (closedTabs.length > 15) closedTabs.shift(); }
  tabs.splice(i, 1);
  dropFrame(t);                                    // frees the page, its scripts and any game in it
  t.turn = (t.turn || 0) + 1;
  t.el.classList.remove('on');
  t.el.classList.add('closing');
  setTimeout(() => t.el.remove(), EXIT_MS());
  if (!tabs.length) newTab();
  else if (active === t) show(tabs[Math.min(i, tabs.length - 1)]);
  trackInd(380);
  Session.touch();
}
function show(t) {
  const prev = active;
  active = t;
  if (t.asleep) { t.asleep = false; navigate(t, t.url); }     // a tab brought back from last time loads when it is first opened
  for (const x of tabs) {
    x.el.classList.toggle('on', x === t);
    x.el.setAttribute('aria-selected', x === t);
    if (x.frame) x.frame.hidden = x !== t;
  }
  render(t);
  for (const x of tabs) if (x.kind === 'page' && x.frame) { try { x.frame.contentWindow.postMessage({ __byte: 1, type: 'visible', on: x === t }, location.origin); } catch {} }
  if (prev && prev !== t) reveal(t.frame || $('home'));
  if (performance.now() > trackUntil) moveInd(!!prev);
  t.el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (!t.url) $('homeAddr').focus({ preventScroll: true });
}
// The sliding highlight behind the active tab.
let trackUntil = 0;
function moveInd(anim) {
  const ind = $('tabInd'), el = active && active.el, box = $('tabs');
  if (!el || !el.isConnected) { ind.style.opacity = 0; return; }
  const L = el.offsetLeft, R = L + el.offsetWidth;
  if (anim) {                                    // leading edge first, trailing edge catches up
    const right = L > (parseFloat(ind.style.left) || 0);
    ind.style.setProperty('--dl', right ? '400ms' : '230ms');
    ind.style.setProperty('--dr', right ? '230ms' : '400ms');
  }
  ind.classList.toggle('noanim', !anim);
  ind.style.left = L + 'px';
  ind.style.right = box.clientWidth - R + 'px';
  ind.style.opacity = 1;
}
function tabsOverflow() { const b = $('tabs'); b.classList.toggle('overflow', b.scrollWidth > b.clientWidth + 1); }
function trackInd(ms) {                          // follow tabs while they grow or shrink
  const idle = performance.now() > trackUntil;
  trackUntil = performance.now() + ms;
  if (!idle) return;
  const step = () => { moveInd(false); if (performance.now() < trackUntil) requestAnimationFrame(step); else tabsOverflow(); };
  requestAnimationFrame(step);
}
addEventListener('resize', () => { moveInd(false); tabsOverflow(); closeMenu(); closeEdit(); });

function render(t) {
  Session.touch();
  if (t === active) Updates.maybeShow();
  t.el.querySelector('.title').textContent = t.title || hostOf(t.url) || 'New tab';
  t.el.title = t.title || t.url || 'New tab';
  t.el.classList.toggle('loading', !!(t.loading && t.url));
  if (t !== active) return;
  const home = !t.url;
  $('home').hidden = !home;
  const own = /^byte:/i.test(t.url);
  root.classList.toggle('on-page', !home && !own);      // BYTE's own pages are see-through, like the new tab page
  if (document.activeElement !== $('addr')) $('addr').value = t.url;
  const ai = $('addrIcon'), kind = home ? 'search' : !own ? 'globe' : /^byte:\/\/(games|play)/.test(t.url) ? 'pad' : 'info';
  if (ai.dataset.k !== kind) { ai.dataset.k = kind; ai.innerHTML = icon(kind); }
  paintTab();
  applyLook();
  const p = $('progress');
  if (t.loading && t.url) { if (p.className !== 'go') { p.className = ''; void p.offsetWidth; p.className = 'go'; } }
  else if (p.className === 'go') p.className = 'done';
  setSpin(!!(t.loading && t.url));
  updateStar();
}
// Reload icon spins while a page loads and finishes its turn instead of snapping back.
function setSpin(on) {
  const r = $('reload');
  if (on) { r.classList.add('spin'); r._stopping = false; return; }
  if (!r.classList.contains('spin') || r._stopping) return;
  r._stopping = true;
  r.addEventListener('animationiteration', () => { if (r._stopping) { r.classList.remove('spin'); r._stopping = false; } }, { once: true });
}
function setIcon(t) {
  const slot = t.el.querySelector('.fav-slot');
  let o = '';
  try { o = /^byte:/i.test(t.url) ? 'byte' : new URL(t.url).origin; } catch {}
  if (slot.firstChild && slot.dataset.o === o) return;
  slot.dataset.o = o;
  slot.replaceChildren(o && o !== 'byte' ? favEl(t.url) : byteFav());
}
function dropFrame(t) {
  if (scramjet) {
    // Keep serving a frame while another tab's page still loads through it (see sjReal).
    const via = t.viaSj; t.viaSj = null;
    for (const f of [t.sj, via]) {
      if (!f || tabs.some(x => x !== t && (x.viaSj === f || (x.sj === f && x.frame)))) continue;
      const i = scramjet.frames.indexOf(f); if (i >= 0) scramjet.frames.splice(i, 1);
    }
  } if (t.frame) { try { t.frame.src = 'about:blank'; } catch {} t.frame.remove(); } t.frame = null; t.sj = null; t.kind = ''; }

// ---------- BYTE's own pages (byte://…) ----------
// Pages with content open in the tab like any site, from this server
// (/__byte/page/…). The rest are shortcuts to things the window already has.
const PAGES = { games: '/__byte/page/games', apps: '/__byte/page/apps', soundboard: '/__byte/page/soundboard', about: '/__byte/page/about', report: '/__byte/page/report', changelog: '/__byte/page/changelog', status: '/__byte/page/status', domains: '/__byte/page/domains' };
const PAGE_ACTIONS = { 'new-tab': t => goHome(t), settings: () => openSettings(), themes: () => openSettings('themeGrid'), bookmarks: () => openPanel('bookmarks'), history: () => openPanel('history') };
function byteUrl(text) {
  const m = /^byte:(?:\/\/)?([a-z-]+)(?:\/([a-z0-9-]*))?\/?$/i.exec(String(text).trim());
  if (!m) return null;
  let name = m[1].toLowerCase();
  name = { newtab: 'new-tab', home: 'new-tab', theme: 'themes', game: 'games', sounds: 'soundboard', sound: 'soundboard', bug: 'report', bugs: 'report', feedback: 'report', updates: 'changelog', 'whats-new': 'changelog', news: 'changelog', health: 'status', byod: 'domains', domain: 'domains', favourites: 'favorites', favs: 'favorites' }[name] || name;
  return 'byte://' + name + (m[2] ? '/' + m[2].toLowerCase() : '');
}
function pagePath(url) {
  const [, name, arg] = /^byte:\/\/([a-z-]+)(?:\/(.*))?$/.exec(url) || [];
  if (name === 'play' && arg) return '/__byte/page/play?id=' + encodeURIComponent(arg);
  if (name === 'games' && arg) return '/__byte/page/games?game=' + encodeURIComponent(arg);
  if (name === 'favorites' && !arg) return '/__byte/page/games?show=fav';
  return (!arg && PAGES[name]) || '/__byte/page/missing?u=' + encodeURIComponent(url);
}
function pageUrlOf(win) {
  try {
    const l = win.location, m = /^\/__byte\/page\/([a-z]+)$/.exec(l.pathname);
    if (l.origin !== location.origin || !m) return '';
    const q = new URLSearchParams(l.search);
    if (m[1] === 'play') return 'byte://play/' + (q.get('id') || '');
    if (m[1] === 'games' && q.get('show') === 'fav') return 'byte://favorites';
    if (m[1] === 'missing') return byteUrl(q.get('u') || '') || 'byte://missing';
    return 'byte://' + m[1];
  } catch { return ''; }
}
function openPage(t, url) {
  t.turn = (t.turn || 0) + 1;
  if (t.frame && t.kind !== 'page') dropFrame(t);
  t.url = url; t.title = ''; t.loading = true;
  if (!t.frame) {
    t.kind = 'page';
    const f = t.frame = document.createElement('iframe');
    f.className = 'page';
    f.setAttribute('allow', 'fullscreen; autoplay; gamepad; accelerometer; gyroscope; screen-wake-lock; clipboard-write');
    f.setAttribute('allowfullscreen', '');
    f.addEventListener('load', () => { if (t.frame !== f) return; t.loading = false; pushLook(t); sync(t); try { f.contentWindow.postMessage({ __byte: 1, type: 'visible', on: t === active }, location.origin); } catch {} });
    $('views').appendChild(f);
    if (t === active) reveal(f);
  }
  t.frame.hidden = t !== active; t.frame.inert = false;
  t.frame.src = pagePath(url);
  setIcon(t); render(t);
}
// Performance mode for games, and keeping BYTE's own pages in step with the
// window's theme and glass setting. Cheap to call; only acts when something changed.
let lookSig = '';
function pushLook(t) {
  try {
    const w = t.frame.contentWindow, th = THEME_BY[previewId || themeId];
    w.document.documentElement.dataset.glass = root.dataset.glass;
    if (th && w.BYTE) w.BYTE.applyTheme(th);
  } catch {}
}
function applyLook() {
  const game = !!(active && active.kind === 'page' && /^byte:\/\/play\//.test(active.url) && Settings.get('gamePerf'));
  if (game !== gameMode) { gameMode = game; root.dataset.game = game ? '1' : ''; bgSync(); }
  root.dataset.glass = Settings.get('glass') && !gameMode ? 'on' : 'off';
  const sig = root.dataset.glass + '|' + (previewId || themeId);
  if (sig === lookSig) return;
  lookSig = sig;
  for (const t of tabs) if (t.kind === 'page' && t.frame) pushLook(t);
}
// What a report starts from: the page that was open when "Report a bug" was chosen. Kept here, sent
// only if the visitor sends the report, and never with anything after "?" or "#".
let reportFrom = {};
function reportBug() {
  const t = active, u = (t && t.url) || '';
  reportFrom = /^https?:/i.test(u) ? { kind: 'site', url: u } : /^byte:\/\/play\//.test(u) ? { kind: 'game', game: t.title || '' } : { kind: 'ui' };
  newTab('byte://report');
}
// take = the report page reading it: handed out once, so a later report does not start from an old page.
window.byteContext = take => { const from = reportFrom; if (take) reportFrom = {}; return ({ ...from, version: byteVersion, engine: Settings.get('browseMode') === 'server' ? 'server' : engine === 'full' && !fullError ? 'full' : 'basic' }); };
let byteVersion = '';
window.byteEngineFailed = () => (Settings.get('browseMode') === 'full' ? fullError : '');     // for byte://status
window.byteEngineInfo = () => (Settings.get('browseMode') === 'server' ? 'Server rewrite (pages are rewritten on the server)' : engine === 'full' && !fullError ? 'Full (sites run through the in-browser engine)' : 'Basic (pages are rewritten on the server)' + (fullError ? ': ' + fullError : ''));

// Builds the frame a tab shows sites in. False when the full engine could not make one (the basic engine is used from then on).
function makeFrame(t, kind) {
  if (t.frame) return true;
  {
    t.kind = kind;
    if (kind === 'full') {
      try { t.sj = scramjet.createFrame(); } catch (e) { engineFell(e.message || String(e)); return false; }
      workerShim(t.sj);
      t.frame = t.sj.element;
      const moved = (u, loading) => {
        u = unwrap(u || fullUrl(t)); if (/^https?:/i.test(u)) t.url = u;
        if (loading) { t.loading = true; t.oldDoc = null; t.navAt = performance.now(); }
        setIcon(t); render(t);
        setTimeout(() => sync(t), 700);            // in-page navigations never fire "load"
      };
      // A site that cannot be reached gets BYTE's own page, not the engine's raw error text.
      $scramjet.Tap.tap(t.sj.hooks.error.request, (ctx, props) => {
        const d = (ctx && ctx.rawrequest) || {};
        if (d.destination !== 'document' && d.destination !== 'iframe') return;
        props.suppressError = true;
        props.setResponse = { body: fullErrorPage(ctx.error), status: 502, statusText: 'Bad Gateway', headers: [['content-type', 'text/html; charset=utf-8'], ['cache-control', 'no-store']] };
      });
      $scramjet.Tap.tap(t.sj.hooks.init.pre, ctx => { try { fullFix(ctx.window); } catch (e) { console.warn('BYTE: page fixes not applied', e); } });
      $scramjet.Tap.tap(t.sj.hooks.init.post, ctx => {
        try { engineRepair(ctx, t); } catch (e) { console.warn('BYTE: engine repairs not applied', e); }
        if (!ctx.isTopLevel) return;
        moved('', true);                           // a new document in this tab
        try { $scramjet.Tap.tap(ctx.client.hooks.lifecycle.navigate, (c, props) => { try { moved(props && props.url ? new URL(props.url, ctx.client.url).href : '', false); } catch { moved('', false); } }); } catch {}
      });
    } else {
      t.frame = document.createElement('iframe');
      // No allow-top-navigation: a page cannot replace the browser itself.
      t.frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups allow-modals allow-downloads allow-pointer-lock allow-presentation');
    }
    t.frame.setAttribute('allow', 'fullscreen; autoplay; clipboard-read; clipboard-write; gamepad; encrypted-media; picture-in-picture; microphone; camera');
    // The empty page a new frame starts with also fires "load": that is not the site.
    const frame = t.frame;
    frame.addEventListener('load', () => { if (t.frame !== frame || blankDoc(t)) return; t.loading = false; sync(t); });
    $('views').appendChild(t.frame);
    if (t === active) reveal(t.frame);
  }
  return true;
}

function isGeForcePlay(url) {
  try { return new URL(url).origin === GEFORCE_ORIGIN; } catch { return false; }
}

// NVIDIA's own address for the app, for the tab menu: a way out if sign-in fails inside BYTE.
const openGeForceOutside = () => window.open(GEFORCE_ORIGIN + '/', '_blank', 'noopener,noreferrer');

async function navigate(t, url, fromGeForce = false) {
  if (/^byte:/i.test(url)) {
    const u = byteUrl(url) || url, act = PAGE_ACTIONS[u.slice(7).split('/')[0]];
    if (!act) return openPage(t, u);
    act(t);
    if (t === active) { $('addr').value = t.url; $('homeAddr').value = ''; }
    return;
  }
  const turn = t.turn = (t.turn || 0) + 1;
  t.url = url; t.title = hostOf(url); t.loading = true; t.cameFrom = ''; render(t);
  // GeForce NOW and its sign-in pages use the selected engine like any site. The
  // mark only adds the "open on NVIDIA's site" entry to the tab menu.
  t.geforceSession = fromGeForce || isGeForcePlay(url);
  let kind = engine;
  if (kind === 'full') { try { await startFull(); } catch { kind = 'lite'; } }
  if (t.turn !== turn) return;                     // the user went somewhere else while the engine started
  t.url = url;                                     // the old page may have reported its own address meanwhile
  if (t.frame && t.kind !== kind) dropFrame(t);
  if (!makeFrame(t, kind)) makeFrame(t, 'lite');
  t.frame.hidden = t !== active; t.frame.inert = false;
  // Remember what is showing now: the page counts as loaded only once something else has replaced it.
  t.oldDoc = null; t.navAt = performance.now();
  try { t.oldDoc = t.frame.contentDocument; } catch {}
  try { if (t.kind === 'full') t.sj.go(url); else t.frame.src = P + url; }
  catch (e) { t.loading = false; toast('That page could not be opened.'); console.warn(e); }
  setIcon(t); render(t);
}
// Nothing in the UI should fail silently or leave a rejected promise behind.
addEventListener('unhandledrejection', e => { console.warn('BYTE:', e.reason); e.preventDefault(); });
const blankDoc = t => { try { return t.frame.contentWindow.location.href === 'about:blank'; } catch { return false; } };
function sync(t, info) {
  if (!t.frame) return;
  // Links and redirects within a Server frame can reach Play without going
  // through BYTE's address bar: mark the tab from the actual document.
  if (t.kind === 'lite' && isGeForcePlay(realOf(t.frame.contentWindow))) t.geforceSession = true;
  if (t.kind === 'page') {
    const u = pageUrlOf(t.frame.contentWindow);
    if (u) t.url = u;
    try { t.title = t.frame.contentDocument.title || ''; } catch {}
    return render(t);
  }
  let url = info && info.url;
  if (!url) { try { url = t.kind === 'full' ? unwrap(fullUrl(t)) : realOf(t.frame.contentWindow); } catch {} }
  if (url && /^https?:/i.test(url)) { t.url = url; setIcon(t); }
  let title = info && info.title;
  if (!title) { try { title = t.frame.contentDocument.title; } catch {} }
  t.title = title || hostOf(t.url);
  if (t.loading && t.kind === 'full') {
    try {
      const d = t.frame.contentDocument;
      if ((d.readyState === 'complete' && d !== t.oldDoc && !blankDoc(t)) || performance.now() - (t.navAt || 0) > 30000) t.loading = false;
    } catch {}
  }
  if (!t.loading) Hist.visit(t);
  render(t);
}
setInterval(() => { if (!document.hidden) for (const t of tabs) if (t.kind === 'full' && t.frame) sync(t); }, 1500);   // titles change without an event

function goHome(t) {
  t.turn = (t.turn || 0) + 1;
  dropFrame(t);
  t.url = ''; t.title = 'New tab'; t.loading = false;
  setIcon(t); render(t); reveal($('home'));
  $('homeAddr').value = ''; $('homeAddr').focus();
}

addEventListener('message', e => {
  if (e.origin !== location.origin || !e.data) return;
  if (e.data.__byte === 1) {                       // from one of BYTE's own pages
    const t = tabs.find(x => x.kind === 'page' && x.frame && x.frame.contentWindow === e.source);
    if (!t) return;
    const d = e.data;
    if (d.type === 'open' && typeof d.url === 'string' && /^(byte:|https?:\/\/)/i.test(d.url)) { if (d.newTab) newTab(d.url); else navigate(t, d.url); }
    else if (d.type === 'setting' && d.key === 'gamePerf') Settings.set('gamePerf', d.value === true);
    else if (d.type === 'key' && t === active) { const name = shortcutOf(d, false); if (name) runShortcut(name); }
    else if (d.type === 'seen-version' && Updates.pending && Updates.pending.kind === 'new') Updates.dismiss(String(d.version || ''));
    return;
  }
  if (e.data.__px !== 1) return;
  const t = tabs.find(x => x.frame && x.frame.contentWindow === e.source);
  if (!t || t.kind !== 'lite') return;
  if (e.data.type === 'nav') { t.loading = false; sync(t, e.data); }
  else if (e.data.type === 'loading') { t.loading = true; render(t); }
  else if (e.data.type === 'key' && t === active) { const name = shortcutOf(e.data, true); if (name) runShortcut(name); }
  else if (e.data.type === 'open' && typeof e.data.url === 'string' && /^https?:\/\//i.test(e.data.url)) newTab(e.data.url);
});

const submit = input => e => { e.preventDefault(); const u = toUrl(input.value); if (u) { hold(false); navigate(active, u); input.blur(); } };
$('go').addEventListener('submit', submit($('addr')));
$('homeGo').addEventListener('submit', submit($('homeAddr')));
// Some apps (GeForce NOW) pull keyboard focus back into the page, so typing an
// address would go nowhere. While the address bar is in use, focus that jumps
// into the page is taken straight back. Enter, Escape, a click on the page or
// on any other control ends that.
let holding = false;
const hold = on => { holding = window.__lbHold = on; for (const t of tabs) if (t.frame) t.frame.inert = on && t === active; };
$('addr').addEventListener('focus', () => { if (!holding) $('addr').select(); hold(true); });
$('addr').addEventListener('blur', e => {
  if (!holding) return;
  const to = e.relatedTarget;
  if (to && to.tagName !== 'IFRAME') return hold(false);          // the user moved to another control
  setTimeout(() => { if (holding) $('addr').focus({ preventScroll: true }); }, 0);
});
$('addr').addEventListener('keydown', e => { if (e.key === 'Escape') { hold(false); $('addr').blur(); if (active.frame) active.frame.focus(); } });
$('views').addEventListener('pointerdown', () => { if (holding) { hold(false); $('addr').blur(); if (active.frame) active.frame.focus(); } });
$('new').addEventListener('click', () => newTab());
// A tab with nothing to go back to does nothing. (It must not fall through to the page BYTE itself sits in:
// inside the launcher that would close BYTE.)
const canGo = (t, dir) => { try { const n = t.frame.contentWindow.navigation; return !n || (dir === 'back' ? n.canGoBack : n.canGoForward); } catch { return true; } };
const hist = dir => { const t = active; if (!t.frame || !canGo(t, dir)) return; try { if (t.kind === 'full') t.sj[dir](); else t.frame.contentWindow.history[dir](); } catch {} };
$('back').addEventListener('click', () => hist('back'));
$('fwd').addEventListener('click', () => hist('forward'));
$('reload').addEventListener('click', () => {
  const t = active;
  if (!t.frame) return;
  t.loading = true; t.navAt = performance.now(); t.oldDoc = null; try { t.oldDoc = t.frame.contentDocument; } catch {}
  render(t);
  try { if (t.kind === 'full') t.sj.reload(); else t.frame.contentWindow.location.reload(); } catch { navigate(t, t.url); }
});
$('homeBtn').addEventListener('click', () => goHome(active));
// Scroll the tab strip and bookmarks bar sideways with a normal mouse wheel.
for (const el of [$('tabs'), $('bmItems')]) el.addEventListener('wheel', e => {
  if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && el.scrollWidth > el.clientWidth) { el.scrollLeft += e.deltaY; e.preventDefault(); }
}, { passive: false });

// ---------- bookmarks ----------
// Stored as a list of links and folders; folders hold links (one level deep).
const uid = () => 'b' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
const normUrl = u => { try { const x = new URL(u); return x.origin + x.pathname.replace(/\/+$/, '') + x.search; } catch { return u; } };
const BM = {
  KEY: 'byte:bookmarks',
  items: [],
  load() {
    try { const v = JSON.parse(store.get(this.KEY)); if (Array.isArray(v)) { this.items = this.clean(v); return; } } catch {}
    this.items = QUICK.map(([name, url]) => ({ id: uid(), type: 'link', name, url }));
    store.set(this.KEY, JSON.stringify(this.items));
  },
  // Saved bookmarks that got damaged (half-written, edited by hand) must not stop the panel from opening.
  clean(list, depth = 0) {
    return (Array.isArray(list) ? list : []).filter(x => x && typeof x === 'object' && x.id && (x.type === 'folder' || typeof x.url === 'string')).map(x => {
      if (x.type === 'folder') x.children = depth < 8 ? this.clean(x.children, depth + 1) : [];
      if (typeof x.name !== 'string') x.name = x.type === 'folder' ? 'Folder' : String(x.url || '');
      return x;
    });
  },
  save() { store.set(this.KEY, JSON.stringify(this.items)); renderBookmarks(); },
  *walk() {
    for (const it of this.items) {
      yield [it, this.items, null];
      if (it.type === 'folder') for (const c of it.children) yield [c, it.children, it];
    }
  },
  find(id) { for (const [it, list, parent] of this.walk()) if (it.id === id) return { it, list, parent }; return null; },
  findUrl(url) { const n = normUrl(url); for (const [it] of this.walk()) if (it.type === 'link' && normUrl(it.url) === n) return it; return null; },
  folders() { return this.items.filter(x => x.type === 'folder'); },
  add(item, folderId = null) {
    const f = folderId && this.find(folderId);
    (f ? f.it.children : this.items).push(item);
    this.save();
    return item;
  },
  remove(id) {
    const f = this.find(id);
    if (!f) return;
    const snap = JSON.stringify(this.items);
    f.list.splice(f.list.indexOf(f.it), 1);
    this.save();
    toast(`Removed “${f.it.name}”`, 'Undo', () => { this.items = JSON.parse(snap); this.save(); });
  },
  move(id, targetId, mode) {
    const src = this.find(id);
    let tgt = this.find(targetId);
    if (!src || !tgt || src.it === tgt.it) return;
    if (src.it.type === 'folder') {               // folders stay on the top level
      if (tgt.parent) tgt = this.find(tgt.parent.id);
      if (mode === 'into') mode = 'after';
      if (tgt.it === src.it) return;
    }
    if (mode === 'into' && tgt.it.type !== 'folder') mode = 'after';
    src.list.splice(src.list.indexOf(src.it), 1);
    if (mode === 'into') tgt.it.children.push(src.it);
    else { const i = tgt.list.indexOf(tgt.it); tgt.list.splice(mode === 'after' ? i + 1 : i, 0, src.it); }
    this.save();
  },
};

const openLink = (url, inNew) => (inNew ? newTab(url) : navigate(active, url));
function itemMenu(it, at) {
  if (it.type === 'folder') return menu(at, [
    { icon: 'tabs', label: `Open all (${it.children.length})`, disabled: !it.children.length, run: () => it.children.forEach(c => newTab(c.url)) },
    { icon: 'edit', label: 'Rename', run: () => openEdit({ mode: 'edit', id: it.id }, at) },
    '-',
    { icon: 'trash', label: 'Delete folder', danger: true, run: () => BM.remove(it.id) },
  ]);
  menu(at, [
    { icon: 'globe', label: 'Open', run: () => openLink(it.url) },
    { icon: 'newWin', label: 'Open in new tab', run: () => openLink(it.url, true) },
    { icon: 'edit', label: 'Edit', run: () => openEdit({ mode: 'edit', id: it.id }, at) },
    '-',
    { icon: 'trash', label: 'Remove', danger: true, run: () => BM.remove(it.id) },
  ]);
}
function folderMenu(f, anchor) {
  const kids = f.children.map(c => ({ url: c.url, label: c.name, run: () => openLink(c.url), ctx: c }));
  menu(anchor, kids.length ? [...kids, '-', { icon: 'tabs', label: 'Open all in new tabs', run: () => f.children.forEach(c => newTab(c.url)) }]
    : [{ icon: 'folder', label: 'Empty folder', disabled: true }]);
}
const sigOf = it => JSON.stringify([it.type, it.name, it.url || '', it.children ? it.children.length : 0]);

function renderBar() {
  reconcile($('bmItems'), BM.items.map(it => ({ key: it.id, sig: sigOf(it), make: () => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'chip'; b.dataset.type = it.type;
    b.append(it.type === 'folder' ? iconEl('folder') : favEl(it.url));
    const s = document.createElement('span'); s.textContent = it.name; b.append(s);
    b.title = it.type === 'folder' ? it.name : `${it.name}\n${it.url}`;
    if (it.type === 'folder') b.setAttribute('aria-haspopup', 'menu');
    return b;
  } })));
  $('bmEmpty').hidden = BM.items.length > 0;
}
function renderTiles() {
  reconcile($('tiles'), BM.items.map(it => ({ key: it.id, sig: sigOf(it), make: () => {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'tile'; b.dataset.type = it.type;
    if (it.type === 'folder') { const f = document.createElement('span'); f.className = 'plus'; f.innerHTML = icon('folder'); b.append(f); }
    else b.append(favEl(it.url));
    const s = document.createElement('span'); s.textContent = it.name; b.append(s);
    b.title = it.type === 'folder' ? it.name : it.url;
    return b;
  } })), $('tileAdd'));
}
function renderBookmarks() { renderBar(); renderTiles(); if (panelKind === 'bookmarks') renderManager(); updateStar(); }

function wireBookmarkClicks(box, sel) {
  box.addEventListener('click', e => {
    const el = e.target.closest(sel);
    if (!el || !el.dataset.key) return;
    const f = BM.find(el.dataset.key);
    if (!f) return;
    if (f.it.type === 'folder') folderMenu(f.it, el); else openLink(f.it.url, e.ctrlKey || e.metaKey);
  });
  box.addEventListener('auxclick', e => {
    const el = e.target.closest(sel);
    if (e.button !== 1 || !el || !el.dataset.key) return;
    const f = BM.find(el.dataset.key);
    if (f && f.it.type === 'link') { e.preventDefault(); openLink(f.it.url, true); }
  });
  box.addEventListener('contextmenu', e => {
    const el = e.target.closest(sel);
    if (!el || !el.dataset.key) return;
    const f = BM.find(el.dataset.key);
    if (!f) return;
    e.preventDefault();
    itemMenu(f.it, { x: e.clientX, y: e.clientY });
  });
}
wireBookmarkClicks($('bmItems'), '.chip');
wireBookmarkClicks($('tiles'), '.tile:not(.add)');
$('tileAdd').addEventListener('click', () => openEdit({ mode: 'new-link' }, $('tileAdd')));

// Drag to reorder, with pointer events so it also works on touch screens.
function sortable(box, { item, axis = 'x', into, drop, enabled = () => true }) {
  box.addEventListener('pointerdown', e => {
    if (e.button !== 0 || !enabled()) return;
    const src = e.target.closest(item);
    if (!src || !box.contains(src) || !src.dataset.key || src.classList.contains('leaving')) return;
    if (e.target.closest('.x, .actions, .caret, input')) return;
    const sx = e.clientX, sy = e.clientY;
    let ghost = null, target = null;
    const line = $('dropLine');
    const clear = () => { box.querySelectorAll('.drop-into').forEach(el => el.classList.remove('drop-into')); line.hidden = true; };
    const hit = (x, y) => {
      let best = null, bd = Infinity;
      for (const el of box.querySelectorAll(item)) {
        if (el === src || !el.dataset.key || el.classList.contains('leaving') || el.classList.contains('closing')) continue;
        const r = el.getBoundingClientRect();
        const dx = x < r.left ? r.left - x : x > r.right ? x - r.right : 0;
        const dy = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
        const d = dx * dx + dy * dy;
        if (d < bd) { bd = d; best = { el, r }; }
      }
      if (!best) return null;
      const { el, r } = best;
      const pos = axis === 'y' ? (y - r.top) / r.height : (x - r.left) / r.width;
      if (into && into(src, el) && pos > 0.25 && pos < 0.75) return { el, r, mode: 'into' };
      return { el, r, mode: pos < 0.5 ? 'before' : 'after' };
    };
    const paint = t => {
      clear();
      if (!t) return;
      if (t.mode === 'into') return t.el.classList.add('drop-into');
      const { r } = t, s = line.style;
      line.hidden = false;
      if (axis === 'y') { s.left = r.left + 6 + 'px'; s.width = r.width - 12 + 'px'; s.top = (t.mode === 'before' ? r.top : r.bottom) - 1 + 'px'; s.height = '2px'; }
      else { s.left = (t.mode === 'before' ? r.left : r.right) - 1 + 'px'; s.width = '2px'; s.top = r.top + 3 + 'px'; s.height = r.height - 6 + 'px'; }
    };
    const move = ev => {
      if (!ghost) {
        if (Math.hypot(ev.clientX - sx, ev.clientY - sy) < 6) return;
        const r = src.getBoundingClientRect();
        ghost = src.cloneNode(true);
        ghost.classList.remove('entering', 'drop-into');
        ghost.classList.add('drag-ghost');
        Object.assign(ghost.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
        document.body.appendChild(ghost);
        src.classList.add('dragging');
        document.documentElement.classList.add('is-dragging');
        closeMenu(); closeEdit();
      }
      ghost.style.transform = `translate(${ev.clientX - sx}px, ${ev.clientY - sy}px) scale(1.04)`;
      target = hit(ev.clientX, ev.clientY);
      paint(target);
    };
    const up = () => {
      removeEventListener('pointermove', move);
      removeEventListener('pointerup', up);
      removeEventListener('pointercancel', up);
      if (!ghost) return;
      clear(); ghost.remove();
      src.classList.remove('dragging');
      document.documentElement.classList.remove('is-dragging');
      // The release would otherwise count as a click and open the item.
      const stop = ev => { ev.stopPropagation(); ev.preventDefault(); };
      addEventListener('click', stop, { capture: true, once: true });
      setTimeout(() => removeEventListener('click', stop, { capture: true }), 0);
      if (target) drop(src.dataset.key, target.el.dataset.key, target.mode);
    };
    addEventListener('pointermove', move);
    addEventListener('pointerup', up);
    addEventListener('pointercancel', up);
  });
}
const intoFolder = (src, el) => el.dataset.type === 'folder' && src.dataset.type !== 'folder';
sortable($('bmItems'), { item: '.chip', axis: 'x', into: intoFolder, drop: (a, b, m) => BM.move(a, b, m) });
sortable($('tiles'), { item: '.tile', axis: 'x', into: intoFolder, drop: (a, b, m) => BM.move(a, b, m) });
// Tabs can be dragged into a new order; the + button always stays after the last one.
sortable($('tabs'), { item: '.tab', axis: 'x', drop: (a, b, mode) => {
  const ta = tabs.find(t => String(t.id) === a), tb = tabs.find(t => String(t.id) === b);
  if (!ta || !tb || ta === tb) return;
  tabs.splice(tabs.indexOf(ta), 1);
  tabs.splice(tabs.indexOf(tb) + (mode === 'after' ? 1 : 0), 0, ta);
  $('tabs').insertBefore(ta.el, mode === 'after' ? tb.el.nextSibling : tb.el);
  moveInd(true);
} });

// Star in the address bar.
function updateStar() {
  const s = $('star'), t = active;
  const b = t && t.url ? BM.findUrl(t.url) : null;
  s.disabled = !t || !t.url;
  s.classList.toggle('on', !!b);
  s.setAttribute('aria-pressed', !!b);
  s.title = b ? 'Edit bookmark (Alt+B)' : 'Bookmark this page (Alt+B)';
}
function starClick() {
  const t = active, s = $('star');
  if (!t || !t.url) return;
  if (!$('bmEdit').hidden && editAnchor === s) return closeEdit();
  const b = BM.findUrl(t.url);
  if (b) return openEdit({ mode: 'edit', id: b.id }, s, 'end');
  const it = BM.add({ id: uid(), type: 'link', name: t.title || hostOf(t.url), url: t.url });
  s.classList.remove('pop'); void s.offsetWidth; s.classList.add('pop');
  openEdit({ mode: 'added', id: it.id }, s, 'end');
}
$('star').addEventListener('click', starClick);

// Add / edit popover.
let editState = null, editAnchor = null;
const bmUrlOf = s => {
  s = s.trim();
  if (/^https?:\/\/\S+$/i.test(s)) return s;
  if (/^byte:/i.test(s)) return byteUrl(s) || '';
  if (/^[^\s/]+\.[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?$/i.test(s)) return 'https://' + s;
  return '';
};
function openEdit(opts, anchor, align = 'start') {
  closeMenu();
  editState = opts;
  const f = opts.id ? BM.find(opts.id) : null;
  if (opts.id && !f) return;
  const folder = opts.mode === 'new-folder' || (f && f.it.type === 'folder');
  $('bmEditTitle').textContent = { added: 'Bookmark added', 'new-link': 'Add bookmark', 'new-folder': 'New folder' }[opts.mode] || (folder ? 'Rename folder' : 'Edit bookmark');
  $('bmName').value = f ? f.it.name : (folder ? 'New folder' : '');
  $('bmUrl').value = f && !folder ? f.it.url : '';
  $('bmUrlRow').hidden = folder;
  $('bmFolderRow').hidden = folder;
  const sel = $('bmFolder');
  sel.innerHTML = '';
  sel.add(new Option('Bookmarks bar', ''));
  for (const x of BM.folders()) sel.add(new Option(x.name, x.id));
  sel.value = f && f.parent ? f.parent.id : (opts.folder || '');
  $('bmRemove').hidden = !f;
  $('bmRemove').textContent = folder ? 'Delete' : 'Remove';
  const el = $('bmEdit');
  editAnchor = anchor;
  el.classList.remove('shake');
  openPop(el, () => place(el, anchor instanceof Element || anchor ? anchor : { x: innerWidth / 2 - 165, y: 120 }, align));
  const first = opts.mode === 'new-link' ? $('bmUrl') : $('bmName');
  setTimeout(() => { first.focus(); first.select(); }, 30);
}
function closeEdit() { if (!$('bmEdit').hidden) { closePop($('bmEdit')); editState = null; editAnchor = null; } }
$('bmEdit').addEventListener('submit', e => {
  e.preventDefault();
  const st = editState;
  if (!st) return;
  const f = st.id ? BM.find(st.id) : null;
  const folder = st.mode === 'new-folder' || (f && f.it.type === 'folder');
  const name = $('bmName').value.trim();
  const url = folder ? '' : bmUrlOf($('bmUrl').value);
  if (!folder && !url) {
    const el = $('bmEdit');
    el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake');
    $('bmUrl').focus();
    return;
  }
  const want = $('bmFolder').value || null;
  if (st.mode === 'new-folder') BM.add({ id: uid(), type: 'folder', name: name || 'New folder', children: [] });
  else if (st.mode === 'new-link') BM.add({ id: uid(), type: 'link', name: name || hostOf(url), url }, want);
  else if (f) {
    f.it.name = name || (folder ? 'Folder' : hostOf(url));
    if (!folder) {
      f.it.url = url;
      const cur = f.parent ? f.parent.id : null;
      if (want !== cur) {
        f.list.splice(f.list.indexOf(f.it), 1);
        const dest = want ? BM.find(want) : null;
        (dest ? dest.it.children : BM.items).push(f.it);
      }
    }
    BM.save();
  }
  closeEdit();
});
$('bmRemove').addEventListener('click', () => { const st = editState; closeEdit(); if (st && st.id) BM.remove(st.id); });

// ---------- menus ----------
let menuOwner = null;
function menu(anchor, entries, align = 'start') {
  const m = $('menu');
  if (!m.hidden && m.classList.contains('open') && menuOwner === anchor) return closeMenu();
  closeMenu(true); closeEdit();
  m.innerHTML = '';
  for (const e of entries) {
    if (e === '-') { const s = document.createElement('div'); s.className = 'sep'; m.appendChild(s); continue; }
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'mi' + (e.danger ? ' danger' : ''); b.setAttribute('role', 'menuitem');
    b.disabled = !!e.disabled;
    b.append(e.url ? favEl(e.url) : iconEl(e.icon));
    const s = document.createElement('span'); s.textContent = e.label; b.append(s);
    if (e.kbd) { const k = document.createElement('kbd'); k.textContent = e.kbd; b.append(k); }
    b.addEventListener('click', () => { closeMenu(); if (e.run) e.run(); });
    if (e.ctx) b.addEventListener('contextmenu', ev => { ev.preventDefault(); itemMenu(e.ctx, { x: ev.clientX, y: ev.clientY }); });
    m.appendChild(b);
  }
  menuOwner = anchor;
  if (anchor instanceof Element) anchor.setAttribute('aria-expanded', 'true');
  openPop(m, () => place(m, anchor, align));
}
function closeMenu(quiet) {
  const m = $('menu');
  if (menuOwner instanceof Element) menuOwner.setAttribute('aria-expanded', 'false');
  menuOwner = null;
  if (quiet) { m.classList.remove('open'); m.hidden = true; return; }
  closePop(m);
}
$('menu').addEventListener('keydown', e => {
  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
  e.preventDefault();
  const items = [...$('menu').querySelectorAll('.mi:not(:disabled)')];
  const i = items.indexOf(document.activeElement);
  const n = e.key === 'ArrowDown' ? (i + 1) % items.length : (i - 1 + items.length) % items.length;
  if (items[n]) items[n].focus();
});
$('menuBtn').addEventListener('click', () => {
  const b = active && active.url ? BM.findUrl(active.url) : null;
  menu($('menuBtn'), [
    { icon: 'plus', label: 'New tab', kbd: 'Alt+T', run: () => newTab() },
    ...(closedTabs.length ? [{ icon: 'tabs', label: 'Reopen closed tab', kbd: 'Alt+Shift+T', run: reopenTab }] : []),
    ...(Session.previous ? [{ icon: 'tabs', label: 'Reopen tabs from last time', run: () => Session.open(Session.previous) }] : []),
    ...(fullError && Settings.get('browseMode') === 'full' ? [{ icon: 'warn', label: 'Retry the Full engine', run: retryFull }] : []),
    ...(active.geforceSession && active.frame ? [{
      icon: 'newWin', label: 'Open GeForce NOW on NVIDIA’s site',
      run: openGeForceOutside,
    }] : []),
    { icon: 'star', label: b ? 'Edit bookmark' : 'Bookmark this page', kbd: 'Alt+B', disabled: !active.url, run: starClick },
    ...(document.fullscreenEnabled ? [{ icon: 'full', label: 'Full screen', run: toggleFullscreen }] : []),
    { icon: 'x', label: 'Hide BYTE (black screen)', kbd: 'Alt+H', run: () => Hide.on() },
    '-',
    { icon: 'pad', label: 'Games', kbd: 'Alt+G', run: () => openGames() },
    { icon: 'grid', label: 'Apps', run: () => newTab('byte://apps') },
    { icon: 'bookmarks', label: 'Bookmarks', run: () => openPanel('bookmarks') },
    { icon: 'clock', label: 'History', run: () => openPanel('history') },
    '-',
    { icon: 'gear', label: 'Settings', run: () => openSettings() },
    { icon: 'info', label: 'About BYTE', run: () => newTab('byte://about') },
    { icon: 'spark', label: 'What’s new' + (byteVersion ? ' · ' + byteVersion : ''), run: () => newTab('byte://changelog') },
    { icon: 'pulse', label: 'Service status', run: () => newTab('byte://status') },
    { icon: 'bug', label: 'Report a bug', run: () => reportBug() },
  ], 'end');
});
document.addEventListener('pointerdown', e => {
  const m = $('menu'), ed = $('bmEdit');
  if (!m.hidden && !m.contains(e.target) && !(menuOwner instanceof Element && menuOwner.contains(e.target))) closeMenu();
  if (!ed.hidden && !ed.contains(e.target) && !(editAnchor instanceof Element && editAnchor.contains(e.target))) closeEdit();
}, true);
addEventListener('blur', () => { closeMenu(); closeEdit(); });   // a click went into the page

// ---------- side panel: settings and bookmark manager ----------
let panelKind = null;
const collapsed = new Set();
function openPanel(kind) {
  closeMenu(); closeEdit();
  panelKind = kind;
  $('panelTitle').textContent = kind === 'history' ? 'History' : 'Bookmarks';
  const body = $('panelBody');
  body.innerHTML = '';
  if (kind === 'history') buildHistory(body); else buildManager(body);
  openPop($('scrim'));
  openPop($('panel'));
  setTimeout(() => { const f = body.querySelector('input, .switch'); if (f) f.focus({ preventScroll: true }); }, 60);
}
function closePanel() {
  if (!panelKind) return;
  panelKind = null;
  closeEdit();
  closePop($('panel')); closePop($('scrim'));
  $('menuBtn').focus({ preventScroll: true });
}
$('scrim').addEventListener('click', () => (settingsOpen ? closeSettings() : closePanel()));
$('panelClose').addEventListener('click', closePanel);

// ---------- settings window: opens out of the floating button ----------
let settingsOpen = false, genieAnim = null;
const setEl = () => $('settings');
function genieFrames(el, from) {
  const r = el.getBoundingClientRect(), f = from.getBoundingClientRect();
  const dx = f.left + f.width / 2 - (r.left + r.width / 2), dy = f.top + f.height / 2 - (r.top + r.height / 2);
  const sx = Math.max(f.width / r.width, 0.03), sy = Math.max(f.height / r.height, 0.03);
  // Narrow and tall near the button, then wide and settled: a light take on the macOS genie.
  return [
    { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 0, borderRadius: '60px', offset: 0, easing: 'cubic-bezier(.4, 0, .6, 1)' },
    { transform: `translate(${dx * 0.58}px, ${dy * 0.36}px) scale(${Math.max(sx, 0.22)}, 0.5)`, opacity: 1, borderRadius: '44px', offset: 0.36, easing: 'cubic-bezier(.3, .5, .35, 1)' },
    { transform: `translate(${dx * 0.1}px, ${dy * 0.04}px) scale(1.018, 0.986)`, opacity: 1, borderRadius: '28px', offset: 0.76, easing: 'cubic-bezier(.3, 0, .3, 1)' },
    { transform: 'none', opacity: 1, borderRadius: '26px', offset: 1 },
  ];
}
function openSettings(section) {
  if (settingsOpen) return;
  closeMenu(); closeEdit(); if (panelKind) closePanel();
  settingsOpen = true;
  bgSync();
  const el = setEl(), fab = $('fab');
  buildSettings($('setBody'));
  if (genieAnim) genieAnim.cancel();
  el.hidden = false;
  const frames = noMotion() ? [{ opacity: 0 }, { opacity: 1 }] : genieFrames(el, fab);
  root.classList.add('settings-open');
  fab.setAttribute('aria-expanded', 'true');
  openPop($('scrim'));
  el.classList.add('moving');
  genieAnim = el.animate(frames, { duration: noMotion() ? 120 : 640, easing: 'linear' });
  $('setBody').animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 320, delay: noMotion() ? 0 : 230, easing: 'ease-out', fill: 'backwards' });
  genieAnim.onfinish = () => { el.classList.remove('moving'); genieAnim = null; };
  setTimeout(() => { const c = el.querySelector('.theme-card[aria-checked="true"]') || $('setClose'); c.focus({ preventScroll: true }); if (section && $(section)) $(section).scrollIntoView({ block: 'start' }); }, 80);
}
function closeSettings() {
  if (!settingsOpen) return;
  settingsOpen = false;
  if (previewId) cancelPreview();
  const el = setEl(), fab = $('fab');
  if (genieAnim) genieAnim.cancel();
  const frames = noMotion() ? [{ opacity: 1 }, { opacity: 0 }]
    : genieFrames(el, fab).reverse().map((k, i, a) => ({ ...k, offset: 1 - k.offset, easing: 'cubic-bezier(.5, 0, .7, .4)' }));
  el.classList.add('moving');
  genieAnim = el.animate(frames, { duration: noMotion() ? 100 : 440, easing: 'linear', fill: 'forwards' });
  closePop($('scrim'));
  fab.setAttribute('aria-expanded', 'false');
  genieAnim.onfinish = () => {
    el.hidden = true; el.classList.remove('moving');
    if (genieAnim) genieAnim.cancel();
    genieAnim = null;
    stageVideo(null);
    root.classList.remove('settings-open');
    bgSync();
  };
  setTimeout(() => fab.focus({ preventScroll: true }), 60);
}
$('fab').addEventListener('click', () => openSettings());
$('setClose').addEventListener('click', closeSettings);

function buildSettings(body) {
  body.innerHTML = '';
  const title = text => { const h = document.createElement('div'); h.className = 'section-title'; h.textContent = text; body.append(h); };
  title('Appearance');
  const stage = document.createElement('div');
  stage.id = 'stage';
  stage.innerHTML = `<div class="still"></div><div class="mark">BYTE</div><span class="spinner" hidden></span>
    <div class="bar glass"><div class="label"><strong></strong><small></small></div>
    <button type="button" class="btn ghost" id="pvCancel">Cancel</button><button type="button" class="btn primary" id="pvApply">Apply</button></div>`;
  body.append(stage);
  stage.querySelector('#pvCancel').addEventListener('click', cancelPreview);
  stage.querySelector('#pvApply').addEventListener('click', applyPreview);
  title('Theme');
  const grid = document.createElement('div');
  grid.className = 'theme-grid'; grid.id = 'themeGrid';
  grid.setAttribute('role', 'radiogroup'); grid.setAttribute('aria-label', 'Theme');
  for (const t of THEMES) {
    const c = document.createElement('button');
    c.type = 'button'; c.className = 'theme-card'; c.dataset.id = t.id;
    c.setAttribute('role', 'radio');
    c.style.setProperty('--c', t.mode === 'light' ? '#c9d2e0' : t.accent);
    c.innerHTML = `<span class="thumb"><img alt="" loading="lazy" decoding="async" src="${themeUrl(t.id, 'thumb.jpg')}"><em>Current</em></span><span class="name"><span class="dot"></span><span></span></span><span class="check">${icon('check')}</span>`;
    c.querySelector('.name span:last-child').textContent = t.name;
    c.title = `Preview ${t.name}`;
    c.addEventListener('pointerenter', () => preload(themeUrl(t.id, 'poster.jpg')));
    c.addEventListener('click', () => previewTheme(t.id));
    c.addEventListener('dblclick', () => { previewTheme(t.id); applyPreview(); });
    grid.append(c);
  }
  if (!THEMES.length) {
    const n = document.createElement('p'); n.className = 'note';
    n.textContent = 'No theme backgrounds are installed on this server. Run scripts/build-themes.sh to make them.';
    grid.append(n);
  }
  grid.addEventListener('keydown', e => {
    const cards = [...grid.querySelectorAll('.theme-card')];
    const i = cards.indexOf(document.activeElement);
    if (i < 0) return;
    const cols = Math.max(1, Math.round(grid.clientWidth / cards[0].offsetWidth));
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: cols, ArrowUp: -cols }[e.key];
    if (!step) return;
    e.preventDefault();
    const n = cards[Math.max(0, Math.min(cards.length - 1, i + step))];
    n.focus(); n.click();
  });
  body.append(grid);
  title('Display');
  for (const [k, d] of Object.entries(Settings.defs)) {
    if (d.section) title(d.section);
    if (d.kind === 'select') {
      const row = document.createElement('div');
      row.className = 'setting wrap';
      row.innerHTML = `<div class="text"><div class="label"></div><p></p></div><select class="input pick"></select>`;
      row.querySelector('.label').textContent = d.label;
      row.querySelector('p').textContent = d.help;
      const sel = row.querySelector('select');
      sel.setAttribute('aria-label', d.label);
      for (const [v, label] of d.options()) sel.add(new Option(label, v));
      sel.value = Settings.get(k);
      sel.addEventListener('change', () => { Settings.set(k, sel.value); toast(`${d.label}: ${sel.selectedOptions[0].textContent}`); });
      body.append(row);
    } else if (d.kind === 'switch') {
      const row = document.createElement('div');
      row.className = 'setting click';
      row.innerHTML = `<div class="text"><div class="label"></div><p></p></div><button type="button" class="switch" role="switch"><span class="knob"></span></button>`;
      row.querySelector('.label').textContent = d.label;
      row.querySelector('p').textContent = d.help;
      const sw = row.querySelector('.switch');
      sw.setAttribute('aria-label', d.label);
      const paint = () => sw.setAttribute('aria-checked', Settings.get(k));
      paint();
      row.addEventListener('click', () => { Settings.set(k, !Settings.get(k)); paint(); });
      body.append(row);
    } else if (d.kind === 'choice') {
      const row = document.createElement('div');
      row.className = 'setting wrap';
      row.innerHTML = `<div class="text"><div class="label"></div><p></p></div><div class="seg" role="radiogroup"><span class="knob"></span></div>`;
      row.querySelector('.label').textContent = d.label;
      row.querySelector('p').textContent = d.help;
      const seg = row.querySelector('.seg');
      seg.setAttribute('aria-label', d.label);
      const paint = () => {
        const v = Settings.get(k);
        seg.dataset.i = d.options.findIndex(o => o[0] === v);
        for (const b of seg.querySelectorAll('button')) b.setAttribute('aria-checked', b.dataset.v === v);
      };
      for (const [v, label] of d.options) {
        const b = document.createElement('button');
        b.type = 'button'; b.dataset.v = v; b.textContent = label; b.setAttribute('role', 'radio');
        b.addEventListener('click', () => { Settings.set(k, v); paint(); stageShow(); });
        seg.append(b);
      }
      paint();
      body.append(row);
    } else if (d.kind === 'wall') {
      const row = document.createElement('div');
      row.className = 'setting wrap wall';
      row.innerHTML = `<div class="text"><div class="label"></div><p></p></div><div class="ctl"></div>`;
      row.querySelector('.label').textContent = d.label;
      row.querySelector('p').textContent = d.help;
      const ctl = row.querySelector('.ctl');
      const picks = document.createElement('div'); picks.className = 'wall-picks'; picks.setAttribute('role', 'radiogroup'); picks.setAttribute('aria-label', d.label);
      const pick = (v, name, css) => {
        const b = document.createElement('button'); b.type = 'button'; b.className = 'wall-pick'; b.dataset.v = v; b.title = name;
        b.setAttribute('role', 'radio'); b.setAttribute('aria-label', name);
        if (css) b.style.background = css; else b.textContent = name;
        b.addEventListener('click', () => { Settings.set(k, v); paint(); toast(v ? `Background picture: ${name}` : 'Background picture: off'); });
        picks.append(b); return b;
      };
      const paint = () => {
        const v = Settings.get(k), own = ownWall();
        mine.hidden = !own; if (own) mine.style.background = `url("${own}") center / cover no-repeat`;
        del.hidden = !own;
        for (const b of picks.children) b.setAttribute('aria-checked', b.dataset.v === (v === 'own' && !own ? '' : v));
      };
      pick('', 'Theme');
      for (const [id, name, css] of WALLS) pick(id, name, css);
      const mine = pick('own', 'Your image', 'none');
      ctl.append(picks);
      const file = document.createElement('input'); file.type = 'file'; file.accept = 'image/*'; file.hidden = true; file.dataset.set = k;
      file.addEventListener('change', () => {
        readWall(file.files[0]).then(() => { Settings.set(k, 'own'); paint(); toast('Background picture changed'); },
          why => toast(why === 'full' ? 'This browser has no room left to keep that picture.' : 'That file could not be used as a background. Try a PNG or JPG picture.'));
        file.value = '';
      });
      ctl.append(file);
      const btn = (label, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn ghost'; b.textContent = label; b.addEventListener('click', fn); ctl.append(b); return b; };
      btn('Upload your own…', () => file.click()).dataset.act = k;
      const del = btn('Remove my image', () => { store.remove(WALL_KEY); if (Settings.get(k) === 'own') Settings.set(k, ''); else applyWall(true); paint(); toast('Your image was removed'); });
      del.dataset.reset = k;
      paint();
      body.append(row);
    } else if (d.kind === 'text' || d.kind === 'icon' || d.kind === 'action') {
      const row = document.createElement('div');
      row.className = 'setting wrap';
      row.innerHTML = `<div class="text"><div class="label"></div><p></p></div><div class="ctl"></div>`;
      row.querySelector('.label').textContent = d.label;
      row.querySelector('p').textContent = d.help;
      const ctl = row.querySelector('.ctl');
      const btn = (label, cls, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = cls; b.textContent = label; b.addEventListener('click', fn); ctl.append(b); return b; };
      if (d.kind === 'action') { btn(d.button, 'btn primary', d.run).dataset.act = k; }
      else if (d.kind === 'text') {
        const inp = document.createElement('input');
        inp.type = 'text'; inp.className = 'input'; inp.maxLength = 60; inp.placeholder = d.placeholder; inp.spellcheck = false; inp.autocomplete = 'off';
        inp.setAttribute('aria-label', d.label); inp.dataset.set = k;
        inp.value = Settings.get(k);
        inp.addEventListener('input', () => Settings.set(k, inp.value));
        ctl.append(inp);
        btn('Reset to default', 'btn ghost', () => { inp.value = ''; Settings.set(k, ''); toast(`${d.label}: default`); }).dataset.reset = k;
      } else {
        const picks = document.createElement('div'); picks.className = 'ico-picks'; picks.setAttribute('role', 'radiogroup'); picks.setAttribute('aria-label', d.label);
        const paint = () => { const v = Settings.get(k); for (const b of picks.children) b.setAttribute('aria-checked', b.dataset.v === v); mine.hidden = !v || TAB_ICONS.some(i => i[1] === v); if (!mine.hidden) { mine.dataset.v = v; mine.firstChild.src = v; mine.setAttribute('aria-checked', true); } };
        const pick = (v, name) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'ico-pick'; b.dataset.v = v; b.title = name; b.setAttribute('role', 'radio'); b.setAttribute('aria-label', name); const i = new Image(); i.alt = ''; i.src = v || ICON_DEFAULT; b.append(i); b.addEventListener('click', () => { Settings.set(k, b.dataset.v); paint(); }); picks.append(b); return b; };
        pick('', 'BYTE (default)');
        for (const [n, v] of TAB_ICONS) pick(v, { globe: 'Globe', folder: 'Folder', bookmarks: 'Bookmark', edit: 'Pencil' }[n]);
        const mine = pick('', 'Your image');
        ctl.append(picks);
        const file = document.createElement('input'); file.type = 'file'; file.accept = 'image/*'; file.hidden = true; file.dataset.set = k;
        file.addEventListener('change', () => { readIcon(file.files[0]).then(v => { Settings.set(k, v); paint(); toast('Tab icon changed'); }, () => toast('That file could not be used as an icon. Try a PNG or JPG picture.')); file.value = ''; });
        ctl.append(file);
        btn('Upload…', 'btn ghost', () => file.click());
        btn('Reset to default', 'btn ghost', () => { Settings.set(k, ''); paint(); toast(`${d.label}: default`); }).dataset.reset = k;
        paint();
      }
      body.append(row);
    }
  }
  const n = document.createElement('p'); n.className = 'note';
  n.textContent = 'Saved in this browser. Changing the theme does not change Liquid Glass or the background setting.';
  body.append(n);
  const v = document.createElement('p'); v.className = 'note'; v.id = 'setVersion';
  const link = document.createElement('button'); link.type = 'button'; link.className = 'btn ghost'; link.textContent = 'What’s new';
  link.addEventListener('click', () => { closeSettings(); newTab('byte://changelog'); });
  v.append('BYTE ' + (byteVersion || ''), ' ', link);
  body.append(v);
  paintCards();
  stageShow();
}
function paintCards() {
  for (const c of document.querySelectorAll('.theme-card')) {
    c.setAttribute('aria-checked', c.dataset.id === themeId);
    c.classList.toggle('previewing', c.dataset.id === previewId && previewId !== themeId);
  }
}
let stageVid = null;
function stageVideo(id) {
  const stage = $('stage');
  if (stageVid && (!id || stageVid.dataset.id !== id)) { freeVideo(stageVid); stageVid = null; }
  if (!id || !stage || stageVid) return;
  const v = document.createElement('video');
  v.muted = true; v.loop = true; v.playsInline = true; v.preload = 'auto'; v.dataset.id = id;
  const spin = stage.querySelector('.spinner');
  const t0 = setTimeout(() => { spin.hidden = false; }, 250);
  v.addEventListener('playing', () => { clearTimeout(t0); spin.hidden = true; v.classList.add('playing'); }, { once: true });
  v.addEventListener('error', () => { clearTimeout(t0); spin.hidden = true; }, { once: true });
  v.src = themeUrl(id, 'preview.mp4');
  stage.insertBefore(v, stage.querySelector('.mark'));
  stageVid = v;
  v.play().catch(() => { clearTimeout(t0); spin.hidden = true; });
}
function stageShow() {
  const stage = $('stage');
  if (!stage) return;
  const id = previewId || themeId, t = THEME_BY[id];
  if (!t) return;
  const still = stage.querySelector('.still');
  still.style.backgroundImage = `url("${themeUrl(id, 'thumb.jpg')}")`;
  decoded(themeUrl(id, 'poster.jpg')).then(() => { if ((previewId || themeId) === id) still.style.backgroundImage = `url("${themeUrl(id, 'poster.jpg')}")`; });
  stageVideo(Settings.get('background') === 'static' || noMotion() ? null : id);
  const previewing = previewId && previewId !== themeId;
  stage.querySelector('strong').textContent = t.name;
  stage.querySelector('small').textContent = previewing ? 'Previewing. Apply to keep it.' : 'Current theme';
  stage.querySelector('#pvCancel').hidden = !previewing;
  stage.querySelector('#pvApply').hidden = !previewing;
}
function previewTheme(id) {
  if (id === themeId) { if (previewId) cancelPreview(); return; }
  previewId = id;
  useTheme(id, true);
  paintCards(); stageShow();
}
function cancelPreview() {
  previewId = null;
  useTheme(themeId);
  paintCards(); stageShow();
}
function applyPreview() {
  if (!previewId) return;
  const id = previewId;
  previewId = null;
  Settings.set('theme', id);
  paintCards(); stageShow();
  toast(`Theme set to ${THEME_BY[id].name}`);
}

function buildManager(body) {
  body.innerHTML = `<div class="toolbar">
      <label class="search">${icon('search')}<input id="bmSearch" placeholder="Search bookmarks" autocomplete="off" spellcheck="false" aria-label="Search bookmarks"></label>
      <button type="button" class="btn ghost" id="bmNewFolder">${icon('folderPlus')}Folder</button>
      <button type="button" class="btn primary" id="bmNewLink">${icon('plus')}Add</button>
    </div>
    <div id="bmList"></div>
    <div class="empty" id="bmManEmpty" hidden></div>
    <p class="note">Drag to reorder. Drop a bookmark on a folder to move it in. Right-click for more.</p>`;
  $('bmSearch').addEventListener('input', renderManager);
  $('bmNewFolder').addEventListener('click', () => openEdit({ mode: 'new-folder' }, $('bmNewFolder')));
  $('bmNewLink').addEventListener('click', () => openEdit({ mode: 'new-link' }, $('bmNewLink'), 'end'));
  const list = $('bmList');
  list.addEventListener('click', e => {
    const row = e.target.closest('.row');
    if (!row) return;
    const f = BM.find(row.dataset.key);
    if (!f) return;
    if (e.target.closest('.edit')) return openEdit({ mode: 'edit', id: f.it.id }, e.target.closest('.edit'), 'end');
    if (e.target.closest('.del')) return BM.remove(f.it.id);
    if (f.it.type === 'folder') { collapsed.has(f.it.id) ? collapsed.delete(f.it.id) : collapsed.add(f.it.id); return renderManager(); }
    openLink(f.it.url, e.ctrlKey || e.metaKey);
    if (!(e.ctrlKey || e.metaKey)) closePanel();
  });
  list.addEventListener('keydown', e => {
    const row = e.target.closest('.row');
    if (!row || e.target !== row) return;
    if (e.key === 'Enter') row.click();
    if (e.key === 'Delete') BM.remove(row.dataset.key);
  });
  list.addEventListener('contextmenu', e => {
    const row = e.target.closest('.row');
    const f = row && BM.find(row.dataset.key);
    if (!f) return;
    e.preventDefault();
    itemMenu(f.it, { x: e.clientX, y: e.clientY });
  });
  sortable(list, { item: '.row', axis: 'y', into: intoFolder, drop: (a, b, m) => BM.move(a, b, m), enabled: () => !$('bmSearch').value.trim() });
  renderManager();
}
function rowEl(it, parent, flat) {
  const r = document.createElement('div');
  const folder = it.type === 'folder';
  r.className = 'row' + (parent && !flat ? ' child' : '') + (folder && !collapsed.has(it.id) ? ' expanded' : '');
  r.dataset.type = it.type;
  r.tabIndex = 0;
  r.innerHTML = (flat ? '' : `<span class="grip" aria-hidden="true">${icon('grip')}</span>`) +
    (folder ? `<button type="button" class="caret" aria-label="Show or hide folder">${icon('chev')}</button>` : '<span class="spacer"></span>') +
    `<span class="ico"></span><span class="meta"><span class="name"></span><span class="url"></span></span>` +
    `<span class="actions"><button type="button" class="icon-btn edit" title="${folder ? 'Rename' : 'Edit'}" aria-label="Edit">${icon('edit')}</button>` +
    `<button type="button" class="icon-btn del" title="${folder ? 'Delete folder' : 'Remove'}" aria-label="Remove">${icon('trash')}</button></span>`;
  const ico = r.querySelector('.ico');
  if (folder) { const s = document.createElement('span'); s.className = 'folder-ico'; s.innerHTML = icon('folder'); ico.replaceWith(s); }
  else ico.replaceWith(favEl(it.url));
  r.querySelector('.name').textContent = it.name;
  r.querySelector('.url').textContent = folder ? `${it.children.length} bookmark${it.children.length === 1 ? '' : 's'}` : it.url.replace(/^https?:\/\//, '');
  return r;
}
function renderManager() {
  const list = $('bmList');
  if (!list) return;
  const q = $('bmSearch').value.trim().toLowerCase();
  const entries = [];
  const push = (it, parent, flat) => entries.push({
    key: it.id, sig: JSON.stringify([sigOf(it), !collapsed.has(it.id), parent && parent.id, flat]), make: () => rowEl(it, parent, flat),
  });
  if (q) { for (const [it, , parent] of BM.walk()) if (it.type === 'link' && (it.name + ' ' + it.url).toLowerCase().includes(q)) push(it, parent, true); }
  else for (const it of BM.items) {
    push(it, null, false);
    if (it.type === 'folder' && !collapsed.has(it.id)) for (const c of it.children) push(c, it, false);
  }
  reconcile(list, entries);
  const empty = $('bmManEmpty');
  empty.hidden = entries.length > 0;
  empty.textContent = q ? 'No bookmarks match.' : 'No bookmarks yet. Use the star in the address bar, or Add.';
}

// ---------- history ----------
// Pages visited in this browser, newest first. Kept in this browser only.
const Hist = {
  KEY: 'byte:history', items: [], timer: 0,
  load() { try { const v = JSON.parse(store.get(this.KEY)); if (Array.isArray(v)) this.items = v.filter(x => x && typeof x.url === 'string' && x.url && x.at); } catch {} },
  save() { clearTimeout(this.timer); this.timer = setTimeout(() => store.set(this.KEY, JSON.stringify(this.items)), 800); },
  visit(t) {
    if (!/^https?:/i.test(t.url)) return;
    if (t.seen === t.url) {                                  // same page: only a late title
      const it = this.items.find(x => x.id === t.seenId);
      if (it && t.title && it.title !== t.title) { it.title = t.title; this.save(); if (panelKind === 'history') renderHistory(); }
      return;
    }
    t.seen = t.url; t.seenId = uid();
    this.items.unshift({ id: t.seenId, url: t.url, title: t.title || hostOf(t.url), at: Date.now() });
    if (this.items.length > 400) this.items.length = 400;
    this.save();
    if (panelKind === 'history') renderHistory();
  },
  remove(id) { this.items = this.items.filter(x => x.id !== id); this.save(); renderHistory(); },
  clear() { const snap = this.items; this.items = []; this.save(); renderHistory(); toast('History cleared', 'Undo', () => { this.items = snap; this.save(); renderHistory(); }); },
};
function buildHistory(body) {
  body.innerHTML = `<div class="toolbar">
      <label class="search">${icon('search')}<input id="hSearch" placeholder="Search history" autocomplete="off" spellcheck="false" aria-label="Search history"></label>
      <button type="button" class="btn ghost danger" id="hClear">${icon('trash')}Clear</button>
    </div>
    <div id="hList"></div>
    <div class="empty" id="hEmpty" hidden></div>
    <p class="note">Kept in this browser only. BYTE's own pages are not listed.</p>`;
  $('hSearch').addEventListener('input', renderHistory);
  $('hClear').addEventListener('click', () => Hist.clear());
  const list = $('hList');
  list.addEventListener('click', e => {
    const row = e.target.closest('.row'), it = row && Hist.items.find(x => x.id === row.dataset.key);
    if (!it) return;
    if (e.target.closest('.del')) return Hist.remove(it.id);
    openLink(it.url, e.ctrlKey || e.metaKey);
    if (!(e.ctrlKey || e.metaKey)) closePanel();
  });
  list.addEventListener('auxclick', e => { const row = e.target.closest('.row'), it = row && Hist.items.find(x => x.id === row.dataset.key); if (it && e.button === 1) { e.preventDefault(); openLink(it.url, true); } });
  list.addEventListener('keydown', e => { const row = e.target.closest('.row'); if (row && e.target === row) { if (e.key === 'Enter') row.click(); if (e.key === 'Delete') Hist.remove(row.dataset.key); } });
  renderHistory();
}
const whenText = at => { const d = new Date(at), now = new Date(), t = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }); return d.toDateString() === now.toDateString() ? t : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ', ' + t; };
function renderHistory() {
  const list = $('hList');
  if (!list) return;
  const q = $('hSearch').value.trim().toLowerCase();
  const shown = Hist.items.filter(it => !q || (it.title + ' ' + it.url).toLowerCase().includes(q)).slice(0, 150);
  reconcile(list, shown.map(it => ({ key: it.id, sig: it.title, make: () => {
    const r = document.createElement('div');
    r.className = 'row'; r.tabIndex = 0;
    r.innerHTML = `<span class="spacer" style="width:6px"></span><span class="ico"></span><span class="meta"><span class="name"></span><span class="url"></span></span><span class="actions"><button type="button" class="icon-btn del" title="Remove from history" aria-label="Remove">${icon('x')}</button></span>`;
    r.querySelector('.ico').replaceWith(favEl(it.url));
    r.querySelector('.name').textContent = it.title || hostOf(it.url);
    r.querySelector('.url').textContent = `${whenText(it.at)} · ${it.url.replace(/^https?:\/\//, '')}`;
    return r;
  } })));
  const empty = $('hEmpty');
  empty.hidden = shown.length > 0;
  empty.textContent = q ? 'Nothing in your history matches.' : 'Pages you visit will be listed here.';
  $('hClear').disabled = !Hist.items.length;
}
function openGames(inNew) { const t = tabs.find(x => x.kind === 'page' && /^byte:\/\/(games|play)/.test(x.url)); if (t && !inNew) return show(t); if (active && !active.url && !inNew) return navigate(active, 'byte://games'); newTab('byte://games'); }
$('gamesBtn').addEventListener('click', e => openGames(e.ctrlKey || e.metaKey));
$('engineBtn').addEventListener('click', () => toast('BYTE is using the Basic engine because the Full engine could not start (' + fullError + '). Most sites still work; some need Full.', 'Retry', retryFull, 20000));
// Shortcuts under the home search bar. Only BYTE's main apps go here; everything else lives on byte://apps.
const HOME_APPS = [
  { id: 'homeApps', icon: 'grid', label: 'All Apps', url: 'byte://apps' },
  { id: 'homeGames', icon: 'pad', label: 'Games', url: 'byte://games' },
  { id: 'homeSounds', icon: 'sound', label: 'Soundboard', url: 'byte://soundboard' },
];
for (const a of HOME_APPS) {
  const b = document.createElement('button'); b.type = 'button'; b.className = 'pill glass'; b.id = a.id;
  b.innerHTML = icon(a.icon); b.append(Object.assign(document.createElement('span'), { textContent: a.label }));
  b.addEventListener('click', e => (e.ctrlKey || e.metaKey ? newTab(a.url) : navigate(active, a.url)));
  $('homeLinks').append(b);
}

// ---------- toast ----------
let toastTimer = null;
function toast(msg, action, fn, ms) {
  const el = $('toast');
  el.innerHTML = '';
  const s = document.createElement('span'); s.textContent = msg; el.append(s);
  if (action) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'btn ghost'; b.textContent = action;
    b.addEventListener('click', () => { clearTimeout(toastTimer); closePop(el); fn(); });
    el.append(b);
  }
  openPop(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => closePop(el), ms || 5000);
}

// ---------- keyboard ----------
addEventListener('keydown', e => {
  if (e.key === 'Escape') {
    if (!$('menu').hidden) { const o = menuOwner; closeMenu(); if (o instanceof Element) o.focus(); return; }
    if (!$('bmEdit').hidden) return closeEdit();
    if (settingsOpen) return closeSettings();
    if (panelKind) return closePanel();
  }
  // In a text box on a Mac, Option + a letter types a character: leave those alone there.
  const box = isMac && e.target && e.target.closest && e.target.closest('input, textarea, [contenteditable]');
  const name = shortcutOf(e, !!box);
  if (name) { e.preventDefault(); runShortcut(name); }
});

// ---------- keyboard shortcuts ----------
// Ctrl (Cmd on a Mac) + T / W / L / R / Shift+T and Ctrl+Tab, as in a browser, plus Alt versions.
// A normal browser tab keeps Ctrl+T, Ctrl+W, Ctrl+Shift+T and Ctrl+Tab for itself and never shows
// them to a page; BYTE does not try to get around that. Those work when BYTE is installed as an app
// or is in its full screen mode (where the browser allows a page to ask for them); the Alt versions
// work everywhere.
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || '');
function shortcutOf(e, fromWebPage) {
  const code = /^Key([A-Z])$/.exec(e.code || ''), digit = /^Digit([1-9])$/.exec(e.code || '');
  const k = code ? code[1].toLowerCase() : String(e.key || '').toLowerCase();
  if (e.ctrlKey && !e.metaKey && !e.altKey && k === 'tab') return e.shiftKey ? 'prev' : 'next';
  const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  if (mod && !e.altKey) {
    if (k === 't') return e.shiftKey ? 'reopen' : 'new';
    if (!e.shiftKey) return { w: 'close', l: 'address', r: 'reload' }[k] || null;
    return null;
  }
  // Hide works from anywhere, a website included, except while typing in a text box (Alt+H types a character on some keyboards).
  if (k === 'h' && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && !(e.target && e.target.closest && e.target.closest('input, textarea, select, [contenteditable]'))) return 'hide';
  // Alt + a letter types a character in text boxes on some keyboards, so these are for BYTE's own window only.
  if (fromWebPage || !e.altKey || e.ctrlKey || e.metaKey) return null;
  if (k === 't') return e.shiftKey ? 'reopen' : 'new';
  if (digit && !e.shiftKey) return 'tab' + digit[1];
  if (e.shiftKey) return null;
  return { d: 'address', w: 'close', b: 'bookmark', g: 'games', r: 'reload', ']': 'next', '[': 'prev' }[e.code === 'BracketRight' ? ']' : e.code === 'BracketLeft' ? '[' : k] || null;
}
function runShortcut(name) {
  if (name === 'new') newTab();
  else if (name === 'reopen') reopenTab();
  else if (name === 'close') closeTab(active);
  else if (name === 'address') { const a = active && !active.url ? $('homeAddr') : $('addr'); a.focus(); a.select(); }
  else if (name === 'reload') $('reload').click();
  else if (name === 'next' || name === 'prev') { if (tabs.length > 1) show(tabs[(tabs.indexOf(active) + (name === 'next' ? 1 : tabs.length - 1)) % tabs.length]); }
  else if (name === 'bookmark') starClick();
  else if (name === 'games') openGames();
  else if (name === 'hide') Hide.on();
  else if (/^tab\d$/.test(name)) { const t = tabs[name === 'tab9' ? tabs.length - 1 : +name[3] - 1]; if (t) show(t); }
}
// A key pressed while a web page (not a text box in BYTE) has the keyboard. Only the Ctrl/Cmd ones count
// here, and only when the page did not use the key itself: a game or web app that handles Ctrl+R keeps it.
// BYTE's listener sits on the page before the page's own, so it cannot simply look whether the page
// used the key. It stops the outer browser's action at once (which would reload or leave all of BYTE),
// notes whether the page then claims the key, and acts only if it did not.
function pageKey(e) {
  if (e.defaultPrevented || e.isTrusted === false) return;
  const name = shortcutOf(e, true);
  if (!name) return;
  let used = false;
  const stop = e.preventDefault;
  try { e.preventDefault = function () { used = true; }; } catch {}
  stop.call(e);
  setTimeout(() => { if (!used) runShortcut(name); }, 0);
}

// ---------- hide: one key turns everything black ----------
// Alt+H (or the menu) covers BYTE with a plain black page, pauses what is playing and blanks the browser tab's
// name and icon. Nothing is closed: a click or any key brings it all back as it was.
const Hide = {
  active: false, el: null,
  media() { const out = []; for (const t of tabs) { try { out.push(...t.frame.contentDocument.querySelectorAll('video, audio')); } catch {} } return out; },
  on() {
    if (this.active) return;
    this.active = true;
    this.paused = this.media().filter(m => { try { if (!m.paused) { m.pause(); return true; } } catch {} return false; });
    const el = this.el = document.createElement('button');
    el.id = 'hideCover'; el.type = 'button'; el.setAttribute('aria-label', 'Show BYTE again');
    el.style.cssText = 'position:fixed;inset:0;z-index:2147483647;width:100%;height:100%;margin:0;padding:0;border:0;outline:0;background:#000;cursor:default';
    const off = e => { e.preventDefault(); e.stopPropagation(); this.off(); };
    el.addEventListener('click', off); el.addEventListener('keydown', off);
    document.body.append(el); el.focus({ preventScroll: true });
    paintTab(); this.tell(true);
  },
  off() {
    if (!this.active) return;
    this.active = false;
    if (this.el) this.el.remove(); this.el = null;
    for (const m of this.paused || []) { try { m.play().catch(() => {}); } catch {} }
    this.paused = [];
    paintTab(); this.tell(false);
  },
  // Inside the launcher the browser tab belongs to the launcher page: ask it to blank its name and icon too.
  tell(on) { try { if (parent !== window) parent.postMessage({ byteLauncher: 'blank', on }, '*'); } catch {} },
};

// ---------- updates: "what's new" ----------
// The version and its notes come from /__byte/releases (public/releases.json on the server).
// A small card says what is new once per version, only while the new tab page is
// showing (never over a website, a game or another page), and goes away for good when dismissed or opened.
const verCmp = (a, b) => { const x = String(a).split('.').map(Number), y = String(b).split('.').map(Number); for (let i = 0; i < 3; i++) { const d = (x[i] || 0) - (y[i] || 0); if (d) return d; } return 0; };
const Updates = {
  SEEN: 'byte:seenVersion', latest: null, pending: null, checkedAt: 0,
  async load() {
    try { const r = await fetch('/__byte/releases', { cache: 'no-cache' }); if (!r.ok) return null; const j = await r.json(); return (j.releases || []).filter(x => x && /^\d+\.\d+(\.\d+)?$/.test(x.version))[0] || null; } catch { return null; }
  },
  async start(returning) {
    const r = this.latest = await this.load();
    this.checkedAt = Date.now();
    if (!r) return;
    byteVersion = r.version;
    const seen = store.get(this.SEEN);
    // Someone opening BYTE for the first time has nothing to catch up on.
    if (!seen && !returning) return store.set(this.SEEN, r.version);
    if (!seen || verCmp(r.version, seen) > 0) { this.pending = { kind: 'new', r }; this.maybeShow(); }
  },
  // While BYTE stays open: has the server been updated since this window loaded?
  async recheck() {
    if (!byteVersion || document.hidden || Date.now() - this.checkedAt < 20 * 60000) return;
    this.checkedAt = Date.now();
    const r = await this.load();
    if (r && verCmp(r.version, byteVersion) > 0 && r.version !== this.dismissedReload && !(this.pending && this.pending.r.version === r.version && this.pending.kind === 'reload')) { this.pending = { kind: 'reload', r }; this.maybeShow(); }
  },
  quiet() { return !!active && !active.url && !fsOn(); },      // only over the new tab page
  maybeShow() {
    const box = $('whatsNew');
    if (!this.pending) { if (!box.hidden) closePop(box); return; }
    if (!this.quiet()) { if (!box.hidden) closePop(box); return; }       // a website or a game is showing: wait
    if (box.classList.contains('open') && box.dataset.v === this.pending.kind + this.pending.r.version) return;
    const { kind, r } = this.pending;
    box.dataset.v = kind + r.version;
    box.querySelector('.wn-title').textContent = kind === 'reload' ? `BYTE ${r.version} is ready` : `BYTE was updated to ${r.version}`;
    const lines = kind === 'reload' ? ['Reload BYTE to get the update. Your tabs come back.'] : [...(r.added || []), ...(r.fixed || []), ...(r.faster || [])].slice(0, 3);
    box.querySelector('.wn-list').replaceChildren(...lines.map(x => { const li = document.createElement('li'); li.textContent = x; return li; }));
    box.querySelector('.wn-go').textContent = kind === 'reload' ? 'Reload now' : 'See what’s new';
    openPop(box);
  },
  dismiss(version) {
    if (!this.pending) return;
    if (this.pending.kind === 'new') store.set(this.SEEN, version || this.pending.r.version);
    else this.dismissedReload = this.pending.r.version;            // not again in this window
    this.pending = null; this.maybeShow();
  },
};
$('whatsNew').querySelector('.wn-x').innerHTML = icon('x');
$('whatsNew').querySelector('.wn-x').addEventListener('click', () => Updates.dismiss());
$('whatsNew').querySelector('.wn-go').addEventListener('click', () => {
  const p = Updates.pending; if (!p) return;
  if (p.kind === 'reload') { Session.save(); return location.reload(); }
  Updates.dismiss(); newTab('byte://changelog');
});
setInterval(() => Updates.recheck(), 5 * 60000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) Updates.recheck(); });

// ---------- full screen for the page ----------
// The page area (web page, game or BYTE page) fills the whole screen; Esc leaves, as usual.
const fsOn = () => document.fullscreenElement === $('views');
function toggleFullscreen() {
  if (fsOn()) return document.exitFullscreen().catch(() => {});
  const v = $('views');
  if (!v.requestFullscreen) return toast('This browser does not allow full screen here.');
  v.requestFullscreen({ navigationUI: 'hide' }).then(() => {
    // In full screen the browser lets a page ask for keys it otherwise keeps: tab shortcuts then reach BYTE.
    try { if (navigator.keyboard && navigator.keyboard.lock) navigator.keyboard.lock(['KeyT', 'KeyW', 'Tab']).catch(() => {}); } catch {}
    try { if (active && active.frame) active.frame.focus(); } catch {}
  }, () => toast('This browser did not allow full screen. In an about:blank tab or inside another page it can be switched off.'));
}
document.addEventListener('fullscreenchange', () => {
  const on = fsOn(), b = $('fsBtn');
  root.classList.toggle('page-fs', on);
  b.setAttribute('aria-pressed', on); b.title = on ? 'Leave full screen (Esc)' : 'Full screen';
  if (!on) try { if (navigator.keyboard && navigator.keyboard.unlock) navigator.keyboard.unlock(); } catch {}
});
$('fsBtn').addEventListener('click', toggleFullscreen);
$('fsBtn').hidden = !document.fullscreenEnabled;

// ---------- start ----------
// The backdrop's first layer follows the theme saved from last time; pin it so a
// theme change crossfades instead of swapping instantly.
(() => { const l = $('backdrop').firstElementChild; l.style.backgroundImage = getComputedStyle(l).backgroundImage; l.dataset.id = themeId; l.classList.remove('first'); })();
setBackdrop({ id: themeId, name: '' }, true);
loadThemes().then(() => {
  const want = Settings.get('theme');
  useTheme(THEME_BY[want] ? want : DEFAULT_THEME);
});
reduceMotion.addEventListener('change', bgSync);
BM.load();
Hist.load();
renderBookmarks();
const start = new URLSearchParams(location.search).get('url');
if (start) try { history.replaceState(history.state, '', location.pathname); } catch {}      // once: a reload must not open it again
Session.start(start && toUrl(start));
Updates.start(returning);
engineNote();
paintTab();
if (BLANK) setTimeout(() => toast('BYTE is open in an about:blank tab. To go back: Settings > Browser tab > Open BYTE normally.', 'Open normally', leaveBlank, 9000), 1200);
addEventListener('byte:ready', () => moveInd(false));
