#!/usr/bin/env bash
# One-time setup for a fresh clone. Safe to run again: it updates what is already there.
#
#   ./setup.sh                          install everything and start the assistant
#   ./setup.sh --profile ~/profile.json also import your private profile (family, occasions)
#   ./setup.sh --no-start               install but don't start or open the window
#
# What it does:
#   1. Installs system tools (pop-up notifications, keyring access, curl, window raising, network folders,
#      the GitHub CLI and a sandbox for the coding team) with apt.
#   2. Installs Node.js 24 with nvm if it isn't there yet.
#   3. Installs packages and builds the web app and the service.
#   4. Copies your profile (if given) to ~/.config/ai-assistant/profile.json. It never goes in the repo.
#   5. Installs a background service (systemd user unit) so the assistant is always on.
#   6. Adds a login item that opens the window, and an app-menu launcher.
#   7. Installs Tailscale and signs this computer in, so your iPhone can reach the app privately
#      (finish in the app: Settings > Connectors > iPhone). Skip with --no-tailscale.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_ID="ai-assistant"
CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/$APP_ID"
DATA_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/$APP_ID"
UNIT_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
AUTOSTART_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/autostart"
APPS_DIR="${XDG_DATA_HOME:-$HOME/.local/share}/applications"
NODE_MAJOR=24

PROFILE=""
START=1
TAILSCALE=1
while [[ $# -gt 0 ]]; do
  case "$1" in
    --profile) PROFILE="${2:?--profile needs a file path}"; shift 2 ;;
    --no-start) START=0; shift ;;
    --no-tailscale) TAILSCALE=0; shift ;;
    -h|--help) sed -n '2,19p' "$0"; exit 0 ;;
    *) echo "Unknown option: $1 (try --help)"; exit 1 ;;
  esac
done

