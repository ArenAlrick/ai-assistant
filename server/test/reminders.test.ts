import { test } from "node:test";
import assert from "node:assert/strict";
import { Db } from "../src/db.ts";
import { easter, HOLIDAYS, nthWeekday } from "../src/holidays.ts";
import { Lists } from "../src/lists.ts";
import { Occasions } from "../src/occasions.ts";
import { Reminders } from "../src/reminders.ts";
import { SettingsStore } from "../src/settings.ts";
import { inQuietHours, zonedToUtc } from "../src/time.ts";

const TZ = "America/Detroit";
const at = (s: string) => new Date(s);

function setup() {
  const db = new Db(":memory:");
  const settings = new SettingsStore(db);
  const occasions = new Occasions(db, settings);
  const lists = new Lists(db);
  const reminders = new Reminders(db, settings, occasions, lists);
  occasions.upsertPerson({ name: "Sam", relation: "son", birthday: "01-22" });
  occasions.upsertPerson({ name: "Ava", relation: "daughter", birthday: "02-09" });
  occasions.upsertPerson({ name: "Jo", relation: "wife", birthday: "10-14" });
  occasions.upsertOccasion({ name: "Wedding anniversary", kind: "anniversary", date: "09-09" });
  return { db, settings, occasions, lists, reminders };
}

test("holiday rules", () => {
  const get = (k: string, y: number) => HOLIDAYS.find((h) => h.key === k)!.date(y);
  assert.deepEqual(get("sweetest_day", 2026), { y: 2026, m: 10, d: 17 });
  assert.deepEqual(get("sweetest_day", 2027), { y: 2027, m: 10, d: 16 });
  assert.deepEqual(get("thanksgiving", 2026), { y: 2026, m: 11, d: 26 });
  assert.deepEqual(get("mothers_day", 2027), { y: 2027, m: 5, d: 9 });
  assert.deepEqual(get("fathers_day", 2027), { y: 2027, m: 6, d: 20 });
  assert.deepEqual(get("memorial_day", 2027), { y: 2027, m: 5, d: 31 });
  assert.deepEqual(get("labor_day", 2027), { y: 2027, m: 9, d: 6 });
  assert.deepEqual(easter(2027), { y: 2027, m: 3, d: 28 });
  assert.deepEqual(easter(2026), { y: 2026, m: 4, d: 5 });
  assert.deepEqual(nthWeekday(2026, 5, 1, -1), { y: 2026, m: 5, d: 25 });
});

test("time zone conversion handles DST", () => {
  assert.equal(zonedToUtc({ y: 2026, m: 12, d: 14 }, "09:00", TZ).toISOString(), "2026-12-14T14:00:00.000Z");
  assert.equal(zonedToUtc({ y: 2027, m: 7, d: 1 }, "09:00", TZ).toISOString(), "2027-07-01T13:00:00.000Z");
  assert.equal(inQuietHours(at("2026-12-15T02:00:00Z"), TZ, "20:00", "07:00"), true); // 9 PM local
  assert.equal(inQuietHours(at("2026-12-14T15:00:00Z"), TZ, "20:00", "07:00"), false); // 10 AM local
});

test("occasions inside 60 days get exactly one current reminder each", () => {
  const { reminders, db } = setup();
  reminders.plan(at("2026-12-14T15:00:00Z")); // Mon Dec 14, 10 AM Detroit
  const occ = db.all("SELECT key FROM nudges WHERE kind='occasion' ORDER BY key").map((r) => r.key);
  // Christmas (11 days: lead 14), New Year's (18: lead 30), Sam (39: lead 60), Ava (57: lead 60)
  assert.deepEqual(occ, [
    "occasion:birthday:ava:2027:60",
    "occasion:birthday:sam:2027:60",
    "occasion:holiday:christmas:2026:14",
    "occasion:holiday:new_years_day:2027:30",
  ]);
  // Planning again is idempotent.
  assert.equal(reminders.plan(at("2026-12-14T16:00:00Z")), 0);
});

test("a later lead supersedes the earlier pending reminder", () => {
  const { reminders, db } = setup();
  reminders.plan(at("2026-12-14T15:00:00Z"));
  reminders.plan(at("2026-12-26T15:00:00Z")); // Sam's birthday now 27 days away
  const sam = db.all("SELECT key, status FROM nudges WHERE ref='birthday:sam' ORDER BY key");
  assert.deepEqual(sam.map((r) => [r.key, r.status]), [
    ["occasion:birthday:sam:2027:30", "pending"],
    ["occasion:birthday:sam:2027:60", "skipped"],
  ]);
});

test("ready plans stop follow-ups", () => {
  const { reminders, occasions, db } = setup();
  occasions.updatePlan("birthday:sam", 2027, { status: "ready" });
  reminders.plan(at("2026-12-14T15:00:00Z"));
  assert.equal(db.all("SELECT * FROM nudges WHERE ref='birthday:sam'").length, 0);
});

test("quiet hours hold reminders, the daily cap limits them, most urgent first", () => {
  const { reminders, settings } = setup();
  const delivered: string[] = [];
  reminders.onDeliver((n) => delivered.push(n.key));
  // 9 PM: quiet, nothing delivered, wake at 7 AM or within the hour.
  const wake = reminders.tick(at("2026-12-15T02:00:00Z"));
  assert.equal(delivered.length, 0);
  assert.ok(wake <= at("2026-12-15T03:00:00Z"));
  settings.update({ "notifications.maxPerDay": 2 });
  reminders.tick(at("2026-12-15T15:00:00Z")); // Tue 10 AM
  assert.equal(delivered.length, 2);
  assert.equal(delivered[0], "occasion:holiday:christmas:2026:14");
  reminders.tick(at("2026-12-15T16:00:00Z"));
  assert.equal(delivered.length, 2, "cap reached for today");
});

test("grocery check is daily, shopping check only with open items", () => {
  const { reminders, lists, db } = setup();
  reminders.plan(at("2026-12-14T15:00:00Z"));
  const keys = db.all("SELECT key FROM nudges WHERE kind LIKE 'grocery%' OR kind='shopping_check' OR kind='meal_plan' ORDER BY due_at").map((r) => r.key);
  assert.ok(keys.includes("grocery:2026-12-14"));
  assert.ok(keys.includes("grocery_list:2026-12-20"));
  assert.ok(keys.includes("shopping_check:2026-12-14"));
  assert.ok(keys.includes("meal_plan:2026-12-20"));
  const delivered: string[] = [];
  reminders.onDeliver((n) => delivered.push(n.key));
  reminders.tick(at("2026-12-14T16:00:00Z")); // Monday 11 AM (the grocery-list time), list is empty
  assert.ok(!delivered.includes("shopping_check:2026-12-14"));
  lists.add("grocery", ["milk"]);
  assert.equal(db.get("SELECT status FROM nudges WHERE key='shopping_check:2026-12-14'")!.status, "skipped");
});

test("snooze moves a reminder later", () => {
  const { reminders } = setup();
  reminders.tick(at("2026-12-14T15:00:00Z"));
  const n = reminders.active()[0];
  const s = reminders.resolve(n.id, "snooze", at("2026-12-14T15:00:00Z"));
  assert.equal(s.status, "pending");
  assert.equal(s.dueAt, "2026-12-15T15:00:00Z");
});
