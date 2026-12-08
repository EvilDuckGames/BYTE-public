'use strict';
// BYTE BYOD bot. Start with:  node index.js   (settings in .env next to this file, or in the environment)
// See docs/BYOD_DISCORD_BOT_SETUP.md in the BYTE folder.
const fs = require('fs'), path = require('path');
const { createBot, createApi, loadConfig, safeError } = require('./core.js');

// A tiny .env reader, so no extra package is needed. Real environment variables win.
function readEnvFile(file, env) {
  let text; try { text = fs.readFileSync(file, 'utf8'); } catch { return; }
  for (const line of text.split(/\r?\n/)) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !(m[1] in env)) env[m[1]] = m[2].replace(/^(['"])(.*)\1$/, '$2');
  }
}
readEnvFile(path.join(__dirname, '.env'), process.env);
const { ok, missing, bad, need, config } = loadConfig(process.env);
const log = text => console.log(new Date().toISOString() + ' ' + text);
if (!ok) {
  console.error('The BYTE BYOD bot is not set up yet, so it did not start.');
  for (const k of missing) console.error(`  Missing ${k}: ${need[k]}`);
  for (const k of bad) console.error(`  ${k} does not look right.`);
  console.error('Copy .env.example to .env in this folder and fill it in. See docs/BYOD_DISCORD_BOT_SETUP.md.');
  process.exit(78);                                           // "configuration error": the service file does not restart on this
}
if (!config.stateFile) config.stateFile = path.join(__dirname, 'state.json');

const { createDiscord } = require('./discord-client.js');
const discord = createDiscord({ token: config.token, guildId: config.guildId, log });
const bot = createBot({ api: createApi({ api: config.api, secret: config.secret }), discord, config, log });
discord.onCommand(c => bot.handleCommand(c));
discord.onAction(a => bot.handleAction(a));
discord.login().catch(e => { console.error('Could not sign in to Discord: ' + safeError(e, config.token)); process.exit(/TOKEN_INVALID|TokenInvalid|invalid token/i.test(String(e && e.code) + (e && e.message)) ? 78 : 1); });
const timer = setInterval(() => bot.tick(), config.pollMs);
bot.tick();
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { clearInterval(timer); discord.destroy(); process.exit(0); });
