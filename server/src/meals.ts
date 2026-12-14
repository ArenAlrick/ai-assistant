// Weekly meal plans: one for the adults and one for the kids. The planning itself is done by the
// assistant using the meal-planning skill; this stores and serves the result.
import type { Db } from "./db.ts";
import { nowIso } from "./db.ts";

export type MealDay = { date: string; meal: string; notes?: string; isNew?: boolean; ingredients?: string[] };
export type MealPlan = { weekStart: string; audience: "adults" | "kids"; status: string; days: MealDay[]; updatedAt: string };

export class Meals {
  private db: Db;
  constructor(db: Db) {
    this.db = db;
  }
  save(weekStart: string, audience: "adults" | "kids", days: MealDay[], status = "draft"): MealPlan {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(weekStart)) throw new Error("week_start must be YYYY-MM-DD");
    if (!["adults", "kids"].includes(audience)) throw new Error("audience must be adults or kids");
    this.db.run(
      `INSERT INTO meal_plans(week_start, audience, status, days, updated_at) VALUES(?,?,?,?,?)
       ON CONFLICT(week_start, audience) DO UPDATE SET status=excluded.status, days=excluded.days, updated_at=excluded.updated_at`,
      weekStart, audience, status, JSON.stringify(days), nowIso(),
    );
    return this.get(weekStart, audience)!;
  }
  setStatus(weekStart: string, audience: string, status: string): void {
    this.db.run("UPDATE meal_plans SET status=?, updated_at=? WHERE week_start=? AND audience=?", status, nowIso(), weekStart, audience);
  }
  get(weekStart: string, audience: string): MealPlan | undefined {
    const r = this.db.get("SELECT * FROM meal_plans WHERE week_start=? AND audience=?", weekStart, audience);
    return r ? { weekStart: r.week_start, audience: r.audience, status: r.status, days: JSON.parse(r.days), updatedAt: r.updated_at } : undefined;
  }
  recent(limit = 8): MealPlan[] {
    return this.db.all("SELECT * FROM meal_plans ORDER BY week_start DESC, audience LIMIT ?", limit)
      .map((r) => ({ weekStart: r.week_start, audience: r.audience, status: r.status, days: JSON.parse(r.days), updatedAt: r.updated_at }));
  }
}
