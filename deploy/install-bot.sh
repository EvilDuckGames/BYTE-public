#!/usr/bin/env bash
# Run ON THE SERVER:   bash ~/byte/deploy/install-bot.sh
# Makes the BYTE BYOD Discord bot a service: it starts with the server and keeps running after
# you close the terminal. Needs ~/byte/byod-bot/.env to be filled in first (the setup guide, steps 1-7).
# To undo:   sudo systemctl disable --now byte-byod-bot && sudo rm /etc/systemd/system/byte-byod-bot.service
set -euo pipefail
APP=${APP:-$HOME/byte}; BOT=$APP/byod-bot; UNIT=/etc/systemd/system/byte-byod-bot.service
[ -f "$BOT/.env" ] || { echo "First fill in $BOT/.env (copy .env.example; see docs/BYOD_DISCORD_BOT_SETUP.md)." >&2; exit 1; }
for k in DISCORD_BOT_TOKEN DISCORD_APPLICATION_ID DISCORD_GUILD_ID BYOD_BOT_SECRET; do
  grep -q "^$k=." "$BOT/.env" || { echo "$k is empty in $BOT/.env. Fill it in first." >&2; exit 1; }
done
chmod 600 "$BOT/.env"
echo "Installing the bot's packages..."
( cd "$BOT" && PATH="$HOME/.local/node/bin:$PATH" npm install --omit=dev --no-audit --no-fund 2>&1 | tail -2 )
# A copy started by hand would answer every button twice.
if pgrep -u "$USER" -f 'node.* index\.js' >/dev/null 2>&1 && ! systemctl is-active --quiet byte-byod-bot; then
  echo "A bot started by hand is still running. Stop it first (Ctrl+C in its terminal), then run this again." >&2; exit 1
fi
# The example unit is written for user byte in /home/byte/byte: adjust it to this account and folder.
sed -e "s|^User=.*|User=$USER|" -e "s|^Group=.*|Group=$(id -gn)|" -e "s|/home/byte/byte/byod-bot|$BOT|g" "$BOT/byte-byod-bot.service" | sudo tee "$UNIT" >/dev/null
sudo systemctl daemon-reload
sudo systemctl enable byte-byod-bot >/dev/null 2>&1
sudo systemctl restart byte-byod-bot
sleep 6
if systemctl is-active --quiet byte-byod-bot; then
  echo "The bot is running as a service. Its last lines:"; sudo journalctl -u byte-byod-bot -n 6 --no-pager -o cat
  echo; echo "After an update:  sudo systemctl restart byte-byod-bot"
else
  echo "The bot did not stay running. Its last lines (no secrets in them):" >&2
  sudo journalctl -u byte-byod-bot -n 15 --no-pager -o cat >&2; exit 1
fi
