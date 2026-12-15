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

## Install (Linux)

```bash
git clone https://github.com/ArenAlrick/ai-assistant.git
cd ai-assistant
./setup.sh                      # or: ./setup.sh --profile ~/my-profile.json
```

`setup.sh` installs everything a fresh machine needs: system tools (pop-ups, keyring), Node.js 24 via nvm, packages, the web app build, an always-on background service, a login item and an app-menu launcher. Run it again any time to update. Then open **Settings > Connectors** in the app and connect OpenRouter.

Your personal details (family, dates, email) never go in this repo. They live in `~/.config/ai-assistant/` (profile and settings) and `~/.local/share/ai-assistant/` (the database). API keys go in the desktop keyring.

## How it runs

- `./start-assistant.sh` starts the background service if it isn't running and opens the app window. `--browser` opens a normal tab, `--no-open` just starts it.
- At login, the service starts on its own and the window opens (you can turn that off in Settings).
- The button at the right of the top nav bar opens the UI as its own desktop app window.
- While idle it sleeps until the next reminder is due and uses about 65 MB of memory.
- Remove it with `./scripts/uninstall.sh` (your data is kept unless you add `--delete-data`).

## Stack

| Part | Choice | Why |
|---|---|---|
| Service | TypeScript on Node.js 24 (`node:http`, no framework), bound to `127.0.0.1` | One small process; runs on Linux, Mac and Windows later |
| Memory | SQLite built into Node (WAL, FTS5 full-text search) | One file, no database server, nothing running when idle |
| UI | SvelteKit (static build), served by the service | Fast, installable as a web app, same UI on desktop and phone |
| Models | Any model through OpenRouter, with a monthly spending cap | Pick per task: chat, planning, coding, memory |
| Reminders | In-process scheduler that sleeps until the next due prompt | Near-zero idle cost, quiet hours and a daily limit |
| Desktop window | Brave (or another Chromium browser) in app mode | No extra runtime; a Tauri app can come later |
| Autostart | systemd user service plus a login item | Starts at login on Linux |
| Skills | `skills/<name>/SKILL.md` plus reference files, scripts and gotchas | The assistant reads them when a task needs them |
| Coding agents | Lead, Coder, Tester and Reviewer model loops; one git worktree and branch per job; commands in a bubblewrap sandbox; pushes and pull requests through the GitHub CLI after you approve | Your own copy is never touched and nothing leaves the computer without your OK |

## For developers

```bash
npm test             # service tests
npm run check        # type checks (service and web)
npm run dev          # service with auto-reload (TypeScript runs directly)
npm run dev -w web   # UI dev server, proxies /api to the service
npm run validate-skills
```
