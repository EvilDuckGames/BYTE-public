#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
TEST_DATA=$(mktemp -d)
LOG=$(mktemp)
SERVER_PID=
cleanup() { [ -z "$SERVER_PID" ] || kill "$SERVER_PID" 2>/dev/null || true; rm -rf "$TEST_DATA"; rm -f "$LOG"; }
trap cleanup EXIT
PORT=18900 ADMIN_PORT=0 GAMES_PORT=0 BYTE_DATA="$TEST_DATA" /home/byte/.local/node/bin/node server.js >"$LOG" 2>&1 &
SERVER_PID=$!
for ((i=0; i<30; i++)); do
  if curl -fsS http://127.0.0.1:18900/browse -o /dev/null 2>/dev/null; then break; fi
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then cat "$LOG"; exit 1; fi
  sleep 0.2
done
curl -fsS http://127.0.0.1:18900/browse -o /dev/null || { cat "$LOG"; exit 1; }
python3 scripts/check-engine-modes.py http://127.0.0.1:18900 "$@"
