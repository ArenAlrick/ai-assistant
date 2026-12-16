// Connectors: every outside service plugs in here. Each one describes a step-by-step setup the UI
// renders as a wizard, plus status, test and disconnect. "Switch account" runs the setup again; the
// old account stays in place until the new one is verified.
import { ghLogout, ghStatus, startDeviceLogin, type DeviceLogin, type GhStatus } from "./agents/github.ts";
import type { Db } from "./db.ts";
import { nowIso } from "./db.ts";
import { OpenRouter } from "./llm/openrouter.ts";
import { googleError, type Google } from "./google.ts";
import type { SecretStore } from "./secrets.ts";
import { DEFAULT_MODEL, FALLBACK_MODEL, type SettingsStore } from "./settings.ts";
import { plainError, SKYLIGHT_KEYS, SkylightApi, type Fetch, type LoginChallenge, type SkylightAuth, type SkylightSync, type Tokens } from "./skylight.ts";

export type WizardInput = {
  /** A "checklist" lets several options be ticked; its value is the ticked values joined by commas. */
  name: string; label: string; type: "text" | "password" | "email" | "select" | "checklist";
  placeholder?: string; help?: string; value?: string; options?: { value: string; label: string }[];
};
export type WizardStep = {
  id: string; title: string; body: string; link?: { label: string; url: string }; inputs?: WizardInput[]; submitLabel?: string;
  /** A picture shown under the text, e.g. a QR code (a data: URL). */
  image?: { src: string; alt: string };
};
export type ConnectorStatus = { connected: boolean; account?: string; detail?: string; error?: string; checkedAt?: string };
/** `steps` is sent back when a wizard's steps change as it goes (for example a list to pick from). */
export type SubmitResult = { next?: string; done?: boolean; error?: string; message?: string; steps?: WizardStep[] };

export interface Connector {
  id: string;
  name: string;
  description: string;
  available: boolean;
  comingIn?: string;
  steps(): WizardStep[];
  submit(stepId: string, inputs: Record<string, string>): Promise<SubmitResult>;
  status(): Promise<ConnectorStatus>;
  test(): Promise<ConnectorStatus>;
  disconnect(): Promise<void>;
  /** An extra button for a connected service that opens the wizard at a later step (e.g. "Change calendars"). */
  manage?: { label: string; step: string };
  /** Label for running setup again once connected (default "Switch account"). */
  rerunLabel?: string;
}

