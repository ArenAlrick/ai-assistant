// Tools the model can call during chat. Each returns a short text result the model reads back.
import type { App } from "./app.ts";
import type { ToolDef } from "./llm/openrouter.ts";
import { googleError } from "./google.ts";
import { SCHEMA } from "./settings.ts";
import { plainError, type CalendarEvent } from "./skylight.ts";
import { localDate } from "./time.ts";
import { HOME_ID } from "./spaces.ts";
import { QUESTIONS } from "./meal-prefs.ts";
import { SECTIONS } from "./about-you.ts";
import { SecretError } from "./memory.ts";

/** The list a tool call means: what it named, else this space's first list (Home: the weekly groceries). */
function pickList(ctx: Ctx, ref: string | undefined, createIfMissing?: string): string {
  const spaceId = ctx.spaceId ?? HOME_ID;
  if (ref) {
    const hit = ctx.app.lists.resolve(ref, spaceId);
    if (hit) return hit.key;
    // "<space>:<list>" naming a real space but a new list: adding to it creates the list there.
    const [spRef, listTitle] = ref.includes(":") ? [ref.slice(0, ref.indexOf(":")), ref.slice(ref.indexOf(":") + 1)] : [];
    const target = spRef && listTitle?.trim() && createIfMissing !== undefined ? ctx.app.spaces.find(spRef) : undefined;
    if (target) return ctx.app.lists.create(target.id, target.slug, listTitle!.replace(/-/g, " ").replace(/^\w/, (c) => c.toUpperCase())).key;
    if (createIfMissing === undefined) throw new Error(`No list called "${ref}". Lists: ${ctx.app.lists.all().map((l) => `"${l.key}" (${l.title})`).join(", ")}`);
    const sp = ctx.app.spaces.get(spaceId)!;
    return ctx.app.lists.create(sp.id, sp.slug, ref).key;
  }
  if (spaceId === HOME_ID) return "grocery";
  const mine = ctx.app.lists.all({ spaceId });
  if (mine.length) return mine[0].key;
  const sp = ctx.app.spaces.get(spaceId)!;
  return ctx.app.lists.create(sp.id, sp.slug, createIfMissing || "Shopping").key;
}
const listLabel = (ctx: Ctx, key: string) => {
  const l = ctx.app.lists.info(key);
  const sp = ctx.app.spaces.get(l.spaceId);
  return `${l.title}${sp && sp.id !== HOME_ID ? ` (${sp.name})` : ""}`;
};

/** userText: the user's message this turn (private memories are only found when it's about them). */
type Ctx = { app: App; conversationId: number; saved: { id: number; content: string; action: string }[]; spaceId?: number; userText?: string };
type Handler = (args: any, ctx: Ctx) => string | Promise<string>;

const str = (description: string) => ({ type: "string", description });
const arr = (description: string) => ({ type: "array", items: { type: "string" }, description });

