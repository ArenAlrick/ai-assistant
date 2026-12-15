// The emails the app sends to its owner: the week's dinners with the grocery list, and the grocery
// list on shopping day. Each comes as a tidy HTML email plus a plain-text copy for any mail app.
// The grocery list is grouped by store aisle in the same order as the grocery-list skill's
// reference/aisles.md (a typical Kroger, front to back).
import type { MealPlan } from "./meals.ts";
import { formatDay, parseYmd } from "./time.ts";

export type Email = { subject: string; text: string; html: string };

const SKIP_LABEL: Record<string, string> = { out: "Eating out", leftovers: "Leftovers", skip: "No dinner planned" };
/** A night's dinner as words: the meal, or why there isn't one. */
const mealName = (m: { meal: string; skip?: string } | undefined) => (!m ? "" : m.skip ? SKIP_LABEL[m.skip] ?? "No dinner planned" : m.meal);

/** Aisle order and the words that place an item there. Anything unmatched goes under Pantry. */
const AISLES: { name: string; words: string[] }[] = [
  { name: "Produce", words: ["apple", "banana", "berr", "grape", "orange", "lemon", "lime", "avocado", "tomato", "lettuce", "salad", "spinach", "kale", "broccoli", "carrot", "celery", "cucumber", "pepper", "onion", "garlic", "potato", "zucchini", "squash", "mushroom", "corn on", "green bean", "asparagus", "cilantro", "parsley", "basil", "herb", "fruit", "veg", "melon", "peach", "pear", "cabbage", "ginger"] },
  { name: "Bakery", words: ["bread", "bun", "roll", "tortilla", "bagel", "muffin", "croissant", "pita", "naan"] },
  { name: "Deli", words: ["deli", "rotisserie", "sliced turkey", "sliced ham", "salami", "lunch meat"] },
  { name: "Meat and seafood", words: ["chicken", "beef", "steak", "pork", "bacon", "sausage", "salmon", "shrimp", "fish", "tilapia", "cod", "turkey", "ham", "meatball", "ground"] },
  { name: "Breakfast", words: ["cereal", "oatmeal", "oats", "syrup", "coffee", "pancake", "waffle mix", "granola"] },
  { name: "Snacks and drinks", words: ["chip", "cracker", "pretzel", "popcorn", "juice", "soda", "water", "cookie", "snack", "gatorade", "tea"] },
  { name: "Frozen", words: ["frozen", "nugget", "pizza", "ice cream", "waffle", "fries", "popsicle"] },
  { name: "Dairy and eggs", words: ["milk", "butter", "yogurt", "cheese", "egg", "cream", "sour cream", "cottage"] },
  { name: "Household", words: ["paper towel", "toilet paper", "trash bag", "detergent", "dish soap", "foil", "plastic wrap", "sponge", "napkin", "cleaner", "battery", "batteries"] },
  { name: "Personal care and pharmacy", words: ["shampoo", "toothpaste", "toothbrush", "soap", "deodorant", "lotion", "vitamin", "medicine", "tylenol", "advil", "band-aid", "razor", "diaper", "wipes"] },
];
const PANTRY = "Pantry";
const ORDER = ["Produce", "Bakery", "Deli", "Meat and seafood", PANTRY, "Breakfast", "Snacks and drinks", "Frozen", "Dairy and eggs", "Household", "Personal care and pharmacy"];

/** Which aisle an item belongs in. Longer matches win, so "ice cream" beats "cream" and "peanut butter" stays in Pantry. */
export function aisleOf(item: string): string {
  const t = ` ${item.toLowerCase()} `;
  if (/\b(peanut butter|pasta|spaghetti|macaroni|noodles?|rice|sauce|canned|flour|sugar|spices?|oil|vinegar|broth|soup|ketchup|mustard|mayo)\b/.test(t)) return PANTRY;
  let best = { name: PANTRY, len: 0 };
  for (const a of AISLES) for (const w of a.words) if (t.includes(w) && w.length > best.len) best = { name: a.name, len: w.length };
  return best.name;
}

