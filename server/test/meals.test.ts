// Weekly meal planning on the Meals tab: planning, swaps, skipped nights, edits after approval,
// the grocery list from a plan, food preferences, and new-food feedback. The model is faked.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { App } from "../src/app.ts";
import { groceryChanges, isPantry, mergeIngredients } from "../src/grocery.ts";
import { OpenRouter } from "../src/llm/openrouter.ts";
import { MemorySecrets } from "../src/secrets.ts";
import { weekDates } from "../src/meals.ts";

const WEEK = "2027-01-03"; // a Sunday
const D = weekDates(WEEK);
let app: App;
let replies: string[];
let prompts: string[];

const llmFetch = (async (_url: string, init: any) => {
  const body = JSON.parse(init.body);
  prompts.push(body.messages.map((m: any) => m.content).join("\n"));
  const content = replies.shift();
  if (content === undefined) throw new Error("no scripted reply");
  return new Response(JSON.stringify({ model: "fake", choices: [{ finish_reason: "stop", message: { role: "assistant", content } }], usage: { prompt_tokens: 10, completion_tokens: 10, cost: 0.001 } }));
}) as typeof fetch;

const night = (date: string, adults: string, kids?: string, extra: any = {}) => ({
  date,
  shared: !kids,
  adults: { meal: adults, ingredients: [`1 lb ${adults.toLowerCase()} stuff`, "1 tsp salt"], ...extra.adults },
  ...(kids ? { kids: { meal: kids, ingredients: [`1 box ${kids.toLowerCase()}`], ...extra.kids } } : {}),
});
const fullPlan = () => JSON.stringify({
  nights: [
    night(D[0], "Grilled chicken", "Nuggets"), // Sunday: the regular pizza night overrides this
    night(D[1], "Lemon chicken", "Mac and cheese"),
    night(D[2], "Salmon", "Teriyaki chicken bites", { kids: { is_new: true } }),
    night(D[3], "Beef tacos"),
    night(D[4], "Chicken stir fry", "Popcorn chicken", { kids: { is_new: true } }),
    night(D[5], "Burgers", "Calzone", { kids: { is_new: true } }), // a third new food: not allowed
    night(D[6], "Chicken alfredo"),
  ],
  prep: ["Cook rice for Monday and Thursday", "Chop vegetables"],
});

beforeEach(async () => {
  replies = [];
  prompts = [];
  const secrets = new MemorySecrets();
  await secrets.set("openrouter_api_key", "k");
  app = new App({ dbPath: ":memory:", skillsDir: "skills", secrets, desktopNotifications: false, profilePath: "/nonexistent", llmFactory: (k) => new OpenRouter(k, llmFetch) });
  app.mealPrefs.update({ regular: [{ day: 0, meal: "Pizza", who: "everyone" }] });
});

test("planning fills the week, keeps regular nights, and allows at most two new foods", async () => {
  replies.push(fullPlan());
  const w = await app.mealPlanner.plan(WEEK);
  assert.equal(w.status, "draft");
  assert.equal(w.adults!.days.length, 7);
  assert.equal(w.adults!.days[0].meal, "Pizza");
  assert.equal(w.kids!.days[0].meal, "Pizza");
  assert.ok(w.adults!.days[0].fixed);
  assert.equal(w.kids!.days.filter((d) => d.isNew).length, 2);
  assert.equal(w.kids!.days[3].meal, "Beef tacos", "a shared night gives the kids the same dinner");
  assert.deepEqual(w.prep, ["Cook rice for Monday and Thursday", "Chop vegetables"]);
  assert.match(prompts[0], /Sunday: Pizza \(everyone\)/);
  assert.match(prompts[0], /Meal-prep day: Sunday/);
});

test("replanning keeps skipped nights; an approved week can't be replanned", async () => {
  replies.push(fullPlan());
  await app.mealPlanner.plan(WEEK);
  await app.changeMealNight(WEEK, { date: D[5], action: "skip", skip: "out" });
  replies.push(fullPlan());
  const again = await app.mealPlanner.plan(WEEK);
  assert.equal(again.adults!.days[5].skip, "out");
  assert.equal(again.kids!.days[5].skip, "out");
  app.meals.approve(WEEK);
  await assert.rejects(app.mealPlanner.plan(WEEK), /already approved/);
});

