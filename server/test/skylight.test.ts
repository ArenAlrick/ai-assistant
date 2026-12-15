// Skylight connector and grocery sync, against an in-memory fake of Skylight's API.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { App } from "../src/app.ts";
import { MemorySecrets } from "../src/secrets.ts";
import type { SkylightAuth, Tokens } from "../src/skylight.ts";
import { OpenRouter } from "../src/llm/openrouter.ts";
import { formatRecipe, parseRecipe, recipeKey } from "../src/recipes.ts";

type Item = { id: string; label: string; status: string };
let items: Item[];
let failMealDeletes = false;
let extra: Record<string, { label: string; items: Item[] }>; // lists other than Grocery
let meals: { id: string; date: string; summary: string; note?: string; category: string; recipe?: string }[];
let recipes: { id: string; summary: string; description?: string; category: string }[];
let failRecipeAdds = false;
let dishesWritten: string[]; // dishes the (fake) model was asked to write a recipe for

/** Fake OpenRouter: answers every recipe request with a small JSON recipe. */
const llmFetch = (async (_url: string, init: any) => {
  const body = JSON.parse(init.body);
  const dish = String(body.messages.at(-1).content).match(/^Dish: (.*)$/m)![1];
  dishesWritten.push(dish);
  const content = JSON.stringify({ prep_minutes: 10, cook_minutes: 20, ingredients: [`1 lb ${dish.toLowerCase()}`], steps: ["Cook it.", "Serve it."] });
  return json({ model: "fake", choices: [{ finish_reason: "stop", message: { role: "assistant", content } }], usage: { prompt_tokens: 50, completion_tokens: 50, cost: 0.0001 } });
}) as typeof fetch;
let calls: string[];
let nextId: number;
let failWith: number | null;
let needCode: boolean;
let refreshes: number;

const tokens = (n: number): Tokens => ({ accessToken: `access-${n}`, refreshToken: `refresh-${n}`, expiresInMs: 3_600_000 });

class CodeNeeded extends Error {
  challenge = { submit: async (code: string) => { if (code !== "123456") throw new BadCode(); return tokens(2); }, resend: async () => {} };
}
class BadCode extends Error {}

const auth: SkylightAuth = {
  login: async (email, password) => {
    if (password !== "right") throw new Error("Skylight login failed: wrong email or password");
    if (needCode) throw new CodeNeeded();
    return tokens(1);
  },
  refresh: async () => (refreshes++, tokens(10 + refreshes)),
  challengeOf: (e) => (e instanceof CodeNeeded ? e.challenge : null),
  isBadCode: (e) => e instanceof BadCode,
};

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });

