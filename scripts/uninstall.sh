#!/usr/bin/env bash
# Removes the background service, login item and app launcher.
# Your memories, settings and backups are kept unless you add --delete-data.
set -euo pipefail

APP_ID="ai-assistant"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/$APP_ID"
DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/$APP_ID"

if command -v systemctl >/dev/null; then
  systemctl --user disable --now "$APP_ID.service" >/dev/null 2>&1 || true
  rm -f "${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/$APP_ID.service"
  systemctl --user daemon-reload 2>/dev/null || true
fi
pkill -f "server/dist/main.js" 2>/dev/null || true
# Turn off the app's private Tailscale address (Tailscale itself stays installed).
PORT="$(grep -E '^ASSISTANT_PORT=' "$CONFIG_DIR/env" 2>/dev/null | cut -d= -f2)"
if command -v tailscale >/dev/null && tailscale serve status --json 2>/dev/null | grep -q "127.0.0.1:${PORT:-8765}"; then
  tailscale serve --https=443 off >/dev/null 2>&1 || true
  echo "Turned off the iPhone address in Tailscale."
fi
rm -f "${XDG_CONFIG_HOME:-$HOME/.config}/autostart/$APP_ID.desktop" \
      "${XDG_DATA_HOME:-$HOME/.local/share}/applications/$APP_ID.desktop"
echo "Removed the service, login item and app launcher."

if [[ "${1:-}" == "--delete-data" ]]; then
  read -r -p "Delete ALL memories, settings and API keys in $CONFIG_DIR and $DATA_DIR? Type yes: " ok
  if [[ "$ok" == "yes" ]]; then
    command -v secret-tool >/dev/null && secret-tool clear service "$APP_ID" 2>/dev/null || true
    rm -rf "$CONFIG_DIR" "$DATA_DIR"
    echo "Data deleted. Backup folders were left alone."
  fi
else
  echo "Your data is still in $CONFIG_DIR and $DATA_DIR."
fi
