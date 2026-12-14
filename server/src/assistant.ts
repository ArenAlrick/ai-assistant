// Chat: builds a compact context (profile, relevant memories, upcoming occasions, open reminders,
// grocery list), runs the model with tools, and stores the exchange. Conversations roll over into a
// summary after N turns or a few idle hours, so requests stay small no matter how long you use it.
import type { App } from "./app.ts";
import { nowIso } from "./db.ts";
import { LlmError, OpenRouter, type ChatMessage } from "./llm/openrouter.ts";
import { localParts, localDate } from "./time.ts";
import { runTool, TOOL_DEFS } from "./tools.ts";

const MAX_TOOL_ROUNDS = 8;

export type ChatResult = {
  conversationId: number;
  reply: string;
  saved: { id: number; content: string; action: string }[];
  warning?: string;
  error?: string;
};

export class Assistant {
  private app: App;
  private busy: Promise<unknown> = Promise.resolve();
  constructor(app: App) {
    this.app = app;
  }

  /** The open conversation, rolling over to a new one when the old one is long or stale. */
  currentConversation(now = new Date()): number {
    const s = this.app.settings.get().memory;
    const cur = this.app.db.get("SELECT * FROM conversations WHERE closed=0 ORDER BY id DESC LIMIT 1");
    if (cur) {
      const idleHours = (now.getTime() - Date.parse(cur.last_at)) / 3_600_000;
      if (cur.turns < s.turnsPerConversation && idleHours < s.idleHoursBeforeSummary) return cur.id;
      this.app.db.run("UPDATE conversations SET closed=1 WHERE id=?", cur.id);
    }
    return this.app.db.run("INSERT INTO conversations(started_at, last_at) VALUES(?,?)", nowIso(now), nowIso(now)).lastId;
  }

  history(conversationId: number): { role: string; text: string; meta: any; at: string }[] {
    return this.app.db.all("SELECT role, display_text, meta, created_at FROM messages WHERE conversation_id=? AND display_text<>'' ORDER BY id", conversationId)
      .map((r) => ({ role: r.role, text: r.display_text, meta: JSON.parse(r.meta), at: r.created_at }));
  }

  private store(conversationId: number, msg: ChatMessage, displayText = "", meta: object = {}): void {
    this.app.db.run("INSERT INTO messages(conversation_id, role, payload, display_text, meta, created_at) VALUES(?,?,?,?,?,?)",
      conversationId, msg.role, JSON.stringify(msg), displayText, JSON.stringify(meta), nowIso());
  }

  systemPrompt(userText: string): string {
    const a = this.app;
    const s = a.settings.get();
    const tz = s.general.timezone;
    const now = new Date();
    const p = localParts(now, tz);
    const today = localDate(now, tz);
        const people = a.occasions.people().map((x) => `- ${x.name}${x.relation ? ` (${x.relation})` : ""}${x.birthday ? `, birthday ${x.birthday}` : ""}${x.notes ? `: ${x.notes}` : ""}`).join("\n");
    const memories = a.memory.recall(userText, s.memory.autoSave ? 10 : 6).map((m) => `- #${m.id} [${m.subject || m.kind}] ${m.content}`).join("\n");
    const grocery = a.lists.items("grocery").map((i) => i.text).join(", ");
    const nudges = a.reminders.active().map((n) => `- #${n.id} ${n.title}: ${n.body}`).join("\n");
    const userName = s.general.userName || "the user";
    return [
      `You are ${s.general.assistantName ? `${s.general.assistantName}, ` : ""}${userName}'s personal assistant. You run on their own computer and remember things for them over time.`,
      `Be warm, brief and practical. Lead with the answer. Ask one question at a time when you need details. Use plain words.`,
      `Proactively help ${userName} plan ahead: they find planning for birthdays and holidays hard, so suggest concrete next steps (book, buy, ask) with dates.`,
      ``,
      `## Memory rules`,
      `- When ${userName} tells you something durable (a preference, a fact about family, a routine, a decision), call save_memory right away. They see each save.`,
      `- Never save passwords, card numbers, or anything about: ${s.memory.neverStore.join(", ") || "(no blocked topics)"}.`,
      `- If a memory below is wrong, fix it with forget_memory plus save_memory.`,
      ``,
      `## Skills`,
      `Before planning meals, managing the grocery list, planning an occasion, changing settings, explaining the app, or creating a skill, call read_skill for the matching skill and follow it.`,
      a.skills.index(),
      ``,
      `## Right now`,
      `It is ${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][p.weekday]} ${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")} ${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")} (${tz}).`,
      ``,
      `## Family`,
      people || "(none saved yet: ask about family when it comes up)",
      ``,
      `## Upcoming occasions (next 90 days)`,
      a.occasions.summaryForPrompt(today) || "(none)",
      ``,
      `## Your open reminders (resolve them with resolve_reminder once answered)`,
      nudges || "(none)",
      ``,
      `## Grocery list`,
      grocery || "(empty)",
      ``,
      `## Relevant memories`,
      memories || "(none yet)",
    ].join("\n");
  }

