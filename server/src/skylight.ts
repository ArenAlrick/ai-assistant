// Skylight (the family calendar frame). Skylight has no official API, so this uses the same private
// API its own apps use. Sign-in (a multi-step OAuth flow that can email a one-time code) comes from
// the open-source skylight-mcp library, which is kept up to date as Skylight changes; the handful of
// data calls (lists, meals, calendar) live here.
//
// Sync rules (chosen by the owner):
// - The grocery list syncs both ways. Other lists sync only when switched on (off by default).
// - It pulls from Skylight only when the Lists tab opens or an item is added. No background polling.
// - Changes made in the app (add, check off, remove) are pushed right away.
// - If Skylight fails, the list keeps working locally, a "sync paused" notice shows, and the next
//   trigger retries.
import * as skylightAuth from "skylight-mcp/auth";
import type { Db } from "./db.ts";
import { nowIso } from "./db.ts";
import type { Lists } from "./lists.ts";
import type { MealDay, MealPlan } from "./meals.ts";
import { recipeKey, type RecipeWriter } from "./recipes.ts";
import type { SecretStore } from "./secrets.ts";

export const SKYLIGHT_BASE = "https://app.ourskylight.com";
const API_VERSION = "2026-05-01"; // the version header Skylight's apps send
const SESSION_SECRET = "skylight_session";
const CONFIG_KEY = "connector:skylight";
const SYNC_KEY = "skylight:sync";
const LIST = "grocery";

export type Tokens = { accessToken: string; refreshToken: string; expiresInMs: number };
export type LoginChallenge = { submit(code: string): Promise<Tokens>; resend(): Promise<void> };
/** The sign-in functions, swappable in tests. */
export type SkylightAuth = {
  login(email: string, password: string): Promise<Tokens>;
  refresh(refreshToken: string): Promise<Tokens>;
  /** Returns the emailed-code challenge if `err` is "Skylight emailed you a code", else null. */
  challengeOf(err: unknown): LoginChallenge | null;
  isBadCode(err: unknown): boolean;
};
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

export const defaultAuth = (fetchImpl?: Fetch): SkylightAuth => ({
  login: (email, password) => skylightAuth.login({ authBaseUrl: SKYLIGHT_BASE, email, password }, fetchImpl),
  refresh: (refreshToken) => skylightAuth.refresh({ authBaseUrl: SKYLIGHT_BASE, refreshToken }, fetchImpl),
  challengeOf: (err) => (err instanceof skylightAuth.VerificationCodeRequiredError ? err.challenge : null),
  isBadCode: (err) => err instanceof skylightAuth.InvalidVerificationCodeError,
});

type Session = { email: string; password: string; accessToken: string; refreshToken: string; expiresAt: number };
export type SkylightConfig = { account: string; frameId: string; frameName: string; listId: string; listName: string; connectedAt: string };
export type SyncState = { ok: boolean; at: string; error?: string; pulled?: number; pushed?: number };
type JsonApi = { data?: any; included?: any[] };

export class SkylightError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

/** Turns technical failures into one plain sentence. */
export function plainError(e: unknown): string {
  const err = e as SkylightError;
  if (err?.status === 401 || err?.status === 403) return "Skylight didn't accept the saved sign-in. Open Settings > Connectors and choose Switch account to sign in again.";
  if (err?.status === 429) return "Skylight asked us to slow down. It'll try again next time.";
  if (err?.status && err.status >= 500) return "Skylight's servers had a problem. It'll try again next time.";
  const msg = String(err?.message ?? e);
  if (/fetch failed|ENOTFOUND|ECONNRESET|ETIMEDOUT|network/i.test(msg)) return "Couldn't reach Skylight (no internet?). It'll try again next time.";
  return msg.length > 200 ? msg.slice(0, 200) + "…" : msg;
}

/** Calls Skylight's API with a stored sign-in, refreshing it when it expires. */
export class SkylightApi {
  private secrets: SecretStore;
  private auth: SkylightAuth;
  private fetchImpl: Fetch;
  private session: Session | null;
  constructor(secrets: SecretStore, auth: SkylightAuth, fetchImpl: Fetch, session: Session | null = null) {
    this.secrets = secrets;
    this.auth = auth;
    this.fetchImpl = fetchImpl;
    this.session = session;
  }

