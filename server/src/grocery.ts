// Turns a week's dinners into grocery items: the same ingredient across meals is added up when the
// units match ("1 lb chicken breast" + "2 lb chicken breast" = "3 lb chicken breast"), pantry basics
// are left off, and the result is compared with what this week already put on the grocery list.

const UNITS: Record<string, string> = {
  lb: "lb", lbs: "lb", pound: "lb", pounds: "lb",
  oz: "oz", ounce: "oz", ounces: "oz",
  g: "g", gram: "g", grams: "g", kg: "kg",
  cup: "cup", cups: "cup",
  tbsp: "tbsp", tablespoon: "tbsp", tablespoons: "tbsp",
  tsp: "tsp", teaspoon: "tsp", teaspoons: "tsp",
  can: "can", cans: "can", jar: "jar", jars: "jar",
  pkg: "pkg", package: "pkg", packages: "pkg", box: "box", boxes: "box",
  bag: "bag", bags: "bag", bunch: "bunch", bunches: "bunch",
  clove: "clove", cloves: "clove", head: "head", heads: "head",
  slice: "slice", slices: "slice", loaf: "loaf", loaves: "loaf", dozen: "dozen",
};
const UNIT_PLURAL: Record<string, string> = { cup: "cups", can: "cans", jar: "jars", pkg: "pkg", box: "boxes", bag: "bags", bunch: "bunches", clove: "cloves", head: "heads", slice: "slices", loaf: "loaves" };
const FRACTIONS: Record<string, number> = { "½": 0.5, "⅓": 1 / 3, "⅔": 2 / 3, "¼": 0.25, "¾": 0.75, "⅛": 0.125 };

export type Ingredient = { qty: number | null; unit: string; name: string };

/** Reads "1 1/2 lb chicken thighs, cut up" as {qty: 1.5, unit: "lb", name: "chicken thighs"}. */
export function parseIngredient(raw: string): Ingredient {
  let s = raw.trim().replace(/^[-•*]\s*/, "").replace(/\([^)]*\)/g, " ").replace(/\s+/g, " ");
  for (const [f, v] of Object.entries(FRACTIONS)) s = s.replace(new RegExp(`(\\d)?\\s*${f}`), (_m, whole) => ` ${(whole ? Number(whole) : 0) + v} `).trim();
  const m = s.match(/^(\d+(?:\.\d+)?)(?:\s+(\d+)\/(\d+))?(?:\/(\d+))?\s*([a-zA-Z]+\.?)?\s+(.*)$/);
  if (!m) return { qty: null, unit: "", name: cleanName(s) };
  let qty = Number(m[1]);
  if (m[2] && m[3]) qty += Number(m[2]) / Number(m[3]);
  if (m[4]) qty = Number(m[1]) / Number(m[4]);
  const unitWord = (m[5] ?? "").toLowerCase().replace(/\.$/, "");
  const unit = UNITS[unitWord];
  const rest = unit ? m[6] : `${m[5] ?? ""} ${m[6]}`;
  return { qty: Math.round(qty * 100) / 100, unit: unit ?? "", name: cleanName(rest) };
}

/** Drops prep notes: "(about 4)", ", diced", "to taste", "of". */
function cleanName(s: string): string {
  return s
    .replace(/\([^)]*\)/g, " ")
    .replace(/,.*$/, "")
    .replace(/\b(to taste|as needed|for serving|optional)\b/gi, " ")
    .replace(/^of\s+/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

/** The name used to tell whether two ingredients are the same thing ("lemons" = "lemon"). */
export function itemKey(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").trim().split(/\s+/).map((w) =>
    w.length <= 3 ? w : w.endsWith("ies") ? w.slice(0, -3) + "y" : /(ch|sh|x|ss|o)es$/.test(w) ? w.slice(0, -2) : /[^s]s$/.test(w) ? w.slice(0, -1) : w,
  ).join(" ");
}

