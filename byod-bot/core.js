'use strict';
// BYTE BYOD bot: the part that decides what to do. It knows nothing about discord.js: it is handed
// a small "discord" object (the real one in discord-client.js, a pretend one in the tests) and an
// "api" object that talks to BYTE. BYTE owns the queue; this bot asks for work, posts, and reports
// back. BYTE marks an announcement as posted only after Discord returned a message id.
const fs = require('fs');

const COLOR = 0x22d3ee;                                   // BYTE cyan
const NEEDED = ['ViewChannel', 'SendMessages', 'EmbedLinks'];

// The same strict shape BYTE enforces. Checked again here so nothing odd can reach Discord even if BYTE sent it.
const validHost = h => typeof h === 'string' && h.length <= 253 && /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/.test(h) && !/^[0-9.]+$/.test(h);

function buildAnnouncement(job, when = Date.now()) {
  if (!validHost(job.host)) throw Object.assign(new Error('Refused: not a plain hostname.'), { permanent: true });
  const url = 'https://' + job.host + '/';
  return {
    embeds: [{
      title: '🌐 New BYTE BYOD Link!',
      description: 'A community member connected their own domain to BYTE.',
      color: COLOR,
      fields: [
        { name: 'Website', value: url },
        { name: 'Status', value: '✅ Verified and online', inline: true },
        { name: 'Powered by', value: 'BYTE', inline: true },
        // Only for domains added from Discord by that account. Shown as a name; nobody is pinged (allowedMentions below).
        ...(/^\d{15,22}$/.test(String(job.addedBy || '')) ? [{ name: 'Added by', value: `<@${job.addedBy}>`, inline: true }] : []),
      ],
      footer: { text: 'Community-submitted link. Not run or endorsed by BYTE.' },
      timestamp: new Date(when).toISOString(),
    }],
    components: [{ type: 1, components: [{ type: 2, style: 5, label: 'Open BYTE', url }] }],
    allowedMentions: { parse: [] },                       // no @everyone, roles or users, whatever the text says
    ...(job.nonce ? { nonce: String(job.nonce).slice(0, 25), enforceNonce: true } : {}),      // Discord drops an accidental repeat
  };
}
const buildTest = (when = Date.now()) => ({
  embeds: [{ title: '🌐 BYTE BYOD bot test', description: 'This is a test message. New BYOD links will be announced in this channel.', color: COLOR, footer: { text: 'Sent with /byod test' }, timestamp: new Date(when).toISOString() }],
  allowedMentions: { parse: [] },
});

// Settings come from the environment only. Nothing secret is written in code or in Git.
function loadConfig(env) {
  const need = { DISCORD_BOT_TOKEN: 'the bot token', DISCORD_APPLICATION_ID: 'the application ID', DISCORD_GUILD_ID: 'your server’s ID', BYOD_BOT_SECRET: 'the shared secret (same value as on the BYTE server)' };
  const missing = Object.keys(need).filter(k => !String(env[k] || '').trim());
  const bad = [];
  for (const k of ['DISCORD_APPLICATION_ID', 'DISCORD_GUILD_ID']) if (env[k] && !/^\d{15,22}$/.test(env[k].trim())) bad.push(k);
  const api = String(env.BYTE_API || 'http://127.0.0.1:8901').replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s/]+$/.test(api)) bad.push('BYTE_API');
  return { ok: !missing.length && !bad.length, missing, bad, need,
    config: { token: (env.DISCORD_BOT_TOKEN || '').trim(), appId: (env.DISCORD_APPLICATION_ID || '').trim(), guildId: (env.DISCORD_GUILD_ID || '').trim(),
      secret: (env.BYOD_BOT_SECRET || '').trim(), api, pollMs: Math.max(5000, +env.BYOD_POLL_SECONDS * 1000 || 20000), stateFile: env.BYOD_BOT_STATE || '' } };
}

