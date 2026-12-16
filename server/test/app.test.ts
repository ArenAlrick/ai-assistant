import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import http, { type Server } from "node:http";
import { App } from "../src/app.ts";
import { createHttpServer } from "../src/http.ts";
import { OpenRouter, type ChatMessage } from "../src/llm/openrouter.ts";
import { MemorySecrets } from "../src/secrets.ts";
import { REPO_ROOT } from "../src/config.ts";

const PORT = 18765;
const base = `http://127.0.0.1:${PORT}`;
let app: App;
let server: Server;
let dir: string;
const requests: { model: string; messages: ChatMessage[] }[] = [];
let script: ((req: any) => any)[] = [];

/** Fake OpenRouter: returns scripted chat completions and records requests. */
const fakeFetch = (async (url: string, init: any) => {
  if (url.endsWith("/key")) return new Response(JSON.stringify({ data: { label: "test key", usage_monthly: 1.5, limit: null, is_free_tier: false } }));
  if (url.endsWith("/models")) return new Response(JSON.stringify({ data: [{ id: "deepseek/deepseek-v4.1-flash", name: "DS", supported_parameters: ["tools"], pricing: { prompt: "0.0000001", completion: "0.0000003" } }] }));
  const body = JSON.parse(init.body);
  requests.push(body);
  const next = script.shift();
  if (!next) throw new Error("no scripted reply");
  return new Response(JSON.stringify(next(body)));
}) as typeof fetch;

const reply = (content: string, cost = 0.001) => () => ({ model: "fake", choices: [{ finish_reason: "stop", message: { role: "assistant", content } }], usage: { prompt_tokens: 100, completion_tokens: 20, cost } });
const toolCall = (name: string, args: object) => () => ({
  model: "fake",
  choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: "call_" + name, type: "function", function: { name, arguments: JSON.stringify(args) } }] } }],
  usage: { prompt_tokens: 100, completion_tokens: 20, cost: 0.001 },
});

const api = async (path: string, init: RequestInit = {}) => {
  const res = await fetch(base + path, { ...init, headers: { "Content-Type": "application/json", "X-Assistant": "1", ...(init.headers ?? {}) } });
  return { status: res.status, body: await res.json() };
};

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "assistant-test-"));
  const profile = join(dir, "profile.json");
  writeFileSync(profile, JSON.stringify({
    user: { name: "Pat", email: "pat@example.com", timezone: "America/Detroit" },
    people: [{ name: "Sam", relation: "son", birthday: "01-22" }, { name: "Jo", relation: "wife", birthday: "10-14" }],
    occasions: [{ name: "Wedding anniversary", kind: "anniversary", date: "06-15" }],
  }));
  app = new App({
    dbPath: join(dir, "a.db"), skillsDir: join(REPO_ROOT, "skills"), secrets: new MemorySecrets(),
    llmFactory: (k) => new OpenRouter(k, fakeFetch), desktopNotifications: false, profilePath: profile,
    githubConnector: { status: async () => ({ installed: true, signedIn: false }), startLogin: async () => { throw new Error("no"); }, logout: async () => {} },
  });
  app.settings.update({ "backups.folder": join(dir, "backups") });
  server = createHttpServer(app, { port: PORT, webDir: join(dir, "no-web"), version: "test" });
  await new Promise<void>((r) => server.listen(PORT, "127.0.0.1", () => r()));
});

after(() => {
  app.stop();
  server.close();
});

test("profile import seeds people and settings", async () => {
  const people = (await api("/api/people")).body;
  assert.deepEqual(people.map((p: any) => p.name), ["Sam", "Jo"]);
  const s = (await api("/api/settings")).body.settings;
  assert.equal(s.general.userName, "Pat");
  assert.equal(s.meals.emailTo, "pat@example.com");
});

test("writes need the X-Assistant header and a local Host", async () => {
  const res = await fetch(base + "/api/lists/grocery", { method: "POST", body: JSON.stringify({ items: ["x"] }) });
  assert.equal(res.status, 403);
  const status2 = await new Promise<number>((resolve) => {
    http.get({ host: "127.0.0.1", port: PORT, path: "/api/health", headers: { Host: "evil.example:8765" } }, (r) => { r.resume(); resolve(r.statusCode!); });
  });
  assert.equal(status2, 421);
  // Through a proxy but not to the private Tailscale name: refused (see iphone.test.ts for the phone).
  const res3 = await fetch(base + "/api/health", { headers: { "X-Forwarded-For": "100.64.0.2" } });
  assert.equal(res3.status, 421);
});