/** Fake Skylight API: one frame, a Grocery list and a To-do list, meals and calendar events. */
const skylightFetch = async (url: string, init: RequestInit) => {
  const u = new URL(url);
  const method = init.method ?? "GET";
  const path = u.pathname.replace(/^\/api/, "");
  calls.push(`${method} ${path}`);
  assert.match(String((init.headers as any).Authorization), /^Bearer access-/);
  if (failWith) return json({ error: "nope" }, failWith);
  const body = init.body ? JSON.parse(String(init.body)) : {};
  if (path === "/frames") return json({ data: [{ id: "f1", type: "frame", attributes: { name: "Kitchen" } }] });
  if (path === "/frames/f1/lists" && method === "POST") {
    const id = `L${nextId++}`;
    extra[id] = { label: body.label, items: [] };
    return json({ data: { id, attributes: { label: body.label, kind: body.kind } } }, 201);
  }
  if (path === "/frames/f1/lists") return json({ data: [
    { id: "todo", attributes: { label: "Chores", kind: "to_do" } },
    { id: "groc", attributes: { label: "Grocery", kind: "shopping" } },
    ...Object.entries(extra).map(([id, l]) => ({ id, attributes: { label: l.label, kind: "shopping" } })),
  ] });
  const item = path.match(/^\/frames\/f1\/lists\/(\w+)\/list_items(?:\/(\w+))?$/);
  if (item && (item[1] === "groc" || extra[item[1]])) {
    const [, listId, id] = item;
    const other = listId !== "groc" ? extra[listId] : null;
    if (other) {
      if (method === "GET") return json({ data: other.items.map((i) => ({ id: i.id, type: "list_item", attributes: { label: i.label, status: i.status } })) });
      if (method === "POST") {
        const it = { id: `s${nextId++}`, label: body.label, status: "pending" };
        other.items.push(it);
        return json({ data: { id: it.id, attributes: it } }, 201);
      }
      const f = other.items.find((i) => i.id === id);
      if (!f) return json({ error: "not found" }, 404);
      if (method === "PATCH") { Object.assign(f, body); return json({ data: { id, attributes: f } }); }
      if (method === "DELETE") { other.items = other.items.filter((i) => i !== f); return new Response(null, { status: 204 }); }
    }
    if (method === "GET") return json({ data: items.map((i) => ({ id: i.id, type: "list_item", attributes: { label: i.label, status: i.status } })) });
    if (method === "POST") {
      const it = { id: `s${nextId++}`, label: body.label, status: "pending" };
      items.push(it);
      return json({ data: { id: it.id, attributes: it } }, 201);
    }
    const found = items.find((i) => i.id === id);
    if (!found) return json({ error: "not found" }, 404);
    if (method === "PATCH") { Object.assign(found, body); return json({ data: { id, attributes: found } }); }
    if (method === "DELETE") { items = items.filter((i) => i !== found); return new Response(null, { status: 204 }); }
  }
  if (path === "/frames/f1/meals/categories") return json({ data: [{ id: "b", attributes: { label: "Breakfast" } }, { id: "d", attributes: { label: "Dinner" } }] });
  if (path === "/frames/f1/meals/recipes" && method === "GET") {
    return json({ data: recipes.map((r) => ({ id: r.id, type: "meal_recipe", attributes: { summary: r.summary, description: r.description ?? null },
      relationships: { meal_category: { data: { id: r.category, type: "meal_category" } } } })) });
  }
  if (path === "/frames/f1/meals/recipes" && method === "POST") {
    if (failRecipeAdds) return json({ error: "boom" }, 500);
    const r = { id: `r${nextId++}`, summary: body.summary, description: body.description, category: body.meal_category_id };
    recipes.push(r);
    return json({ data: { id: r.id, type: "meal_recipe", attributes: r } }, 201);
  }
  if (path === "/frames/f1/meals/sittings" && method === "POST") {
    // Like Skylight: a meal linked to a recipe must have a blank name, and shows the recipe's.
    if (body.meal_recipe_id && body.summary !== "") return json({ errors: { summary: ["must be blank"] } }, 422);
    const linked = recipes.find((r) => r.id === body.meal_recipe_id);
    const m = { id: `m${nextId++}`, date: body.date, summary: linked ? "" : body.summary, note: body.note, category: body.meal_category_id, recipe: linked?.id };
    meals.push(m);
    return json({ data: { id: m.id } }, 201);
  }
  if (path === "/frames/f1/meals/sittings" && method === "GET") {
    const lo = u.searchParams.get("date_min")!, hi = u.searchParams.get("date_max")!;
    return json({ data: meals.filter((m) => m.date >= lo && m.date <= hi).map((m) => ({
      id: m.id, type: "meal_sitting", attributes: { summary: m.summary, note: m.note ?? null, date: m.date, instances: [m.date], rrule: null },
      relationships: { meal_category: { data: { id: m.category, type: "meal_category" } }, meal_recipe: { data: m.recipe ? { id: m.recipe, type: "meal_recipe" } : null } },
    })), included: recipes.map((r) => ({ id: r.id, type: "meal_recipe", attributes: { summary: r.summary } })) });
  }
  const del = path.match(/^\/frames\/f1\/meals\/sittings\/(\w+)\/instances\/([\d-]+)$/);
  if (del && method === "DELETE" && failMealDeletes) return json({ error: "boom" }, 500);
  if (del && method === "DELETE") { meals = meals.filter((m) => m.id !== del[1]); return new Response(null, { status: 204 }); }
  if (path === "/frames/f1/calendar_events") {
    assert.equal(u.searchParams.get("date_min"), "2027-01-04");
    return json({
      data: [{ id: "e1", attributes: { summary: "Soccer practice", starts_at: "2027-01-05T17:30:00-05:00", ends_at: null, all_day: false }, relationships: { categories: { data: [{ id: "c1" }] } } }],
      included: [{ id: "c1", type: "category", attributes: { label: "Sam" } }],
    });
  }
  return json({ error: `unhandled ${method} ${path}` }, 500);
};

