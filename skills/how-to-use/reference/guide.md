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
Until it's finished, a **Get to know me** card shows interview progress with a Continue button
(**Hide** moves it to the Memory tab only).

## Plans
Every birthday, anniversary, holiday and plan you added, soonest first, with days left and the
plan status. A plan is the date, the countdown, the status and the reminders. The planning work
(a To do list, other lists, notes and a budget) lives in the occasion's own space (see Spaces),
made the first time you press **Start planning**, add a task, or plan in chat. The open plan shows
that space's lists, notes and budget so you can edit them right there; **Chat about this** opens
the space's chat. Next year's plan offers to copy last year's To do list. Removing a plan you
added archives its space.

## Meals
The week's dinners, Sunday to Saturday: adults in one column, kids in the other, and shared
dinners across both. **Plan the week** drafts both menus (regular nights like Sunday pizza are
filled in, busy evenings get ⚡ quick dinners, and there's a prep list for the meal-prep day).
Each night has **Swap** (three ideas, or type your own), **Same as adults** for the kids, and a
picker for **Eating out**, **Leftovers** or **No dinner**. **Approve week** adds the dinners to
Skylight's Meals and opens the grocery review: ingredients added up across meals, pantry basics
left off, untick what you have. Approved weeks stay editable: a change is saved at once, marked
"changed", sent to Skylight, and can be undone; if it affects the grocery list, a banner offers a
review. **Food preferences** holds the interview answers and regular nights. New foods get a
"How did it go?" card the next week. With Google connected, the week's
dinners and the grocery list are emailed to your Gmail once the grocery review is done (or right
away if there's nothing to review), again marked "updated" if an approved week changes, and the
grocery list is emailed on shopping day.

## Lists
Every list, grouped by space. Each card: check items off, **+ Add item**, **✕** to remove (with
Undo), and "checked off" to see or clear finished items. **+ New list** asks for a name and a
space. The weekly **Grocery** list (in Home) syncs both ways with Skylight; opening this tab or
adding an item pulls the latest. Other lists stay in the app unless you open their **⋯** menu and
switch on **Sync with Skylight**, which makes a Skylight list with the same name. The ⋯ menu also
has **Rename** and **Delete list**. If Skylight is unreachable, a "sync paused" notice shows and
the lists keep working.

## Spaces
A space keeps one thing together, like New Year's Eve, a trip or a kitchen remodel: its own chat,
lists and notes, like a project. Spaces are in the sidebar under **Spaces**.
- **+** next to Spaces makes one: name, color, optional date, description.
- A space's page has tabs: **Overview** (its chat and lists side by side, plus notes),
  **Chat**, **Lists** and **Notes** (what the assistant saved in this space; add, edit or delete).
- The space's chat only sees that space plus your general memory, so it stays on topic.
- In the main Chat, things that clearly belong to a space go there, and the assistant says
  where it put them. If it isn't sure, it asks. "Move the champagne to New Year's Eve" moves items
  between lists.
- **Edit space** changes the name, color, date or description. **Archive** hides it. Spaces with
  a date archive themselves a week after it. **All spaces** in the sidebar shows archived ones
  (searchable) with **Restore**.
- Home is the everyday space. It holds the weekly Grocery list and can't be archived.

## Calendar
Shows the next two weeks of your Skylight calendar (read-only) and upcoming birthdays and holidays. Google Calendar comes later.

## Memory
Everything the assistant remembers. Search, pin (always used), edit, or delete. The log shows
what was saved and when. **Lock** makes a memory private (🔒): the AI only sees it when you ask
about that topic. Money and health memories are locked automatically.
At the top, **Get to know me** is the onboarding interview: You, Family, Work, Hobbies and
interests, Goals, Home and car (each **Start** opens a chat), plus Money and an optional Health
part, which are private forms saved on the computer and never asked in chat. Each part can be
skipped or redone. Every six months a reminder asks what's changed (the about-you skill).

## Skills
What the assistant knows how to do, and the files behind each skill.

## Agents
The coding team. Press **New job**, pick a project (or "A new project…"), and describe what you
want. A Lead plans it, a Coder writes it, a Tester runs the checks and a Reviewer looks it over,
in a separate copy so your own files never change. Questions from the team show up here (and as
a pop-up). When it's ready you see a plain summary and choose **Approve push**, **Ask for
changes**, **Keep it on this computer** or **Discard**; after pushing, **Open pull request**.
You can also just ask in chat: "have the coding team add dark mode to my recipe app".
Connect GitHub in Settings > Connectors first so pushes work.

## Settings
Every option, grouped: General, Appearance, Notifications, People and dates, Meals and
groceries, Calendar reminders, Models and spending, Privacy, Memory, Backups, Coding agents, plus
**Connectors** (OpenRouter, Skylight, Google). Google's card has **Change calendars** to pick
which Google calendars the app reads.
**Privacy** has "Only use AI providers that keep nothing" (on: requests go only to providers with
zero data retention that don't train on them), "Block passwords, card and account numbers" (on),
a check that each model is offered that way (with a suggested model if not), and a list of what
leaves the computer. Network backups ask for an encryption passphrase in their setup wizard.

## Starting and stopping
- It starts at login and opens its window. To open it again: run `./start-assistant.sh`
  or click "AI Assistant" in the app menu.
- To stop it: `systemctl --user stop ai-assistant`.
