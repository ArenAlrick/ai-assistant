// HTTP API + static UI on node:http (no framework, so the idle footprint stays small).
// Security: binds to 127.0.0.1 only; rejects foreign Host headers (DNS rebinding) and requires a
// custom header on every write (blocks cross-site requests from web pages). Remote access (iPhone)
// arrives through Tailscale and must carry a PIN session; that connector ships in a later update.
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, normalize } from "node:path";
import type { App } from "./app.ts";
import { SCHEMA } from "./settings.ts";
import { plainError } from "./skylight.ts";
import { openDesktopWindow } from "./system.ts";
import { localDate } from "./time.ts";

type Params = Record<string, string>;
type Ctx = { req: IncomingMessage; res: ServerResponse; params: Params; query: URLSearchParams; body: any };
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
  const num = (s: string) => {
    const n = Number(s);
    if (!Number.isInteger(n)) throw new HttpError(400, "bad id");
    return n;
  };

  // --- status ---
  route("GET", "/api/health", () => ({
    ok: true, version: opts.version, uptimeSec: Math.round((Date.now() - started) / 1000),
    memoryMb: Math.round(process.memoryUsage().rss / 1048576), clients: app.events.count,
    scheduler: app.db.getKv("scheduler", null), lastDaily: app.db.getKv("lastDailyReport", null),
  }));
  route("GET", "/api/events", ({ res }) => (app.events.attach(res), undefined));
  route("GET", "/api/bootstrap", async () => ({
    settings: app.settings.get(), schema: SCHEMA,
    connectors: (await app.connectors.describe()).map((c) => ({ id: c.id, name: c.name, connected: c.status.connected })),
    usage: app.spending.thisMonth(), nudges: app.reminders.active(), grocery: app.lists.items("grocery"),
    conversationId: app.assistant.currentConversation(),
  }));

  // --- chat ---
  route("GET", "/api/chat", () => {
    const id = app.assistant.currentConversation();
    return { conversationId: id, messages: app.assistant.history(id) };
  });
  route("GET", "/api/chat/:id", ({ params }) => ({ conversationId: num(params.id), messages: app.assistant.history(num(params.id)) }));
  route("POST", "/api/chat", async ({ body }) => {
    const text = String(body?.text ?? "").trim();
    if (!text) throw new HttpError(400, "Say something first.");
    if (text.length > 20_000) throw new HttpError(413, "That message is too long.");
    return app.assistant.chat(text, { nudgeId: body.nudgeId ? Number(body.nudgeId) : undefined });
  });
  route("POST", "/api/chat/new", () => {
    app.db.run("UPDATE conversations SET closed=1 WHERE closed=0");
    return { conversationId: app.assistant.currentConversation() };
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

  // --- lists ---
  route("GET", "/api/lists", () => app.lists.names().map((name) => ({ name, open: app.lists.openCount(name) })));
  route("GET", "/api/lists/:name", ({ params, query }) => app.lists.items(params.name, query.get("all") === "1"));
  route("POST", "/api/lists/:name", ({ params, body }) => ({ added: app.lists.add(params.name, [].concat(body?.items ?? []), "app") }));
  route("POST", "/api/lists/:name/check", ({ params, body }) => ({ changed: app.lists.check(params.name, [].concat(body?.ids ?? []).map(Number), body?.done !== false) }));
  route("DELETE", "/api/lists/:name/items/:id", ({ params }) => ({ removed: app.lists.remove(params.name, [num(params.id)]) }));
  route("POST", "/api/lists/:name/sync", async ({ params }) => {
    if (params.name !== "grocery" || !app.skylight.config()) return { connected: false };
    return { connected: true, ...(await app.skylight.sync()) };
  });
  route("POST", "/api/lists/:name/clear-done", ({ params }) => ({ cleared: app.lists.clearDone(params.name) }));

  // --- people, occasions, plans ---
  route("GET", "/api/occasions", () => app.occasions.upcoming(today()));
  route("GET", "/api/people", () => app.occasions.people());
  route("POST", "/api/people", ({ body }) => (app.occasions.upsertPerson(body), app.wakeScheduler(), { ok: true }));
  route("DELETE", "/api/people/:name", ({ params }) => (app.occasions.removePerson(decodeURIComponent(params.name)), { ok: true }));
  route("POST", "/api/occasions", ({ body }) => {
    const key = app.occasions.upsertOccasion(body);
    app.wakeScheduler();
    return { key };
  });
  route("DELETE", "/api/occasions/:key", ({ params }) => (app.occasions.removeOccasion(decodeURIComponent(params.key)), { ok: true }));
  route("POST", "/api/plans/:key/:year", ({ params, body }) => {
    app.occasions.updatePlan(decodeURIComponent(params.key), num(params.year), body ?? {});
    app.events.emit("plans", { key: params.key });
    app.wakeScheduler();
    return app.occasions.getPlan(decodeURIComponent(params.key), num(params.year));
  });

  // --- memory ---
  route("GET", "/api/memory", ({ query }) => {
    const q = query.get("q");
    return q ? app.memory.search(q, 200) : app.memory.list({ subject: query.get("subject") ?? undefined, kind: query.get("kind") ?? undefined });
  });
  route("GET", "/api/memory/log", () => app.memory.log(200));
  route("POST", "/api/memory", ({ body }) => app.memory.save({ ...body, source: "app" }).memory);
  route("PATCH", "/api/memory/:id", ({ params, body }) => app.memory.update(num(params.id), body ?? {}));
  route("DELETE", "/api/memory/:id", ({ params }) => app.memory.delete(num(params.id)) ?? { ok: false });

  // --- meals ---
  route("GET", "/api/meals", () => app.meals.recent(8));
  route("POST", "/api/meals/:week/:audience/status", async ({ params, body }) => {
    const status = String(body?.status);
    app.meals.setStatus(params.week, params.audience, status);
    if (status !== "approved") return { ok: true };
    // Approving the plan sends the week's dinners to Skylight (when connected and turned on).
    try {
      return { ok: true, skylight: await app.sendMealsToSkylight(params.week) };
    } catch (e) {
      return { ok: true, skylight: { error: plainError(e) } };
    }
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
    if (!app.skylight.config()) return { connected: false, events: [] };
    try {
      return { connected: true, events: await app.skylight.events(from, to, app.settings.get().general.timezone) };
    } catch (e) {
      return { connected: true, events: [], error: plainError(e) };
    }
  });

  // --- settings ---
  route("GET", "/api/settings", () => ({ settings: app.settings.get(), schema: SCHEMA }));
  route("PATCH", "/api/settings", ({ body }) => {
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
  route("GET", "/api/models", () => app.db.getKv("openrouter:models", { at: null, models: [] }));

  // --- usage, skills, backups, desktop ---
  route("GET", "/api/usage", () => app.spending.thisMonth());
  route("GET", "/api/skills", () => app.skills.list());
  route("GET", "/api/skills/:name", ({ params, query }) => ({ text: app.skills.read(params.name, query.get("file") ?? "SKILL.md") }));
  route("GET", "/api/backups", () => app.backups());
  route("POST", "/api/backups/run", async () => app.runDaily());
  route("POST", "/api/desktop/open", () => openDesktopWindow(`http://127.0.0.1:${opts.port}`));

  const allowedHosts = new Set([`127.0.0.1:${opts.port}`, `localhost:${opts.port}`]);

  const isRemote = (req: IncomingMessage) => {
    const addr = req.socket.remoteAddress ?? "";
    return !!req.headers["x-forwarded-for"] || !!req.headers["tailscale-user-login"] || !(addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1");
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
      if (isRemote(req)) return send(res, 403, { error: "Remote access isn't set up yet. Connect the iPhone in Settings > Connectors." });
      if (!url.pathname.startsWith("/api/")) return serveStatic(req, res, url.pathname);
      const method = req.method ?? "GET";
      if (method !== "GET" && req.headers["x-assistant"] !== "1") return send(res, 403, { error: "Missing X-Assistant header" });
      for (const r of routes) {
        if (r.method !== method) continue;
        const m = url.pathname.match(r.pattern);
        if (!m) continue;
        const params = Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1]]));
        const body = method === "GET" || method === "DELETE" ? {} : await readBody(req);
        const out = await r.handler({ req, res, params, query: url.searchParams, body });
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
