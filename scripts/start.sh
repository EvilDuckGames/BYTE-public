#!/usr/bin/env bash
# Starts BYTE. Uses the system Node if it works, otherwise ~/.local/node.
#   scripts/start.sh            run in this terminal (Ctrl+C stops it)
#   scripts/start.sh --detach   run in the background, log to .work/server.log
cd "$(dirname "$0")/.." || exit 1
NODE=node
if ! node -e 0 >/dev/null 2>&1; then
  if [ -x "$HOME/.local/node/bin/node" ]; then NODE="$HOME/.local/node/bin/node"; else echo "No working Node.js found." >&2; exit 1; fi
fi
if [ "$1" = "--detach" ]; then
  mkdir -p .work
  setsid nohup "$NODE" server.js > .work/server.log 2>&1 < /dev/null &
  sleep 1.2; cat .work/server.log
else
  exec "$NODE" server.js
fi
