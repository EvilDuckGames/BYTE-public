#!/usr/bin/env bash
# Private HTTPS for the owner dashboard through Tailscale Serve (tailnet devices only).
#   scripts/secure-dashboard.sh          set up, then turn off plain-http network access
#   scripts/secure-dashboard.sh --check  only report what is possible; change nothing
#   scripts/secure-dashboard.sh --undo   remove the two Serve entries and go back to this-machine-only
# Never uses Tailscale Funnel. Refuses to touch Serve entries it did not make.
set -u
cd "$(dirname "$0")/.." || exit 1
ADMIN_PORT=${ADMIN_PORT:-8901}; GAMES_PORT=${GAMES_PORT:-8902}
DROPIN="$HOME/.config/systemd/user/byte.service.d"
say() { printf '%s\n' "$*"; }
command -v tailscale >/dev/null || { say "Tailscale is not installed."; exit 1; }
NAME=$(tailscale status --json 2>/dev/null | python3 -c 'import json,sys; print(json.load(sys.stdin)["Self"]["DNSName"].rstrip("."))' 2>/dev/null)
[ -n "$NAME" ] || { say "Tailscale is not connected."; exit 1; }
serve_json() { tailscale serve status --json 2>/dev/null || echo '{}'; }
# What is on a Serve port now: "free", "ours" (points at the given local port) or "other".
port_state() { serve_json | python3 -c '
import json,sys
port, local = sys.argv[1], sys.argv[2]
j = json.load(sys.stdin) or {}
used = port in {str(k) for k in (j.get("TCP") or {})}
web = [v for k, v in (j.get("Web") or {}).items() if k.endswith(":" + port)]
if not used and not web: print("free"); sys.exit()
h = [x.get("Proxy", "") for w in web for x in (w.get("Handlers") or {}).values()]
print("ours" if h and all(p.rstrip("/") == "http://127.0.0.1:" + local for p in h) else "other")' "$1" "$2"; }
funnel_on() { serve_json | python3 -c 'import json,sys; j=json.load(sys.stdin) or {}; print("yes" if any((j.get("AllowFunnel") or {}).values()) else "no")'; }

if [ "${1:-}" = "--undo" ]; then
  [ "$(port_state 443 "$ADMIN_PORT")" = ours ] && tailscale serve --https=443 off
  [ "$(port_state "$GAMES_PORT" "$GAMES_PORT")" = ours ] && tailscale serve --https="$GAMES_PORT" off
  rm -f "$DROPIN/secure.conf"
  mkdir -p "$DROPIN"; printf '[Service]\nEnvironment=ADMIN_HOST=127.0.0.1 GAMES_HOST=127.0.0.1\n' > "$DROPIN/local-only.conf"
  systemctl --user daemon-reload; systemctl --user restart byte
  say "Removed. The dashboard is reachable from this machine only: http://127.0.0.1:$ADMIN_PORT/admin/games"; exit 0
fi

A=$(port_state 443 "$ADMIN_PORT"); G=$(port_state "$GAMES_PORT" "$GAMES_PORT")
say "Tailscale name: $NAME"; say "Serve port 443: $A    Serve port $GAMES_PORT: $G    Funnel in use: $(funnel_on)"
[ "$A" = other ] && { say "Port 443 is already used by another Tailscale Serve entry. Nothing changed."; exit 1; }
[ "$G" = other ] && { say "Port $GAMES_PORT is already used by another Tailscale Serve entry. Nothing changed."; exit 1; }
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
if ! ERR=$(timeout 90 tailscale cert --cert-file "$T/c" --key-file "$T/k" "$NAME" 2>&1); then
  say ""; say "HTTPS certificates are not available for this tailnet yet:"; say "  $ERR"
  say "Turn on 'HTTPS Certificates' at https://login.tailscale.com/admin/dns (MagicDNS must be on), then run this again."
  say "Nothing was changed."; exit 2
fi
say "HTTPS certificates: available"
[ "${1:-}" = "--check" ] && { say "Check only: nothing changed."; exit 0; }

[ "$A" = ours ] || timeout 60 tailscale serve --bg --https=443 "http://127.0.0.1:$ADMIN_PORT" >/dev/null || { say "Could not start Serve on 443. Nothing else changed."; exit 1; }
[ "$G" = ours ] || timeout 60 tailscale serve --bg --https="$GAMES_PORT" "http://127.0.0.1:$GAMES_PORT" >/dev/null || { say "Could not start Serve on $GAMES_PORT."; tailscale serve --https=443 off; exit 1; }
[ "$(funnel_on)" = no ] || say "WARNING: Tailscale Funnel is on for something on this machine (not turned on by this script)."

# HTTPS has to answer before plain-http network access is switched off.
mkdir -p "$DROPIN"; rm -f "$DROPIN/local-only.conf"
printf '[Service]\nEnvironment=ADMIN_HOST=127.0.0.1 GAMES_HOST=127.0.0.1 ADMIN_ORIGIN=https://%s ADMIN_GAMES_ORIGIN=https://%s:%s\n' "$NAME" "$NAME" "$GAMES_PORT" > "$DROPIN/secure.conf"
systemctl --user daemon-reload; systemctl --user restart byte; sleep 2
# This machine may not use Tailscale's DNS itself, so point the name at its own Tailscale address for the check.
TSIP=$(tailscale ip -4 2>/dev/null | head -1)
CODE=$(curl -s -o /dev/null -m 20 --resolve "$NAME:443:$TSIP" -w '%{http_code}' "https://$NAME/admin/games")
GCODE=$(curl -s -o /dev/null -m 20 --resolve "$NAME:$GAMES_PORT:$TSIP" -w '%{http_code}' "https://$NAME:$GAMES_PORT/__byte/game-api.js")
if [ "$CODE" != 200 ] || [ "$GCODE" != 200 ]; then
  say "HTTPS did not answer correctly (dashboard $CODE, games $GCODE). Putting network access back as it was."
  # Take the Serve entries made here away again too: left behind, they hold port $GAMES_PORT on the Tailscale address.
  [ "$A" = ours ] || tailscale serve --https=443 off >/dev/null 2>&1
  [ "$G" = ours ] || tailscale serve --https="$GAMES_PORT" off >/dev/null 2>&1
  rm -f "$DROPIN/secure.conf"; systemctl --user daemon-reload; systemctl --user restart byte; exit 1
fi
say ""; say "Secure dashboard:  https://$NAME/admin/games   (your Tailscale devices only)"
say "On this machine:   http://127.0.0.1:$ADMIN_PORT/admin/games"
say "Plain-http access from the network is now off."
getent hosts "$NAME" >/dev/null || say "Note: this machine does not use Tailscale DNS, so the https name only opens on your other Tailscale devices. Here, use the 127.0.0.1 address."