  static sessionFrom(email: string, password: string, t: Tokens): Session {
    return { email, password, accessToken: t.accessToken, refreshToken: t.refreshToken, expiresAt: Date.now() + t.expiresInMs };
  }

  private async load(): Promise<Session> {
    if (this.session) return this.session;
    const raw = await this.secrets.get(SESSION_SECRET);
    if (!raw) throw new SkylightError("Skylight isn't connected.");
    this.session = JSON.parse(raw) as Session;
    return this.session;
  }

  private async renew(force = false): Promise<string> {
    const s = await this.load();
    if (!force && s.expiresAt - 60_000 > Date.now()) return s.accessToken;
    let t: Tokens;
    try {
      t = await this.auth.refresh(s.refreshToken);
    } catch {
      // The refresh token is single-use and may be spent or expired: sign in again with the saved password.
      try {
        t = await this.auth.login(s.email, s.password);
      } catch (e) {
        if (this.auth.challengeOf(e)) throw new SkylightError("Skylight wants to email you a sign-in code. Open Settings > Connectors and choose Switch account to finish signing in.", 401);
        throw e;
      }
    }
    this.session = { ...s, accessToken: t.accessToken, refreshToken: t.refreshToken || s.refreshToken, expiresAt: Date.now() + t.expiresInMs };
    await this.secrets.set(SESSION_SECRET, JSON.stringify(this.session)); // refresh tokens rotate: keep the new one
    return this.session.accessToken;
  }

