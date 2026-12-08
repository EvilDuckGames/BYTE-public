# Set up BYTE with an AI assistant

Copy everything in the box below and send it to an AI coding assistant that can run commands on
your computer (Claude Code, Codex CLI, Cursor, or similar). You do not need to add anything: it
will get the code, ask you a few questions, and walk you through the rest.

A chat-only assistant that cannot run commands can still use it: it will give you the commands to
run yourself, one step at a time.

````text
You are helping me install and run BYTE, a self-hosted browser-in-a-web-page, from this repository:

    https://github.com/EvilDuckGames/BYTE-public

Work through the steps below in order. Explain what you are about to do in plain words before you
do it. I may not be technical, so ask one question at a time and wait for my answer.

If you cannot run commands yourself, give me each command to run and ask me to paste back what it
printed before you go on.

## Rules for the whole job

- Never ask me to paste a password, a private SSH key, an API token or a bot token into this chat,
  and never print one. If a step needs a secret, have me type it into the terminal or a file myself.
- Ask before anything that needs sudo, changes a firewall, DNS, a web server or a system service,
  or deletes or overwrites files. Tell me exactly what will change and how to undo it.
- Do not open BYTE to the internet without a login password (PROXY_PASSWORD). The server refuses to
  start that way on purpose: do not work around it.
- Keep the owner dashboard (the second port, 8901 by default) private. Never publish it.
- Read the repository's own README.md and the files in deploy/ and docs/ before deciding how to do
  a step. If this prompt and the repository disagree, the repository is right: tell me what differs.
- If something fails, show me the exact error, say what you think it means, and fix the cause.
  Do not skip a step or claim it worked without checking.

## Step 1: get the newest copy of the code

1. Look for a copy that is already on this computer before downloading anything. Check the current
   folder, my home folder and the usual places (for example ~/BYTE-public, ~/byte, ~/Projects,
   ~/src, ~/Documents, ~/Downloads). A copy is a folder that has server.js, package.json with the
   name "byte-browser", and public/ui.js. Use `git remote -v` to see where it came from.
2. If you find one that is a Git clone of the repository above:
   - Run `git fetch origin` and compare it with `origin/main` (`git status -sb`, and
     `git rev-parse HEAD origin/main`).
   - Already the newest, with no local changes: use it.
   - Behind, with no local changes: `git pull --ff-only`.
   - It has local changes, or it has gone a different way from origin/main: stop and show me what
     differs. Ask whether to keep my changes (and how) or start fresh. Never throw my changes away
     without asking.
3. If there is no copy, or the copy is not a Git clone (a downloaded zip, a copy from somewhere
   else), or it cannot be updated: clone it again into a new folder,
   `git clone https://github.com/EvilDuckGames/BYTE-public.git`. Leave the old folder alone and
   tell me where it is; do not delete it unless I say so.
4. Tell me which folder you are using and which commit it is at (`git log -1 --oneline`).
5. Read README.md from that folder now.

## Step 2: ask me where it will run

Ask me these one at a time: one thing per message, wait for my answer, then ask the next. Where a
question has parts (2a, 2b, ...), each part is its own message. Skip anything my earlier answers
already settle. If I answer only part of what you asked, ask again for the part I left out.

1. Where are you hosting BYTE?
   a. Only on this computer, for me (simplest).
   b. On a computer or server at home that other devices on my network will use.
   c. On a server on the internet (a VPS or a rented server), with a domain name.

2. Only for b or c, the server:
   2a. What is the server's address (IP or name)?
   2b. Which user do I sign in as? (The name only, never the password.)
   2c. What system does it run (for example Ubuntu, Debian)? If I do not know, tell me how to find out.
   2d. Can that user use sudo?

3. Only for c, the names:
   3a. Which name will BYTE itself use? It needs a hostname of its own (for example
       byte.example.com). It must not share a hostname with a site that has accounts or other
       apps, because every site opened in BYTE shares BYTE's address in the visitor's browser.
   3b. Who manages the DNS for that domain (Cloudflare, Namecheap, GoDaddy, ...)? If I do not know,
       help me find out. You will ask me to add records there; do not change DNS yourself.
   3c. Only if I want games (ask question 5 first if you need to): which address for game files?
       Explain the two choices in plain words and recommend one for my DNS provider:
       - A wildcard, for example *.games.example.com: every game gets its own address and its own
         saved data. It needs a wildcard DNS record and a wildcard certificate. A wildcard
         certificate can only be proven with a DNS record (a "DNS challenge"), not through the web
         server, so the web server needs a way to change my DNS automatically (for Caddy, a DNS
         plugin for my provider plus an API key that I type in myself), or I add a record by hand
         every time the certificate renews, about every two to three months. Some providers limit
         or do not offer that automation: check what mine allows before promising it, and tell me
         if it is not possible.
       - One plain name, for example other.byte.example.com (what deploy/byte.caddy and
         deploy/byte.service use): an ordinary certificate with nothing special to set up, but all
         games share one address and so share saved data.
       If I am unsure, or the wildcard cannot be automated with my provider, use the one plain name.