test("chat without a key explains how to connect", async () => {
  const r = await api("/api/chat", { method: "POST", body: JSON.stringify({ text: "hi" }) });
  assert.equal(r.body.error, "no_key");
  assert.match(r.body.reply, /Connectors/);
});

test("OpenRouter connector validates and stores the key, fixing an unknown model", async () => {
  const bad = await api("/api/connectors/openrouter/submit", { method: "POST", body: JSON.stringify({ step: "key", inputs: { apiKey: "" } }) });
  assert.ok(bad.body.error);
  const ok = await api("/api/connectors/openrouter/submit", { method: "POST", body: JSON.stringify({ step: "key", inputs: { apiKey: "sk-or-test" } }) });
  assert.equal(ok.body.done, true);
  assert.match(ok.body.message, /test key/);
  const s = (await api("/api/settings")).body.settings;
  assert.equal(s.models.chat, "deepseek/deepseek-v4.1-flash", "falls back when the -1214 id isn't offered");
  const list = (await api("/api/connectors")).body;
  assert.equal(list.find((c: any) => c.id === "openrouter").status.connected, true);
  assert.equal(list.find((c: any) => c.id === "skylight").available, true);
  assert.equal(list.find((c: any) => c.id === "google").available, true);
  assert.equal(list.find((c: any) => c.id === "google").status.connected, false);
});