// How the bot talks to BYTE (the owner port on the same machine, with the shared secret).
function createApi({ api, secret, fetchImpl = fetch }) {
  const call = async (method, path, body, ms = 10000) => {
    const r = await fetchImpl(api + '/byod-bot/' + path, { method, headers: { authorization: 'Bearer ' + secret, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(ms) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw Object.assign(new Error('BYTE answered ' + r.status + (j.error ? ': ' + j.error : '')), { status: r.status, said: j.error || '' });
    return j;
  };
  return { hello: ready => call('POST', 'hello', { ready }), claim: max => call('POST', 'claim', { max }), result: r => call('POST', 'result', r),
    channel: c => call('POST', 'channel', c), 
    // A check waits for DNS and for the domain's first HTTPS certificate, which can take most of a minute.
    domain: (act, body) => call('POST', 'domains/' + act, body, act === 'check' ? 50000 : 10000), pause: paused => call('POST', 'pause', { paused }), status: () => call('GET', 'status'), error: text => call('POST', 'error', { text }) };
}

// What goes into logs and back to BYTE about a failure: a short reason, never a token or a full error object.
function safeError(e, token) {
  let s = String((e && (e.code ? `Discord error ${e.code}: ` : '') + (e && e.message || e)) || 'Unknown error').replace(/[\r\n]+/g, ' ');
  if (token) s = s.split(token).join('[token]');
  return s.replace(/[A-Za-z0-9_-]{23,28}\.[A-Za-z0-9_-]{6,7}\.[A-Za-z0-9_-]{27,}/g, '[token]').slice(0, 180);
}

function createBot({ api, discord, config = {}, log = () => {}, now = Date.now }) {
  // Results BYTE has not acknowledged yet. Kept on disk so a restart between "posted" and "told BYTE"
  // does not post the same link twice.
  let done = {};
  const stateFile = config.stateFile || '';
  if (stateFile) { try { const j = JSON.parse(fs.readFileSync(stateFile, 'utf8')); if (j && typeof j.done === 'object' && j.done) done = j.done; } catch {} }
  const keep = () => { if (!stateFile) return; try { fs.writeFileSync(stateFile + '.tmp', JSON.stringify({ done }), { mode: 0o600 }); fs.renameSync(stateFile + '.tmp', stateFile); } catch {} };
  const report = async text => { log(text); try { await api.error(text); } catch {} };
  let busy = false, lastState = null, lastStatus = null;

  async function deliver(id) {
    const r = await api.result(done[id]);
    delete done[id]; keep();
    return r;
  }
  async function tick() {
    if (busy) return 'busy';
    busy = true;
    try {
      const ready = !!discord.ready();
      try { lastState = await api.hello(ready); } catch (e) { log('BYTE is not answering: ' + safeError(e, config.token)); return 'no-byte'; }
      if (!ready) return 'no-discord';                         // BYTE keeps the queue until Discord is back
      for (const id of Object.keys(done)) await deliver(id);   // finish telling BYTE about earlier posts first
      const { jobs = [] } = await api.claim(5);
      for (const job of jobs) {
        if (done[job.id]) { await deliver(job.id); continue; }
        let res;
        try {
          if (job.type === 'delete') {
            try { await discord.remove(job.channelId, job.messageId); } catch (e) { if (!(e && (e.code === 10008 || e.code === 10003))) throw e; }      // already gone counts as removed
            res = { id: job.id, ok: true };
          } else {
            const m = await discord.send(job.channelId, buildAnnouncement(job, now()));
            if (!m || !m.id) throw new Error('Discord did not return a message.');
            res = { id: job.id, ok: true, messageId: String(m.id), channelId: String(job.channelId) };
          }
        } catch (e) {
          res = { id: job.id, ok: false, error: safeError(e, config.token), permanent: !!(e && e.permanent) };
          log(`Could not ${job.type === 'delete' ? 'remove' : 'post'} ${job.id}: ${res.error}`);
        }
        done[job.id] = res; keep();
        try { await deliver(job.id); } catch (e) { log('Could not report back to BYTE yet (will retry): ' + safeError(e, config.token)); break; }
      }
      return 'ok';
    } catch (e) { log('Tick failed: ' + safeError(e, config.token)); return 'error'; }
    finally { busy = false; }
  }

  // /byod <sub>. Every reply is shown only to the person who ran the command.
  async function handleCommand(c) {
    if (!c || !c.guildId || (config.guildId && c.guildId !== config.guildId)) return 'This command only works in the BYTE server.';
    if (c.isAdmin !== true) return 'Only server admins (Manage Server permission) can use this command.';
    try {
      if (c.sub === 'panel') return await postPanel({ ...c, channelId: c.hereId });
      if (c.sub === 'setchannel') {
        if (!c.channelId) return 'Pick a channel.';
        const ch = await discord.checkChannel(c.channelId, c.guildId);
        if (!ch.ok) return ch.reason === 'type' ? 'Pick a normal text or announcement channel.' : ch.reason === 'guild' ? 'Pick a channel in this server.'
          : `I cannot post there yet. In that channel I am missing: ${(ch.missing || []).join(', ') || 'access'}. Fix the channel permissions and run this again.`;
        await api.channel({ channelId: c.channelId, guildId: c.guildId });
        return `Done. New BYOD links will be announced in <#${c.channelId}>.`;
      }
      if (c.sub === 'pause' || c.sub === 'resume') {
        await api.pause(c.sub === 'pause');
        return c.sub === 'pause' ? 'Announcements are paused. New links wait in the queue until you run /byod resume.' : 'Announcements are running again.';
      }
      if (c.sub === 'status') {
        const s = await api.status(), n = s.counts || {};
        const lines = [`Custom domains on BYTE: ${s.mode === 'off' ? 'off' : s.mode === 'invite' ? 'invite only' : 'open'} (${s.active || 0} active)`,
          `Channel: ${s.channelId ? `<#${s.channelId}>` : 'not set (run /byod setchannel)'}`,
          `Announcements: ${s.paused ? 'paused' : 'running'}`,
          `Posted ${n.sent || 0} · waiting ${(n.pending || 0) + (n.sending || 0)} · failed ${n.failed || 0} · held back ${n.suppressed || 0}`];
        if (s.channelId) { const ch = await discord.checkChannel(s.channelId, c.guildId); if (!ch.ok) lines.push(`Problem: I cannot post in the channel (${(ch.missing || []).join(', ') || ch.reason || 'no access'}).`); }
        return lines.join('\n');
      }
      if (c.sub === 'test') {
        const s = await api.status();
        if (!s.channelId) return 'No channel is set yet. Run /byod setchannel first.';
        const ch = await discord.checkChannel(s.channelId, c.guildId);
        if (!ch.ok) return `I cannot post in <#${s.channelId}>. Missing: ${(ch.missing || []).join(', ') || ch.reason || 'access'}.`;
        const m = await discord.send(s.channelId, buildTest(now()));
        return m && m.id ? `Test message posted in <#${s.channelId}>.` : 'Discord did not confirm the test message.';
      }
      return 'Unknown command.';
    } catch (e) {
      await report(`/byod ${c.sub} failed: ${safeError(e, config.token)}`);
      return 'That did not work. The error was recorded for the BYTE owner.';
    }
  }
  // ---- connecting a domain from Discord: a panel with a button, a pop-up for the name, then the records and a Check button.
  // Every answer here is shown only to the person who pressed the button.
  const btn = (id, label, style = 2) => ({ type: 2, style, label, custom_id: id });
  const row = (...b) => ({ type: 1, components: b });
  const plain = (text, extra = {}) => ({ content: text, embeds: [], components: [], allowedMentions: { parse: [] }, ...extra });
  const STATE = { pending: '⏳ Waiting for the TXT record', verified: '🟡 Ownership confirmed, not live yet', active: '✅ Active', suspended: '⛔ Paused', disabled: '⛔ Switched off by the BYTE team' };
  function panel() {
    return { embeds: [{ title: '🌐 Bring your own domain to BYTE', color: COLOR,
      description: 'Own a domain? Connect it and BYTE opens at your address too.\n\n**1.** Press **Connect a domain** and type its name.\n**2.** Add the two DNS records the bot shows you.\n**3.** Press **Check**. When it turns Active, your link works.',
      footer: { text: 'You need to be able to change the domain’s DNS records.' } }],
      components: [row(btn('byod:add', 'Connect a domain', 1), btn('byod:mine', 'My domains'))], allowedMentions: { parse: [] } };
  }
  function card(v) {
    const fields = [{ name: 'Status', value: STATE[v.state] || v.state }];
    if (v.state === 'pending') fields.push({ name: '1. Prove it is yours: add a TXT record', value: `Name: \`${v.txtName}\`\nValue: \`${v.txtValue}\`` });
    if (v.state === 'pending' || v.state === 'verified') fields.push({ name: `${v.state === 'pending' ? '2' : 'Next'}. Point it at BYTE: add a CNAME record`, value: `Name: \`${v.host}\`\nTarget: \`${v.target}\`\nIf your DNS provider has a “proxy” switch (Cloudflare’s orange cloud), turn it off.` },
      { name: 'Then press Check', value: 'New DNS records can take a few minutes to show.' });
    if (v.state === 'active') fields.push({ name: 'Your link', value: 'https://' + v.host + '/' }, { name: 'Discord', value: v.note.replace('Your domain is active. ', '') });
    if (v.problem && v.state !== 'disabled') fields.push({ name: 'What is missing', value: v.problem.slice(0, 1000) });
    const buttons = [];
    if (v.state !== 'disabled') buttons.push(btn('byod:check:' + v.id, v.state === 'active' ? 'Check again' : 'Check', v.state === 'active' ? 2 : 1));
    if (v.state !== 'active' && v.state !== 'disabled') buttons.push(btn(`byod:announce:${v.id}:${v.announce ? 0 : 1}`, v.announce ? 'Announce here: ON' : 'Announce here: OFF', v.announce ? 3 : 2));
    buttons.push(btn('byod:remove:' + v.id, 'Remove', 4));
    return { content: '', embeds: [{ title: v.host, color: COLOR, fields }], components: [row(...buttons)], allowedMentions: { parse: [] } };
  }
  const modal = needsCode => ({ custom_id: 'byod:submit', title: 'Connect a domain', components: [
    row({ type: 4, custom_id: 'host', label: 'Your domain or subdomain', style: 1, placeholder: 'byte.yourname.com', min_length: 4, max_length: 253, required: true }),
    ...(needsCode ? [row({ type: 4, custom_id: 'code', label: 'Invite code', style: 1, max_length: 100, required: true })] : []) ] });
  // What to do when someone presses a button or sends the pop-up. Returns { modal } or { reply } (a message).
  async function handleAction(a) {
    if (!a || !/^\d{15,22}$/.test(String(a.userId || ''))) return { reply: plain('That did not work.') };
    if (!a.guildId || (config.guildId && a.guildId !== config.guildId)) return { reply: plain('This only works in the BYTE server.') };
    const [, what, id, arg] = String(a.id || '').split(':');
    try {
      if (what === 'add') {
        // Discord allows 3 seconds for the pop-up, so BYTE is not waited for when its answer is already known
        // (from the regular check-in, or from the last press): the pop-up opens at once and the answer is renewed behind it.
        const fresh = api.status().then(v => (lastStatus = v));
        fresh.catch(() => {});
        const s = lastStatus || lastState || await Promise.race([fresh, new Promise(r => setTimeout(r, 1500))]).catch(() => null);
        if (!s) return { reply: plain('BYTE is not answering right now. Try again in a minute.') };
        if (s.mode === 'off') return { reply: plain('Connecting your own domain is not open yet. Check back later.') };
        return { modal: modal(!!s.needsCode) };
      }
      if (what === 'submit') return { reply: card((await api.domain('add', { userId: a.userId, host: String((a.fields || {}).host || ''), code: String((a.fields || {}).code || ''), announce: true })).domain) };
      if (what === 'mine') {
        const r = await api.domain('list', { userId: a.userId });
        if (!r.domains.length) return { reply: plain('You have not connected a domain yet. Press **Connect a domain**.') };
        return { reply: { content: 'Your domains. Press one to see it.', embeds: [], components: [row(...r.domains.slice(0, 5).map(v => btn('byod:show:' + v.id, v.host.slice(0, 70))))], allowedMentions: { parse: [] } } };
      }
      if (!/^[a-f0-9]{12}$/.test(id || '')) return { reply: plain('That did not work.') };
      if (what === 'show') { const v = (await api.domain('list', { userId: a.userId })).domains.find(x => x.id === id); return { reply: v ? card(v) : plain('That domain is not on your list any more.') }; }
      if (what === 'check') return { reply: card((await api.domain('check', { userId: a.userId, id })).domain), update: true };
      if (what === 'announce') return { reply: card((await api.domain('announce', { userId: a.userId, id, announce: arg === '1' })).domain), update: true };
      if (what === 'remove') { await api.domain('remove', { userId: a.userId, id }); return { reply: plain('Removed. BYTE no longer answers at that domain.'), update: true }; }
      return { reply: plain('That did not work.') };
    } catch (e) {
      // BYTE's own sentences (bad name, limit reached, wrong code…) are meant for the person; anything else is not.
      if (e && e.said && e.status >= 400 && e.status < 500) return { reply: plain('❌ ' + String(e.said).slice(0, 500)), error: true };
      await report(`Domain button "${what}" failed: ${safeError(e, config.token)}`);
      return { reply: plain('That did not work right now. Try again in a minute.'), error: true };
    }
  }
  async function postPanel(c) {
    if (!c || !c.guildId || (config.guildId && c.guildId !== config.guildId)) return 'This command only works in the BYTE server.';
    if (c.isAdmin !== true) return 'Only server admins (Manage Server permission) can use this command.';
    try {
      const ch = await discord.checkChannel(c.channelId, c.guildId);
      if (!ch.ok) return `I cannot post in that channel. Missing: ${(ch.missing || []).join(', ') || ch.reason || 'access'}.`;
      const m = await discord.send(c.channelId, panel());
      return m && m.id ? 'The “Connect a domain” panel was posted here.' : 'Discord did not confirm the message.';
    } catch (e) { await report(`/byod panel failed: ${safeError(e, config.token)}`); return 'That did not work. The error was recorded for the BYTE owner.'; }
  }
  return { tick, handleCommand, handleAction, postPanel, panel, report, _done: () => ({ ...done }), _state: () => lastState };
}

module.exports = { createBot, createApi, loadConfig, buildAnnouncement, buildTest, validHost, safeError, NEEDED, COLOR };
