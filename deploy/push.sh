#!/usr/bin/env bash
# Run on YOUR OWN COMPUTER:   deploy/push.sh
# One command for an update: sends BYTE's code to the server, restarts BYTE (and the Discord bot
# if it runs as a service there), then checks that the public address answers with the new version.
# It asks for your server password once (and once more for sudo on the server).
#   deploy/push.sh --no-restart     send the code only; nothing live changes
set -euo pipefail
cd "$(dirname "$0")/.."
DEST=${DEST:-byte@your-server}
MAIN=${MAIN:-https://byte.example.com}
SOCK=${BYTE_SSH_CONTROL_PATH:-/tmp/byte-ssh-$$}
NODE=$(command -v node || echo "$HOME/.local/node/bin/node")
want=$(grep -o '"version": *"[0-9.]*"' public/releases.json | head -1 | grep -o '[0-9][0-9.]*')

echo "1/4  Checking the code before sending it..."
"$NODE" scripts/build-launcher.js --check
"$NODE" --check server.js && "$NODE" --check byod.js && "$NODE" --check community.js && "$NODE" --check games.js
for f in byod-bot/*.js; do "$NODE" --check "$f"; done

echo "2/4  Connecting to $DEST (your server password)..."
ssh -M -S "$SOCK" -fN -o ConnectTimeout=10 "$DEST"
trap 'ssh -S "$SOCK" -O exit "$DEST" >/dev/null 2>&1 || true' EXIT
BYTE_SSH_CONTROL_PATH=$SOCK deploy/stage.sh --code

if [ "${1:-}" = --no-restart ]; then echo "Code sent. Nothing was restarted."; exit 0; fi
echo "3/4  Restarting BYTE on the server (your sudo password there)..."
ssh -t -S "$SOCK" "$DEST" 'sudo systemctl restart byte && if systemctl cat byte-byod-bot >/dev/null 2>&1; then (cd ~/byte/byod-bot && PATH=$HOME/.local/node/bin:$PATH npm install --omit=dev --no-audit --no-fund >/dev/null 2>&1 || true); sudo systemctl restart byte-byod-bot && echo "Bot restarted."; else echo "(The bot is not installed as a service; if you run it by hand, restart it yourself.)"; fi'

echo "4/4  Checking $MAIN ..."
live=''
for _ in 1 2 3 4 5 6 7 8; do
  sleep 3
  live=$(curl -s --max-time 8 "$MAIN/__byte/status" | sed -n 's/.*"version":"\([^"]*\)".*/\1/p' || true)
  [ -n "$live" ] && break
done
if [ -z "$live" ]; then echo "The site did not answer after the restart. On the server run:  bash ~/byte/deploy/doctor.sh" >&2; exit 1; fi
echo "Live: BYTE $live at $MAIN$([ "$live" = "$want" ] || echo "  (the code here says $want)")"
