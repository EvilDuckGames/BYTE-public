'use strict';
// The real Discord side, with discord.js. Kept thin: all decisions are in core.js.
// NOT yet run against Discord (no bot credentials existed when this was written).
const { Client, GatewayIntentBits, PermissionFlagsBits, ChannelType, MessageFlags } = require('discord.js');
const { NEEDED, safeError } = require('./core.js');

const COMMAND = {
  name: 'byod', description: 'BYTE custom-domain announcements',
  default_member_permissions: String(PermissionFlagsBits.ManageGuild), dm_permission: false,
  options: [
    { type: 1, name: 'setchannel', description: 'Choose the channel for new BYOD links', options: [{ type: 7, name: 'channel', description: 'Channel to post in', required: true, channel_types: [ChannelType.GuildText, ChannelType.GuildAnnouncement] }] },
    { type: 1, name: 'panel', description: 'Post the “Connect a domain” button in this channel' },
    { type: 1, name: 'status', description: 'Show the channel, queue and any problem' },
    { type: 1, name: 'test', description: 'Post a test message in the announcement channel' },
    { type: 1, name: 'pause', description: 'Pause announcements (they wait in the queue)' },
    { type: 1, name: 'resume', description: 'Resume announcements' },
  ],
};

function createDiscord({ token, guildId, log = () => {} }) {
  const client = new Client({ intents: [GatewayIntentBits.Guilds], allowedMentions: { parse: [] } });
  let onCommand = async () => 'Not ready yet.';
  let onAction = async () => ({ reply: { content: 'Not ready yet.' } });
  const channel = async id => client.channels.fetch(id);
  client.once('clientReady', async () => {
    log(`Signed in to Discord as ${client.user.tag}`);
    try { await client.application.commands.set([COMMAND], guildId); log('Registered /byod in the server.'); }
    catch (e) { log('Could not register /byod: ' + safeError(e, token)); }
  });
  client.on('error', e => log('Discord error: ' + safeError(e, token)));
  // Buttons and the pop-up of the "Connect a domain" panel. Answers are shown only to the person who pressed.
  client.on('interactionCreate', async i => {
    try {
      const isBtn = i.isButton(), isModal = i.isModalSubmit();
      if ((!isBtn && !isModal) || !String(i.customId).startsWith('byod:')) return;
      const base = { id: i.customId, userId: i.user.id, guildId: i.guildId };
      if (isBtn && i.customId === 'byod:add') {                     // a pop-up must be the first answer, so no "thinking" first
        const r = await onAction(base);
        return r.modal ? await i.showModal(r.modal) : await i.reply({ ...r.reply, flags: MessageFlags.Ephemeral });
      }
      // Buttons under one of the bot's private answers change that answer; the panel's own buttons get a new private one.
      const inPlace = isBtn && i.message && i.message.flags && i.message.flags.has(MessageFlags.Ephemeral);
      if (inPlace) await i.deferUpdate(); else await i.deferReply({ flags: MessageFlags.Ephemeral });
      const fields = isModal ? { host: i.fields.getTextInputValue('host'), code: (() => { try { return i.fields.getTextInputValue('code'); } catch { return ''; } })() } : undefined;
      const r = await onAction({ ...base, fields });
      // Something went wrong on a button under a card: say so in a new private line and leave the card (records, buttons) as it is.
      if (r.error && inPlace) await i.followUp({ ...r.reply, flags: MessageFlags.Ephemeral });
      else await i.editReply(r.reply);
    } catch (e) { log('Button failed: ' + safeError(e, token)); }
  });
  client.on('interactionCreate', async i => {
    if (!i.isChatInputCommand() || i.commandName !== 'byod') return;
    try {
      await i.deferReply({ flags: MessageFlags.Ephemeral });
      const ch = i.options.getChannel('channel', false);
      const text = await onCommand({ sub: i.options.getSubcommand(), guildId: i.guildId, channelId: ch ? ch.id : '', hereId: i.channelId,
        isAdmin: !!i.inGuild() && !!i.memberPermissions && i.memberPermissions.has(PermissionFlagsBits.ManageGuild) });
      await i.editReply({ content: String(text).slice(0, 1900), allowedMentions: { parse: [] } });
    } catch (e) { log('Command failed: ' + safeError(e, token)); }
  });
  return {
    login: () => client.login(token),
    destroy: () => client.destroy(),
    onCommand: f => { onCommand = f; },
    onAction: f => { onAction = f; },
    ready: () => client.isReady(),
    send: async (channelId, message) => { const m = await (await channel(channelId)).send(message); return { id: m.id, channelId: m.channelId }; },
    remove: async (channelId, messageId) => { await (await channel(channelId)).messages.delete(messageId); },
    async checkChannel(channelId, inGuild) {
      let ch; try { ch = await channel(channelId); } catch { return { ok: false, reason: 'missing', missing: ['ViewChannel'] }; }
      if (!ch || !ch.guild) return { ok: false, reason: 'type' };
      if (ch.guild.id !== (inGuild || guildId) || ch.guild.id !== guildId) return { ok: false, reason: 'guild' };
      if (![ChannelType.GuildText, ChannelType.GuildAnnouncement].includes(ch.type)) return { ok: false, reason: 'type' };
      const me = ch.guild.members.me || await ch.guild.members.fetchMe();
      const perms = ch.permissionsFor(me);
      const missing = NEEDED.filter(p => !perms || !perms.has(PermissionFlagsBits[p]));
      return missing.length ? { ok: false, reason: 'permissions', missing } : { ok: true };
    },
  };
}
module.exports = { createDiscord, COMMAND };
