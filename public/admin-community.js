'use strict';
// BYTE owner dashboard, community part: bug reports and custom domains. Uses the same sign-in
// token as the games dashboard (kept in this tab's session storage); the server checks it on every call.
(() => {
  const $ = id => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  let token = ''; try { token = sessionStorage.getItem('byte:owner') || ''; } catch {}
  async function api(path, opts = {}) {
    const r = await fetch('/admin/api' + path, { ...opts, headers: { 'x-byte-admin': '1', ...(token ? { authorization: 'Bearer ' + token } : {}), ...(opts.body ? { 'content-type': 'application/json' } : {}) }, cache: 'no-store' });
    if (r.status === 401) { $('app').hidden = true; $('login').hidden = false; throw new Error('Signed out. Sign in again.'); }
    const body = (r.headers.get('content-type') || '').includes('json') ? await r.json() : null;
    if (!r.ok) throw new Error((body && body.error) || `Request failed (${r.status})`);
    return body;
  }
  let toastTimer = 0;
  function toast(msg, bad) { const t = $('toast'); t.textContent = msg; t.className = bad ? 'bad' : ''; t.hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, bad ? 7000 : 3500); }
  const fail = e => toast(e.message || String(e), true);
  const when = t => (t ? new Date(t).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : 'never');
  const btn = (label, cls, fn) => { const b = el('button', 'btn ' + cls, label); b.type = 'button'; b.addEventListener('click', () => Promise.resolve(fn()).catch(fail)); return b; };
  const badge = (text, cls) => el('span', 'badge ' + (cls || ''), text);
  const line = (k, v) => { const p = el('p', 'kv'); p.append(el('b', '', k + ' '), document.createTextNode(v)); return p; };

  // ---- bug reports
  let reports = { reports: [], kinds: {} };
  const KIND = { site: 'Website', game: 'Game', ui: 'BYTE itself', other: 'Other' };
  const ENGINE = { full: 'Full', server: 'Server rewrite', basic: 'Basic', unknown: 'unknown' };
  function paintReports() {
    const f = $('rFilter').value, list = reports.reports.filter(r => f === 'all' || r.status === f);
    $('rCounts').textContent = `${reports.reports.filter(r => r.status === 'open').length} open, ${reports.reports.length} kept`;
    $('rNone').hidden = list.length > 0;
    $('rList').replaceChildren(...list.map(r => {
      const c = el('article', 'rep');
      const head = el('div', 'rep-head');
      head.append(badge(KIND[r.kind] || r.kind, 'feat'), badge(r.status === 'open' ? 'Open' : 'Resolved', r.status === 'open' ? 'warn' : 'live'), el('span', 'sub', `${when(r.at)} · ${r.id}`));
      c.append(head, el('p', 'rep-text', r.text));
      if (r.steps) c.append(line('Steps:', r.steps));
      if (r.url) c.append(line('Where:', r.url));
      c.append(el('p', 'sub', `BYTE ${r.diag.version || '?'} · ${ENGINE[r.diag.engine] || '?'} engine · ${r.diag.browser || 'unknown browser'}${r.diag.screen ? ' · ' + r.diag.screen : ''}`));
      const row = el('div', 'btnrow');
      row.append(btn(r.status === 'open' ? 'Mark resolved' : 'Reopen', 'ghost', async () => { await api('/reports/' + r.id, { method: 'PATCH', body: JSON.stringify({ status: r.status === 'open' ? 'resolved' : 'open' }) }); await loadReports(); }),
        btn('Delete', 'ghost danger', async () => { if (!confirm('Delete this report for good?')) return; await api('/reports/' + r.id, { method: 'DELETE' }); await loadReports(); toast('Report deleted'); }));
      c.append(row);
      return c;
    }));
  }
  async function loadReports() { reports = await api('/reports'); paintReports(); }
  $('rFilter').addEventListener('change', paintReports);

  // ---- custom domains (filled in by the domains part of the server; absent on servers without it)
  let dom = null;
  const STATE = { pending: ['Waiting for DNS record', 'draft'], verified: ['Owner confirmed', 'feat'], activating: ['Setting up HTTPS', 'warn'], active: ['Active', 'live'], suspended: ['Suspended', 'warn'], disabled: ['Disabled by owner', 'draft'] };
  const ANN = { pending: ['Queued', 'warn'], sending: ['Sending', 'warn'], sent: ['Posted', 'live'], failed: ['Failed', 'draft'], suppressed: ['Held back', 'draft'], off: ['Not wanted', 'draft'], deleting: ['Removing', 'warn'], deleted: ['Removed', 'draft'] };
  const act = (path, body, done) => async () => { await api(path, { method: 'POST', body: JSON.stringify(body || {}) }); await loadDomains(); if (done) toast(done); };
  function paintDomains() {
    const d = dom;
    $('dMode').textContent = { off: 'Custom domains are switched off on this server (BYOD=off). Visitors see a "not open yet" message.', invite: 'Invite only: a domain can be added only with the invite code set on the server.', public: 'Open to everyone.' }[d.mode] || '';
    $('dPause').textContent = d.bot.paused ? 'Resume announcements' : 'Pause all announcements';
    $('dCounts').textContent = `${d.domains.filter(x => x.state === 'active').length} active, ${d.domains.length} in all (limit ${d.limit})`;
    $('dNone').hidden = d.domains.length > 0;
    $('dList').replaceChildren(...d.domains.map(x => {
      const c = el('article', 'rep'), head = el('div', 'rep-head'), [label, cls] = STATE[x.state] || [x.state, ''];
      head.append(el('b', 'host', x.host), badge(label, cls), el('span', 'sub', 'added ' + when(x.createdAt)));
      c.append(head);
      c.append(el('p', 'sub', `Owner check: ${x.verifiedAt ? 'passed ' + when(x.verifiedAt) : 'not yet'} · HTTPS: ${x.cert ? (x.cert.ok ? 'valid until ' + when(x.cert.validTo) : 'problem: ' + (x.cert.error || 'unknown')) : 'not checked yet'} · last check ${when(x.checkedAt)}${x.problem ? ' · ' + x.problem : ''}`));
      c.append(el('p', 'sub', `Discord: ${x.announce ? 'owner asked for an announcement' : 'owner turned the announcement off'}`));
      const row = el('div', 'btnrow');
      if (x.state === 'disabled') row.append(btn('Allow again', 'ghost', act(`/byod/domains/${x.id}/enable`, null, 'Allowed again')));
      else row.append(btn('Disable', 'ghost', act(`/byod/domains/${x.id}/disable`, null, 'Domain disabled')));
      row.append(btn('Check now', 'ghost', act(`/byod/domains/${x.id}/check`, null, 'Checked')));
      row.append(btn('Remove', 'ghost danger', async () => { if (!confirm(`Remove ${x.host}? Its visitors will no longer reach BYTE there.`)) return; await api(`/byod/domains/${x.id}`, { method: 'DELETE' }); await loadDomains(); toast('Domain removed'); }));
      c.append(row);
      return c;
    }));
    $('aBot').textContent = `Bot: ${d.bot.seenAt ? 'last heard from ' + when(d.bot.seenAt) : 'has never connected'} · channel: ${d.bot.channelId ? 'set' : 'not set (announcements wait)'} · ${d.bot.paused ? 'PAUSED' : 'running'}`;
    $('aCounts').textContent = `${d.announcements.filter(a => a.status === 'pending' || a.status === 'sending').length} waiting, ${d.announcements.filter(a => a.status === 'failed').length} failed`;
    $('aNone').hidden = d.announcements.length > 0;
    $('aList').replaceChildren(...d.announcements.map(a => {
      const c = el('article', 'rep'), head = el('div', 'rep-head'), [label, cls] = ANN[a.status] || [a.status, ''];
      head.append(el('b', 'host', a.host), badge(label, cls), el('span', 'sub', when(a.at)));
      c.append(head, el('p', 'sub', `Tries: ${a.attempts}${a.sentAt ? ' · posted ' + when(a.sentAt) : ''}${a.messageId ? ' · message ' + a.messageId : ''}${a.error ? ' · ' + a.error : ''}`));
      const row = el('div', 'btnrow');
      if (a.status === 'pending' || a.status === 'failed') row.append(btn('Hold back', 'ghost', act(`/byod/announcements/${a.id}/suppress`, null, 'Held back')));
      if (a.status === 'failed' || a.status === 'suppressed') row.append(btn('Try again', 'ghost', act(`/byod/announcements/${a.id}/retry`, null, 'Queued again')));
      if (a.status === 'sent') row.append(btn('Remove from Discord', 'ghost danger', act(`/byod/announcements/${a.id}/unpost`, null, 'The bot will remove it')));
      if (row.childNodes.length) c.append(row);
      return c;
    }));
    $('eNone').hidden = d.errors.length > 0;
    $('eList').replaceChildren(...d.errors.map(e => el('p', 'sub', `${when(e.at)} · ${e.text}`)));
    $('logNone').hidden = d.log.length > 0;
    $('logList').replaceChildren(...d.log.map(e => el('p', 'sub', `${when(e.at)} · ${e.text}`)));
  }
  async function loadDomains() {
    try { dom = await api('/byod'); } catch (e) { if (/404|Not allowed/.test(e.message)) { $('tabDomains').hidden = true; return; } throw e; }
    paintDomains();
  }
  $('dPause').addEventListener('click', () => api('/byod/pause', { method: 'POST', body: JSON.stringify({ paused: !dom.bot.paused }) }).then(loadDomains).catch(fail));

  // ---- tabs
  function show(tab) {
    for (const t of ['reports', 'domains']) { $(t).hidden = t !== tab; $('tab' + t[0].toUpperCase() + t.slice(1)).classList.toggle('on', t === tab); }
    try { history.replaceState(null, '', '#' + tab); } catch {}
  }
  for (const b of document.querySelectorAll('[data-tab]')) b.addEventListener('click', () => show(b.dataset.tab));
  const loadAll = () => Promise.all([loadReports(), loadDomains()]);
  $('refresh').addEventListener('click', () => loadAll().then(() => toast('Up to date'), fail));
  (async () => {
    let st;
    try { st = await api('/status'); } catch { $('login').hidden = false; $('loginHelp').textContent = 'The server cannot be reached.'; return; }
    if (!st.signedIn) { $('login').hidden = false; return; }
    $('app').hidden = false;
    show(location.hash === '#domains' ? 'domains' : 'reports');
    loadAll().catch(fail);
  })();
})();
