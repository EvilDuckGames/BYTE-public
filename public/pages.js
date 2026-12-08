'use strict';
// Shared by BYTE's own pages. Talks to the browser window around the page.
const Page = (() => {
  const ICONS = {
    search: '<circle cx="11" cy="11" r="6.5"/><path d="M20 20l-4.2-4.2"/>', x: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
    play: '<path d="M8 5.5v13l11-6.5z"/>', heart: '<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/>',
    pad: '<path d="M7.5 8h9a4.5 4.5 0 0 1 4.4 5.3l-.5 2.7a2.4 2.4 0 0 1-4.2 1.1L14.5 15h-5l-1.7 2.1a2.4 2.4 0 0 1-4.2-1.1l-.5-2.7A4.5 4.5 0 0 1 7.5 8z"/><path d="M8 11v2.5M6.75 12.25h2.5M15.5 11.5h.01M17.5 13.5h.01"/>',
    back: '<path d="M15 5l-7 7 7 7"/>', down: '<path d="M12 4v11M7 11l5 5 5-5M5 20h14"/>', star: '<path d="M12 3.6l2.55 5.2 5.75.830-4.16 4.05.980 5.72L12 16.7l-5.12 2.7.980-5.72L3.7 9.63l5.75-.830z"/>',
    clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>', restart: '<path d="M4 12a8 8 0 1 0 2.34-5.66M4 4v4.5h4.5"/>', reload: '<path d="M20 12a8 8 0 1 1-2.34-5.66M20 4v4.5h-4.5"/>',
    full: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>', unfull: '<path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/>',
    vol: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>', mute: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>',
    pause: '<path d="M8.5 5.5v13M15.5 5.5v13" stroke-width="2.6"/>', bolt: '<path d="M13 3L5 13.5h6L10.5 21 19 10h-6z"/>', gauge: '<path d="M4.5 16a8 8 0 1 1 15 0"/><path d="M12 14l4-5"/>',
    chevDown: '<path d="M7 10l5 5 5-5"/>',
  };
  const icon = n => `<svg class="i" viewBox="0 0 24 24" aria-hidden="true">${ICONS[n]}</svg>`;
  // Kept in this browser. When the browser will not store anything (storage switched off, or full),
  // values still work until the page is closed, and set() answers false so the page can say so.
  const mem = {};
  const store = {
    get(k, d) { if (k in mem) return mem[k]; try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch { return d; } },
    set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); delete mem[k]; return true; } catch { mem[k] = v; return false; } },
  };
  const tell = (type, extra) => { if (parent !== window) parent.postMessage(Object.assign({ __byte: 1, type }, extra), location.origin); };
  // Ask the browser to open something (a byte:// page or a web address).
  const open = (url, newTab) => { if (parent === window) location.href = '/browse?url=' + encodeURIComponent(url); else tell('open', { url, newTab: !!newTab }); };
  // BYTE's shortcuts also work while one of its own pages has the keyboard. Alt ones are skipped in
  // text boxes (Alt + a letter types a character on some keyboards), and a key the page used is left alone.
  addEventListener('keydown', e => {
    if (e.defaultPrevented || !e.isTrusted || parent === window) return;
    const mod = e.ctrlKey || e.metaKey, box = e.target && e.target.closest && e.target.closest('input, textarea, select, [contenteditable]');
    if (!(mod && !e.altKey) && !(e.altKey && !mod && !box)) return;
    const k = /^Key[A-Z]$/.test(e.code) ? e.code.slice(3).toLowerCase() : String(e.key).toLowerCase();
    const mine = mod ? ['t', 'w', 'l', 'r', 'tab'].includes(k) && (k === 'tab' ? e.ctrlKey : true) : /^[tdwbgrh\[\]1-9]$/.test(k) || /^(Digit[1-9]|Bracket(Left|Right))$/.test(e.code);
    if (!mine) return;
    // Same rules as BYTE applies itself, so a key BYTE will not act on is left to the browser (Ctrl+Shift+R, Ctrl+R on a Mac…).
    if (mod) {
      if (e.shiftKey && k !== 't' && k !== 'tab') return;
      const mac = /Mac|iPhone|iPad/.test(navigator.platform || '');
      if (k === 'tab' ? !e.ctrlKey : mac ? !e.metaKey : !e.ctrlKey) return;
    }
    e.preventDefault();
    tell('key', { key: e.key, code: e.code, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, shiftKey: e.shiftKey });
  });
  const listeners = [];
  addEventListener('message', e => { if (e.origin === location.origin && e.source === parent && e.data && e.data.__byte === 1) for (const fn of listeners) fn(e.data); });
  // Thumbnail, or generated artwork when a game has none.
  function art(el, g) {
    el.classList.add('art');
    if (g.thumb) { el.classList.remove('made'); el.style.backgroundImage = `url("${g.thumb}")`; el.textContent = ''; return el; }
    let h = 0; for (const c of g.id) h = (h * 31 + c.charCodeAt(0)) >>> 0;
    el.classList.add('made'); el.style.backgroundImage = ''; el.style.setProperty('--h', 185 + h % 95);      // cyan to violet
    const b = document.createElement('b');
    b.textContent = g.title.split(/\s+/).filter(Boolean).slice(0, 2).map(w => w[0]).join('').toUpperCase();
    el.replaceChildren(b);
    return el;
  }
  const FAV = 'byte:games:fav', GAME_ID = /^[a-z0-9-]{3,64}$/;
  const Lib = {
    saved: true,                                   // false after a favorite could not be stored in this browser
    // Favorite game ids, oldest first, each once. Anything else found in storage (an older format, a
    // damaged value, the same game twice) is cleaned up here, so one bad entry cannot break the page.
    favList() {
      const raw = store.get(FAV, []), out = [];
      for (const x of Array.isArray(raw) ? raw : []) { const id = typeof x === 'string' ? x : x && typeof x.id === 'string' ? x.id : ''; if (GAME_ID.test(id) && !out.includes(id)) out.push(id); }
      const list = out.slice(-500);
      if (JSON.stringify(list) !== JSON.stringify(raw)) store.set(FAV, list);
      return list;
    },
    favs: () => new Set(Lib.favList()),
    setFav(id, on) {
      const list = Lib.favList().filter(x => x !== id);
      if (on && GAME_ID.test(id)) list.push(id);
      Lib.saved = store.set(FAV, list.slice(-500));
      return list.includes(id);
    },
    toggleFav: id => Lib.setFav(id, !Lib.favs().has(id)),
    dropFavs(ids) { const gone = new Set(ids); Lib.saved = store.set(FAV, Lib.favList().filter(x => !gone.has(x))); },
    recent: () => store.get('byte:games:recent', []).filter(r => r && r.id),
    played(id) { store.set('byte:games:recent', [{ id, at: Date.now() }, ...Lib.recent().filter(r => r.id !== id)].slice(0, 12)); },
  };
  return { icon, store, tell, open, art, Lib, onMessage: fn => listeners.push(fn) };
})();