say()  { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33m    %s\033[0m\n' "$*"; }
die()  { printf '\033[1;31mSetup stopped: %s\033[0m\n' "$*"; exit 1; }

[[ "$(uname -s)" == "Linux" ]] || die "this version of setup supports Linux only (Mac and Windows come later)."
[[ $EUID -ne 0 ]] || die "run this as your normal user, not with sudo. It asks for your password when it needs it."

# 1. System tools ---------------------------------------------------------------------------
say "Checking system tools"
need=()
command -v notify-send >/dev/null || need+=(libnotify-bin)
command -v secret-tool >/dev/null || need+=(libsecret-tools)
command -v curl >/dev/null || need+=(curl)
command -v git >/dev/null || need+=(git)
command -v wmctrl >/dev/null || need+=(wmctrl)   # brings the open window to the front
command -v gio >/dev/null || need+=(libglib2.0-bin)  # network backup folders (SMB, NFS, SFTP) through gvfs
[[ -e /usr/libexec/gvfsd-smb || -e /usr/lib/gvfs/gvfsd-smb ]] || need+=(gvfs-backends)
command -v bwrap >/dev/null || need+=(bubblewrap) # sandbox for the coding team's commands
if ((${#need[@]})); then
  if command -v apt-get >/dev/null; then
    echo "    Installing: ${need[*]} (your password may be asked)"
    { sudo apt-get update -qq && sudo apt-get install -y -qq "${need[@]}"; } || die "couldn't install ${need[*]}. Try: sudo apt-get install ${need[*]}"
  else
    warn "Please install these with your package manager, then run setup again: ${need[*]}"
    exit 1
  fi
else
  echo "    All present."
fi

# GitHub CLI: the coding team pushes and opens pull requests with your GitHub sign-in (after you approve).
# Installed from GitHub's own package repository, as https://github.com/cli/cli/blob/trunk/docs/install_linux.md says.
if ! command -v gh >/dev/null; then
  if command -v apt-get >/dev/null; then
    echo "    Installing the GitHub CLI (your password may be asked)"
    {
      sudo mkdir -p -m 755 /etc/apt/keyrings \
      && curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg | sudo tee /etc/apt/keyrings/githubcli-archive-keyring.gpg >/dev/null \
      && sudo chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg \
      && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main" | sudo tee /etc/apt/sources.list.d/github-cli.list >/dev/null \
      && sudo apt-get update -qq && sudo apt-get install -y -qq gh
    } || warn "Couldn't install the GitHub CLI. The coding team works without it but can't push. Try: sudo apt-get install gh"
  else
    warn "Install the GitHub CLI (gh) so the coding team can push: https://cli.github.com"
  fi
fi

# 2. Node.js --------------------------------------------------------------------------------
say "Checking Node.js $NODE_MAJOR"
node_ok() { command -v node >/dev/null && [[ "$(node -p 'process.versions.node.split(".")[0]')" -ge $NODE_MAJOR ]]; }
export NVM_DIR="${NVM_DIR:-$HOME/.nvm}"
if ! node_ok; then
  if [[ ! -s "$NVM_DIR/nvm.sh" ]]; then
    echo "    Installing nvm (Node version manager)"
    curl -fsSL https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | PROFILE=/dev/null bash >/dev/null || die "couldn't install nvm."
  fi
  # nvm isn't written for strict mode, so relax it while nvm runs.
  set +eu
  # shellcheck disable=SC1091
  . "$NVM_DIR/nvm.sh"
  nvm install "$NODE_MAJOR" >/dev/null; rc=$?
  nvm use "$NODE_MAJOR" >/dev/null
  set -eu
  ((rc == 0)) || die "couldn't install Node.js $NODE_MAJOR with nvm."
fi
node_ok || die "couldn't get Node.js $NODE_MAJOR working."
NODE_BIN="$(command -v node)"
NPM_BIN="$(dirname "$NODE_BIN")/npm"
echo "    Using $NODE_BIN ($(node -v))"

# 3. Packages and build ---------------------------------------------------------------------
say "Installing packages and building (takes a minute the first time)"
cd "$REPO"
if [[ -f package-lock.json ]]; then "$NPM_BIN" ci --no-audit --no-fund --loglevel=error; else "$NPM_BIN" install --no-audit --no-fund --loglevel=error; fi
"$NPM_BIN" run build --silent
chmod +x "$REPO/start-assistant.sh" "$REPO/scripts/uninstall.sh"

# 4. Config, profile and secrets ------------------------------------------------------------
say "Setting up your config folder ($CONFIG_DIR)"
mkdir -p "$CONFIG_DIR" "$DATA_DIR"
chmod 700 "$CONFIG_DIR" "$DATA_DIR"
if [[ -n "$PROFILE" ]]; then
  [[ -f "$PROFILE" ]] || die "profile file not found: $PROFILE"
  "$NODE_BIN" -e 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))' "$PROFILE" || die "profile isn't valid JSON: $PROFILE"
  install -m 600 "$PROFILE" "$CONFIG_DIR/profile.json"
  echo "    Profile imported (it's read when the assistant starts)."
elif [[ ! -f "$CONFIG_DIR/profile.json" ]]; then
  warn "No profile yet. You can add family and occasions in the app (Settings > Occasions)."
fi

# Secrets (API keys) go in the desktop keyring when it works, otherwise a private file.
SECRETS=file
if command -v secret-tool >/dev/null && [[ -n "${DBUS_SESSION_BUS_ADDRESS:-}" ]]; then
  if printf 'probe' | secret-tool store --label="AI Assistant setup check" service "$APP_ID" account setup-probe 2>/dev/null \
     && secret-tool lookup service "$APP_ID" account setup-probe >/dev/null 2>&1; then
    secret-tool clear service "$APP_ID" account setup-probe 2>/dev/null || true
    SECRETS=keyring
  fi
fi
echo "    API keys will be kept in: $([[ $SECRETS == keyring ]] && echo 'your desktop keyring' || echo "a private file in $CONFIG_DIR")"

ENV_FILE="$CONFIG_DIR/env"
{
  echo "# Written by setup.sh. Settings for the background service."
  echo "ASSISTANT_SECRETS=$SECRETS"
  echo "ASSISTANT_NODE=$NODE_BIN"
  grep -E '^ASSISTANT_(PORT|BROWSER)=' "$ENV_FILE" 2>/dev/null || true
} > "$ENV_FILE.tmp"
mv "$ENV_FILE.tmp" "$ENV_FILE"
chmod 600 "$ENV_FILE"

# 5. Background service ---------------------------------------------------------------------
HAS_SYSTEMD=0
if command -v systemctl >/dev/null && systemctl --user show-environment >/dev/null 2>&1; then HAS_SYSTEMD=1; fi
if ((HAS_SYSTEMD)); then
  say "Installing the always-on background service"
  mkdir -p "$UNIT_DIR"
  cat > "$UNIT_DIR/$APP_ID.service" <<EOF
[Unit]
Description=AI Assistant (always-on personal assistant)
After=graphical-session.target network-online.target
Wants=network-online.target

[Service]
Type=simple
EnvironmentFile=$ENV_FILE
WorkingDirectory=$REPO
# Small young-generation heap keeps idle memory low.
ExecStart=$NODE_BIN --max-semi-space-size=1 $REPO/server/dist/main.js
Restart=on-failure
RestartSec=5
Nice=5

[Install]
WantedBy=default.target
EOF
  # Lets the service show pop-ups and open windows on your desktop.
  systemctl --user import-environment DISPLAY WAYLAND_DISPLAY XAUTHORITY DBUS_SESSION_BUS_ADDRESS XDG_RUNTIME_DIR 2>/dev/null || true
  systemctl --user daemon-reload
  systemctl --user enable "$APP_ID.service" >/dev/null 2>&1
  if systemctl --user is-active --quiet "$APP_ID.service"; then systemctl --user restart "$APP_ID.service"; fi
  echo "    Installed. It starts when you log in and restarts itself if it stops."
else
  warn "systemd isn't available here, so start-assistant.sh will start the assistant itself."
fi

# 6. Login item and app launcher ------------------------------------------------------------
say "Adding the login item and app-menu launcher"
mkdir -p "$AUTOSTART_DIR" "$APPS_DIR"
cat > "$AUTOSTART_DIR/$APP_ID.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=AI Assistant
Comment=Opens your assistant when you log in
Exec=$REPO/start-assistant.sh --login
Icon=$REPO/web/static/icon-512.png
X-GNOME-Autostart-enabled=true
X-GNOME-Autostart-Delay=5
NoDisplay=false
EOF
cat > "$APPS_DIR/$APP_ID.desktop" <<EOF
[Desktop Entry]
Type=Application
Name=AI Assistant
Comment=Your personal assistant
Exec=$REPO/start-assistant.sh
Icon=$REPO/web/static/icon-512.png
Terminal=false
Categories=Utility;Office;
StartupWMClass=$APP_ID
EOF
command -v update-desktop-database >/dev/null && update-desktop-database "$APPS_DIR" >/dev/null 2>&1 || true
echo "    Done. Look for \"AI Assistant\" in your app menu."

# 7. Tailscale for the iPhone ---------------------------------------------------------------
# A private network between your own devices: only devices signed in to your Tailscale account can
# reach the app's address, and nothing is opened to the internet. The app's own wizard then turns
# on the private HTTPS address and sets the PIN.
if ((TAILSCALE)); then
  say "Setting up Tailscale (for iPhone access)"
  if ! command -v tailscale >/dev/null; then
    echo "    Installing Tailscale from tailscale.com (your password may be asked)"
    curl -fsSL https://tailscale.com/install.sh | sh >/dev/null || warn "Couldn't install Tailscale. iPhone access needs it; run setup again later."
  fi
  if command -v tailscale >/dev/null; then
    # Lets the app turn its private address on and off without asking for your password.
    sudo tailscale set --operator="$USER" 2>/dev/null || warn "Couldn't let your account manage Tailscale. Run: sudo tailscale set --operator=$USER"
    if tailscale status --json 2>/dev/null | grep -q '"BackendState": *"Running"'; then
      echo "    Signed in as $(tailscale status --json | "$NODE_BIN" -e 'const j=JSON.parse(require("fs").readFileSync(0,"utf8"));console.log(j.User?.[j.Self?.UserID]?.LoginName ?? "your account")')."
    else
      echo "    Sign this computer in to Tailscale. A link appears below: open it, sign in (Google, Apple"
      echo "    or Microsoft all work) and use the same account on your iPhone later."
      tailscale up --timeout=10m || warn "Tailscale sign-in didn't finish. Run setup again, or run: tailscale up"
    fi
    echo "    Next: in the app, open Settings > Connectors > iPhone."
  fi
fi

# Finish ------------------------------------------------------------------------------------
if ((START)); then
  say "Starting the assistant"
  "$REPO/start-assistant.sh"
fi

cat <<EOF

$(printf '\033[1;32m')All set.$(printf '\033[0m')
  Next: in the app, open Settings > Connectors and connect OpenRouter (paste your API key).
  iPhone:               Settings > Connectors > iPhone walks you through it.
  Open it any time:     ./start-assistant.sh   (or "AI Assistant" in the app menu)
  Open in a browser tab: ./start-assistant.sh --browser
  Check the service:    systemctl --user status $APP_ID
  Remove it:            ./scripts/uninstall.sh
EOF