function fmtQty(n: number): string {
  const whole = Math.floor(n);
  const frac = n - whole;
  const f = [[0.25, "1/4"], [1 / 3, "1/3"], [0.5, "1/2"], [2 / 3, "2/3"], [0.75, "3/4"]].find(([v]) => Math.abs(frac - (v as number)) < 0.02);
  if (f) return whole ? `${whole} ${f[1]}` : String(f[1]);
  return String(Math.round(n * 100) / 100);
}

/** Adds up the same ingredient across meals. Amounts with different units stay separate lines. */
export function mergeIngredients(lines: string[]): { text: string; key: string }[] {
  const totals = new Map<string, Ingredient & { plural?: string }>();
  for (const raw of lines) {
    if (!raw?.trim()) continue;
    const ing = parseIngredient(raw);
    if (!ing.name) continue;
    const key = `${ing.unit}|${itemKey(ing.name)}|${ing.qty == null ? "n" : "q"}`;
    const cur = totals.get(key);
    if (!cur) totals.set(key, { ...ing, plural: /s$/.test(ing.name) ? ing.name : undefined });
    else {
      if (cur.qty != null && ing.qty != null) cur.qty += ing.qty;
      if (/s$/.test(ing.name)) cur.plural = ing.name;
    }
  }
  return [...totals.values()].map((t) => {
    const name = t.qty != null && t.qty > 1 && !t.unit && t.plural ? t.plural : t.name;
    const unit = t.unit && t.qty != null && t.qty > 1 ? (UNIT_PLURAL[t.unit] ?? t.unit) : t.unit;
    const text = t.qty != null ? `${fmtQty(t.qty)}${unit ? " " + unit : ""} ${name}` : name;
    return { text, key: itemKey(t.name) };
  });
}

/** True when an ingredient is a pantry basic: its name is one of the "Always have" items. */
export function isPantry(line: string, pantry: string[]): boolean {
  const k = itemKey(parseIngredient(line).name);
  return pantry.some((p) => itemKey(p) === k);
}

/** `replaces`: an item this week added earlier with a different amount, taken off when this one is added. */
export type GroceryLine = { text: string; for: string[]; onList: boolean; replaces?: string };
export type GroceryChanges = { add: GroceryLine[]; remove: string[] };

/**
 * What this week's dinners need on the grocery list, compared with what the week already put there.
 * `added` is what the week added before; `declined` what was unticked in an earlier preview;
 * `listOpen` the grocery list's open items. Only items the week itself added are ever offered for removal.
 */
export function groceryChanges(
  meals: { meal: string; ingredients: string[] }[],
  o: { pantry: string[]; added: string[]; declined: string[]; listOpen: string[] },
): GroceryChanges {
  const sources = new Map<string, Set<string>>();
  const lines: string[] = [];
  for (const m of meals) {
    for (const i of m.ingredients) {
      if (!i?.trim() || isPantry(i, o.pantry)) continue;
      lines.push(i);
      const k = itemKey(parseIngredient(i).name);
      if (!sources.has(k)) sources.set(k, new Set());
      sources.get(k)!.add(m.meal);
    }
  }
  const needed = mergeIngredients(lines);
  const neededText = new Set(needed.map((n) => n.text.toLowerCase()));
  const added = new Set(o.added.map((a) => a.toLowerCase()));
  const declined = new Set(o.declined.map((a) => a.toLowerCase()));
  const ownOpen = new Set(o.listOpen.map((t) => t.toLowerCase()));
  const remove = o.added.filter((a) => !neededText.has(a.toLowerCase()) && ownOpen.has(a.toLowerCase()));
  const removing = new Set(remove.map((r) => r.toLowerCase()));
  // Something already on the list (added by hand, or by another week) is shown but unticked.
  const openKeys = new Set(o.listOpen.filter((t) => !removing.has(t.toLowerCase())).map((t) => itemKey(parseIngredient(t).name)));
  const add = needed
    .filter((n) => !added.has(n.text.toLowerCase()) && !declined.has(n.text.toLowerCase()))
    .map((n) => {
      const replaces = remove.find((r) => itemKey(parseIngredient(r).name) === n.key);
      return { text: n.text, for: [...(sources.get(n.key) ?? [])], onList: openKeys.has(n.key), ...(replaces ? { replaces } : {}) };
    });
  return { add, remove };
}