class OpenRouterConnector implements Connector {
  id = "openrouter";
  name = "OpenRouter";
  description = "Gives the assistant access to AI models (DeepSeek, Claude, GPT and more). Required for chat.";
  available = true;
  private db: Db;
  private secrets: SecretStore;
  private settings: SettingsStore;
  private onKeyChange: () => void;
  private client: (key: string) => OpenRouter;
  constructor(db: Db, secrets: SecretStore, settings: SettingsStore, onKeyChange: () => void, client: (key: string) => OpenRouter) {
    this.client = client;
    this.db = db;
    this.secrets = secrets;
    this.settings = settings;
    this.onKeyChange = onKeyChange;
  }
  steps(): WizardStep[] {
    return [
      {
        id: "key",
        title: "Create an API key",
        body: "Sign in to OpenRouter, open **Keys**, and choose **Create key**. Name it \"AI Assistant\". Setting a credit limit on the key is a good second safety net next to the app's monthly cap. Copy the key and paste it below.",
        link: { label: "Open OpenRouter keys", url: "https://openrouter.ai/settings/keys" },
        inputs: [{ name: "apiKey", label: "API key", type: "password", placeholder: "sk-or-v1-..." }],
        submitLabel: "Connect",
      },
    ];
  }
  async submit(stepId: string, inputs: Record<string, string>): Promise<SubmitResult> {
    const key = (inputs.apiKey ?? "").trim();
    if (!key) return { error: "Paste the API key first." };
    const client = this.client(key);
    let info;
    try {
      info = await client.keyInfo();
    } catch (e) {
      return { error: (e as Error).message };
    }
    await this.secrets.set("openrouter_api_key", key); // replaces the old key only after the new one works
    const message = await this.refreshModels(client);
    this.db.setKv("connector:openrouter", { account: info.label, connectedAt: nowIso() });
    this.onKeyChange();
    return { done: true, message: `Connected with key "${info.label}". ${message}` };
  }
  /** Caches the model list and makes sure the configured models exist. */
  async refreshModels(client?: OpenRouter): Promise<string> {
    const key = await this.secrets.get("openrouter_api_key");
    if (!client && !key) return "";
    try {
      const c = client ?? this.client(key!);
      const models = await c.models();
      this.db.setKv("openrouter:models", { at: nowIso(), models });
      // Which models a zero-data-retention provider offers (Settings > Privacy checks against it).
      try { this.db.setKv("openrouter:zdr", { at: nowIso(), ids: await c.zdrModels() }); } catch { /* checked again tomorrow */ }
      const ids = new Set(models.map((m) => m.id));
      const s = this.settings.get().models;
      const fixes: Record<string, string> = {};
      for (const job of ["chat", "planning", "coding", "codingLead", "codingTester", "codingReviewer", "memory"] as const) {
        if (!ids.has(s[job])) fixes[`models.${job}`] = ids.has(DEFAULT_MODEL) ? DEFAULT_MODEL : FALLBACK_MODEL;
      }
      if (Object.keys(fixes).length) {
        this.settings.update(fixes);
        return `Note: "${s.chat}" isn't offered right now, so I'm using "${Object.values(fixes)[0]}". You can change it in Settings > Models.`;
      }
      return "";
    } catch {
      return "";
    }
  }
  async status(): Promise<ConnectorStatus> {
    const key = await this.secrets.get("openrouter_api_key");
    const meta = this.db.getKv<{ account?: string } | null>("connector:openrouter", null);
    return key ? { connected: true, account: meta?.account ?? "API key", detail: `Chat model: ${this.settings.get().models.chat}` } : { connected: false };
  }
  async test(): Promise<ConnectorStatus> {
    const key = await this.secrets.get("openrouter_api_key");
    if (!key) return { connected: false, error: "Not connected." };
    try {
      const info = await this.client(key).keyInfo();
      return { connected: true, account: info.label, detail: `Working. $${info.usageMonthly.toFixed(2)} used on OpenRouter this month.`, checkedAt: nowIso() };
    } catch (e) {
      return { connected: true, error: (e as Error).message, checkedAt: nowIso() };
    }
  }
  async disconnect(): Promise<void> {
    await this.secrets.delete("openrouter_api_key");
    this.db.setKv("connector:openrouter", null);
    this.onKeyChange();
  }
}

