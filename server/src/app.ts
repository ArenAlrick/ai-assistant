// Wires every part together and runs the scheduler: one timer that sleeps until the next reminder
// is due (at most an hour), so the idle cost is near zero.
import { Assistant } from "./assistant.ts";
import { applyPendingRestore, Backups, type ShareFactory } from "./backup.ts";
import { PROFILE_PATH } from "./config.ts";
import { ConnectorRegistry } from "./connectors.ts";
import { Db, nowIso } from "./db.ts";
import { EventHub } from "./events.ts";
import { Lists } from "./lists.ts";
import { OpenRouter } from "./llm/openrouter.ts";
import { Meals } from "./meals.ts";
import { MemoryStore } from "./memory.ts";
import { modelRecipeWriter } from "./recipes.ts";
import { Occasions } from "./occasions.ts";
import { Reminders } from "./reminders.ts";
import type { SecretStore } from "./secrets.ts";
import { SettingsStore } from "./settings.ts";
import { Skills } from "./skills.ts";
import { HOME_ID, Spaces, type Space } from "./spaces.ts";
import { defaultAuth, SkylightApi, SkylightSync, type Fetch, type MealsSent, type RecipeOptions, type SkylightAuth } from "./skylight.ts";
import { notify } from "./system.ts";
import { Spending } from "./usage.ts";
import { localDate, localParts, hhmmToMinutes, ymdStr } from "./time.ts";

export type AppOptions = {
  dbPath: string;
  skillsDir: string;
  secrets: SecretStore;
  llmFactory?: (key: string) => OpenRouter;
  desktopNotifications?: boolean;
  profilePath?: string;
  /** Test seams for Skylight: its sign-in functions and the fetch used for its API. */
  skylightAuth?: SkylightAuth;
  skylightFetch?: Fetch;
  /** Restarts the service after a restore is staged; returns false if it can't (then you restart it). */
  restart?: () => boolean;
  /** Test seam: how network folders are reached (gvfs by default). */
  shareFactory?: ShareFactory;
};

export class App {
  readonly db: Db;
  readonly settings: SettingsStore;
  readonly memory: MemoryStore;
  readonly lists: Lists;
  readonly spaces: Spaces;
  readonly occasions: Occasions;
  readonly reminders: Reminders;
  readonly meals: Meals;
  readonly skills: Skills;
  readonly spending: Spending;
  readonly events: EventHub;
  readonly secrets: SecretStore;
  readonly connectors: ConnectorRegistry;
  readonly skylight: SkylightSync;
  readonly assistant: Assistant;
  readonly backups: Backups;
  readonly llmFactory: (key: string) => OpenRouter;
  private timer: NodeJS.Timeout | null = null;
  private stopped = true; // the scheduler runs only after start()
  private dailyRunning = false;
  private notifyDesktop: boolean;