  async request(method: string, path: string, opts: { query?: Record<string, string>; body?: unknown } = {}): Promise<JsonApi | undefined> {
    const url = new URL(`${SKYLIGHT_BASE}/api${path}`);
    for (const [k, v] of Object.entries(opts.query ?? {})) url.searchParams.set(k, v);
    for (let attempt = 0; ; attempt++) {
      const token = await this.renew(attempt > 0);
      const res = await this.fetchImpl(url.toString(), {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          "Content-Type": "application/json",
          "skylight-api-version": API_VERSION,
        },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
        signal: AbortSignal.timeout(20_000),
      });
      if (res.status === 401 && attempt === 0) continue; // token revoked early: refresh once and retry
      if (!res.ok) throw new SkylightError(`Skylight ${method} ${path} failed (HTTP ${res.status})`, res.status);
      const text = await res.text();
      return text ? (JSON.parse(text) as JsonApi) : undefined;
    }
  }

  async save(): Promise<void> {
    if (this.session) await this.secrets.set(SESSION_SECRET, JSON.stringify(this.session));
  }
  static async forget(secrets: SecretStore): Promise<void> {
    await secrets.delete(SESSION_SECRET);
  }

  // --- data calls ---
  async frames(): Promise<{ id: string; name: string }[]> {
    const doc = await this.request("GET", "/frames");
    return (doc?.data ?? []).map((f: any) => ({ id: String(f.id), name: f.attributes?.name ?? "Skylight" }));
  }
  async lists(frameId: string): Promise<{ id: string; label: string; kind: string }[]> {
    const doc = await this.request("GET", `/frames/${enc(frameId)}/lists`);
    return (doc?.data ?? []).map((l: any) => ({ id: String(l.id), label: l.attributes?.label ?? "List", kind: l.attributes?.kind ?? "" }));
  }
  async createList(frameId: string, label: string): Promise<string> {
    const doc = await this.request("POST", `/frames/${enc(frameId)}/lists`, { body: { label, kind: "shopping" } });
    return String(doc?.data?.id);
  }
  async listItems(frameId: string, listId: string): Promise<{ id: string; label: string; done: boolean }[]> {
    const doc = await this.request("GET", `/frames/${enc(frameId)}/lists/${enc(listId)}/list_items`);
    return (doc?.data ?? []).map((i: any) => ({ id: String(i.id), label: String(i.attributes?.label ?? ""), done: i.attributes?.status === "completed" }));
  }
  async addItem(frameId: string, listId: string, label: string): Promise<string> {
    const doc = await this.request("POST", `/frames/${enc(frameId)}/lists/${enc(listId)}/list_items`, { body: { label } });
    return String(doc?.data?.id);
  }
  async updateItem(frameId: string, listId: string, itemId: string, fields: { label?: string; done?: boolean }): Promise<void> {
    const body: Record<string, string> = {};
    if (fields.label !== undefined) body.label = fields.label;
    if (fields.done !== undefined) body.status = fields.done ? "completed" : "pending";
    await this.request("PATCH", `/frames/${enc(frameId)}/lists/${enc(listId)}/list_items/${enc(itemId)}`, { body });
  }
  async deleteItem(frameId: string, listId: string, itemId: string): Promise<void> {
    await this.request("DELETE", `/frames/${enc(frameId)}/lists/${enc(listId)}/list_items/${enc(itemId)}`);
  }
  async mealCategories(frameId: string): Promise<{ id: string; label: string }[]> {
    const doc = await this.request("GET", `/frames/${enc(frameId)}/meals/categories`);
    return (doc?.data ?? []).map((c: any) => ({ id: String(c.id), label: String(c.attributes?.label ?? c.attributes?.name ?? "") }));
  }
  /** The family's saved recipes (Skylight's recipe box). */
  async recipes(frameId: string): Promise<{ id: string; summary: string; categoryId: string | null }[]> {
    const doc = await this.request("GET", `/frames/${enc(frameId)}/meals/recipes`);
    const rows: any[] = Array.isArray(doc?.data) ? doc!.data : doc?.data ? [doc.data] : [];
    return rows.map((r) => {
      const cat = r.relationships?.meal_category?.data?.id ?? r.attributes?.meal_category_id ?? null;
      return { id: String(r.id), summary: String(r.attributes?.summary ?? ""), categoryId: cat === null ? null : String(cat) };
    });
  }
  async addRecipe(frameId: string, r: { categoryId: string; summary: string; description: string }): Promise<string> {
    const doc = await this.request("POST", `/frames/${enc(frameId)}/meals/recipes`, {
      body: { meal_category_id: r.categoryId, summary: r.summary, description: r.description },
    });
    const data = Array.isArray(doc?.data) ? doc!.data[0] : doc?.data;
    if (data?.id === undefined || data?.id === null) throw new SkylightError("Skylight didn't return an id for the new recipe.");
    return String(data.id);
  }
  async addMeal(frameId: string, m: { categoryId: string; date: string; summary: string; note?: string; recipeId?: string }): Promise<string> {
    // A meal linked to a recipe takes its name from the recipe: Skylight rejects a summary alongside a recipe id.
    const body: Record<string, unknown> = m.recipeId
      ? { meal_category_id: m.categoryId, date: m.date, summary: "", meal_recipe_id: m.recipeId, add_to_grocery_list: false }
      : { meal_category_id: m.categoryId, date: m.date, summary: m.summary, add_to_grocery_list: false };
    if (m.note) body.note = m.note;
    const doc = await this.request("POST", `/frames/${enc(frameId)}/meals/sittings`, { body });
    const data = Array.isArray(doc?.data) ? doc!.data[0] : doc?.data;
    if (data?.id === undefined || data?.id === null) throw new SkylightError("Skylight didn't return an id for the new meal.");
    return String(data.id);
  }
  /** The meals planned between two dates (inclusive), one row per day a meal falls on. */
  async meals(frameId: string, from: string, to: string): Promise<{ id: string; date: string; summary: string; categoryId: string | null }[]> {
    const doc = await this.request("GET", `/frames/${enc(frameId)}/meals/sittings`, { query: { date_min: from, date_max: to, include: "meal_category,meal_recipe" } });
    const rows: any[] = Array.isArray(doc?.data) ? doc!.data : doc?.data ? [doc.data] : [];
    const recipeNames = new Map<string, string>();
    for (const r of doc?.included ?? []) if (r.type === "meal_recipe") recipeNames.set(String(r.id), String(r.attributes?.summary ?? ""));
    const out: { id: string; date: string; summary: string; categoryId: string | null }[] = [];
    for (const r of rows) {
      const a = { ...(r.attributes ?? {}) };
      // A meal linked to a recipe may carry its name only on the recipe.
      const recipeId = r.relationships?.meal_recipe?.data?.id;
      if (!a.summary && recipeId !== undefined && recipeId !== null) a.summary = recipeNames.get(String(recipeId)) ?? "";
      const cat = r.relationships?.meal_category?.data?.id ?? a.meal_category_id ?? null;
      const inst: any[] = Array.isArray(a.instances) && a.instances.length ? a.instances : [a.date];
      for (const i of inst) {
        const date = String((typeof i === "object" && i ? i.date ?? i.instance_date ?? i.starts_at : i) ?? "").slice(0, 10);
        if (date >= from && date <= to) out.push({ id: String(r.id), date, summary: String(a.summary ?? ""), categoryId: cat === null ? null : String(cat) });
      }
    }
    return out;
  }
  async deleteMeal(frameId: string, id: string, date: string): Promise<void> {
    await this.request("DELETE", `/frames/${enc(frameId)}/meals/sittings/${enc(id)}/instances/${enc(date)}`);
  }
  async events(frameId: string, from: string, toExclusive: string, timezone: string): Promise<CalendarEvent[]> {
    const doc = await this.request("GET", `/frames/${enc(frameId)}/calendar_events`, { query: { date_min: from, date_max: toExclusive, timezone, include: "categories" } });
    const cats = new Map<string, string>();
    for (const r of doc?.included ?? []) if (r.type === "category") cats.set(String(r.id), r.attributes?.label ?? "");
    return (doc?.data ?? []).map((e: any) => {
      const a = e.attributes ?? {};
      const who = (e.relationships?.categories?.data ?? []).map((c: any) => cats.get(String(c.id))).filter(Boolean);
      return {
        id: String(e.id),
        title: String(a.summary ?? a.title ?? "Event"),
        start: String(a.starts_at ?? a.start ?? ""),
        end: a.ends_at ?? a.end ?? null,
        allDay: Boolean(a.all_day),
        location: a.location ?? null,
        who,
        source: "skylight",
      };
    });
  }
}

