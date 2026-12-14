# Feature guide

## Top bar
Tabs on the left; on the right: the bell (reminders waiting for an answer), the theme switch
(light, dark, system), and **Open desktop app** (opens the app in its own window).

## Chat (home)
- Type and press Enter (Shift+Enter for a new line).
- Reminders appear as cards above the message box: **Answer** puts the question into the chat,
  **Snooze** asks again later (Settings > Notifications sets how long), **Done**, **Dismiss**.
- When the assistant remembers something, a "Saved to memory" chip appears with **Undo**.
- **New chat** starts fresh. Old chats are summarized into memory automatically.

## Today
Dashboard: reminders, the grocery list, this week's meals, the next occasions with countdowns.

## Plans
One card per birthday, anniversary and holiday with days left, plan status, notes and a
checklist. Click a card to edit it, or ask in chat ("let's plan Sweetest Day").

## Meals
This week's dinners for the adults and the kids. Ask in chat to plan or change meals.

## Lists
The grocery list: add items, check them off, clear checked items. With Skylight connected, it syncs both ways with your Skylight list. Opening this tab or adding an item pulls the latest from Skylight. If Skylight is unreachable, a "sync paused" notice shows and the list keeps working.

## Calendar
Shows the next two weeks of your Skylight calendar (read-only) and upcoming birthdays and holidays. Google Calendar comes later.

## Memory
Everything the assistant remembers. Search, pin (always used), edit, or delete. The log shows
what was saved and when.

## Skills
What the assistant knows how to do, and the files behind each skill.

## Agents
The coding team (coming in a later update).

## Settings
Every option, grouped: General, Appearance, Notifications, People and dates, Meals and
groceries, Models and spending, Memory, Backups, Coding agents, plus **Connectors**.

## Starting and stopping
- It starts at login and opens its window. To open it again: run `./start-assistant.sh`
  or click "AI Assistant" in the app menu.
- To stop it: `systemctl --user stop ai-assistant`.
