// Settings: one schema drives the Settings screen, the API, and the app-configuration skill.
import type { Db } from "./db.ts";
import { HOLIDAYS } from "./holidays.ts";

export type FieldType = "text" | "toggle" | "time" | "number" | "select" | "numberList" | "textList" | "email" | "path";
export type Field = {
  path: string;          // dotted path into the settings object
  label: string;
  type: FieldType;
  help?: string;
  options?: { value: string; label: string }[];
  min?: number;
  max?: number;
};
export type Section = { id: string; title: string; description: string; fields: Field[] };

export const DEFAULT_MODEL = "deepseek/deepseek-v4.1-flash-1214";
export const FALLBACK_MODEL = "deepseek/deepseek-v4.1-flash";

export function defaultSettings() {
  return {
    general: { assistantName: "", userName: "", timezone: "America/Detroit", startAtLogin: true, openWindowAtLogin: false },
    appearance: { theme: "system", density: "roomy", textScale: 100, palette: "provence" },
    notifications: { desktop: true, phonePush: false, sound: false, quietStart: "20:00", quietEnd: "07:00", maxPerDay: 10, snoozeHours: 24 },
    occasions: {
      firstReminderDays: 60,
      followUpDays: [30, 14, 7, 2],
      reminderTime: "09:00",
      holidays: Object.fromEntries(HOLIDAYS.map((h) => [h.key, true])) as Record<string, boolean>,
    },
    meals: {
      groceryCheckTime: "17:30",
      groceryListDay: "sunday",
      groceryListTime: "11:00",
      shoppingCheckDay: "monday",
      planDay: "sunday",
      planTime: "10:00",
      prepDay: "sunday",
      pantry: ["salt", "pepper", "black pepper", "salt and pepper", "kosher salt", "oil", "olive oil", "vegetable oil", "cooking spray", "butter", "flour", "sugar", "brown sugar", "garlic powder", "onion powder", "paprika", "chili powder", "cumin", "oregano", "italian seasoning", "cinnamon", "baking powder", "baking soda", "vanilla extract", "water"] as string[],
      emailPlan: true,
      calendarPlan: true,
      addRecipes: true,
      emailTo: "",
    },
    calendarReminders: {
      tomorrow: true,
      tomorrowTime: "19:00",
      beforeEach: false,
      beforeMinutes: 60,
      prep: true,
      prepDays: [14, 3],
      prepWords: ["party", "trip", "vacation", "recital", "wedding", "graduation", "shower", "concert", "tournament", "play"] as string[],
    },
    models: {
      chat: DEFAULT_MODEL,
      planning: DEFAULT_MODEL,
      coding: DEFAULT_MODEL,
      codingLead: DEFAULT_MODEL,
      codingTester: DEFAULT_MODEL,
      codingReviewer: DEFAULT_MODEL,
      memory: DEFAULT_MODEL,
      monthlyCapUsd: 25,
      warnAtPercent: 80,
    },
    privacy: { zeroRetention: true, blockSecrets: true },
    memory: { autoSave: true, showSaved: true, neverStore: [] as string[], chatRetentionDays: 365, turnsPerConversation: 40, idleHoursBeforeSummary: 3 },
    backups: { folder: "~/AssistantBackups", time: "03:00", keep: 14, keepWeekly: 8, keepMonthly: 12 },
    agents: {
      askBeforePush: true,
      askBeforePullRequest: true,
      folders: ["~/Code", "~/Claude"],
      commands: "free" as "free" | "installs" | "every",
      jobBudgetUsd: 3,
      maxFixRounds: 3,
    },
  };
}
export type Settings = ReturnType<typeof defaultSettings>;

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"].map((d) => ({ value: d, label: d[0].toUpperCase() + d.slice(1) }));