/** How to handle recipes when sending meals: `write` makes a missing recipe; `whyNot` says why there's none. */
export type RecipeOptions = { write: RecipeWriter | null; whyNot?: string };
export type MealsSent = { sent: number; recipesAdded?: string[]; recipeProblem?: string };

/**
 * One calendar event, from Skylight or Google. Timed events have ISO date-times; all-day events have
 * YYYY-MM-DD dates and an end date that is the day after. The optional fields come from Google.
 */
export type CalendarEvent = {
  id: string; title: string; start: string; end: string | null; allDay: boolean; location: string | null; who: string[]; source: string;
  /** The calendar's name, its id, and its color (hex). */
  calendar?: string; calendarId?: string; color?: string;
  /** A link to open the event in Google Calendar, and its description. */
  url?: string; notes?: string;
};

const enc = (s: string) => encodeURIComponent(s);
const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ").replace(/(es|s)$/, "");

/** Two-way grocery sync, meal plans and calendar reads, for whichever list was picked in the wizard. */
export class SkylightSync {
  private db: Db;
  private lists: Lists;
  private api: () => SkylightApi;
  private running: Promise<SyncState> | null = null;
  private queued: Promise<SyncState> | null = null;
  private onState: (s: SyncState) => void;
  constructor(db: Db, lists: Lists, api: () => SkylightApi, onState: (s: SyncState) => void) {
    this.db = db;
    this.lists = lists;
    this.api = api;
    this.onState = onState;
  }

  config(): SkylightConfig | null {
    return this.db.getKv<SkylightConfig | null>(CONFIG_KEY, null);
  }
  state(): SyncState | null {
    return this.db.getKv<SyncState | null>(SYNC_KEY, null);
  }

  /** Runs one sync. A request made while one is running gets a fresh run right after it, shared by all such requests. */
  sync(): Promise<SyncState> {
    if (this.running) {
      this.queued ??= this.running.then(() => {
        this.queued = null;
        return this.sync();
      });
      return this.queued;
    }
    this.running = this.run().finally(() => (this.running = null));
    return this.running;
  }

