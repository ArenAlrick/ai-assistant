// OpenRouter client (OpenAI-compatible Chat Completions). One gateway to any model, Claude included.
// Docs: https://openrouter.ai/docs/api/api-reference/chat/create-a-chat-completion
export const OPENROUTER_BASE = "https://openrouter.ai/api/v1";

export type ToolCall = { id: string; type: "function"; function: { name: string; arguments: string } };
export type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | { role: "assistant"; content: string | null; tool_calls?: ToolCall[]; reasoning?: string | null }
  | { role: "tool"; tool_call_id: string; content: string };
export type ToolDef = { type: "function"; function: { name: string; description: string; parameters: Record<string, unknown> } };
export type Usage = { prompt_tokens: number; completion_tokens: number; cost: number | null };
export type Completion = { message: Extract<ChatMessage, { role: "assistant" }>; finishReason: string; usage: Usage; model: string };

/** OpenRouter's privacy routing: `zdr` sends only to providers with zero data retention, and
 *  `data_collection: "deny"` skips providers that store or train on requests. */
export type ProviderPrefs = { zdr?: boolean; data_collection?: "allow" | "deny" };
export type CompleteOptions = { model: string; messages: ChatMessage[]; tools?: ToolDef[]; maxTokens?: number; signal?: AbortSignal; provider?: ProviderPrefs };

export class LlmError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

/** Plain-language explanation of an OpenRouter error for the chat. */
function explain(status: number, raw: string): string {
  switch (status) {
    case 401: return "OpenRouter rejected the API key. Reconnect OpenRouter in Settings > Connectors.";
    case 402: return "Your OpenRouter account is out of credits. Add credits at openrouter.ai, then try again.";
    case 404: return `OpenRouter doesn't know that model. Pick another in Settings > Models. (${raw})`;
    case 408: case 524: return "The model took too long to answer. Try again in a moment.";
    case 429: return "OpenRouter is rate limiting right now. Try again in a minute.";
    default: return status >= 500 ? "OpenRouter or the model provider is having trouble. Try again shortly." : `OpenRouter error ${status}: ${raw}`;
  }
}

export type Fetch = typeof fetch;

export class OpenRouter {
  apiKey: string;
  fetchImpl: Fetch;
  constructor(apiKey: string, fetchImpl: Fetch = fetch) {
    this.apiKey = apiKey;
    this.fetchImpl = fetchImpl;
  }

  private headers() {
    return {
      Authorization: `Bearer ${this.apiKey}`,
      "Content-Type": "application/json",
      "X-Title": "AI Assistant",
      "HTTP-Referer": "http://localhost",
    };
  }

  async complete(opts: CompleteOptions): Promise<Completion> {
    let res: Response | undefined;
    for (let attempt = 0; attempt < 3; attempt++) {
      res = await this.fetchImpl(`${OPENROUTER_BASE}/chat/completions`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify({
          model: opts.model,
          messages: opts.messages,
          ...(opts.tools?.length ? { tools: opts.tools } : {}),
          max_completion_tokens: opts.maxTokens ?? 4096,
          ...(opts.provider ? { provider: opts.provider } : {}),
        }),
        signal: opts.signal ?? AbortSignal.timeout(180_000),
      });
      if (![429, 500, 502, 503, 529].includes(res.status)) break;
      await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
    }
    const text = await res!.text();
    let body: any;
    try { body = JSON.parse(text); } catch { body = { error: { message: text.slice(0, 300) } }; }
    if (!res!.ok || body.error) {
      const status = body.error?.code && Number.isInteger(body.error.code) ? body.error.code : res!.status;
      const raw = body.error?.message ?? text.slice(0, 300);
      if (opts.provider?.zdr && (status === 404 || status === 400) && /endpoint|provider|data policy|retention|zdr/i.test(raw)) {
        throw new LlmError(status, `${opts.model} isn't offered by any AI provider that keeps nothing, so nothing was sent. Pick another model in Settings > Privacy (it suggests one), or turn off "Only use AI providers that keep nothing" there.`);
      }
      throw new LlmError(status, explain(status, raw));
    }
    const choice = body.choices?.[0];
    if (!choice?.message) throw new LlmError(502, "The model returned an empty answer. Try again.");
    const m = choice.message;
    return {
      message: { role: "assistant", content: m.content ?? null, ...(m.tool_calls?.length ? { tool_calls: m.tool_calls } : {}) },
      finishReason: choice.finish_reason ?? "stop",
      usage: {
        prompt_tokens: body.usage?.prompt_tokens ?? 0,
        completion_tokens: body.usage?.completion_tokens ?? 0,
        cost: typeof body.usage?.cost === "number" ? body.usage.cost : null,
      },
      model: body.model ?? opts.model,
    };
  }

  /** Validates the key. Returns its label and usage. */
  async keyInfo(): Promise<{ label: string; usageMonthly: number; limit: number | null; isFreeTier: boolean }> {
    const res = await this.fetchImpl(`${OPENROUTER_BASE}/key`, { headers: this.headers(), signal: AbortSignal.timeout(20_000) });
    if (!res.ok) throw new LlmError(res.status, explain(res.status, await res.text()));
    const d = (await res.json()).data;
    return { label: d.label, usageMonthly: d.usage_monthly ?? 0, limit: d.limit, isFreeTier: !!d.is_free_tier };
  }

  /** Model ids offered by at least one zero-data-retention provider. The list's exact shape isn't
   *  documented, so any "author/model" id found in an entry counts. */
  async zdrModels(): Promise<string[]> {
    const res = await this.fetchImpl(`${OPENROUTER_BASE}/endpoints/zdr`, { headers: this.headers(), signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new LlmError(res.status, explain(res.status, await res.text()));
    const d = (await res.json()).data as unknown[];
    const ids = new Set<string>();
    const walk = (v: unknown) => {
      if (typeof v === "string") {
        if (/^[\w.-]+\/[\w.:-]+$/.test(v)) ids.add(v.replace(/:.*$/, ""));
      } else if (Array.isArray(v)) v.forEach(walk);
      else if (v && typeof v === "object") Object.values(v).forEach(walk);
    };
    walk(d);
    return [...ids].sort();
  }

  /** All model ids with tool support flag. */
  async models(): Promise<{ id: string; name: string; tools: boolean; promptPrice: number; completionPrice: number }[]> {
    const res = await this.fetchImpl(`${OPENROUTER_BASE}/models`, { headers: this.headers(), signal: AbortSignal.timeout(30_000) });
    if (!res.ok) throw new LlmError(res.status, explain(res.status, await res.text()));
    const d = (await res.json()).data as any[];
    return d.map((m) => ({
      id: m.id, name: m.name, tools: (m.supported_parameters ?? []).includes("tools"),
      promptPrice: Number(m.pricing?.prompt ?? 0) * 1e6, completionPrice: Number(m.pricing?.completion ?? 0) * 1e6,
    }));
  }
}
