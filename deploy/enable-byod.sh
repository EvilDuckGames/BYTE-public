#!/usr/bin/env bash
# Run ON THE SERVER:   bash ~/byte/deploy/enable-byod.sh <invite-code>        (invite only: needs the code)
#                      bash ~/byte/deploy/enable-byod.sh --public             (open to everyone)
#                      bash ~/byte/deploy/enable-byod.sh --off                (switch custom domains off again)
# Switches BYTE custom domains (BYOD) on: BYTE's setting, then Caddy's on-demand HTTPS.
# Caddy's config is backed up first and put back if Caddy rejects the change or the main site stops answering.
set -euo pipefail
APP=${APP:-$HOME/byte}
ENVF=${ENVF:-/etc/byte/byte.env}
CADDYFILE=${CADDYFILE:-/etc/caddy/Caddyfile}
SNIP=${SNIP:-/etc/caddy/byod.caddy}
MAIN=${MAIN:-https://byte.example.com}
SUDO=${SUDO-sudo}
ARG=${1:-}
[ -n "$ARG" ] || { echo "Give an invite code (only people with it can add domains), or --public, or --off." >&2; exit 1; }

setting() {
  $SUDO sed -i "/^$1=/d" "$ENVF"
  # A last line without a line ending would get the new setting glued onto it.
  [ -z "$($SUDO tail -c1 "$ENVF")" ] || echo | $SUDO tee -a "$ENVF" >/dev/null
  echo "$1=$2" | $SUDO tee -a "$ENVF" >/dev/null
}
$SUDO mkdir -p "$(dirname "$ENVF")"
[ -f "$ENVF" ] || $SUDO cp "$APP/deploy/byte.env.example" "$ENVF"
$SUDO chmod 600 "$ENVF"
if [ "$ARG" = --off ]; then
  setting BYOD off
  [ -n "${NO_RESTART:-}" ] || $SUDO systemctl restart byte
  echo "Custom domains are off. (Caddy was left as it is: without BYTE's yes it gets no certificates.)"; exit 0
fi
if [ "$ARG" = --public ]; then setting BYOD public; else
  case "$ARG" in *[!A-Za-z0-9_.-]*) echo "Use only letters, digits, dash, dot and underscore in the code." >&2; exit 1;; esac
  setting BYOD invite; setting BYOD_INVITE_CODE "$ARG"
fi
grep -q '^BYOD_TARGET=.' "$ENVF" 2>/dev/null || $SUDO grep -q '^BYOD_TARGET=.' "$ENVF" || setting BYOD_TARGET "${MAIN#https://}"

# ---- Caddy
if $SUDO grep -q '__byod/ask' "$CADDYFILE"; then
  echo "Caddy already has the custom-domain part."
else
  BAK="$CADDYFILE.before-byod"
  # Can this machine reach the main site at all? Tried the normal way, then straight at this machine's own Caddy.
  site() {
    local c; c=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "$MAIN/__byte/status" 2>/dev/null || true)
    [ "$c" = 200 ] || [ "$c" = 401 ] || c=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 --resolve "${MAIN#https://}:443:127.0.0.1" "$MAIN/__byte/status" 2>/dev/null || true)
    [ "$c" = 401 ] && c=200          # a BYTE with a password answers 401: it is up
    echo "${c:-none}"
  }
  BEFORE=$(site)
  if $SUDO grep -q -E '^\s*on_demand_tls\b' "$CADDYFILE"; then
    echo "Caddy already has an on_demand_tls setting for something else, and it can have only one. Nothing was changed in Caddy." >&2
    echo "Paste this message to whoever set that up; custom domains were left off." >&2; setting BYOD off; exit 1
  fi
  $SUDO cp "$CADDYFILE" "$BAK"
  # If anything below stops half way, Caddy's file goes back to how it was.
  trap 'if [ -z "${DONE:-}" ]; then $SUDO cp "$BAK" "$CADDYFILE"; echo "Stopped half way: Caddy'"'"'s config was put back as it was." >&2; fi' EXIT
  # the catch-all site, without the comment lines
  grep -v '^\s*#' "$APP/deploy/byod.caddy" | $SUDO tee "$SNIP" >/dev/null
  ASK='    on_demand_tls {\n        ask http://127.0.0.1:8900/__byod/ask\n    }'
  # Is there a global options block already (first real line is a lone "{")?
  first=$($SUDO grep -n -v -E '^\s*(#|$)' "$CADDYFILE" | head -1 || true)
  if [ -n "$first" ] && echo "${first#*:}" | grep -q -E '^\s*\{\s*(#.*)?$'; then
    $SUDO sed -i "${first%%:*}a\\$ASK" "$CADDYFILE"
  else
    { printf '{\n'; printf "$ASK\n"; printf '}\n\n'; $SUDO cat "$CADDYFILE"; } | $SUDO tee "$CADDYFILE.new" >/dev/null
    $SUDO mv "$CADDYFILE.new" "$CADDYFILE"
  fi
  printf '\n# BYTE custom domains (added by deploy/enable-byod.sh)\nimport %s\n' "$SNIP" | $SUDO tee -a "$CADDYFILE" >/dev/null
  undo() { DONE=1; $SUDO cp "$BAK" "$CADDYFILE"; $SUDO rm -f "$SNIP"; echo "Caddy's config was put back as it was. $1" >&2; }
  if [ -z "${NO_CADDY:-}" ]; then
    if ! $SUDO caddy validate --config "$CADDYFILE" --adapter caddyfile >/tmp/byod-caddy.log 2>&1; then
      undo "Caddy did not accept the change:"; tail -5 /tmp/byod-caddy.log >&2; setting BYOD off; exit 1
    fi
    if ! $SUDO systemctl reload caddy; then
      undo "Caddy would not reload:"; $SUDO journalctl -u caddy -n 8 --no-pager >&2 || true; $SUDO systemctl reload caddy || true; setting BYOD off; exit 1
    fi
    if [ "$BEFORE" != 200 ]; then
      echo "Caddy accepted the change. (This machine could not reach $MAIN even before the change: answer '$BEFORE'. So the after-check was skipped; open the site yourself to be sure.)"
    else
      AFTER=none
      for _ in 1 2 3 4 5; do sleep 3; AFTER=$(site); [ "$AFTER" = 200 ] && break; done
      if [ "$AFTER" != 200 ]; then
        undo "The main site answered 200 before the reload and '$AFTER' after it. Caddy's last lines:"
        $SUDO journalctl -u caddy -n 12 --no-pager >&2 || true
        $SUDO systemctl reload caddy || true; setting BYOD off; exit 1
      fi
      echo "Caddy accepted the change and the main site still answers."
    fi
  fi
  DONE=1
fi
[ -n "${NO_RESTART:-}" ] || $SUDO systemctl restart byte
echo
echo "Custom domains are ON ($([ "$ARG" = --public ] && echo 'open to everyone' || echo 'invite only'))."
echo "Next: open byte://domains in BYTE, add your domain, create the two DNS records it shows, press Check."
