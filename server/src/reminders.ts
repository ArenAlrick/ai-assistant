// Proactive prompts ("nudges"): planned from settings + occasions, delivered by the scheduler while
// respecting quiet hours and the daily cap. Every nudge has an idempotency key, so planning can run
// as often as we like without duplicates.
import type { Db, Row } from "./db.ts";
import { nowIso } from "./db.ts";
import type { Lists } from "./lists.ts";
import type { Occasions } from "./occasions.ts";
import type { SettingsStore } from "./settings.ts";
import type { CalendarEvent } from "./skylight.ts";
import { addDays, diffDays, formatDay, parseYmd, inQuietHours, localDate, quietEndsAt, weekday, ymdStr, zonedToUtc, type Ymd } from "./time.ts";

const DAY_INDEX: Record<string, number> = { sunday: 0, monday: 1, tuesday: 2, wednesday: 3, thursday: 4, friday: 5, saturday: 6 };

export type Nudge = {
  id: number; key: string; kind: string; ref: string | null; title: string; body: string;
  priority: number; dueAt: string; status: string; deliveredAt: string | null;
};
const toNudge = (r: Row): Nudge => ({
  id: r.id, key: r.key, kind: r.kind, ref: r.ref, title: r.title, body: r.body, priority: r.priority,
  dueAt: r.due_at, status: r.status, deliveredAt: r.delivered_at,
});

type Draft = { key: string; kind: string; ref?: string; title: string; body: string; priority: number; due: Date; expires?: Date; condition?: string };

export class Reminders {
  private listeners: ((n: Nudge) => void)[] = [];
  private db: Db;
  private settings: SettingsStore;
  private occasions: Occasions;
  private lists: Lists;
  constructor(db: Db, settings: SettingsStore, occasions: Occasions, lists: Lists) {
    this.db = db;
    this.settings = settings;
    this.occasions = occasions;
    this.lists = lists;
  }

  onDeliver(fn: (n: Nudge) => void): void {
    this.listeners.push(fn);
  }

  /** A one-off alert (for example a failed backup). Delivered like any nudge, after quiet hours. */
  alert(a: { key: string; kind: string; title: string; body: string; priority?: number }, now: Date = new Date()): boolean {
    return this.insert({ ...a, priority: a.priority ?? 3, due: now });
  }

  private insert(d: Draft): boolean {
    return this.db.run(
      `INSERT OR IGNORE INTO nudges(key, kind, ref, title, body, priority, due_at, expires_at, condition) VALUES(?,?,?,?,?,?,?,?,?)`,
      d.key, d.kind, d.ref ?? null, d.title, d.body, d.priority, nowIso(d.due), d.expires ? nowIso(d.expires) : null, d.condition ?? null,
    ).changes > 0;
  }

