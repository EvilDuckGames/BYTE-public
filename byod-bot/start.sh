#!/usr/bin/env bash
# Starts the BYTE BYOD bot. Uses the system Node if it works, otherwise ~/.local/node (same rule as BYTE itself).
cd "$(dirname "$0")" || exit 1
NODE=node
if ! node -e 0 >/dev/null 2>&1; then
  if [ -x "$HOME/.local/node/bin/node" ]; then NODE="$HOME/.local/node/bin/node"; else echo "No working Node.js found." >&2; exit 78; fi
fi
[ -d node_modules/discord.js ] || { echo "Run 'npm install' in $(pwd) first." >&2; exit 78; }
exec "$NODE" index.js
