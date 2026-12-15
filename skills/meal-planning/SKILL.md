---
name: meal-planning
description: Plan the week's dinners as two menus (adults, and kids separately), gently widen picky kids' tastes, and turn the plan into a grocery list. Starts with a one-time food interview. Use for meal plans, dinner ideas, recipes, or "what should we eat".
---

# Meal planning

## First time: the food interview
If memory has no entries with subject "meals" (check with `search_memory` for "meals"),
run the interview in `reference/interview.md` before planning. Ask one or two questions per
message, never the whole list at once. Save every answer with `save_memory`
(subject "meals", "kids meals", or the person's name; importance 0.7).

## Weekly plan (Saturday reminder, or whenever asked)
1. Read memories for "meals", "kids meals", and each family member, plus the last two plans
   (avoid repeating a dinner within two weeks).
2. Draft **adults' dinners** for Sunday to Saturday following `reference/adults.md`.
3. Draft **kids' dinners** following `reference/kids.md`, including at most two "new food"
   nights, marked `is_new: true`.
4. Where a meal works for everyone, say so; one shared meal saves a night of cooking.
5. Show both menus as two short lists (day: meal), ask for swaps, then save each with
   `save_meal_plan` (status "draft"; "approved" once they agree).
6. On approval, build the grocery list with the grocery-list skill
   (its from-meal-plan reference file).
7. Delivery: saving with status "approved" adds the week's dinners to Skylight's Meals when
   Skylight is connected and "Add dinners to Skylight's Meals" is on (one entry per night, with a
   "Kids:" note when the kids eat something different). With "Add missing recipes to Skylight"
   on, any dinner whose name isn't already in Skylight's recipe box gets a recipe written and
   added, and each night links to its recipe; the tool's reply lists the new ones, so tell the
   user. Check busy nights first with
   `view_calendar` and suggest quick meals for them. Email arrives with the Google connector.

## After the week
- Ask how the new foods went. Save results: "Kids liked teriyaki chicken bites" (subject
  "kids meals") or "Kids refused quinoa" so the next plan learns.

See `gotchas.md`.