  /** Create any nudges that are due within the next week. Safe to call any time. */
  plan(now: Date = new Date()): number {
    const s = this.settings.get();
    const tz = s.general.timezone;
    const today = localDate(now, tz);
    let created = 0;
    const endOfDay = (d: Ymd) => zonedToUtc(addDays(d, 1), "00:00", tz);

    for (let i = 0; i < 7; i++) {
      const day = addDays(today, i);
      const ds = ymdStr(day);
      const wd = weekday(day);
      created += +this.insert({
        key: `grocery:${ds}`, kind: "grocery", title: "Anything for the grocery list?",
        body: "Tell me anything you're out of or need this week, and I'll add it to the shared list.",
        priority: 6, due: zonedToUtc(day, s.meals.groceryCheckTime, tz), expires: endOfDay(day),
      });
      if (wd === DAY_INDEX[s.meals.groceryListDay]) {
        created += +this.insert({
          key: `grocery_list:${ds}`, kind: "grocery_list", title: "Shopping day: here's the grocery list",
          body: "Here's what's on the list. Anything to add before you go?",
          priority: 3, due: zonedToUtc(day, s.meals.groceryListTime, tz), expires: endOfDay(day),
        });
      }
      if (wd === DAY_INDEX[s.meals.shoppingCheckDay]) {
        created += +this.insert({
          key: `shopping_check:${ds}`, kind: "shopping_check", title: "Shopping today?",
          body: "There are still items on the grocery list. Are you going today?",
          priority: 4, due: zonedToUtc(day, s.meals.groceryListTime, tz), expires: endOfDay(day), condition: "grocery_open",
        });
      }
      if (wd === DAY_INDEX[s.meals.planDay]) {
        const weekStart = addDays(day, (7 - wd) % 7); // the first Sunday on or after the planning day
        created += +this.insert({
          key: `meal_plan:${ymdStr(weekStart)}`, kind: "meal_plan", ref: ymdStr(weekStart),
          title: wd === 0 ? "Plan this week's dinners?" : "Plan next week's dinners?",
          body: `Want me to draft dinners for the week of ${formatDay(weekStart)}, one menu for the adults and one for the kids? Open the Meals tab to plan, swap and approve.`,
          priority: 3, due: zonedToUtc(day, s.meals.planTime, tz), expires: zonedToUtc(addDays(day, 2), "00:00", tz),
        });
      }
    }

    created += this.planOccasions(now, today);
    return created;
  }

  private planOccasions(now: Date, today: Ymd): number {
    const s = this.settings.get();
    const tz = s.general.timezone;
    const first = s.occasions.firstReminderDays;
    const leads = [first, ...s.occasions.followUpDays.filter((d) => d < first)].sort((a, b) => b - a);
    let created = 0;
    for (const o of this.occasions.upcoming(today)) {
      if (o.daysLeft > first || o.daysLeft < 0) continue;
      const year = o.date.y;
      const prefix = `occasion:${o.key}:${year}:`;
      if (o.plan.status === "ready" || o.plan.status === "skipped") {
        this.db.run("UPDATE nudges SET status='skipped', resolved_at=? WHERE key LIKE ? AND status='pending'", nowIso(now), prefix + "%");
        continue;
      }
      // The lead that applies today: the smallest lead >= daysLeft. Older leads are superseded.
      const lead = [...leads].reverse().find((l) => l >= o.daysLeft);
      if (lead == null) continue;
      const dueDay = addDays(o.date, -lead);
      const atTime = zonedToUtc(dueDay, s.occasions.reminderTime, tz);
      const due = atTime < now ? now : atTime;
      const when = o.daysLeft === 0 ? "today" : o.daysLeft === 1 ? "tomorrow" : `in ${o.daysLeft} days`;
      const status = o.plan.status === "planning" ? "You've started planning. What's left to do?" : `Want to start planning? Think about: ${o.planningHint.replace(/[.?!]+$/, "")}.`;
      const inserted = this.insert({
        key: `${prefix}${lead}`, kind: "occasion", ref: o.key,
        title: `${o.name} is ${when}`,
        body: `${formatDay(o.date)}${o.detail ? ` (${o.detail})` : ""}. ${status}`,
        priority: Math.min(9, Math.floor(o.daysLeft / 7)), due,
      });
      if (inserted) {
        created++;
        this.db.run("UPDATE nudges SET status='skipped', resolved_at=? WHERE key LIKE ? AND key<>? AND status='pending'",
          nowIso(now), prefix + "%", `${prefix}${lead}`);
      }
    }
    return created;
  }