  /** The local lists that sync with Skylight: the weekly grocery list, plus any list switched on. */
  linked(): { localId: number; key: string; remoteId: string }[] {
    const cfg = this.config();
    if (!cfg) return [];
    const out = [{ localId: this.lists.listId(LIST), key: LIST, remoteId: cfg.listId }];
    for (const l of this.lists.all()) if (l.key !== LIST && l.sync && l.skylightListId) out.push({ localId: l.id, key: l.key, remoteId: l.skylightListId });
    return out;
  }
  isLinked(key: string): boolean {
    return this.linked().some((l) => l.key === key);
  }

  /** Turns Skylight sync on for a list: makes a matching list in Skylight (or reuses one with the same name). */
  async enableList(key: string): Promise<SyncState> {
    const cfg = this.config();
    if (!cfg) throw new SkylightError("Connect Skylight first (Settings > Connectors).");
    const info = this.lists.info(key);
    if (key === LIST) return this.sync();
    const api = this.api();
    const existing = (await api.lists(cfg.frameId)).find((l) => l.label.toLowerCase() === info.title.toLowerCase());
    const remoteId = existing?.id ?? (await api.createList(cfg.frameId, info.title));
    await api.save();
    this.db.run("UPDATE lists SET sync=1, skylight_list_id=? WHERE id=?", remoteId, info.id);
    return this.sync();
  }
  /** Turns sync off for a list. Items stay here; the Skylight copy is left alone. */
  disableList(key: string): void {
    if (key === LIST) throw new Error("The weekly grocery list always syncs while Skylight is connected.");
    const id = this.lists.listId(key);
    this.db.run("UPDATE lists SET sync=0, skylight_list_id=NULL WHERE id=?", id);
    this.db.run("UPDATE list_items SET external_id=NULL, dirty=0 WHERE list_id=?", id);
    this.db.run("DELETE FROM list_tombstones WHERE list_id=?", id);
  }

  private async run(): Promise<SyncState> {
    const cfg = this.config();
    if (!cfg) return { ok: true, at: nowIso() };
    const api = this.api();
    const totals = { pulled: 0, pushed: 0 };
    let state: SyncState;
    try {
      for (const l of this.linked()) await this.syncList(api, cfg.frameId, l.localId, l.remoteId, totals);
      await api.save();
      state = { ok: true, at: nowIso(), ...totals };
    } catch (e) {
      state = { ok: false, at: nowIso(), error: plainError(e), ...totals };
    }
    this.db.setKv(SYNC_KEY, state);
    this.onState(state);
    return state;
  }

  private async syncList(api: SkylightApi, frameId: string, listId: number, remoteListId: string, t: { pulled: number; pushed: number }): Promise<void> {
    // 1. Push deletions made in the app.
    for (const x of this.db.all("SELECT id, external_id FROM list_tombstones WHERE list_id=?", listId)) {
      await api.deleteItem(frameId, remoteListId, x.external_id).catch((e) => { if ((e as SkylightError).status !== 404) throw e; });
      this.db.run("DELETE FROM list_tombstones WHERE id=?", x.id);
      t.pushed++;
    }
    // 2. Push check-offs and edits made in the app.
    for (const r of this.db.all("SELECT id, text, done, external_id FROM list_items WHERE list_id=? AND dirty=1 AND external_id IS NOT NULL", listId)) {
      await api.updateItem(frameId, remoteListId, r.external_id, { label: r.text, done: !!r.done }).catch((e) => { if ((e as SkylightError).status !== 404) throw e; });
      this.db.run("UPDATE list_items SET dirty=0 WHERE id=?", r.id);
      t.pushed++;
    }
    // 3. Pull Skylight's list and merge it in.
    const remote = await api.listItems(frameId, remoteListId);
    const remoteIds = new Set(remote.map((r) => r.id));
    const local = this.db.all("SELECT id, text, done, done_at, external_id FROM list_items WHERE list_id=?", listId);
    const byExt = new Map(local.filter((l) => l.external_id).map((l) => [String(l.external_id), l]));
    const unlinked = local.filter((l) => !l.external_id);
    this.db.tx(() => {
      for (const r of remote) {
        const mine = byExt.get(r.id);
        if (mine) {
          if (mine.text !== r.label || !!mine.done !== r.done) {
            this.db.run("UPDATE list_items SET text=?, done=?, done_at=? WHERE id=?", r.label, r.done ? 1 : 0, r.done ? (mine.done_at ?? nowIso()) : null, mine.id);
            t.pulled++;
          }
          continue;
        }
        const twin = unlinked.find((u) => norm(u.text) === norm(r.label));
        if (twin) {
          this.db.run("UPDATE list_items SET external_id=? WHERE id=?", r.id, twin.id);
          unlinked.splice(unlinked.indexOf(twin), 1);
        } else {
          this.db.run("INSERT INTO list_items(list_id, text, done, added_by, external_id, added_at, done_at) VALUES(?,?,?,?,?,?,?)",
            listId, r.label, r.done ? 1 : 0, "skylight", r.id, nowIso(), r.done ? nowIso() : null);
          t.pulled++;
        }
      }
      // Removed on Skylight (by anyone in the family): remove here too.
      for (const l of local) {
        if (l.external_id && !remoteIds.has(String(l.external_id))) {
          this.db.run("DELETE FROM list_items WHERE id=?", l.id);
          t.pulled++;
        }
      }
    });
    // 4. Push items added in the app that Skylight doesn't have yet.
    for (const u of unlinked) {
      const ext = await api.addItem(frameId, remoteListId, u.text);
      this.db.run("UPDATE list_items SET external_id=? WHERE id=?", ext, u.id);
      if (u.done) await api.updateItem(frameId, remoteListId, ext, { done: true });
      t.pushed++;
    }
  }