class SkylightConnector implements Connector {
  id = "skylight";
  name = "Skylight";
  description = "Two-way grocery list sync, your Skylight calendar on the Calendar tab, and weekly dinners on Skylight's Meals.";
  available = true;
  private db: Db;
  private secrets: SecretStore;
  private auth: SkylightAuth;
  private fetchImpl: Fetch;
  private sync: SkylightSync;
  private onChange: () => void;
  // The sign-in in progress. Nothing replaces the current account until the last step succeeds.
  private pending: { email: string; password: string; challenge?: LoginChallenge; tokens?: Tokens; options?: { value: string; label: string }[]; suggested?: string } | null = null;
  constructor(db: Db, secrets: SecretStore, auth: SkylightAuth, fetchImpl: Fetch, sync: SkylightSync, onChange: () => void) {
    this.db = db;
    this.secrets = secrets;
    this.auth = auth;
    this.fetchImpl = fetchImpl;
    this.sync = sync;
    this.onChange = onChange;
  }
  steps(): WizardStep[] {
    const steps: WizardStep[] = [{
      id: "account",
      title: "Sign in to Skylight",
      body: "Use the email and password you use in the Skylight app. They're kept in your desktop keyring on this computer, never in the app's files or the repo.\n\nSkylight doesn't offer an official way for apps to connect, so this uses the same connection its own app uses. If Skylight changes it, sync pauses and your list keeps working here.",
      inputs: [
        { name: "email", label: "Skylight email", type: "email", placeholder: "you@example.com" },
        { name: "password", label: "Skylight password", type: "password" },
      ],
      submitLabel: "Sign in",
    }];
    if (this.pending?.challenge) steps.push({
      id: "code",
      title: "Enter the code Skylight emailed you",
      body: `Skylight sent a one-time sign-in code to **${this.pending.email}**. It can take a minute to arrive; check spam if you don't see it.`,
      inputs: [{ name: "code", label: "Code", type: "text", placeholder: "123456" }],
      submitLabel: "Verify",
    });
    steps.push({
      id: "list",
      title: "Pick your grocery list",
      body: "Items added here or in Skylight show up in both places. Checking something off syncs too.",
      inputs: [{ name: "list", label: "Grocery list", type: "select", options: this.pending?.options ?? [], value: this.pending?.suggested }],
      submitLabel: "Connect",
    });
    return steps;
  }
  async submit(stepId: string, inputs: Record<string, string>): Promise<SubmitResult> {
    try {
      if (stepId === "account") {
        const email = (inputs.email ?? "").trim();
        const password = inputs.password ?? "";
        if (!email || !password) return { error: "Enter your Skylight email and password." };
        this.pending = { email, password };
        try {
          this.pending.tokens = await this.auth.login(email, password);
        } catch (e) {
          const challenge = this.auth.challengeOf(e);
          if (!challenge) throw e;
          this.pending.challenge = challenge;
          return { next: "code", steps: this.steps() };
        }
        return this.loadChoices();
      }
      if (stepId === "code") {
        if (!this.pending?.challenge) return { error: "Start again from the sign-in step." };
        const code = (inputs.code ?? "").replace(/\s+/g, "");
        if (!code) return { error: "Enter the code from the email." };
        try {
          this.pending.tokens = await this.pending.challenge.submit(code);
        } catch (e) {
          if (this.auth.isBadCode(e)) return { error: "That code didn't work. Check it and try again, or cancel and sign in again for a new code." };
          throw e;
        }
        return this.loadChoices();
      }
      if (stepId === "list") {
        const p = this.pending;
        if (!p?.tokens || !p.options) return { error: "Start again from the sign-in step." };
        const choice = inputs.list || p.suggested;
        const picked = p.options.find((o) => o.value === choice);
        if (!picked) return { error: "Pick a list." };
        const [frameId, listId] = picked.value.split("|");
        const api = this.apiFor(p);
        const frames = await api.frames();
        const lists = await api.lists(frameId);
        await api.save(); // replaces any earlier Skylight account only now
        const previous = this.sync.config();
        if (previous && (previous.frameId !== frameId || previous.listId !== listId)) unlinkList(this.db);
        this.db.setKv(SKYLIGHT_KEYS.CONFIG_KEY, {
          account: p.email, frameId, frameName: frames.find((f) => f.id === frameId)?.name ?? "Skylight",
          listId, listName: lists.find((l) => l.id === listId)?.label ?? "List", connectedAt: nowIso(),
        });
        this.pending = null;
        this.onChange();
        const st = await this.sync.sync();
        const counts = st.ok ? ` Synced: ${st.pulled ?? 0} from Skylight, ${st.pushed ?? 0} sent to Skylight.` : ` First sync didn't finish: ${st.error}`;
        return { done: true, message: `Connected to "${picked.label}".${counts}` };
      }
      return { error: "Unknown step." };
    } catch (e) {
      return { error: plainError(e) };
    }
  }
  private apiFor(p: { email: string; password: string; tokens?: Tokens }): SkylightApi {
    return new SkylightApi(this.secrets, this.auth, this.fetchImpl, SkylightApi.sessionFrom(p.email, p.password, p.tokens!));
  }
  private async loadChoices(): Promise<SubmitResult> {
    const p = this.pending!;
    const api = this.apiFor(p);
    const frames = await api.frames();
    if (!frames.length) return { error: "This Skylight account has no frames." };
    const options: { value: string; label: string }[] = [];
    for (const f of frames) {
      const lists = await api.lists(f.id);
      lists.sort((a, b) => Number(b.kind === "shopping") - Number(a.kind === "shopping"));
      for (const l of lists) options.push({ value: `${f.id}|${l.id}`, label: frames.length > 1 ? `${l.label} (${f.name})` : l.label });
    }
    if (!options.length) return { error: "No lists found in Skylight. Create a grocery list in the Skylight app, then try again." };
    p.options = options;
    p.suggested = (options.find((o) => /grocer/i.test(o.label)) ?? options[0]).value;
    return { next: "list", steps: this.steps() };
  }
  async status(): Promise<ConnectorStatus> {
    const cfg = this.sync.config();
    if (!cfg) return { connected: false };
    const st = this.sync.state();
    return {
      connected: true,
      account: cfg.account,
      detail: `Grocery list: ${cfg.listName}${st?.ok ? ` · last synced ${st.at.slice(0, 16).replace("T", " ")} UTC` : ""}`,
      error: st && !st.ok ? `Sync paused: ${st.error}` : undefined,
    };
  }
  async test(): Promise<ConnectorStatus> {
    const cfg = this.sync.config();
    if (!cfg) return { connected: false, error: "Not connected." };
    try {
      const api = new SkylightApi(this.secrets, this.auth, this.fetchImpl);
      const lists = await api.lists(cfg.frameId);
      await api.save();
      const found = lists.some((l) => l.id === cfg.listId);
      return found
        ? { connected: true, account: cfg.account, detail: `Working. Grocery list "${cfg.listName}" found.`, checkedAt: nowIso() }
        : { connected: true, account: cfg.account, error: `The list "${cfg.listName}" is gone from Skylight. Choose Switch account to pick another.`, checkedAt: nowIso() };
    } catch (e) {
      return { connected: true, account: cfg.account, error: plainError(e), checkedAt: nowIso() };
    }
  }
  async disconnect(): Promise<void> {
    await SkylightApi.forget(this.secrets);
    this.db.setKv(SKYLIGHT_KEYS.CONFIG_KEY, null);
    this.db.setKv(SKYLIGHT_KEYS.SYNC_KEY, null);
    unlinkList(this.db);
    this.pending = null;
    this.onChange();
  }
}