const defs: { def: ToolDef["function"]; run: Handler }[] = [
  {
    def: {
      name: "save_memory",
      description: "Save a durable fact or preference worth remembering across conversations (people, likes and dislikes, routines, decisions). Do not save small talk or things already in the profile. The user sees each save and can undo it.",
      parameters: { type: "object", properties: {
        content: str("One self-contained sentence, e.g. 'Ava won't eat mushrooms.'"),
        subject: str("Who or what it is about: a person's name, 'meals', 'groceries', 'home', 'work'..."),
        kind: { type: "string", enum: ["fact", "preference", "plan"] },
        importance: { type: "number", description: "0.1 trivia ... 0.5 useful ... 0.9 must never forget" },
        general: { type: "boolean", description: "In a space's chat: true if this is about life in general rather than this space. Ignored in the main chat." },
        private: { type: "boolean", description: "true when the user says to keep it private, or it's sensitive (money, health, relationships, anything they wouldn't want repeated). Money and health facts become private automatically." },
      }, required: ["content", "subject"] },
    },
    run: ({ content, subject, kind, importance, general, private: priv }, ctx) => {
      const s = ctx.app.settings.get().memory;
      if (!s.autoSave) return "Not saved: automatic saving is off in Settings > Memory. Ask the user if they want it saved.";
      const blocked = s.neverStore.find((t) => content.toLowerCase().includes(t.toLowerCase()));
      if (blocked) return `Not saved: the user asked never to store anything about "${blocked}".`;
      const spaceId = ctx.spaceId && ctx.spaceId !== HOME_ID && !general ? ctx.spaceId : null;
      let res;
      try {
        res = ctx.app.memory.save({ content, subject, kind, importance, spaceId, ...(priv ? { private: true } : {}) }, ctx.conversationId);
      } catch (e) {
        if (e instanceof SecretError) return `${e.message} Tell the user it wasn't saved, and save the rest without it if useful.`;
        throw e;
      }
      const { memory, action } = res;
      ctx.saved.push({ id: memory.id, content: memory.content, action });
      return `${action} memory #${memory.id}${memory.private ? " (private)" : ""}`;
    },
  },
  {
    def: { name: "search_memory", description: "Search long-term memory for anything not already in context.", parameters: { type: "object", properties: { query: str("Words to search for") }, required: ["query"] } },
    run: ({ query }, ctx) => {
      const hits = ctx.app.memory.forModel(ctx.app.memory.search(query, 15), ctx.userText ?? "");
      return hits.length ? hits.map((m) => `#${m.id} [${m.subject}] ${m.content}`).join("\n") : "No matching memories.";
    },
  },
  {
    def: {
      name: "update_interview",
      description: "Mark a section of the \"Get to know me\" interview done when you've covered it, or skipped when the user wants to skip it. Use the about-you skill for the questions.",
      parameters: { type: "object", properties: {
        section: { type: "string", enum: SECTIONS.filter((x) => x.mode === "chat").map((x) => x.id) },
        status: { type: "string", enum: ["done", "skipped", "todo"] },
      }, required: ["section", "status"] },
    },
    run: ({ section, status }, ctx) => {
      const v = ctx.app.aboutYou.mark(String(section), status);
      ctx.app.events.emit("memory", { action: "interview" });
      const left = v.sections.filter((x) => x.enabled && x.status === "todo").map((x) => x.title);
      return `Marked ${section} ${status}. ${v.done} of ${v.total} sections done.${left.length ? ` Left: ${left.join(", ")}.` : " All done."}`;
    },
  },
  {
    def: { name: "forget_memory", description: "Delete a memory by id when the user says it is wrong or asks you to forget it.", parameters: { type: "object", properties: { id: { type: "integer" } }, required: ["id"] } },
    run: ({ id }, ctx) => {
      const m = ctx.app.memory.delete(Number(id));
      if (m) ctx.saved.push({ id: m.id, content: m.content, action: "deleted" });
      return m ? `Deleted memory #${id}` : `No memory #${id}`;
    },
  },
  {
    def: {
      name: "add_to_list",
      description: "Add items to a list. In the main chat the default is the weekly grocery list; inside a space it's that space's list. Put things for a space's event or project on that space's list, not the weekly groceries. Duplicates are skipped.",
      parameters: { type: "object", properties: {
        items: arr("Items, e.g. ['2% milk', 'bananas']"),
        list: str("Optional list key (e.g. 'grocery', 'new-years-eve:shopping') or list name. A new name inside a space creates that list."),
      }, required: ["items"] },
    },
    run: ({ items, list }, ctx) => {
      const key = pickList(ctx, list, ctx.spaceId && ctx.spaceId !== HOME_ID ? list : list?.includes(":") ? "" : undefined);
      const added = ctx.app.lists.add(key, items);
      return added.length ? `Added to ${listLabel(ctx, key)}: ${added.join(", ")}` : `Everything was already on ${listLabel(ctx, key)}.`;
    },
  },
  {
    def: { name: "check_off_list", description: "Mark list items as bought or done.", parameters: { type: "object", properties: { items: arr("Item names"), list: str("Optional list key or name") }, required: ["items"] } },
    run: ({ items, list }, ctx) => {
      const key = pickList(ctx, list);
      const hit = ctx.app.lists.check(key, items);
      return hit.length ? `Checked off on ${listLabel(ctx, key)}: ${hit.join(", ")}` : `None of those were on ${listLabel(ctx, key)}.`;
    },
  },
  {
    def: { name: "remove_from_list", description: "Remove items from a list entirely.", parameters: { type: "object", properties: { items: arr("Item names"), list: str("Optional list key or name") }, required: ["items"] } },
    run: ({ items, list }, ctx) => {
      const key = pickList(ctx, list);
      const hit = ctx.app.lists.remove(key, items);
      return hit.length ? `Removed from ${listLabel(ctx, key)}: ${hit.join(", ")}` : `None of those were on ${listLabel(ctx, key)}.`;
    },
  },
  {
    def: {
      name: "move_list_items",
      description: "Move items from one list to another, e.g. party supplies that landed on the weekly groceries.",
      parameters: { type: "object", properties: { items: arr("Item names"), from: str("List key or name, e.g. 'grocery'"), to: str("List key or name, e.g. 'new-years-eve:shopping'") }, required: ["items", "from", "to"] },
    },
    run: ({ items, from, to }, ctx) => {
      const f = pickList(ctx, from);
      const t = pickList(ctx, to);
      if (f === t) return "Those are the same list.";
      const moved = ctx.app.lists.move(f, t, items);
      return moved.length ? `Moved to ${listLabel(ctx, t)}: ${moved.join(", ")}` : `None of those were on ${listLabel(ctx, f)}.`;
    },
  },
  {
    def: { name: "view_list", description: "Show a list's open items.", parameters: { type: "object", properties: { list: str("Optional list key or name") } } },
    run: async ({ list }, ctx) => {
      const name = pickList(ctx, list);
      let note = "";
      if (ctx.app.skylight.config() && ctx.app.skylight.isLinked(name)) {
        const st = await ctx.app.skylight.sync(); // get what the family added in Skylight
        if (!st.ok) note = `\n(Skylight sync paused: ${st.error})`;
      }
      const items = ctx.app.lists.items(name);
      return `${listLabel(ctx, name)}:\n` + (items.length ? items.map((i) => `- ${i.text}`).join("\n") : "The list is empty.") + note;
    },
  },
  {
    def: {
      name: "create_space",
      description: "Create a space: a project-like area with its own chat, lists and notes (e.g. 'New Year's Eve', 'Kitchen remodel'). Use it when the user starts planning something that has its own date or scope.",
      parameters: { type: "object", properties: { name: str("Short name"), date: str("Optional YYYY-MM-DD the space is about; it archives itself a week after"), description: str("One line about it") }, required: ["name"] },
    },
    run: ({ name, date, description }, ctx) => {
      const existing = ctx.app.spaces.find(name);
      if (existing && !existing.archived) return `A space "${existing.name}" (slug "${existing.slug}") already exists.`;
      const sp = ctx.app.spaces.create({ name, date, description });
      return `Created space "${sp.name}" (slug "${sp.slug}").`;
    },
  },
  {
    def: {
      name: "create_list",
      description: "Create a new list, in a space (default: the space you're chatting in, or Home in the main chat).",
      parameters: { type: "object", properties: { name: str("List name, e.g. 'Shopping', 'To do', 'Costco run'"), space: str("Optional space slug or name") }, required: ["name"] },
    },
    run: ({ name, space }, ctx) => {
      const sp = space ? ctx.app.spaces.find(space) : ctx.app.spaces.get(ctx.spaceId ?? HOME_ID);
      if (!sp) return `No space called "${space}". Create it first with create_space.`;
      const l = ctx.app.lists.create(sp.id, sp.slug, name);
      return `List "${l.title}" in ${sp.name} is ready (key "${l.key}").`;
    },
  },
  {
    def: {
      name: "update_occasion_plan",
      description: "Work on a birthday, anniversary, holiday or other plan. Use the occasion key from the upcoming list (e.g. 'holiday:christmas'). The plan's tasks, notes and budget live in the occasion's space (made the first time): tasks go on its \"To do\" list, notes are saved in the space. Mark status 'ready' when everything is arranged; that stops reminders.",
      parameters: { type: "object", properties: {
        occasion_key: str("e.g. 'birthday:sam', 'holiday:sweetest_day'"),
        status: { type: "string", enum: ["not_started", "planning", "ready", "skipped"] },
        note: str("Something to remember for this plan: an idea chosen, a booking, a gift. Saved as a note in the plan's space."),
        add_tasks: arr("Tasks to add to the plan's To do list, e.g. 'Book sitter'"),
        complete_tasks: arr("Tasks now done"),
        budget: str("e.g. '$150'"),
      }, required: ["occasion_key"] },
    },
    run: (a, ctx) => {
      const today = localDate(new Date(), ctx.app.settings.get().general.timezone);
      const occ = ctx.app.occasions.upcoming(today).find((o) => o.key === a.occasion_key);
      if (!occ) return `Unknown occasion ${a.occasion_key}. Known: ${ctx.app.occasions.upcoming(today).map((o) => o.key).join(", ")}`;
      const year = occ.date.y;
      const hasWork = (a.add_tasks ?? []).length || (a.complete_tasks ?? []).length || a.note || a.budget != null;
      let space = a.status ? ctx.app.updatePlan(occ.key, year, { status: a.status }) : ctx.app.planSpace(occ.key, year);
      if (hasWork && !space) space = ctx.app.startPlan(occ.key, year);
      if (!space) return `Updated plan for ${occ.name} ${year}.`;
      const done: string[] = [];
      if ((a.add_tasks ?? []).length) {
        const added = ctx.app.lists.add(ctx.app.todoList(space)!, a.add_tasks.map(String), "chat");
        if (added.length) done.push(`added ${added.length} task${added.length === 1 ? "" : "s"}`);
      }
      if ((a.complete_tasks ?? []).length) {
        const k = ctx.app.todoList(space, false);
        const checked = k ? ctx.app.lists.check(k, a.complete_tasks.map(String)) : [];
        if (checked.length) done.push(`checked off ${checked.join(", ")}`);
      }
      if (a.note) {
        ctx.app.memory.save({ content: String(a.note), subject: space.name, kind: "plan", source: "chat", spaceId: space.id }, ctx.conversationId);
        done.push("saved the note");
      }
      if (a.budget != null) {
        ctx.app.spaces.update(space.id, { budget: String(a.budget) });
        done.push(`set the budget to ${a.budget}`);
      }
      ctx.app.events.emit("plans", { key: occ.key });
      return `Updated plan for ${occ.name} ${year}${done.length ? `: ${done.join("; ")}` : ""}. Its space is "${space.name}" (slug "${space.slug}"); its tasks are on the "To do" list there, and other lists (shopping, guests) can go there too.`;
    },
  },
  {
    def: { name: "add_person", description: "Add or update a family member or friend and their birthday so birthday reminders start.", parameters: { type: "object", properties: { name: str("First name"), relation: str("e.g. wife, son, mother, friend"), birthday: str("MM-DD"), birth_year: { type: "integer" } }, required: ["name"] } },
    run: (a, ctx) => {
      ctx.app.occasions.upsertPerson({ name: a.name, relation: a.relation, birthday: a.birthday, birthYear: a.birth_year });
      ctx.app.wakeScheduler();
      return `Saved ${a.name}.`;
    },
  },
  {
    def: { name: "add_occasion", description: "Add an occasion to plan that is not a birthday: a yearly one (anniversary, special day), or a one-time one (a trip, a party) by giving once_year.", parameters: { type: "object", properties: { name: str("e.g. 'Wedding anniversary', 'Beach trip'"), kind: { type: "string", enum: ["anniversary", "custom"] }, date: str("MM-DD"), start_year: { type: "integer" }, once_year: { type: "integer", description: "Only for a one-time plan: the year it happens." } }, required: ["name", "date"] } },
    run: (a, ctx) => {
      const key = ctx.app.occasions.upsertOccasion({ name: a.name, kind: a.kind, date: a.date, startYear: a.start_year, onceYear: a.once_year });
      ctx.app.wakeScheduler();
      return `Saved ${a.name} as ${key}.`;
    },
  },
  {
    def: { name: "resolve_reminder", description: "Mark one of your reminders as done, dismissed, or snoozed after the user answers it.", parameters: { type: "object", properties: { id: { type: "integer" }, action: { type: "string", enum: ["done", "dismiss", "snooze"] } }, required: ["id", "action"] } },
    run: ({ id, action }, ctx) => {
      ctx.app.reminders.resolve(Number(id), action);
      ctx.app.events.emit("nudges", {});
      return `Reminder ${id}: ${action}`;
    },
  },
  {
    def: {
      name: "save_food_preference",
      description: "Save an answer from the food interview so it shows in Food preferences on the Meals tab (it is also a memory). Use this instead of save_memory for interview answers. Questions: " + QUESTIONS.map((q) => `${q.id} = ${q.label}`).join("; ") + ". Use regular_nights for dinners that are always the same night.",
      parameters: { type: "object", properties: {
        question: { type: "string", enum: QUESTIONS.map((q) => q.id) },
        answer: str("The answer in a few words. Replaces any earlier answer to the same question."),
        regular_nights: { type: "array", description: "Replaces all regular nights", items: { type: "object", properties: {
          day: { type: "integer", description: "0 = Sunday ... 6 = Saturday" }, meal: str("Dinner"), who: { type: "string", enum: ["everyone", "adults", "kids"] },
        }, required: ["day", "meal"] } },
      } },
    },
    run: (a, ctx) => {
      if (!a.question && !Array.isArray(a.regular_nights)) return "Give a question and answer, or regular_nights.";
      ctx.app.mealPrefs.update({
        ...(a.question ? { answers: { [a.question]: String(a.answer ?? "") } } : {}),
        ...(Array.isArray(a.regular_nights) ? { regular: a.regular_nights.map((r: any) => ({ day: r.day, meal: r.meal, who: r.who ?? "everyone" })) } : {}),
        started: true,
      });
      ctx.app.events.emit("meals", {});
      return a.question ? `Saved the ${a.question} answer to Food preferences.` : "Saved the regular nights.";
    },
  },
  {
    def: {
      name: "view_meal_plan",
      description: "Read a week's meal plan as shown on the Meals tab: both menus, skipped nights, the prep list, and whether it's approved.",
      parameters: { type: "object", properties: { week_start: str("Sunday of the week, YYYY-MM-DD. Leave empty for the week being planned next.") } },
    },
    run: (a, ctx) => {
      const ws = a.week_start || ctx.app.mealTargetWeek();
      const w = ctx.app.meals.week(ws);
      if (!w) return `There's no plan for the week of ${ws} yet.`;
      const line = (d: any) => `${d.date}: ${d.skip ? `(${d.skip})` : d.meal || "(nothing)"}${d.isNew ? " [new food]" : ""}${d.quick ? " [quick]" : ""}${d.notes ? ` (${d.notes})` : ""}`;
      return [`Week of ${ws}: ${w.status}`, "Adults:", ...(w.adults?.days ?? []).map(line), "Kids:", ...(w.kids?.days ?? []).map(line), w.prep.length ? `Prep: ${w.prep.join("; ")}` : ""].filter(Boolean).join("\n");
    },
  },
  {
    def: {
      name: "save_meal_plan",
      description: "Save a whole weekly meal plan so it shows on the Meals tab. One call per audience. To change one night of an existing plan, use change_dinner instead.",
      parameters: { type: "object", properties: {
        week_start: str("Sunday of the week, YYYY-MM-DD"),
        audience: { type: "string", enum: ["adults", "kids"] },
        status: { type: "string", enum: ["draft", "approved"], description: "Leave out to keep an approved plan approved." },
        days: { type: "array", items: { type: "object", properties: {
          date: str("YYYY-MM-DD"), meal: str("Dinner"), notes: str("Optional"), is_new: { type: "boolean", description: "A new food to try (kids)" },
          quick: { type: "boolean", description: "A quick dinner for a busy night" },
          skip: { type: "string", enum: ["out", "leftovers", "skip"], description: "No cooking this night" },
          ingredients: arr("Ingredients to buy"),
        }, required: ["date", "meal"] } },
        prep: arr("Optional prep-day steps for the week"),
      }, required: ["week_start", "audience", "days"] },
    },
    run: async (a, ctx) => {
      const plan = ctx.app.meals.save(a.week_start, a.audience, a.days.map((d: any) => ({ date: d.date, meal: d.meal, notes: d.notes, isNew: d.is_new, quick: d.quick, skip: d.skip, ingredients: d.ingredients })), a.status);
      if (Array.isArray(a.prep)) ctx.app.meals.setPrep(plan.weekStart, a.prep);
      if (a.status === "approved") ctx.app.meals.approve(plan.weekStart);
      ctx.app.events.emit("meals", { weekStart: plan.weekStart });
      let extra = "";
      if (ctx.app.meals.week(plan.weekStart)?.status === "approved") {
        const pub = await ctx.app.publishMealWeek(plan.weekStart);
        const r = pub.skylight;
        if (r && "sent" in r) {
          extra = ` Sent ${r.sent} dinners to Skylight's Meals.`;
          if (r.recipesAdded?.length) extra += ` Added ${r.recipesAdded.length} new ${r.recipesAdded.length === 1 ? "recipe" : "recipes"} to Skylight: ${r.recipesAdded.join(", ")}.`;
          if (r.recipeProblem) extra += ` ${r.recipeProblem}`;
        } else if (r && "skipped" in r) extra = ` Not sent to Skylight: ${r.skipped}`;
        else if (r && "error" in r) extra = ` Couldn't send to Skylight: ${r.error}`;
        const g = ctx.app.mealGroceryChanges(plan.weekStart);
        if (g.add.length || g.remove.length) extra += ` Grocery list: ${g.add.length} items to add and ${g.remove.length} to remove; the user can review them on the Meals tab, or you can add them with add_to_list.`;
        const email = pub.email;
        if (email && "sent" in email) extra += ` Emailed the plan and grocery list to ${email.to}.`;
        else if (email && "error" in email) extra += ` The email didn't go out: ${email.error}`;
      }
      return `Saved ${plan.audience} plan for week of ${plan.weekStart} (${plan.status}).${extra}`;
    },
  },
  {
    def: {
      name: "change_dinner",
      description: "Change one night of a saved meal plan (works after approval too; approved changes go to Skylight). Actions: set a new dinner, make the kids eat the same as the adults, skip a night (out, leftovers) or unskip it.",
      parameters: { type: "object", properties: {
        week_start: str("Sunday of the week, YYYY-MM-DD"),
        date: str("YYYY-MM-DD"),
        action: { type: "string", enum: ["set", "same", "skip", "unskip"] },
        audience: { type: "string", enum: ["adults", "kids", "both"], description: "For set: whose dinner; both = everyone eats it" },
        meal: str("For set: the dinner"),
        notes: str("For set: sides or a note"),
        ingredients: arr("For set: ingredients with amounts (filled in automatically when left out)"),
        is_new: { type: "boolean", description: "For set, kids: a new food" },
        skip: { type: "string", enum: ["out", "leftovers", "skip"] },
      }, required: ["week_start", "date", "action"] },
    },
    run: async (a, ctx) => {
      const r = await ctx.app.changeMealNight(a.week_start, { date: a.date, action: a.action, audience: a.audience, meal: a.meal, notes: a.notes, ingredients: a.ingredients, isNew: a.is_new, skip: a.skip });
      const sk = r.published?.skylight;
      const g = r.week.status === "approved" && r.week.groceryReviewed ? ctx.app.mealGroceryChanges(a.week_start) : null;
      return `Changed ${a.date}.${sk && "sent" in sk ? " Skylight updated." : sk && "error" in sk ? ` Skylight didn't get it: ${sk.error}` : ""}${g && (g.add.length || g.remove.length) ? ` The grocery list has ${g.add.length} items to add and ${g.remove.length} to remove; the Meals tab offers them for review.` : ""}`;
    },
  },
  {
    def: {
      name: "view_calendar",
      description: "Read the family's calendar events (Skylight and the chosen Google calendars) between two dates (read-only). Use it to plan around busy nights, or when asked what's coming up.",
      parameters: { type: "object", properties: { from: str("YYYY-MM-DD, first day"), to: str("YYYY-MM-DD, last day (inclusive)") }, required: ["from", "to"] },
    },
    run: async ({ from, to }, ctx) => {
      const app = ctx.app;
      if (!app.skylight.config() && !app.google.config()) return "No calendar is connected yet (Skylight or Google, in Settings > Connectors).";
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return "from and to must be YYYY-MM-DD.";
      const end = new Date(`${to}T12:00:00Z`);
      end.setUTCDate(end.getUTCDate() + 1);
      const toExcl = end.toISOString().slice(0, 10);
      const tz = app.settings.get().general.timezone;
      const events: CalendarEvent[] = [];
      const problems: string[] = [];
      if (app.skylight.config()) await app.skylight.events(from, toExcl, tz).then((e) => events.push(...e), (e) => problems.push(`Skylight: ${plainError(e)}`));
      if (app.google.config()) await app.google.events(from, toExcl, tz).then((e) => events.push(...e), (e) => problems.push(`Google: ${googleError(e)}`));
      events.sort((a, b) => a.start.localeCompare(b.start));
      const note = problems.length ? `\n(Couldn't read ${problems.join("; ")})` : "";
      if (!events.length) return `No events from ${from} to ${to}.${note}`;
      return events.slice(0, 80).map((e) => `- ${e.allDay ? e.start.slice(0, 10) + " (all day)" : e.start}: ${e.title}${e.who.length ? ` [${e.who.join(", ")}]` : ""} (${e.source === "google" ? e.calendar ?? "Google" : "Skylight"})`).join("\n") + note;
    },
  },
  {
    def: { name: "get_settings", description: "Read the app's current settings and which values are allowed.", parameters: { type: "object", properties: { section: str("Optional section id: " + SCHEMA.map((s) => s.id).join(", ")) } } },
    run: ({ section }, ctx) => {
      const s: any = ctx.app.settings.get();
      return SCHEMA.filter((x) => !section || x.id === section).map((sec) =>
        `[${sec.id}] ${sec.title}\n` + sec.fields.map((f) => `  ${f.path} = ${JSON.stringify(f.path.split(".").reduce((o: any, k) => o?.[k], s))} (${f.type}${f.options ? ": " + f.options.map((o) => o.value).join("|") : ""})`).join("\n"),
      ).join("\n");
    },
  },
  {
    def: { name: "change_setting", description: "Change one setting when the user asks (e.g. quiet hours, theme, reminder lead times). Confirm what changed.", parameters: { type: "object", properties: { path: str("Dotted path from get_settings, e.g. notifications.quietStart"), value: { description: "New value (string, number, boolean or list)" } }, required: ["path", "value"] } },
    run: ({ path, value }, ctx) => {
      ctx.app.settings.update({ [path]: value });
      return `Set ${path} to ${JSON.stringify(ctx.app.settings.value(path))}.`;
    },
  },
  {
    def: {
      name: "start_coding_job",
      description: "Hand coding work to the coding team (shown on the Agents tab). Read the coding-team skill first. The team plans, codes, tests and reviews on its own branch, then waits for the user's OK before pushing or opening a pull request.",
      parameters: { type: "object", properties: {
        request: str("What to build or fix, in the user's words plus any details they gave"),
        project: str("Project name or folder from list_coding_projects"),
        new_project: str("Name for a brand-new project instead of an existing one"),
      }, required: ["request"] },
    },
    run: ({ request, project, new_project }, ctx) => {
      const j = ctx.app.agents.create({ request, project, newProject: new_project });
      const ahead = ctx.app.agents.list().filter((x) => x.status === "queued" && x.id < j.id).length;
      return `Started coding job #${j.id} in ${new_project ? `a new project "${new_project}"` : j.projectName}.${ahead ? ` ${ahead} job(s) are ahead of it.` : ""} Progress, questions and approvals are on the Agents tab.`;
    },
  },
  {
    def: { name: "list_coding_projects", description: "List the projects the coding team may work on.", parameters: { type: "object", properties: {} } },
    run: (_a, ctx) => {
      const p = ctx.app.agents.projects();
      return p.length ? p.map((x) => `- ${x.name}: ${x.path}`).join("\n") : `No git projects in the allowed folders (${ctx.app.settings.get().agents.folders.join(", ")}). Offer to start a new project, or add a folder in Settings > Coding agents.`;
    },
  },
  {
    def: { name: "coding_jobs", description: "See the coding team's recent jobs and what each is waiting on.", parameters: { type: "object", properties: {} } },
    run: (_a, ctx) => {
      const jobs = ctx.app.agents.list(10);
      if (!jobs.length) return "No coding jobs yet.";
      return jobs.map((j) => `- #${j.id} ${j.title} [${j.projectName}]: ${j.status}${j.pending ? ` (waiting: ${j.pending.text})` : ""}${j.prUrl ? ` ${j.prUrl}` : ""}${j.error ? ` error: ${j.error}` : ""} ($${j.costUsd.toFixed(2)})`).join("\n");
    },
  },
  {
    def: { name: "read_skill", description: "Read a skill's instructions (SKILL.md) or one of its reference files before doing that kind of task.", parameters: { type: "object", properties: { name: str("Skill name"), file: str("Optional file inside the skill, default SKILL.md") }, required: ["name"] } },
    run: ({ name, file }, ctx) => ctx.app.skills.read(name, file ?? "SKILL.md"),
  },
];

export const TOOL_DEFS: ToolDef[] = defs.map((d) => ({ type: "function", function: d.def }));

export async function runTool(name: string, rawArgs: string, ctx: Ctx): Promise<string> {
  const tool = defs.find((d) => d.def.name === name);
  if (!tool) return `Error: unknown tool ${name}`;
  let args: any;
  try {
    args = rawArgs ? JSON.parse(rawArgs) : {};
  } catch {
    return "Error: arguments were not valid JSON. Try again.";
  }
  const required = ((tool.def.parameters as any).required ?? []) as string[];
  const missing = required.filter((k) => args[k] == null || args[k] === "");
  if (missing.length) return `Error: missing ${missing.join(", ")}`;
  try {
    return await tool.run(args, ctx);
  } catch (e) {
    return `Error: ${(e as Error).message}`;
  }
}
