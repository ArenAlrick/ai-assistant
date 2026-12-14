# Turning a meal plan into a grocery list

1. Collect every `ingredients` entry from the adults' and kids' plans for the week.
2. Merge the same ingredient across meals and add up amounts when units match
   ("1 lb chicken breast" + "2 lb chicken breast" = "3 lb chicken breast").
   Use `scripts/merge-ingredients.ts` logic as the reference for how to merge.
3. Remove pantry staples the family keeps stocked (salt, pepper, oil, common spices) unless a
   memory says they're out.
4. Call `view_list` and skip anything already listed.
5. Call `add_to_list` once with the rest, then tell the user how many items were added.
