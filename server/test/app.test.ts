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
  const res3 = await fetch(base + "/api/health", { headers: { "X-Forwarded-For": "100.64.0.2" } });
  assert.equal(res3.status, 403);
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
  assert.equal(list.find((c: any) => c.id === "google").available, false);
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

test("daily upkeep makes a backup", async () => {
  const r = await api("/api/backups/run", { method: "POST" });
  assert.ok(r.body.backup?.file, JSON.stringify(r.body));
  assert.equal(readdirSync(join(dir, "backups")).filter((f) => f.endsWith(".db")).length, 1);
});

test("skills are listed", async () => {
  const skills = (await api("/api/skills")).body;
  assert.ok(skills.length >= 6, `found ${skills.map((s: any) => s.name)}`);
});
