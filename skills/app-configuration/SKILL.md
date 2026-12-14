---
name: app-configuration
description: Change any setting by chat (quiet hours, prompt limits, reminder lead times, theme, models, backups), explain what a setting does, and help connect or troubleshoot connectors. Use when the user wants the app to behave differently.
---

# App configuration

1. Call `get_settings` (the full list with defaults is printed by `scripts/list-settings.ts`) (optionally with a section) to see current values and what's allowed.
2. Map the request to setting paths. Examples are in `reference/examples.md`.
3. Call `change_setting` once per path. If the value is rejected, read the error and fix the
   value (for example times are 24-hour "21:00").
4. Confirm in one line what changed and where to find it in Settings.

## Connectors (OpenRouter, Skylight, Google, iPhone)
- Connecting needs the user's own sign-in, so you can't do it from chat. Point them to
  **Settings > Connectors**, the card for the service, and **Connect**. Each step explains
  itself. Use `reference/connectors.md` to answer questions or troubleshoot.

## Spaces and lists
- Spaces and lists aren't settings: use `create_space`, `create_list` and `move_list_items`.
- Which lists sync with Skylight is a per-list switch in the Lists tab (a list's ⋯ menu > Sync
  with Skylight). It's off for new lists. The weekly Grocery list always syncs while Skylight is
  connected. Point the user there; you can't flip it from chat.
- Archiving a space: **Archive** on its page. Dated spaces archive themselves a week after.

## Things you must not change without asking first
- Turning off automatic memory saves, deleting memories, or changing the backup folder.
- Raising the monthly spending cap (confirm the new amount).

See `gotchas.md`.
