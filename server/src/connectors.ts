// Connectors: every outside service plugs in here. Each one describes a step-by-step setup the UI
// renders as a wizard, plus status, test and disconnect. "Switch account" runs the setup again; the
// old account stays in place until the new one is verified.
import { ghLogout, ghStatus, startDeviceLogin, type DeviceLogin, type GhStatus } from "./agents/github.ts";
import type { Db } from "./db.ts";
import { nowIso } from "./db.ts";
import { OpenRouter } from "./llm/openrouter.ts";
import type { SecretStore } from "./secrets.ts";
import { DEFAULT_MODEL, FALLBACK_MODEL, type SettingsStore } from "./settings.ts";
import { plainError, SKYLIGHT_KEYS, SkylightApi, type Fetch, type LoginChallenge, type SkylightAuth, type SkylightSync, type Tokens } from "./skylight.ts";

export type WizardInput = {
  name: string; label: string; type: "text" | "password" | "email" | "select";
  placeholder?: string; help?: string; value?: string; options?: { value: string; label: string }[];
};
export type WizardStep = { id: string; title: string; body: string; link?: { label: string; url: string }; inputs?: WizardInput[]; submitLabel?: string };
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
      const models = await (client ?? this.client(key!)).models();
      this.db.setKv("openrouter:models", { at: nowIso(), models });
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
      if (!st.installed) return { error: st.error ?? "The GitHub CLI isn't installed. Run ./setup.sh again." };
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
  constructor(db: Db, secrets: SecretStore, settings: SettingsStore, onKeyChange: () => void, client: (key: string) => OpenRouter, skylight: SkylightDeps) {
    this.all = [
      new OpenRouterConnector(db, secrets, settings, onKeyChange, client),
      new SkylightConnector(db, secrets, skylight.auth, skylight.fetch, skylight.sync, onKeyChange),
      new GitHubConnector(skylight.github ?? defaultGitHubOps, onKeyChange),
      new PlannedConnector("google", "Google (Calendar and Gmail)", "Read and add calendar events, and email you the weekly menu and grocery list.", "the next update"),
      new PlannedConnector("iphone", "iPhone (Tailscale)", "Reach the assistant from your iPhone, protected by a PIN, with notifications.", "a following update"),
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
      steps: c.steps(), status: await c.status(),
    })));
  }
}
