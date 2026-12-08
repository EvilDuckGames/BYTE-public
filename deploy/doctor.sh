#!/usr/bin/env bash
# Run ON THE SERVER:   bash ~/byte/deploy/doctor.sh
# Looks at everything BYTE needs and says what is fine and what is not. It changes NOTHING,
# and it never prints a secret (only whether one is set). Safe to paste its whole output.
APP=${APP:-$HOME/byte}
ENVF=${ENVF:-/etc/byte/byte.env}
CADDYFILE=${CADDYFILE:-/etc/caddy/Caddyfile}
MAIN=${MAIN:-https://byte.example.com}
PORT=${PORT:-8900}
bad=0
ok()   { printf '  OK    %s\n' "$1"; }
no()   { printf '  FIX   %s\n        -> %s\n' "$1" "$2"; bad=$((bad + 1)); }
note() { printf '  note  %s\n' "$1"; }
have() { command -v "$1" >/dev/null 2>&1; }
# value of a setting in a file, without printing it
val()  { sudo -n cat "$1" 2>/dev/null | sed -n "s/^$2=//p" | tail -1; }
code() { curl -s -o /dev/null -w '%{http_code}' --max-time 8 "$@" 2>/dev/null || true; }

echo "BYTE check, $(date '+%Y-%m-%d %H:%M %Z')"
sudo -n true 2>/dev/null || note "No password-free sudo in this terminal: run 'sudo true' first for a complete check (settings file and Caddy cannot be read without it)."

echo; echo "BYTE itself"
if systemctl is-active --quiet byte; then ok "The byte service is running (since $(systemctl show byte -p ActiveEnterTimestamp --value))."
else no "The byte service is not running." "sudo systemctl restart byte   then   journalctl -u byte -n 30 --no-pager"; fi
c=$(code "http://127.0.0.1:$PORT/__byte/status")
if [ "$c" = 200 ]; then
  v=$(curl -s --max-time 8 "http://127.0.0.1:$PORT/__byte/status" | sed -n 's/.*"version":"\([^"]*\)".*/\1/p')
  ok "BYTE answers on this machine (version ${v:-unknown})."
  f=$(grep -o '"version": *"[0-9.]*"' "$APP/public/releases.json" 2>/dev/null | head -1 | grep -o '[0-9][0-9.]*' || true)
  if [ -n "$f" ] && [ -n "$v" ] && [ "$f" != "$v" ]; then no "The files here are version $f but the running BYTE is $v." "sudo systemctl restart byte"; fi
else no "BYTE does not answer on port $PORT (got '${c:-nothing}')." "journalctl -u byte -n 30 --no-pager"; fi
if systemctl cat byte 2>/dev/null | grep -q "EnvironmentFile=-\?$ENVF"; then ok "The service reads $ENVF."
else no "The installed service does not read $ENVF, so settings in it are ignored." "sudo cp $APP/deploy/byte.service /etc/systemd/system/byte.service && sudo systemctl daemon-reload && sudo systemctl restart byte"; fi
since=$(date -d "$(systemctl show byte -p ActiveEnterTimestamp --value 2>/dev/null)" +%s 2>/dev/null || echo 0)
newest=$(stat -c %Y "$APP"/server.js "$APP"/byod.js "$APP"/community.js "$APP"/games.js 2>/dev/null | sort -n | tail -1)
if [ "$since" -gt 0 ] && [ "${newest:-0}" -gt "$since" ]; then no "BYTE's server files were updated after it was last started, so the update is not in use yet." "sudo systemctl restart byte"; fi

echo; echo "The public address"
c=$(code "$MAIN/__byte/status")
if [ "$c" = 200 ]; then ok "$MAIN answers from here."
else
  c2=$(code --resolve "${MAIN#https://}:443:127.0.0.1" "$MAIN/__byte/status")
  if [ "$c2" = 200 ]; then ok "$MAIN answers through this machine's own Caddy (this machine cannot reach its public address the normal way, which is common and harmless)."
  else no "$MAIN does not answer (got '${c:-nothing}', and '${c2:-nothing}' straight at Caddy)." "systemctl status caddy --no-pager | head -12"; fi
fi
systemctl is-active --quiet caddy && ok "Caddy is running." || no "Caddy is not running." "sudo systemctl restart caddy   then   journalctl -u caddy -n 20 --no-pager"

echo; echo "Custom domains (BYOD)"
mode=$(curl -s --max-time 8 "http://127.0.0.1:$PORT/__byte/byod/info" | sed -n 's/.*"mode":"\([^"]*\)".*/\1/p')
case "$mode" in
  public) ok "Switched on, open to everyone." ;;
  invite) ok "Switched on, invite code needed." ;;
  off|"") note "Switched off. To switch on:  bash $APP/deploy/enable-byod.sh --public   (or an invite code in place of --public)" ;;
