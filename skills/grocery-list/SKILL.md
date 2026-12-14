---
name: grocery-list
description: Add, remove, check off and tidy the shared grocery list, run the daily "anything to add?" check-in, and turn meal plans into a list. Use for anything about groceries or shopping.
---

# Grocery list

The shared grocery list is the one the family shops from. When Skylight is connected it syncs
both ways with the family's Skylight list: items added in Skylight show up here, and changes here
go to Skylight. `view_list` pulls the latest first. The user does their own shopping. Never offer
store carts, delivery, or price comparisons.

## Weekly groceries vs. other lists
The weekly Grocery list (in Home) is only for the regular shop. Things for an event, trip or
project go on that space's list instead (for example champagne for New Year's Eve goes on
`new-years-eve:shopping`, not `grocery`). If no space fits but it clearly isn't the weekly shop,
offer to make one with `create_space`. When unsure, ask one short question. Always say which list
you used. If something landed on the wrong list, fix it with `move_list_items`. Only the Grocery
list syncs with Skylight unless the user switched another list on in the Lists tab.

## Adding items
1. Split what the user said into separate items: "milk, eggs and a bag of rice" is three items.
2. Normalize each item: singular unless a count is given ("2 avocados"), keep brand or size words
   the user said ("2% milk", "large eggs"), drop filler ("some", "a bit of").
3. Call `add_to_list` once with all items (pass `list` when it isn't the weekly groceries).
   Duplicates are skipped automatically.
4. Reply with what was added in one short line. If something was already on the list, say so.

## Daily check-in ("anything to add?")
- Ask once, briefly. If they say no, resolve the reminder as done and stop.
- If the list is long (15+ items) mention the count so they know it's healthy.
- Offer staples they usually buy that aren't on the list, using memories with subject
  "groceries" (for example "You usually grab bananas. Add them?"). At most three suggestions.

## Shopping day
- Show the open items grouped by aisle using `reference/aisles.md`. Use the store's order.
- After shopping, check off everything they bought with `check_off_list`.

## From a meal plan
- Follow `reference/from-meal-plan.md`: merge ingredients, subtract pantry staples, add to list.

## Remember
- When they mention a regular item ("we go through a gallon of milk a week"), save it as a
  memory with subject "groceries" so the check-in can suggest it.

See `gotchas.md` before changing how items are merged.
