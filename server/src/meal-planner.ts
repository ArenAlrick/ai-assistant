// The weekly planner behind the Meals tab: drafts both menus for a week, suggests swaps for one night,
// and fills in ingredients for a dinner typed by hand. It asks the planning model for JSON, using the
// meal-planning skill's reference files as its rules, and enforces the hard rules itself (regular
// nights, skipped nights, at most two new foods for the kids).
import type { App } from "./app.ts";
import { DAY_NAMES } from "./meal-prefs.ts";
import { sameMeal, weekDates, type Audience, type MealDay, type MealWeek } from "./meals.ts";
import type { ChatMessage } from "./llm/openrouter.ts";
import { localParts } from "./time.ts";

export const MAX_NEW_FOODS = 2;

export type Idea = { meal: string; notes?: string; ingredients: string[]; isNew?: boolean; quick?: boolean };
type RawSide = { meal?: string; notes?: string; ingredients?: unknown; is_new?: boolean; quick?: boolean };
type RawNight = { date?: string; shared?: boolean; adults?: RawSide; kids?: RawSide };

/** Pulls the first JSON object out of a model reply. */
export function parseJson(reply: string): any {
  const start = reply.indexOf("{");
  const end = reply.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("The model didn't return a plan. Try again.");
  return JSON.parse(reply.slice(start, end + 1));
}
const strings = (v: unknown) => (Array.isArray(v) ? v.map((x) => String(x).trim()).filter(Boolean) : []);
const side = (r: RawSide | undefined, date: string): MealDay => ({
  date, meal: String(r?.meal ?? "").trim(), notes: r?.notes ? String(r.notes) : undefined,
  ingredients: strings(r?.ingredients), isNew: !!r?.is_new, quick: !!r?.quick,
});

export class MealPlanner {
  private app: App;
  constructor(app: App) {
    this.app = app;
  }

