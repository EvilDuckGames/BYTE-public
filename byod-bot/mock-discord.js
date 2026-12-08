'use strict';
// A pretend Discord for tests: same few calls as discord-client.js, everything kept in memory.
function createMockDiscord({ channels = {} } = {}) {
  const m = {
    online: true, failWith: null, sent: [], removed: [], channels, next: 1000000000000000000n,
    ready: () => m.online,
    async send(channelId, message) {
      if (!m.online) throw Object.assign(new Error('Not connected'), { code: 'OFFLINE' });
      if (m.failWith) throw m.failWith;
      const ch = m.channels[channelId];
      if (!ch) throw Object.assign(new Error('Unknown Channel'), { code: 10003 });
      if (ch.missing && ch.missing.length) throw Object.assign(new Error('Missing Permissions'), { code: 50013 });
      if (message.nonce && message.enforceNonce) { const old = m.sent.find(s => s.channelId === channelId && s.message.nonce === message.nonce); if (old) return { id: old.id, channelId }; }
      const id = String(m.next++);
      m.sent.push({ id, channelId, message });
      return { id, channelId };
    },
    async remove(channelId, messageId) {
      if (!m.online) throw Object.assign(new Error('Not connected'), { code: 'OFFLINE' });
      const i = m.sent.findIndex(s => s.id === messageId && s.channelId === channelId);
      if (i < 0) throw Object.assign(new Error('Unknown Message'), { code: 10008 });
      m.removed.push(m.sent.splice(i, 1)[0].id);
    },
    async checkChannel(channelId, guildId) {
      const ch = m.channels[channelId];
      if (!ch) return { ok: false, reason: 'missing', missing: ['ViewChannel'] };
      if (ch.guildId && guildId && ch.guildId !== guildId) return { ok: false, reason: 'guild' };
      if (ch.type && ch.type !== 'text') return { ok: false, reason: 'type' };
      if (ch.missing && ch.missing.length) return { ok: false, reason: 'permissions', missing: ch.missing };
      return { ok: true };
    },
  };
  return m;
}
module.exports = { createMockDiscord };
