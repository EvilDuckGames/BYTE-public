# BYTE BYOD Discord bot: setup

The bot posts a short message in one channel of the BYTE Discord server each time someone's own
domain becomes active on BYTE (and they left the "announce" box ticked). It lives in `byod-bot/`
and runs as its own small service next to BYTE on the server.

**State of things when this was written (2026-11-22):** the bot is built and tested against a
pretend Discord. It has never talked to the real Discord, because no bot account existed yet.
Step 10 below is the first real test. Nothing is installed or running on the server.

**Rules for the token**

- The token goes in exactly one place: the file `byod-bot/.env` on the server.
- Never paste it into Discord, a chat, an issue, or this repository. `.env` is ignored by Git.
- If it ever leaks: Developer Portal > your application > Bot > **Reset Token**, put the new one
  in `.env`, restart the bot. The old one stops working at once.

## 1. Create a Discord application

1. Open <https://discord.com/developers/applications> and sign in.
2. **New Application**. Name it (for example "BYTE BYOD"). Create.
3. On **General Information**, copy the **Application ID**. You need it in step 7.

## 2. Create its bot

1. In the application, open **Bot** in the left menu. (New applications already have a bot user.)
2. Give it a name and picture if you like.
3. Turn **Public Bot** off, so only you can add it to servers.
4. Leave all three **Privileged Gateway Intents** off. The bot does not need them.

## 3. Get its token, safely

1. On the **Bot** page press **Reset Token** and confirm.
2. Copy the token straight into `byod-bot/.env` on the server (step 7). It is shown only once.
3. Do not store it anywhere else.

## 4. Invite the bot to your server

1. Open **OAuth2 > URL Generator**.
2. Under **Scopes** tick `bot` and `applications.commands`.
3. Under **Bot Permissions** tick exactly the three in step 5.
4. Open the generated URL, choose the BYTE server, **Authorize**.

## 5. Grant only the permissions it needs

The bot needs three permissions, and only in the announcement channel:

| Permission | Why |
| --- | --- |
| View Channel | to find the channel |
| Send Messages | to post the announcement |
| Embed Links | the announcement is an embed with a link button |

It does **not** need Administrator, Manage Messages, Mention Everyone or any intent. It deletes
only its own messages (when you remove an announcement), which needs no extra permission.
If the announcement channel is private or read-only, add the bot (or its role) to that channel
with those three permissions.

## 6. Find the Discord server ID

1. Discord > **User Settings > Advanced** > turn on **Developer Mode**.
2. Right-click the BYTE server's icon > **Copy Server ID**.

## 7. Set the bot's settings