  /**
   * Puts a week's dinners on Skylight's Meals, one entry per night, with a "Kids:" line when theirs differs.
   * Sending the same week again replaces what was sent before. Approving the adults' plan and then the
   * kids' plan sends the week twice, so this must never leave the first copy behind.
   */
  sendMeals(adults: MealPlan | undefined, kids: MealPlan | undefined, recipes?: RecipeOptions): Promise<MealsSent> {
    // One send at a time, so two quick approvals can't both add the week (or the same recipe twice).
    const next = this.mealsChain.then(() => this.doSendMeals(adults, kids, recipes));
    this.mealsChain = next.catch(() => {});
    return next;
  }
  private mealsChain: Promise<unknown> = Promise.resolve();

  /**
   * Makes sure every dinner in the plan has a recipe in Skylight's recipe box: existing recipes are
   * matched by name (see recipeKey), and missing ones are written and added. Returns the recipe id for
   * each dish, by recipeKey. Problems are reported, never thrown, so the dinners still go out.
   */
  private async ensureRecipes(api: SkylightApi, frameId: string, categoryId: string, days: MealDay[], o: RecipeOptions):
    Promise<{ links: Map<string, { id: string; name: string }>; added: string[]; problem?: string }> {
    const links = new Map<string, { id: string; name: string }>();
    const added: string[] = [];
    try {
      for (const r of await api.recipes(frameId)) {
        const k = recipeKey(r.summary);
        if (k && !links.has(k)) links.set(k, { id: r.id, name: r.summary });
      }
    } catch (e) {
      return { links, added, problem: `Couldn't check Skylight's recipes: ${plainError(e)}` };
    }
    const missing = new Map<string, MealDay>();
    for (const d of days) {
      const k = recipeKey(d.meal);
      if (k && !links.has(k) && !missing.has(k)) missing.set(k, d);
    }
    if (!missing.size) return { links, added };
    if (!o.write) return { links, added, problem: `Couldn't write recipes for ${[...missing.values()].map((d) => d.meal).join(", ")}: ${o.whyNot ?? "no model is set up"}` };
    for (const [k, d] of missing) {
      try {
        const description = await o.write(d.meal, d.ingredients ?? []);
        const id = await api.addRecipe(frameId, { categoryId, summary: d.meal, description });
        links.set(k, { id, name: d.meal });
        added.push(d.meal);
      } catch (e) {
        // Most failures (no internet, spending cap, Skylight down) would hit every recipe: stop here.
        // The next approval checks again and adds whatever is still missing.
        return { links, added, problem: `Couldn't add a recipe for ${d.meal}: ${plainError(e)}` };
      }
    }
    return { links, added };
  }

