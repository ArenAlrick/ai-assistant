// Connectors: every outside service plugs in here. Each one describes a step-by-step setup the UI
// renders as a wizard, plus status, test and disconnect. "Switch account" runs the setup again; the
// old account stays in place until the new one is verified.
import type { Db } from "./db.ts";
import { nowIso } from "./db.ts";
import { OpenRouter } from "./llm/openrouter.ts";
import type { SecretStore } from "./secrets.ts";
import { DEFAULT_MODEL, FALLBACK_MODEL, type SettingsStore } from "./settings.ts";

export type WizardInput = { name: string; label: string; type: "text" | "password" | "email"; placeholder?: string; help?: string };
export type WizardStep = { id: string; title: string; body: string; link?: { label: string; url: string }; inputs?: WizardInput[]; submitLabel?: string };
export type ConnectorStatus = { connected: boolean; account?: string; detail?: string; error?: string; checkedAt?: string };
export type SubmitResult = { next?: string; done?: boolean; error?: string; message?: string };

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
      for (const job of ["chat", "planning", "coding", "memory"] as const) {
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

/** A card for a connector that ships in a later update, so the screen shows the whole plan. */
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

export class ConnectorRegistry {
  readonly all: Connector[];
  constructor(db: Db, secrets: SecretStore, settings: SettingsStore, onKeyChange: () => void, client: (key: string) => OpenRouter = (k) => new OpenRouter(k)) {
    this.all = [
      new OpenRouterConnector(db, secrets, settings, onKeyChange, client),
      new PlannedConnector("skylight", "Skylight", "Two-way grocery list sync, calendar events, and meal plans on the Skylight calendar.", "the next update"),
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
