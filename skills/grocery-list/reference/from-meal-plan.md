# Turning a meal plan into a grocery list

On the Meals tab this happens on its own: approving a week opens a review of the merged list,
and later changes offer what to add or take off. In chat, follow these steps.

1. Collect every `ingredients` entry from the adults' and kids' plans for the week.
2. Merge the same ingredient across meals and add up amounts when units match
   ("1 lb chicken breast" + "2 lb chicken breast" = "3 lb chicken breast").
   Use `scripts/merge-ingredients.ts` logic as the reference for how to merge.
3. Remove pantry staples: the "Always have" list in Settings (meals.pantry), unless a memory says
   they're out.
4. Call `view_list` and skip anything already listed.
5. Call `add_to_list` once with the rest, then tell the user how many items were added.
