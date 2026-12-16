# Roadmap

What's built, what's next, and in what order. This is the single list of features for the app.

**To add or change a feature,** just ask in chat, for example "add a feature: remind me to change the furnace filter" or "move iPhone access ahead of Google". Claude adds it here in the next pull request. New ideas go under **Ideas** until you give them a place in **Up next**.

Status: ✅ done · 🔨 in progress · ⏭️ up next · 💡 idea

## Up next (in order)

| # | Feature | Status | What it includes |
|---|---|---|---|
| 21 | Get to know me, and privacy | 🔨 | An onboarding interview that fills memory with a picture of you and your family: You, Family, Work, Hobbies and interests, Goals, and Home and car happen in chat, one part at a time (skip or redo any); Money and an optional Health part are private forms saved on this computer and never asked in chat. A progress card on the Memory tab and on Today (hideable), and a six-month "anything changed?" check-in. Privacy: memories can be private (🔒, Lock/Unlock on the Memory tab); money and health ones are private automatically and only go to the AI when you ask about that topic, never to emails, Skylight, the coding team or chat summaries. Every AI request asks for providers that keep nothing (zero data retention, no training), with a check in Settings > Privacy that suggests a model if yours isn't offered that way. Passwords, Social Security, card and account numbers are never saved and are taken out before anything is sent. Network backups are encrypted with a passphrase you choose. |

## Later

| # | Feature | Status | What it includes |
|---|---|---|---|
| 9 | Second user | 💡 | Separate profiles, memories and reminders for another family member, with shared lists. |
| 10 | Voice | 💡 | Talk to the assistant and hear replies, on desktop and iPhone. |
| 11 | Native desktop app | 💡 | Package as a Tauri app instead of a Brave app window. |
| 12 | Mac and Windows | 💡 | Setup and start scripts for macOS and Windows. |

## Ideas

Ideas waiting for a spot in the order. Ask in chat to add one or to move one up.

_None yet._

## Done

