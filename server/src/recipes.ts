// Recipes for planned dinners. When a week's dinners go to Skylight, any meal that Skylight's recipe
// box doesn't already have gets a recipe written by the assistant and saved there.
import type { OpenRouter, Usage } from "./llm/openrouter.ts";

/** Writes the text of a recipe for one dish. */
export type RecipeWriter = (meal: string, ingredients: string[]) => Promise<string>;

export const SERVES = 4;

/**
 * The name used to decide whether two recipes are the same dish: capitals, punctuation and plurals
 * don't matter ("Chicken Tacos" = "chicken taco"), but different words do
 * ("Chicken alfredo with broccoli" is a different recipe from "Chicken alfredo").
 */
export function recipeKey(name: string): string {
  return name
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean)
    .map(singular)
    .join(" ");
}
function singular(w: string): string {
  if (w.length <= 3) return w;
  if (/ies$/.test(w)) return w.slice(0, -3) + "y";
  if (/(sh|ch|x|ss|z|o)es$/.test(w)) return w.slice(0, -2);
  if (/[^s]s$/.test(w)) return w.slice(0, -1);
  return w;
}

type Draft = { prep_minutes?: number; cook_minutes?: number; ingredients: string[]; steps: string[] };

/** Reads the model's JSON reply; throws when it isn't a usable recipe. */
export function parseRecipe(reply: string): Draft {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("The model didn't return a recipe.");
  const raw = JSON.parse(reply.slice(start, end + 1));
  const list = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : []);
  const d: Draft = { prep_minutes: num(raw.prep_minutes), cook_minutes: num(raw.cook_minutes), ingredients: list(raw.ingredients), steps: list(raw.steps) };
  if (!d.ingredients.length || !d.steps.length) throw new Error("The model's recipe was missing ingredients or steps.");
  return d;
}
const num = (v: unknown) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : undefined);

/** The plain-text recipe Skylight shows: servings and times, ingredients, numbered steps. */
export function formatRecipe(d: Draft, serves = SERVES): string {
  const head = [`Serves ${serves}`];
  if (d.prep_minutes) head.push(`Prep ${d.prep_minutes} min`);
  if (d.cook_minutes) head.push(`Cook ${d.cook_minutes} min`);
  return [
    head.join(" · "),
    "",
    "Ingredients",
    ...d.ingredients.map((i) => `• ${i.replace(/^[-•*]\s*/, "")}`),
    "",
    "Steps",
    ...d.steps.map((s, n) => `${n + 1}. ${s.replace(/^\d+[.)]\s*/, "")}`),
    "",
    "Written by your assistant.",
  ].join("\n");
}

const SYSTEM = `You write short, dependable home-cooking recipes for a family. Reply with only a JSON object, no other text:
{"prep_minutes": number, "cook_minutes": number, "ingredients": ["1 lb boneless chicken thighs", ...], "steps": ["...", ...]}
Rules: serves ${SERVES}. US measurements with amounts on every ingredient. Everyday grocery-store ingredients.
4 to 10 steps, each one or two plain sentences, with temperatures and times where they matter.`;

/** A RecipeWriter backed by the planning model. `record` is told about the cost of each call. */
export function modelRecipeWriter(llm: OpenRouter, model: string, record: (model: string, usage: Usage) => void, beforeCall: () => void = () => {}): RecipeWriter {
  return async (meal, ingredients) => {
    beforeCall();
    const res = await llm.complete({
      model,
      maxTokens: 900,
      messages: [
        { role: "system", content: SYSTEM },
        { role: "user", content: `Dish: ${meal}${ingredients.length ? `\nAlready on the grocery list for it (use these): ${ingredients.join("; ")}` : ""}` },
      ],
    });
    record(res.model, res.usage);
    return formatRecipe(parseRecipe(res.message.content ?? ""));
  };
}
