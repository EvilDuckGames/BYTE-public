#!/usr/bin/env bash
# Run ON the server with sudo, after the files are staged in /home/byte/byte:
#   ssh -t byte@your-server sudo bash /home/byte/byte/deploy/install-on-server.sh
# Adds BYTE's two sites to Caddy (without touching the existing ones), the LAN DNS names and the service.
# Safe to run again. Undo: sudo bash /home/byte/byte/deploy/install-on-server.sh --undo
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Run with sudo."; exit 1; }
APP=/home/byte/byte; CADDY=/etc/caddy/Caddyfile; SNIP=/etc/caddy/byte.caddy; DNS=/etc/lan-dns/dnsmasq.conf
STAMP=$(date +%Y%m%dT%H%M%S); BK=/root/byte-backup-$STAMP

if [ "${1:-}" = "--undo" ]; then
  systemctl disable --now byte 2>/dev/null || true
  rm -f /etc/systemd/system/byte.service "$SNIP"; systemctl daemon-reload
  sed -i '\|^import /etc/caddy/byte.caddy$|d' "$CADDY"
  [ -f "$DNS" ] && sed -i '/# BYTE$/d' "$DNS" && systemctl restart lan-dns 2>/dev/null || true
  caddy validate --config "$CADDY" --adapter caddyfile >/dev/null && systemctl reload caddy
  echo "BYTE removed from this server (files in $APP left in place)."; exit 0
fi

[ -x "$APP/scripts/start.sh" ] && [ -d "$APP/node_modules" ] || { echo "BYTE is not staged in $APP yet."; exit 1; }
for p in 8900 8901 8902; do
  if ss -ltnH "sport = :$p" | grep -q . && ! systemctl is-active --quiet byte; then echo "Port $p is already in use by something else. Stopping."; exit 1; fi
done
mkdir -p "$BK"; cp -a "$CADDY" "$BK/"; [ -f "$DNS" ] && cp -a "$DNS" "$BK/"
echo "Backups in $BK"

install -m 644 "$APP/deploy/byte.service" /etc/systemd/system/byte.service
systemctl daemon-reload; systemctl enable byte >/dev/null; systemctl restart byte; sleep 2
curl -fsS -o /dev/null http://127.0.0.1:8900/browse || { echo "BYTE did not start: journalctl -u byte -e"; exit 1; }
echo "BYTE service is running."

if [ -f "$DNS" ] && ! grep -q '# BYTE$' "$DNS"; then
  printf 'address=/byte.example.com/your-server # BYTE\naddress=/other.byte.example.com/your-server # BYTE\n' >> "$DNS"
  systemctl restart lan-dns && echo "LAN DNS names added."
fi

install -m 644 "$APP/deploy/byte.caddy" "$SNIP"
grep -qx 'import /etc/caddy/byte.caddy' "$CADDY" || printf '\nimport /etc/caddy/byte.caddy\n' >> "$CADDY"
if ! caddy validate --config "$CADDY" --adapter caddyfile >/dev/null 2>"$BK/validate.log"; then
  cp -a "$BK/Caddyfile" "$CADDY"; rm -f "$SNIP"; echo "Caddy rejected the new config; restored the old one. See $BK/validate.log"; exit 1
fi
echo "Reloading Caddy."
systemctl reload caddy
echo "Done. Certificates are issued once the public DNS records for apps and other.apps point here."