test("chat runs tools: saves a memory and adds groceries", async () => {
  script = [
    toolCall("save_memory", { content: "Sam won't eat mushrooms.", subject: "Sam", kind: "preference", importance: 0.6 }),
    toolCall("add_to_list", { items: ["milk", "bananas"] }),
    reply("Got it. I added milk and bananas, and I'll remember Sam skips mushrooms."),
  ];
  const r = await api("/api/chat", { method: "POST", body: JSON.stringify({ text: "Sam won't eat mushrooms. Also we need milk and bananas" }) });
  assert.equal(r.status, 200);
  assert.match(r.body.reply, /milk and bananas/);
  assert.deepEqual(r.body.saved.map((s: any) => s.action), ["saved"]);
  const items = (await api("/api/lists/grocery")).body.map((i: any) => i.text);
  assert.deepEqual(items, ["milk", "bananas"]);
  // System prompt carries family, occasions and the grocery list into later turns.
  script = [reply("Sam turns ... soon.")];
  await api("/api/chat", { method: "POST", body: JSON.stringify({ text: "what does Sam like to eat?" }) });
  const sys = requests.at(-1)!.messages[0];
  assert.equal(sys.role, "system");
  assert.match(String((sys as any).content), /Sam won't eat mushrooms/);
  assert.match(String((sys as any).content), /milk, bananas/);
  assert.match(String((sys as any).content), /Valentine's Day/);
  // History is replayed: the earlier tool calls are in the second request.
  assert.ok(requests.at(-1)!.messages.some((m) => m.role === "tool"));
  const hist = (await api("/api/chat")).body.messages;
  assert.equal(hist.filter((m: any) => m.role === "user").length, 3);
});

test("spaces API: create a space, its list and its own chat", async () => {
  const sp = (await api("/api/spaces", { method: "POST", body: JSON.stringify({ name: "Lake trip", date: "2027-08-01", color: "#af4931" }) })).body;
  assert.equal(sp.slug, "lake-trip");
  const list = (await api("/api/lists", { method: "POST", body: JSON.stringify({ space: "lake-trip", title: "Packing" }) })).body;
  assert.equal(list.key, "lake-trip:packing");
  assert.equal(list.sync, false, "Skylight sync is off by default");
  const key = encodeURIComponent(list.key);
  await api(`/api/lists/${key}`, { method: "POST", body: JSON.stringify({ items: ["Life jackets"] }) });

  script = [toolCall("add_to_list", { items: ["Bug spray"] }), reply("Added bug spray to Packing.")];
  const r = await api("/api/chat", { method: "POST", body: JSON.stringify({ text: "add bug spray", space: "lake-trip" }) });
  assert.equal(r.status, 200);
  const page = (await api("/api/spaces/lake-trip")).body;
  assert.deepEqual(page.lists[0].items.map((i: any) => i.text), ["Life jackets", "Bug spray"]);
  assert.ok(!(await api("/api/lists/grocery")).body.some((i: any) => i.text === "Bug spray"), "not on the weekly groceries");
  const homeChat = (await api("/api/chat")).body.messages.map((m: any) => m.text);
  assert.ok(!homeChat.includes("add bug spray"), "the space keeps its own conversation");
  assert.equal((await api("/api/chat?space=lake-trip")).body.messages.filter((m: any) => m.role === "user").length, 1);

  const grouped = (await api("/api/lists")).body;
  assert.deepEqual(grouped.map((g: any) => g.space.slug), ["home", "lake-trip"]);
  assert.equal(grouped[1].lists[0].items, undefined, "item text only when asked for");
  const withItems = (await api("/api/lists?items=1")).body;
  assert.deepEqual(withItems[1].lists.find((l: any) => l.key === list.key).items, ["Life jackets", "Bug spray"], "open items, for searching on the Lists tab");
  assert.equal((await api("/api/spaces/lake-trip/archive", { method: "POST", body: JSON.stringify({ archived: true }) })).body.archived, true);
  assert.ok(!(await api("/api/spaces")).body.some((s: any) => s.slug === "lake-trip"));
  assert.ok((await api("/api/spaces?all=1")).body.some((s: any) => s.slug === "lake-trip"));
  assert.equal((await api(`/api/lists/${key}`, { method: "DELETE" })).status, 200);
  assert.equal((await api("/api/spaces/nowhere")).status, 404);
});

test("spending cap blocks chat once reached", async () => {
  app.settings.update({ "models.monthlyCapUsd": 0.001 });
  const r = await api("/api/chat", { method: "POST", body: JSON.stringify({ text: "hello" }) });
  assert.equal(r.body.error, "cap");
  app.settings.update({ "models.monthlyCapUsd": 25 });
});

test("settings validate input", async () => {
  const bad = await api("/api/settings", { method: "PATCH", body: JSON.stringify({ changes: { "notifications.quietStart": "25:00" } }) });
  assert.equal(bad.status, 400);
  const ok = await api("/api/settings", { method: "PATCH", body: JSON.stringify({ changes: { "notifications.quietStart": "21:00", "appearance.theme": "dark" } }) });
  assert.equal(ok.body.settings.notifications.quietStart, "21:00");
});

test("change_setting tool updates settings from chat", async () => {
  script = [toolCall("change_setting", { path: "notifications.maxPerDay", value: 5 }), reply("Done, at most 5 a day now.")];
  await api("/api/chat", { method: "POST", body: JSON.stringify({ text: "only 5 prompts a day please" }) });
  assert.equal(app.settings.get().notifications.maxPerDay, 5);
});

test("occasion plan updates and the plans endpoint", async () => {
  const occ = (await api("/api/occasions")).body;
  assert.ok(occ.find((o: any) => o.key === "holiday:sweetest_day"));
  const sam = occ.find((o: any) => o.key === "birthday:sam");
  await api(`/api/plans/birthday:sam/${sam.date.y}`, { method: "POST", body: JSON.stringify({ status: "planning", notes: "Trampoline park" }) });
  const after = (await api("/api/occasions")).body.find((o: any) => o.key === "birthday:sam");
  assert.equal(after.plan.status, "planning");
});

test("new plans: yearly ones repeat, one-time ones drop off after their date", async () => {
  const yearly = (await api("/api/occasions", { method: "POST", body: JSON.stringify({ name: "Game night", kind: "custom", date: "04-10" }) })).body.key;
  const once = (await api("/api/occasions", { method: "POST", body: JSON.stringify({ name: "Beach trip", kind: "custom", date: "07-04", onceYear: 2031 }) })).body.key;
  assert.equal(once, "custom:beach-trip-2031");
  const before = app.occasions.upcoming({ y: 2031, m: 7, d: 1 });
  const trip = before.find((o) => o.key === once)!;
  assert.deepEqual([trip.once, trip.date, trip.daysLeft], [true, { y: 2031, m: 7, d: 4 }, 3]);
  assert.equal(before.find((o) => o.key === yearly)!.once, false);
  const later = app.occasions.upcoming({ y: 2031, m: 7, d: 5 });
  assert.equal(later.find((o) => o.key === once), undefined);
  assert.deepEqual(later.find((o) => o.key === yearly)!.date, { y: 2032, m: 4, d: 10 });
  await api(`/api/occasions/${encodeURIComponent(once)}`, { method: "DELETE" });
  await api(`/api/occasions/${encodeURIComponent(yearly)}`, { method: "DELETE" });
});

test("memory search, edit, delete", async () => {
  const found = (await api("/api/memory?q=mushrooms")).body;
  assert.equal(found.length, 1);
  await api(`/api/memory/${found[0].id}`, { method: "PATCH", body: JSON.stringify({ pinned: true }) });
  assert.equal(app.memory.get(found[0].id)!.pinned, true);
  await api(`/api/memory/${found[0].id}`, { method: "DELETE" });
  assert.equal((await api("/api/memory?q=mushrooms")).body.length, 0);
});

test("duplicate memories are merged", () => {
  const a = app.memory.save({ content: "Jo loves lilies.", subject: "Jo" });
  const b = app.memory.save({ content: "Jo loves lilies", subject: "Jo" });
  assert.equal(a.memory.id, b.memory.id);
  assert.equal(b.action, "updated");
});

test("back up now makes a backup", async () => {
  const r = await api("/api/backups/run", { method: "POST" });
  assert.ok(r.body.local?.file, JSON.stringify(r.body));
  assert.equal(readdirSync(join(dir, "backups")).filter((f) => f.endsWith(".db")).length, 1);
});

test("skills are listed", async () => {
  const skills = (await api("/api/skills")).body;
  assert.ok(skills.length >= 6, `found ${skills.map((s: any) => s.name)}`);
});

test("launching again with the desktop window open doesn't open a second one", async () => {
  const health = async () => (await api("/api/health")).body.appWindows;
  const tab = new AbortController();
  const win = new AbortController();
  await fetch(base + "/api/events", { signal: tab.signal }); // a browser tab doesn't count
  assert.equal(await health(), 0);
  const stream = await fetch(base + "/api/events?app=1", { signal: win.signal });
  assert.equal(await health(), 1);
  const reader = stream.body!.getReader();
  // No display in tests, so the window can't be raised: it's asked to flash instead.
  const open = await api("/api/desktop/open", { method: "POST", body: "{}" });
  assert.equal(open.body.method, "already-open");
  let text = "";
  while (!text.includes("event: attention")) text += new TextDecoder().decode((await reader.read()).value);
  win.abort();
  tab.abort();
  for (let i = 0; i < 20 && (await health()) > 0; i++) await new Promise((r) => setTimeout(r, 25));
  assert.equal(await health(), 0);
});

test("calendar events merge Google and Skylight, and one failing still shows the other", async () => {
  const g = app.google as any, s = app.skylight as any;
  const saved = { gc: g.config, ge: g.events, sc: s.config, se: s.events };
  try {
    let r = await api("/api/calendar/events?from=2027-01-04&to=2027-01-18");
    assert.deepEqual(r.body, { sources: { google: { connected: false }, skylight: { connected: false } }, events: [] });

    g.config = () => ({ account: "pat@example.com" });
    g.events = async () => [{ id: "g1", title: "Swim", start: "2027-01-05T17:00:00Z", end: null, allDay: false, location: null, who: [], source: "google", color: "#039be5" }];
    s.config = () => ({ frameId: "f" });
    s.events = async () => [
      { id: "s1", title: "Swim", start: "2027-01-05T17:00:00Z", end: null, allDay: false, location: "Pool", who: ["Sam"], source: "skylight" },
      { id: "s2", title: "Library", start: "2027-01-06T15:00:00Z", end: null, allDay: false, location: null, who: [], source: "skylight" },
    ];
    r = await api("/api/calendar/events?from=2027-01-04&to=2027-01-18");
    assert.deepEqual(r.body.events.map((e: any) => [e.title, e.sources.join("+")]), [["Swim", "google+skylight"], ["Library", "skylight"]]);

    g.events = async () => { throw new Error("boom"); };
    r = await api("/api/calendar/events?from=2027-01-04&to=2027-01-18");
    assert.equal(r.body.sources.google.connected, true);
    assert.ok(r.body.sources.google.error);
    assert.equal(r.body.events.length, 2);

    assert.equal((await api("/api/calendar/events?from=jan&to=feb")).status, 400);
  } finally {
    Object.assign(g, { config: saved.gc, events: saved.ge });
    Object.assign(s, { config: saved.sc, events: saved.se });
  }
});

test("the coding team's API and the GitHub connector are there", async () => {
  assert.deepEqual((await api("/api/agents/jobs")).body, []);
  const st = (await api("/api/agents/status")).body;
  assert.equal(typeof st.sandbox, "boolean");
  assert.equal(st.github.signedIn, false);
  const bad = await api("/api/agents/jobs", { method: "POST", body: JSON.stringify({ request: "x", project: "/etc" }) });
  assert.equal(bad.status, 400);
  const gh = (await api("/api/connectors")).body.find((c: any) => c.id === "github");
  assert.equal(gh.available, true);
  assert.equal(gh.status.connected, false);
});
