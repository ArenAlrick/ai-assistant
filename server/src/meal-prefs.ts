// Food preferences for meal planning: the interview's answers and the regular nights
// ("Sunday: Pizza"). Each answer is also a memory (subject "meals" or "kids meals"), so chat recalls
// it and the Memory tab shows it; the Meals tab's Food preferences panel edits the same memories.
// Keep the questions in step with skills/meal-planning/reference/interview.md.
import type { Db } from "./db.ts";
import type { MemoryStore } from "./memory.ts";
import type { Audience } from "./meals.ts";

export type Question = { id: string; group: "Household" | "Adults" | "Kids"; label: string; question: string; hint: string };

export const QUESTIONS: Question[] = [
  { id: "who", group: "Household", label: "Who eats at home", question: "Who eats dinner at home on weeknights? Any nights you're regularly out?", hint: "e.g. All four of us most nights; out on Fridays" },
  { id: "time", group: "Household", label: "Cooking time", question: "Who cooks, and how much time is there on weeknights versus weekends?", hint: "e.g. 30 minutes on weeknights, more on weekends" },
  { id: "avoid", group: "Household", label: "Allergies and foods to avoid", question: "Any allergies, intolerances, or foods anyone avoids?", hint: "e.g. None" },
  { id: "budget", group: "Household", label: "Weekly budget", question: "A rough weekly grocery budget, if you want one?", hint: "Leave empty for no budget" },
  { id: "proteins", group: "Adults", label: "Favorite proteins", question: "Your favorite proteins and how often (chicken, fish, beef, pork, vegetarian nights)?", hint: "e.g. Mostly chicken, salmon once a week, ground beef" },
  { id: "cuisines", group: "Adults", label: "Cuisines and flavors", question: "Favorite cuisines or flavors (Mexican, Italian, Asian, BBQ, Mediterranean...)?", hint: "" },
  { id: "dislikes", group: "Adults", label: "Dislikes", question: "Dislikes, or textures to avoid?", hint: "" },
  { id: "goals", group: "Adults", label: "Healthy goals", question: "Any healthy goals (more vegetables, lower carb, high protein)?", hint: "" },
  { id: "sides", group: "Adults", label: "Favorite sides", question: "Rice, pasta, potatoes, bread: which sides do you like most?", hint: "e.g. Rice and roasted vegetables" },
  { id: "kidsSafe", group: "Kids", label: "Kids' safe favorites", question: "The kids' reliable favorites (the \"safe\" meals)?", hint: "e.g. Nuggets, pizza, mac and cheese" },
  { id: "kidsRefused", group: "Kids", label: "Foods they've refused", question: "Foods the kids have refused before?", hint: "" },
  { id: "kidsNew", group: "Kids", label: "How they take new foods", question: "How do they react to new foods: will they try one bite, or does it need to be hidden?", hint: "" },
  { id: "kidsCurious", group: "Kids", label: "Foods they're curious about", question: "Any foods they've been curious about (at school, at a friend's)?", hint: "" },
  { id: "kidsDips", group: "Kids", label: "Dips and sauces", question: "Dips or sauces they love (ketchup, ranch, honey mustard)? These help bridge new foods.", hint: "" },
];

export type RegularNight = { day: number; meal: string; who: "everyone" | Audience };
/** A food note saved some other way (usually the chat's own interview) that isn't tied to a question. */
export type ChatNote = { id: number; subject: string; content: string };
export type Preferences = { questions: Question[]; answers: Record<string, string>; regular: RegularNight[]; fromChat: ChatNote[]; started: boolean };

const KEY = "meals:preferences";
type Stored = { memoryIds: Record<string, number>; regular: RegularNight[]; started?: boolean };
export const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

export class MealPreferences {
  private db: Db;
  private memory: MemoryStore;
  constructor(db: Db, memory: MemoryStore) {
    this.db = db;
    this.memory = memory;
  }
  private stored(): Stored {
    return this.db.getKv<Stored>(KEY, { memoryIds: {}, regular: [] });
  }

  get(): Preferences {
    const s = this.stored();
    const answers: Record<string, string> = {};
    for (const q of QUESTIONS) {
      const id = s.memoryIds[q.id];
      const m = id ? this.memory.get(id) : undefined;
      if (m && m.content.startsWith(prefix(q))) answers[q.id] = m.content.slice(prefix(q).length).trim();
    }
    // Food notes saved from chat count too, so the Meals tab doesn't ask for an interview already done
    // there. Notes the Meals tab writes itself (new-food feedback, source "meals") are left out.
    const linked = new Set(Object.values(s.memoryIds));
    const fromChat = [...this.memory.list({ subject: "meals", limit: 50 }), ...this.memory.list({ subject: "kids meals", limit: 50 })]
      .filter((m) => !linked.has(m.id) && m.source !== "meals")
      .map((m) => ({ id: m.id, subject: m.subject, content: m.content }));
    const started = !!s.started || Object.keys(answers).length > 0 || fromChat.length > 0;
    return { questions: QUESTIONS, answers, regular: s.regular, fromChat, started };
  }

  /** Saves answers (empty text deletes one) and, when given, the regular nights. */
  update(patch: { answers?: Record<string, string>; regular?: RegularNight[]; started?: boolean }): Preferences {
    const s = this.stored();
    for (const [id, raw] of Object.entries(patch.answers ?? {})) {
      const q = QUESTIONS.find((x) => x.id === id);
      if (!q) throw new Error(`Unknown question: ${id}`);
      const text = String(raw ?? "").trim();
      const existing = s.memoryIds[id] ? this.memory.get(s.memoryIds[id]) : undefined;
      if (!text) {
        if (existing) this.memory.delete(existing.id);
        delete s.memoryIds[id];
        continue;
      }
      const content = `${prefix(q)} ${text}`;
      if (existing) this.memory.update(existing.id, { content });
      else {
        const subject = q.group === "Kids" ? "kids meals" : "meals";
        s.memoryIds[id] = this.memory.save({ content, subject, kind: "preference", importance: id === "avoid" ? 0.9 : 0.7, source: "meals" }).memory.id;
      }
    }
    if (patch.regular) {
      s.regular = patch.regular
        .map((r) => ({ day: Number(r.day), meal: String(r.meal ?? "").trim(), who: (["everyone", "adults", "kids"].includes(r.who) ? r.who : "everyone") as RegularNight["who"] }))
        .filter((r) => r.meal && r.day >= 0 && r.day <= 6);
    }
    if (patch.started) s.started = true;
    this.db.setKv(KEY, s);
    return this.get();
  }

  /** The preferences as plain text for the planning model. */
  summary(): string {
    const p = this.get();
    const lines = QUESTIONS.filter((q) => p.answers[q.id]).map((q) => `- ${q.group}: ${q.label}: ${p.answers[q.id]}`);
    return lines.join("\n");
  }
}

const prefix = (q: Question) => `Food preferences, ${q.label.toLowerCase()}:`;
