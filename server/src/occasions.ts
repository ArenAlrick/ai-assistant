// People, personal occasions and holidays, merged into one upcoming list with plan status.
import { existsSync, readFileSync } from "node:fs";
import type { Db, Row } from "./db.ts";
import { nowIso } from "./db.ts";
import { HOLIDAYS } from "./holidays.ts";
import type { SettingsStore } from "./settings.ts";
import { type Ymd, diffDays, ymdStr } from "./time.ts";

export type Occasion = {
  key: string;            // birthday:sam | anniversary:wedding | holiday:christmas
  name: string;
  kind: "birthday" | "anniversary" | "custom" | "holiday";
  date: Ymd;              // next occurrence on or after today
  daysLeft: number;
  detail: string;         // "turns 9", "12th anniversary", couples holiday...
  planningHint: string;
  once: boolean;          // a one-time plan (drops off once its date has passed)
  plan: { status: string };  // the planning work itself (tasks, notes, budget) lives in the occasion's space
};

export type PlanStatus = "not_started" | "planning" | "ready" | "skipped";
/** A plan's old checklist, notes and budget, kept from before they moved into spaces. */
export type LegacyPlan = { key: string; year: number; status: string; notes: string; checklist: { text: string; done: boolean }[]; budget: string };

export const slug = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

function nextMonthDay(mmdd: string, today: Ymd): Ymd {
  const [m, d] = mmdd.split("-").map(Number);
  for (const y of [today.y, today.y + 1, today.y + 2, today.y + 3, today.y + 4]) {
    // Feb 29 birthdays are celebrated on Feb 28 in non-leap years.
    const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0;
    const day = m === 2 && d === 29 && !leap ? 28 : d;
    const cand = { y, m, d: day };
    if (diffDays(cand, today) >= 0) return cand;
  }
  throw new Error(`bad date ${mmdd}`);
}

const ordinal = (n: number) => n + (["th", "st", "nd", "rd"][(n % 100 > 10 && n % 100 < 14) ? 0 : n % 10 < 4 ? n % 10 : 0] ?? "th");

export class Occasions {
  private db: Db;
  private settings: SettingsStore;
  constructor(db: Db, settings: SettingsStore) {
    this.db = db;
    this.settings = settings;
  }

  /** Seed people and dates from ~/.config/ai-assistant/profile.json the first time the app runs. */
  importProfile(path: string): boolean {
    if (!existsSync(path) || this.db.getKv("profileImported", false)) return false;
    const p = JSON.parse(readFileSync(path, "utf8"));
    this.db.tx(() => {
      for (const person of p.people ?? []) this.upsertPerson(person);
      for (const o of p.occasions ?? []) this.upsertOccasion(o);
      this.db.setKv("profileImported", true);
    });
    const changes: Record<string, unknown> = {};
    if (p.user?.name) changes["general.userName"] = p.user.name;
    if (p.user?.email) changes["meals.emailTo"] = p.user.email;
    if (p.user?.timezone) changes["general.timezone"] = p.user.timezone;
    if (Object.keys(changes).length) this.settings.update(changes);
    return true;
  }

  people(): Row[] {
    return this.db.all("SELECT * FROM people ORDER BY id");
  }
  upsertPerson(p: { name: string; relation?: string; birthday?: string; birthYear?: number; notes?: string }): void {
    if (p.birthday && !/^\d{2}-\d{2}$/.test(p.birthday)) throw new Error("birthday must be MM-DD");
    this.db.run(
      `INSERT INTO people(name, relation, birthday, birth_year, notes) VALUES(?,?,?,?,?)
       ON CONFLICT(name) DO UPDATE SET relation=excluded.relation, birthday=excluded.birthday,
         birth_year=COALESCE(excluded.birth_year, people.birth_year), notes=excluded.notes`,
      p.name, p.relation ?? "", p.birthday ?? null, p.birthYear ?? null, p.notes ?? "",
    );
  }
  removePerson(name: string): void {
    this.db.run("DELETE FROM people WHERE name=?", name);
  }
  /** A yearly occasion, or a one-time one when onceYear is given (e.g. a trip in 2027). */
  upsertOccasion(o: { name: string; kind?: string; date: string; startYear?: number; onceYear?: number; key?: string }): string {
    if (!/^\d{2}-\d{2}$/.test(o.date)) throw new Error("date must be MM-DD");
    if (!o.name?.trim()) throw new Error("name is required");
    if (o.onceYear != null && !Number.isInteger(o.onceYear)) throw new Error("onceYear must be a year");
    const key = o.key ?? `${o.kind ?? "custom"}:${slug(o.name)}${o.onceYear ? `-${o.onceYear}` : ""}`;
    this.db.run(
      `INSERT INTO occasions(key, name, kind, date, start_year, once_year) VALUES(?,?,?,?,?,?)
       ON CONFLICT(key) DO UPDATE SET name=excluded.name, kind=excluded.kind, date=excluded.date,
         start_year=excluded.start_year, once_year=excluded.once_year`,
      key, o.name.trim(), o.kind ?? "custom", o.date, o.startYear ?? null, o.onceYear ?? null,
    );
    return key;
  }
  removeOccasion(key: string): void {
    this.db.run("DELETE FROM occasions WHERE key=?", key);
  }

