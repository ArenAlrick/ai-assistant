#!/usr/bin/env bash
# Starts the assistant if it isn't running, then opens it.
#
#   ./start-assistant.sh             open as a desktop window (Brave app window)
#   ./start-assistant.sh --browser   open in a normal browser tab instead
#   ./start-assistant.sh --login     used at login: opens the window only if
#                                    Settings > General > "Open window at login" is on
#   ./start-assistant.sh --no-open   just make sure it's running
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_ID="ai-assistant"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/$APP_ID"
DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/$APP_ID"
ENV_FILE="$CONFIG_DIR/env"

# Load settings written by setup.sh (port, secrets backend, node path).
if [[ -f "$ENV_FILE" ]]; then set -a; . "$ENV_FILE"; set +a; fi
PORT="${ASSISTANT_PORT:-8765}"
URL="http://127.0.0.1:$PORT"

MODE=window
case "${1:-}" in
  "") ;;
  --browser) MODE=browser ;;
  --login) MODE=login ;;
  --no-open) MODE=none ;;
  -h|--help) sed -n '2,9p' "$0"; exit 0 ;;
  *) echo "Unknown option: $1 (try --help)"; exit 1 ;;
esac

fetch() { curl -fsS --max-time 2 "$URL$1" 2>/dev/null; }
healthy() { fetch /api/health >/dev/null; }

note() {
  echo "$*"
  # Started from the app menu there's no terminal, so also show a pop-up.
  [[ -t 1 ]] || { command -v notify-send >/dev/null && notify-send -a "AI Assistant" "AI Assistant" "$*"; } || true
}

start_service() {
  if command -v systemctl >/dev/null && systemctl --user cat "$APP_ID.service" >/dev/null 2>&1; then
    systemctl --user import-environment DISPLAY WAYLAND_DISPLAY XAUTHORITY DBUS_SESSION_BUS_ADDRESS XDG_RUNTIME_DIR 2>/dev/null || true
    systemctl --user start "$APP_ID.service"
    return
  fi
  # No systemd service: run it in the background ourselves.
  local node="${ASSISTANT_NODE:-$(command -v node || true)}"
  [[ -x "$node" ]] || { note "Node.js wasn't found. Run ./setup.sh first."; exit 1; }
  [[ -f "$REPO/server/dist/main.js" ]] || { note "The assistant isn't built yet. Run ./setup.sh first."; exit 1; }
  mkdir -p "$DATA_DIR"
  nohup "$node" --max-semi-space-size=1 "$REPO/server/dist/main.js" >>"$DATA_DIR/assistant.log" 2>&1 &
  disown || true
}

if ! healthy; then
  start_service
  for _ in $(seq 1 40); do healthy && break; sleep 0.25; done
  if ! healthy; then
    note "The assistant didn't start. See: journalctl --user -u $APP_ID -n 50  (or $DATA_DIR/assistant.log)"
    exit 1
  fi
fi

find_app_browser() {
  if [[ -n "${ASSISTANT_BROWSER:-}" ]]; then echo "$ASSISTANT_BROWSER"; return; fi
  local c
  for c in brave-browser brave brave-browser-stable; do command -v "$c" >/dev/null && { echo "$c"; return; }; done
  [[ -x /snap/bin/brave ]] && { echo /snap/bin/brave; return; }
  command -v flatpak >/dev/null && flatpak info com.brave.Browser >/dev/null 2>&1 && { echo "flatpak run com.brave.Browser"; return; }
  for c in chromium chromium-browser google-chrome google-chrome-stable microsoft-edge; do command -v "$c" >/dev/null && { echo "$c"; return; }; done
}

# Only one desktop window: if it's already open, bring it to the front instead of opening another.
# Returns 0 when an open window was found (raised, or flashed when it can't be raised).
focus_existing_window() {
  local rc=0
  "$REPO/scripts/focus-window.sh" || rc=$?
  [[ $rc -eq 0 ]] && return 0
  # Can't see it (or can't raise windows here). Ask the service whether a window is connected.
  if fetch /api/health | grep -q '"appWindows":[1-9]'; then
    curl -fsS --max-time 2 -X POST -H 'X-Assistant: 1' -H 'Content-Type: application/json' -d '{}' "$URL/api/desktop/attention" >/dev/null 2>&1 || true
    note "AI Assistant is already open. Look for its flashing title in your taskbar."
    return 0
  fi
  return 1
}

open_window() {
  focus_existing_window && return 0
  local browser
  browser="$(find_app_browser || true)"
  if [[ -n "$browser" ]]; then
    # shellcheck disable=SC2086
    nohup $browser --app="$URL/?app=1" --class="$APP_ID" --window-size=1280,880 >/dev/null 2>&1 &
  else
    xdg-open "$URL" >/dev/null 2>&1 &
  fi
  disown || true
}

case "$MODE" in
  none) echo "Assistant is running at $URL" ;;
  browser) xdg-open "$URL" >/dev/null 2>&1 & disown || true ;;
  login)
    if fetch /api/settings | grep -q '"openWindowAtLogin":false'; then
      echo "Assistant is running (window at login is turned off in Settings)."
    else
      open_window
    fi ;;
  window) open_window ;;
esac
