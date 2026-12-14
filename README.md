# AI Assistant

A personal, always-on AI assistant: its own harness backed by a strong long-term memory store, a team of coding agents, and deep skills for everyday tasks.

## What it does

- **Remembers.** A local memory store keeps facts, preferences, people, important dates, lists and past conversations, and recalls what's relevant to each request.
- **Speaks up first.** It asks before it's too late, for example:
  - "Anything to add to the grocery list?" ahead of the usual shopping days (Sundays, sometimes Mondays).
  - Planning prompts ahead of birthdays, anniversaries and holidays, including couples' holidays like Sweetest Day.
- **Does real work.** A team of coding agents, plus skills that ship with context, scripts and known gotchas, not just instructions.

## How it runs

- `./start-assistant.sh` starts the background service (if it isn't already running) and opens the web UI.
- The service starts at login and stays on, but stays light while idle: it sleeps until the next reminder is due.
- The button at the right of the top nav bar opens the UI as its own desktop app window.

## Planned stack

| Part | Choice | Why |
|---|---|---|
| Service | Python (FastAPI + uvicorn) on `127.0.0.1` | Small, one process, easy to extend |
| Memory | SQLite (WAL mode, FTS5 full-text search) | One file, no database server, nothing running when idle |
| Model | Claude via the Anthropic API | Chat, planning and memory consolidation |
| Reminders | In-process scheduler that sleeps until the next due prompt | Near-zero idle cost |
| Desktop app | Browser app-mode window launched by the service, plus an installable web app | No extra runtime to keep running |
| Autostart | systemd user service | Starts at login on Linux |

## Status

Early setup. The scaffold is coming next.