/** Forgets which local items match Skylight items, so a different list starts fresh. Items stay. */
function unlinkList(db: Db): void {
  db.run("UPDATE list_items SET external_id=NULL, dirty=0");
  db.run("DELETE FROM list_tombstones");
  db.run("UPDATE lists SET sync=0, skylight_list_id=NULL");
}

/** Where Google's one-time setup happens. */
const GCP = "https://console.cloud.google.com";

class GoogleConnector implements Connector {
  id = "google";
  name = "Google (Calendar and Gmail)";
  description = "Reads the Google calendars you pick for reminders and planning, and emails the weekly menu and grocery list to your Gmail.";
  available = true;
  manage = { label: "Change calendars", step: "change-calendars" };
  private google: Google;
  private onChange: () => void;
  constructor(google: Google, onChange: () => void) {
    this.google = google;
    this.onChange = onChange;
  }
  steps(): WizardStep[] {
    const p = this.google.pending;
    const calendars = p?.calendars ?? this.choices ?? [];
    const chosen = new Set(this.google.config()?.calendars.map((c) => c.id) ?? []);
    const picked = this.choices && chosen.size ? calendars.filter((c) => chosen.has(c.id)) : calendars.filter((c) => c.suggested);
    return [
      {
        id: "client",
        title: "Set up Google access (one time, about 10 minutes)",
        body: [
          "Google asks every personal app to have its own free Google Cloud project. Sign in there with the Google account whose calendar and Gmail you want to use.",
          `1. [Create a project](${GCP}/projectcreate) named "AI Assistant" and choose **Create**. Make sure it's the selected project at the top of the page for the next steps.`,
          `2. Turn on the [Google Calendar API](${GCP}/apis/library/calendar-json.googleapis.com) and the [Gmail API](${GCP}/apis/library/gmail.googleapis.com): open each and choose **Enable**.`,
          `3. Open [Google Auth Platform](${GCP}/auth/overview) and choose **Get started**. App name "AI Assistant", your Gmail as the support and contact email, audience **External**. Agree and choose **Create**.`,
          `4. On the [Audience](${GCP}/auth/audience) page, choose **Publish app** and confirm. This keeps Google from signing the app out every 7 days. Google won't review it; that's fine for a personal app.`,
          `5. On the [Clients](${GCP}/auth/clients) page, choose **Create client**, pick **Desktop app**, name it "AI Assistant", and choose **Create**. Copy the client ID and client secret into the boxes below.`,
          "Both are kept in your desktop keyring on this computer, never in the app's files or the repo.",
        ].join("\n"),
        inputs: [
          { name: "clientId", label: "Client ID", type: "text", placeholder: "1234-abc.apps.googleusercontent.com", value: p?.clientId ?? this.google.config()?.clientId },
          { name: "clientSecret", label: "Client secret", type: "password", placeholder: "GOCSPX-...", help: this.google.config() ? "Leave empty to keep the one you saved before." : undefined },
        ],
        submitLabel: "Next",
      },
      {
        id: "signin",
        title: "Sign in with Google",
        body: [
          "Choose **Sign in with Google** below. A browser tab opens on Google's sign-in page. Do this on this computer, not on your phone.",
          "- Pick your Google account.",
          "- Google says **Google hasn't verified this app**. That's expected for an app you made yourself: choose **Advanced**, then **Go to AI Assistant (unsafe)**.",
          "- Leave both boxes checked (see your calendars, send email as you) and choose **Continue**.",
          "When the tab says you're signed in, come back here. This step moves on by itself.",
          "The app can only read your calendars and send email. It can't read your inbox or change events.",
        ].join("\n"),
        link: { label: "Sign in with Google", url: "/api/connectors/google/start" },
        submitLabel: "I've signed in",
      },
      {
        id: "calendars",
        title: "Pick your calendars",
        body: "Reminders and meal planning use the calendars you tick. Google's own Holidays and Birthdays calendars start unticked, because the app already reminds you about those. You can change this later with **Change calendars**.",
        inputs: [{
          name: "calendars", label: "Calendars", type: "checklist",
          options: calendars.map((c) => ({ value: c.id, label: c.primary ? `${c.name} (yours)` : c.name })),
          value: picked.map((c) => c.id).join(","),
        }],
        submitLabel: this.choices ? "Save" : "Connect",
      },
    ];
  }
  /** Calendars loaded for "Change calendars" (no new sign-in). */
  private choices: Awaited<ReturnType<Google["calendars"]>> | null = null;
  async submit(stepId: string, inputs: Record<string, string>): Promise<SubmitResult> {
    try {
      if (stepId === "client") {
        this.choices = null;
        const clientId = (inputs.clientId ?? "").trim();
        let clientSecret = (inputs.clientSecret ?? "").trim();
        if (!clientSecret && this.google.config()) clientSecret = (await this.google.savedClient())?.clientSecret ?? "";
        if (!/^[\w-]+\.apps\.googleusercontent\.com$/.test(clientId)) return { error: "The client ID ends in .apps.googleusercontent.com. Copy it from the Desktop app client you made in step 5." };
        if (!clientSecret) return { error: "Paste the client secret too." };
        this.google.startSignIn(clientId, clientSecret);
        return { next: "signin", steps: this.steps() };
      }
      if (stepId === "signin") {
        const p = this.google.pending;
        if (!p) return { error: "Start again from the first step." };
        if (p.error) return { error: p.error };
        if (!p.auth) return { error: "Choose Sign in with Google and finish in the browser tab first." };
        return { next: "calendars", steps: this.steps() };
      }
      if (stepId === "change-calendars") {
        if (!this.google.config()) return { error: "Connect Google first." };
        this.google.pending = null;
        this.choices = await this.google.calendars();
        return { next: "calendars", steps: this.steps() };
      }
      if (stepId === "calendars") {
        const ids = (inputs.calendars ?? "").split(",").map((x) => x.trim()).filter(Boolean);
        if (!ids.length) return { error: "Tick at least one calendar." };
        const changing = this.choices && !this.google.pending;
        const cfg = changing ? await this.google.chooseCalendars(ids) : await this.google.completeSignIn(ids);
        this.choices = null;
        this.onChange();
        const names = cfg.calendars.map((c) => c.name).join(", ");
        return { done: true, message: changing ? `Now reading: ${names}.` : `Connected as ${cfg.account}. Reading: ${names}. Emails go to ${cfg.account} unless you set another address in Settings > Meals and groceries.` };
      }
      return { error: "Unknown step." };
    } catch (e) {
      return { error: googleError(e) };
    }
  }
  async status(): Promise<ConnectorStatus> {
    const cfg = this.google.config();
    if (!cfg) return { connected: false };
    return { connected: true, account: cfg.account, detail: `Calendars: ${cfg.calendars.map((c) => c.name).join(", ")}` };
  }
  async test(): Promise<ConnectorStatus> {
    const cfg = this.google.config();
    if (!cfg) return { connected: false, error: "Not connected." };
    try {
      const all = await this.google.calendars();
      const gone = cfg.calendars.filter((c) => !all.some((a) => a.id === c.id));
      if (gone.length) return { connected: true, account: cfg.account, error: `Can't see ${gone.map((c) => `"${c.name}"`).join(", ")} anymore. Choose Change calendars.`, checkedAt: nowIso() };
      return { connected: true, account: cfg.account, detail: `Working. Reading ${cfg.calendars.length} ${cfg.calendars.length === 1 ? "calendar" : "calendars"}; email is ready.`, checkedAt: nowIso() };
    } catch (e) {
      return { connected: true, account: cfg.account, error: googleError(e), checkedAt: nowIso() };
    }
  }
  async disconnect(): Promise<void> {
    await this.google.disconnect();
    this.choices = null;
    this.onChange();
  }
}

