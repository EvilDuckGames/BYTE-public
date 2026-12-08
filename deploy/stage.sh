#!/usr/bin/env bash
# Run on the development machine. Copies BYTE (code, theme media, games library) to the server and
# installs its packages there. Changes nothing that is live: the service is (re)started by install-on-server.sh.
#   SSH_AUTH_SOCK=<agent socket> deploy/stage.sh            everything
#   SSH_AUTH_SOCK=<agent socket> deploy/stage.sh --code     code only (after an update)
set -euo pipefail
cd "$(dirname "$0")/.."
DEST=${DEST:-byte@your-server}; DIR=byte; DATA=/var/lib/byte/data
SSH_ARGS=(-o BatchMode=yes -o ConnectTimeout=10)
SCP_ARGS=(-q -o BatchMode=yes)
if [ -n "${BYTE_SSH_CONTROL_PATH:-}" ]; then
  SSH_ARGS+=(-S "$BYTE_SSH_CONTROL_PATH")
  SCP_ARGS+=(-o "ControlPath=$BYTE_SSH_CONTROL_PATH")
fi
ssh "${SSH_ARGS[@]}" "$DEST" "mkdir -p $DIR $DATA && chmod 700 $DATA && ~/.local/node/bin/node -v"
echo "Code and theme media..."
tar -cf - --exclude=./node_modules --exclude=./byod-bot/node_modules --exclude=./byod-bot/.env --exclude=./byod-bot/state.json --exclude=./.git --exclude=./.work --exclude=./data --exclude='*.log' --exclude='*.key' --exclude='*.crt' --exclude='*.pem' . | ssh "${SSH_ARGS[@]}" "$DEST" "tar -xf - -C $DIR"
ssh "${SSH_ARGS[@]}" "$DEST" "cd $DIR && PATH=\$HOME/.local/node/bin:\$PATH npm ci --omit=dev --ignore-scripts 2>&1 | tail -2"
ssh "${SSH_ARGS[@]}" "$DEST" "cd $DIR && ~/.local/node/bin/node scripts/patch-engine.js"
# Backup copy of the engine files on Cloudflare R2 (skipped when this machine has no keys for it).
if [ -f "$HOME/.config/byte/r2.env" ]; then ~/.local/node/bin/node scripts/patch-engine.js >/dev/null && ~/.local/node/bin/node scripts/upload-engine-backup.js | tail -1 || echo "Backup copy NOT updated."; fi
if [ "${1:-}" != "--code" ]; then
  echo "Games library ($(du -sh data/games | cut -f1))..."
  ssh "${SSH_ARGS[@]}" "$DEST" "rm -rf $DATA/games.new && mkdir -p $DATA/games.new"
  tar -cf - -C data/games . | ssh "${SSH_ARGS[@]}" "$DEST" "tar -xf - -C $DATA/games.new"
  ssh "${SSH_ARGS[@]}" "$DEST" "rm -rf $DATA/games.old; [ -d $DATA/games ] && mv $DATA/games $DATA/games.old; mv $DATA/games.new $DATA/games && rm -rf $DATA/games.old"
  [ -f data/owner.json ] && scp "${SCP_ARGS[@]}" data/owner.json "$DEST:$DATA/owner.json" && ssh "${SSH_ARGS[@]}" "$DEST" "chmod 600 $DATA/owner.json"
fi
ssh "${SSH_ARGS[@]}" "$DEST" "du -sh $DIR $DATA 2>/dev/null | tr '\n' ' '; df -h / | tail -1"
echo "Staged. Next, on the server:  ssh -t $DEST sudo bash /home/byte/$DIR/deploy/install-on-server.sh"