  private async doSendMeals(adults: MealPlan | undefined, kids: MealPlan | undefined, recipeOpts?: RecipeOptions): Promise<MealsSent> {
    const cfg = this.config();
    if (!cfg) throw new SkylightError("Skylight isn't connected.");
    const api = this.api();
    const cats = await api.mealCategories(cfg.frameId);
    const dinner = cats.find((c) => /dinner|supper/i.test(c.label)) ?? cats[cats.length - 1];
    if (!dinner) throw new SkylightError("Couldn't find a Dinner category in Skylight's Meals.");
    const weekStart = (adults ?? kids)!.weekStart;
    const dates = [...new Set([...(adults?.days ?? []), ...(kids?.days ?? [])].map((d) => d.date))].sort();
    const recipes = recipeOpts
      ? await this.ensureRecipes(api, cfg.frameId, dinner.id, [...(adults?.days ?? []), ...(kids?.days ?? [])].filter((d) => d.meal?.trim()), recipeOpts)
      : null;
    const planned: { date: string; summary: string; note: string; recipeId?: string }[] = [];
    for (const date of dates) {
      const a = adults?.days.find((d) => d.date === date);
      const k = kids?.days.find((d) => d.date === date);
      let summary = a?.meal ?? (k ? `Kids: ${k.meal}` : "");
      if (!summary) continue;
      const kidsLine = a && k && norm(k.meal) !== norm(a.meal) ? `Kids: ${k.meal}` : "";
      const notes = [kidsLine, a?.notes];
      // Each night links to the recipe for that night's main dinner (the adults', or the kids' on a kids-only night).
      const recipe = recipes?.links.get(recipeKey((a ?? k)!.meal));
      if (recipe) {
        summary = recipe.name; // a linked meal shows the recipe's name
        if (!a) notes.unshift("For the kids");
      }
      planned.push({ date, summary, note: notes.filter(Boolean).join("\n"), recipeId: recipe?.id });
    }
    // Remove what was sent for this week before: the entries we saved ids for, plus any dinner on
    // those days with a name we sent (catches copies whose ids were lost, like earlier duplicates).
    const key = `skylight:meals:${weekStart}`;
    const prev = this.db.getKv<{ id: string; date: string; summary?: string }[]>(key, []);
    const ours = new Set(prev.map((p) => p.id));
    const names = new Set([...prev.map((p) => p.summary), ...planned.map((p) => p.summary)].filter(Boolean).map((n) => norm(n!)));
    const first = dates[0] ?? weekStart;
    const last = dates[dates.length - 1] ?? weekStart;
    const existing = await api.meals(cfg.frameId, first, last);
    const stale = new Map<string, { id: string; date: string }>();
    for (const p of prev) stale.set(`${p.id}@${p.date}`, p);
    for (const m of existing) {
      const dinnerOrUnknown = m.categoryId === null || m.categoryId === dinner.id;
      if (ours.has(m.id) || (dinnerOrUnknown && dates.includes(m.date) && names.has(norm(m.summary)))) stale.set(`${m.id}@${m.date}`, m);
    }
    for (const p of stale.values()) {
      await api.deleteMeal(cfg.frameId, p.id, p.date).catch((e) => { if ((e as SkylightError).status !== 404) throw e; });
    }
    this.db.setKv(key, []);
    const sent: { id: string; date: string; summary: string }[] = [];
    try {
      for (const p of planned) {
        const id = await api.addMeal(cfg.frameId, { categoryId: dinner.id, date: p.date, summary: p.summary, note: p.note || undefined, recipeId: p.recipeId });
        sent.push({ id, date: p.date, summary: p.summary });
      }
    } finally {
      // Saved even if a later add fails, so the next send can clean up the ones that went through.
      this.db.setKv(key, sent);
      await api.save();
    }
    if (!recipes) return { sent: sent.length };
    return { sent: sent.length, recipesAdded: recipes.added, ...(recipes.problem ? { recipeProblem: recipes.problem } : {}) };
  }

  async events(from: string, toExclusive: string, timezone: string): Promise<CalendarEvent[]> {
    const cfg = this.config();
    if (!cfg) return [];
    const api = this.api();
    const out = await api.events(cfg.frameId, from, toExclusive, timezone);
    await api.save();
    return out;
  }
}

export const SKYLIGHT_KEYS = { CONFIG_KEY, SYNC_KEY, LIST };