  constructor(o: AppOptions) {
    const profilePath = o.profilePath ?? PROFILE_PATH;
    const restored = applyPendingRestore(o.dbPath, profilePath); // a restore staged before the last restart
    this.db = new Db(o.dbPath);
    this.secrets = o.secrets;
    this.llmFactory = o.llmFactory ?? ((k) => new OpenRouter(k));
    this.notifyDesktop = o.desktopNotifications ?? true;
    this.settings = new SettingsStore(this.db);
    this.memory = new MemoryStore(this.db);
    this.spaces = new Spaces(this.db);
    this.lists = new Lists(this.db);
    this.occasions = new Occasions(this.db, this.settings);
    this.reminders = new Reminders(this.db, this.settings, this.occasions, this.lists);
    this.meals = new Meals(this.db);
    this.skills = new Skills(o.skillsDir);
    this.spending = new Spending(this.db, this.settings);
    this.events = new EventHub();
    const skylightFetch: Fetch = o.skylightFetch ?? ((url, init) => fetch(url, init));
    const skylightAuth = o.skylightAuth ?? defaultAuth(o.skylightFetch);
    this.skylight = new SkylightSync(this.db, this.lists, () => new SkylightApi(this.secrets, skylightAuth, skylightFetch), (st) => {
      this.events.emit("list", { list: "grocery", items: this.lists.items("grocery"), sync: st });
    });
    this.connectors = new ConnectorRegistry(this.db, this.secrets, this.settings, () => this.events.emit("connectors", {}), this.llmFactory,
      { auth: skylightAuth, fetch: skylightFetch, sync: this.skylight });
    this.assistant = new Assistant(this);
    this.backups = new Backups({
      db: this.db, dbPath: o.dbPath, settings: this.settings, secrets: this.secrets, profilePath, shareFactory: o.shareFactory,
      hooks: {
        alert: (a) => { if (this.reminders.alert({ ...a, kind: "backup" })) this.wakeScheduler(); },
        restart: o.restart ?? (() => false),
      },
    });
    if (this.db.isNew) this.backups.markFreshInstall();
    if (restored) this.db.setKv("backups:restoredAt", nowIso());

    if (this.occasions.importProfile(profilePath)) this.events.emit("profile", {});

    this.memory.onChange((e) => this.events.emit("memory", { action: e.action, memory: e.memory }));
    this.lists.onChange((list) => {
      this.events.emit("list", { list, items: this.lists.exists(list) ? this.lists.items(list) : [], deleted: !this.lists.exists(list) });
      this.wakeScheduler();
      // Changes made here go to Skylight right away (and pull its latest while at it).
      if (this.lists.exists(list) && this.skylight.config() && this.skylight.isLinked(list)) void this.skylight.sync();
    });
    this.spaces.onChange(() => this.events.emit("spaces", {}));
    this.settings.onChange((s) => {
      this.events.emit("settings", s);
      this.wakeScheduler();
    });
    this.reminders.onDeliver((n) => {
      this.events.emit("nudge", n);
      const s = this.settings.get();
      if (this.notifyDesktop && s.notifications.desktop) notify(n.title, n.body, { appName: s.general.assistantName || "Assistant", sound: s.notifications.sound });
    });
  }

  /** Start the scheduler loop. */
  start(): void {
    this.stopped = false;
    this.wakeScheduler();
  }

  /** Run a scheduler tick now and re-arm the timer for the next due time. */
  wakeScheduler(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    let next: Date;
    try {
      next = this.reminders.tick(new Date());
      this.maybeDaily();
    } catch (e) {
      console.error("scheduler tick failed", e);
      next = new Date(Date.now() + 60_000);
    }
    const delay = Math.max(1_000, next.getTime() - Date.now());
    this.timer = setTimeout(() => this.wakeScheduler(), delay);
    this.timer.unref?.();
    this.db.setKv("scheduler", { lastTick: nowIso(), nextTick: nowIso(new Date(Date.now() + delay)) });
  }

  /** Once a day, at the backup time: backup, memory upkeep, summaries, compaction. */
  private maybeDaily(now = new Date()): void {
    const s = this.settings.get();
    const tz = s.general.timezone;
    const p = localParts(now, tz);
    const today = ymdStr(localDate(now, tz));
    if (this.dailyRunning || this.db.getKv("lastDaily", "") === today) return;
    if (p.hour * 60 + p.minute < hhmmToMinutes(s.backups.time)) return;
    this.dailyRunning = true;
    this.db.setKv("lastDaily", today);
    this.runDaily().finally(() => (this.dailyRunning = false));
  }

