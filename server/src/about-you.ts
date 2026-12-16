// "Get to know me": the onboarding interview that fills memory with a picture of the user and their
// family. Most sections are a conversation in chat (the about-you skill asks the questions and saves
// answers with save_memory). Money and Health are forms on this computer instead: their answers are
// saved straight to the database as private memories and never pass through the AI while you give
// them. Health is optional and off until turned on. Every six months a reminder asks what changed.
// Keep the chat sections in step with skills/about-you/reference/questions.md.
import type { Db } from "./db.ts";
import type { MemoryStore } from "./memory.ts";

export type FormQuestion = { id: string; label: string; question: string; hint: string };
export type SectionDef = {
  id: string;
  title: string;
  blurb: string;
  /** chat: a conversation with the assistant. form: answered on this computer, saved as private memories. */
  mode: "chat" | "form";
  optional?: boolean;
  /** Memory subject for form answers. */
  subject?: string;
  questions?: FormQuestion[];
};

export const SECTIONS: SectionDef[] = [
  { id: "you", title: "You", mode: "chat", blurb: "The basics, your routines, and how you like the assistant to talk to you." },
  { id: "family", title: "Family", mode: "chat", blurb: "Everyone at home: what they're into, school and activities, what they're like." },
  { id: "work", title: "Work", mode: "chat", blurb: "Your job, your experience and skills, your schedule, and where you want to go next." },
  { id: "hobbies", title: "Hobbies and interests", mode: "chat", blurb: "What you do for fun, alone and as a family." },
  { id: "goals", title: "Goals", mode: "chat", blurb: "What you're working toward this year and further out, and how to help." },
  { id: "home", title: "Home and car", mode: "chat", blurb: "The house, the cars, and the upkeep that's easy to forget." },
  {
    id: "money", title: "Money", mode: "form", subject: "money",
    blurb: "Bills, budget and savings goals. Answered here on this computer and kept private. Never type account or card numbers.",
    questions: [
      { id: "income", label: "How money comes in", question: "How does money come in, and how often are you paid?", hint: "e.g. Paid every other Friday; extra from a side business in the summer" },
      { id: "bills", label: "Regular bills", question: "Regular bills and about when they're due?", hint: "e.g. Mortgage on the 1st, electric around the 20th, car insurance every 6 months" },
      { id: "budget", label: "Budget", question: "Do you keep a budget? Any monthly targets?", hint: "e.g. Groceries about $800 a month; eating out $200" },
      { id: "savings", label: "Savings goals", question: "What are you saving for?", hint: "e.g. Emergency fund, a summer trip, the kids' college" },
      { id: "debts", label: "Paying down", question: "Anything you're paying down?", hint: "e.g. Car loan until 2028" },
      { id: "upcoming", label: "Big costs coming up", question: "Big purchases or costs in the next year?", hint: "e.g. New roof in the spring, braces for one of the kids" },
      { id: "help", label: "How to help with money", question: "How should the assistant help with money?", hint: "e.g. Remind me before bills are due; ask before suggesting anything over $100" },
    ],
  },
  {
    id: "health", title: "Health", mode: "form", subject: "health", optional: true,
    blurb: "Optional. Things worth keeping in mind or being reminded about. Answered here on this computer and kept private.",
    questions: [
      { id: "remember", label: "Worth keeping in mind", question: "Anything about anyone's health the assistant should keep in mind?", hint: "e.g. Food allergies, a bad knee, migraines" },
      { id: "routines", label: "Medicine and routines", question: "Medicines or routines you'd like reminders for?", hint: "e.g. Allergy medicine in the spring" },
      { id: "checkups", label: "Checkups", question: "Regular checkups (physicals, dentist, eye doctor) and about when they're due?", hint: "e.g. Kids' dentist every 6 months, in March and September" },
      { id: "fitness", label: "Fitness goals", question: "Any fitness or health goals?", hint: "e.g. Walk 3 times a week" },
    ],
  },
];

export type SectionStatus = "todo" | "done" | "skipped";
type Stored = {
  sections: Record<string, { status: SectionStatus; at: string }>;
  memoryIds: Record<string, number>; // "money.bills" -> memory id
  healthOn: boolean;
  hidden: boolean;
};
const KEY = "aboutYou";
const CHECK_IN_DAYS = 182;

export type SectionView = SectionDef & { status: SectionStatus; at: string | null; answers?: Record<string, string>; enabled: boolean };
export type AboutYouView = { sections: SectionView[]; done: number; total: number; healthOn: boolean; hidden: boolean; complete: boolean; lastUpdated: string | null };

const prefix = (s: SectionDef, q: FormQuestion) => `${s.title}, ${q.label.toLowerCase()}:`;