| Feature | Pull request |
|---|---|
| Core app: always-on service, memory, reminders for birthdays, anniversary and holidays, grocery list, chat with tools through OpenRouter, Settings, Connectors screen (OpenRouter), six skills, setup and start scripts | [#1](https://github.com/ArenAlrick/ai-assistant/pull/1) |
| Collapsible left sidebar | [#2](https://github.com/ArenAlrick/ai-assistant/pull/2) |
| This roadmap | [#3](https://github.com/ArenAlrick/ai-assistant/pull/3) |
| 1. Desktop check on Zorin: service, pop-ups, login item and app menu all work | (no code changes) |
| 2. Skylight connector: sign-in wizard with emailed code, two-way grocery sync (pulls when Lists opens or an item is added), approved dinners to Skylight's Meals with a "Kids:" note, Skylight events on the Calendar tab | [#4](https://github.com/ArenAlrick/ai-assistant/pull/4) |
| 13. Spaces: project-like areas (a party, a trip, a remodel) with their own chat, lists and notes; more than one list per space; the Lists tab grouped by space; chat files things into the right space and says so; planning an occasion makes its space; dated spaces archive a week after; per-list Skylight switch (off by default) | [#5](https://github.com/ArenAlrick/ai-assistant/pull/5) |
| 14. Recipes in Skylight: when the week's dinners go to Skylight, any dinner (adults' or kids') that Skylight's recipe box doesn't have gets a recipe written by the assistant (ingredients for 4, steps, prep and cook time); dinners link to their recipes; the approval message lists what was added; on/off in Settings | [#7](https://github.com/ArenAlrick/ai-assistant/pull/7) |
| 15. Lists tab redesign: a list picker on the left (grouped by space, with open counts and a search that finds lists and items) and the chosen list open on the right, in two columns when there's room; remembers the last list; on a phone, pick a list then go back | [#8](https://github.com/ArenAlrick/ai-assistant/pull/8) |
| 16. One window at a time: opening the app (app menu, login, or the sidebar's "Open desktop app" button) brings the window that's already open to the front, moving it to your current workspace and un-minimizing it, instead of opening a second one. If the desktop can't raise windows, a pop-up says it's already open and the window's title flashes. | [#9](https://github.com/ArenAlrick/ai-assistant/pull/9) |
| 8. Backups to a network location: backups stay in a folder on this computer by default. A setup wizard in Settings > Backups adds a network folder (SMB, NFS or SFTP) that gets a copy every night, keeping 14 nightly, 8 weekly and 12 monthly copies. Test button, restore from any backup (a copy of the current state is saved first), a "restore from a backup?" card on a fresh install, and an alert if a backup fails or the network folder hasn't had one in 3 days. | [#10](https://github.com/ArenAlrick/ai-assistant/pull/10) |
| 6. Meal planning, end to end: plan on Sundays for 7 nights on the Meals tab: adults' and kids' menus side by side with 2 or 3 shared dinners, regular nights (Sunday pizza), quick dinners on busy evenings, and a Sunday prep list. Swap any night (3 ideas or type your own), "Same as adults" for the kids, and mark nights as eating out or leftovers. Approving sends dinners to Skylight and opens a grocery review (merged amounts, pantry basics left off). Approved weeks stay editable: changes are marked, go to Skylight, can be undone, and offer grocery adds and removals. Food preferences panel with a guided interview, and "How did it go?" for new foods. | [#11](https://github.com/ArenAlrick/ai-assistant/pull/11) |
| 3. Google connector: sign in with Google, Google Calendar in the chat and reminders, meal plans and grocery lists emailed to your own Gmail | [#12](https://github.com/ArenAlrick/ai-assistant/pull/12) |
| 4. Calendar tab: Google events: Google Calendar events next to the Skylight events, each with a dot in its calendar's color and the calendar's name. An event on both calendars shows once. Google and Skylight on/off chips (remembered). "Show 2 more weeks" button. Click an event for its details and an "Open in Google Calendar" link. View only. Builds on 3. | [#14](https://github.com/ArenAlrick/ai-assistant/pull/14) |
| 5. iPhone access: Reach the app from your iPhone through Tailscale (private to your devices), with a 6-digit PIN sign-in that lasts 90 days. Guided setup with a QR code in Settings > Connectors > iPhone, and a list of signed-in phones to sign out. Add to Home Screen. Reminders as iPhone notifications with a count on the icon. Connectors, the PIN and backups stay on the computer. | [#13](https://github.com/ArenAlrick/ai-assistant/pull/13) |
| 7. Coding agents: A team of agents on the Agents tab that work in any language, using your local git and GitHub sign-in. They ask before every push and pull request. | [#15](https://github.com/ArenAlrick/ai-assistant/pull/15) |
| 17. Easier-to-see chat box: The message box at the bottom of Chat always stays on screen on the iPhone (it was being pushed below the bottom, for example by the notifications banner). It's bigger and stands out: a raised box with a teal edge that glows while you type, a round send button inside it, and larger text. On a computer the cursor is already in the box when Chat opens. | [#16](https://github.com/ArenAlrick/ai-assistant/pull/16) |
| 18. Plans tab redesign: Plans laid out like Lists: a picker on the left with every plan in date order (a status dot, days left in red inside 2 weeks, skipped ones faded) and a search that also finds notes and tasks; the chosen plan open on the right with its checklist, notes and budget editable in place; remembers the last plan; on a phone, pick a plan then go back. A + New plan button adds a plan with a name and a date, every year or just once (a one-time plan goes away after its date); plans you added can be removed. | [#17](https://github.com/ArenAlrick/ai-assistant/pull/17) |
| 19. Food interview remembers it's done: The "Start with the food interview" banner on the Meals tab goes away once food preferences exist anywhere, including answers given in chat. Food notes saved in chat show in the Food preferences panel under "Saved from chat". The banner also gets an "I've done this" button. When the assistant runs the interview in chat, answers go straight into the Food preferences panel. | [#18](https://github.com/ArenAlrick/ai-assistant/pull/18) |
| 20. Plan work lives in Spaces: Plans become the timeline and reminders only: the date, countdown, status and 60-day reminders. All the planning work for an occasion lives in its space, made the first time you press Start planning, add a task, or plan in chat: a "To do" list, any other lists, notes, and a new Budget field on spaces. The open plan shows the space's lists, notes and budget, editable in place, with a "Chat about this" button. Existing plan checklists become a "To do" list (checked items stay checked), notes become a "Plan notes" note, and budgets move to the space; nothing is deleted. Next year's plan offers to copy last year's To do list, unchecked. Removing a plan you added archives its space. | [#19](https://github.com/ArenAlrick/ai-assistant/pull/19) |