test("swaps: set a dinner (ingredients filled in), same as adults, undo", async () => {
  replies.push(fullPlan());
  await app.mealPlanner.plan(WEEK);
  replies.push(JSON.stringify({ ingredients: ["2 lb pork chops", "1 bag green beans"] }));
  const r = await app.changeMealNight(WEEK, { date: D[1], action: "set", audience: "adults", meal: "Pork chops" });
  const mon = r.week.adults!.days[1];
  assert.equal(mon.meal, "Pork chops");
  assert.deepEqual(mon.ingredients, ["2 lb pork chops", "1 bag green beans"]);
  assert.ok(!mon.changed, "draft changes aren't marked");
  const same = await app.changeMealNight(WEEK, { date: D[1], action: "same" });
  assert.equal(same.week.kids!.days[1].meal, "Pork chops");
  const undone = await app.changeMealNight(WEEK, { date: D[1], action: "restore", restore: same.undo });
  assert.equal(undone.week.kids!.days[1].meal, "Mac and cheese");
});

test("grocery: merged, pantry left off, then changes after approval offer adds and removals", async () => {
  replies.push(fullPlan());
  await app.mealPlanner.plan(WEEK);
  app.meals.approve(WEEK);
  const first = app.mealGroceryChanges(WEEK);
  const texts = first.add.map((a) => a.text);
  assert.ok(!texts.some((t) => /salt/.test(t)), "salt is a pantry basic");
  assert.ok(texts.includes("1 box nuggets") === false, "Sunday is pizza for everyone, so no nuggets");
  assert.ok(texts.includes("1 lb salmon stuff"));
  assert.equal(first.remove.length, 0);
  // Untick one item; add the rest.
  const add = texts.filter((t) => t !== "1 lb burgers stuff");
  app.applyMealGrocery(WEEK, { add, declined: ["1 lb burgers stuff"], remove: [] });
  assert.ok(app.lists.items("grocery").some((i) => i.text === "1 lb salmon stuff"));
  assert.equal(app.mealGroceryChanges(WEEK).add.length, 0, "nothing new, and the unticked item isn't offered again");

  // Change Tuesday after approval: it's marked, and the grocery list has one to add and one to remove.
  const r = await app.changeMealNight(WEEK, { date: D[2], action: "set", audience: "adults", meal: "Shrimp tacos", ingredients: ["1 lb shrimp"] });
  assert.ok(r.week.adults!.days[2].changed);
  assert.equal(r.week.status, "approved");
  assert.deepEqual(app.mealWeekView(r.week).groceryPending, { add: 1, remove: 1 });
  const c = app.mealGroceryChanges(WEEK);
  assert.deepEqual(c.add.map((a) => a.text), ["1 lb shrimp"]);
  assert.deepEqual(c.remove, ["1 lb salmon stuff"]);
  app.applyMealGrocery(WEEK, { add: ["1 lb shrimp"], declined: [], remove: c.remove });
  const list = app.lists.items("grocery").map((i) => i.text);
  assert.ok(list.includes("1 lb shrimp") && !list.includes("1 lb salmon stuff"));
});

test("grocery: a removal never touches items bought already or added by hand", () => {
  const c = groceryChanges([{ meal: "Tacos", ingredients: ["1 lb beef"] }], { pantry: [], added: ["1 lb beef", "2 lb chicken", "1 lb fish"], declined: [], listOpen: ["1 lb beef", "2 lb chicken", "milk"] });
  assert.deepEqual(c.remove, ["2 lb chicken"], "fish was bought (not open), milk wasn't added by the plan");
});

test("grocery: a new amount replaces the old line instead of adding a second one", () => {
  const c = groceryChanges([{ meal: "Tacos", ingredients: ["2 lb beef"] }, { meal: "Chili", ingredients: ["1 lb beef"] }], { pantry: [], added: ["2 lb beef"], declined: [], listOpen: ["2 lb beef"] });
  assert.deepEqual(c.add, [{ text: "3 lb beef", for: ["Tacos", "Chili"], onList: false, replaces: "2 lb beef" }]);
  assert.deepEqual(c.remove, ["2 lb beef"]);
});

test("grocery merge adds up amounts and handles fractions and plurals", () => {
  assert.deepEqual(mergeIngredients(["1 lb chicken breast", "2 lbs chicken breast", "1 lemon", "2 lemons", "1/2 cup rice", "1 1/2 cups rice", "1 (15 oz) can black beans", "1 can black beans"]).map((m) => m.text),
    ["3 lb chicken breast", "3 lemons", "2 cups rice", "2 cans black beans"]);
  assert.ok(isPantry("salt and pepper to taste", ["salt and pepper"]));
  assert.ok(!isPantry("1 red bell pepper", ["pepper"]), "bell pepper isn't the pantry's pepper");
});