let app: App;
let secrets: MemorySecrets;

beforeEach(() => {
  items = [{ id: "s1", label: "Milk", status: "pending" }, { id: "s2", label: "Bread", status: "completed" }];
  meals = [];
  recipes = [];
  failRecipeAdds = false;
  dishesWritten = [];
  extra = {};
  failMealDeletes = false;
  calls = [];
  nextId = 100;
  failWith = null;
  needCode = false;
  refreshes = 0;
  secrets = new MemorySecrets();
  app = new App({ dbPath: ":memory:", skillsDir: "skills", secrets, desktopNotifications: false, profilePath: "/nonexistent", skylightAuth: auth, skylightFetch,
    llmFactory: (k) => new OpenRouter(k, llmFetch) });
});

async function connect() {
  const c = app.connectors.get("skylight");
  const r1 = await c.submit("account", { email: "pat@example.com", password: "right" });
  assert.equal(r1.next, "list");
  const listStep = r1.steps!.find((s) => s.id === "list")!;
  assert.equal(listStep.inputs![0].value, "f1|groc", "suggests the list named Grocery");
  assert.deepEqual(listStep.inputs![0].options!.map((o) => o.label), ["Grocery", "Chores"], "shopping lists first");
  return c.submit("list", { list: "f1|groc" });
}

test("wizard: wrong password, then sign in and pick the list", async () => {
  const c = app.connectors.get("skylight");
  assert.equal((await c.status()).connected, false);
  const bad = await c.submit("account", { email: "pat@example.com", password: "wrong" });
  assert.match(bad.error!, /wrong email or password/);
  assert.equal(await secrets.get("skylight_session"), null, "nothing saved on failure");

  const done = await connect();
  assert.equal(done.done, true);
  assert.match(done.message!, /Connected to "Grocery"\. Synced: 2 from Skylight/);
  const st = await c.status();
  assert.equal(st.connected, true);
  assert.equal(st.account, "pat@example.com");
  assert.match(st.detail!, /Grocery list: Grocery/);
  const saved = JSON.parse((await secrets.get("skylight_session"))!);
  assert.equal(saved.password, "right", "password kept in the secret store for re-sign-in");
  assert.equal(app.db.get("SELECT COUNT(*) n FROM kv WHERE value LIKE '%right%'")!.n, 0, "password never in the database");
});

