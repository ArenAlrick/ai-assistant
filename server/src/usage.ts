// Spending tracker for the monthly cap. Costs come from OpenRouter's usage.cost on every response.
import type { Db } from "./db.ts";
import { nowIso } from "./db.ts";
import type { SettingsStore } from "./settings.ts";
import { localParts, zonedToUtc } from "./time.ts";

export class Spending {
  private db: Db;
  private settings: SettingsStore;
  constructor(db: Db, settings: SettingsStore) {
    this.db = db;
    this.settings = settings;
  }

  record(model: string, purpose: string, u: { prompt_tokens: number; completion_tokens: number; cost: number | null }): void {
    this.db.run("INSERT INTO usage(at, model, purpose, prompt_tokens, completion_tokens, cost_usd) VALUES(?,?,?,?,?,?)",
      nowIso(), model, purpose, u.prompt_tokens, u.completion_tokens, u.cost ?? 0);
  }

  monthStart(now = new Date()): Date {
    const tz = this.settings.get().general.timezone;
    const p = localParts(now, tz);
    return zonedToUtc({ y: p.y, m: p.m, d: 1 }, "00:00", tz);
  }

  thisMonth(now = new Date()) {
    const r = this.db.get("SELECT COALESCE(SUM(cost_usd),0) cost, COUNT(*) calls, COALESCE(SUM(prompt_tokens+completion_tokens),0) tokens FROM usage WHERE at>=?", nowIso(this.monthStart(now)))!;
    const cap = this.settings.get().models.monthlyCapUsd;
    const byPurpose = this.db.all("SELECT purpose, ROUND(SUM(cost_usd), 4) cost, COUNT(*) calls FROM usage WHERE at>=? GROUP BY purpose", nowIso(this.monthStart(now)));
    return { costUsd: r.cost as number, calls: r.calls as number, tokens: r.tokens as number, capUsd: cap, percent: cap > 0 ? (100 * (r.cost as number)) / cap : 0, byPurpose };
  }

  /** Throws when the cap is reached. Returns a warning string when past the warning level. */
  check(now = new Date()): string | null {
    const m = this.thisMonth(now);
    const s = this.settings.get().models;
    if (s.monthlyCapUsd > 0 && m.costUsd >= s.monthlyCapUsd) {
      throw new Error(`This month's AI spending reached the $${s.monthlyCapUsd} cap ($${m.costUsd.toFixed(2)} used). Raise the cap in Settings > Models and spending to keep going.`);
    }
    return m.percent >= s.warnAtPercent ? `Heads up: $${m.costUsd.toFixed(2)} of your $${s.monthlyCapUsd} monthly AI budget is used.` : null;
  }
}