  async runDaily(): Promise<Record<string, unknown>> {
    const report: Record<string, unknown> = {};
    const b = await this.backups.run();
    if (b.local) report.backup = b.local;
    if (b.network) report.networkBackup = b.network;
    if (b.localError || b.networkError) report.backupError = [b.localError, b.networkError].filter(Boolean).join(" ");
    this.backups.checkStale();
    try { report.summarized = await this.assistant.summarizeClosed(); } catch (e) { report.summaryError = (e as Error).message; }
    report.archived = this.memory.decay();
    report.spacesArchived = this.spaces.autoArchive(ymdStr(localDate(new Date(), this.settings.get().general.timezone)));
    const keepDays = this.settings.get().memory.chatRetentionDays;
    const cutoff = new Date(Date.now() - keepDays * 86_400_000).toISOString();
    report.chatsPruned = this.db.run("DELETE FROM conversations WHERE closed=1 AND summarized=1 AND last_at<?", cutoff).changes;
    this.db.run("DELETE FROM nudges WHERE status IN ('done','dismissed','skipped') AND COALESCE(resolved_at, due_at)<?", new Date(Date.now() - 90 * 86_400_000).toISOString());
    try { await (this.connectors.get("openrouter") as any).refreshModels?.(); } catch { /* offline is fine */ }
    this.db.maintenance();
    this.db.setKv("lastDailyReport", { at: nowIso(), ...report });
    return report;
  }

  /** The space for an occasion's plan; created the first time planning starts. */
  occasionSpace(key: string, year: number): Space | undefined {
    const tz = this.settings.get().general.timezone;
    const occ = this.occasions.upcoming(localDate(new Date(), tz)).find((o) => o.key === key);
    if (!occ) return undefined;
    const date = `${year}-${String(occ.date.m).padStart(2, "0")}-${String(occ.date.d).padStart(2, "0")}`;
    return this.spaces.forOccasion(key, year, occ.name, date);
  }

  /** Records progress on an occasion's plan; starting to plan gives it a space. */
  updatePlan(key: string, year: number, patch: Parameters<Occasions["updatePlan"]>[2]): Space | undefined {
    this.occasions.updatePlan(key, year, patch);
    const status = this.occasions.getPlan(key, year).status;
    const space = status === "planning" || status === "ready" ? this.occasionSpace(key, year) : undefined;
    this.events.emit("plans", { key });
    this.wakeScheduler();
    return space;
  }

  /** Lists grouped with their spaces, for the Lists tab and the assistant. */
  /** Lists grouped by space. With `items`, each list also carries its open items' text (for search on the Lists tab). */
  listsBySpace(opts: { archived?: boolean; items?: boolean } = {}) {
    const all = this.lists.all().map((l) => (opts.items ? { ...l, items: this.lists.items(l.key).map((i) => String(i.text)) } : l));
    return this.spaces.list(opts).map((sp) => ({ space: sp, lists: all.filter((l) => l.spaceId === sp.id) }));
  }

  homeSpace(): Space {
    return this.spaces.get(HOME_ID)!;
  }

  /**
   * Sends a week's approved dinners to Skylight's Meals, when that's turned on in Settings. With
   * "Add missing recipes to Skylight" on, any dinner Skylight has no recipe for gets one first.
   */
  async sendMealsToSkylight(weekStart: string): Promise<MealsSent | { skipped: string }> {
    if (!this.skylight.config()) return { skipped: "Skylight isn't connected." };
    const s = this.settings.get().meals;
    if (!s.calendarPlan) return { skipped: "Adding meals to Skylight is turned off in Settings." };
    const adults = this.meals.get(weekStart, "adults");
    const kids = this.meals.get(weekStart, "kids");
    if (!adults && !kids) return { skipped: "There's no meal plan for that week." };
    const r = await this.skylight.sendMeals(adults, kids, s.addRecipes ? await this.recipeOptions() : undefined);
    for (const a of ["adults", "kids"]) if (this.meals.get(weekStart, a)) this.meals.setStatus(weekStart, a, "sent");
    this.events.emit("meals", { weekStart });
    return r;
  }

  /** How recipes get written: by the planning model, when OpenRouter is connected. */
  private async recipeOptions(): Promise<RecipeOptions> {
    const key = await this.secrets.get("openrouter_api_key");
    if (!key) return { write: null, whyNot: "connect OpenRouter in Settings > Connectors so the assistant can write them." };
    const write = modelRecipeWriter(
      this.llmFactory(key),
      this.settings.get().models.planning,
      (model, usage) => this.spending.record(model, "recipes", usage),
      () => void this.spending.check(), // throws once the monthly cap is reached
    );
    return { write };
  }

  stop(): void {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.events.close();
    this.db.close();
  }
}