  getPlan(key: string, year: number): { status: string } {
    const r = this.db.get("SELECT status FROM plans WHERE occasion_key=? AND year=?", key, year);
    return { status: (r?.status as string) ?? "not_started" };
  }
  /** Plans carry only their status (it drives the reminders); the planning work lives in the occasion's space. */
  updatePlan(key: string, year: number, patch: { status?: string }): void {
    const status = patch.status ?? this.getPlan(key, year).status;
    if (!["not_started", "planning", "ready", "skipped"].includes(status)) throw new Error("status must be not_started, planning, ready or skipped");
    this.db.run(
      `INSERT INTO plans(occasion_key, year, status, updated_at) VALUES(?,?,?,?)
       ON CONFLICT(occasion_key, year) DO UPDATE SET status=excluded.status, updated_at=excluded.updated_at`,
      key, year, status, nowIso(),
    );
  }
  /** Plans that still have a checklist, notes or a budget from before planning moved into spaces. */
  legacyPlans(): LegacyPlan[] {
    return this.db.all("SELECT * FROM plans WHERE checklist NOT IN ('', '[]') OR notes<>'' OR budget<>'' ORDER BY year, occasion_key").map((r) => ({
      key: r.occasion_key, year: r.year, status: r.status, notes: r.notes ?? "", budget: r.budget ?? "",
      checklist: (() => { try { return JSON.parse(r.checklist) ?? []; } catch { return []; } })(),
    }));
  }
  /** The name and month-day of an occasion, also one that's no longer upcoming in a given year. */
  describe(key: string, today: Ymd): { name: string; m: number; d: number } | undefined {
    const o = this.upcoming(today).find((x) => x.key === key);
    if (o) return { name: o.name, m: o.date.m, d: o.date.d };
    const row = this.db.get("SELECT name, date FROM occasions WHERE key=?", key);
    if (row) {
      const [m, d] = (row.date as string).split("-").map(Number);
      return { name: row.name, m, d };
    }
    return undefined;
  }

  /** Every occasion's next date, soonest first. */
  upcoming(today: Ymd): Occasion[] {
    const out: Occasion[] = [];
    const withPlan = (o: Omit<Occasion, "plan" | "once"> & { once?: boolean }): Occasion => ({ once: false, ...o, plan: this.getPlan(o.key, o.date.y) });
    for (const p of this.people()) {
      if (!p.birthday) continue;
      const date = nextMonthDay(p.birthday, today);
      const age = p.birth_year ? date.y - p.birth_year : null;
      out.push(withPlan({
        key: `birthday:${slug(p.name)}`, name: `${p.name}'s birthday`, kind: "birthday", date,
        daysLeft: diffDays(date, today), detail: age ? `turns ${age}` : "",
        planningHint: p.relation === "self" ? "anything you'd like to do" : "gift ideas, party or outing, cake, invitations",
      }));
    }
    for (const o of this.db.all("SELECT * FROM occasions")) {
      if (o.once_year) {
        // A one-time plan shows until its date has passed.
        const [m, d] = (o.date as string).split("-").map(Number);
        const date = { y: o.once_year as number, m, d };
        if (diffDays(date, today) < 0) continue;
        out.push(withPlan({ key: o.key, name: o.name, kind: o.kind, date, daysLeft: diffDays(date, today), detail: "", planningHint: "plans", once: true }));
        continue;
      }
      const date = nextMonthDay(o.date, today);
      const years = o.start_year ? date.y - o.start_year : null;
      out.push(withPlan({
        key: o.key, name: o.name, kind: o.kind, date, daysLeft: diffDays(date, today),
        detail: years ? `${ordinal(years)} year` : "",
        planningHint: o.kind === "anniversary" ? "dinner reservation, sitter, gift, maybe a getaway" : "plans",
      }));
    }
    const enabled = this.settings.get().occasions.holidays;
    for (const h of HOLIDAYS) {
      if (!enabled[h.key]) continue;
      let date = h.date(today.y);
      if (diffDays(date, today) < 0) date = h.date(today.y + 1);
      out.push(withPlan({
        key: `holiday:${h.key}`, name: h.name, kind: "holiday", date, daysLeft: diffDays(date, today),
        detail: h.couples ? "couples' holiday" : h.kidsFocus ? "big one for the kids" : "", planningHint: h.planningHint,
      }));
    }
    return out.sort((a, b) => a.daysLeft - b.daysLeft || a.name.localeCompare(b.name));
  }

  /** `extra` adds what's in the occasion's space (for example its open tasks). */
  summaryForPrompt(today: Ymd, horizonDays = 90, extra: (o: Occasion) => string = () => ""): string {
    return this.upcoming(today)
      .filter((o) => o.daysLeft <= horizonDays)
      .map((o) => `- ${o.name} (${o.key}) on ${ymdStr(o.date)}, ${o.daysLeft} days away${o.detail ? `, ${o.detail}` : ""}; plan: ${o.plan.status}${extra(o)}`)
      .join("\n");
  }
}
