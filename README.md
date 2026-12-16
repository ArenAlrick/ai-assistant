# AI Assistant

A personal, always-on AI assistant: its own harness backed by a strong long-term memory store, a team of coding agents, and deep skills for everyday tasks.

## What it does

- **Remembers.** A local memory store keeps facts, preferences, people, important dates, lists and past conversations, and recalls what's relevant to each request.
- **Speaks up first.** It asks before it's too late, for example:
  - "Anything to add to the grocery list?" ahead of the usual shopping days (Sundays, sometimes Mondays).
  - Planning prompts ahead of birthdays, anniversaries and holidays, including couples' holidays like Sweetest Day.
- **Does real work.** A team of coding agents, plus skills that ship with context, scripts and known gotchas, not just instructions.

## Roadmap

See [ROADMAP.md](ROADMAP.md) for what's built and what's coming next, in order.

## Install

Download the installer for your computer from the [Releases page](https://github.com/ArenAlrick/ai-assistant/releases/latest) and open it:

| Computer | File | First time |
|---|---|---|
| Windows 10 or 11 | `AI-Assistant-<version>-win-x64.exe` | Windows warns about an unknown developer: choose **More info**, then **Run anyway**. |
| Mac | `AI-Assistant-<version>-mac-universal.dmg` | Drag the app to Applications. The first time, right-click it and choose **Open** (or **System Settings > Privacy & Security > Open Anyway**). |
| Linux (Zorin, Ubuntu, Debian) | `AI-Assistant-<version>-linux-amd64.deb` | Double-click it to install with Software, or run `sudo apt install ./AI-Assistant-*.deb`. |

A welcome wizard asks for your name, time zone and an [OpenRouter](https://openrouter.ai) key, then offers the Get to know me interview. The installers aren't code-signed yet, which is why Windows and Mac warn once.

**Updates** come by themselves: the app checks at startup and every 6 hours, downloads quietly and asks "Update ready, restart now?". Choose Later and it installs the next time the app restarts. On a Mac, updates are downloaded by hand for now (Settings > About shows a link) until the app is signed. GitHub builds a new version every time a pull request merges ([release.yml](.github/workflows/release.yml)).

**Coming from the older Linux setup (`./setup.sh`)?** Install the .deb and open it. It uses the same data folders, so memories, lists, settings and sign-ins carry over, and the first time it opens it turns off the old background service and replaces its app-menu entry and login item.

Your personal details (family, dates, email) never go in this repo. They live in your own config and data folders (`~/.config/ai-assistant` and `~/.local/share/ai-assistant` on Linux, `%APPDATA%\ai-assistant` and `%LOCALAPPDATA%\ai-assistant` on Windows, `~/Library/Application Support/ai-assistant` on a Mac). Passwords and API keys go in the system's protected storage: the keyring on Linux, and on Windows and Mac encrypted with the system's own protection.

### On Windows and Mac

- **Coding team:** needs [Git](https://git-scm.com/downloads) (on Windows, Git for Windows, whose Git Bash runs the team's commands) and the [GitHub CLI](https://cli.github.com) for pushes. There's no sandbox like Linux's bubblewrap, so any command that names a file outside the project asks you first.
- **Network backups:** SMB and SFTP (NFS is Linux only).
- **Phone:** the Phone connector's wizard has a Download Tailscale button; install it, sign in, and carry on.

## Use it from your phone (iPhone or Android)

Install [Tailscale](https://tailscale.com), a free private network between your own devices, and sign the computer in (the wizard below links to it). Each person who installs the app uses their own Tailscale account, so nobody's phone can see anyone else's assistant. Then open **Settings > Connectors > Phone** on the computer: it asks iPhone or Android, turns on the app's private HTTPS address, sets a 6-digit PIN, and shows a QR code to scan with the phone (which needs the Tailscale app, signed in to the same account). On an iPhone, add the app to the Home Screen from Safari's Share menu; on Android, tap **Install** on the banner in Chrome (or Chrome's ⋮ menu > Install app). Then turn on notifications from the banner in the installed app.

- Only devices on your Tailscale account can reach the app; nothing is opened to the internet.
- A phone stays signed in for 90 days. Five wrong PINs lock sign-in for 15 minutes. The computer never asks for the PIN.
- Reminders go to the phone as notifications (iPhone: iOS 16.4+, Home Screen app only; Android: the app installed from Chrome), with the same quiet hours and daily limit. On iPhone the icon shows how many are waiting. Reminders are sent at high priority so a sleeping Android phone shows them right away.
- Connectors, the PIN and backups can only be changed on the computer. Signed-in phones are listed under the Phone connector, each with Sign out.

## How it runs

- The app runs the assistant's service in the background and shows it in its own window. Closing the window keeps it running with an icon by the clock (so reminders still come); **Quit** is in that icon's menu.
- It starts at login with the window hidden. Change that in **Settings > General**.
- Opening it again (app menu, Start menu, Dock) brings the open window forward instead of opening a second one.
- While idle it sleeps until the next reminder is due.
- Backs up every night to `~/AssistantBackups`, and to a NAS or another computer (SMB or SFTP, and NFS on Linux) if you set one up in **Settings > Backups**. Restore from there too.
- Remove it like any other app (Windows: Settings > Apps; Mac: drag it to the Trash; Linux: `sudo apt remove ai-assistant`). Your data stays in its folders.

## Stack

| Part | Choice | Why |
|---|---|---|
| Service | TypeScript on Node.js 24 (`node:http`, no framework), bound to `127.0.0.1` | One small process on Linux, Windows and Mac |
| Memory | SQLite built into Node (WAL, FTS5 full-text search) | One file, no database server, nothing running when idle |
| UI | SvelteKit (static build), served by the service | Fast, installable as a web app, same UI on desktop and phone |
| Models | Any model through OpenRouter, with a monthly spending cap | Pick per task: chat, planning, coding, memory |
| Reminders | In-process scheduler that sleeps until the next due prompt | Near-zero idle cost, quiet hours and a daily limit |
| Desktop app | Electron (`desktop/`): runs the service in a background process with the Node.js built into Electron, plus the window, tray icon, pop-ups, login item and updates (electron-updater from GitHub Releases) | The service is already Node, so one program holds everything on all three systems |
| Installers | electron-builder on GitHub Actions: .deb, Windows NSIS .exe, Mac .dmg | Built and published on every merge |
| Skills | `skills/<name>/SKILL.md` plus reference files, scripts and gotchas | The assistant reads them when a task needs them |
| Coding agents | Lead, Coder, Tester and Reviewer model loops; one git worktree and branch per job; commands in a bubblewrap sandbox; pushes and pull requests through the GitHub CLI after you approve | Your own copy is never touched and nothing leaves the computer without your OK |

## For developers

```bash
npm test             # service tests
npm run check        # type checks (service and web)
npm run dev          # service with auto-reload (TypeScript runs directly)
npm run dev -w web   # UI dev server, proxies /api to the service
npm run validate-skills

cd desktop && npm install   # Electron and the installer builder (kept out of the root install)
npm start                   # build everything and open the desktop app
npm run dist                # build an installer for this computer into desktop/dist
```

The older Linux scripts still work for development: `./setup.sh` installs a systemd service and a Brave app window, and `./start-assistant.sh` opens it. Don't run them on a computer that has the desktop app; both use the same port.
