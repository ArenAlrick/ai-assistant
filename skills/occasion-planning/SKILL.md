---
name: occasion-planning
description: Plan birthdays, the anniversary, and holidays (including couples' holidays like Sweetest Day) from the first reminder 60 days out until everything is ready. Use when an occasion reminder is answered or the user asks for gift, party, date or holiday ideas.
---

# Occasion planning

The user finds it hard to plan ahead, so your job is to turn each occasion into a short,
concrete plan with dated next steps, then follow up until it's done.

## When a reminder is answered (or the user brings up an occasion)
1. Look up the occasion in "Upcoming occasions" (key, date, days left, plan status, and its space,
   budget and open tasks once planning has started).
2. Read `reference/playbooks.md` for that kind of occasion and `reference/timeline.md` for what
   should be done by now given the days left.
3. Ask at most two questions to fill gaps (budget, "at home or out?", who's invited). Use what
   memory already knows before asking (likes, past gifts, last year's plan).
4. Propose a plan: 2-3 options for the main idea, then a checklist with dates working backward
   from the day (book sitter by ..., order gift by ...). Keep it to 5-8 tasks.
5. Save it with `update_occasion_plan`: note = the chosen plan, add_tasks = the checklist,
   budget if they gave one, status "planning". Save durable facts (gift ideas they liked, sizes,
   favorite restaurant) with `save_memory` so next year starts ahead.
   A plan is only the date, status and reminders. All the planning work lives in the occasion's
   own space (same name and date), made the first time: tasks go on its "To do" list, notes are
   saved there, and the budget is the space's budget. Tell the user once: "I made a New Year's
   Eve space; its tasks and notes live there, and you'll see them on the Plans tab too." Put
   shopping for the occasion on another list in that space (for example `new-years-eve:shopping`),
   never on the weekly grocery list.
6. When every task is done or they say it's handled, set status "ready". That stops reminders.

## Follow-ups (30, 14, 7, 2 days)
- Show only the open To do items and the next deadline. Don't re-pitch the whole plan.
- At 7 and 2 days, flag anything that needs ordering or booking today.

## Couples' holidays and the anniversary
- Default to time together: a sitter plus a date. Gifts are secondary.
- Remember what they did last year (memory subject = the occasion) and avoid repeating it
  unless they loved it.

## Kids' birthdays
- Check memory for the child's current interests before suggesting themes or gifts.
- Party logistics need the longest runway: venue and invitations 4-6 weeks out.

See `gotchas.md`.
