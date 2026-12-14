# Roadmap

What's built, what's next, and in what order. This is the single list of features for the app.

**To add or change a feature,** just ask in chat, for example "add a feature: remind me to change the furnace filter" or "move iPhone access ahead of Google". Claude adds it here in the next pull request. New ideas go under **Ideas** until you give them a place in **Up next**.

Status: ✅ done · 🔨 in progress · ⏭️ up next · 💡 idea

## Up next (in order)

| # | Feature | Status | What it includes |
|---|---|---|---|
| 1 | Desktop check on Zorin | ⏭️ | Confirm the background service, pop-up notifications, login item and Brave app window on the real desktop. Fix anything that's off. |
| 2 | Skylight connector | ⏭️ | Connect wizard (email and password, pick the frame). Two-way grocery list sync with the Skylight list. Weekly meal plans added to the Skylight calendar. Uses Skylight's unofficial API. |
| 3 | Google connector | ⏭️ | Sign in with Google. Read Google Calendar into the Calendar tab and reminders. Send meal plans and grocery lists to your own Gmail when email is turned on. |
| 4 | Calendar tab | ⏭️ | One view of Google Calendar, Skylight and upcoming occasions. Depends on 2 and 3. |
| 5 | iPhone access | ⏭️ | Reach the app from your iPhone through Tailscale, with a PIN sign-in. Add to Home Screen. Push notifications for reminders. |
| 6 | Meal planning, end to end | ⏭️ | Weekly planning flow on the Meals tab: adult and kids' plans, the preferences interview, swaps, and a merged grocery list sent to Skylight. |
| 7 | Coding agents | ⏭️ | A team of agents on the Agents tab that work in any language, using your local git and GitHub sign-in. They ask before every push and pull request. |
| 8 | Backups to a network location | ⏭️ | Choose any network folder (SMB, NFS, SFTP) for backups, with a test button and restore from backup. |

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
| This roadmap | this PR |
