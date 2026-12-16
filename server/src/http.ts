// HTTP API + static UI on node:http (no framework, so the idle footprint stays small).
// Security: binds to 127.0.0.1 only; rejects foreign Host headers (DNS rebinding) and requires a
// custom header on every write (blocks cross-site requests from web pages). Remote access (iPhone)
// arrives through `tailscale serve` on the computer's private *.ts.net address and must carry a PIN
// sign-in cookie. Phones can't reach Connectors, the PIN, backups or the desktop window controls.
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, normalize } from "node:path";
import type { App } from "./app.ts";
import { mergeEvents } from "./calendar.ts";
import { SecretError } from "./memory.ts";
import { googleError } from "./google.ts";
import { describeShare } from "./netshare.ts";
import { SCHEMA } from "./settings.ts";
import { plainError } from "./skylight.ts";
import { focusDesktopWindow, openDesktopWindow } from "./system.ts";
import { askDesktop, inDesktopApp, tellDesktop } from "./desktop.ts";
import { localDate, ymdStr } from "./time.ts";
import { clearedCookie, PIN_LENGTH, readCookie, SESSION_COOKIE, sessionCookie, type Device } from "./remote.ts";

type Params = Record<string, string>;
/** `device` is the signed-in phone for remote requests (null on this computer). */
type Ctx = { req: IncomingMessage; res: ServerResponse; params: Params; query: URLSearchParams; body: any; remote: boolean; device: Device | null };
type Handler = (c: Ctx) => unknown | Promise<unknown>;

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".webmanifest": "application/manifest+json",
  ".woff2": "font/woff2", ".txt": "text/plain",
};

