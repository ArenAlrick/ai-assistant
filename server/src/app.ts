// Wires every part together and runs the scheduler: one timer that sleeps until the next reminder
// is due (at most an hour), so the idle cost is near zero.
import { AboutYou } from "./about-you.ts";
import { CodingTeam, type GitHubOps } from "./agents/team.ts";
import { Assistant } from "./assistant.ts";
import { applyPendingRestore, Backups, type ShareFactory } from "./backup.ts";
import { PORT, PROFILE_PATH } from "./config.ts";
import { ConnectorRegistry, type GitHubConnectorOps } from "./connectors.ts";
import { Db, nowIso } from "./db.ts";
import { mealPlanEmail, groceryEmail } from "./email.ts";
import { EventHub } from "./events.ts";
import { Google, googleError, type Fetch as GoogleFetch } from "./google.ts";
import { Lists } from "./lists.ts";
import { OpenRouter } from "./llm/openrouter.ts";
import { groceryChanges, type GroceryChanges } from "./grocery.ts";
import { MealPlanner } from "./meal-planner.ts";
import { MealPreferences } from "./meal-prefs.ts";
import { Meals, sameMeal, type Audience, type MealDay, type MealWeek, type SkipReason } from "./meals.ts";

export type NightChange = {
  date: string;
  action: "set" | "same" | "skip" | "unskip" | "restore";
  audience?: Audience | "both";
  meal?: string;
  notes?: string;
  ingredients?: string[];
  isNew?: boolean;
  quick?: boolean;
  skip?: SkipReason;
  restore?: { audience: Audience; day: MealDay | null }[];
};
import { MemoryStore } from "./memory.ts";
import { autoPrivate, checkModels, guardLlm, type PrivacyStatus } from "./privacy.ts";
import { modelRecipeWriter } from "./recipes.ts";
import { type Occasion, Occasions } from "./occasions.ts";
import { Reminders } from "./reminders.ts";
import type { SecretStore } from "./secrets.ts";
import { SettingsStore } from "./settings.ts";
import { Skills } from "./skills.ts";
import { HOME_ID, Spaces, type Space } from "./spaces.ts";
import { defaultAuth, SkylightApi, SkylightSync, type Fetch, type MealsSent, type RecipeOptions, type SkylightAuth } from "./skylight.ts";
import { notify } from "./system.ts";
import { IphoneConnector } from "./iphone.ts";
import { Push, type PushSender } from "./push.ts";
import { RemoteAccess } from "./remote.ts";
import { Tailscale, type TailscaleCli } from "./tailscale.ts";
import { Spending } from "./usage.ts";
import { addDays, inQuietHours, localDate, localParts, hhmmToMinutes, weekday, ymdStr } from "./time.ts";

export type AppOptions = {
  /** Test seams for iPhone access: the tailscale command and the push sender. */
  tailscaleCli?: TailscaleCli;
  pushSender?: PushSender;
  port?: number;
  dbPath: string;
  skillsDir: string;
  secrets: SecretStore;
  llmFactory?: (key: string) => OpenRouter;
  desktopNotifications?: boolean;
  profilePath?: string;
  /** Test seams for Skylight: its sign-in functions and the fetch used for its API. */
  skylightAuth?: SkylightAuth;
  skylightFetch?: Fetch;
  /** Test seams for the coding team: GitHub actions and where scratch copies go. */
  agentsGithub?: GitHubOps;
  agentsWorkRoot?: string;
  githubConnector?: GitHubConnectorOps;
  /** Restarts the service after a restore is staged; returns false if it can't (then you restart it). */
  restart?: () => boolean;
  /** Test seam: how network folders are reached (gvfs by default). */
  shareFactory?: ShareFactory;
  /** Test seam for Google: the fetch used for sign-in, Calendar and Gmail. */
  googleFetch?: GoogleFetch;
};

export type EmailResult = { sent: true; to: string } | { skipped: string } | { error: string };

