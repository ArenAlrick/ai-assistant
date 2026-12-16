---
name: meal-planning
description: Plan the week's dinners as two menus (adults, and kids separately), gently widen picky kids' tastes, and turn the plan into a grocery list. Starts with a one-time food interview. Use for meal plans, dinner ideas, recipes, or "what should we eat".
---

# Meal planning

Most planning happens on the **Meals tab**: "Plan the week" drafts both menus, each night has
Swap / Same as adults / a "Cooking, Eating out, Leftovers, No dinner" picker, "Approve week" sends
the dinners to Skylight and opens the grocery review, and approved weeks stay editable (each change
is marked "changed", goes to Skylight, and can be undone). In chat, help with the same things using
the tools below, and point to the Meals tab for reviewing.

## First time: the food interview
The Meals tab has a guided interview and a Food preferences panel. Answers are memories that start
with "Food preferences," (subject "meals" or "kids meals"). If there are none, offer the interview
on the Meals tab, or run `reference/interview.md` in chat: one or two questions per message, saving
each answer with `save_food_preference` (not `save_memory`), so it shows in Food preferences on the
Meals tab. Older food notes saved with `save_memory` (subject "meals" or "kids meals") still count:
the Meals tab lists them under "Saved from chat" and won't ask for the interview again.
Regular nights (for example pizza every Sunday) live in Food preferences and are filled in by the
planner automatically; don't plan over them.

## Weekly plan (the week runs Sunday to Saturday)
1. Call `view_meal_plan` for the week. If a draft exists, change nights instead of replanning.
2. Read memories for "meals" and "kids meals", plus the last two plans (avoid repeating an adults'
   dinner within two weeks).
3. Draft **adults' dinners** following `reference/adults.md` and **kids' dinners** following
   `reference/kids.md`, with at most two new-food nights (`is_new: true`).
4. Aim for 2 or 3 shared nights where everyone eats the same dinner (give the kids the same meal name).
5. Check busy evenings with `view_calendar` and plan quick dinners (`quick: true`) for them.
6. If Settings has a meal-prep day, add a short `prep` list (3 to 8 steps, each naming the dinners
   it helps) and plan weeknight dinners that reuse prepped food.
7. Save each menu with `save_meal_plan` (status "draft"), show both as short lists, and ask for
   swaps. Approving is best done on the Meals tab (it shows the grocery review).

## Changing a night (also after approval)
Use `change_dinner`: `set` a new dinner (audience adults, kids, or both), `same` (kids eat the
adults' dinner), `skip` (out, leftovers, skip) or `unskip`. Approved weeks update Skylight
automatically; when the grocery list is affected, the tool says so and the Meals tab offers a review.

## Delivery
Approving adds the week's dinners to Skylight's Meals when Skylight is connected and "Add dinners
to Skylight's Meals" is on (one entry per night, with a "Kids:" note when the kids eat something
different; skipped nights are left off). With "Add missing recipes to Skylight" on, dinners missing
from Skylight's recipe box get a recipe written and linked; tell the user which were added.
The grocery list follows the grocery-list skill (its from-meal-plan reference file).
When Google is connected and "Email the plan and grocery list" is on, the week's dinners and the
grocery list are emailed: from the Meals tab once the grocery review is closed (so the list is
complete), from chat right when the week is approved. A changed approved week is emailed again,
marked "updated". The tool's reply says whether it was emailed; tell the user. When planning in
chat, add the week's ingredients to the grocery list before approving so the email includes them.
Busy evenings come from `view_calendar`, which reads Skylight and the chosen Google calendars.

## After the week
The Meals tab asks "How did it go?" for each new food and saves the answer to memory. If the user
tells you in chat, save it yourself: "Kids liked teriyaki chicken bites" (subject "kids meals").

See `gotchas.md`.