export function createHttpServer(app: App, opts: { port: number; webDir: string; version: string }): Server {
  const routes: { method: string; pattern: RegExp; keys: string[]; handler: Handler }[] = [];
  const route = (method: string, path: string, handler: Handler) => {
    const keys: string[] = [];
    const pattern = new RegExp("^" + path.replace(/:(\w+)/g, (_, k) => (keys.push(k), "([^/]+)")) + "$");
    routes.push({ method, pattern, keys, handler });
  };
  const started = Date.now();
  const today = () => localDate(new Date(), app.settings.get().general.timezone);
  const spaceOf = (ref: unknown) => {
    if (ref === undefined || ref === null || ref === "") return app.homeSpace();
    const sp = typeof ref === "number" ? app.spaces.get(ref) : app.spaces.get(String(ref));
    if (!sp) throw new HttpError(404, "There's no such space.");
    return sp;
  };
  const num = (s: string) => {
    const n = Number(s);
    if (!Number.isInteger(n)) throw new HttpError(400, "bad id");
    return n;
  };

  // --- status ---
  route("GET", "/api/health", () => ({
    ok: true, version: opts.version, uptimeSec: Math.round((Date.now() - started) / 1000),
    memoryMb: Math.round(process.memoryUsage().rss / 1048576), clients: app.events.count, appWindows: app.events.appWindowCount,
    scheduler: app.db.getKv("scheduler", null), lastDaily: app.db.getKv("lastDailyReport", null),
  }));
  // ?app=1 marks the desktop app window, which only counts when it's on this computer.
  route("GET", "/api/events", ({ req, res, query }) => (app.events.attach(res, { appWindow: query.get("app") === "1" && !isRemote(req) }), undefined));
  route("GET", "/api/bootstrap", async ({ remote, device }) => ({
    remote, device,
    settings: app.settings.get(), schema: SCHEMA,
    connectors: (await app.connectors.describe()).map((c) => ({ id: c.id, name: c.name, connected: c.status.connected })),
    usage: app.spending.thisMonth(), nudges: app.reminders.active(), grocery: app.lists.items("grocery"),
    conversationId: app.assistant.currentConversation(), spaces: app.spaces.list(),
    system: { platform: process.platform, desktopApp: inDesktopApp(), version: opts.version },
    welcome: remote ? false : await needsWelcome(),
  }));

  // --- welcome wizard (a new install: name, time zone and OpenRouter key, then the interview) ---
  async function needsWelcome(): Promise<boolean> {
    if (app.db.getKv("welcome:done", false)) return false;
    const named = !!app.settings.get().general.userName.trim();
    const keyed = !!(await app.secrets.get("openrouter_api_key").catch(() => null));
    if (named && keyed) {
      app.db.setKv("welcome:done", true); // an install from before the wizard existed
      return false;
    }
    return true;
  }
  route("POST", "/api/welcome/about", ({ body, remote }) => {
    if (remote) throw new HttpError(403, "Finish the welcome on the computer.");
    const userName = String(body?.userName ?? "").trim().slice(0, 80);
    if (!userName) throw new HttpError(400, "Enter your name.");
    const tz = String(body?.timezone ?? "").trim();
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: tz });
    } catch {
      throw new HttpError(400, "Pick a time zone from the list.");
    }
    app.settings.update({ "general.userName": userName, "general.assistantName": String(body?.assistantName ?? "").trim().slice(0, 40), "general.timezone": tz });
    return { ok: true };
  });
  route("POST", "/api/welcome/done", ({ remote }) => {
    if (remote) throw new HttpError(403, "Finish the welcome on the computer.");
    app.db.setKv("welcome:done", true);
    return { ok: true };
  });

  // --- chat (each space has its own running conversation) ---
  route("GET", "/api/chat", ({ query }) => {
    const id = app.assistant.currentConversation(new Date(), spaceOf(query.get("space")).id);
    return { conversationId: id, messages: app.assistant.history(id) };
  });
  route("GET", "/api/chat/:id", ({ params }) => ({ conversationId: num(params.id), messages: app.assistant.history(num(params.id)) }));
  route("POST", "/api/chat", async ({ body }) => {
    const text = String(body?.text ?? "").trim();
    if (!text) throw new HttpError(400, "Say something first.");
    if (text.length > 20_000) throw new HttpError(413, "That message is too long.");
    return app.assistant.chat(text, { nudgeId: body.nudgeId ? Number(body.nudgeId) : undefined, spaceId: spaceOf(body.space).id });
  });
  route("POST", "/api/chat/new", ({ body }) => {
    const sp = spaceOf(body?.space);
    app.db.run("UPDATE conversations SET closed=1 WHERE closed=0 AND space_id=?", sp.id);
    return { conversationId: app.assistant.currentConversation(new Date(), sp.id) };
  });
  route("GET", "/api/conversations", () => app.db.all("SELECT id, title, started_at, last_at, turns, closed FROM conversations ORDER BY id DESC LIMIT 100"));

  // --- reminders ---
  route("GET", "/api/nudges", () => ({ active: app.reminders.active(), upcoming: app.reminders.upcoming(30) }));
  route("POST", "/api/nudges/:id", ({ params, body }) => {
    if (!["done", "dismiss", "snooze"].includes(body?.action)) throw new HttpError(400, "action must be done, dismiss or snooze");
    const n = app.reminders.resolve(num(params.id), body.action);
    app.events.emit("nudges", {});
    app.wakeScheduler();
    return n;
  });

  // --- spaces ---
  route("GET", "/api/spaces", ({ query }) => app.spaces.list({ archived: query.get("all") === "1" }));
  route("POST", "/api/spaces", ({ body }) => app.spaces.create({
    name: String(body?.name ?? ""), color: body?.color, date: body?.date || null, description: body?.description ?? "", budget: body?.budget ?? "",
  }));
  route("GET", "/api/spaces/:slug", ({ params }) => {
    const sp = spaceOf(params.slug);
    return {
      space: sp,
      lists: app.lists.all({ spaceId: sp.id }).map((l) => ({ ...l, items: app.lists.items(l.key, true) })),
      notes: app.memory.list({ spaceId: sp.id, limit: 200 }),
    };
  });
  route("PATCH", "/api/spaces/:slug", ({ body, params }) => app.spaces.update(spaceOf(params.slug).id, body ?? {}));
  route("POST", "/api/spaces/:slug/archive", ({ body, params }) => app.spaces.setArchived(spaceOf(params.slug).id, body?.archived !== false));

  // --- lists (keys are "grocery" or "<space>:<list>") ---
  route("GET", "/api/lists", ({ query }) => app.listsBySpace({ archived: query.get("all") === "1", items: query.get("items") === "1" }));
  route("POST", "/api/lists", async ({ body }) => {
    const sp = spaceOf(body?.space);
    const list = app.lists.create(sp.id, sp.slug, String(body?.title ?? ""));
    if (body?.sync && app.skylight.config()) await app.skylight.enableList(list.key).catch(() => undefined);
    return app.lists.info(list.key);
  });
  route("POST", "/api/lists/sync-all", async () => {
    if (!app.skylight.config()) return { connected: false };
    return { connected: true, ...(await app.skylight.sync()) };
  });
  route("GET", "/api/lists/:key", ({ params, query }) => app.lists.items(params.key, query.get("all") === "1"));
  route("PATCH", "/api/lists/:key", ({ params, body }) => (app.lists.rename(params.key, String(body?.title ?? "")), app.lists.info(params.key)));
  route("DELETE", "/api/lists/:key", ({ params }) => {
    if (app.skylight.isLinked(params.key) && params.key !== "grocery") app.skylight.disableList(params.key);
    app.lists.delete(params.key);
    return { ok: true };
  });
  route("POST", "/api/lists/:key", ({ params, body }) => ({ added: app.lists.add(params.key, [].concat(body?.items ?? []), "app") }));
  route("POST", "/api/lists/:key/check", ({ params, body }) => ({ changed: app.lists.check(params.key, [].concat(body?.ids ?? []).map(Number), body?.done !== false) }));
  route("POST", "/api/lists/:key/move", ({ params, body }) => ({ moved: app.lists.move(params.key, String(body?.to ?? ""), [].concat(body?.ids ?? []).map(Number)) }));
  route("DELETE", "/api/lists/:key/items/:id", ({ params }) => ({ removed: app.lists.remove(params.key, [num(params.id)]) }));
  route("POST", "/api/lists/:key/sync", async ({ params, body }) => {
    if (!app.skylight.config()) return { connected: false };
    if (body?.sync === true) return { connected: true, ...(await app.skylight.enableList(params.key)) };
    if (body?.sync === false) return (app.skylight.disableList(params.key), { connected: true, sync: false });
    if (!app.skylight.isLinked(params.key)) return { connected: true, linked: false };
    return { connected: true, ...(await app.skylight.sync()) };
  });
  route("POST", "/api/lists/:key/clear-done", ({ params }) => ({ cleared: app.lists.clearDone(params.key) }));

  // --- people, occasions, plans ---
  // Each occasion with its space (if planning has started): the budget, open tasks, and the words in
  // its lists and notes so the Plans search can find them.
  route("GET", "/api/occasions", () => {
    const bySpace = app.spaces.byOccasion();
    return app.occasions.upcoming(today()).map((o) => {
      const sp = bySpace.get(`${o.key}:${o.date.y}`);
      if (!sp) return { ...o, space: null, budget: "", openTasks: 0, searchText: [], lastYearTodo: null };
      const lists = app.lists.all({ spaceId: sp.id });
      const todo = app.todoList(sp, false);
      return {
        ...o, space: sp.slug, budget: sp.budget,
        openTasks: todo ? lists.find((l) => l.key === todo)!.open : 0,
        searchText: [
          ...lists.flatMap((l) => [l.title, ...app.lists.items(l.key, true).map((i) => i.text as string)]),
          ...app.memory.list({ spaceId: sp.id, limit: 200 }).map((m) => m.content),
        ],
        lastYearTodo: app.lastYearTodo(o.key, o.date.y) ?? null,
      };
    });
  });
  route("GET", "/api/people", () => app.occasions.people());
  route("POST", "/api/people", ({ body }) => (app.occasions.upsertPerson(body), app.wakeScheduler(), { ok: true }));
  route("DELETE", "/api/people/:name", ({ params }) => (app.occasions.removePerson(decodeURIComponent(params.name)), { ok: true }));
  route("POST", "/api/occasions", ({ body }) => {
    const key = app.occasions.upsertOccasion(body);
    app.wakeScheduler();
    return { key };
  });
  route("DELETE", "/api/occasions/:key", ({ params }) => (app.removeOccasion(decodeURIComponent(params.key)), { ok: true }));
  route("POST", "/api/plans/:key/:year", ({ params, body }) => {
    const space = app.updatePlan(decodeURIComponent(params.key), num(params.year), { status: body?.status });
    return { ...app.occasions.getPlan(decodeURIComponent(params.key), num(params.year)), space: space ?? null };
  });
  // Start planning: the plan gets its space (and "planning" if it hadn't started).
  route("POST", "/api/plans/:key/:year/start", ({ params }) => {
    const key = decodeURIComponent(params.key);
    const space = app.startPlan(key, num(params.year));
    if (!space) throw new HttpError(404, "No such plan.");
    return { ...app.occasions.getPlan(key, num(params.year)), space, todo: app.todoList(space) };
  });
  route("POST", "/api/plans/:key/:year/copy-last-year", ({ params }) => {
    const copied = app.copyLastYearTodo(decodeURIComponent(params.key), num(params.year));
    app.events.emit("plans", {});
    return { copied };
  });

  // --- memory ---
  route("GET", "/api/memory", ({ query }) => {
    const q = query.get("q");
    return q ? app.memory.search(q, 200) : app.memory.list({ subject: query.get("subject") ?? undefined, kind: query.get("kind") ?? undefined });
  });
  route("GET", "/api/memory/log", () => app.memory.log(200));
  // A memory with a password or card number in it is refused with a plain 400.
  const memoryTry = <T>(fn: () => T): T => {
    try {
      return fn();
    } catch (e) {
      if (e instanceof SecretError) throw new HttpError(400, e.message);
      throw e;
    }
  };
  route("POST", "/api/memory", ({ body }) => memoryTry(() => app.memory.save({ ...body, source: "app" }).memory));
  route("PATCH", "/api/memory/:id", ({ params, body }) => memoryTry(() => app.memory.update(num(params.id), body ?? {})));

  // --- Get to know me (the onboarding interview) and privacy ---
  const interviewTry = <T>(fn: () => T): T => {
    try {
      return memoryTry(fn);
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(400, (e as Error).message);
    }
  };
  const interviewChanged = <T>(v: T): T => (app.events.emit("memory", { action: "interview" }), v);
  route("GET", "/api/about-you", () => app.aboutYou.get());
  route("POST", "/api/about-you/:id/status", ({ params, body }) => interviewTry(() => interviewChanged(app.aboutYou.mark(params.id, body?.status))));
  route("POST", "/api/about-you/:id/answers", ({ params, body }) => interviewTry(() => interviewChanged(app.aboutYou.saveForm(params.id, body?.answers ?? {}))));
  route("POST", "/api/about-you/health", ({ body }) => interviewChanged(app.aboutYou.setHealth(body?.on === true)));
  route("POST", "/api/about-you/hidden", ({ body }) => interviewChanged(app.aboutYou.setHidden(body?.hidden === true)));
  route("GET", "/api/privacy", () => app.privacyStatus());
  route("DELETE", "/api/memory/:id", ({ params }) => app.memory.delete(num(params.id)) ?? { ok: false });

  // --- meals ---
  // Meal routes report problems as 400s with a plain message the Meals tab can show.
  const mealsTry = async <T>(fn: () => T | Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if (e instanceof HttpError) throw e;
      throw new HttpError(400, (e as Error).message);
    }
  };
  const week = (s: string) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new HttpError(400, "week must be YYYY-MM-DD");
    return s;
  };
  route("GET", "/api/meals", () => app.meals.recent(8));
  route("GET", "/api/meals/overview", () => {
    const target = app.mealTargetWeek();
    return {
      target, current: app.mealCurrentWeek(),
      weeks: app.meals.weeks(6).map((w) => app.mealWeekView(w)),
      // New foods from nights already past that nobody has said how they went.
      feedbackDue: app.meals.feedbackDue(target, 3).filter((f) => f.date < ymdStr(localDate(new Date(), app.settings.get().general.timezone))),
      prefsStarted: app.mealPrefs.get().started,
      skylight: !!app.skylight.config(),
    };
  });
  route("GET", "/api/meals/preferences", () => app.mealPrefs.get());
  route("POST", "/api/meals/preferences", ({ body }) => mealsTry(() => app.mealPrefs.update(body ?? {})));
  route("POST", "/api/meals/plan", ({ body }) => mealsTry(async () => {
    const w = await app.mealPlanner.plan(week(String(body?.weekStart ?? app.mealTargetWeek())));
    app.events.emit("meals", { weekStart: w.weekStart });
    return app.mealWeekView(w);
  }));
  route("POST", "/api/meals/:week/approve", ({ params }) => mealsTry(async () => {
    const w = app.meals.approve(week(params.week));
    app.events.emit("meals", { weekStart: w.weekStart });
    const published = await app.publishMealWeek(w.weekStart, { waitForGrocery: true });
    return { week: app.mealWeekView(app.meals.week(w.weekStart)!), ...published, grocery: app.mealGroceryChanges(w.weekStart) };
  }));
  route("POST", "/api/meals/:week/night", ({ params, body }) => mealsTry(async () => {
    const r = await app.changeMealNight(week(params.week), body ?? {});
    return { ...r, week: app.mealWeekView(r.week) };
  }));
  route("POST", "/api/meals/:week/ideas", ({ params, body }) => mealsTry(async () => ({
    ideas: await app.mealPlanner.ideas(week(params.week), body?.audience === "kids" ? "kids" : "adults", String(body?.date ?? ""), Array.isArray(body?.exclude) ? body.exclude.map(String) : []),
  })));
  route("GET", "/api/meals/:week/grocery", ({ params }) => mealsTry(() => app.mealGroceryChanges(week(params.week))));
  route("POST", "/api/meals/:week/grocery", ({ params, body }) => mealsTry(() => {
    const list = (v: unknown) => (Array.isArray(v) ? v.map(String).filter((x) => x.trim()) : []);
    return app.applyMealGrocery(week(params.week), { add: list(body?.add), declined: list(body?.declined), remove: list(body?.remove) });
  }));
  // Called when the grocery review closes: emails the approved week (never twice for the same plan).
  route("POST", "/api/meals/:week/email", ({ params }) => mealsTry(() => app.emailMealPlan(week(params.week))));
  route("POST", "/api/meals/:week/feedback", ({ params, body }) => mealsTry(() => {
    const result = String(body?.result);
    if (!["liked", "okay", "refused"].includes(result)) throw new HttpError(400, "result must be liked, okay or refused");
    app.mealFeedback(week(params.week), String(body?.date ?? ""), result as "liked" | "okay" | "refused");
    return { ok: true };
  }));
  route("POST", "/api/meals/:week/prep", ({ params, body }) => mealsTry(() => {
    app.meals.setPrep(week(params.week), Array.isArray(body?.prep) ? body.prep.map(String) : []);
    app.events.emit("meals", { weekStart: params.week });
    return app.mealWeekView(app.meals.week(params.week)!);
  }));
  route("POST", "/api/meals/:week/:audience/status", async ({ params, body }) => {
    const status = String(body?.status);
    app.meals.setStatus(params.week, params.audience, status);
    if (status !== "approved") return { ok: true };
    // Approving the plan sends the week's dinners to Skylight and emails the plan (each when connected and turned on).
    return { ok: true, ...(await app.publishMealWeek(params.week)) };
  });
  route("POST", "/api/meals/:week/send-to-skylight", async ({ params }) => {
    try {
      return await app.sendMealsToSkylight(params.week);
    } catch (e) {
      return { error: plainError(e) };
    }
  });

  // --- calendar ---
  route("GET", "/api/calendar/events", async ({ query }) => {
    const from = query.get("from") ?? "";
    const to = query.get("to") ?? "";
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) throw new HttpError(400, "from and to must be YYYY-MM-DD");
    const tz = app.settings.get().general.timezone;
    // Both calendars load at once; one failing still shows the other, with a note about the failure.
    const load = async <T>(connected: boolean, get: () => Promise<T[]>, why: (e: unknown) => string) => {
      if (!connected) return { status: { connected: false }, events: [] as T[] };
      try {
        return { status: { connected: true }, events: await get() };
      } catch (e) {
        return { status: { connected: true, error: why(e) }, events: [] as T[] };
      }
    };
    const [google, skylight] = await Promise.all([
      load(!!app.google.config(), () => app.google.events(from, to, tz), googleError),
      load(!!app.skylight.config(), () => app.skylight.events(from, to, tz), plainError),
    ]);
    return { sources: { google: google.status, skylight: skylight.status }, events: mergeEvents(google.events, skylight.events) };
  });

  // --- settings ---
  route("GET", "/api/settings", () => ({ settings: app.settings.get(), schema: SCHEMA }));
  route("PATCH", "/api/settings", ({ body, remote }) => {
    if (remote && Object.keys(body?.changes ?? {}).some((k) => k.startsWith("backups."))) throw new HttpError(403, "Backup settings can only be changed on the computer.");
    if (remote && Object.keys(body?.changes ?? {}).some((k) => k.startsWith("agents."))) throw new HttpError(403, "Coding team settings can only be changed on the computer.");
    try {
      return { settings: app.settings.update(body?.changes ?? {}) };
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
  });

  // --- connectors ---
  route("GET", "/api/connectors", () => app.connectors.describe());
  route("POST", "/api/connectors/:id/submit", ({ params, body }) => app.connectors.get(params.id).submit(String(body?.step ?? ""), body?.inputs ?? {}));
  route("POST", "/api/connectors/:id/test", ({ params }) => app.connectors.get(params.id).test());
  route("POST", "/api/connectors/:id/disconnect", async ({ params }) => (await app.connectors.get(params.id).disconnect(), { ok: true }));
  // Google sign-in: the wizard's "Sign in with Google" link starts here, and Google sends the browser back to the callback.
  const googleRedirect = `http://127.0.0.1:${opts.port}/api/connectors/google/callback`;
  route("GET", "/api/connectors/google/start", ({ res }) => {
    try {
      res.writeHead(302, { Location: app.google.authorizeUrl(googleRedirect), "Cache-Control": "no-store" });
      res.end();
    } catch (e) {
      htmlPage(res, 400, "Google sign-in", (e as Error).message);
    }
  });
  route("GET", "/api/connectors/google/callback", async ({ res, query }) => {
    const r = await app.google.finishSignIn(query);
    htmlPage(res, r.ok ? 200 : 400, r.ok ? "Signed in to Google" : "Google sign-in didn't finish", r.message);
  });
  route("GET", "/api/models", () => app.db.getKv("openrouter:models", { at: null, models: [] }));

  // --- Phones: PIN sign-in, signed-in phones, notifications ---
  route("GET", "/api/remote/me", ({ remote, device }) => ({
    remote, signedIn: !remote || !!device, device, hasPin: app.remote.hasPin(), lockedForSec: app.remote.lockedFor(), pinLength: PIN_LENGTH,
  }));
  route("POST", "/api/remote/login", ({ req, res, body, remote }) => {
    if (!remote) return { ok: true }; // this computer never needs the PIN
    const r = app.remote.login(String(body?.pin ?? ""), {
      userAgent: req.headers["user-agent"], tailscaleUser: String(req.headers["tailscale-user-login"] ?? "") || null,
    });
    if (!r.ok) throw new HttpError(r.retryAfterSec ? 429 : 401, r.error);
    res.setHeader("Set-Cookie", sessionCookie(r.token));
    return { ok: true, device: r.device };
  });
  route("POST", "/api/remote/logout", ({ res, device }) => {
    if (device) app.remote.signOut(device.id);
    res.setHeader("Set-Cookie", clearedCookie);
    return { ok: true };
  });
  route("GET", "/api/remote/devices", () => app.remote.devices());
  route("DELETE", "/api/remote/devices/:id", ({ params }) => ({ ok: app.remote.signOut(num(params.id)) }));
  route("GET", "/api/push/key", async () => ({ publicKey: await app.push.publicKey() }));
  route("POST", "/api/push/subscribe", ({ body, device }) => {
    if (!device) throw new HttpError(400, "Notifications are turned on from the app on the phone.");
    try {
      app.push.subscribe(device.id, body?.subscription);
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
    if (!app.settings.get().notifications.phonePush) app.settings.update({ "notifications.phonePush": true });
    app.events.emit("phones", {});
    return { ok: true };
  });
  route("POST", "/api/push/unsubscribe", ({ device }) => {
    if (device) app.push.unsubscribe(device.id);
    app.events.emit("phones", {});
    return { ok: true };
  });
  route("POST", "/api/push/test", async ({ device }) => {
    if (!device) throw new HttpError(400, "Send a test from the phone, or use Test on the Phone connector.");
    return app.push.send({ title: "Test notification", body: "Notifications from your assistant are working.", url: "/today", tag: "test", badge: app.reminders.active().length }, { sessionId: device.id });
  });
  // --- coding team ---
  route("GET", "/api/agents/status", async () => {
    const gh = await app.connectors.get("github").status();
    return { ...app.agents.status(), github: { signedIn: gh.connected, login: gh.account ?? null, detail: gh.detail ?? null } };
  });
  route("GET", "/api/agents/projects", () => app.agents.projects());
  route("GET", "/api/agents/jobs", () => app.agents.list());
  route("POST", "/api/agents/jobs", ({ body }) => {
    try {
      return app.agents.create({ request: String(body?.request ?? ""), project: body?.project, newProject: body?.newProject });
    } catch (e) {
      throw new HttpError(400, (e as Error).message);
    }
  });
  route("GET", "/api/agents/jobs/:id", async ({ params }) => {
    const id = num(params.id);
    return { job: app.agents.get(id), log: app.agents.log(id), files: await app.agents.files(id) };
  });
  const jobAction = (name: string, fn: (id: number, body: any) => unknown) =>
    route("POST", `/api/agents/jobs/:id/${name}`, async ({ params, body }) => {
      try {
        return await fn(num(params.id), body ?? {});
      } catch (e) {
        throw new HttpError(400, (e as Error).message);
      }
    });
  jobAction("answer", (id, b) => app.agents.answer(id, { choice: String(b.choice ?? ""), text: b.text ? String(b.text) : undefined }));
  jobAction("cancel", (id) => app.agents.cancel(id));
  jobAction("resume", (id) => app.agents.resume(id));
  jobAction("changes", (id, b) => app.agents.requestChanges(id, String(b.text ?? "")));
  jobAction("push", (id) => app.agents.approvePush(id));
  jobAction("pull-request", (id) => app.agents.approvePullRequest(id));
  jobAction("keep-local", (id) => app.agents.keepLocal(id));
  jobAction("discard", (id) => app.agents.discard(id));

  // --- usage, skills, backups, desktop ---
  route("GET", "/api/usage", () => app.spending.thisMonth());
  route("GET", "/api/skills", () => app.skills.list());
  route("GET", "/api/skills/:name", ({ params, query }) => ({ text: app.skills.read(params.name, query.get("file") ?? "SKILL.md") }));
  route("GET", "/api/backups", async () => {
    const n = app.backups.network();
    return {
      local: app.backups.listLocal(), network: n ? { ...n, location: describeShare(n), encrypted: await app.backups.hasPassphrase() } : null,
      status: app.backups.status(), freshInstall: app.backups.freshInstall(), restoredAt: app.db.getKv("backups:restoredAt", null),
    };
  });
  // Listed separately: it can take a few seconds while the network folder connects.
  route("GET", "/api/backups/network", async () => {
    try {
      return { items: await app.backups.listNetwork() };
    } catch (e) {
      return { items: [], error: (e as Error).message };
    }
  });
  route("POST", "/api/backups/run", () => app.backups.run());
  route("POST", "/api/backups/network/test", ({ body }) => app.backups.test(body?.config, body?.password, body?.trustNewServer === true));
  route("POST", "/api/backups/network", ({ body }) => app.backups.saveNetwork(body?.config, body?.password, body?.trustNewServer === true, body?.passphrase));
  route("DELETE", "/api/backups/network", async () => (await app.backups.removeNetwork(), { ok: true }));
  route("POST", "/api/backups/restore", ({ body }) => {
    const where = body?.where === "network" ? "network" : "local";
    return app.backups.restore(where, String(body?.name ?? ""));
  });
  route("POST", "/api/backups/fresh/dismiss", () => (app.backups.dismissFreshInstall(), { ok: true }));
  // One desktop window at a time: bring an open one forward instead of opening another.
  route("POST", "/api/desktop/open", () => {
    const focus = focusDesktopWindow();
    if (focus === "focused") return { method: "focused" };
    if (app.events.appWindowCount > 0) return (app.events.emit("attention", {}), { method: "already-open" });
    return openDesktopWindow(`http://127.0.0.1:${opts.port}`);
  });
  // Updates, in the installed desktop app: where things stand, check now, and restart to install.
  route("GET", "/api/desktop/updates", async () => (inDesktopApp() ? askDesktop("updateStatus") : { state: "unavailable" }));
  route("POST", "/api/desktop/updates/check", async () => {
    if (!inDesktopApp()) throw new HttpError(400, "Updates come through the desktop app. This copy was installed with setup.sh: run git pull and ./setup.sh to update.");
    return askDesktop("checkUpdates", {}, 60_000);
  });
  route("POST", "/api/desktop/updates/install", ({ remote }) => {
    if (remote) throw new HttpError(403, "Install updates on the computer.");
    if (!inDesktopApp()) throw new HttpError(400, "Not running in the desktop app.");
    tellDesktop({ type: "installUpdate" });
    return { ok: true };
  });
  // Used by start-assistant.sh when the window is open but can't be raised: the window flashes its title.
  route("POST", "/api/desktop/attention", () => (app.events.emit("attention", {}), { ok: true, appWindows: app.events.appWindowCount }));

  const allowedHosts = new Set([`127.0.0.1:${opts.port}`, `localhost:${opts.port}`]);
  /** Remote requests must come to the computer's private Tailscale name (`tailscale serve`). */
  const remoteHostOk = (host: string | undefined) => {
    const h = (host ?? "").replace(/:\d+$/, "").toLowerCase();
    return h.endsWith(".ts.net") || (!!app.tailscale.last?.dnsName && h === app.tailscale.last.dnsName.toLowerCase());
  };
  /** Paths a phone may use before entering the PIN. */
  const OPEN_TO_PHONES = new Set(["GET /api/remote/me", "POST /api/remote/login"]);
  /** Things that stay on the computer. */
  const COMPUTER_ONLY = [/^\/api\/connectors(\/|$)/, /^\/api\/backups(\/|$)/, /^\/api\/desktop\//, /^\/api\/remote\/devices/];

  const isRemote = (req: IncomingMessage) => {
    const addr = req.socket.remoteAddress ?? "";
    return !!req.headers["x-forwarded-for"] || !!req.headers["tailscale-user-login"] || !(addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1");
  };

  const htmlPage = (res: ServerResponse, status: number, title: string, message: string) => {
    const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    res.writeHead(status, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
    res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)}</title>` +
      `<body style="font-family:system-ui,sans-serif;max-width:32rem;margin:15vh auto;padding:0 1rem;color:#2C282C;background:#F6F1E7">` +
      `<h1 style="color:#405542">${esc(title)}</h1><p>${esc(message)}</p></body>`);
  };

  const send = (res: ServerResponse, status: number, data: unknown) => {
    if (res.headersSent) return;
    const body = JSON.stringify(data ?? null);
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
    res.end(body);
  };

  const readBody = (req: IncomingMessage): Promise<any> =>
    new Promise((resolve, reject) => {
      let size = 0;
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => {
        size += c.length;
        if (size > 1_000_000) reject(new HttpError(413, "Request too large"));
        else chunks.push(c);
      });
      req.on("end", () => {
        if (!chunks.length) return resolve({});
        try { resolve(JSON.parse(Buffer.concat(chunks).toString("utf8"))); } catch { reject(new HttpError(400, "Body must be JSON")); }
      });
      req.on("error", reject);
    });

  /** The Home Screen app's name follows the assistant's name in Settings. */
  const sendManifest = (res: ServerResponse) => {
    const name = app.settings.get().general.assistantName || "Assistant";
    res.writeHead(200, { "Content-Type": MIME[".webmanifest"], "Cache-Control": "no-cache" });
    res.end(JSON.stringify({
      name, short_name: name.slice(0, 12), id: "/", start_url: "/?app=1", scope: "/", display: "standalone",
      background_color: "#f4efe3", theme_color: "#3f7f87",
      icons: [
        { src: "/icon.svg", sizes: "any", type: "image/svg+xml" },
        { src: "/icon-192.png", sizes: "192x192", type: "image/png" },
        { src: "/icon-512.png", sizes: "512x512", type: "image/png" },
        // Android crops home screen icons to its own shape; this one fills the whole square.
        { src: "/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
      ],
    }));
  };

  const serveStatic = (req: IncomingMessage, res: ServerResponse, pathname: string) => {
    if (!existsSync(opts.webDir)) {
      res.writeHead(503, { "Content-Type": "text/plain" });
      return res.end("The UI isn't built yet. Run ./setup.sh (or npm run build).");
    }
    let file = normalize(join(opts.webDir, decodeURIComponent(pathname)));
    if (!file.startsWith(opts.webDir)) return send(res, 403, { error: "forbidden" });
    if (!existsSync(file) || statSync(file).isDirectory()) {
      const html = join(file, "index.html");
      file = existsSync(html) ? html : join(opts.webDir, "index.html"); // SPA fallback
    }
    const immutable = pathname.startsWith("/_app/immutable/");
    res.writeHead(200, { "Content-Type": MIME[extname(file)] ?? "application/octet-stream", "Cache-Control": immutable ? "public, max-age=31536000, immutable" : "no-cache" });
    createReadStream(file).pipe(res);
  };

  return createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      if (!isRemote(req) && !allowedHosts.has(req.headers.host ?? "")) return send(res, 421, { error: "Unexpected host" });
      const remote = isRemote(req);
      const method = req.method ?? "GET";
      let device: Device | null = null;
      if (remote) {
        if (!remoteHostOk(req.headers.host)) return send(res, 421, { error: "Unexpected host" });
        if (!app.remote.hasPin()) {
          const msg = "Phone access isn't set up yet. On the computer, open Settings > Connectors > Phone.";
          return url.pathname.startsWith("/api/") ? send(res, 403, { error: msg }) : htmlPage(res, 403, "Almost there", msg);
        }
        device = app.remote.session(readCookie(req.headers.cookie, SESSION_COOKIE));
        if (url.pathname.startsWith("/api/")) {
          if (!device && !OPEN_TO_PHONES.has(`${method} ${url.pathname}`)) return send(res, 401, { error: "Enter your PIN.", signIn: true });
          if (COMPUTER_ONLY.some((r) => r.test(url.pathname))) return send(res, 403, { error: "That can only be changed on the computer." });
        }
      }
      if (url.pathname === "/manifest.webmanifest") return sendManifest(res);
      if (!url.pathname.startsWith("/api/")) return serveStatic(req, res, url.pathname);
      if (method !== "GET" && req.headers["x-assistant"] !== "1") return send(res, 403, { error: "Missing X-Assistant header" });
      for (const r of routes) {
        if (r.method !== method) continue;
        const m = url.pathname.match(r.pattern);
        if (!m) continue;
        const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
        const body = method === "GET" || method === "DELETE" ? {} : await readBody(req);
        const out = await r.handler({ req, res, params, query: url.searchParams, body, remote, device });
        if (out !== undefined) send(res, 200, out);
        return;
      }
      send(res, 404, { error: "Not found" });
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error(e);
      send(res, status, { error: (e as Error).message });
    }
  });
}
