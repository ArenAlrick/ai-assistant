// Spaces: project-like areas with their own lists, chat and notes. Names and dates are made up.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { App } from "../src/app.ts";
import { MIGRATIONS } from "../src/db.ts";
import { MemorySecrets } from "../src/secrets.ts";
import { HOME_ID } from "../src/spaces.ts";
import { runTool } from "../src/tools.ts";
import { localDate } from "../src/time.ts";

let app: App;
const make = (dbPath = ":memory:") =>
  new App({ dbPath, skillsDir: "skills", secrets: new MemorySecrets(), desktopNotifications: false, profilePath: "/nonexistent" });

beforeEach(() => {
  app = make();
});

const tool = (name: string, args: object, spaceId = HOME_ID) =>
  runTool(name, JSON.stringify(args), { app, conversationId: app.assistant.currentConversation(new Date(), spaceId), saved: [], spaceId });

test("Home exists, holds Grocery and can't be archived", () => {
  const home = app.homeSpace();
  assert.equal(home.slug, "home");
  app.lists.add("grocery", ["Milk"]);
  assert.equal(app.lists.info("grocery").spaceId, HOME_ID);
  assert.throws(() => app.spaces.setArchived(HOME_ID, true), /can't be archived/);
  assert.throws(() => app.lists.delete("grocery"));
});

test("create, find, edit and archive spaces; dated ones auto-archive a week after", () => {
  const party = app.spaces.create({ name: "Pat's Party", date: "2027-03-10" });
  assert.equal(party.slug, "pats-party");
  assert.equal(app.spaces.create({ name: "Pat's Party" }).slug, "pats-party-2", "slugs stay unique");
  const garden = app.spaces.create({ name: "Garden" });
  assert.equal(app.spaces.find("party")?.id, party.id);
  assert.equal(app.spaces.find("Garden")?.id, garden.id);
  assert.equal(app.spaces.update(garden.id, { description: "Spring beds" }).description, "Spring beds");
  assert.deepEqual(app.spaces.list().map((s) => s.slug).slice(0, 2), ["home", "pats-party"], "Home first, then dated");

  assert.equal(app.spaces.autoArchive("2027-03-17"), 0, "exactly 7 days later stays");
  assert.equal(app.spaces.autoArchive("2027-03-18"), 1);
  assert.equal(app.spaces.get(party.id)!.archived, true);
  assert.ok(!app.spaces.list().some((s) => s.id === party.id), "hidden from the active list");
  assert.ok(app.spaces.list({ archived: true }).some((s) => s.id === party.id), "still listed with archived");
  assert.equal(app.spaces.find("Pat's Party")?.id, party.id, "archived spaces stay findable");
  assert.equal(app.spaces.setArchived(party.id, false).archived, false, "restore");
});

test("lists per space: create, resolve, move between lists", () => {
  const nye = app.spaces.create({ name: "New Year's Eve", date: "2027-12-31" });
  const shop = app.lists.create(nye.id, nye.slug, "Shopping");
  assert.equal(shop.key, "new-years-eve:shopping");
  assert.equal(app.lists.create(nye.id, nye.slug, "shopping").key, shop.key, "same title in the same space is the same list");
  assert.equal(app.lists.resolve("Shopping", nye.id)?.key, shop.key);
  assert.equal(app.lists.resolve("groceries")?.key, "grocery");
  assert.throws(() => app.lists.items("nope:list"), /no list called/);

  app.lists.add("grocery", ["Eggs", "Champagne", "Charcuterie board"]);
  const moved = app.lists.move("grocery", shop.key, ["champagne", "charcuterie"]);
  assert.equal(moved.length, 2);
  assert.deepEqual(app.lists.items("grocery").map((i) => i.text), ["Eggs"]);
  assert.deepEqual(app.lists.items(shop.key).map((i) => i.text).sort(), ["Champagne", "Charcuterie board"]);

  const grouped = app.listsBySpace();
  assert.deepEqual(grouped.map((g) => [g.space.slug, g.lists.map((l) => l.key)]), [["home", ["grocery"]], ["new-years-eve", [shop.key]]]);
  app.lists.delete(shop.key);
  assert.equal(app.lists.exists(shop.key), false);
});

test("chat tools: Home files items into a space's list; a space chat defaults to its own lists and notes", async () => {
  const out1 = await tool("create_space", { name: "Camping trip", date: "2027-07-02" });
  assert.match(out1, /Camping trip/);
  const out2 = await tool("add_to_list", { items: ["Tent stakes", "Marshmallows"], list: "camping-trip:shopping" });
  assert.match(out2, /Shopping/);
  const camp = app.spaces.find("camping")!;
  assert.equal(app.lists.all({ spaceId: camp.id })[0].open, 2);
  assert.equal(app.lists.openCount("grocery"), 0, "nothing landed on the weekly grocery list");

  // Inside the space, no list named: goes to the space's own list.
  await tool("add_to_list", { items: ["Bug spray"] }, camp.id);
  assert.equal(app.lists.openCount("camping-trip:shopping"), 3);
  await tool("move_list_items", { items: ["marshmallows"], from: "camping-trip:shopping", to: "grocery" }, camp.id);
  assert.deepEqual(app.lists.items("grocery").map((i) => i.text), ["Marshmallows"]);

  await tool("save_memory", { content: "Campsite 14 is reserved.", subject: "Camping trip", kind: "fact" }, camp.id);
  assert.equal(app.memory.list({ spaceId: camp.id }).length, 1, "a note saved inside the space");
  assert.match(app.assistant.systemPrompt("hi", camp.id), /Campsite 14/);
  assert.match(app.assistant.systemPrompt("hi", HOME_ID), /Camping trip/, "Home chat knows the space exists");

  // Each space keeps its own running conversation.
  assert.notEqual(app.assistant.currentConversation(new Date(), camp.id), app.assistant.currentConversation(new Date(), HOME_ID));
});

test("starting to plan an occasion gives it a space", () => {
  const key = app.occasions.upsertOccasion({ name: "Test day", kind: "custom", date: "11-20" });
  const year = app.occasions.upcoming({ y: 2027, m: 1, d: 1 }).find((o) => o.key === key)!.date.y;
  assert.equal(app.updatePlan(key, year, {}), undefined, "not started: no space yet");
  const sp = app.updatePlan(key, year, { status: "planning" })!;
  assert.equal(sp.name, "Test day");
  assert.equal(sp.occasionKey, key);
  assert.equal(app.updatePlan(key, year, { status: "ready" })!.id, sp.id, "same space next time");

  // A space made by hand with the occasion's name is used instead of making a second one.
  const key2 = app.occasions.upsertOccasion({ name: "Other day", kind: "custom", date: "11-21" });
  const mine = app.spaces.create({ name: "Other day" });
  assert.equal(app.updatePlan(key2, year, { status: "planning" })!.id, mine.id);
  assert.equal(app.spaces.get(mine.id)!.date, `${year}-11-21`);
});

test("a plan's tasks, notes and budget live in its space", async () => {
  const key = app.occasions.upsertOccasion({ name: "Pat's party", kind: "custom", date: "11-20" });
  const today = () => localDate(new Date(), app.settings.get().general.timezone);
  const year = app.occasions.upcoming(today()).find((o) => o.key === key)!.date.y;
  assert.equal(app.planSpace(key, year), undefined);

  // The assistant adds tasks, a note and a budget: the space is made and gets them all.
  const out = await tool("update_occasion_plan", { occasion_key: key, add_tasks: ["Order cake", "Invite friends"], note: "Theme: dinosaurs", budget: "$150" });
  assert.match(out, /To do/);
  const sp = app.planSpace(key, year)!;
  assert.equal(sp.budget, "$150");
  assert.equal(app.occasions.getPlan(key, year).status, "planning");
  const todo = app.todoList(sp, false)!;
  assert.deepEqual(app.lists.items(todo).map((i) => i.text), ["Order cake", "Invite friends"]);
  assert.ok(app.memory.list({ spaceId: sp.id }).some((m) => m.content === "Theme: dinosaurs"));
  await tool("update_occasion_plan", { occasion_key: key, complete_tasks: ["order cake"] });
  assert.deepEqual(app.lists.items(todo).map((i) => i.text), ["Invite friends"]);
  assert.match(app.planPromptExtra(app.occasions.upcoming(today()).find((o) => o.key === key)!), /to do: Invite friends/);

  // Next year's space offers last year's To do list, unchecked.
  const next = app.updatePlan(key, year + 1, { status: "planning" })!;
  assert.notEqual(next.id, sp.id);
  assert.deepEqual(app.lastYearTodo(key, year + 1), { year, count: 2 });
  assert.deepEqual(app.copyLastYearTodo(key, year + 1).sort(), ["Invite friends", "Order cake"]);
  assert.equal(app.lists.items(app.todoList(next, false)!).length, 2, "all unchecked");
  assert.equal(app.lastYearTodo(key, year + 1), undefined, "offered only while the list is empty");

  // Removing the plan archives its spaces rather than deleting them.
  app.removeOccasion(key);
  assert.equal(app.spaces.get(sp.id)!.archived, true);
  assert.equal(app.spaces.get(next.id)!.archived, true);
  assert.equal(app.lists.items(todo, true).length, 2, "lists are kept");
});

test("plans' old checklists, notes and budgets move into their spaces once", () => {
  const path = join(mkdtempSync(join(tmpdir(), "plans-mig-")), "a.db");
  // A database as it was before planning moved into spaces (schema version 7).
  const raw = new DatabaseSync(path);
  for (const sql of MIGRATIONS.slice(0, 7)) raw.exec(sql);
  raw.exec("PRAGMA user_version=7");
  raw.exec("INSERT INTO occasions(key, name, kind, date) VALUES('custom:game-night', 'Game night', 'custom', '03-14')");
  raw.exec(`INSERT INTO plans(occasion_key, year, status, notes, checklist, budget, updated_at) VALUES
    ('custom:game-night', 2027, 'planning', 'Bring snacks
Ask Robin', '[{"text":"Buy dice","done":true},{"text":"Pick games","done":false}]', '$40', '2027-01-01T00:00:00Z'),
    ('custom:gone-day', 2026, 'ready', 'Old notes', '[]', '', '2026-01-01T00:00:00Z'),
    ('holiday:christmas', 2027, 'not_started', '', '[]', '', '2027-01-01T00:00:00Z')`);
  raw.close();
  const again = make(path);
  const sp = again.planSpace("custom:game-night", 2027)!;
  assert.equal(sp.name, "Game night");
  assert.equal(sp.date, "2027-03-14");
  assert.equal(sp.budget, "$40");
  const todo = again.todoList(sp, false)!;
  assert.deepEqual(again.lists.items(todo, true).map((i) => [i.text, !!i.done]), [["Pick games", false], ["Buy dice", true]]);
  assert.deepEqual(again.memory.list({ spaceId: sp.id }).map((m) => m.content), ["Plan notes: Bring snacks\nAsk Robin"]);
  assert.equal(again.occasions.getPlan("custom:game-night", 2027).status, "planning", "status stays with the plan");
  // A plan whose occasion is gone still keeps its notes, in a space of its own.
  const gone = again.planSpace("custom:gone-day", 2026)!;
  assert.equal(gone.name, "Gone day");
  assert.equal(again.memory.list({ spaceId: gone.id })[0].content, "Plan notes: Old notes");
  assert.equal(again.planSpace("holiday:christmas", 2027), undefined, "nothing to move: no space");
  assert.equal(again.movePlansToSpaces(), 0, "only once");
  again.stop();
});

test("migration keeps an older database's grocery list in Home", () => {
  const path = join(mkdtempSync(join(tmpdir(), "spaces-mig-")), "a.db");
  // A database as it was before spaces (schema version 2) with a grocery item and a chat.
  const raw = new DatabaseSync(path);
  for (const sql of MIGRATIONS.slice(0, 2)) raw.exec(sql);
  raw.exec("PRAGMA user_version=2");
  raw.exec("INSERT OR IGNORE INTO lists(name) VALUES('grocery')");
  raw.exec("INSERT INTO list_items(list_id, text, added_at) SELECT id, 'Rice', '2027-01-01T00:00:00Z' FROM lists WHERE name='grocery'");
  raw.close();
  const again = make(path);
  assert.deepEqual(again.lists.items("grocery").map((i) => i.text), ["Rice"]);
  const info = again.lists.info("grocery");
  assert.equal(info.title, "Grocery");
  assert.equal(info.spaceId, HOME_ID);
  assert.equal(again.homeSpace().name, "Home");
  again.stop();
});
