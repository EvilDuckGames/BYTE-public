'use strict';
// BYTE owner dashboard. Every request carries the sign-in token from this
// page's own session storage; the server checks it on every call. Nothing here
// decides what is allowed: the server does.
(() => {
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const KEY = 'byte:owner';
  let token = ''; try { token = sessionStorage.getItem(KEY) || ''; } catch {}
  let state = { games: [], storage: {}, limits: {}, gamesOrigin: '', categories: [] }, editing = null, dirty = false;
  const thumbs = new Map();                        // id:rev -> blob URL

  async function api(path, opts = {}) {
    const r = await fetch('/admin/api' + path, { ...opts, headers: { 'x-byte-admin': '1', ...(token ? { authorization: 'Bearer ' + token } : {}), ...(opts.headers || {}) }, cache: 'no-store' });
    if (r.status === 401 && path !== '/login') { signedOut(); throw new Error('Signed out. Sign in again.'); }
    const type = r.headers.get('content-type') || '';
    const body = type.includes('json') ? await r.json() : null;
    if (!r.ok) throw new Error((body && body.error) || `Request failed (${r.status})`);
    return body;
  }
  let toastTimer = 0;
  function toast(msg, bad) { const t = $('toast'); t.textContent = msg; t.className = bad ? 'bad' : ''; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, bad ? 7000 : 3500); }
  const fail = e => toast(e.message || String(e), true);
  const size = n => (n >= 1073741824 ? (n / 1073741824).toFixed(2) + ' GB' : n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : (n || 0) + ' B');

  // ---- sign in / out
  function signedOut() { token = ''; try { sessionStorage.removeItem(KEY); } catch {} $('app').hidden = true; $('login').hidden = false; closeEditor(true); closePreview(); $('pw').value = ''; $('pw').focus(); }
  async function boot() {
    let st;
    try { st = await api('/status'); } catch (e) { $('login').hidden = false; $('loginErr').textContent = 'The server cannot be reached.'; return; }
    if (!st.configured) {
      $('login').hidden = false; $('pw').disabled = $('loginBtn').disabled = true;
      $('loginHelp').textContent = 'No owner password has been set on this server yet. On the server, run: node scripts/set-owner-password.js  — then reload this page.';
      return;
    }
    if (st.signedIn) return enter();
    signedOut();
  }
  $('loginForm').addEventListener('submit', async e => {
    e.preventDefault();
    $('loginErr').textContent = ''; $('loginBtn').disabled = true;
    try {
      const r = await api('/login', { method: 'POST', body: JSON.stringify({ password: $('pw').value }) });
      token = r.token; try { sessionStorage.setItem(KEY, token); } catch {}
      $('pw').value = '';
      enter();
    } catch (err) { $('loginErr').textContent = err.message; }
    $('loginBtn').disabled = false;
  });
  $('signOut').addEventListener('click', async () => { try { await api('/logout', { method: 'POST' }); } catch {} signedOut(); });
  async function enter() { $('login').hidden = true; $('app').hidden = false; await refresh(); }

  // ---- library
  async function refresh() {
    try { state = await api('/games'); } catch (e) { return fail(e); }
    draw();
    if (editing) { const g = state.games.find(x => x.id === editing.id); if (g) { editing = g; fillFacts(g); } else closeEditor(true); }
  }
  async function thumbUrl(g) {
    if (!g.hasThumb) return '';
    const k = g.id + ':' + (g.thumbRev || 0);
    if (!thumbs.has(k)) {
      const r = await fetch(`/admin/api/games/${g.id}/thumb`, { headers: { authorization: 'Bearer ' + token }, cache: 'no-store' });
      thumbs.set(k, r.ok ? URL.createObjectURL(await r.blob()) : '');
    }
    return thumbs.get(k);
  }
  function paintThumb(box, g) {
    box.style.backgroundImage = ''; box.textContent = g.hasThumb ? '' : 'No image';
    if (g.hasThumb) thumbUrl(g).then(u => { if (u) { box.style.backgroundImage = `url("${u}")`; box.textContent = ''; } }).catch(() => {});
  }
  const picked = new Set(); let shownIds = [];
  $('pickAll').addEventListener('change', () => { for (const id of shownIds) $('pickAll').checked ? picked.add(id) : picked.delete(id); draw(); });
  async function bulk(published) {
    const ids = [...picked];
    if (!ids.length) return;
    $('bulkPub').disabled = $('bulkUnpub').disabled = true;
    try {
      const r = await api('/games/publish', { method: 'POST', body: JSON.stringify({ ids, published }) });
      toast(`${r.changed} ${r.changed === 1 ? 'game' : 'games'} ${published ? 'published' : 'unpublished'}` + (r.skipped.length ? `. ${r.skipped.length} skipped (no start page chosen): ${r.skipped.slice(0, 3).join(', ')}${r.skipped.length > 3 ? '…' : ''}` : '.'));
      picked.clear(); await refresh();
    } catch (e) { fail(e); draw(); }
  }
  $('bulkPub').addEventListener('click', () => bulk(true));
  $('bulkUnpub').addEventListener('click', () => bulk(false));
  function draw() {
    const s = state.storage || {};
    $('storageText').textContent = `${size(s.used)} used` + (s.free != null ? ` · ${size(s.free)} free on disk` : '');
    $('meterFill').style.width = Math.min(100, (s.used / (s.limit || 1)) * 100).toFixed(1) + '%';
    $('limitText').textContent = state.limits.uploadMB ? `Up to ${state.limits.uploadMB} MB each.` : '';
    const live = state.games.filter(g => g.published).length;
    $('counts').textContent = state.games.length ? `${live} published · ${state.games.length - live} draft${state.games.length - live === 1 ? '' : 's'}` : '';
    const q = $('filter').value.trim().toLowerCase();
    const shown = state.games.filter(g => !q || (g.title + ' ' + g.category + ' ' + g.tags.join(' ')).toLowerCase().includes(q));
    $('none').hidden = state.games.length > 0;
    for (const id of [...picked]) if (!state.games.some(g => g.id === id)) picked.delete(id);
    shownIds = shown.map(g => g.id);
    $('bulk').hidden = !state.games.length;
    const n = picked.size, allOn = shown.length > 0 && shown.every(g => picked.has(g.id));
    $('pickAll').checked = allOn; $('pickAll').indeterminate = !allOn && shown.some(g => picked.has(g.id));
    $('pickText').textContent = n ? `${n} selected` : (q ? `Select all ${shown.length} shown` : `Select all ${shown.length}`);
    $('bulkPub').disabled = $('bulkUnpub').disabled = !n;
    $('list').replaceChildren(...shown.map(g => {
      const row = el('div', 'g'); row.dataset.id = g.id; row.draggable = !q;
      const pick = el('input', 'pick'); pick.type = 'checkbox'; pick.checked = picked.has(g.id); pick.setAttribute('aria-label', 'Select ' + g.title);
      pick.addEventListener('change', () => { pick.checked ? picked.add(g.id) : picked.delete(g.id); draw(); });
      row.append(pick);
      const grip = el('div', 'grip', '⋮⋮'); grip.title = 'Drag to change the order on the Games page';
      const th = el('div', 'th'); paintThumb(th, g);
      const info = el('div', 'info'), t = el('div', 't');
      t.append(el('span', '', g.title), el('span', 'badge ' + (g.published ? 'live' : 'draft'), g.published ? 'Published' : 'Draft'));
      if (g.featured) t.append(el('span', 'badge feat', 'Featured'));
      if (!g.entry) t.append(el('span', 'badge warn', 'Choose start page'));
      if (g.errors && g.errors.length) t.append(el('span', 'badge warn', `${g.errors.length} problem${g.errors.length === 1 ? '' : 's'}`));
      const bits = [g.kind === 'zip' ? `Archive · ${g.fileCount} files` : 'Single file', size(g.bytes), g.category || 'No category'];
      if (g.downloadable) bits.push('Download button on');
      info.append(t, el('div', 'sub', bits.join(' · ')));
      const acts = el('div', 'acts');
      const b = (label, cls, fn) => { const x = el('button', 'btn ' + cls, label); x.type = 'button'; x.addEventListener('click', fn); acts.append(x); return x; };
      b('Edit', 'ghost', () => openEditor(g));
      b('Preview', 'ghost', () => openPreview(g, false)).disabled = !g.entry;
      b(g.published ? 'Unpublish' : 'Publish', g.published ? 'ghost' : 'primary', async () => {
        try { await api('/games/' + g.id, { method: 'PATCH', body: JSON.stringify({ published: !g.published }) }); toast(g.published ? 'Unpublished. Visitors no longer see it.' : 'Published. It is now on the Games page.'); refresh(); } catch (e) { fail(e); }
      });
      row.append(grip, th, info, acts);
      return row;
    }));
    $('cats').replaceChildren(...(state.categories || []).map(c => { const o = el('option'); o.value = c; return o; }));
  }
  $('filter').addEventListener('input', draw);
  // drag to reorder
  let dragId = null;
  $('list').addEventListener('dragstart', e => { const r = e.target.closest('.g'); if (!r) return; dragId = r.dataset.id; r.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', dragId); });
  $('list').addEventListener('dragend', () => { dragId = null; for (const r of $('list').children) r.classList.remove('dragging', 'over'); });
  $('list').addEventListener('dragover', e => { if (!dragId) return; e.preventDefault(); const r = e.target.closest('.g'); for (const x of $('list').children) x.classList.toggle('over', x === r && x.dataset.id !== dragId); });
  $('list').addEventListener('drop', async e => {
    if (!dragId) return;
    e.preventDefault();
    const r = e.target.closest('.g'); if (!r || r.dataset.id === dragId) return;
    const ids = state.games.map(g => g.id).filter(id => id !== dragId);
    ids.splice(ids.indexOf(r.dataset.id) + (e.clientY > r.getBoundingClientRect().top + r.offsetHeight / 2 ? 1 : 0), 0, dragId);
    try { await api('/games/order', { method: 'POST', body: JSON.stringify({ ids }) }); refresh(); } catch (err) { fail(err); }
  });

  // ---- uploads (with progress)
  function send(path, file, onProgress) {
    return new Promise((ok, bad) => {
      const x = new XMLHttpRequest();
      x.open('POST', '/admin/api' + path + (path.includes('?') ? '&' : '?') + 'filename=' + encodeURIComponent(file.name));
      x.setRequestHeader('authorization', 'Bearer ' + token); x.setRequestHeader('x-byte-admin', '1'); x.setRequestHeader('content-type', 'application/octet-stream');
      x.upload.onprogress = e => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
      x.onload = () => { let b = null; try { b = JSON.parse(x.responseText); } catch {} if (x.status === 401) signedOut(); if (x.status >= 200 && x.status < 300) ok(b); else bad(new Error((b && b.error) || `Upload failed (${x.status})`)); };
      x.onerror = () => bad(new Error('The upload was interrupted.'));
      x.send(file);
    });
  }
  async function uploadAll(files) {
    for (const f of files) {
      const job = el('div', 'job'), name = el('div', 'name', f.name), st = el('div', 'state', 'Waiting…'), bar = el('div', 'bar'), fill = el('i');
      bar.append(fill); job.append(name, st, bar); $('queue').prepend(job);
      if (!/\.(html?|zip)$/i.test(f.name)) { job.classList.add('bad'); st.textContent = 'Not a game file. Use .html or .zip'; bar.remove(); continue; }
      try {
        const r = await send('/games/upload', f, p => { fill.style.width = (p * 100).toFixed(0) + '%'; st.textContent = p < 1 ? `Uploading ${(p * 100).toFixed(0)}% of ${size(f.size)}` : 'Checking and unpacking…'; });
        if (r.pack) {                                      // a pack: one folder per game
          const a = r.pack.added.length, s = r.pack.skipped;
          job.classList.add(a ? 'good' : 'bad'); fill.style.width = '100%';
          st.textContent = `${a} ${a === 1 ? 'game' : 'games'} added as ${a === 1 ? 'a draft' : 'drafts'}` + (s.length ? `. ${s.length} skipped:` : '.');
          if (s.length) { const ul = el('ul', 'skipped'); for (const x of s) ul.append(el('li', '', `${x.name}: ${x.reason}`)); job.append(ul); }
          const need = r.pack.added.filter(g => !g.entry).length;
          if (need) job.append(el('div', 'state', `${need} need a start page chosen (open Edit).`));
          await refresh();
          if (s.length || need) { const x = el('button', 'dismiss', 'Dismiss'); x.type = 'button'; x.addEventListener('click', () => job.remove()); job.append(x); }
          else setTimeout(() => job.remove(), 12000);
          continue;
        }
        job.classList.add('good'); fill.style.width = '100%';
        st.textContent = r.game.entry ? 'Saved as a draft' : 'Saved as a draft. Choose its start page.';
        await refresh();
        if (!r.game.entry) openEditor(state.games.find(g => g.id === r.game.id));
        setTimeout(() => job.remove(), 8000);
      } catch (e) {
        job.classList.add('bad'); st.textContent = e.message; bar.remove();
        const x = el('button', 'dismiss', 'Dismiss'); x.type = 'button'; x.addEventListener('click', () => job.remove()); job.append(x);
      }
    }
  }
  const drop = $('drop');
  $('pick').addEventListener('click', e => { e.stopPropagation(); $('file').click(); });
  drop.addEventListener('click', () => $('file').click());
  drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); $('file').click(); } });
  $('file').addEventListener('change', () => { uploadAll([...$('file').files]); $('file').value = ''; });
  for (const ev of ['dragenter', 'dragover']) addEventListener(ev, e => { if (dragId || !e.dataTransfer || ![...e.dataTransfer.types].includes('Files')) return; e.preventDefault(); if (!$('app').hidden) drop.classList.add('over'); });
  addEventListener('dragleave', e => { if (!e.relatedTarget) drop.classList.remove('over'); });
  addEventListener('drop', e => { if (dragId || !e.dataTransfer || !e.dataTransfer.files.length) return; e.preventDefault(); drop.classList.remove('over'); if (!$('app').hidden) uploadAll([...e.dataTransfer.files]); });

  // ---- editor
  function fillFacts(g) {
    paintThumb($('edThumb'), g);
    $('thumbDel').hidden = !g.hasThumb;
    const rows = [['Status', g.published ? 'Published' : 'Draft'], ['Type', g.kind === 'zip' ? `Archive, ${g.fileCount} files` : 'Single file'], ['Uploaded file', `${g.originalName} (${size(g.originalBytes)})`],
      ['Space used', size(g.bytes)], ['Start page', g.entry || 'Not chosen yet'], ['Added', new Date(g.added).toLocaleString()], ['Changed', new Date(g.updated).toLocaleString()], ['ID', g.id]];
    $('facts').replaceChildren(...rows.flatMap(([k, v]) => [el('dt', '', k), el('dd', '', v)]));
    $('entryRow').hidden = g.entries.length < 2;
    $('fEntry').replaceChildren(...(g.entry ? [] : [new Option('Choose…', '')]), ...g.entries.map(n => new Option(n, n)));
    $('fEntry').value = g.entry || '';
    // download button
    $('dlBox').hidden = false;
    const a = g.analysis.selfContained, c = g.offlineCheck && g.offlineCheck.rev === g.rev ? g.offlineCheck : null;
    let text, showReasons = false;
    if (g.kind !== 'html') text = 'Not shown: this game is made of several files, so visitors can only play it here.';
    else if (a === 'yes') text = g.published ? 'Shown to visitors. The file is complete on its own and is downloaded exactly as you uploaded it.' : 'Will be shown once published. The file is complete on its own.';
    else if (a === 'no') { text = 'Not shown: this file needs other files or sites to work, so it would be broken as a download.'; showReasons = true; }
    else if (g.downloadConfirmed) text = 'Shown to visitors (you allowed it after a clean offline check).';
    else { text = 'Not shown yet. BYTE could not tell by itself whether this file works on its own. Run the offline check, play through the game, then allow the download if everything worked.'; showReasons = true; }
    $('dlState').textContent = text;
    const reasons = showReasons ? [...g.analysis.reasons] : [];
    if (c && a === 'unsure') reasons.push(c.blocked.length ? `Offline check: the game tried to load ${c.blocked.join(', ')}` : 'Offline check: nothing was blocked so far.');
    $('dlReasons').replaceChildren(...reasons.map(r => el('li', '', r)));
    $('dlActions').hidden = !(g.kind === 'html' && a === 'unsure');
    $('allowDl').textContent = g.downloadConfirmed ? 'Turn download off' : 'Allow download';
    $('allowDl').disabled = !g.downloadConfirmed && !(c && !c.blocked.length);
    $('errs').replaceChildren(...((g.errors || []).length ? g.errors.map(e => el('li', '', `${e.type === 'missing' ? 'Missing file' : e.type}: ${e.detail}${e.count > 1 ? ` (${e.count}×)` : ''}`)) : [el('li', '', 'None.')]));
    $('clearErr').hidden = !(g.errors || []).length;
  }
  function openEditor(g) {
    editing = g; dirty = false;
    $('edTitle').textContent = g.title;
    $('fTitle').value = g.title; $('fDesc').value = g.description; $('fCat').value = g.category; $('fTags').value = g.tags.join(', '); $('fSource').value = g.source || '';
    $('fW').value = g.width || ''; $('fH').value = g.height || ''; $('fFeat').checked = !!g.featured;
    $('saved').textContent = ''; $('replaceState').textContent = '';
    fillFacts(g);
    $('shade').hidden = false; $('editor').hidden = false;
    $('fTitle').focus();
  }
  function closeEditor(force) {
    if (!force && dirty && !confirm('Discard the changes you have not saved?')) return;
    editing = null; dirty = false; $('editor').hidden = true; $('shade').hidden = true;
  }
  for (const id of ['fTitle', 'fDesc', 'fCat', 'fTags', 'fSource', 'fW', 'fH', 'fFeat', 'fEntry']) $(id).addEventListener('input', () => { dirty = true; $('saved').textContent = ''; });
  $('edClose').addEventListener('click', () => closeEditor());
  $('shade').addEventListener('click', () => closeEditor());
  addEventListener('keydown', e => { if (e.key !== 'Escape') return; if (!$('preview').hidden) closePreview(); else if (editing) closeEditor(); });
  $('save').addEventListener('click', async () => {
    const g = editing; if (!g) return;
    const body = { source: $('fSource').value, title: $('fTitle').value, description: $('fDesc').value, category: $('fCat').value, tags: $('fTags').value.split(',').map(s => s.trim()).filter(Boolean),
      width: +$('fW').value || 0, height: +$('fH').value || 0, featured: $('fFeat').checked };
    if ($('fEntry').value && $('fEntry').value !== g.entry) body.entry = $('fEntry').value;
    try { await api('/games/' + g.id, { method: 'PATCH', body: JSON.stringify(body) }); dirty = false; $('saved').textContent = 'Saved.'; $('edTitle').textContent = body.title.trim() || g.title; await refresh(); } catch (e) { fail(e); }
  });
  $('thumbPick').addEventListener('click', () => $('thumbFile').click());
  $('thumbFile').addEventListener('change', async () => {
    const f = $('thumbFile').files[0]; $('thumbFile').value = '';
    if (!f || !editing) return;
    try { await api(`/games/${editing.id}/thumb`, { method: 'POST', body: f, headers: { 'content-type': 'application/octet-stream' } }); toast('Thumbnail updated.'); await refresh(); } catch (e) { fail(e); }
  });
  $('thumbDel').addEventListener('click', async () => { try { await api(`/games/${editing.id}/thumb`, { method: 'DELETE' }); await refresh(); } catch (e) { fail(e); } });
  $('replace').addEventListener('click', () => $('replaceFile').click());
  $('replaceFile').addEventListener('change', async () => {
    const f = $('replaceFile').files[0]; $('replaceFile').value = '';
    if (!f || !editing) return;
    if (!confirm(`Replace the files of “${editing.title}” with ${f.name}? Title, description and thumbnail stay.`)) return;
    try { await send(`/games/${editing.id}/files`, f, p => { $('replaceState').textContent = p < 1 ? `Uploading ${(p * 100).toFixed(0)}%` : 'Checking and unpacking…'; }); $('replaceState').textContent = 'Files replaced.'; await refresh(); }
    catch (e) { $('replaceState').textContent = ''; fail(e); }
  });
  $('offline').addEventListener('click', () => editing && openPreview(editing, true));
  $('allowDl').addEventListener('click', async () => { try { await api('/games/' + editing.id, { method: 'PATCH', body: JSON.stringify({ downloadConfirmed: !editing.downloadConfirmed }) }); await refresh(); } catch (e) { fail(e); } });
  $('clearErr').addEventListener('click', async () => { try { await api(`/games/${editing.id}/errors`, { method: 'DELETE' }); await refresh(); } catch (e) { fail(e); } });
  $('del').addEventListener('click', async () => {
    const g = editing;
    if (!g || !confirm(`Delete “${g.title}” and all of its files? This cannot be undone.`)) return;
    try { await api('/games/' + g.id, { method: 'DELETE' }); closeEditor(true); toast('Deleted.'); refresh(); } catch (e) { fail(e); }
  });

  // ---- preview (drafts too). Runs on the games address, never on this one.
  let pv = null;
  async function openPreview(g, offline) {
    try {
      const r = await api(`/games/${g.id}/preview${offline ? '?offline=1' : ''}`);
      pv = { g, offline, src: (r.origin || state.gamesOrigin) + r.path };
      $('pvTitle').textContent = g.title;
      $('pvMode').textContent = offline ? 'Offline check: the game is cut off from the internet and from other files. Play through it, then close.' : (g.published ? 'Published' : 'Draft preview: only you can see this');
      $('preview').hidden = false;
      mountPreview();
    } catch (e) { fail(e); }
  }
  function mountPreview() {
    const f = document.createElement('iframe');
    f.setAttribute('sandbox', 'allow-scripts allow-pointer-lock allow-forms allow-modals' + (state.sandboxed ? '' : ' allow-same-origin'));
    f.setAttribute('allow', 'fullscreen; gamepad; autoplay');
    f.referrerPolicy = 'no-referrer';
    f.src = pv.src;
    $('pvStage').replaceChildren(f);
    f.addEventListener('load', () => { try { f.focus(); } catch {} });
  }
  function closePreview() { if ($('preview').hidden) return; $('preview').hidden = true; $('pvStage').replaceChildren(); pv = null; refresh(); }
  $('pvReload').addEventListener('click', () => pv && mountPreview());
  $('pvClose').addEventListener('click', closePreview);

  boot();
})();