On the server, after the code is there (it arrives with BYTE's normal deploy, in `~/byte/byod-bot`):

```bash
cd ~/byte/byod-bot
cp .env.example .env
chmod 600 .env
nano .env
```

Fill in:

| Setting | Value |
| --- | --- |
| `DISCORD_BOT_TOKEN` | the token from step 3 |
| `DISCORD_APPLICATION_ID` | from step 1 |
| `DISCORD_GUILD_ID` | the server ID from step 6 |
| `BYOD_BOT_SECRET` | a new random secret: run `openssl rand -hex 32` |
| `BYTE_API` | leave as `http://127.0.0.1:8901` |

Then give BYTE the same secret, so the two can talk. Put this line in `/etc/byte/byte.env`
(create it from `deploy/byte.env.example` if it does not exist; `sudo chmod 600` it):

```
BYOD_BOT_SECRET=<the same value>
```

and restart BYTE when you are ready: `sudo systemctl restart byte`. (BYTE reads that file only if
the installed service file has the `EnvironmentFile=-/etc/byte/byte.env` line, which is in
`deploy/byte.service` from this update on. Re-install the service file once:
`sudo cp ~/byte/deploy/byte.service /etc/systemd/system/byte.service && sudo systemctl daemon-reload`.)

The channel is not a setting in a file. You pick it in Discord in step 9.

## 8. Start the bot service

First time only, install what it needs:

```bash
cd ~/byte/byod-bot
PATH=$HOME/.local/node/bin:$PATH npm install --omit=dev      # Node lives in ~/.local/node on the server
```

Try it in the terminal first:

```bash
./start.sh
```

You should see `Signed in to Discord as …` and `Registered /byod in the server.` Stop it with Ctrl+C.
If a setting is missing it says which one and stops.

Then install it as a service. One command does it (it also installs the bot's packages and refuses to start a second copy):

```bash
bash ~/byte/deploy/install-bot.sh
```

Or by hand:

```bash
sudo cp ~/byte/byod-bot/byte-byod-bot.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now byte-byod-bot
systemctl status byte-byod-bot
journalctl -u byte-byod-bot -n 30
```

## 9. Choose the announcement channel

In the BYTE Discord server, as someone with the **Manage Server** permission:

```
/byod setchannel channel:#your-channel
```

The bot checks that it can post there and tells you what is missing if not. Until a channel is
set, announcements wait in the queue; nothing is lost.

## 10. Test the bot

```
/byod test      posts a test message in the channel
/byod status    shows the channel, whether announcements run, and the queue
```

Then one real end-to-end test: connect a domain of your own on `byte://domains` with the announce
box ticked (see `docs/BYOD_SETUP.md`). When it turns Active, the announcement should appear within
about 20 seconds, and the owner page (Community > Domains) should show it as **Posted** with a
message ID.

These parts could only be tested with a pretend Discord so far, so watch them the first time:
signing in, registering `/byod`, the permission check in `/byod setchannel`, posting, and removing
a post ("Remove from Discord" on the owner page).

## 11. Turn automatic announcements on

They are on as soon as all of this is true:

- BYTE has `BYOD_BOT_SECRET` set and custom domains are switched on (`BYOD=invite` or `BYOD=public`).
- The bot service is running.
- A channel is set (step 9) and announcements are not paused.

Pause and resume at any time with `/byod pause` and `/byod resume`, or with **Pause all
announcements** on the owner page. While paused, new announcements wait.

People connecting a domain see a box "Announce my BYOD link in the BYTE Discord server", ticked
by default, which they can untick. Posts show the domain's address. A domain connected from Discord also shows who added it (their Discord name, without pinging them); one connected on the web page does not.

## 12. Restart the bot safely after updates

```bash
cd ~/byte/byod-bot && PATH=$HOME/.local/node/bin:$PATH npm install --omit=dev     # only if package.json changed
sudo systemctl restart byte-byod-bot
journalctl -u byte-byod-bot -n 20
```

Restarting is safe at any moment. BYTE keeps the queue, not the bot. A post that went out just
before a restart is not posted twice: the bot notes it in `byod-bot/state.json` and Discord
is asked to drop repeats. BYTE's deploy (`deploy/stage.sh`) does not touch `.env`, `state.json`
or `node_modules`.

## Connecting a domain from Discord

Run `/byod panel` in a channel. The bot posts a message with two buttons:

- **Connect a domain**: a pop-up asks for the domain name (and the invite code, in invite-only mode).
  The bot answers, visible only to that person, with the TXT and CNAME records to add and a **Check** button.
  When Check finds everything in place the domain is Active.
- **My domains**: lists that person's domains, each with Check and Remove.

A domain added this way belongs to that Discord account (up to 3 each). Its announcement shows
"Added by" with their name; nobody is pinged. Custom domains must be switched on in BYTE for the
buttons to do anything (`deploy/enable-byod.sh`).

## Commands

| Command | What it does |
| --- | --- |
| `/byod panel` | post the “Connect a domain” button in the channel you run it in |
| `/byod setchannel` | choose the announcement channel |
| `/byod status` | channel, running or paused, queue numbers, any problem |
| `/byod test` | post a test message |
| `/byod pause` | hold announcements in the queue |
| `/byod resume` | let them go again |

Only members with **Manage Server** in the BYTE server can use them. Everyone else gets a refusal
that only they see.

## When something is wrong

| What you see | What to do |
| --- | --- |
| Service stops at once, exit code 78 | A setting is missing or wrong. `journalctl -u byte-byod-bot -n 20` says which. |
| `Could not sign in to Discord` | The token is wrong or was reset. Put the current one in `.env`. |
| `BYTE answered 401` | `BYOD_BOT_SECRET` differs between `byod-bot/.env` and `/etc/byte/byte.env`. |
| `BYTE answered 503` | BYTE has no `BYOD_BOT_SECRET`, or was not restarted after you set it. |
| `/byod` does not show up in Discord | The invite lacked the `applications.commands` scope (step 4), or `DISCORD_GUILD_ID` is wrong. |
| Announcements stay "Waiting" | No channel set, paused, or the bot is not running. `/byod status` tells you. |
| An announcement is "Failed" | Owner page > Community > Domains shows the reason. Fix it, then **Try again**. |

Failed posts are retried 6 times over about 7 hours (after 1 min, 5 min, 15 min, 1 h, 6 h), then
marked Failed. A Discord outage never stops a domain from becoming active.

## If something does not work

On the server run `bash ~/byte/deploy/doctor.sh`. It checks BYTE, Caddy, the custom-domain settings and
the bot, and prints a `FIX` line with the command for anything that is wrong. It changes nothing and
never prints a secret, so its whole output is safe to paste when asking for help.

- **"BYTE BYOD didn't respond in time"** on a button: the bot is not running (it was started in a terminal
  that has since closed). Install it as a service, above.
- **"The bot connection is not set up on this server"**: BYTE has no `BYOD_BOT_SECRET`, or was not restarted
  after it was added.
- **"Connecting your own domain is not open yet"**: custom domains are still off in BYTE
  (`bash ~/byte/deploy/enable-byod.sh --public`).