test("skipped nights aren't sent or shopped for", async () => {
  replies.push(fullPlan());
  await app.mealPlanner.plan(WEEK);
  await app.changeMealNight(WEEK, { date: D[2], action: "skip", skip: "leftovers" });
  const texts = app.mealGroceryChanges(WEEK).add.map((a) => a.text);
  assert.ok(!texts.includes("1 lb salmon stuff"));
  const back = await app.changeMealNight(WEEK, { date: D[2], action: "unskip" });
  assert.equal(back.week.adults!.days[2].meal, "Salmon", "unskipping brings the dinner back");
});

test("food preferences are memories, editable and removable", () => {
  const p = app.mealPrefs.update({ answers: { proteins: "Chicken and salmon", kidsSafe: "Nuggets, pizza" } });
  assert.equal(p.answers.proteins, "Chicken and salmon");
  assert.ok(p.started);
  const mem = app.memory.list({ subject: "kids meals" });
  assert.ok(mem.some((m) => m.content.includes("Nuggets, pizza")));
  app.mealPrefs.update({ answers: { proteins: "Mostly chicken" } });
  assert.equal(app.mealPrefs.get().answers.proteins, "Mostly chicken");
  assert.equal(app.memory.list({ subject: "meals" }).filter((m) => m.content.includes("favorite proteins")).length, 1, "edits update the same memory");
  app.mealPrefs.update({ answers: { proteins: "" } });
  assert.equal(app.mealPrefs.get().answers.proteins, undefined);
  assert.match(app.mealPrefs.summary(), /Kids' safe favorites: Nuggets, pizza/);
});

test("a food interview done in chat counts: no banner, and its notes show under Saved from chat", async () => {
  const { runTool } = await import("../src/tools.ts");
  const ctx = { app, conversationId: app.assistant.currentConversation(new Date()), saved: [] } as any;
  await runTool("save_memory", JSON.stringify({ content: "The kids love ranch with everything", subject: "kids meals", kind: "preference" }), ctx);
  const p = app.mealPrefs.get();
  assert.ok(p.started, "chat notes count as the interview being done");
  assert.ok(p.fromChat.some((n) => n.content === "The kids love ranch with everything"));
  assert.ok(!p.fromChat.some((n) => n.content.startsWith("Food preferences,")), "the tab's own answers aren't listed twice");

  const out = await runTool("save_food_preference", JSON.stringify({ question: "kidsDips", answer: "Ranch, ketchup" }), ctx);
  assert.match(out, /Saved/);
  assert.equal(app.mealPrefs.get().answers.kidsDips, "Ranch, ketchup", "chat interview answers fill the Food preferences panel");
  await runTool("save_food_preference", JSON.stringify({ regular_nights: [{ day: 0, meal: "Pizza" }] }), ctx);
  assert.deepEqual(app.mealPrefs.get().regular, [{ day: 0, meal: "Pizza", who: "everyone" }]);
});

test("new-food feedback is asked for once, saved to the plan and to memory", async () => {
  replies.push(fullPlan());
  await app.mealPlanner.plan(WEEK);
  app.meals.approve(WEEK);
  const due = app.meals.feedbackDue("2027-01-10");
  assert.deepEqual(due.map((d) => d.meal), ["Teriyaki chicken bites", "Popcorn chicken"]);
  app.mealFeedback(WEEK, D[2], "liked");
  assert.equal(app.meals.feedbackDue("2027-01-10").length, 1);
  assert.ok(app.memory.list({ subject: "kids meals" }).some((m) => m.content.startsWith("Kids liked Teriyaki chicken bites")));
  assert.deepEqual(app.meals.feedbackHistory(), [{ meal: "Teriyaki chicken bites", feedback: "liked" }]);
});

test("the Meals tab plans from Sunday: on a Sunday that's today, otherwise the next Sunday", () => {
  assert.equal(app.mealTargetWeek(new Date("2027-01-03T15:00:00Z")), "2027-01-03");
  assert.equal(app.mealTargetWeek(new Date("2027-01-05T15:00:00Z")), "2027-01-10");
  assert.equal(app.mealCurrentWeek(new Date("2027-01-05T15:00:00Z")), "2027-01-03");
  assert.equal(app.settings.get().meals.planDay, "sunday");
  assert.equal(app.settings.get().meals.groceryListTime, "11:00", "the grocery list comes after the 10 AM planning reminder");
});