  private async ask(purpose: string, system: string, user: string, maxTokens: number): Promise<any> {
    const key = await this.app.secrets.get("openrouter_api_key");
    if (!key) throw new Error("Connect OpenRouter in Settings > Connectors so the assistant can plan meals.");
    this.app.spending.check();
    const llm = this.app.llmFactory(key);
    const model = this.app.settings.get().models.planning;
    const messages: ChatMessage[] = [{ role: "system", content: system }, { role: "user", content: user }];
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await llm.complete({ model, messages, maxTokens });
      this.app.spending.record(res.model, purpose, res.usage);
      try {
        return parseJson(res.message.content ?? "");
      } catch (e) {
        lastError = e;
        messages.push({ role: "assistant", content: res.message.content ?? "" }, { role: "user", content: "That wasn't valid JSON. Reply with only the JSON object." });
      }
    }
    throw lastError instanceof SyntaxError ? new Error("The model's plan couldn't be read. Try again.") : lastError;
  }

  private reference(file: string): string {
    try {
      return this.app.skills.read("meal-planning", file);
    } catch {
      return "";
    }
  }

  /** Who eats: relations and ages only. */
  private household(): string {
    const year = new Date().getFullYear();
    const people = this.app.occasions.people();
    if (!people.length) return "(not recorded)";
    return people.map((p) => `${p.relation || "family member"}${p.birth_year ? ` (age ${year - p.birth_year})` : ""}`).join(", ");
  }

  private memories(): string {
    const seen = new Set<number>();
    const out: string[] = [];
    for (const m of [...this.app.memory.list({ subject: "meals", limit: 30 }), ...this.app.memory.list({ subject: "kids meals", limit: 30 }), ...this.app.memory.recall("dinner meals food kids favorite cook", 10)]) {
      if (seen.has(m.id) || m.content.startsWith("Food preferences,")) continue;
      seen.add(m.id);
      out.push(`- ${m.content}`);
    }
    return out.join("\n");
  }

  private recentMeals(weekStart: string): string {
    return this.app.meals.weeks(4).filter((w) => w.weekStart < weekStart).slice(0, 2)
      .map((w) => `Week of ${w.weekStart}: adults ${(w.adults?.days ?? []).map((d) => d.meal).filter(Boolean).join(", ") || "-"}; kids ${(w.kids?.days ?? []).map((d) => d.meal).filter(Boolean).join(", ") || "-"}`)
      .join("\n");
  }

  /** Evening events (3 to 8 PM) from Skylight's calendar, by date. */
  async busyEvenings(weekStart: string): Promise<Map<string, string[]>> {
    const busy = new Map<string, string[]>();
    if (!this.app.skylight.config()) return busy;
    const dates = weekDates(weekStart);
    const end = new Date(`${dates[6]}T12:00:00Z`);
    end.setUTCDate(end.getUTCDate() + 1);
    const tz = this.app.settings.get().general.timezone;
    try {
      for (const e of await this.app.skylight.events(dates[0], end.toISOString().slice(0, 10), tz)) {
        if (e.allDay || !e.start) continue;
        const t = new Date(e.start);
        if (Number.isNaN(t.getTime())) continue;
        const p = localParts(t, tz);
        const date = `${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")}`;
        if (!dates.includes(date) || p.hour < 15 || p.hour >= 20) continue;
        const time = `${((p.hour + 11) % 12) + 1}:${String(p.minute).padStart(2, "0")} ${p.hour < 12 ? "AM" : "PM"}`;
        busy.set(date, [...(busy.get(date) ?? []), `${e.title} at ${time}`]);
      }
    } catch {
      /* planning still works without the calendar */
    }
    return busy;
  }

  private context(weekStart: string, busy: Map<string, string[]>, existing?: MealWeek): string {
    const s = this.app.settings.get().meals;
    const prefs = this.app.mealPrefs.get();
    const dates = weekDates(weekStart);
    const regular = prefs.regular.map((r) => `- ${DAY_NAMES[r.day]}: ${r.meal} (${r.who === "everyone" ? "everyone" : `${r.who} only`})`).join("\n");
    const skips = dates.flatMap((d) => {
      const a = existing?.adults?.days.find((x) => x.date === d)?.skip;
      return a ? [`- ${d}: ${a === "out" ? "eating out" : a === "leftovers" ? "leftovers night" : "no dinner planned"}`] : [];
    });
    const fb = this.app.meals.feedbackHistory().map((f) => `- ${f.meal}: kids ${f.feedback === "liked" ? "liked it" : f.feedback === "okay" ? "were okay with it" : "refused it"}`).join("\n");
    return [
      `Week: ${dates.map((d, i) => `${DAY_NAMES[i]} ${d}`).join(", ")}`,
      `Household: ${this.household()}`,
      `Food preferences:\n${this.app.mealPrefs.summary() || "(the food interview hasn't been done yet; use the notes below)"}`,
      `Other notes from memory:\n${this.memories() || "(none)"}`,
      `Regular nights (already filled in; give ingredients for them):\n${regular || "(none)"}`,
      skips.length ? `Nights with no cooking (leave them out):\n${skips.join("\n")}` : "",
      `Busy evenings (plan a quick dinner, about 30 minutes or less, and set "quick": true):\n${[...busy].map(([d, ev]) => `- ${d}: ${ev.join("; ")}`).join("\n") || "(none found)"}`,
      s.prepDay !== "none" ? `Meal-prep day: ${s.prepDay[0].toUpperCase() + s.prepDay.slice(1)}. Plan weeknight dinners that reuse what can be prepped that day (cooked rice, chopped vegetables, marinated or cooked chicken, browned ground beef, sauces).` : "No meal-prep day.",
      `Last two weeks (don't repeat an adults' dinner):\n${this.recentMeals(weekStart) || "(none)"}`,
      `How the kids' new foods went:\n${fb || "(nothing recorded yet)"}`,
    ].filter(Boolean).join("\n\n");
  }

  private rules(): string {
    return [
      "You plan a family's weekly dinners. Follow these house rules.",
      this.reference("reference/adults.md"),
      this.reference("reference/kids.md"),
      this.reference("gotchas.md"),
    ].join("\n\n");
  }

  /** Drafts both menus and the prep list for a week. Keeps skipped nights from an existing draft. */
  async plan(weekStart: string): Promise<MealWeek> {
    const existing = this.app.meals.week(weekStart);
    if (existing?.status === "approved") throw new Error("This week is already approved. Swap single nights instead.");
    const busy = await this.busyEvenings(weekStart);
    const prepDay = this.app.settings.get().meals.prepDay;
    const system = `${this.rules()}

Reply with only a JSON object, no other text:
{"nights": [{"date": "YYYY-MM-DD", "shared": boolean,
  "adults": {"meal": "Dish name", "notes": "sides or a short note", "ingredients": ["1 lb chicken thighs", ...], "quick": boolean},
  "kids": {"meal": "Dish name", "notes": "...", "ingredients": [...], "is_new": boolean}}],
 "prep": ["Cook 4 cups of rice for Monday and Wednesday", ...]}
Rules: one entry per night that needs cooking, 7 at most. Aim for 2 or 3 "shared" nights where everyone eats the same dinner: then "kids" may be omitted and the adults' ingredients are for the whole family. Otherwise adults' ingredients are for two adults and kids' for the kids. At most ${MAX_NEW_FOODS} kids' nights with "is_new": true, each served with a safe favorite (say which in notes). Dish names are short (sides go in notes). Every ingredient has an amount.${prepDay === "none" ? ' Return "prep": [].' : " The prep list has 3 to 8 short steps for the prep day, each saying which dinners it helps."}`;
    const raw = await this.ask("meal plan", system, this.context(weekStart, busy, existing), 7000);
    return this.app.meals.saveWeek(weekStart, ...this.normalize(weekStart, raw?.nights ?? [], existing), prepDay === "none" ? [] : strings(raw?.prep));
  }

  /** Puts the model's nights into the week, enforcing regular nights, skips and the new-food limit. */
  normalize(weekStart: string, nights: RawNight[], existing?: MealWeek): [MealDay[], MealDay[]] {
    const dates = weekDates(weekStart);
    const regular = this.app.mealPrefs.get().regular;
    const adults: MealDay[] = [];
    const kids: MealDay[] = [];
    let newFoods = 0;
    dates.forEach((date, i) => {
      const n = (Array.isArray(nights) ? nights : []).find((x) => x?.date === date);
      const skip = existing?.adults?.days.find((d) => d.date === date)?.skip;
      if (skip) {
        adults.push({ date, meal: "", skip });
        kids.push({ date, meal: "", skip });
        return;
      }
      let a = side(n?.adults, date);
      let k = n?.shared || !n?.kids?.meal ? { ...a, ingredients: [], isNew: false } : side(n.kids, date);
      for (const r of regular.filter((r) => r.day === i)) {
        // The regular dinner wins; the model's ingredients are kept only when it planned the same dish.
        if (r.who !== "kids") a = { ...a, meal: r.meal, fixed: true, quick: false, ingredients: sameMeal(a.meal, r.meal) ? a.ingredients : [] };
        if (r.who === "everyone") k = { ...a, ingredients: [], isNew: false };
        else if (r.who === "kids") k = { ...k, meal: r.meal, fixed: true, isNew: false, ingredients: sameMeal(k.meal, r.meal) ? k.ingredients : [] };
      }
      a.isNew = false;
      if (k.isNew) k.isNew = ++newFoods <= MAX_NEW_FOODS;
      adults.push(a);
      kids.push(k);
    });
    return [adults, kids];
  }

  /** Three ideas to swap in for one night. */
  async ideas(weekStart: string, audience: Audience, date: string, more: string[] = []): Promise<Idea[]> {
    const w = this.app.meals.week(weekStart);
    const busy = (await this.busyEvenings(weekStart)).get(date);
    const current = w?.[audience]?.days.find((d) => d.date === date);
    const others = (w?.[audience]?.days ?? []).filter((d) => d.date !== date && d.meal).map((d) => d.meal);
    const newCount = audience === "kids" ? (w?.kids?.days ?? []).filter((d) => d.isNew && d.date !== date).length : 0;
    const dayName = DAY_NAMES[weekDates(weekStart).indexOf(date)] ?? date;
    const system = `${this.rules()}

Suggest 3 different dinners to swap in for one night. Reply with only a JSON object:
{"ideas": [{"meal": "Dish name", "notes": "sides or a short note", "ingredients": ["1 lb chicken thighs", ...], "is_new": boolean, "quick": boolean}]}
Ingredients with amounts, for ${audience === "kids" ? "the kids" : "two adults"}.${audience === "kids" ? (newCount >= MAX_NEW_FOODS ? " The kids already have their new foods this week: suggest safe favorites only (is_new false)." : " At most one idea may be a new food (is_new true).") : ""}`;
    const user = [
      this.context(weekStart, busy ? new Map([[date, busy]]) : new Map(), w),
      `Swap the ${audience}' dinner on ${dayName} ${date}${current?.meal ? ` (now: ${current.meal})` : ""}.`,
      `Already planned this week for the ${audience}: ${others.join(", ") || "(nothing)"}.`,
      more.length ? `Don't suggest these again: ${more.join(", ")}.` : "",
    ].filter(Boolean).join("\n\n");
    const raw = await this.ask("meal swap", system, user, 2500);
    return (Array.isArray(raw?.ideas) ? raw.ideas : []).slice(0, 3).map((x: RawSide) => {
      const d = side(x, date);
      return { meal: d.meal, notes: d.notes, ingredients: d.ingredients ?? [], isNew: audience === "kids" && !!d.isNew && newCount < MAX_NEW_FOODS, quick: d.quick };
    }).filter((x: Idea) => x.meal);
  }

  /** Ingredients for a dinner typed by hand. */
  async ingredientsFor(meal: string, audience: Audience | "everyone"): Promise<string[]> {
    const who = audience === "everyone" ? "the whole family" : audience === "kids" ? "the kids" : "two adults";
    const raw = await this.ask("meal swap", 'List the groceries for one home-cooked dinner. Reply with only a JSON object: {"ingredients": ["1 lb chicken thighs", ...]}. Every item has an amount.', `Dinner: ${meal}\nServes: ${who}\nHousehold: ${this.household()}`, 800);
    return strings(raw?.ingredients);
  }
}
