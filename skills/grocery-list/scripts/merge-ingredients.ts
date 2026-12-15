// Merge ingredient lines like "1 lb chicken breast" across meals. The app uses the same code
// (server/src/grocery.ts) for the grocery list it builds from a meal plan.
// Usage: node skills/grocery-list/scripts/merge-ingredients.ts "1 lb chicken" "2 lb chicken" "rice"
import { mergeIngredients as merge } from "../../../server/src/grocery.ts";

export function mergeIngredients(lines: string[]): string[] {
  return merge(lines).map((m) => m.text);
}

if (import.meta.main) console.log(mergeIngredients(process.argv.slice(2)).join("\n"));
