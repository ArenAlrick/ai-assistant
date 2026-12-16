// Google connector: sign-in, calendars, reminders from events, and emails, against a fake Google.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type { Server } from "node:http";
import { App } from "../src/app.ts";
import { aisleOf, groupByAisle } from "../src/email.ts";
import { buildMime, SCOPE_CALENDAR, SCOPE_GMAIL, toEvent } from "../src/google.ts";
import { createHttpServer } from "../src/http.ts";
import { MemorySecrets } from "../src/secrets.ts";

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
const idToken = (email: string) => `x.${Buffer.from(JSON.stringify({ email })).toString("base64url")}.y`;
const CLIENT = "123-abc.apps.googleusercontent.com";

let app: App;
let secrets: MemorySecrets;
let calls: string[];
let tokenForms: URLSearchParams[];
let sent: { raw: string }[];
let grantedScope: string;
let events: Record<string, any[]>;
let accessN: number;

const calendarList = [
  { id: "pat@example.com", summary: "Pat", primary: true, backgroundColor: "#4285f4" },
  { id: "family123@group.calendar.google.com", summary: "Family", backgroundColor: "#0b8043" },
  { id: "en.usa#holiday@group.v.calendar.google.com", summary: "Holidays in United States", backgroundColor: "#16a765" },
  { id: "addressbook#contacts@group.v.calendar.google.com", summary: "Birthdays" },
  { id: "old@group.calendar.google.com", summary: "Old", hidden: true },
];

const googleFetch = async (url: string, init: RequestInit) => {
  const u = new URL(url);
  const method = init.method ?? "GET";
  calls.push(`${method} ${u.host}${u.pathname}`);
  if (u.host === "oauth2.googleapis.com" && u.pathname === "/token") {
    const form = new URLSearchParams(String(init.body));
    tokenForms.push(form);
    if (form.get("client_secret") !== "secret") return json({ error: "invalid_client" }, 401);
    accessN++;
    if (form.get("grant_type") === "authorization_code") {
      if (form.get("code") !== "good-code") return json({ error: "invalid_grant" }, 400);
      return json({ access_token: `at-${accessN}`, refresh_token: "rt-1", expires_in: 3600, scope: grantedScope, id_token: idToken("pat@example.com") });
    }
    return json({ access_token: `at-${accessN}`, expires_in: 3600 });
  }
  if (u.host === "oauth2.googleapis.com" && u.pathname === "/revoke") return json({});
  assert.match(String((init.headers as any).Authorization), /^Bearer at-/);
  if (u.pathname === "/calendar/v3/users/me/calendarList") return json({ items: calendarList });
  const ev = u.pathname.match(/^\/calendar\/v3\/calendars\/([^/]+)\/events$/);
  if (ev) {
    assert.equal(u.searchParams.get("singleEvents"), "true");
    return json({ items: events[decodeURIComponent(ev[1])] ?? [] });
  }
  if (u.pathname === "/gmail/v1/users/me/messages/send") {
    sent.push(JSON.parse(String(init.body)));
    return json({ id: `m${sent.length}` });
  }
  return json({ error: { message: "not found" } }, 404);
};

/** Decodes a sent message: its headers and its plain-text and HTML parts. */
function decode(raw: string) {
  const msg = Buffer.from(raw, "base64url").toString("utf8");
  const header = (name: string) => msg.match(new RegExp(`^${name}: (.*)$`, "m"))?.[1] ?? "";
  const subj = header("Subject");
  const subject = subj.startsWith("=?UTF-8?B?") ? Buffer.from(subj.slice(10, -2), "base64").toString("utf8") : subj;
  const parts = [...msg.matchAll(/Content-Type: (text\/\w+); charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n([\s\S]*?)(?:\r\n--|$)/g)]
    .map((m) => [m[1], Buffer.from(m[2].replace(/\r\n/g, ""), "base64").toString("utf8")]);
  return { to: header("To"), subject, ...Object.fromEntries(parts) as { "text/plain": string; "text/html"?: string } };
}