  /** One user turn. Turns are serialized so two windows can't interleave a conversation. */
  chat(text: string, opts: { nudgeId?: number } = {}): Promise<ChatResult> {
    const run = this.busy.then(() => this.turn(text, opts));
    this.busy = run.catch(() => {});
    return run;
  }

  private async turn(text: string, opts: { nudgeId?: number }): Promise<ChatResult> {
    const a = this.app;
    const conversationId = this.currentConversation();
    const saved: ChatResult["saved"] = [];
    const key = await a.secrets.get("openrouter_api_key");
    const userMsg: ChatMessage = { role: "user", content: opts.nudgeId ? `(Replying to your reminder #${opts.nudgeId}) ${text}` : text };

    if (!key) {
      this.store(conversationId, userMsg, text);
      const reply = "I can't think yet: connect OpenRouter in Settings > Connectors and I'll be ready. (Your message is saved.)";
      this.store(conversationId, { role: "assistant", content: reply }, reply, { system: true });
      return { conversationId, reply, saved, error: "no_key" };
    }
    let warning: string | null = null;
    try {
      warning = a.spending.check();
    } catch (e) {
      const reply = (e as Error).message;
      return { conversationId, reply, saved, error: "cap" };
    }

    const llm = a.llmFactory(key);
    const model = a.settings.get().models.chat;
    const prior = a.db.all("SELECT payload FROM messages WHERE conversation_id=? ORDER BY id", conversationId).map((r) => JSON.parse(r.payload) as ChatMessage);
    const turnMsgs: ChatMessage[] = [userMsg];
    this.store(conversationId, userMsg, text);

    let reply = "";
    try {
      for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
        const res = await llm.complete({ model, messages: [{ role: "system", content: this.systemPrompt(text) }, ...prior, ...turnMsgs], tools: TOOL_DEFS });
        a.spending.record(res.model, "chat", res.usage);
        turnMsgs.push(res.message);
        const calls = res.message.tool_calls ?? [];
        if (!calls.length) {
          reply = (res.message.content ?? "").trim();
          this.store(conversationId, res.message, reply || "(no answer)", { saved, model: res.model });
          break;
        }
        this.store(conversationId, res.message);
        for (const call of calls) {
          const out = await runTool(call.function.name, call.function.arguments, { app: a, conversationId, saved });
          const toolMsg: ChatMessage = { role: "tool", tool_call_id: call.id, content: out };
          turnMsgs.push(toolMsg);
          this.store(conversationId, toolMsg);
        }
        if (round === MAX_TOOL_ROUNDS - 1) {
          reply = "I got stuck working on that. Could you say it another way?";
          this.store(conversationId, { role: "assistant", content: reply }, reply, { saved });
        }
      }
    } catch (e) {
      const msg = e instanceof LlmError ? e.message : `Something went wrong: ${(e as Error).message}`;
      // Keep the history valid: close any dangling tool calls with an assistant note.
      this.store(conversationId, { role: "assistant", content: msg }, msg, { error: true });
      return { conversationId, reply: msg, saved, error: "llm" };
    } finally {
      a.db.run("UPDATE conversations SET last_at=?, turns=turns+1, title=CASE WHEN title='' THEN ? ELSE title END WHERE id=?", nowIso(), text.slice(0, 80), conversationId);
    }
    if (opts.nudgeId) a.reminders.resolve(opts.nudgeId, "done");
    a.events.emit("usage", a.spending.thisMonth());
    return { conversationId, reply, saved, ...(warning ? { warning } : {}) };
  }

  /** Summarize closed conversations into episode memories (runs in nightly upkeep). */
  async summarizeClosed(limit = 5): Promise<number> {
    const a = this.app;
    const key = await a.secrets.get("openrouter_api_key");
    if (!key) return 0;
    const llm: OpenRouter = a.llmFactory(key);
    let n = 0;
    for (const c of a.db.all("SELECT * FROM conversations WHERE closed=1 AND summarized=0 ORDER BY id LIMIT ?", limit)) {
      const lines = a.db.all("SELECT role, display_text FROM messages WHERE conversation_id=? AND display_text<>'' ORDER BY id", c.id)
        .map((r) => `${r.role === "user" ? "User" : "Assistant"}: ${r.display_text}`).join("\n");
      if (lines.length < 40) {
        a.db.run("UPDATE conversations SET summarized=1 WHERE id=?", c.id);
        continue;
      }
      try {
        a.spending.check();
        const res = await llm.complete({
          model: a.settings.get().models.memory,
          maxTokens: 400,
          messages: [
            { role: "system", content: "Summarize this conversation in 2-4 sentences for the assistant's long-term memory: what was discussed, decided, and still open. Plain text, no preamble." },
            { role: "user", content: lines.slice(-20_000) },
          ],
        });
        a.spending.record(res.model, "memory", res.usage);
        const summary = (res.message.content ?? "").trim();
        if (summary) a.memory.save({ content: summary, subject: "conversation", kind: "episode", importance: 0.4, source: `conversation:${c.id}` });
        a.db.run("UPDATE conversations SET summarized=1 WHERE id=?", c.id);
        n++;
      } catch {
        break; // try again next night
      }
    }
    return n;
  }
}