/** A card for a connector that ships in a later update, so the screen shows the whole plan. */
/** GitHub through the GitHub CLI, for the coding team's pushes and pull requests. */
export class GitHubConnector implements Connector {
  id = "github";
  name = "GitHub";
  description = "Lets the coding team push its branches and open pull requests, always after you approve. Uses the GitHub CLI's sign-in on this computer.";
  available = true;
  private ops: GitHubConnectorOps;
  private onChange: () => void;
  private login: DeviceLogin | null = null;
  private cached: { at: number; status: ConnectorStatus } | null = null;
  constructor(ops: GitHubConnectorOps, onChange: () => void) {
    this.ops = ops;
    this.onChange = onChange;
  }
  steps(): WizardStep[] {
    const steps: WizardStep[] = [{
      id: "start",
      title: "Sign in to GitHub",
      body: "You'll get a one-time code to enter on GitHub's website. The sign-in is kept by the GitHub CLI on this computer (the same one `git` uses), not in the app.\n\nIf you're already signed in to the GitHub CLI, this just confirms it.",
      submitLabel: "Get a code",
    }];
    if (this.login) steps.push({
      id: "code",
      title: "Enter this code on GitHub",
      body: `Your code: **${this.login.code}**\n\nOpen GitHub's device page, enter the code, and approve. Then come back and choose **I've approved it**.`,
      link: { label: "Open github.com/login/device", url: this.login.url },
      submitLabel: "I've approved it",
    });
    return steps;
  }
  async submit(stepId: string): Promise<SubmitResult> {
    if (stepId === "start") {
      const st = await this.ops.status();
      if (!st.installed) return { error: st.error ?? "The GitHub CLI isn't installed. Download it from cli.github.com (on Linux: sudo apt install gh)." };
      if (st.signedIn) return this.finish(st.login);
      try {
        this.login = await this.ops.startLogin();
      } catch (e) {
        return { error: (e as Error).message };
      }
      return { next: "code", steps: this.steps() };
    }
    if (stepId === "code") {
      if (!this.login) return { error: "Start again to get a new code." };
      const r = await Promise.race([this.login.finished, new Promise<null>((ok) => setTimeout(() => ok(null), 8000))]);
      if (!r) return { error: "GitHub hasn't confirmed yet. Finish approving in the browser, then try again." };
      this.login = null;
      if (!r.ok) return { error: "GitHub sign-in didn't finish. Start again for a new code." };
      return this.finish((await this.ops.status()).login);
    }
    return { error: "Unknown step." };
  }
  private finish(login?: string): SubmitResult {
    this.cached = null;
    this.onChange();
    return { done: true, message: `Connected to GitHub${login ? ` as ${login}` : ""}. The coding team still asks before every push and pull request.` };
  }
  async status(): Promise<ConnectorStatus> {
    if (this.cached && Date.now() - this.cached.at < 60_000) return this.cached.status;
    const st = await this.ops.status();
    const status: ConnectorStatus = st.signedIn ? { connected: true, account: st.login, detail: "Used by the coding team" } : { connected: false, detail: st.error };
    this.cached = { at: Date.now(), status };
    return status;
  }
  async test(): Promise<ConnectorStatus> {
    this.cached = null;
    const s = await this.status();
    return s.connected ? { ...s, detail: "Working: signed in to GitHub.", checkedAt: nowIso() } : { ...s, error: s.detail ?? "Not signed in.", checkedAt: nowIso() };
  }
  async disconnect(): Promise<void> {
    await this.ops.logout();
    this.cached = null;
    this.onChange();
  }
}