esac
if sudo -n true 2>/dev/null; then
  if [ -f "$ENVF" ] || sudo -n test -f "$ENVF"; then
    want=$(val "$ENVF" BYOD)
    [ -n "$want" ] && [ "$want" != "${mode:-off}" ] && no "$ENVF says BYOD=$want but the running BYTE says '${mode:-off}'." "sudo systemctl restart byte"
    if [ -n "$(val "$ENVF" BYOD_BOT_SECRET)" ]; then ok "The bot's shared secret is set for BYTE."; else note "No BYOD_BOT_SECRET in $ENVF: the Discord bot cannot talk to BYTE until there is one (docs/BYOD_DISCORD_BOT_SETUP.md, step 6)."; fi
  else note "$ENVF does not exist yet (it is made by enable-byod.sh)."; fi
  if [ "$mode" = public ] || [ "$mode" = invite ]; then
    if sudo -n grep -q '__byod/ask' "$CADDYFILE" 2>/dev/null; then ok "Caddy has the custom-domain part."
    else no "Custom domains are on in BYTE, but Caddy has no custom-domain part, so they get no HTTPS." "bash $APP/deploy/enable-byod.sh --public   (paste its output if it backs out)"; fi
  fi
fi
a=$(code "http://127.0.0.1:$PORT/__byod/ask?domain=not-connected.example")
[ "$a" = 403 ] || [ "$a" = 404 ] && ok "BYTE refuses certificates for domains nobody connected (answer $a)." || note "The certificate question answered '$a' for an unknown domain (expected a refusal)."

echo; echo "The Discord bot"
BOT=$APP/byod-bot
if [ ! -f "$BOT/.env" ]; then note "Not set up here ($BOT/.env is missing). Skip this part if you do not use the bot."
else
  [ -d "$BOT/node_modules/discord.js" ] && ok "Its packages are installed." || no "Its packages are missing." "cd $BOT && PATH=\$HOME/.local/node/bin:\$PATH npm install --omit=dev"
  for k in DISCORD_BOT_TOKEN DISCORD_APPLICATION_ID DISCORD_GUILD_ID BYOD_BOT_SECRET; do
    grep -q "^$k=." "$BOT/.env" 2>/dev/null && ok "$k is filled in." || no "$k is empty in $BOT/.env." "nano $BOT/.env"
  done
  if sudo -n true 2>/dev/null && [ -n "$(val "$ENVF" BYOD_BOT_SECRET)" ]; then
    [ "$(sed -n 's/^BYOD_BOT_SECRET=//p' "$BOT/.env" | tail -1)" = "$(val "$ENVF" BYOD_BOT_SECRET)" ] && ok "The bot and BYTE have the same shared secret." || no "The bot's BYOD_BOT_SECRET differs from the one in $ENVF." "make both the same, then restart BYTE and the bot"
  fi
  if systemctl list-unit-files byte-byod-bot.service >/dev/null 2>&1 && systemctl cat byte-byod-bot >/dev/null 2>&1; then
    systemctl is-active --quiet byte-byod-bot && ok "The bot service is running." || no "The bot service is installed but not running." "sudo systemctl restart byte-byod-bot   then   journalctl -u byte-byod-bot -n 20 --no-pager"
  elif pgrep -f "$BOT/index.js|byod-bot.*index.js" >/dev/null 2>&1 || pgrep -u "$USER" -f 'node index.js' >/dev/null 2>&1; then
    note "The bot runs from a terminal. It stops when that terminal closes; to keep it running:  bash $APP/deploy/install-bot.sh"
  else no "The bot is not running, so buttons in Discord say 'didn't respond in time'." "bash $APP/deploy/install-bot.sh   (keeps it running)   or   cd $BOT && ./start.sh"; fi
fi

echo
[ "$bad" = 0 ] && echo "Nothing to fix." || echo "$bad thing(s) to fix: see the FIX lines above."
exit 0