export function groupByAisle(items: string[]): { aisle: string; items: string[] }[] {
  const groups = new Map<string, string[]>();
  for (const i of items) {
    const a = aisleOf(i);
    groups.set(a, [...(groups.get(a) ?? []), i]);
  }
  return ORDER.filter((a) => groups.has(a)).map((aisle) => ({ aisle, items: groups.get(aisle)! }));
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Colors from the app's Provence palette, inline because mail apps ignore style sheets.
const C = { ink: "#2C282C", teal: "#6BA1A7", cream: "#F6F1E7", line: "#DACFB9", forest: "#405542" };
const page = (title: string, inner: string) =>
  `<!doctype html><html><body style="margin:0;padding:16px;background:${C.cream};font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:${C.ink}">` +
  `<div style="max-width:640px;margin:0 auto;background:#fff;border:1px solid ${C.line};border-radius:12px;padding:20px">` +
  `<h1 style="font-size:20px;margin:0 0 12px;color:${C.forest}">${esc(title)}</h1>${inner}` +
  `<p style="font-size:12px;color:#777;margin-top:20px">Sent by your assistant. Turn these emails off in Settings &gt; Meals and groceries.</p></div></body></html>`;

function groceryHtml(items: string[]): string {
  if (!items.length) return `<p>The grocery list is empty.</p>`;
  return groupByAisle(items).map((g) =>
    `<h3 style="font-size:14px;margin:14px 0 4px;color:${C.teal};text-transform:uppercase;letter-spacing:.04em">${esc(g.aisle)}</h3>` +
    `<ul style="margin:0;padding-left:0;list-style:none">${g.items.map((i) => `<li style="padding:3px 0">&#9744; ${esc(i)}</li>`).join("")}</ul>`,
  ).join("");
}
function groceryText(items: string[]): string {
  if (!items.length) return "The grocery list is empty.";
  return groupByAisle(items).map((g) => `${g.aisle.toUpperCase()}\n${g.items.map((i) => `[ ] ${i}`).join("\n")}`).join("\n\n");
}

const dayName = (date: string) => formatDay(parseYmd(date));

/** The week's dinners (adults and kids side by side) and the grocery list. */
export function mealPlanEmail(weekStart: string, adults: MealPlan | undefined, kids: MealPlan | undefined, grocery: string[], updated = false): Email {
  const dates = [...new Set([...(adults?.days ?? []), ...(kids?.days ?? [])].map((d) => d.date))].sort();
  const meal = (p: MealPlan | undefined, date: string) => p?.days.find((d) => d.date === date);
  const subject = `Dinners for the week of ${dayName(weekStart)}${updated ? " (updated)" : ""}`;
  const cell = "padding:8px;border-bottom:1px solid " + C.line + ";vertical-align:top";
  const rows = dates.map((d) => {
    const a = meal(adults, d);
    const k = meal(kids, d);
    const show = (m: typeof a) => (m && m.skip ? `<em style="color:#666">${esc(mealName(m))}</em>` : m && m.meal ? `${esc(m.meal)}${m.isNew ? ` <span style="font-size:11px;background:${C.teal};color:#fff;border-radius:6px;padding:1px 5px">new</span>` : ""}${m.notes ? `<div style="font-size:12px;color:#666">${esc(m.notes)}</div>` : ""}` : "&mdash;");
    return `<tr><td style="${cell};white-space:nowrap"><strong>${esc(dayName(d))}</strong></td>${adults ? `<td style="${cell}">${show(a)}</td>` : ""}${kids ? `<td style="${cell}">${show(k)}</td>` : ""}</tr>`;
  }).join("");
  const th = `text-align:left;padding:8px;border-bottom:2px solid ${C.teal};font-size:13px`;
  const table = `<table style="border-collapse:collapse;width:100%;font-size:14px"><thead><tr><th style="${th}">Night</th>${adults ? `<th style="${th}">Adults</th>` : ""}${kids ? `<th style="${th}">Kids</th>` : ""}</tr></thead><tbody>${rows}</tbody></table>`;
  const html = page(subject, `${table}<h2 style="font-size:17px;margin:22px 0 4px;color:${C.forest}">Grocery list</h2>${groceryHtml(grocery)}`);
  const textRows = dates.map((d) => {
    const a = meal(adults, d);
    const k = meal(kids, d);
    const parts = [adults ? `Adults: ${mealName(a) || "-"}` : "", kids ? `Kids: ${k ? (mealName(k) || "-") + (k.isNew && !k.skip ? " (new)" : "") : "-"}` : ""].filter(Boolean);
    return `${dayName(d)}\n  ${parts.join("\n  ")}`;
  }).join("\n");
  const text = `${subject}\n\n${textRows}\n\nGROCERY LIST\n\n${groceryText(grocery)}\n`;
  return { subject, text, html };
}

/** The grocery list on shopping day. */
export function groceryEmail(date: string, grocery: string[]): Email {
  const subject = `Grocery list for ${dayName(date)}`;
  return { subject, text: `${subject}\n\n${groceryText(grocery)}\n`, html: page(subject, groceryHtml(grocery)) };
}