export type GitHubConnectorOps = { status: () => Promise<GhStatus>; startLogin: () => Promise<DeviceLogin>; logout: () => Promise<void> };
export const defaultGitHubOps: GitHubConnectorOps = { status: ghStatus, startLogin: startDeviceLogin, logout: ghLogout };

class PlannedConnector implements Connector {
  available = false;
  id: string;
  name: string;
  description: string;
  comingIn: string;
  constructor(id: string, name: string, description: string, comingIn: string) {
    this.id = id;
    this.name = name;
    this.description = description;
    this.comingIn = comingIn;
  }
  steps() { return []; }
  async submit(): Promise<SubmitResult> { return { error: `${this.name} arrives in ${this.comingIn}.` }; }
  async status() { return { connected: false, detail: `Coming in ${this.comingIn}` }; }
  async test() { return this.status(); }
  async disconnect() {}
}

export type SkylightDeps = { auth: SkylightAuth; fetch: Fetch; sync: SkylightSync; github?: GitHubConnectorOps };

export class ConnectorRegistry {
  readonly all: Connector[];
  constructor(db: Db, secrets: SecretStore, settings: SettingsStore, onKeyChange: () => void, client: (key: string) => OpenRouter, skylight: SkylightDeps, google: Google, iphone: Connector) {
    this.all = [
      new OpenRouterConnector(db, secrets, settings, onKeyChange, client),
      new SkylightConnector(db, secrets, skylight.auth, skylight.fetch, skylight.sync, onKeyChange),
      new GoogleConnector(google, onKeyChange),
      iphone,
      new GitHubConnector(skylight.github ?? defaultGitHubOps, onKeyChange),
    ];
  }
  get(id: string): Connector {
    const c = this.all.find((x) => x.id === id);
    if (!c) throw new Error(`Unknown connector: ${id}`);
    return c;
  }
  async describe() {
    return Promise.all(this.all.map(async (c) => ({
      id: c.id, name: c.name, description: c.description, available: c.available, comingIn: c.comingIn ?? null,
      steps: c.steps(), status: await c.status(), manage: c.manage ?? null, rerunLabel: c.rerunLabel ?? null,
    })));
  }
}