export class App {
  readonly db: Db;
  readonly settings: SettingsStore;
  readonly memory: MemoryStore;
  readonly lists: Lists;
  readonly spaces: Spaces;
  readonly occasions: Occasions;
  readonly reminders: Reminders;
  readonly meals: Meals;
  readonly mealPrefs: MealPreferences;
  readonly aboutYou: AboutYou;
  readonly mealPlanner: MealPlanner;
  readonly skills: Skills;
  readonly spending: Spending;
  readonly events: EventHub;
  readonly secrets: SecretStore;
  readonly connectors: ConnectorRegistry;
  readonly skylight: SkylightSync;
  readonly google: Google;
  readonly assistant: Assistant;
  readonly agents: CodingTeam;
  readonly remote: RemoteAccess;
  readonly push: Push;
  readonly tailscale: Tailscale;
  readonly backups: Backups;
  /** Every AI client goes through the privacy guard (Settings > Privacy). The coding team passes
   *  scrub: false, so code that happens to look like a card number reaches its model unchanged. */
  readonly llmFactory: (key: string, opts?: { scrub?: boolean }) => OpenRouter;
  private timer: NodeJS.Timeout | null = null;
  private stopped = true; // the scheduler runs only after start()
  private dailyRunning = false;
  private notifyDesktop: boolean;
  private calendarPlannedAt = 0;
  private calendarPlanning = false;

