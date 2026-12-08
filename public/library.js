'use strict';
// byte://games : the library. Favorites and "recently played" stay in this browser.
(() => {
  const { icon, art, Lib, open } = Page;
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  let games = [], by = {}, cat = new URLSearchParams(location.search).get('show') === 'fav' ? 'fav' : 'all', query = '', sort = Page.store.get('byte:games:sort', 'top'), current = null, lastFocus = null;
  $('sIcon').innerHTML = icon('search'); $('dClose').innerHTML = icon('x');
  $('sort').value = ['top', 'az', 'new', 'played'].includes(sort) ? sort : 'top';

  const play = (g, newTab) => { if (newTab) open('byte://play/' + g.id, true); else location.href = '/__byte/page/play?id=' + encodeURIComponent(g.id); };
  function blank(kind) {
    const box = $('blank');
    box.replaceChildren();
    if (!kind) return;
    const b = el('div', 'blank glass');
    const text = {
      none: ['pad', 'No games here yet', 'New games will show up on this page as soon as they are added.'],
      search: ['search', `Nothing matches “${query}”`, 'Try a shorter word, or look through everything.'],
      fav: ['heart', 'No favorites yet', 'Tap the heart on any game to keep it here.'],
      cat: ['pad', 'Nothing in this category', 'Have a look at the other games.'],
      error: ['reload', 'The games could not be loaded', 'Check your connection and try again.'],
    }[kind];
    b.innerHTML = `<div class="ico">${icon(text[0])}</div>`;
    b.append(el('h2', '', text[1]), el('p', '', text[2]));
    if (kind !== 'none') {
      const btn = el('button', 'btn primary', kind === 'error' ? 'Try again' : 'Show all games'); btn.type = 'button';
      btn.addEventListener('click', () => { if (kind === 'error') return load(); query = ''; $('q').value = ''; cat = 'all'; draw(); });
      b.append(btn);
    }
    box.append(b);
  }
  function skeleton() {
    $('grid').replaceChildren(...Array.from({ length: 8 }, () => { const c = el('div', 'card skel'); c.innerHTML = '<div class="shot"></div><div class="meta"><div class="l a"></div><div class="l b"></div><div class="l c"></div></div>'; return c; }));
  }
  function card(g, n, favs) {
    const c = el('article', 'card'); c.style.setProperty('--n', Math.min(n, 14)); c.dataset.id = g.id;
    const openBtn = el('button', 'open'); openBtn.type = 'button'; openBtn.setAttribute('aria-label', `${g.title}: details`);
    openBtn.addEventListener('click', () => detail(g, openBtn));
    const shot = el('div', 'shot'); shot.append(art(el('div'), g));
    const p = el('button', 'play'); p.type = 'button'; p.innerHTML = icon('play') + '<span>Play</span>'; p.setAttribute('aria-label', `Play ${g.title}`);
    p.addEventListener('click', e => play(g, e.ctrlKey || e.metaKey));
    p.addEventListener('auxclick', e => { if (e.button === 1) play(g, true); });
    const h = el('button', 'heart'); h.type = 'button'; h.innerHTML = icon('heart');
    const paint = on => { h.setAttribute('aria-pressed', on); h.setAttribute('aria-label', on ? `Remove ${g.title} from favorites` : `Add ${g.title} to favorites`); h.title = on ? 'Remove from favorites' : 'Add to favorites'; };
    paint(favs.has(g.id));
    h.addEventListener('click', () => { paint(Lib.toggleFav(g.id)); draw(); });
    const meta = el('div', 'meta'); meta.append(el('h3', '', g.title));
    if (g.description) meta.append(el('p', '', g.description));
    if (g.category) meta.append(el('span', 'cat', g.category));
    c.append(openBtn, shot, p, h, meta);
    return c;
  }
  function chips() {
    const favs = Lib.favs(), cats = [...new Set(games.map(g => g.category).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const list = [['all', 'All', null], ['fav', `Favorites${[...favs].some(id => by[id]) ? ' · ' + [...favs].filter(id => by[id]).length : ''}`, 'heart'], ...cats.map(c => ['c:' + c, c, null])];
    if (!list.some(x => x[0] === cat)) cat = 'all';
    $('chips').replaceChildren(...list.map(([key, label, ic]) => {
      const b = el('button', 'chipb'); b.type = 'button'; b.innerHTML = ic ? icon(ic) : ''; b.append(label);
      b.setAttribute('aria-pressed', key === cat);
      b.addEventListener('click', () => { cat = key; draw(); });
      return b;
    }));
    $('chips').hidden = !games.length;
  }
  function draw() {
    const favs = Lib.favs(), recent = Lib.recent().filter(r => by[r.id]), q = query.trim().toLowerCase();
    const browsing = !q && cat === 'all';
    // featured + recent rows only while browsing everything
    const feat = games.filter(g => g.featured);
    $('featSec').hidden = !(browsing && feat.length);
    if (!$('featSec').hidden) $('featured').replaceChildren(...feat.map(g => {
      const b = el('button', 'feature'); b.type = 'button'; b.append(art(el('div'), g));
      const info = el('div', 'info'), t = el('div');
      t.append(el('span', 'badge', g.category || 'Featured'), el('h3', '', g.title)); if (g.description) t.append(el('p', '', g.description));
      const go = el('span', 'go'); go.innerHTML = icon('play'); info.append(t, go); b.append(info);
      b.setAttribute('aria-label', `${g.title}: details`);
      b.addEventListener('click', () => detail(g, b));
      return b;
    }));
    // Favorites: newest first. Games that are no longer in the library are skipped here and kept in
    // storage (they come back if the game does); the Favorites view offers to clear them.
    const favGames = [...favs].reverse().map(id => by[id]).filter(Boolean), gone = [...favs].filter(id => !by[id]);
    $('favSec').hidden = !(browsing && favGames.length);
    if (!$('favSec').hidden) {
      $('favCount').textContent = `${favGames.length} game${favGames.length === 1 ? '' : 's'}`;
      $('favAll').hidden = favGames.length <= 8;
      $('favRow').replaceChildren(...favGames.slice(0, 8).map(g => {
        const b = el('button', 'mini'); b.type = 'button'; b.title = `Play ${g.title}`; b.dataset.id = g.id;
        b.append(art(el('div'), g), el('span', '', g.title));
        b.addEventListener('click', e => play(g, e.ctrlKey || e.metaKey));
        return b;
      }));
    }
    const note = $('favNote'), lines = [];
    if (!Lib.saved) lines.push('This browser is not saving favorites (its storage is off or full), so they will be gone when you close BYTE.');
    if (cat === 'fav' && gone.length && games.length) lines.push(`${gone.length} of your favorites ${gone.length === 1 ? 'is' : 'are'} not in the library right now.`);
    note.hidden = !lines.length;
    note.replaceChildren(lines.join(' '));
    if (cat === 'fav' && gone.length && games.length) { const b = el('button', 'btn ghost', 'Remove from favorites'); b.type = 'button'; b.id = 'favClean'; b.addEventListener('click', () => { Lib.dropFavs(gone); draw(); }); note.append(' ', b); }
    $('recentSec').hidden = !(browsing && recent.length);
    if (!$('recentSec').hidden) $('recent').replaceChildren(...recent.slice(0, 8).map(r => {
      const g = by[r.id], b = el('button', 'mini'); b.type = 'button'; b.title = `Play ${g.title}`;
      b.append(art(el('div'), g), el('span', '', g.title));
      b.addEventListener('click', e => play(g, e.ctrlKey || e.metaKey));
      return b;
    }));
    chips();
    let list = (cat === 'fav' ? favGames : games).filter(g => (cat === 'all' || cat === 'fav' || 'c:' + g.category === cat) &&
      (!q || [g.title, g.description, g.category, ...(g.tags || [])].join(' ').toLowerCase().includes(q)));
    const at = Object.fromEntries(recent.map(r => [r.id, r.at]));
    if (sort === 'az') list.sort((a, b) => a.title.localeCompare(b.title));
    else if (sort === 'new') list.sort((a, b) => b.added - a.added);
    else if (sort === 'played') list.sort((a, b) => (at[b.id] || 0) - (at[a.id] || 0));
    else if (cat !== 'fav') list = [...list.filter(g => g.featured), ...list.filter(g => !g.featured)];
    $('allTitle').textContent = q ? 'Results' : cat === 'fav' ? 'Favorites' : cat === 'all' ? 'All games' : cat.slice(2);
    $('count').textContent = list.length ? `${list.length} game${list.length === 1 ? '' : 's'}` : '';
    $('sort').hidden = games.length < 2;
    $('grid').replaceChildren(...list.map((g, i) => card(g, i, favs)));
    blank(list.length ? null : !games.length ? 'none' : q ? 'search' : cat === 'fav' ? 'fav' : 'cat');
  }
  // ---- detail panel
  function detail(g, from) {
    current = g; lastFocus = from || document.activeElement;
    art($('dArt'), g);
    $('dCat').textContent = g.category || ''; $('dCat').hidden = !g.category;
    $('dTitle').textContent = g.title;
    $('dDesc').textContent = g.description || ''; $('dDesc').hidden = !g.description;
    $('dTags').replaceChildren(...(g.tags || []).map(t => el('span', '', t)));
    $('dPlay').innerHTML = icon('play') + '<span>Play</span>';
    const fav = on => { $('dFav').setAttribute('aria-pressed', on); $('dFav').innerHTML = icon('heart') + `<span>${on ? 'In favorites' : 'Favorite'}</span>`; };
    fav(Lib.favs().has(g.id));
    $('dFav').onclick = () => { fav(Lib.toggleFav(g.id)); draw(); };
    const get = $('dGet');                       // only exists for games that can be saved as one file
    get.hidden = !g.download;
    if (g.download) { get.href = `/__byte/games/${encodeURIComponent(g.id)}/download`; get.setAttribute('download', ''); get.innerHTML = icon('down') + '<span>Download</span>'; get.title = 'Save this game to play it without the internet'; }
    else { get.removeAttribute('href'); get.replaceChildren(); }
    for (const x of [$('veil'), $('detail')]) { x.hidden = false; void x.offsetWidth; x.classList.add('open'); }
    $('dPlay').focus({ preventScroll: true });
  }
  function closeDetail() {
    if (!current) return;
    current = null;
    for (const x of [$('veil'), $('detail')]) { x.classList.remove('open'); setTimeout(() => { if (!x.classList.contains('open')) x.hidden = true; }, 330); }
    if (lastFocus && lastFocus.isConnected) lastFocus.focus({ preventScroll: true });
  }
  $('dPlay').addEventListener('click', e => current && play(current, e.ctrlKey || e.metaKey));
  $('dClose').addEventListener('click', closeDetail);
  $('veil').addEventListener('click', closeDetail);
  addEventListener('keydown', e => {
    if (e.key === 'Escape' && current) { e.preventDefault(); closeDetail(); }
    else if (e.key === '/' && !current && document.activeElement !== $('q')) { e.preventDefault(); $('q').focus(); }
    else if (e.key === 'Tab' && current) {       // keep focus inside the panel
      const f = [...$('detail').querySelectorAll('button, a[href]')].filter(x => !x.hidden);
      const i = f.indexOf(document.activeElement);
      if (e.shiftKey && i <= 0) { e.preventDefault(); f[f.length - 1].focus(); } else if (!e.shiftKey && i === f.length - 1) { e.preventDefault(); f[0].focus(); }
    }
  });
  let qt = 0;
  $('q').addEventListener('input', () => { clearTimeout(qt); qt = setTimeout(() => { query = $('q').value; draw(); }, 90); });
  $('q').addEventListener('keydown', e => { if (e.key === 'Escape' && $('q').value) { e.stopPropagation(); $('q').value = ''; query = ''; draw(); } });
  $('sort').addEventListener('change', () => { sort = $('sort').value; Page.store.set('byte:games:sort', sort); draw(); });
  for (const row of [$('featured'), $('recent'), $('chips')]) row.addEventListener('wheel', e => {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && row.scrollWidth > row.clientWidth + 1) {
      const max = row.scrollWidth - row.clientWidth;
      if ((e.deltaY < 0 && row.scrollLeft <= 0) || (e.deltaY > 0 && row.scrollLeft >= max - 1)) return;       // at the end: let the page scroll
      row.scrollLeft += e.deltaY; e.preventDefault();
    }
  }, { passive: false });

  async function load() {
    blank(null); skeleton(); $('sort').hidden = true; $('chips').hidden = true;
    try {
      const r = await fetch('/__byte/games', { cache: 'no-cache' });
      if (!r.ok) throw new Error(r.status);
      games = (await r.json()).games || [];
      by = Object.fromEntries(games.map(g => [g.id, g]));
      draw();
      const want = new URLSearchParams(location.search).get('game');
      if (want && by[want]) detail(by[want]);
    } catch { games = []; by = {}; $('grid').replaceChildren(); $('count').textContent = ''; $('featSec').hidden = $('recentSec').hidden = true; blank('error'); }
  }
  $('favAll').addEventListener('click', () => { cat = 'fav'; draw(); $('allSec').scrollIntoView({ block: 'start' }); });
  // Coming back from a game, or a change made in another BYTE tab: favorites and "recently played" may have changed.
  addEventListener('pageshow', e => { if (e.persisted) draw(); });
  addEventListener('storage', e => { if (games.length && (!e.key || /^byte:games:(fav|recent)$/.test(e.key))) { draw(); if (current) $('dFav').setAttribute('aria-pressed', Lib.favs().has(current.id)); } });
  load();
})();