export const SCHEMA: Section[] = [
  { id: "general", title: "General", description: "Names and time zone.", fields: [
    { path: "general.assistantName", label: "Assistant name", type: "text", help: "What the assistant calls itself. Leave empty to pick later." },
    { path: "general.userName", label: "Your name", type: "text" },
    { path: "general.timezone", label: "Time zone", type: "text", help: "IANA name, e.g. America/Detroit" },
    { path: "general.startAtLogin", label: "Start the assistant when you log in", type: "toggle", help: "It runs quietly by the clock so reminders still come. Desktop app only." },
    { path: "general.openWindowAtLogin", label: "Open the window at login", type: "toggle", help: "Off: it starts hidden by the clock; click its icon to open it." },
  ] },
  { id: "appearance", title: "Appearance", description: "Theme, colors and spacing.", fields: [
    { path: "appearance.theme", label: "Theme", type: "select", options: [{ value: "system", label: "Follow system" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }] },
    { path: "appearance.palette", label: "Accent palette", type: "select", options: [{ value: "provence", label: "Provence (from your wallpaper)" }, { value: "harvest", label: "Harvest (warm)" }, { value: "meadow", label: "Meadow (green)" }] },
    { path: "appearance.density", label: "Density", type: "select", options: [{ value: "roomy", label: "Roomy" }, { value: "compact", label: "Compact" }] },
    { path: "appearance.textScale", label: "Text size (%)", type: "number", min: 80, max: 150 },
  ] },
  { id: "notifications", title: "Notifications", description: "How and when the assistant may interrupt you.", fields: [
    { path: "notifications.desktop", label: "Desktop pop-ups", type: "toggle" },
    { path: "notifications.phonePush", label: "iPhone notifications", type: "toggle", help: "Needs the iPhone connector." },
    { path: "notifications.sound", label: "Sound", type: "toggle" },
    { path: "notifications.quietStart", label: "Quiet hours start", type: "time" },
    { path: "notifications.quietEnd", label: "Quiet hours end", type: "time" },
    { path: "notifications.maxPerDay", label: "Most prompts per day", type: "number", min: 1, max: 50 },
    { path: "notifications.snoozeHours", label: "Snooze length (hours)", type: "number", min: 1, max: 168 },
  ] },
  { id: "occasions", title: "People and dates", description: "When to start asking about birthdays, anniversaries and holidays.", fields: [
    { path: "occasions.firstReminderDays", label: "First reminder (days before)", type: "number", min: 1, max: 180 },
    { path: "occasions.followUpDays", label: "Follow-ups (days before)", type: "numberList", help: "Stops once the plan is marked ready." },
    { path: "occasions.reminderTime", label: "Time of day for occasion reminders", type: "time" },
    ...HOLIDAYS.map((h) => ({ path: `occasions.holidays.${h.key}`, label: h.name, type: "toggle" as const })),
  ] },
  { id: "meals", title: "Meals and groceries", description: "Grocery check-ins and the weekly meal plan.", fields: [
    { path: "meals.groceryCheckTime", label: "Daily \"anything to add?\" time", type: "time" },
    { path: "meals.groceryListDay", label: "Send the grocery list on", type: "select", options: DAYS },
    { path: "meals.groceryListTime", label: "Grocery list time", type: "time" },
    { path: "meals.shoppingCheckDay", label: "Backup shopping day", type: "select", options: DAYS, help: "Asks only if items are still unchecked." },
    { path: "meals.planDay", label: "Weekly meal plan day", type: "select", options: DAYS, help: "Plans the 7 nights from the first Sunday on or after this day." },
    { path: "meals.planTime", label: "Weekly meal plan time", type: "time" },
    { path: "meals.prepDay", label: "Meal-prep day", type: "select", options: [{ value: "none", label: "No prep day" }, ...DAYS], help: "Plans include a short prep list for this day, so weeknight dinners go faster." },
    { path: "meals.pantry", label: "Always have (never added to the grocery list)", type: "textList", help: "Pantry basics left off the grocery list made from a meal plan. Separate with commas." },
    { path: "meals.emailPlan", label: "Email the plan and grocery list", type: "toggle" },
    { path: "meals.calendarPlan", label: "Add dinners to Skylight's Meals", type: "toggle", help: "Sent when you approve the week's plan." },
    { path: "meals.addRecipes", label: "Add missing recipes to Skylight", type: "toggle", help: "When dinners go to Skylight, any meal its recipe box doesn't have gets a recipe, and each night links to its recipe." },
    { path: "meals.emailTo", label: "Send to", type: "email" },
  ] },
  { id: "calendarReminders", title: "Calendar reminders", description: "Reminders from your Google calendars. Needs the Google connector.", fields: [
    { path: "calendarReminders.tomorrow", label: "Evening heads-up about tomorrow's events", type: "toggle", help: "One pop-up listing tomorrow's events, only on days that have some." },
    { path: "calendarReminders.tomorrowTime", label: "Heads-up time", type: "time", help: "Before quiet hours start, or it waits until morning and is skipped." },
    { path: "calendarReminders.beforeEach", label: "Remind me before each timed event", type: "toggle", help: "Google can already alert your phone, and these count toward the daily limit." },
    { path: "calendarReminders.beforeMinutes", label: "How long before (minutes)", type: "number", min: 5, max: 1440 },
    { path: "calendarReminders.prep", label: "Planning reminders for events that need prep", type: "toggle" },
    { path: "calendarReminders.prepDays", label: "Planning reminders (days before)", type: "numberList" },
    { path: "calendarReminders.prepWords", label: "Events that need prep have these words", type: "textList", help: "Matched in the event's title, e.g. party, trip, recital." },
  ] },
  { id: "models", title: "Models and spending", description: "Which model does each job, and the monthly cap.", fields: [
    { path: "models.chat", label: "Chat model", type: "text", help: "Any OpenRouter model id." },
    { path: "models.planning", label: "Planning model", type: "text" },
    { path: "models.codingLead", label: "Coding team: Lead (plans the work)", type: "text" },
    { path: "models.coding", label: "Coding team: Coder", type: "text" },
    { path: "models.codingTester", label: "Coding team: Tester", type: "text" },
    { path: "models.codingReviewer", label: "Coding team: Reviewer", type: "text" },
    { path: "models.memory", label: "Memory upkeep model", type: "text" },
    { path: "models.monthlyCapUsd", label: "Monthly cap (USD)", type: "number", min: 0, max: 1000 },
    { path: "models.warnAtPercent", label: "Warn at (% of cap)", type: "number", min: 10, max: 100 },
  ] },
  { id: "memory", title: "Memory", description: "What the assistant keeps and for how long.", fields: [
    { path: "memory.autoSave", label: "Save new facts automatically", type: "toggle" },
    { path: "memory.showSaved", label: "Show what was saved", type: "toggle" },
    { path: "memory.neverStore", label: "Never store these topics", type: "textList" },
    { path: "memory.chatRetentionDays", label: "Keep chat history (days)", type: "number", min: 7, max: 3650 },
    { path: "memory.turnsPerConversation", label: "Summarize a chat after this many turns", type: "number", min: 10, max: 200 },
    { path: "memory.idleHoursBeforeSummary", label: "Or after this many idle hours", type: "number", min: 1, max: 48 },
  ] },
  { id: "privacy", title: "Privacy", description: "What may leave this computer. Your memories, lists and settings are kept in the database on this computer. When you chat, the AI model sees your message and the few memories that matter for it, through OpenRouter.", fields: [
    { path: "privacy.zeroRetention", label: "Only use AI providers that keep nothing", type: "toggle", help: "Every request asks OpenRouter for providers that don't store your messages or train on them (zero data retention). A few models aren't offered that way; this page says if yours isn't." },
    { path: "privacy.blockSecrets", label: "Block passwords, card and account numbers", type: "toggle", help: "Anything that looks like a password, Social Security number, card or account number is never saved to memory, and is replaced with \"[removed]\" before a message is sent." },
  ] },
  { id: "backups", title: "Backups", description: "A nightly copy of everything the assistant knows: memories, lists, spaces, plans, settings and your family profile. API keys and passwords aren't included.", fields: [
    { path: "backups.folder", label: "Backup folder on this computer", type: "path", help: "Every backup goes here first. To also send a copy to a NAS or another computer, set up a network folder below." },
    { path: "backups.time", label: "Backup time", type: "time" },
    { path: "backups.keep", label: "Nightly backups to keep", type: "number", min: 1, max: 365 },
    { path: "backups.keepWeekly", label: "Weekly backups to keep in the network folder", type: "number", min: 0, max: 104, help: "The last backup of each week, kept on top of the nightly ones." },
    { path: "backups.keepMonthly", label: "Monthly backups to keep in the network folder", type: "number", min: 0, max: 120 },
  ] },
  { id: "agents", title: "Coding agents", description: "Rules for the coding team on the Agents tab.", fields: [
    { path: "agents.folders", label: "Folders the team may work in", type: "textList", help: "Projects outside these folders are off-limits. New projects are made in the first one." },
    { path: "agents.commands", label: "Running commands", type: "select", options: [
      { value: "free", label: "Run freely inside the job's copy" },
      { value: "installs", label: "Ask before installing packages" },
      { value: "every", label: "Ask before every command" },
    ], help: "Agents never use sudo, never push, and never touch files outside the project." },
    { path: "agents.jobBudgetUsd", label: "Spending limit per job (USD)", type: "number", min: 0.5, max: 100, help: "The job pauses and asks when it reaches this. All jobs count toward the monthly cap." },
    { path: "agents.maxFixRounds", label: "Fix rounds before asking you", type: "number", min: 1, max: 10 },
    { path: "agents.askBeforePush", label: "Ask before pushing", type: "toggle" },
    { path: "agents.askBeforePullRequest", label: "Ask before opening a pull request", type: "toggle" },
  ] },
];

