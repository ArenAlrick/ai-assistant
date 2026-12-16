import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { App } from "../src/app.ts";
import { REPO_ROOT } from "../src/config.ts";
import { OpenRouter } from "../src/llm/openrouter.ts";
import { SecretError } from "../src/memory.ts";
import { autoPrivate, checkModels, findSecrets, scrubSecrets, shareable } from "../src/privacy.ts";
import { MemorySecrets } from "../src/secrets.ts";
import { runTool } from "../src/tools.ts";

let dir: string;
let app: App;
let requests: any[] = [];
let script: ((body: any) => any)[] = [];

const fakeFetch = (async (url: string, init: any) => {
  if (url.endsWith("/endpoints/zdr")) return new Response(JSON.stringify({ data: [{ model_id: "maker/zdr-model", provider_name: "Host" }] }));
  const body = JSON.parse(init.body);
  requests.push(body);
  const next = script.shift();
  if (!next) throw new Error("no scripted reply");
  return new Response(JSON.stringify(next(body)));
}) as typeof fetch;
const reply = (content: string) => () => ({ model: "fake", choices: [{ finish_reason: "stop", message: { role: "assistant", content } }], usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.0001 } });
const toolCall = (name: string, args: object) => () => ({
  model: "fake",
  choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name, arguments: JSON.stringify(args) } }] } }],
  usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.0001 },
});

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "assistant-privacy-"));
  const secrets = new MemorySecrets();
  await secrets.set("openrouter_api_key", "sk-or-test");
  app = new App({
    dbPath: join(dir, "a.db"), skillsDir: join(REPO_ROOT, "skills"), secrets, desktopNotifications: false,
    profilePath: "/nonexistent", llmFactory: (k) => new OpenRouter(k, fakeFetch),
  });
  requests = [];
  script = [];
});
afterEach(() => {
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("finds passwords, Social Security, card and account numbers, but not phone numbers or dates", () => {
  const kinds = (t: string) => findSecrets(t).map((h) => h.kind);
  assert.deepEqual(kinds("my SSN is 123-45-6789"), ["ssn"]);
  assert.deepEqual(kinds("card 4111 1111 1111 1111 exp 04/29"), ["card"]);
  assert.deepEqual(kinds("routing number 072000326 and account # 1234567890"), ["account", "account"]);
  assert.deepEqual(kinds("the wifi password is Hunter2!"), ["password"]);
  assert.deepEqual(kinds("key sk-or-v1-abcdefghijklmnopqrstuvwx"), ["apikey"]);
  assert.deepEqual(kinds("call me at 313-555-0142 on 2026-12-15, order 1734300000000"), []);
  assert.deepEqual(kinds("Sam's birthday party is Jan 22 at 2pm, budget $300"), []);
  const s = scrubSecrets("my PIN is 4321 and card 4111-1111-1111-1111");
  assert.equal(s.text, "my PIN is [removed password] and card [removed card number]");
  assert.deepEqual(s.removed.sort(), ["card number", "password"]);
});

test("memory refuses secrets; money and health start private; meals and family don't", () => {
  assert.throws(() => app.memory.save({ content: "Bank password is tulips99", subject: "money" }), SecretError);
  assert.throws(() => app.memory.save({ content: "Visa 4111 1111 1111 1111", subject: "money" }), SecretError);
  const pay = app.memory.save({ content: "Pat's salary is about $95k, paid every other Friday", subject: "work" }).memory;
  assert.equal(pay.private, true);
  const meds = app.memory.save({ content: "Takes allergy medication every spring", subject: "Pat" }).memory;
  assert.equal(meds.private, true);
  assert.equal(app.memory.save({ content: "Sam plays soccer on Saturdays", subject: "Sam" }).memory.private, false);
  assert.equal(app.memory.save({ content: "Food preferences, weekly budget: $200", subject: "meals", source: "meals" }).memory.private, false);
  const flagged = app.memory.save({ content: "Thinking about changing jobs next year", subject: "career", private: true }).memory;
  assert.equal(flagged.private, true);
  // Switching back by hand sticks.
  assert.equal(app.memory.update(flagged.id, { private: false }).private, false);
  assert.equal(autoPrivate("money", "Mortgage on the 1st"), true);
});

test("private memories only reach the AI when the message is about them", () => {
  const money = app.memory.save({ content: "Savings goal: a summer trip, about $4,000", subject: "money", pinned: true }).memory;
  const career = app.memory.save({ content: "Wants to move into management at work", subject: "career", private: true }).memory;
  app.memory.save({ content: "Summer trip ideas: the lake or the coast", subject: "trips" });
  const ids = (text: string) => app.memory.recall(text).map((m) => m.id);
  assert.ok(!ids("ideas for a summer trip").includes(money.id), "pinned but private: not sent for a trip question");
  assert.ok(ids("can we afford a summer trip?").includes(money.id), "sent when the message is about money");
  assert.ok(!shareable(career, "what's for dinner"));
  assert.ok(shareable(career, "any thoughts on my career?"));
});

test("every AI request asks for providers that keep nothing and has secrets taken out", async () => {
  script = [reply("Got it.")];
  const r = await app.assistant.chat("my card is 4111 1111 1111 1111, can you remember it?");
  const body = requests[0];
  assert.deepEqual(body.provider, { zdr: true, data_collection: "deny" });
  assert.ok(!JSON.stringify(body).includes("4111 1111"), "the card number never left");
  assert.ok(body.messages.at(-1).content.includes("[removed card number]"));
  assert.match(r.warning!, /took a card number out/);

  app.settings.update({ "privacy.zeroRetention": false, "privacy.blockSecrets": false });
  script = [reply("ok")];
  await app.assistant.chat("password is abc12345");
  assert.equal(requests[1].provider, undefined);
  assert.ok(requests[1].messages.at(-1).content.includes("abc12345"));
});

test("the coding team keeps zero retention but its code isn't scrubbed", async () => {
  const llm = app.llmFactory("k", { scrub: false });
  script = [reply("ok")];
  await llm.complete({ model: "m", messages: [{ role: "user", content: "const card = '4111 1111 1111 1111'" }] });
  assert.equal(requests[0].provider.zdr, true);
  assert.match(requests[0].messages[0].content, /4111 1111/);
});

test("a model with no zero-retention provider gets a plain explanation", async () => {
  const llm = app.llmFactory("k");
  const f = (async () => new Response(JSON.stringify({ error: { code: 404, message: "No endpoints found matching your data policy" } }), { status: 404 })) as unknown as typeof fetch;
  const strict = new OpenRouter("k", f);
  await assert.rejects(strict.complete({ model: "maker/model", messages: [], provider: { zdr: true } }), /isn't offered by any AI provider that keeps nothing/);
  assert.ok(llm);
});

test("Settings > Privacy flags models without a zero-retention provider and suggests one", async () => {
  const ids = await new OpenRouter("k", fakeFetch).zdrModels();
  assert.deepEqual(ids, ["maker/zdr-model"]);
  const catalog = [
    { id: "maker/zdr-model", tools: true, promptPrice: 0.2, completionPrice: 0.8 },
    { id: "other/cheap", tools: true, promptPrice: 0.01, completionPrice: 0.02 },
    { id: "maker/plain", tools: true, promptPrice: 0.1, completionPrice: 0.1 },
  ];
  const r = checkModels([{ job: "chat", label: "Chat", model: "maker/plain" }], ["maker/zdr-model", "other/cheap"], catalog);
  assert.equal(r.models[0].zdr, false);
  assert.equal(r.suggestion, "maker/zdr-model", "same maker first");
  assert.equal(checkModels([{ job: "chat", label: "Chat", model: "maker/plain" }], null, catalog).models[0].zdr, null);
  assert.equal(app.privacyStatus().checkedAt, null);
});

test("Get to know me: forms save private memories, chat sections are marked by the assistant", async () => {
  let v = app.aboutYou.get();
  assert.equal(v.total, 7, "Health is off until turned on");
  assert.equal(v.done, 0);
  v = app.aboutYou.saveForm("money", { bills: "Mortgage on the 1st, electric around the 20th", savings: "A summer trip" });
  assert.equal(v.sections.find((s) => s.id === "money")!.status, "done");
  assert.equal(v.sections.find((s) => s.id === "money")!.answers!.bills, "Mortgage on the 1st, electric around the 20th");
  const mems = app.memory.list({ subject: "money" });
  assert.equal(mems.length, 2);
  assert.ok(mems.every((m) => m.private && m.source === "about-you"));
  assert.throws(() => app.aboutYou.saveForm("money", { debts: "card 4111 1111 1111 1111" }), SecretError);
  // Clearing an answer deletes its memory.
  app.aboutYou.saveForm("money", { savings: "" });
  assert.equal(app.memory.list({ subject: "money" }).length, 1);
  assert.throws(() => app.aboutYou.saveForm("work", {}), /answered in chat/);

  const out = await runTool("update_interview", JSON.stringify({ section: "family", status: "done" }), { app, conversationId: 1, saved: [] });
  assert.match(out, /2 of 7 sections done/);
  assert.equal(app.aboutYou.setHealth(true).total, 8);
  assert.match(app.assistant.systemPrompt("hi"), /family \(Family\): done/);
  assert.match(app.assistant.systemPrompt("hi"), /never ask those questions in chat/);
});

test("the six-month check-in comes once the interview is half a year old", () => {
  const t0 = new Date("2026-01-10T12:00:00Z");
  assert.equal(app.aboutYou.checkInDue(t0), null, "nothing done yet");
  app.aboutYou.mark("you", "done", t0);
  assert.equal(app.aboutYou.checkInDue(new Date("2026-05-01T12:00:00Z")), null);
  assert.match(app.aboutYou.checkInDue(new Date("2026-07-15T12:00:00Z"))!.key, /^about-you-checkin:2026-01-10/);
});

test("search_memory in chat only finds private memories when the message is about them", async () => {
  app.memory.save({ content: "Car loan paid off in 2028", subject: "money" });
  const ctx = (userText: string) => ({ app, conversationId: 1, saved: [], userText });
  assert.equal(await runTool("search_memory", JSON.stringify({ query: "car loan" }), ctx("when is the car due for an oil change")), "No matching memories.");
  assert.match(await runTool("search_memory", JSON.stringify({ query: "car loan" }), ctx("how much do we still owe on the car loan")), /2028/);
  script = [toolCall("save_memory", { content: "Gate code password is 4455", subject: "home" }), reply("Not saved.")];
  await app.assistant.chat("remember the gate code");
  const toolMsg = requests[1].messages.find((m: any) => m.role === "tool");
  assert.match(toolMsg.content, /Not saved/);
});
