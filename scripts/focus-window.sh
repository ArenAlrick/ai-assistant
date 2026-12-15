#!/usr/bin/env bash
# Brings an already-open assistant window to the front, moving it to the workspace you're on
# and un-minimizing it. Used by start-assistant.sh and by the sidebar's "Open desktop app" button.
#
# Exit codes: 0 = a window was raised
#             1 = no assistant window is open
#             2 = windows can't be raised here (wmctrl missing, or no X display, e.g. pure Wayland)
set -uo pipefail

command -v wmctrl >/dev/null || exit 2
[[ -n "${DISPLAY:-}" ]] || exit 2

# `wmctrl -lx` prints: <id> <desktop> <instance.class> <host> <title...>
# The app window is a Brave/Chromium --app window. Its class is "ai-assistant" when Brave was
# started by us (--class), otherwise Chromium names the instance after the URL: "127.0.0.1__".
list="$(wmctrl -lx 2>/dev/null)" || exit 2
id="$(awk 'tolower($3) ~ /(^|\.)ai-assistant(\.|$)/ || $3 ~ /^127\.0\.0\.1__/ { id = $1 } END { if (id) print id }' <<<"$list")"
[[ -n "$id" ]] || exit 1

# -R: move the window to the current workspace, restore it if minimized, and give it focus.
wmctrl -i -R "$id" 2>/dev/null || exit 2
exit 0
