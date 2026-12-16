# Gotchas

- **Don't overload new foods.** More than two new dishes a week for picky kids backfires.
  Pair each new food with a safe favorite on the same plate.
- **Weeknight time.** Keep weeknight dinners to about 30-40 minutes of active cooking unless the
  user says otherwise. Save longer recipes for the weekend.
- **Repeats are fine for kids, boring for adults.** Kids can have pizza every Friday. Adults
  should get variety in protein and flavor across the week.
- **Leftovers.** If a dinner makes leftovers, note it and plan a lighter night after.
- **Ingredients need amounts.** The grocery list merge only adds up amounts with the same unit
  ("1 lb", "2 lb"). Write ingredients as "1 lb chicken thighs", not "chicken".
- **Allergies.** None are recorded today. If one is ever mentioned, save it with importance 1.0
  and pinned, and never plan around it casually.
- **Meal names become recipe names.** A dinner's name is how Skylight's recipe box is checked:
  capitals, punctuation and plurals don't matter, but extra words do. Reuse the family's exact
  name for a dish they already have ("Chicken alfredo", not "Creamy chicken alfredo"), or a
  second recipe gets added. Put sides in `notes`, not in the meal name.
- **Don't replan an approved week.** It's refused. Change single nights with `change_dinner`; the
  edit goes to Skylight and the grocery review on its own.
- **Regular nights win.** A regular night ("Sunday: Pizza") replaces whatever was planned that
  night. Give its ingredients under the same dish name, or the grocery list won't have them.
- **Skipped nights keep their dinner.** "Eating out" hides a night's dinner from Skylight and the
  grocery list but remembers it, so switching back to "Cooking" brings it back.
- **Shared dinners count once.** When the kids' dinner has the same name as the adults', its
  ingredients aren't added twice; put the whole family's amounts on the adults' side.
- **Interview questions live in two places:** `reference/interview.md` (chat) and
  `server/src/meal-prefs.ts` (the Meals tab). Change both together.
