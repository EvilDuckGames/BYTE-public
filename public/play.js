'use strict';
// byte://play/<id> : the game player. The game itself runs in its own frame, on
// its own origin, drawn directly by the browser. This page only supplies the
// frame around it. Volume, mute, FPS and pause work through the helper that
// BYTE adds to game pages (game-api.js); controls a game cannot honour stay hidden.
(() => {
  const { icon, store, tell, art, Lib } = Page;
  const $ = id => document.getElementById(id);
  const id = new URLSearchParams(location.search).get('id') || '';
  const shell = $('pshell'), stage = $('stage'), box = $('box'), cover = $('cover');
  let game = null, frame = null, src = '', origin = '', sameOrigin = false, caps = null, native = null, loadTimer = 0, tries = 0;
  let audio = store.get('byte:games:audio', { volume: 1, muted: false });
  if (!(audio.volume >= 0 && audio.volume <= 1)) audio = { volume: 1, muted: false };
  let mode = store.get('byte:games:size', 'fit'), fps = store.get('byte:games:fps', false), paused = false, visible = true;
  const perfOn = () => { const s = store.get('byte:settings', {}); return s.gamePerf !== false; };

  for (const [b, i] of [['pRestart', 'restart'], ['pReload', 'reload'], ['pPause', 'pause'], ['pFps', 'gauge'], ['pPerf', 'bolt'], ['pFull', 'full'], ['revealBtn', 'chevDown']]) $(b).innerHTML = icon(i);
  $('pBack').innerHTML = icon('back') + '<span>Games</span>';

  const post = (type, extra) => { if (frame && frame.contentWindow) frame.contentWindow.postMessage(Object.assign({ byte: 1, type }, extra), origin || '*'); };
  const focusGame = () => { if (frame) { try { frame.focus(); } catch {} post('focus'); } };

  // ---- cover: loading and errors
  function showCover(kind, title, text, buttons = []) {
    const p = $('coverPanel');
    p.replaceChildren();
    if (kind === 'loading') { const s = document.createElement('div'); s.className = 'spinner'; p.append(s); }
    const h = document.createElement('h2'); h.textContent = title; p.append(h);
    if (text) { const t = document.createElement('p'); t.textContent = text; p.append(t); }
    if (buttons.length) {
      const row = document.createElement('div'); row.className = 'btns';
      for (const [label, fn, primary] of buttons) { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn ' + (primary ? 'primary' : 'ghost'); b.textContent = label; b.addEventListener('click', fn); row.append(b); }
      p.append(row);
    }
    cover.classList.remove('gone');
  }
  const hideCover = () => cover.classList.add('gone');
  const backToGames = () => { location.href = '/__byte/page/games'; };
  let noteTimer = 0;
  function note(text, action, fn) {
    const n = $('pnote'); n.replaceChildren(); clearTimeout(noteTimer);
    if (!text) { n.hidden = true; return; }
    const s = document.createElement('span'); s.textContent = text; n.append(s);
    if (action) { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn ghost'; b.style.color = '#fff'; b.textContent = action; b.addEventListener('click', () => { note(null); fn(); }); n.append(b); }
    n.hidden = false;
    noteTimer = setTimeout(() => { n.hidden = true; }, 9000);
  }

  // ---- the game frame
  function mount() {
    clearTimeout(loadTimer);
    if (frame) frame.remove();
    caps = null; paused = false; paintControls();
    frame = document.createElement('iframe');
    frame.title = game.title;
    // A game never gets: top navigation, popups, downloads, or (when it shares BYTE's address) an origin.
    frame.setAttribute('sandbox', 'allow-scripts allow-pointer-lock allow-forms allow-modals allow-orientation-lock' + (sameOrigin ? '' : ' allow-same-origin'));
    frame.setAttribute('allow', 'fullscreen; gamepad; autoplay; accelerometer; gyroscope; screen-wake-lock');
    frame.setAttribute('allowfullscreen', '');
    frame.referrerPolicy = 'no-referrer';
    const mine = frame;
    frame.addEventListener('load', () => {
      if (frame !== mine) return;
      clearTimeout(loadTimer);
      setTimeout(() => { if (frame === mine) { hideCover(); focusGame(); } }, 120);
      post('hello');
    });
    showCover('loading', game.title, 'Loading…');
    loadTimer = setTimeout(() => { if (frame === mine && !cover.classList.contains('gone')) showCover('loading', game.title, 'Still loading. Large games can take a while the first time.', [['Reload', () => start(true)], ['Back to Games', backToGames]]); }, 25000);
    frame.src = src;
    box.append(frame);
    layout();
  }
  async function start(fresh) {
    note(null);
    showCover('loading', game ? game.title : 'Loading…', game ? 'Loading…' : '');
    let r;
    try { r = await fetch(`/__byte/games/${encodeURIComponent(id)}/play`, { cache: 'no-store' }); }
    catch { return showCover('error', 'Can’t reach BYTE', 'Check your connection, then try again.', [['Try again', () => start(fresh), true], ['Back to Games', backToGames]]); }
    if (!r.ok) return showCover('error', 'This game isn’t available', 'It may have been removed or is being updated.', [['Back to Games', backToGames, true]]);
    const j = await r.json();
    game = j.game;
    document.title = game.title;
    $('pTitle').textContent = game.title;
    art($('coverArt'), game);
    // Games run on their own address when the server has one; otherwise on BYTE's, locked in a sandbox.
    origin = j.origin || (j.port && location.protocol === 'http:' ? `http://${location.hostname}:${j.port}` : '');
    // The games address may be blocked where BYTE's own is not (BYTE can be shown at another site's address).
    // If it does not answer, the game runs from BYTE's address instead, locked in a sandbox (no saved progress there).
    if (origin && origin !== location.origin) {
      const ok = await new Promise(done => {
        const c = new AbortController(), t = setTimeout(() => { c.abort(); done(false); }, 5000);
        fetch(origin + '/__byte/game-api.js', { mode: 'cors', cache: 'no-store', signal: c.signal }).then(x => { clearTimeout(t); done(x.ok); }, () => { clearTimeout(t); done(false); });
      });
      if (!ok) origin = '';
    }
    sameOrigin = !origin;
    src = (origin || location.origin) + j.path + (fresh ? `?r=${++tries}` : '');
    if (sameOrigin) origin = '';
    Lib.played(game.id);
    native = game.width && game.height ? { w: game.width, h: game.height, fixed: true } : null;
    mount();
  }

  // ---- size: Fit (keeps the game's shape when it is known), Fill, or 1:1
  function modes() { return native ? ['fit', 'fill', 'original'] : ['fill']; }
  function layout() {
    const list = modes(), m = list.includes(mode) ? mode : list[0];
    $('pSize').textContent = { fit: 'Fit', fill: 'Fill', original: '1:1' }[m];
    $('pSize').hidden = list.length < 2;
    $('pSize').title = { fit: 'Fit: the whole game is visible, in its own shape', fill: 'Fill: the game uses the whole window', original: '1:1: the game at its own size' }[m] + ' (click to change)';
    stage.classList.toggle('original', m === 'original');
    const W = stage.clientWidth, H = stage.clientHeight;
    const f = frame ? frame.style : {};
    if (m === 'fill' || !native) { box.style.width = '100%'; box.style.height = '100%'; f.width = '100%'; f.height = '100%'; f.transform = ''; return; }
    // The game always gets its own size to draw at; Fit only scales the finished picture.
    const k = m === 'original' ? 1 : Math.min(W / native.w, H / native.h);
    box.style.width = Math.max(1, Math.floor(native.w * k)) + 'px'; box.style.height = Math.max(1, Math.floor(native.h * k)) + 'px';
    f.width = native.w + 'px'; f.height = native.h + 'px'; f.transform = k === 1 ? '' : `scale(${k})`;
  }
  new ResizeObserver(layout).observe(stage);
  $('pSize').addEventListener('click', () => { const l = modes(); mode = l[(l.indexOf(l.includes(mode) ? mode : l[0]) + 1) % l.length]; store.set('byte:games:size', mode); layout(); focusGame(); });

  // ---- controls
  function paintControls() {
    const a = !!(caps && caps.audio);
    for (const x of ['pMute', 'vol', 'audioSep']) $(x).hidden = !a;
    $('pFps').hidden = !caps;
    $('pPause').hidden = !(caps && caps.pause);
    const silent = audio.muted || audio.volume === 0;
    $('pMute').innerHTML = icon(silent ? 'mute' : 'vol'); $('pMute').setAttribute('aria-pressed', silent); $('pMute').title = silent ? 'Unmute (M)' : 'Mute (M)'; $('pMute').setAttribute('aria-label', silent ? 'Unmute' : 'Mute');
    $('vol').value = Math.round(audio.volume * 100);
    $('pPause').innerHTML = icon(paused ? 'play' : 'pause'); $('pPause').setAttribute('aria-pressed', paused); $('pPause').title = paused ? 'Resume' : 'Pause';
    $('pFps').setAttribute('aria-pressed', fps); $('fpsBox').hidden = !(fps && caps);
    $('pPerf').setAttribute('aria-pressed', perfOn());
    const fs = document.fullscreenElement === shell;
    $('pFull').innerHTML = icon(fs ? 'unfull' : 'full'); $('pFull').setAttribute('aria-pressed', fs); $('pFull').title = fs ? 'Exit fullscreen (F)' : 'Fullscreen (F)'; $('pFull').setAttribute('aria-label', fs ? 'Exit fullscreen' : 'Fullscreen');
    $('pFull').hidden = !document.fullscreenEnabled;
  }
  const sendAudio = () => post('audio', { volume: audio.volume, muted: audio.muted || !visible });
  function setAudio(a) { audio = a; store.set('byte:games:audio', audio); sendAudio(); paintControls(); }
  $('pMute').addEventListener('click', () => { setAudio(audio.volume === 0 ? { volume: 0.6, muted: false } : { volume: audio.volume, muted: !audio.muted }); focusGame(); });
  $('vol').addEventListener('input', () => setAudio({ volume: $('vol').value / 100, muted: false }));
  $('vol').addEventListener('change', focusGame);
  $('pPause').addEventListener('click', () => { paused = !paused; post(paused ? 'pause' : 'resume'); paintControls(); if (!paused) focusGame(); });
  $('pFps').addEventListener('click', () => { fps = !fps; store.set('byte:games:fps', fps); post('fps', { on: fps }); if (fps) $('fpsBox').textContent = '-- FPS'; paintControls(); focusGame(); });
  $('pPerf').addEventListener('click', () => { const on = !perfOn(); const s = store.get('byte:settings', {}); s.gamePerf = on; store.set('byte:settings', s); tell('setting', { key: 'gamePerf', value: on }); paintControls(); focusGame(); });
  $('pRestart').addEventListener('click', () => { if (caps && caps.restart) { post('restart'); focusGame(); } else if (game) mount(); });
  $('pReload').addEventListener('click', () => start(true));
  $('pBack').addEventListener('click', backToGames);
  function toggleFull() {
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else shell.requestFullscreen({ navigationUI: 'hide' }).catch(() => note('Fullscreen is not available here.'));
  }
  $('pFull').addEventListener('click', () => { toggleFull(); focusGame(); });
  // In fullscreen the bar slides away; the top edge brings it back.
  let idleTimer = 0;
  const wake = () => { shell.classList.remove('idle'); clearTimeout(idleTimer); if (document.fullscreenElement) idleTimer = setTimeout(() => { if (!$('pbar').matches(':hover, :focus-within')) shell.classList.add('idle'); else wake(); }, 2600); };
  document.addEventListener('fullscreenchange', () => { paintControls(); wake(); layout(); focusGame(); });
  for (const x of [$('reveal'), $('revealBtn'), $('pbar')]) for (const ev of ['pointerenter', 'pointerdown', 'pointermove']) x.addEventListener(ev, wake);
  addEventListener('keydown', e => {
    if (e.target.tagName === 'INPUT' || e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'f') { e.preventDefault(); toggleFull(); } else if (k === 'm' && caps && caps.audio) { e.preventDefault(); $('pMute').click(); }
  });

  // ---- messages from the game (through the helper)
  addEventListener('message', e => {
    const d = e.data;
    if (!frame || e.source !== frame.contentWindow || !d || d.byte !== 1) return;
    if (d.type === 'hello') {
      caps = { audio: !!(d.caps && d.caps.audio), pause: !!(d.caps && d.caps.pause), restart: !!(d.caps && d.caps.restart) };
      sendAudio(); if (fps) post('fps', { on: true });
      paintControls();
    } else if (d.type === 'fps' && fps) $('fpsBox').textContent = `${Math.max(0, Math.min(999, d.value | 0))} FPS`;
    else if (d.type === 'size' && !(native && native.fixed)) {
      const w = d.width | 0, h = d.height | 0;
      // A canvas much smaller than the window is a fixed-size game: offer Fit and 1:1 for it.
      if (w >= 64 && h >= 64 && w <= 8192 && h <= 8192 && (w < box.clientWidth * 0.9 || h < box.clientHeight * 0.9) && !native) { native = { w, h }; layout(); }
    } else if (d.type === 'error' && !cover.classList.contains('gone')) note('This game ran into a problem while starting.', 'Reload', () => start(true));
    else if (d.type === 'ready') { clearTimeout(loadTimer); hideCover(); }
  });
  // ---- messages from the browser window (tab hidden or shown)
  Page.onMessage(d => {
    if (d.type !== 'visible') return;
    visible = !!d.on;
    sendAudio();
    if (caps && caps.pause && !paused) post(visible ? 'resume' : 'pause');
    if (visible) { tell('game', { on: true }); focusGame(); }
  });
  addEventListener('pagehide', () => tell('game', { on: false }));
  addEventListener('pageshow', () => tell('game', { on: true }));
  stage.addEventListener('pointerdown', focusGame);

  paintControls();
  if (!/^[a-z0-9-]{3,64}$/.test(id)) showCover('error', 'This game isn’t available', '', [['Back to Games', backToGames, true]]);
  else start(false);
})();
