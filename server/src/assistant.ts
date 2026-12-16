// Chat: builds a compact context (profile, relevant memories, upcoming occasions, open reminders,
// grocery list), runs the model with tools, and stores the exchange. Conversations roll over into a
// summary after N turns or a few idle hours, so requests stay small no matter how long you use it.
import type { App } from "./app.ts";
import { nowIso } from "./db.ts";
import { LlmError, OpenRouter, type ChatMessage } from "./llm/openrouter.ts";
import { localParts, localDate } from "./time.ts";
import { runTool, TOOL_DEFS } from "./tools.ts";
import { HOME_ID } from "./spaces.ts";
import { describeRemoved, findSecrets } from "./privacy.ts";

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

  /** A space's open conversation (Home's is the main chat), rolling over when long or stale. */
  currentConversation(now = new Date(), spaceId = HOME_ID): number {
    const s = this.app.settings.get().memory;
    const cur = this.app.db.get("SELECT * FROM conversations WHERE closed=0 AND space_id=? ORDER BY id DESC LIMIT 1", spaceId);
    if (cur) {
      const idleHours = (now.getTime() - Date.parse(cur.last_at)) / 3_600_000;
      if (cur.turns < s.turnsPerConversation && idleHours < s.idleHoursBeforeSummary) return cur.id;
      this.app.db.run("UPDATE conversations SET closed=1 WHERE id=?", cur.id);
    }
    return this.app.db.run("INSERT INTO conversations(started_at, last_at, space_id) VALUES(?,?,?)", nowIso(now), nowIso(now), spaceId).lastId;
  }

  history(conversationId: number): { role: string; text: string; meta: any; at: string }[] {
    return this.app.db.all("SELECT role, display_text, meta, created_at FROM messages WHERE conversation_id=? AND display_text<>'' ORDER BY id", conversationId)
      .map((r) => ({ role: r.role, text: r.display_text, meta: JSON.parse(r.meta), at: r.created_at }));
  }

  private store(conversationId: number, msg: ChatMessage, displayText = "", meta: object = {}): void {
    this.app.db.run("INSERT INTO messages(conversation_id, role, payload, display_text, meta, created_at) VALUES(?,?,?,?,?,?)",
      conversationId, msg.role, JSON.stringify(msg), displayText, JSON.stringify(meta), nowIso());
  }

  /** What the assistant knows about spaces: everything in the current one, a summary of the rest. */
  private spacesPrompt(spaceId: number, userText: string): string {
    const a = this.app;
    const groups = a.listsBySpace();
    const items = (key: string) => a.lists.items(key).map((i) => i.text).join(", ") || "(empty)";
    const here = a.spaces.get(spaceId) ?? a.homeSpace();
    const others = groups.filter((g) => g.space.id !== here.id && g.space.id !== HOME_ID);
    const summary = others.map((g) => `- ${g.space.name} (space "${g.space.slug}"${g.space.date ? `, ${g.space.date}` : ""})${g.space.description ? `: ${g.space.description}` : ""}\n` +
      (g.lists.length ? g.lists.map((l) => `  - list "${l.key}" ${l.title}: ${items(l.key)}`).join("\n") : "  - (no lists yet)")).join("\n");
    if (here.id === HOME_ID) {
      const homeLists = (groups.find((g) => g.space.id === HOME_ID)?.lists ?? []).filter((l) => l.key !== "grocery").map((l) => `- list "${l.key}" ${l.title}: ${items(l.key)}`).join("\n");
      return [
        `## Spaces`,
        `This is the main chat (the Home space). Other spaces are project-like areas with their own lists and notes.`,
        `- The Home "grocery" list is only for the weekly grocery shop. When something clearly belongs to a space (for example champagne "for New Year's Eve" when a New Year's Eve space exists), put it on that space's list instead and say which list you used. Ask only when you're unsure.`,
        `- If the user is planning something with its own date or project and no space exists for it, offer to create one (create_space), then a list in it (create_list).`,
        `- To fix an item on the wrong list, use move_list_items.`,
        ``,
        `Home lists:`,
        homeLists || "(none)",
        ``,
        `Other spaces:`,
        summary || "(none yet)",
      ].join("\n");
    }
    const mine = (groups.find((g) => g.space.id === here.id)?.lists ?? []).map((l) => `- list "${l.key}" ${l.title}: ${items(l.key)}`).join("\n");
    const notes = a.memory.forModel(a.memory.list({ spaceId: here.id, limit: 40 }), userText).map((m) => `- #${m.id} ${m.content}`).join("\n");
    return [
      `## You're chatting inside the space "${here.name}"`,
      `${here.date ? `Date: ${here.date}. ` : ""}${here.description}`,
      `- Things mentioned here go on this space's lists, not the weekly groceries. If the space has no fitting list yet, create one with create_list (for example "Shopping" for things to buy, "To do" for tasks).`,
      `- save_memory here saves a note in this space (shown on its Notes tab). Set general=true only for facts about life in general.`,
      ``,
      `This space's lists:`,
      mine || "(none yet)",
      ``,
      `This space's notes:`,
      notes || "(none yet)",
      ``,
      `Other spaces (for reference):`,
      summary || "(none)",
    ].join("\n");
  }

  systemPrompt(userText: string, spaceId = HOME_ID): string {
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
      `- Some memories are private (money, health, or marked by ${userName}). They only appear below when the message is about them. Use them to answer, but never copy them into lists, notes in spaces, emails or anything sent to Skylight, and don't bring them up unprompted.`,
      `- Text like "[removed card number]" means a secret was taken out on this computer before the message reached you. Don't ask for it again.`,
      ``,
      `## Getting to know ${userName}`,
      `The "Get to know me" interview (skill about-you) fills memory with a picture of ${userName} and their family. Sections:`,
      a.aboutYou.promptSummary(),
      `When ${userName} asks to do a section, read the about-you skill and follow it. Money and Health are private forms on the Memory tab: never ask those questions in chat; point there instead.`,
      ``,
      `## Skills`,
      `Before planning meals, managing the grocery list, planning an occasion, changing settings, explaining the app, creating a skill, or handing off coding work, call read_skill for the matching skill and follow it.`,
      a.skills.index(),
      ``,
      `## Right now`,
      `It is ${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][p.weekday]} ${p.y}-${String(p.m).padStart(2, "0")}-${String(p.d).padStart(2, "0")} ${String(p.hour).padStart(2, "0")}:${String(p.minute).padStart(2, "0")} (${tz}).`,
      ``,
      `## Family`,
      people || "(none saved yet: ask about family when it comes up)",
      ``,
      `## Upcoming occasions (next 90 days)`,
      a.occasions.summaryForPrompt(today, 90, (o) => a.planPromptExtra(o)) || "(none)",
      ``,
      `## Your open reminders (resolve them with resolve_reminder once answered)`,
      nudges || "(none)",
      ``,
      `## Weekly grocery list (Home)`,
      grocery || "(empty)",
      ``,
      this.spacesPrompt(spaceId, userText),
      ``,
      `## Relevant memories`,
      memories || "(none yet)",
    ].join("\n");
  }

  /** One user turn. Turns are serialized so two windows can't interleave a conversation. */
  chat(text: string, opts: { nudgeId?: number; spaceId?: number } = {}): Promise<ChatResult> {
    const run = this.busy.then(() => this.turn(text, opts));
    this.busy = run.catch(() => {});
    return run;
  }

  private async turn(text: string, opts: { nudgeId?: number; spaceId?: number }): Promise<ChatResult> {
    const a = this.app;
    const spaceId = opts.spaceId ?? HOME_ID;
    const conversationId = this.currentConversation(new Date(), spaceId);
    const saved: ChatResult["saved"] = [];
    const key = await a.secrets.get("openrouter_api_key");
    const userMsg: ChatMessage = { role: "user", content: opts.nudgeId ? `(Replying to your reminder #${opts.nudgeId}) ${text}` : text };
    // The privacy guard takes secrets out of every request; say so, so it isn't a surprise.
    const secrets = a.settings.get().privacy.blockSecrets ? [...new Set(findSecrets(text).map((h) => h.label))] : [];
    const secretNote = secrets.length ? `I took ${describeRemoved(secrets)} out of your message before it went to the AI. It's only in your chat history on this computer.` : null;

    if (!key) {
      this.store(conversationId, userMsg, text);
      const reply = "I can't think yet: connect OpenRouter in Settings > Connectors and I'll be ready. (Your message is saved.)";
      this.store(conversationId, { role: "assistant", content: reply }, reply, { system: true });
      return { conversationId, reply, saved, error: "no_key" };
    }
    let warning: string | null = secretNote;
    try {
      const spend = a.spending.check();
      if (spend) warning = warning ? `${warning} ${spend}` : spend;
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
        const res = await llm.complete({ model, messages: [{ role: "system", content: this.systemPrompt(text, spaceId) }, ...prior, ...turnMsgs], tools: TOOL_DEFS });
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
          const out = await runTool(call.function.name, call.function.arguments, { app: a, conversationId, saved, spaceId, userText: text });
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
            { role: "system", content: "Summarize this conversation in 2-4 sentences for the assistant's long-term memory: what was discussed, decided, and still open. Leave out money amounts, account details and health details: just say the topic came up. Plain text, no preamble." },
            { role: "user", content: lines.slice(-20_000) },
          ],
        });
        a.spending.record(res.model, "memory", res.usage);
        const summary = (res.message.content ?? "").trim();
        if (summary) a.memory.save({ content: summary, subject: "conversation", kind: "episode", importance: 0.4, source: `conversation:${c.id}`, spaceId: c.space_id === HOME_ID ? null : c.space_id });
        a.db.run("UPDATE conversations SET summarized=1 WHERE id=?", c.id);
        n++;
      } catch {
        break; // try again next night
      }
    }
    return n;
  }
}
