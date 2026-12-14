// Tools the model can call during chat. Each returns a short text result the model reads back.
import type { App } from "./app.ts";
import type { ToolDef } from "./llm/openrouter.ts";
import { SCHEMA } from "./settings.ts";
import { localDate } from "./time.ts";

type Ctx = { app: App; conversationId: number; saved: { id: number; content: string; action: string }[] };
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
      }, required: ["content", "subject"] },
    },
    run: ({ content, subject, kind, importance }, ctx) => {
      const s = ctx.app.settings.get().memory;
      if (!s.autoSave) return "Not saved: automatic saving is off in Settings > Memory. Ask the user if they want it saved.";
      const blocked = s.neverStore.find((t) => content.toLowerCase().includes(t.toLowerCase()));
      if (blocked) return `Not saved: the user asked never to store anything about "${blocked}".`;
      const { memory, action } = ctx.app.memory.save({ content, subject, kind, importance }, ctx.conversationId);
      ctx.saved.push({ id: memory.id, content: memory.content, action });
      return `${action} memory #${memory.id}`;
    },
  },
  {
    def: { name: "search_memory", description: "Search long-term memory for anything not already in context.", parameters: { type: "object", properties: { query: str("Words to search for") }, required: ["query"] } },
    run: ({ query }, ctx) => {
      const hits = ctx.app.memory.search(query, 15);
      return hits.length ? hits.map((m) => `#${m.id} [${m.subject}] ${m.content}`).join("\n") : "No matching memories.";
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
    def: { name: "add_to_list", description: "Add items to a list (default: the shared grocery list). Duplicates are skipped.", parameters: { type: "object", properties: { items: arr("Items, e.g. ['2% milk', 'bananas']"), list: str("List name, default 'grocery'") }, required: ["items"] } },
    run: ({ items, list }, ctx) => {
      const added = ctx.app.lists.add(list ?? "grocery", items);
      return added.length ? `Added: ${added.join(", ")}` : "Everything was already on the list.";
    },
  },
  {
    def: { name: "check_off_list", description: "Mark list items as bought or done.", parameters: { type: "object", properties: { items: arr("Item names"), list: str("default 'grocery'") }, required: ["items"] } },
    run: ({ items, list }, ctx) => {
      const hit = ctx.app.lists.check(list ?? "grocery", items);
      return hit.length ? `Checked off: ${hit.join(", ")}` : "None of those were on the list.";
    },
  },
  {
    def: { name: "remove_from_list", description: "Remove items from a list entirely.", parameters: { type: "object", properties: { items: arr("Item names"), list: str("default 'grocery'") }, required: ["items"] } },
    run: ({ items, list }, ctx) => {
      const hit = ctx.app.lists.remove(list ?? "grocery", items);
      return hit.length ? `Removed: ${hit.join(", ")}` : "None of those were on the list.";
    },
  },
  {
    def: { name: "view_list", description: "Show a list's open items.", parameters: { type: "object", properties: { list: str("default 'grocery'") } } },
    run: async ({ list }, ctx) => {
      const name = list ?? "grocery";
      let note = "";
      if (name === "grocery" && ctx.app.skylight.config()) {
        const st = await ctx.app.skylight.sync(); // get what the family added in Skylight
        if (!st.ok) note = `\n(Skylight sync paused: ${st.error})`;
      }
      const items = ctx.app.lists.items(name);
      return (items.length ? items.map((i) => `- ${i.text}`).join("\n") : "The list is empty.") + note;
    },
  },
  {
    def: {
      name: "update_occasion_plan",
      description: "Record progress on a birthday, anniversary or holiday plan. Use the occasion key from the upcoming list (e.g. 'holiday:christmas'). Mark status 'ready' when everything is arranged; that stops reminders.",
      parameters: { type: "object", properties: {
        occasion_key: str("e.g. 'birthday:sam', 'holiday:sweetest_day'"),
        status: { type: "string", enum: ["not_started", "planning", "ready", "skipped"] },
        notes: str("Full plan notes (replaces previous notes): ideas chosen, bookings, gifts"),
        add_tasks: arr("Checklist items to add, e.g. 'Book sitter'"),
        complete_tasks: arr("Checklist items now done"),
        budget: str("e.g. '$150'"),
      }, required: ["occasion_key"] },
    },
    run: (a, ctx) => {
      const today = localDate(new Date(), ctx.app.settings.get().general.timezone);
      const occ = ctx.app.occasions.upcoming(today).find((o) => o.key === a.occasion_key);
      if (!occ) return `Unknown occasion ${a.occasion_key}. Known: ${ctx.app.occasions.upcoming(today).map((o) => o.key).join(", ")}`;
      const checklist = [...occ.plan.checklist];
      for (const t of a.add_tasks ?? []) if (!checklist.some((c) => c.text === t)) checklist.push({ text: t, done: false });
      for (const t of a.complete_tasks ?? []) for (const c of checklist) if (c.text.toLowerCase() === String(t).toLowerCase()) c.done = true;
      ctx.app.occasions.updatePlan(occ.key, occ.date.y, {
        ...(a.status ? { status: a.status } : occ.plan.status === "not_started" ? { status: "planning" } : {}),
        ...(a.notes != null ? { notes: a.notes } : {}),
        ...(a.budget != null ? { budget: a.budget } : {}),
        checklist,
      });
      ctx.app.events.emit("plans", { key: occ.key });
      ctx.app.wakeScheduler();
      return `Updated plan for ${occ.name} ${occ.date.y}.`;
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
    def: { name: "add_occasion", description: "Add a yearly occasion that is not a birthday (anniversary, special day).", parameters: { type: "object", properties: { name: str("e.g. 'Wedding anniversary'"), kind: { type: "string", enum: ["anniversary", "custom"] }, date: str("MM-DD"), start_year: { type: "integer" } }, required: ["name", "date"] } },
    run: (a, ctx) => {
      const key = ctx.app.occasions.upsertOccasion({ name: a.name, kind: a.kind, date: a.date, startYear: a.start_year });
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
      name: "save_meal_plan",
      description: "Save a weekly meal plan so it shows on the Meals tab. One call per audience.",
      parameters: { type: "object", properties: {
        week_start: str("Sunday of the week, YYYY-MM-DD"),
        audience: { type: "string", enum: ["adults", "kids"] },
        status: { type: "string", enum: ["draft", "approved"] },
        days: { type: "array", items: { type: "object", properties: {
          date: str("YYYY-MM-DD"), meal: str("Dinner"), notes: str("Optional"), is_new: { type: "boolean", description: "A new food to try (kids)" },
          ingredients: arr("Ingredients to buy"),
        }, required: ["date", "meal"] } },
      }, required: ["week_start", "audience", "days"] },
    },
    run: async (a, ctx) => {
      const plan = ctx.app.meals.save(a.week_start, a.audience, a.days.map((d: any) => ({ date: d.date, meal: d.meal, notes: d.notes, isNew: d.is_new, ingredients: d.ingredients })), a.status ?? "draft");
      ctx.app.events.emit("meals", { weekStart: plan.weekStart });
      let extra = "";
      if (plan.status === "approved") {
        try {
          const r = await ctx.app.sendMealsToSkylight(plan.weekStart);
          extra = "sent" in r ? ` Sent ${r.sent} dinners to Skylight's Meals.` : ` Not sent to Skylight: ${r.skipped}`;
        } catch (e) {
          extra = ` Couldn't send to Skylight: ${(e as Error).message}`;
        }
      }
      return `Saved ${plan.audience} plan for week of ${plan.weekStart} (${plan.status}).${extra}`;
    },
  },
  {
    def: {
      name: "view_calendar",
      description: "Read the family's Skylight calendar events between two dates (read-only). Use it to plan around busy nights, or when asked what's coming up.",
      parameters: { type: "object", properties: { from: str("YYYY-MM-DD, first day"), to: str("YYYY-MM-DD, last day (inclusive)") }, required: ["from", "to"] },
    },
    run: async ({ from, to }, ctx) => {
      if (!ctx.app.skylight.config()) return "Skylight isn't connected, so there's no calendar to read yet.";
      if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !/^\d{4}-\d{2}-\d{2}$/.test(to)) return "from and to must be YYYY-MM-DD.";
      const end = new Date(`${to}T12:00:00Z`);
      end.setUTCDate(end.getUTCDate() + 1);
      const events = await ctx.app.skylight.events(from, end.toISOString().slice(0, 10), ctx.app.settings.get().general.timezone);
      if (!events.length) return `No Skylight events from ${from} to ${to}.`;
      return events.slice(0, 60).map((e) => `- ${e.allDay ? e.start.slice(0, 10) + " (all day)" : e.start}: ${e.title}${e.who.length ? ` [${e.who.join(", ")}]` : ""}`).join("\n");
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