beforeEach(() => {
  calls = [];
  tokenForms = [];
  sent = [];
  accessN = 0;
  grantedScope = `openid ${SCOPE_CALENDAR} ${SCOPE_GMAIL} https://www.googleapis.com/auth/userinfo.email`;
  events = {};
  secrets = new MemorySecrets();
  app = new App({ dbPath: ":memory:", skillsDir: "skills", secrets, desktopNotifications: false, profilePath: "/nonexistent", googleFetch });
});
afterEach(() => app.stop());

const wizard = () => app.connectors.get("google");

/** Runs the whole wizard with the default calendar picks. */
async function connect(): Promise<void> {
  assert.equal((await wizard().submit("client", { clientId: CLIENT, clientSecret: "secret" })).next, "signin");
  const url = new URL(app.google.authorizeUrl("http://127.0.0.1:9/api/connectors/google/callback"));
  const r = await app.google.finishSignIn(new URLSearchParams({ state: url.searchParams.get("state")!, code: "good-code" }));
  assert.ok(r.ok, r.message);
  const next = await wizard().submit("signin", {});
  assert.equal(next.next, "calendars");
  const step = next.steps!.find((s) => s.id === "calendars")!;
  const done = await wizard().submit("calendars", { calendars: step.inputs![0].value! });
  assert.ok(done.done, done.error);
}

test("wizard: client details are checked, and sign-in must finish before moving on", async () => {
  assert.match((await wizard().submit("client", { clientId: "nope", clientSecret: "x" })).error!, /apps\.googleusercontent\.com/);
  assert.match((await wizard().submit("client", { clientId: CLIENT, clientSecret: "" })).error!, /client secret/);
  assert.equal((await wizard().submit("client", { clientId: CLIENT, clientSecret: "secret" })).next, "signin");
  assert.match((await wizard().submit("signin", {})).error!, /Sign in with Google/);
  assert.equal(app.google.config(), null);
});