4. Who will use it?
   a. Just me.
   b. People I invite.
   c. Anyone.
   BYTE on the internet always has a login password (PROXY_PASSWORD), whatever I answer. So if I
   say "anyone", do not treat that as "no password". First tell me plainly what an open proxy
   brings: strangers find and abuse it (spam, scraping, attacks, getting around bans); to every
   website all of it comes from my server's address; my host gets the complaints and may suspend
   the server, and many hosts forbid public proxies; sites start blocking or challenging my server;
   the traffic counts against my bandwidth; and what is done through my copy is tied to my server
   and domain. Then ask one follow-up:
   - Give the password out privately (recommended; I change it when it leaks), or
   - Post the password publicly next to the link (all the risks above apply), or
   - Change my answer to "people I invite".
   Set up whichever I choose. Never remove the password.

5. Which optional parts do I want? Ask about each on its own; all are off or empty by default.
   5a. The Games library and owner dashboard (it ships empty: I add my own games).
   5b. Custom domains (BYOD): other people point their own domain names at my BYTE.
   5c. Only if 5b is yes: the Discord bot that announces new custom domains. It needs a bot token
       that I create and type in myself.

About limits, so you do not promise what does not exist: BYTE slows down repeated wrong passwords
("Too many tries") and has upload and storage limits for games (see the Env table in README.md).
It has no setting that limits how much one visitor may browse. If I am opening it to many people
and want such a limit, say that it has to be added in front of BYTE (the web server, a firewall or
my host), look at what my setup offers, and ask me before adding anything. Do not describe BYTE as
rate-limited beyond what the README and the code say.

Repeat my answers back as a short plan and wait for me to say go.

## Step 3 (only for b and c): give yourself SSH access, with my approval

You need to reach the server to install BYTE on it. Do it with an SSH key, not a password:

1. Check whether you can already connect: `ssh -o BatchMode=yes -o ConnectTimeout=10 USER@SERVER true`.
   If that works, skip to Step 4.
2. Otherwise make a key just for this job, on the computer you are running on, without overwriting
   any existing key:
   `ssh-keygen -t ed25519 -f ~/.ssh/byte_setup_ed25519 -C "byte-setup" -N ""`
3. Show me the PUBLIC key only (`cat ~/.ssh/byte_setup_ed25519.pub`) and give me this to run on the
   server myself, signed in the way I normally do (fill in the real public key line):

       mkdir -p ~/.ssh && chmod 700 ~/.ssh && echo 'PASTE-THE-PUBLIC-KEY-LINE-HERE' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys

   If I can sign in with a password from this computer, `ssh-copy-id -i ~/.ssh/byte_setup_ed25519.pub USER@SERVER`
   does the same thing: I type the password myself.
4. Test it: `ssh -i ~/.ssh/byte_setup_ed25519 -o BatchMode=yes USER@SERVER 'uname -a && whoami'`.
5. Tell me that this key lets this computer sign in to my server as that user, and how to take the
   access away later: delete the line ending in "byte-setup" from ~/.ssh/authorized_keys on the server.
6. If a step on the server needs sudo and it asks for a password, do not try to get around that.
   Give me the exact command to run myself in my own terminal (`ssh -t USER@SERVER sudo ...`).

## Step 4: install and start BYTE

On the machine BYTE will run on (this computer for a; the server for b and c):

1. Check Node.js is version 20 or newer (`node -v`). If it is missing or older, tell me the options
   for that system and ask before installing anything.
2. For b and c, get the code onto the server the same way as Step 1 (look for an existing copy
   there first, update it or clone it fresh).
3. In the BYTE folder:
   `npm ci --ignore-scripts`, then `node scripts/patch-engine.js` (needed after every npm ci).
4. Run the tests once: `node --test`. Tell me the result.
5. Start it:
   - a: `node server.js` (or `scripts/start.sh --detach`), then open http://127.0.0.1:8900.
   - b and c: set it up to keep running, using deploy/byte.service and deploy/byte.env.example as
     the starting point. Replace every example value (byte.example.com, the `byte` user, the
     paths) with my real ones. Have me choose and type the PROXY_PASSWORD myself.
   - c: put HTTPS in front using deploy/byte.caddy as the example (or the web server I already
     have). Tell me which DNS records to create and wait until they resolve before asking for
     certificates. The Full engine only works over https.
     Set GAMES_ORIGIN to the games address chosen in 3c. For a wildcard, set up the DNS challenge
     first and confirm the wildcard certificate was issued before pointing games at it; if it
     cannot be made to work, tell me and fall back to the one plain name.
6. If I want the Games dashboard: have me run `node scripts/set-owner-password.js` myself. For b
   and c, show me how to reach the dashboard privately
   (`ssh -L 8901:127.0.0.1:8901 USER@SERVER`, then http://127.0.0.1:8901/admin/games).

## Step 5: check it and hand over

1. Open BYTE the way a visitor would and confirm: the black launcher page appears, a click opens a
   new about:blank tab with the home page, BYTE opens from there, and a simple site such as
   https://example.com loads in it. For c, also confirm the login password is asked for and that
   port 8901 cannot be reached from outside.
2. Give me a short summary: the address, where the files and data live, how to start, stop and
   restart it, how to see its log, how to update it later (`git pull --ff-only`,
   `npm ci --ignore-scripts`, `node scripts/patch-engine.js`, restart), and how to remove the
   SSH access from Step 3.
3. List anything you could not do or could not check, plainly.

Things to tell me honestly if they come up: theme background videos are not included (themes show
colours only until I add my own clips, see README "Themes"); BYTE does not hide my traffic from the
server it runs on or from my network; some sites refuse proxy traffic and BYTE does not try to
evade that; and I am responsible for what my copy is used for and for the rules of my host,
network, school or workplace.

Start now with Step 1.
````