function getPath(obj: any, path: string): any {
  return path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
}
function setPath(obj: any, path: string, value: unknown): void {
  const keys = path.split(".");
  const last = keys.pop()!;
  const parent = keys.reduce((o, k) => (o[k] ??= {}), obj);
  parent[last] = value;
}
function deepMerge<T>(base: T, over: any): T {
  if (over == null || typeof over !== "object" || Array.isArray(over)) return (over ?? base) as T;
  const out: any = Array.isArray(base) ? [...(base as any)] : { ...(base as any) };
  for (const [k, v] of Object.entries(over)) {
    out[k] = typeof v === "object" && v && !Array.isArray(v) && typeof out[k] === "object" ? deepMerge(out[k], v) : v;
  }
  return out;
}

const fieldByPath = new Map(SCHEMA.flatMap((s) => s.fields).map((f) => [f.path, f]));

/** Validate and coerce one value; throws a readable error. */
export function coerce(path: string, value: unknown): unknown {
  const f = fieldByPath.get(path);
  if (!f) throw new Error(`Unknown setting: ${path}`);
  switch (f.type) {
    case "toggle":
      if (typeof value === "boolean") return value;
      if (value === "true" || value === "false") return value === "true";
      throw new Error(`${f.label} must be on or off`);
    case "number": {
      const n = Number(value);
      if (!Number.isFinite(n)) throw new Error(`${f.label} must be a number`);
      if ((f.min != null && n < f.min) || (f.max != null && n > f.max)) throw new Error(`${f.label} must be between ${f.min} and ${f.max}`);
      return n;
    }
    case "time":
      if (typeof value !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(value)) throw new Error(`${f.label} must be a time like 20:00`);
      return value;
    case "select":
      if (!f.options!.some((o) => o.value === value)) throw new Error(`${f.label} must be one of ${f.options!.map((o) => o.value).join(", ")}`);
      return value;
    case "numberList": {
      const arr = Array.isArray(value) ? value : String(value).split(",");
      const nums = arr.map((x) => Number(String(x).trim())).filter((n) => Number.isFinite(n) && n > 0);
      return [...new Set(nums)].sort((a, b) => b - a);
    }
    case "textList": {
      const arr = Array.isArray(value) ? value : String(value).split(",");
      return arr.map((x) => String(x).trim()).filter(Boolean);
    }
    case "email":
      if (value !== "" && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(value))) throw new Error(`${f.label} must be an email address`);
      return String(value);
    default:
      return String(value ?? "");
  }
}

export class SettingsStore {
  private cache: Settings | null = null;
  private listeners: ((s: Settings) => void)[] = [];
  private db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  get(): Settings {
    return (this.cache ??= deepMerge(defaultSettings(), this.db.getKv("settings", {})));
  }
  /** Apply a set of {path: value} changes atomically. */
  update(changes: Record<string, unknown>): Settings {
    const next = structuredClone(this.get());
    for (const [path, value] of Object.entries(changes)) setPath(next, path, coerce(path, value));
    this.db.setKv("settings", next);
    this.cache = next;
    for (const l of this.listeners) l(next);
    return next;
  }
  value(path: string): unknown {
    return getPath(this.get(), path);
  }
  onChange(fn: (s: Settings) => void): void {
    this.listeners.push(fn);
  }
}