test("sign-in link: PKCE, offline access, only calendar-read and send-mail permissions", () => {
  app.google.startSignIn(CLIENT, "secret");
  const url = new URL(app.google.authorizeUrl("http://127.0.0.1:9/cb"));
  const q = url.searchParams;
  assert.equal(url.origin + url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(q.get("client_id"), CLIENT);
  assert.equal(q.get("redirect_uri"), "http://127.0.0.1:9/cb");
  assert.equal(q.get("access_type"), "offline");
  assert.equal(q.get("code_challenge_method"), "S256");
  assert.deepEqual(q.get("scope")!.split(" ").sort(), ["email", "openid", SCOPE_CALENDAR, SCOPE_GMAIL].sort());
  assert.ok(q.get("state")!.length > 20);
});

test("full sign-in: tokens go to the keyring, Google's own calendars start unticked", async () => {
  // The code exchange sends the PKCE verifier that matches the challenge.
  assert.equal((await wizard().submit("client", { clientId: CLIENT, clientSecret: "secret" })).next, "signin");
  const url = new URL(app.google.authorizeUrl("http://127.0.0.1:9/cb"));
  const r = await app.google.finishSignIn(new URLSearchParams({ state: url.searchParams.get("state")!, code: "good-code" }));
  assert.ok(r.ok);
  const verifier = tokenForms[0].get("code_verifier")!;
  assert.equal(createHash("sha256").update(verifier).digest("base64url"), url.searchParams.get("code_challenge"));

  const next = await wizard().submit("signin", {});
  const input = next.steps!.find((s) => s.id === "calendars")!.inputs![0];
  assert.deepEqual(input.options!.map((o) => o.label), ["Pat (yours)", "Family", "Birthdays", "Holidays in United States"]);
  assert.equal(input.value, "pat@example.com,family123@group.calendar.google.com");
  assert.equal(app.google.config(), null, "nothing is saved until the last step");

  const done = await wizard().submit("calendars", { calendars: input.value! });
  assert.match(done.message!, /Connected as pat@example\.com\. Reading: Pat, Family/);
  const saved = JSON.parse((await secrets.get("google_auth"))!);
  assert.equal(saved.refreshToken, "rt-1");
  assert.equal(app.google.config()!.calendars.length, 2);
  const st = await wizard().status();
  assert.ok(st.connected);
  assert.equal(st.account, "pat@example.com");
});

test("sign-in: a reused link, a cancelled sign-in and unticked permissions all explain themselves", async () => {
  app.google.startSignIn(CLIENT, "secret");
  const state = new URL(app.google.authorizeUrl("http://127.0.0.1:9/cb")).searchParams.get("state")!;
  assert.match((await app.google.finishSignIn(new URLSearchParams({ state: "forged", code: "good-code" }))).message, /old or didn't come from this app/);
  assert.match((await app.google.finishSignIn(new URLSearchParams({ state, error: "access_denied" }))).message, /cancelled/);
  assert.match((await wizard().submit("signin", {})).error!, /cancelled/);

  grantedScope = `openid ${SCOPE_CALENDAR}`;
  const state2 = new URL(app.google.authorizeUrl("http://127.0.0.1:9/cb")).searchParams.get("state")!;
  const r = await app.google.finishSignIn(new URLSearchParams({ state: state2, code: "good-code" }));
  assert.equal(r.ok, false);
  assert.match(r.message, /permission to send email/);
});

test("change calendars without signing in again; disconnect revokes at Google", async () => {
  await connect();
  const r = await wizard().submit("change-calendars", {});
  assert.equal(r.next, "calendars");
  const input = r.steps!.find((s) => s.id === "calendars")!.inputs![0];
  assert.equal(input.value, "pat@example.com,family123@group.calendar.google.com", "starts from the current picks");
  const done = await wizard().submit("calendars", { calendars: "family123@group.calendar.google.com" });
  assert.equal(done.message, "Now reading: Family.");
  assert.deepEqual(app.google.config()!.calendars.map((c) => c.name), ["Family"]);

  await wizard().disconnect();
  assert.ok(calls.includes("POST oauth2.googleapis.com/revoke"));
  assert.equal(await secrets.get("google_auth"), null);
  assert.equal(app.google.config(), null);
});

test("events: from the chosen calendars, repeating events expanded, cancelled and declined left out, cached", async () => {
  await connect();
  events["pat@example.com"] = [
    { id: "e1", summary: "Dentist", start: { dateTime: "2026-12-16T09:00:00-05:00" }, end: { dateTime: "2026-12-16T10:00:00-05:00" }, location: "Main St", htmlLink: "https://calendar.google.com/e1" },
    { id: "e2", summary: "Cancelled thing", status: "cancelled", start: { dateTime: "2026-12-16T11:00:00-05:00" } },
    { id: "e3", summary: "Declined meeting", start: { dateTime: "2026-12-16T12:00:00-05:00" }, attendees: [{ email: "pat@example.com", self: true, responseStatus: "declined" }] },
  ];
  events["family123@group.calendar.google.com"] = [
    { id: "e4", summary: "School concert", start: { date: "2026-12-16" }, end: { date: "2026-12-17" }, attendees: [{ email: "jo@example.com", displayName: "Jo" }, { email: "room@resource", resource: true }] },
  ];
  events["en.usa#holiday@group.v.calendar.google.com"] = [{ id: "h", summary: "Holiday", start: { date: "2026-12-16" } }];
  const list = await app.google.events("2026-12-16", "2026-12-17", "America/Detroit");
  assert.deepEqual(list.map((e) => e.title), ["School concert", "Dentist"]);
  const concert = list[0];
  assert.equal(concert.allDay, true);
  assert.deepEqual(concert.who, ["Jo"]);
  assert.equal(concert.calendar, "Family");
  assert.equal(concert.color, "#0b8043");
  const dentist = list[1];
  assert.equal(dentist.source, "google");
  assert.equal(dentist.url, "https://calendar.google.com/e1");
  assert.equal(dentist.calendarId, "pat@example.com");
  const before = calls.length;
  await app.google.events("2026-12-16", "2026-12-17", "America/Detroit");
  assert.equal(calls.length, before, "second read within 10 minutes comes from the cache");
});

test("toEvent keeps an all-day event's dates as dates", () => {
  const e = toEvent({ id: "x", summary: "Trip", start: { date: "2027-01-02" }, end: { date: "2027-01-05" } }, { id: "c", name: "Cal", color: null })!;
  assert.equal(e.start, "2027-01-02");
  assert.equal(e.end, "2027-01-05");
});

test("reminders: tomorrow heads-up, planning reminders for big events, and cleanup when events go away", async () => {
  await connect();
  // Tue Dec 15 2026, 10 AM in Detroit.
  const now = new Date("2026-12-15T15:00:00Z");
  events["pat@example.com"] = [
    { id: "d1", summary: "Dentist", start: { dateTime: "2026-12-16T09:00:00-05:00" }, location: "Main St" },
    { id: "p1", summary: "Sam's birthday party", start: { dateTime: "2026-12-26T14:00:00-05:00" } },
    { id: "w1", summary: "Work lunch", start: { dateTime: "2026-12-20T12:00:00-05:00" } },
    { id: "t1", summary: "Ski trip", start: { date: "2026-12-14" }, end: { date: "2026-12-18" } },
  ];
  const made = await app.planCalendarReminders(now);
  assert.equal(made, 2);
  const pending = app.reminders.upcoming(50).filter((n) => n.key.startsWith("gcal_"));
  const tmrw = pending.find((n) => n.kind === "calendar")!;
  assert.equal(tmrw.title, "Tomorrow: 2 things on the calendar");
  assert.equal(tmrw.body, "All day: Ski trip\n9:00 AM: Dentist (Main St)", "an all-day event that runs through tomorrow counts");
  assert.equal(new Date(tmrw.dueAt).toISOString(), "2026-12-16T00:00:00.000Z"); // 7 PM Detroit
  const prep = pending.find((n) => n.kind === "event_prep")!;
  assert.equal(prep.title, "Sam's birthday party is in 11 days");
  assert.match(prep.key, /:14$/, "the 14-day lead applies at 11 days out");
  assert.equal(new Date(prep.dueAt).toISOString(), now.toISOString(), "a lead that has already started is due now");

  // The dentist moves to Friday and the trip is cancelled: the heads-up for tomorrow is dropped.
  events["pat@example.com"][0].start = { dateTime: "2026-12-18T09:00:00-05:00" };
  events["pat@example.com"].pop();
  // Force a fresh read (the cache would otherwise hold the old events).
  app.settings.update({ "calendarReminders.tomorrowTime": "19:30" });
  (app.google as any).cache.clear();
  await app.planCalendarReminders(now);
  assert.equal(app.reminders.upcoming(50).filter((n) => n.kind === "calendar").length, 0);

  // Before-each reminders are off by default; turning them on adds one per timed event.
  app.settings.update({ "calendarReminders.beforeEach": true });
  await app.planCalendarReminders(now);
  const each = app.reminders.upcoming(50).filter((n) => n.key.startsWith("gcal_event:"));
  assert.equal(each.length, 3);
  assert.equal(new Date(each.find((n) => n.title.startsWith("Dentist"))!.dueAt).toISOString(), "2026-12-18T13:00:00.000Z"); // an hour before 9 AM

  // Three days out, the 3-day lead replaces the 14-day one.
  await app.planCalendarReminders(new Date("2026-12-23T15:00:00Z"));
  const preps = app.db.all("SELECT key, status FROM nudges WHERE kind='event_prep' ORDER BY key");
  assert.deepEqual(preps.map((r) => [r.key.split(":").pop(), r.status]), [["14", "skipped"], ["3", "pending"]]);
});

test("reminders: disconnecting Google skips calendar reminders that haven't gone out", async () => {
  await connect();
  events["pat@example.com"] = [{ id: "d1", summary: "Dentist", start: { dateTime: "2026-12-16T09:00:00-05:00" } }];
  await app.planCalendarReminders(new Date("2026-12-15T15:00:00Z"));
  assert.equal(app.reminders.upcoming(50).filter((n) => n.kind === "calendar").length, 1);
  await wizard().disconnect();
  await app.planCalendarReminders(new Date("2026-12-15T15:00:00Z"));
  assert.equal(app.reminders.upcoming(50).filter((n) => n.kind === "calendar").length, 0);
});

test("meal plan email: waits for both plans, sends once, then again marked updated", async () => {
  await connect();
  const week = "2026-12-20";
  app.meals.save(week, "adults", [{ date: "2026-12-20", meal: "Chicken & rice" }, { date: "2026-12-21", meal: "Salmon" }], "approved");
  app.meals.save(week, "kids", [{ date: "2026-12-20", meal: "Nuggets" }, { date: "2026-12-21", meal: "Fish sticks", isNew: true }], "draft");
  app.lists.add("grocery", ["chicken thighs", "milk", "spaghetti"], "app");
  assert.deepEqual(await app.emailMealPlan(week), { skipped: "Waiting until every plan for the week is approved." });
  app.meals.setStatus(week, "kids", "approved");
  const r = await app.publishMealWeek(week);
  assert.deepEqual(r.email, { sent: true, to: "pat@example.com" });
  assert.deepEqual(r.skylight, { skipped: "Skylight isn't connected." });
  const m = decode(sent[0].raw);
  assert.equal(m.to, "pat@example.com");
  assert.equal(m.subject, "Dinners for the week of Sunday, December 20");
  assert.match(m["text/plain"], /Sunday, December 20\n {2}Adults: Chicken & rice\n {2}Kids: Nuggets/);
  assert.match(m["text/plain"], /Kids: Fish sticks \(new\)/);
  assert.match(m["text/plain"], /PRODUCE|MEAT AND SEAFOOD\n\[ \] chicken thighs/);
  assert.match(m["text/html"]!, /Chicken &amp; rice/);

  assert.deepEqual(await app.emailMealPlan(week), { skipped: "Already emailed." });
  app.meals.save(week, "kids", [{ date: "2026-12-20", meal: "Pizza" }], "approved");
  app.settings.update({ "meals.emailTo": "other@example.com" });
  assert.deepEqual(await app.emailMealPlan(week), { sent: true, to: "other@example.com" });
  assert.equal(decode(sent[1].raw).subject, "Dinners for the week of Sunday, December 20 (updated)");

  app.settings.update({ "meals.emailPlan": false });
  app.meals.save(week, "kids", [{ date: "2026-12-20", meal: "Tacos" }], "approved");
  assert.deepEqual(await app.emailMealPlan(week), { skipped: "Emailing the plan is turned off in Settings." });
});

test("from the Meals tab, the email waits for the grocery review; skipped nights say so", async () => {
  await connect();
  const week = "2026-12-20";
  app.meals.saveWeek(week,
    [{ date: "2026-12-20", meal: "Chicken & rice", ingredients: ["chicken thighs", "rice"] }, { date: "2026-12-21", meal: "", skip: "out" }],
    [{ date: "2026-12-20", meal: "Nuggets", ingredients: ["chicken nuggets"] }, { date: "2026-12-21", meal: "", skip: "out" }], []);
  app.meals.approve(week);
  const r = await app.publishMealWeek(week, { waitForGrocery: true });
  assert.deepEqual(r.email, { skipped: "Sent after the grocery review." });
  assert.equal(sent.length, 0);
  const c = app.mealGroceryChanges(week);
  app.applyMealGrocery(week, { add: c.add.map((a) => a.text), declined: [], remove: [] });
  assert.deepEqual(await app.emailMealPlan(week), { sent: true, to: "pat@example.com" });
  const m = decode(sent[0].raw);
  assert.match(m["text/plain"], /Monday, December 21\n {2}Adults: Eating out\n {2}Kids: Eating out/);
  assert.match(m["text/plain"], /chicken nuggets/);
});

test("grocery list email goes out with the shopping-day reminder, once", async () => {
  await connect();
  assert.deepEqual(await app.emailGroceryList("2026-12-20"), { skipped: "The grocery list is empty." });
  app.lists.add("grocery", ["bananas", "paper towels"], "app");
  // Sunday Dec 20 2026, 11 AM in Detroit: the shopping-day reminder is delivered.
  app.reminders.tick(new Date("2026-12-20T16:00:00Z"));
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(sent.length, 1);
  const m = decode(sent[0].raw);
  assert.equal(m.subject, "Grocery list for Sunday, December 20");
  assert.match(m["text/plain"], /PRODUCE\n\[ \] bananas\n\nHOUSEHOLD\n\[ \] paper towels/);
  assert.deepEqual(await app.emailGroceryList("2026-12-20"), { skipped: "Already emailed today." });
});

test("emails are skipped politely when Google isn't connected", async () => {
  assert.deepEqual(await app.emailMealPlan("2026-12-20"), { skipped: "Google isn't connected." });
  assert.deepEqual(await app.emailGroceryList("2026-12-20"), { skipped: "Google isn't connected." });
});

test("chat's calendar tool includes Google events", async () => {
  await connect();
  events["family123@group.calendar.google.com"] = [{ id: "e", summary: "Recital", start: { dateTime: "2026-12-17T18:00:00-05:00" } }];
  const { runTool } = await import("../src/tools.ts");
  const out = await runTool("view_calendar", JSON.stringify({ from: "2026-12-17", to: "2026-12-17" }), { app } as any);
  assert.match(out, /Recital \(Family\)/);
});

test("http: the sign-in link redirects to Google and the callback finishes sign-in", async () => {
  const port = 18792;
  const server: Server = createHttpServer(app, { port, webDir: "/nonexistent", version: "test" });
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", () => r()));
  try {
    const base = `http://127.0.0.1:${port}`;
    const early = await fetch(`${base}/api/connectors/google/start`, { redirect: "manual" });
    assert.equal(early.status, 400, "no sign-in started yet");
    await wizard().submit("client", { clientId: CLIENT, clientSecret: "secret" });
    let returned = 0;
    app.events.emit = ((type: string) => { if (type === "connector-return") returned++; }) as any;
    const start = await fetch(`${base}/api/connectors/google/start`, { redirect: "manual" });
    assert.equal(start.status, 302);
    const google = new URL(start.headers.get("location")!);
    assert.equal(google.searchParams.get("redirect_uri"), `${base}/api/connectors/google/callback`);
    const cb = await fetch(`${base}/api/connectors/google/callback?state=${google.searchParams.get("state")}&code=good-code`);
    assert.equal(cb.status, 200);
    assert.match(await cb.text(), /Signed in as pat@example\.com/);
    assert.equal(returned, 1, "the open wizard is told to move on");
    assert.equal((await wizard().submit("signin", {})).next, "calendars");
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("email building: aisles and a valid message", () => {
  assert.equal(aisleOf("ice cream"), "Frozen");
  assert.equal(aisleOf("peanut butter"), "Pantry");
  assert.equal(aisleOf("aluminum foil"), "Household");
  assert.equal(aisleOf("ground beef"), "Meat and seafood");
  assert.equal(aisleOf("something odd"), "Pantry");
  assert.deepEqual(groupByAisle(["milk", "apples", "rice"]).map((g) => g.aisle), ["Produce", "Pantry", "Dairy and eggs"]);
  const raw = buildMime({ from: "a@example.com", to: "a@example.com", subject: "Dîner ✨", text: "hi", html: "<p>hi</p>" });
  assert.match(raw, /^Subject: =\?UTF-8\?B\?/m);
  assert.match(raw, /multipart\/alternative/);
});