  constructor(o: AppOptions) {
    const profilePath = o.profilePath ?? PROFILE_PATH;
    const restored = applyPendingRestore(o.dbPath, profilePath); // a restore staged before the last restart
    this.db = new Db(o.dbPath);
    this.secrets = o.secrets;
    const baseLlm = o.llmFactory ?? ((k: string) => new OpenRouter(k));
    this.notifyDesktop = o.desktopNotifications ?? true;
    this.settings = new SettingsStore(this.db);
    this.llmFactory = (k, opts = {}) => guardLlm(baseLlm(k), {
      zeroRetention: () => this.settings.get().privacy.zeroRetention,
      blockSecrets: () => opts.scrub !== false && this.settings.get().privacy.blockSecrets,
    });
    this.memory = new MemoryStore(this.db, { blockSecrets: () => this.settings.get().privacy.blockSecrets });
    this.spaces = new Spaces(this.db);
    this.lists = new Lists(this.db);
    this.occasions = new Occasions(this.db, this.settings);
    this.reminders = new Reminders(this.db, this.settings, this.occasions, this.lists);
    this.meals = new Meals(this.db);
    this.mealPrefs = new MealPreferences(this.db, this.memory);
    this.aboutYou = new AboutYou(this.db, this.memory);
    this.skills = new Skills(o.skillsDir);
    this.spending = new Spending(this.db, this.settings);
    this.events = new EventHub();
    const skylightFetch: Fetch = o.skylightFetch ?? ((url, init) => fetch(url, init));
    const skylightAuth = o.skylightAuth ?? defaultAuth(o.skylightFetch);
    this.skylight = new SkylightSync(this.db, this.lists, () => new SkylightApi(this.secrets, skylightAuth, skylightFetch), (st) => {
      this.events.emit("list", { list: "grocery", items: this.lists.items("grocery"), sync: st });
    });
    this.google = new Google(this.db, this.secrets, o.googleFetch ?? ((url, init) => fetch(url, init)));
    this.google.onBrowserReturn(() => this.events.emit("connector-return", { id: "google" }));
    this.remote = new RemoteAccess(this.db);
    this.push = new Push(this.db, this.secrets, o.pushSender);
    this.tailscale = new Tailscale(o.port ?? PORT, o.tailscaleCli);
    const onConnectorChange = () => {
      this.events.emit("connectors", {});
      this.calendarPlannedAt = 0; // calendars may have changed: re-plan their reminders
      this.wakeScheduler();
    };
    this.remote.onChange(() => this.events.emit("phones", {}));
    this.connectors = new ConnectorRegistry(this.db, this.secrets, this.settings, onConnectorChange, this.llmFactory,
      { auth: skylightAuth, fetch: skylightFetch, sync: this.skylight, github: o.githubConnector }, this.google,
      new IphoneConnector(this.db, this.remote, this.tailscale, this.push, onConnectorChange));
    this.assistant = new Assistant(this);
    this.agents = new CodingTeam(this, { github: o.agentsGithub, workRoot: o.agentsWorkRoot });
    this.mealPlanner = new MealPlanner(this);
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
    this.movePlansToSpaces();
    this.markPrivateMemories();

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
      this.calendarPlannedAt = 0;
      this.wakeScheduler();
    });
    this.reminders.onDeliver((n) => {
      this.events.emit("nudge", n);
      const s = this.settings.get();
      if (this.notifyDesktop && s.notifications.desktop) notify(n.title, n.body, { appName: s.general.assistantName || "Assistant", sound: s.notifications.sound });
      // The same reminder goes to every phone with notifications on (quiet hours and the daily
      // limit were already applied when it was delivered).
      if (s.notifications.phonePush && this.push.count()) {
        void this.push.send({ title: n.title, body: n.body, url: `/today?nudge=${n.id}`, tag: `nudge-${n.id}`, badge: this.reminders.active().length, urgent: true })
          .catch((e) => console.error("phone notification failed", e));
      }
      if (n.kind === "grocery_list") void this.emailGroceryList(n.key.slice("grocery_list:".length));
    });
  }

  /** Start the scheduler loop and any coding jobs waiting in line. */
  start(): void {
    this.stopped = false;
    this.wakeScheduler();
    this.agents.pump();
  }

  /** A pop-up (and phone notification) for something that needs you, held back during quiet hours. The app still shows it. */
  alert(title: string, body: string, url = "/agents"): void {
    const s = this.settings.get();
    if (inQuietHours(new Date(), s.general.timezone, s.notifications.quietStart, s.notifications.quietEnd)) return;
    if (this.notifyDesktop && s.notifications.desktop) notify(title, body, { appName: s.general.assistantName || "Assistant", sound: s.notifications.sound });
    if (s.notifications.phonePush && this.push.count()) {
      void this.push.send({ title, body, url, tag: `alert-${Date.now()}`, urgent: true }).catch((e) => console.error("phone notification failed", e));
    }
  }

  /** Run a scheduler tick now and re-arm the timer for the next due time. */
  wakeScheduler(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    let next: Date;
    try {
      next = this.reminders.tick(new Date());
      this.maybeDaily();
      this.maybePlanCalendar();
    } catch (e) {
      console.error("scheduler tick failed", e);
      next = new Date(Date.now() + 60_000);
    }
    const delay = Math.max(1_000, next.getTime() - Date.now());
    this.timer = setTimeout(() => this.wakeScheduler(), delay);
    this.timer.unref?.();
    this.db.setKv("scheduler", { lastTick: nowIso(), nextTick: nowIso(new Date(Date.now() + delay)) });
  }

  /** Every half hour or so (and right after settings or calendars change), refresh calendar reminders. */
  private maybePlanCalendar(): void {
    if (this.calendarPlanning || Date.now() - this.calendarPlannedAt < 30 * 60_000) return;
    this.calendarPlanning = true;
    this.calendarPlannedAt = Date.now();
    this.planCalendarReminders()
      .then((created) => { if (created) this.wakeScheduler(); })
      .catch((e) => console.error("calendar reminders:", googleError(e)))
      .finally(() => (this.calendarPlanning = false));
  }

  /** Reads Google events from today through the furthest planning lead and plans their reminders. */
  async planCalendarReminders(now = new Date()): Promise<number> {
    if (!this.google.config()) return this.reminders.planCalendar([], now); // skips any left over
    const s = this.settings.get();
    const tz = s.general.timezone;
    const today = localDate(now, tz);
    const days = Math.max(2, ...(s.calendarReminders.prep ? s.calendarReminders.prepDays : [])) + 1;
    const events = await this.google.events(ymdStr(today), ymdStr(addDays(today, days)), tz);
    const created = this.reminders.planCalendar(events, now);
    if (created) this.events.emit("nudges", {});
    return created;
  }

  /** Once, after updating to private memories: money and health memories saved before become private. */
  private markPrivateMemories(): void {
    if (this.db.getKv("privacy:backfilled", false)) return;
    for (const r of this.db.all("SELECT id, subject, content, source FROM memories WHERE private=0")) {
      if (autoPrivate(r.subject, r.content, r.source)) this.db.run("UPDATE memories SET private=1 WHERE id=?", r.id);
    }
    this.db.setKv("privacy:backfilled", true);
  }

  /** Settings > Privacy: whether each model is offered by a provider that keeps nothing. */
  privacyStatus(): PrivacyStatus {
    const s = this.settings.get();
    const labels: Record<string, string> = {
      chat: "Chat", planning: "Planning", memory: "Memory upkeep", codingLead: "Coding team: Lead",
      coding: "Coding team: Coder", codingTester: "Coding team: Tester", codingReviewer: "Coding team: Reviewer",
    };
    const jobs = Object.entries(labels).map(([job, label]) => ({ job, label, model: (s.models as any)[job] as string }));
    const zdr = this.db.getKv<{ at: string; ids: string[] } | null>("openrouter:zdr", null);
    const catalog = this.db.getKv<{ models: any[] } | null>("openrouter:models", null)?.models ?? [];
    const { models, suggestion } = checkModels(jobs, zdr?.ids?.length ? zdr.ids : null, catalog);
    return { zeroRetention: s.privacy.zeroRetention, checkedAt: zdr?.at ?? null, models, suggestion };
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
    const checkIn = this.aboutYou.checkInDue();
    if (checkIn && this.reminders.alert({
      key: checkIn.key, kind: "about_you",
      title: "Anything changed?",
      body: "It's been about six months since we talked about you and the family. Anything new with work, the family, your goals or money? Open Memory > Get to know me, or just tell me here.",
      priority: 5,
    })) this.wakeScheduler();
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

  // --- plans: the timeline and reminders live in Occasions; the planning work (tasks, notes, lists,
  // budget) lives in the occasion's space, made the first time there's something to put in it.

  /** The space for an occasion's plan in a given year, made if it doesn't exist yet. */
  occasionSpace(key: string, year: number): Space | undefined {
    const tz = this.settings.get().general.timezone;
    const occ = this.occasions.describe(key, localDate(new Date(), tz));
    if (!occ) return undefined;
    const date = `${year}-${String(occ.m).padStart(2, "0")}-${String(occ.d).padStart(2, "0")}`;
    return this.spaces.forOccasion(key, year, occ.name, date);
  }
  /** The occasion's space for a year if it already has one (never makes one). */
  planSpace(key: string, year: number): Space | undefined {
    return this.spaces.byOccasion().get(`${key}:${year}`);
  }

  /** Records a plan's status; planning or ready gives it a space. */
  updatePlan(key: string, year: number, patch: { status?: string }): Space | undefined {
    this.occasions.updatePlan(key, year, patch);
    const status = this.occasions.getPlan(key, year).status;
    const space = status === "planning" || status === "ready" ? this.occasionSpace(key, year) : this.planSpace(key, year);
    this.events.emit("plans", { key });
    this.wakeScheduler();
    return space;
  }

  /** Start planning (or add the first task, note or list): a not-started plan becomes "planning" and gets its space. */
  startPlan(key: string, year: number): Space | undefined {
    const status = this.occasions.getPlan(key, year).status;
    return this.updatePlan(key, year, status === "not_started" || status === "skipped" ? { status: "planning" } : {});
  }

  /** The space's "To do" list, made when asked for. */
  todoList(space: Space, create = true): string | undefined {
    const l = this.lists.all({ spaceId: space.id }).find((x) => x.title.toLowerCase() === "to do");
    if (l || !create) return l?.key;
    return this.lists.create(space.id, space.slug, "To do").key;
  }

  /**
   * When an occasion's space for this year has no tasks yet, the most recent earlier year's "To do"
   * list that had any, so the plan can offer to copy it (unchecked).
   */
  lastYearTodo(key: string, year: number): { year: number; count: number } | undefined {
    const cur = this.planSpace(key, year);
    if (!cur) return undefined;
    const curList = this.todoList(cur, false);
    if (curList && this.lists.items(curList, true).length) return undefined;
    for (const sp of this.spaces.forOccasionKey(key)) {
      if ((sp.occasionYear ?? year) >= year) continue;
      const k = this.todoList(sp, false);
      const n = k ? this.lists.items(k, true).length : 0;
      if (n) return { year: sp.occasionYear!, count: n };
    }
    return undefined;
  }
  /** Copies the most recent earlier year's "To do" list into this year's space, everything unchecked. */
  copyLastYearTodo(key: string, year: number): string[] {
    const offer = this.lastYearTodo(key, year);
    if (!offer) return [];
    const from = this.spaces.byOccasion().get(`${key}:${offer.year}`)!;
    const texts = this.lists.items(this.todoList(from, false)!, true).map((i) => i.text as string);
    return this.lists.add(this.todoList(this.planSpace(key, year)!)!, texts, "last year");
  }

  /** Removes an occasion you added; its spaces are archived (still searchable and restorable), not deleted. */
  removeOccasion(key: string): void {
    for (const sp of this.spaces.forOccasionKey(key)) if (!sp.archived) this.spaces.setArchived(sp.id, true);
    this.occasions.removeOccasion(key);
    this.events.emit("plans", { key });
    this.wakeScheduler();
  }

  /** What the assistant sees about an occasion's space in its prompt. */
  planPromptExtra(o: Occasion): string {
    const sp = this.planSpace(o.key, o.date.y);
    if (!sp) return "";
    const k = this.todoList(sp, false);
    const open = k ? this.lists.items(k).map((i) => i.text as string) : [];
    return `; space "${sp.slug}"${sp.budget ? `, budget ${sp.budget}` : ""}${open.length ? `, to do: ${open.slice(0, 6).join(", ")}${open.length > 6 ? "…" : ""}` : ""}`;
  }

  /**
   * One time only: plans used to keep their own checklist, notes and budget. Each plan that had any
   * gets them moved into its occasion's space: the checklist becomes a "To do" list (done items stay
   * checked), the notes a "Plan notes" note, and the budget the space's budget. The old columns are
   * left untouched as a safety copy.
   */
  movePlansToSpaces(): number {
    if (this.db.getKv("plansMovedToSpaces", false)) return 0;
    const today = localDate(new Date(), this.settings.get().general.timezone);
    let moved = 0;
    this.db.tx(() => {
      for (const p of this.occasions.legacyPlans()) {
        const occ = this.occasions.describe(p.key, today);
        const name = occ?.name ?? p.key.split(":").pop()!.replace(/[-_]+/g, " ").replace(/^\w/, (c) => c.toUpperCase());
        const date = occ ? `${p.year}-${String(occ.m).padStart(2, "0")}-${String(occ.d).padStart(2, "0")}` : "";
        const space = this.spaces.forOccasion(p.key, p.year, name, date);
        if (p.checklist.length) {
          const list = this.todoList(space)!;
          this.lists.add(list, p.checklist.map((c) => c.text), "plan");
          const done = p.checklist.filter((c) => c.done).map((c) => c.text);
          if (done.length) this.lists.check(list, done);
        }
        if (p.notes.trim()) {
          this.memory.save({ content: `Plan notes: ${p.notes.trim()}`, subject: `${space.name} ${p.year}`, kind: "plan", importance: 0.6, source: "plan", spaceId: space.id });
        }
        if (p.budget.trim() && !space.budget) this.spaces.update(space.id, { budget: p.budget.trim() });
        moved++;
      }
      this.db.setKv("plansMovedToSpaces", true);
    });
    return moved;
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
    // Skipped nights (eating out, leftovers) aren't sent.
    const cooked = (p: typeof adults) => (p ? { ...p, days: p.days.filter((d) => !d.skip && d.meal) } : undefined);
    const r = await this.skylight.sendMeals(cooked(adults), cooked(kids), s.addRecipes ? await this.recipeOptions() : undefined);
    for (const a of ["adults", "kids"]) if (this.meals.get(weekStart, a)) this.meals.setStatus(weekStart, a, "sent");
    this.events.emit("meals", { weekStart });
    return r;
  }

  /** The week the Meals tab plans next: the first Sunday on or after today. */
  mealTargetWeek(now = new Date()): string {
    const today = localDate(now, this.settings.get().general.timezone);
    return ymdStr(addDays(today, (7 - weekday(today)) % 7));
  }
  /** The Sunday of the week that contains today. */
  mealCurrentWeek(now = new Date()): string {
    const today = localDate(now, this.settings.get().general.timezone);
    return ymdStr(addDays(today, -weekday(today)));
  }

  /** What a week's dinners would change on the grocery list (see grocery.ts). */
  mealGroceryChanges(weekStart: string): GroceryChanges {
    const w = this.meals.week(weekStart);
    if (!w) throw new Error("There's no plan for that week.");
    return groceryChanges(mealsForGrocery(w), {
      pantry: this.settings.get().meals.pantry,
      added: w.groceryAdded,
      declined: w.groceryDeclined,
      listOpen: this.lists.items("grocery").map((i) => String(i.text)),
    });
  }
  /** Adds the ticked items to the grocery list and takes off the ones no longer needed. */
  applyMealGrocery(weekStart: string, o: { add: string[]; declined: string[]; remove: string[] }): { added: string[]; removed: string[] } {
    // An item with a new amount replaces the old one: take the old one off too.
    const changes = this.mealGroceryChanges(weekStart);
    const picked = new Set(o.add.map((a) => a.toLowerCase()));
    o = { ...o, remove: [...new Set([...o.remove, ...changes.add.filter((a) => a.replaces && picked.has(a.text.toLowerCase())).map((a) => a.replaces!)])] };
    const removed = o.remove.length ? this.lists.remove("grocery", o.remove) : [];
    const added = o.add.length ? this.lists.add("grocery", o.add, "meal plan") : [];
    // Items skipped as duplicates still count as this week's, so a later change can take them off.
    this.meals.recordGrocery(weekStart, o.add, o.declined, removed);
    this.events.emit("meals", { weekStart });
    return { added, removed };
  }

  /**
   * Passes an approved week on after it's approved or changed: dinners to Skylight's Meals and the
   * email with the grocery list (each when connected and turned on). Problems are returned, not thrown, so an edit is never lost.
   */
  async publishMealWeek(weekStart: string, opts: { waitForGrocery?: boolean } = {}): Promise<{ skylight?: MealsSent | { skipped: string } | { error: string }; email?: EmailResult }> {
    const out: { skylight?: MealsSent | { skipped: string } | { error: string }; email?: EmailResult } = {};
    try {
      out.skylight = await this.sendMealsToSkylight(weekStart);
    } catch (e) {
      out.skylight = { error: (e as Error).message };
    }
    // Emails the plan the first time, and again (marked "updated") after a change; never twice for the same plan.
    // From the Meals tab the grocery review opens next; the email waits for it so the list is complete.
    const g = opts.waitForGrocery && !this.meals.week(weekStart)?.groceryReviewed ? this.mealGroceryChanges(weekStart) : null;
    out.email = g && (g.add.length || g.remove.length) ? { skipped: "Sent after the grocery review." } : await this.emailMealPlan(weekStart);
    return out;
  }

  /**
   * Changes one night from the Meals tab or chat. `audience` "both" changes a shared dinner. Returns
   * what to send back for Undo. In an approved week the change goes on to Skylight right away.
   */
  async changeMealNight(weekStart: string, c: NightChange): Promise<{ week: MealWeek; undo: { audience: Audience; day: MealDay | null }[]; published?: Awaited<ReturnType<App["publishMealWeek"]>> }> {
    const w = this.meals.week(weekStart);
    if (!w) throw new Error("There's no plan for that week.");
    const date = c.date;
    const undo: { audience: Audience; day: MealDay | null }[] = [];
    const set = (audience: Audience, patch: Partial<MealDay>, replace = false) => undo.push({ audience, day: this.meals.setNight(weekStart, audience, date, patch, { replace }).previous });
    const clean = (patch: Partial<MealDay>): Partial<MealDay> => ({ fixed: false, feedback: undefined, ...patch });
    switch (c.action) {
      case "set": {
        const meal = (c.meal ?? "").trim();
        if (!meal) throw new Error("Type a dinner first.");
        const audience = c.audience ?? "adults";
        let ingredients = c.ingredients;
        if (!ingredients) ingredients = await this.mealPlanner.ingredientsFor(meal, audience === "both" ? "everyone" : audience).catch(() => []);
        const patch = clean({ meal, notes: c.notes ?? "", ingredients, isNew: audience === "kids" && !!c.isNew, quick: !!c.quick, skip: undefined });
        if (audience === "both") {
          set("adults", patch);
          set("kids", { ...patch, ingredients: [], isNew: false });
        } else set(audience, patch);
        break;
      }
      case "same": {
        const a = w.adults?.days.find((d) => d.date === date);
        if (!a?.meal) throw new Error("The adults have no dinner planned that night.");
        set("kids", clean({ meal: a.meal, notes: a.notes ?? "", ingredients: [], isNew: false, quick: a.quick, skip: undefined }));
        break;
      }
      case "skip":
        set("adults", { skip: c.skip ?? "skip" });
        set("kids", { skip: c.skip ?? "skip" });
        break;
      case "unskip":
        set("adults", { skip: undefined });
        set("kids", { skip: undefined });
        break;
      case "restore":
        for (const u of c.restore ?? []) {
          if (u.day) this.meals.setNight(weekStart, u.audience, date, u.day, { replace: true });
          else this.meals.setNight(weekStart, u.audience, date, { meal: "" }, { replace: true });
        }
        break;
      default:
        throw new Error("Unknown change.");
    }
    this.events.emit("meals", { weekStart });
    const week = this.meals.week(weekStart)!;
    const published = week.status === "approved" ? await this.publishMealWeek(weekStart) : undefined;
    return { week: this.meals.week(weekStart)!, undo, published };
  }

  /** Records how a new food went, on the plan and as a memory for future plans. */
  mealFeedback(weekStart: string, date: string, feedback: "liked" | "okay" | "refused"): void {
    const day = this.meals.setFeedback(weekStart, date, feedback);
    const how = feedback === "liked" ? "liked" : feedback === "okay" ? "were okay with" : "refused";
    this.memory.save({ content: `Kids ${how} ${day.meal} (new food, week of ${weekStart})`, subject: "kids meals", kind: "episode", importance: 0.6, source: "meals" });
    this.events.emit("meals", { weekStart });
  }

  /** Everything the Meals tab shows for one week. */
  mealWeekView(w: MealWeek) {
    let grocery: { add: number; remove: number } | null = null;
    if (w.status === "approved" && w.groceryReviewed) {
      const c = this.mealGroceryChanges(w.weekStart);
      const replaced = new Set(c.add.map((a) => a.replaces).filter(Boolean));
      grocery = { add: c.add.filter((a) => !a.onList).length, remove: c.remove.filter((r) => !replaced.has(r)).length };
    }
    return { ...w, groceryPending: grocery };
  }

  /** Where emails go: the "Send to" setting, or else the Google account itself. */
  private emailTo(): string {
    return this.settings.get().meals.emailTo || this.google.config()!.account;
  }

  /**
   * Emails the week's dinners (adults and kids) with the grocery list, once every plan for the week
   * is approved. An approved plan that changes later is emailed again, marked "updated".
   */
  async emailMealPlan(weekStart: string): Promise<EmailResult> {
    if (!this.google.config()) return { skipped: "Google isn't connected." };
    if (!this.settings.get().meals.emailPlan) return { skipped: "Emailing the plan is turned off in Settings." };
    const adults = this.meals.get(weekStart, "adults");
    const kids = this.meals.get(weekStart, "kids");
    const plans = [adults, kids].filter((p) => p);
    if (!plans.length) return { skipped: "There's no meal plan for that week." };
    if (plans.some((p) => p!.status !== "approved" && p!.status !== "sent")) return { skipped: "Waiting until every plan for the week is approved." };
    const grocery = this.lists.items("grocery").map((i) => String(i.text));
    const fingerprint = JSON.stringify([adults?.days, kids?.days]);
    const key = `email:meal_plan:${weekStart}`;
    const before = this.db.getKv<string | null>(key, null);
    if (before === fingerprint) return { skipped: "Already emailed." };
    try {
      const r = await this.google.sendEmail({ to: this.emailTo(), ...mealPlanEmail(weekStart, adults, kids, grocery, before != null) });
      this.db.setKv(key, fingerprint);
      return { sent: true, to: r.to };
    } catch (e) {
      return { error: googleError(e) };
    }
  }

  /** Emails the grocery list on shopping day (once per day, and only when there's something on it). */
  async emailGroceryList(date: string): Promise<EmailResult> {
    if (!this.google.config()) return { skipped: "Google isn't connected." };
    if (!this.settings.get().meals.emailPlan) return { skipped: "Emailing the grocery list is turned off in Settings." };
    const items = this.lists.items("grocery").map((i) => String(i.text));
    if (!items.length) return { skipped: "The grocery list is empty." };
    const key = `email:grocery:${date}`;
    if (this.db.getKv(key, null)) return { skipped: "Already emailed today." };
    try {
      const r = await this.google.sendEmail({ to: this.emailTo(), ...groceryEmail(date, items) });
      this.db.setKv(key, nowIso());
      return { sent: true, to: r.to };
    } catch (e) {
      console.error("grocery email:", googleError(e));
      return { error: googleError(e) };
    }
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

/** The dinners whose ingredients go on the grocery list: skipped nights are left out, and a kids'
 *  dinner that's the same as the adults' is counted once. */
export function mealsForGrocery(w: MealWeek): { meal: string; ingredients: string[] }[] {
  const out: { meal: string; ingredients: string[] }[] = [];
  for (const a of w.adults?.days ?? []) if (!a.skip && a.meal) out.push({ meal: a.meal, ingredients: a.ingredients ?? [] });
  for (const k of w.kids?.days ?? []) {
    if (k.skip || !k.meal) continue;
    const a = w.adults?.days.find((d) => d.date === k.date);
    if (a && !a.skip && sameMeal(a.meal, k.meal)) continue;
    out.push({ meal: k.meal, ingredients: k.ingredients ?? [] });
  }
  return out;
}