export class AboutYou {
  private db: Db;
  private memory: MemoryStore;
  constructor(db: Db, memory: MemoryStore) {
    this.db = db;
    this.memory = memory;
  }
  private stored(): Stored {
    return { sections: {}, memoryIds: {}, healthOn: false, hidden: false, ...this.db.getKv<Partial<Stored>>(KEY, {}) };
  }
  private save(s: Stored): void {
    this.db.setKv(KEY, s);
  }
  private section(id: string): SectionDef {
    const s = SECTIONS.find((x) => x.id === id);
    if (!s) throw new Error(`No interview section called "${id}". Sections: ${SECTIONS.map((x) => x.id).join(", ")}`);
    return s;
  }

  get(): AboutYouView {
    const st = this.stored();
    const sections = SECTIONS.map((s): SectionView => {
      const rec = st.sections[s.id];
      const enabled = !s.optional || st.healthOn;
      const view: SectionView = { ...s, status: rec?.status ?? "todo", at: rec?.at ?? null, enabled };
      if (s.mode === "form") view.answers = this.answers(s, st);
      return view;
    });
    const counted = sections.filter((s) => s.enabled);
    const done = counted.filter((s) => s.status !== "todo").length;
    const times = Object.values(st.sections).map((r) => r.at).sort();
    return { sections, done, total: counted.length, healthOn: st.healthOn, hidden: st.hidden, complete: done === counted.length, lastUpdated: times.at(-1) ?? null };
  }

  private answers(s: SectionDef, st: Stored): Record<string, string> {
    const out: Record<string, string> = {};
    for (const q of s.questions ?? []) {
      const id = st.memoryIds[`${s.id}.${q.id}`];
      const m = id ? this.memory.get(id) : undefined;
      if (m && m.content.startsWith(prefix(s, q))) out[q.id] = m.content.slice(prefix(s, q).length).trim();
    }
    return out;
  }

  /** Marks a section done or skipped (or back to to-do). */
  mark(id: string, status: SectionStatus, now = new Date()): AboutYouView {
    this.section(id);
    const st = this.stored();
    if (status === "todo") delete st.sections[id];
    else st.sections[id] = { status, at: now.toISOString() };
    this.save(st);
    return this.get();
  }

  /** Saves a form section's answers as private memories (empty text deletes one) and marks it done. */
  saveForm(id: string, answers: Record<string, unknown>, now = new Date()): AboutYouView {
    const s = this.section(id);
    if (s.mode !== "form") throw new Error(`${s.title} is answered in chat, not with a form.`);
    const st = this.stored();
    for (const [qid, raw] of Object.entries(answers ?? {})) {
      const q = s.questions!.find((x) => x.id === qid);
      if (!q) throw new Error(`Unknown question: ${qid}`);
      const key = `${s.id}.${q.id}`;
      const text = String(raw ?? "").trim();
      const existing = st.memoryIds[key] ? this.memory.get(st.memoryIds[key]) : undefined;
      if (!text) {
        if (existing) this.memory.delete(existing.id);
        delete st.memoryIds[key];
        continue;
      }
      const content = `${prefix(s, q)} ${text}`;
      if (existing) this.memory.update(existing.id, { content, private: true });
      else st.memoryIds[key] = this.memory.save({ content, subject: s.subject!, kind: "fact", importance: 0.7, source: "about-you", private: true }).memory.id;
    }
    const anyAnswer = Object.keys(st.memoryIds).some((k) => k.startsWith(`${s.id}.`));
    if (anyAnswer) st.sections[id] = { status: "done", at: now.toISOString() };
    this.save(st);
    return this.get();
  }

  setHealth(on: boolean): AboutYouView {
    const st = this.stored();
    st.healthOn = on;
    this.save(st);
    return this.get();
  }

  /** Hides the "Get to know me" card on the Today tab (the Memory tab always shows it). */
  setHidden(hidden: boolean): AboutYouView {
    const st = this.stored();
    st.hidden = hidden;
    this.save(st);
    return this.get();
  }

  /** When the six-month "anything changed?" check-in is due, if it is. */
  checkInDue(now = new Date()): { key: string; since: string } | null {
    const v = this.get();
    if (!v.lastUpdated || v.done === 0) return null;
    const days = (now.getTime() - Date.parse(v.lastUpdated)) / 86_400_000;
    if (days < CHECK_IN_DAYS) return null;
    return { key: `about-you-checkin:${v.lastUpdated.slice(0, 10)}`, since: v.lastUpdated };
  }

  /** Text for the model: which sections are done, so it knows what's left to ask. */
  promptSummary(): string {
    const v = this.get();
    return v.sections.filter((s) => s.enabled)
      .map((s) => `- ${s.id} (${s.title}): ${s.status}${s.mode === "form" ? " (a private form on the Memory tab, not asked in chat)" : ""}`).join("\n");
  }
}
