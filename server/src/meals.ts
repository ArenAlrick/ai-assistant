// Weekly meal plans: one menu for the adults and one for the kids, Sunday to Saturday. A week starts as
// a draft; approving it sends it on (Skylight, the grocery list). Approved weeks stay editable: each
// change is saved at once, marked as changed, and passed on again (see App.publishMealWeek).
import type { Db, Row } from "./db.ts";
import { nowIso } from "./db.ts";

export type Audience = "adults" | "kids";
export type SkipReason = "out" | "leftovers" | "skip";
export type Feedback = "liked" | "okay" | "refused";

export type MealDay = {
  date: string;
  meal: string;
  notes?: string;
  isNew?: boolean;
  ingredients?: string[];
  /** No dinner to cook this night: eating out, leftovers, or nothing planned. */
  skip?: SkipReason;
  /** A quick dinner (about 30 minutes or less), for a busy evening. */
  quick?: boolean;
  /** Filled in from a regular night ("Sunday: Pizza"). */
  fixed?: boolean;
  /** Changed after the week was approved. */
  changed?: boolean;
  /** How a new food went (kids). */
  feedback?: Feedback;
};
export type MealPlan = { weekStart: string; audience: Audience; status: string; days: MealDay[]; updatedAt: string };
export type MealWeek = {
  weekStart: string;
  status: "draft" | "approved";
  adults: MealPlan | null;
  kids: MealPlan | null;
  prep: string[];
  groceryAdded: string[];
  groceryDeclined: string[];
  groceryReviewed: boolean;
  approvedAt: string | null;
  updatedAt: string;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const toPlan = (r: Row): MealPlan => ({ weekStart: r.week_start, audience: r.audience, status: r.status, days: JSON.parse(r.days), updatedAt: r.updated_at });
const published = (status: string | undefined) => status === "approved" || status === "sent";

/** The 7 dates of the week that starts on `weekStart` (a Sunday). */
export function weekDates(weekStart: string): string[] {
  const d = new Date(`${weekStart}T12:00:00Z`);
  return Array.from({ length: 7 }, (_, i) => {
    const x = new Date(d);
    x.setUTCDate(d.getUTCDate() + i);
    return x.toISOString().slice(0, 10);
  });
}
export const sameMeal = (a?: string, b?: string) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

export class Meals {
  private db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  /** Saves one audience's menu. Saving into an approved week keeps it approved (it's an edit, not a new draft). */
  save(weekStart: string, audience: Audience, days: MealDay[], status?: string): MealPlan {
    if (!DATE.test(weekStart)) throw new Error("week_start must be YYYY-MM-DD");
    if (!["adults", "kids"].includes(audience)) throw new Error("audience must be adults or kids");
    const cur = this.get(weekStart, audience);
    const st = status ?? (published(cur?.status) ? cur!.status : "draft");
    const clean = days.filter((d) => DATE.test(d.date)).sort((a, b) => a.date.localeCompare(b.date)).map((d) => strip({ ...d, meal: (d.meal ?? "").trim() }));
    this.db.run(
      `INSERT INTO meal_plans(week_start, audience, status, days, updated_at) VALUES(?,?,?,?,?)
       ON CONFLICT(week_start, audience) DO UPDATE SET status=excluded.status, days=excluded.days, updated_at=excluded.updated_at`,
      weekStart, audience, st, JSON.stringify(clean), nowIso(),
    );
    this.ensureWeek(weekStart, published(st) ? "approved" : undefined);
    return this.get(weekStart, audience)!;
  }
  setStatus(weekStart: string, audience: string, status: string): void {
    this.db.run("UPDATE meal_plans SET status=?, updated_at=? WHERE week_start=? AND audience=?", status, nowIso(), weekStart, audience);
    if (published(status)) this.ensureWeek(weekStart, "approved");
  }
  get(weekStart: string, audience: string): MealPlan | undefined {
    const r = this.db.get("SELECT * FROM meal_plans WHERE week_start=? AND audience=?", weekStart, audience);
    return r ? toPlan(r) : undefined;
  }
  recent(limit = 8): MealPlan[] {
    return this.db.all("SELECT * FROM meal_plans ORDER BY week_start DESC, audience LIMIT ?", limit).map(toPlan);
  }

  // --- weeks ---

  private ensureWeek(weekStart: string, status?: "approved"): void {
    this.db.run("INSERT INTO meal_weeks(week_start, updated_at) VALUES(?,?) ON CONFLICT(week_start) DO NOTHING", weekStart, nowIso());
    if (status) this.db.run("UPDATE meal_weeks SET status='approved', approved_at=COALESCE(approved_at, ?), updated_at=? WHERE week_start=?", nowIso(), nowIso(), weekStart);
  }
  week(weekStart: string): MealWeek | undefined {
    const w = this.db.get("SELECT * FROM meal_weeks WHERE week_start=?", weekStart);
    const adults = this.get(weekStart, "adults") ?? null;
    const kids = this.get(weekStart, "kids") ?? null;
    if (!w && !adults && !kids) return undefined;
    return {
      weekStart,
      status: w?.status === "approved" || published(adults?.status) ? "approved" : "draft",
      adults, kids,
      prep: JSON.parse(w?.prep ?? "[]"),
      groceryAdded: JSON.parse(w?.grocery_added ?? "[]"),
      groceryDeclined: JSON.parse(w?.grocery_declined ?? "[]"),
      groceryReviewed: !!w?.grocery_reviewed,
      approvedAt: w?.approved_at ?? null,
      updatedAt: w?.updated_at ?? adults?.updatedAt ?? kids?.updatedAt ?? nowIso(),
    };
  }
  /** Weeks with a plan, newest first. */
  weeks(limit = 6): MealWeek[] {
    return this.db.all("SELECT week_start FROM meal_plans UNION SELECT week_start FROM meal_weeks ORDER BY week_start DESC LIMIT ?", limit)
      .map((r) => this.week(r.week_start)!).filter(Boolean);
  }
  /** Replaces a draft week's menus and prep list (a new plan). */
  saveWeek(weekStart: string, adults: MealDay[], kids: MealDay[], prep: string[]): MealWeek {
    if (this.week(weekStart)?.status === "approved") throw new Error("This week is already approved. Change single nights instead.");
    this.db.tx(() => {
      this.save(weekStart, "adults", adults, "draft");
      this.save(weekStart, "kids", kids, "draft");
      this.setPrep(weekStart, prep);
    });
    return this.week(weekStart)!;
  }
  setPrep(weekStart: string, prep: string[]): void {
    this.ensureWeek(weekStart);
    this.db.run("UPDATE meal_weeks SET prep=?, updated_at=? WHERE week_start=?", JSON.stringify(prep.map((p) => p.trim()).filter(Boolean)), nowIso(), weekStart);
  }
  approve(weekStart: string): MealWeek {
    const w = this.week(weekStart);
    if (!w) throw new Error("There's no plan for that week.");
    this.db.tx(() => {
      for (const a of ["adults", "kids"] as const) if (w[a] && !published(w[a]!.status)) this.setStatus(weekStart, a, "approved");
      this.ensureWeek(weekStart, "approved");
    });
    return this.week(weekStart)!;
  }

  /**
   * Changes one night for one audience. Returns the night as it was, for Undo. In an approved week the
   * night is marked as changed. `patch: null` puts back `previous` exactly (Undo).
   */
  setNight(weekStart: string, audience: Audience, date: string, patch: Partial<MealDay>, opts: { replace?: boolean } = {}): { previous: MealDay | null; day: MealDay } {
    if (!DATE.test(date)) throw new Error("date must be YYYY-MM-DD");
    const w = this.week(weekStart);
    const plan = w?.[audience];
    const days = [...(plan?.days ?? [])];
    const i = days.findIndex((d) => d.date === date);
    const previous = i >= 0 ? { ...days[i] } : null;
    let day: MealDay = opts.replace ? { date, meal: "", ...patch } : { ...(previous ?? { date, meal: "" }), ...patch, date };
    if (!opts.replace && w?.status === "approved") day.changed = true;
    day = strip(day);
    if (i >= 0) days[i] = day;
    else days.push(day);
    this.save(weekStart, audience, days);
    return { previous, day };
  }

  /** Records how a kids' new food went. */
  setFeedback(weekStart: string, date: string, feedback: Feedback): MealDay {
    const plan = this.get(weekStart, "kids");
    const day = plan?.days.find((d) => d.date === date);
    if (!plan || !day) throw new Error("There's no kids' dinner that night.");
    day.feedback = feedback;
    this.db.run("UPDATE meal_plans SET days=? WHERE week_start=? AND audience='kids'", JSON.stringify(plan.days), weekStart);
    return day;
  }

  /** New foods from recent weeks that nobody has said how they went. */
  feedbackDue(beforeWeek: string, weeksBack = 2): { weekStart: string; date: string; meal: string }[] {
    return this.db.all("SELECT * FROM meal_plans WHERE audience='kids' AND week_start<? AND status IN ('approved','sent') ORDER BY week_start DESC LIMIT ?", beforeWeek, weeksBack)
      .flatMap((r) => toPlan(r).days.filter((d) => d.isNew && !d.skip && !d.feedback && d.meal).map((d) => ({ weekStart: r.week_start, date: d.date, meal: d.meal })));
  }
  /** Every new food tried so far and how it went, for planning. */
  feedbackHistory(limit = 20): { meal: string; feedback: Feedback }[] {
    return this.db.all("SELECT days FROM meal_plans WHERE audience='kids' ORDER BY week_start DESC LIMIT 26")
      .flatMap((r) => (JSON.parse(r.days) as MealDay[]).filter((d) => d.feedback).map((d) => ({ meal: d.meal, feedback: d.feedback! })))
      .slice(0, limit);
  }

  recordGrocery(weekStart: string, added: string[], declined: string[], removed: string[]): MealWeek {
    const w = this.week(weekStart);
    if (!w) throw new Error("There's no plan for that week.");
    const lower = (xs: string[]) => new Set(xs.map((x) => x.toLowerCase()));
    const gone = lower(removed);
    const nextAdded = [...w.groceryAdded.filter((a) => !gone.has(a.toLowerCase())), ...added];
    const nextDeclined = [...new Set([...w.groceryDeclined, ...declined])].filter((d) => !lower(added).has(d.toLowerCase()));
    this.ensureWeek(weekStart);
    this.db.run("UPDATE meal_weeks SET grocery_added=?, grocery_declined=?, grocery_reviewed=1, updated_at=? WHERE week_start=?",
      JSON.stringify([...new Set(nextAdded)]), JSON.stringify(nextDeclined), nowIso(), weekStart);
    return this.week(weekStart)!;
  }
}

/** Drops empty optional fields so stored plans stay small. */
function strip(d: MealDay): MealDay {
  const out: MealDay = { date: d.date, meal: d.meal ?? "" };
  if (d.notes?.trim()) out.notes = d.notes.trim();
  if (d.isNew) out.isNew = true;
  const ing = (d.ingredients ?? []).map((x) => String(x).trim()).filter(Boolean);
  if (ing.length) out.ingredients = ing;
  if (d.skip) out.skip = d.skip;
  if (d.quick) out.quick = true;
  if (d.fixed) out.fixed = true;
  if (d.changed) out.changed = true;
  if (d.feedback) out.feedback = d.feedback;
  return out;
}