  /**
   * Reminders from calendar events (Google), given the events from today through the furthest
   * planning lead. Safe to run again with fresh events: a reminder whose event changed gets the new
   * wording, and pending ones whose event is gone (or whose kind was turned off) are skipped.
   * Returns how many reminders were created.
   */
  planCalendar(events: CalendarEvent[], now: Date = new Date()): number {
    const s = this.settings.get();
    const tz = s.general.timezone;
    const c = s.calendarReminders;
    const today = localDate(now, tz);
    const tomorrow = addDays(today, 1);
    const wanted = new Set<string>();
    let created = 0;
    const put = (d: Draft) => {
      wanted.add(d.key);
      created += +this.upsert(d);
    };
    const dayOf = (e: CalendarEvent) => (e.allDay ? parseYmd(e.start.slice(0, 10)) : localDate(new Date(e.start), tz));
    const clock = (e: CalendarEvent) => new Date(e.start).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz });
    const line = (e: CalendarEvent) => `${e.allDay ? "All day" : clock(e)}: ${e.title}${e.location ? ` (${e.location})` : ""}`;

    if (c.tomorrow) {
      // An all-day event that started earlier but runs through tomorrow counts too.
      const tmrw = events.filter((e) => {
        const first = dayOf(e);
        if (e.allDay && e.end) return diffDays(tomorrow, first) >= 0 && diffDays(parseYmd(e.end.slice(0, 10)), tomorrow) > 0;
        return diffDays(first, tomorrow) === 0;
      });
      if (tmrw.length) put({
        key: `gcal_tomorrow:${ymdStr(tomorrow)}`, kind: "calendar", ref: ymdStr(tomorrow),
        title: tmrw.length === 1 ? `Tomorrow: ${tmrw[0].title}` : `Tomorrow: ${tmrw.length} things on the calendar`,
        body: tmrw.map(line).join("\n"),
        priority: 4, due: zonedToUtc(today, c.tomorrowTime, tz), expires: zonedToUtc(tomorrow, "00:00", tz),
      });
    }

    if (c.beforeEach) {
      for (const e of events) {
        if (e.allDay) continue;
        const start = new Date(e.start);
        if (start <= now) continue;
        const due = new Date(start.getTime() - c.beforeMinutes * 60_000);
        put({
          key: `gcal_event:${e.calendarId ?? ""}:${e.id}:${e.start}`, kind: "calendar", ref: e.id,
          title: `${e.title} at ${clock(e)}`, body: e.location ? `At ${e.location}.` : `Coming up at ${clock(e)}.`,
          priority: 2, due: due < now ? now : due, expires: start,
        });
      }
    }

    if (c.prep && c.prepWords.length) {
      const words = new RegExp(`\\b(${c.prepWords.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "i");
      const leads = [...c.prepDays].sort((a, b) => b - a);
      for (const e of events) {
        if (!words.test(e.title)) continue;
        const day = dayOf(e);
        const daysLeft = diffDays(day, today);
        if (daysLeft <= 0) continue;
        const lead = [...leads].reverse().find((l) => l >= daysLeft); // the smallest lead that has started
        if (lead == null) continue;
        const atTime = zonedToUtc(addDays(day, -lead), s.occasions.reminderTime, tz);
        const when = daysLeft === 1 ? "tomorrow" : `in ${daysLeft} days`;
        put({
          key: `gcal_prep:${e.calendarId ?? ""}:${e.id}:${ymdStr(day)}:${lead}`, kind: "event_prep", ref: e.id,
          title: `${e.title} is ${when}`,
          body: `${formatDay(day)}${e.allDay ? "" : ` at ${clock(e)}`}${e.location ? `, ${e.location}` : ""}. Want help getting ready? I can make a to-do list for it.`,
          priority: Math.min(9, Math.floor(daysLeft / 7) + 2), due: atTime < now ? now : atTime,
        });
      }
    }

    // Pending calendar reminders that no longer match an event (moved, deleted, turned off, or an
    // earlier planning lead once a later one starts).
    for (const r of this.db.all("SELECT id, key FROM nudges WHERE status='pending' AND (key LIKE 'gcal_tomorrow:%' OR key LIKE 'gcal_event:%' OR key LIKE 'gcal_prep:%')")) {
      if (!wanted.has(r.key)) this.db.run("UPDATE nudges SET status='skipped', resolved_at=? WHERE id=?", nowIso(now), r.id);
    }
    return created;
  }

  /** Inserts a reminder, or refreshes the wording of one that's still pending. True if it's new. */
  private upsert(d: Draft): boolean {
    if (this.insert(d)) return true;
    this.db.run("UPDATE nudges SET title=?, body=? WHERE key=? AND status='pending'", d.title, d.body, d.key);
    return false;
  }

  private deliveredToday(now: Date): number {
    const tz = this.settings.get().general.timezone;
    const start = zonedToUtc(localDate(now, tz), "00:00", tz);
    return this.db.get("SELECT COUNT(*) n FROM nudges WHERE delivered_at>=?", nowIso(start))!.n as number;
  }

  private conditionHolds(cond: string | null): boolean {
    if (cond === "grocery_open") return this.lists.openCount("grocery") > 0;
    return true;
  }

  /**
   * Deliver what is due, honoring quiet hours and the daily cap (most urgent first).
   * Returns when the scheduler should next wake up.
   */
  tick(now: Date = new Date()): Date {
    const s = this.settings.get();
    const tz = s.general.timezone;
    const n = s.notifications;
    this.plan(now);
    this.db.run("UPDATE nudges SET status='skipped', resolved_at=? WHERE status='pending' AND expires_at IS NOT NULL AND expires_at<=?", nowIso(now), nowIso(now));

    const hourLater = new Date(now.getTime() + 3_600_000);
    if (inQuietHours(now, tz, n.quietStart, n.quietEnd)) {
      const end = quietEndsAt(now, tz, n.quietEnd);
      return end < hourLater ? end : hourLater;
    }
    let remaining = n.maxPerDay - this.deliveredToday(now);
    const due = this.db.all("SELECT * FROM nudges WHERE status='pending' AND due_at<=? ORDER BY priority, due_at", nowIso(now));
    for (const r of due) {
      if (remaining <= 0) break;
      if (!this.conditionHolds(r.condition)) {
        this.db.run("UPDATE nudges SET status='skipped', resolved_at=? WHERE id=?", nowIso(now), r.id);
        continue;
      }
      this.db.run("UPDATE nudges SET status='delivered', delivered_at=? WHERE id=?", nowIso(now), r.id);
      remaining--;
      const nudge = toNudge({ ...r, status: "delivered", delivered_at: nowIso(now) });
      for (const l of this.listeners) l(nudge);
    }
    const next = this.db.get("SELECT MIN(due_at) t FROM nudges WHERE status='pending' AND due_at>?", nowIso(now))?.t as string | undefined;
    let wake = next ? new Date(next) : hourLater;
    if (remaining <= 0) {
      const tomorrow = zonedToUtc(addDays(localDate(now, tz), 1), "00:00", tz);
      if (wake < tomorrow) wake = tomorrow;
    }
    return wake < hourLater ? wake : hourLater;
  }

  active(): Nudge[] {
    return this.db.all("SELECT * FROM nudges WHERE status='delivered' ORDER BY priority, delivered_at DESC").map(toNudge);
  }
  upcoming(limit = 20): Nudge[] {
    return this.db.all("SELECT * FROM nudges WHERE status='pending' ORDER BY due_at LIMIT ?", limit).map(toNudge);
  }
  get(id: number): Nudge | undefined {
    const r = this.db.get("SELECT * FROM nudges WHERE id=?", id);
    return r ? toNudge(r) : undefined;
  }
  resolve(id: number, action: "done" | "dismiss" | "snooze", now: Date = new Date()): Nudge {
    const cur = this.get(id);
    if (!cur) throw new Error(`no reminder ${id}`);
    if (action === "snooze") {
      const due = new Date(now.getTime() + this.settings.get().notifications.snoozeHours * 3_600_000);
      this.db.run("UPDATE nudges SET status='pending', due_at=?, delivered_at=NULL, expires_at=NULL WHERE id=?", nowIso(due), id);
    } else {
      this.db.run("UPDATE nudges SET status=?, resolved_at=? WHERE id=?", action === "done" ? "done" : "dismissed", nowIso(now), id);
    }
    return this.get(id)!;
  }
}