test("wizard: emailed code step, bad code, then good code", async () => {
  needCode = true;
  const c = app.connectors.get("skylight");
  const r1 = await c.submit("account", { email: "pat@example.com", password: "right" });
  assert.equal(r1.next, "code");
  assert.deepEqual(r1.steps!.map((s) => s.id), ["account", "code", "list"]);
  assert.match((await c.submit("code", { code: "000000" })).error!, /didn't work/);
  const r2 = await c.submit("code", { code: "123 456" });
  assert.equal(r2.next, "list");
  assert.equal((await c.submit("list", { list: "f1|groc" })).done, true);
});

test("sync: pulls Skylight items, pushes app changes, both ways", async () => {
  app.lists.add("grocery", ["milks", "Eggs"], "chat"); // "milks" matches Skylight's "Milk" and gets linked
  await connect();
  const local = () => app.lists.items("grocery", true).map((i) => `${i.text}${i.done ? " ✓" : ""}`).sort();
  assert.deepEqual(local(), ["Bread ✓", "Eggs", "milks"]);
  assert.deepEqual(items.map((i) => i.label).sort(), ["Bread", "Eggs", "Milk"], "Eggs pushed, milk not duplicated");

  // Added in the app: pushed straight away.
  app.lists.add("grocery", ["Apples"], "app");
  await app.skylight.sync();
  assert.ok(items.some((i) => i.label === "Apples"));

  // Checked off in the app: Skylight shows it completed.
  app.lists.check("grocery", ["Eggs"]);
  await app.skylight.sync();
  assert.equal(items.find((i) => i.label === "Eggs")!.status, "completed");

  // Removed in the app: removed from Skylight.
  app.lists.remove("grocery", ["Apples"]);
  await app.skylight.sync();
  assert.ok(!items.some((i) => i.label === "Apples"));

  // Family adds and removes in Skylight: shows up after the next sync (opening Lists).
  items.push({ id: "s9", label: "Cheese", status: "pending" });
  items = items.filter((i) => i.label !== "Bread");
  const st = await app.skylight.sync();
  assert.equal(st.ok, true);
  assert.deepEqual(local(), ["Cheese", "Eggs ✓", "Milk"], "Skylight's wording wins once linked");

  // Clearing checked items removes them from Skylight too.
  app.lists.clearDone("grocery");
  await app.skylight.sync();
  assert.ok(!items.some((i) => i.label === "Eggs"));
});

test("sync: failure keeps the local list and reports a plain 'sync paused'", async () => {
  await connect();
  failWith = 503;
  app.lists.add("grocery", ["Rice"], "chat");
  const st = await app.skylight.sync();
  assert.equal(st.ok, false);
  assert.match(st.error!, /servers had a problem/);
  assert.ok(app.lists.items("grocery").some((i) => i.text === "Rice"), "item still on the local list");
  assert.match((await app.connectors.get("skylight").status()).error!, /^Sync paused/);
  failWith = null;
  assert.equal((await app.skylight.sync()).ok, true, "next trigger retries");
  assert.ok(items.some((i) => i.label === "Rice"));
});

test("sync: expired sign-in refreshes and keeps the rotated token", async () => {
  await connect();
  const s = JSON.parse((await secrets.get("skylight_session"))!);
  await secrets.set("skylight_session", JSON.stringify({ ...s, expiresAt: Date.now() - 1000 }));
  assert.equal((await app.skylight.sync()).ok, true);
  assert.equal(refreshes, 1);
  assert.equal(JSON.parse((await secrets.get("skylight_session"))!).refreshToken, "refresh-11");
});

test("meals: approved week goes to Skylight's Meals as dinners with a Kids line; resending replaces", async () => {
  await connect();
  app.meals.save("2027-01-03", "adults", [{ date: "2027-01-04", meal: "Chicken and rice" }, { date: "2027-01-05", meal: "Salmon" }]);
  app.meals.save("2027-01-03", "kids", [{ date: "2027-01-04", meal: "Chicken and rice" }, { date: "2027-01-05", meal: "Mac and cheese" }]);
  app.settings.update({ "meals.addRecipes": false });
  const r = await app.sendMealsToSkylight("2027-01-03");
  assert.deepEqual(r, { sent: 2 });
  assert.deepEqual(meals.map((m) => [m.date, m.summary, m.note ?? "", m.category]), [
    ["2027-01-04", "Chicken and rice", "", "d"],
    ["2027-01-05", "Salmon", "Kids: Mac and cheese", "d"],
  ]);
  assert.equal(app.meals.get("2027-01-03", "adults")!.status, "sent");
  await app.sendMealsToSkylight("2027-01-03");
  assert.equal(meals.length, 2, "resending replaces instead of duplicating");

  app.settings.update({ "meals.calendarPlan": false });
  assert.match((await app.sendMealsToSkylight("2027-01-03") as any).skipped, /turned off/);
});

test("meals: approving adults then kids gives one dinner per night, not two", async () => {
  await connect();
  app.settings.update({ "meals.addRecipes": false });
  app.meals.save("2027-01-03", "adults", [{ date: "2027-01-04", meal: "Chicken and rice" }, { date: "2027-01-05", meal: "Salmon" }], "approved");
  app.meals.save("2027-01-03", "kids", [{ date: "2027-01-04", meal: "Pizza" }, { date: "2027-01-05", meal: "Mac and cheese" }], "approved");
  // Both approvals arrive at once, like two quick clicks.
  await Promise.all([app.sendMealsToSkylight("2027-01-03"), app.sendMealsToSkylight("2027-01-03")]);
  await app.sendMealsToSkylight("2027-01-03");
  assert.deepEqual(meals.map((m) => [m.date, m.summary, m.note ?? ""]), [
    ["2027-01-04", "Chicken and rice", "Kids: Pizza"],
    ["2027-01-05", "Salmon", "Kids: Mac and cheese"],
  ]);
});

test("meals: cleans up copies it lost track of, and leaves the family's own meals alone", async () => {
  await connect();
  app.settings.update({ "meals.addRecipes": false });
  // An earlier send whose ids were never saved, plus meals someone added in Skylight.
  meals.push(
    { id: "old1", date: "2027-01-04", summary: "Chicken and rice", category: "d" },
    { id: "old2", date: "2027-01-05", summary: "Salmon", category: "d" },
    { id: "fam1", date: "2027-01-05", summary: "Tacos", category: "d" },
    { id: "fam2", date: "2027-01-04", summary: "Chicken and rice", category: "b" },
  );
  app.meals.save("2027-01-03", "adults", [{ date: "2027-01-04", meal: "Chicken and rice" }, { date: "2027-01-05", meal: "Salmon" }], "approved");
  await app.sendMealsToSkylight("2027-01-03");
  assert.deepEqual(meals.map((m) => [m.id.startsWith("m") ? "new" : m.id, m.date, m.summary]).sort(), [
    ["fam1", "2027-01-05", "Tacos"],
    ["fam2", "2027-01-04", "Chicken and rice"],
    ["new", "2027-01-04", "Chicken and rice"],
    ["new", "2027-01-05", "Salmon"],
  ]);
});

test("meals: a failed delete stops the send instead of adding a second copy", async () => {
  await connect();
  app.meals.save("2027-01-03", "adults", [{ date: "2027-01-04", meal: "Chicken and rice" }], "approved");
  await app.sendMealsToSkylight("2027-01-03");
  failMealDeletes = true;
  await assert.rejects(app.sendMealsToSkylight("2027-01-03"));
  assert.equal(meals.length, 1);
});

test("recipes: adds the ones Skylight is missing, reuses the ones it has, and links each night", async () => {
  await connect();
  await secrets.set("openrouter_api_key", "sk-or-test");
  recipes.push({ id: "own1", summary: "chicken  and Rice!", category: "d" }, { id: "own2", summary: "Pizzas", category: "b" });
  app.meals.save("2027-01-03", "adults", [
    { date: "2027-01-04", meal: "Chicken and rice" },
    { date: "2027-01-05", meal: "Lemon salmon", ingredients: ["1.5 lb salmon", "2 lemons"] },
    { date: "2027-01-06", meal: "Turkey tacos" },
  ]);
  app.meals.save("2027-01-03", "kids", [
    { date: "2027-01-04", meal: "Pizza" },
    { date: "2027-01-05", meal: "Mac and cheese" },
    { date: "2027-01-06", meal: "Turkey tacos" },
    { date: "2027-01-07", meal: "Mac & cheese" },
  ]);
  const r = await app.sendMealsToSkylight("2027-01-03") as any;
  assert.deepEqual(r, { sent: 4, recipesAdded: ["Lemon salmon", "Turkey tacos", "Mac and cheese"] });
  assert.deepEqual(dishesWritten, ["Lemon salmon", "Turkey tacos", "Mac and cheese"], "one recipe per dish, none for dishes Skylight has");
  const salmon = recipes.find((x) => x.summary === "Lemon salmon")!;
  assert.equal(salmon.category, "d");
  assert.match(salmon.description!, /^Serves 4 · Prep 10 min · Cook 20 min\n\nIngredients\n• 1 lb lemon salmon\n\nSteps\n1\. Cook it\.\n2\. Serve it\./);
  const tacos = recipes.find((x) => x.summary === "Turkey tacos")!;
  const mac = recipes.find((x) => x.summary === "Mac and cheese")!;
  assert.deepEqual(meals.map((m) => [m.date, m.recipe, m.note ?? ""]), [
    ["2027-01-04", "own1", "Kids: Pizza"],
    ["2027-01-05", salmon.id, "Kids: Mac and cheese"],
    ["2027-01-06", tacos.id, ""],
    ["2027-01-07", mac.id, "For the kids"],
  ]);

  // Approving again (say, the kids' plan after the adults') adds nothing and still replaces the week.
  const again = await app.sendMealsToSkylight("2027-01-03") as any;
  assert.deepEqual(again, { sent: 4, recipesAdded: [] });
  assert.equal(dishesWritten.length, 3);
  assert.equal(recipes.length, 5);
  assert.equal(meals.length, 4, "linked dinners are recognised and replaced, not duplicated");
});

test("recipes: without OpenRouter the dinners still go out and it says why no recipes were added", async () => {
  await connect();
  recipes.push({ id: "own1", summary: "Salmon", category: "d" });
  app.meals.save("2027-01-03", "adults", [{ date: "2027-01-04", meal: "Chicken and rice" }, { date: "2027-01-05", meal: "Salmon" }]);
  const r = await app.sendMealsToSkylight("2027-01-03") as any;
  assert.equal(r.sent, 2);
  assert.deepEqual(r.recipesAdded, []);
  assert.match(r.recipeProblem, /Couldn't write recipes for Chicken and rice: connect OpenRouter/);
  assert.deepEqual(meals.map((m) => [m.summary, m.recipe]), [["Chicken and rice", undefined], ["", "own1"]], "existing recipes are still linked");
});

test("recipes: a failed recipe add is reported and the dinners still go out", async () => {
  await connect();
  await secrets.set("openrouter_api_key", "sk-or-test");
  failRecipeAdds = true;
  app.meals.save("2027-01-03", "adults", [{ date: "2027-01-04", meal: "Chicken and rice" }, { date: "2027-01-05", meal: "Salmon" }]);
  const r = await app.sendMealsToSkylight("2027-01-03") as any;
  assert.equal(r.sent, 2);
  assert.match(r.recipeProblem, /Couldn't add a recipe for Chicken and rice: Skylight's servers had a problem/);
  assert.equal(dishesWritten.length, 1, "stops after the first failure instead of paying for more recipes");
  assert.deepEqual(meals.map((m) => m.summary), ["Chicken and rice", "Salmon"]);

  // Next approval tries again and fills in what's missing.
  failRecipeAdds = false;
  const r2 = await app.sendMealsToSkylight("2027-01-03") as any;
  assert.deepEqual(r2.recipesAdded, ["Chicken and rice", "Salmon"]);
  assert.equal(meals.length, 2);
});

test("recipes: turned off in Settings means no recipe calls at all", async () => {
  await connect();
  await secrets.set("openrouter_api_key", "sk-or-test");
  app.settings.update({ "meals.addRecipes": false });
  app.meals.save("2027-01-03", "adults", [{ date: "2027-01-04", meal: "Chicken and rice" }]);
  assert.deepEqual(await app.sendMealsToSkylight("2027-01-03"), { sent: 1 });
  assert.equal(calls.some((c) => c.includes("/recipes")), false);
  assert.deepEqual(dishesWritten, []);
});

test("recipes: names match ignoring capitals, punctuation and plurals, but not extra words", () => {
  assert.equal(recipeKey("Chicken Tacos"), recipeKey("chicken taco"));
  assert.equal(recipeKey("Mac & Cheese"), recipeKey("mac and cheese"));
  assert.equal(recipeKey("Grandma's Meatballs!"), recipeKey("grandmas meatball"));
  assert.equal(recipeKey("Baked potatoes"), recipeKey("baked potato"));
  assert.equal(recipeKey("Chicken quesadillas"), recipeKey("Chicken Quesadilla"));
  assert.notEqual(recipeKey("Chicken alfredo with broccoli"), recipeKey("Chicken alfredo"));
});

test("recipes: model replies are checked and tidied", () => {
  const d = parseRecipe('Here you go:\n{"prep_minutes": "15", "cook_minutes": 0, "ingredients": ["- 2 cups rice", ""], "steps": ["1. Rinse the rice."]}');
  assert.equal(formatRecipe(d), "Serves 4 · Prep 15 min\n\nIngredients\n• 2 cups rice\n\nSteps\n1. Rinse the rice.\n\nWritten by your assistant.");
  assert.throws(() => parseRecipe("Sorry, I can't."), /didn't return a recipe/);
  assert.throws(() => parseRecipe('{"ingredients": [], "steps": ["x"]}'), /missing ingredients/);
});

test("calendar: reads Skylight events with who they're for", async () => {
  assert.deepEqual(await app.skylight.events("2027-01-04", "2027-01-11", "America/Detroit"), [], "empty when not connected");
  await connect();
  const ev = await app.skylight.events("2027-01-04", "2027-01-11", "America/Detroit");
  assert.equal(ev.length, 1);
  assert.equal(ev[0].title, "Soccer practice");
  assert.deepEqual(ev[0].who, ["Sam"]);
});

test("disconnect forgets the sign-in and unlinks items but keeps the list", async () => {
  await connect();
  await app.connectors.get("skylight").disconnect();
  assert.equal(await secrets.get("skylight_session"), null);
  assert.equal((await app.connectors.get("skylight").status()).connected, false);
  assert.ok(app.lists.items("grocery", true).length > 0);
  assert.equal(app.db.get("SELECT COUNT(*) n FROM list_items WHERE external_id IS NOT NULL")!.n, 0);
});

test("other lists sync only when switched on, to a Skylight list of the same name", async () => {
  await connect();
  const sp = app.spaces.create({ name: "Beach week" });
  const packing = app.lists.create(sp.id, sp.slug, "Packing");
  app.lists.add(packing.key, ["Sunscreen"], "app");
  await app.skylight.sync();
  assert.deepEqual(Object.keys(extra), [], "off by default: nothing sent to Skylight");
  assert.equal(app.skylight.isLinked(packing.key), false);

  await app.skylight.enableList(packing.key);
  const [remoteId] = Object.keys(extra);
  assert.equal(extra[remoteId].label, "Packing");
  assert.deepEqual(extra[remoteId].items.map((i) => i.label), ["Sunscreen"]);
  assert.equal(app.lists.info(packing.key).sync, true);

  extra[remoteId].items.push({ id: "x1", label: "Towels", status: "pending" });
  await app.skylight.sync();
  assert.deepEqual(app.lists.items(packing.key).map((i) => i.text).sort(), ["Sunscreen", "Towels"]);
  assert.ok(items.every((i) => i.label !== "Towels"), "kept apart from Grocery");

  app.skylight.disableList(packing.key);
  app.lists.add(packing.key, ["Hats"], "app");
  await app.skylight.sync();
  assert.ok(!extra[remoteId].items.some((i) => i.label === "Hats"), "switched off: stays in the app");
  assert.throws(() => app.skylight.disableList("grocery"), /always syncs/);
});
