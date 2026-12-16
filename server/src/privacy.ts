// Privacy rules for what leaves this computer. The database stays on the computer; the AI model
// (through OpenRouter) is where personal details would otherwise go. Three protections live here:
// - findSecrets/scrubSecrets: passwords, Social Security, card and account numbers are never saved
//   to memory and are replaced with "[removed …]" before any request is sent.
// - Private memories (money, health, or anything flagged): only sent to the AI when the user's
//   message is about that topic (see shareable()).
// - topicsOf/autoPrivate: the plain word lists that decide which memories start out private.

import type { ChatMessage, CompleteOptions, Completion } from "./llm/openrouter.ts";

export type SecretHit = { kind: string; label: string; start: number; end: number };

const LABEL: Record<string, string> = {
  ssn: "Social Security number",
  card: "card number",
  account: "account number",
  password: "password",
  apikey: "API key",
};

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/** Everything in `text` that looks like a secret, in order. Only the secret part is marked, so
 *  "my PIN is 4321" keeps "my PIN is". */
export function findSecrets(text: string): SecretHit[] {
  const hits: SecretHit[] = [];
  const add = (kind: string, start: number, end: number) => {
    if (hits.some((h) => start < h.end && end > h.start)) return;
    hits.push({ kind, label: LABEL[kind], start, end });
  };
  let m: RegExpExecArray | null;
  // Values after a word that says what they are: "password is hunter2", "routing number: 072000326".
  const keyed = /\b(passwords?|passcodes?|passwd|pwd|pin|pin code)\s*(?:is|was|=|:)\s*["']?([^\s"',;]+)/gi;
  while ((m = keyed.exec(text))) add("password", m.index + m[0].length - m[2].length, m.index + m[0].length);
  const acct = /\b(?:account|acct|routing|iban|member|policy)\s*(?:number|no\.?|num|#)?\s*(?:is|:|=)?\s*([0-9][0-9 -]{4,22}[0-9])\b/gi;
  while ((m = acct.exec(text))) add("account", m.index + m[0].length - m[1].length, m.index + m[0].length);
  const ssn = /\b(?!000|666|9\d\d)\d{3}[- ](?!00)\d{2}[- ](?!0000)\d{4}\b/g;
  while ((m = ssn.exec(text))) add("ssn", m.index, m.index + m[0].length);
  // Card numbers: 13 to 19 digits (spaces or dashes allowed) that pass the card checksum and start
  // like a real card (3 to 6), so timestamps and phone numbers aren't caught.
  const card = /\b\d(?:[ -]?\d){12,18}\b/g;
  while ((m = card.exec(text))) {
    const digits = m[0].replace(/\D/g, "");
    if (/^[3-6]/.test(digits) && luhn(digits)) add("card", m.index, m.index + m[0].length);
  }
  const key = /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}\b|\bgh[pousr]_[A-Za-z0-9]{20,}\b|\bAKIA[0-9A-Z]{16}\b|\bxox[abp]-[A-Za-z0-9-]{10,}\b/g;
  while ((m = key.exec(text))) add("apikey", m.index, m.index + m[0].length);
  return hits.sort((a, b) => a.start - b.start);
}

/** `text` with every secret replaced by "[removed card number]" and so on. */
export function scrubSecrets(text: string): { text: string; removed: string[] } {
  const hits = findSecrets(text);
  if (!hits.length) return { text, removed: [] };
  let out = "";
  let at = 0;
  for (const h of hits) {
    out += text.slice(at, h.start) + `[removed ${h.label}]`;
    at = h.end;
  }
  return { text: out + text.slice(at), removed: [...new Set(hits.map((h) => h.label))] };
}

/** "a card number and a password" */
export function describeRemoved(labels: string[]): string {
  const withA = labels.map((l) => `${/^[aeiou]/i.test(l) ? "an" : "a"} ${l}`);
  return withA.length < 2 ? withA.join("") : `${withA.slice(0, -1).join(", ")} and ${withA.at(-1)}`;
}

// --- Private topics ---

/** Words that make a new memory private on their own. Kept narrow on purpose: an occasion's party
 *  budget or a food allergy isn't private, and meal planning needs them. */
const PRIVATE_WORDS: Record<string, RegExp> = {
  money: /\b(salary|salaries|income|paycheck|paychecks|payday|paid (?:every|weekly|biweekly|twice|monthly|on the)|paid \$|net worth|debts?|loans?|mortgage|savings|401\s?\(?k\)?|403\s?\(?b\)?|roth|ira|pension|retirement (?:account|fund|savings)|credit (?:score|card debt|card balance)|bank|banks|banking|invest(?:s|ed|ing|ments?)?|stocks?|crypto|taxes|tax return|bills?|wages?|makes? \$\d|earns? \$?\d)\b/i,
  health: /\b(diagnos\w*|medications?|medicines?|prescriptions?|meds|dosage|doses?|therap(?:y|ist)|counsel(?:ing|or)|psychiatr\w*|surgery|surgeries|blood pressure|diabet\w*|cholesterol|depress\w*|anxiety|adhd|autis\w*|cancer|chronic (?:pain|illness|condition)|medical condition|symptoms?|insulin|pregnan\w*|fertility|mental health|physical therapy)\b/i,
};
/** Words that mean a message is about a private topic (wider: questions about money use these). */
const TOPIC_WORDS: Record<string, RegExp> = {
  money: /\b(money|financ\w*|budget\w*|afford\w*|spend\w*|expens\w*|costs?|pay|paying|payment|cash|save money|savings?|retire\w*|bills?|salary|income|debt|loans?|mortgage|bank\w*|invest\w*|tax\w*|401\s?\(?k\)?|ira|roth|paycheck|credit|price\w*|purchase\w*|wealth|net worth|raise|bonus)\b/i,
  health: /\b(health\w*|doctor|dr\.?|dentist|appointment|physical|sick|ill|illness|medic\w*|prescri\w*|meds|pharmacy|therap\w*|counsel\w*|diagnos\w*|symptom\w*|condition|surgery|hospital|pain|blood pressure|diabet\w*|anxiety|depress\w*|mental|fitness|weight|diet)\b/i,
};
/** Memory subjects that always count as private topics. */
const PRIVATE_SUBJECTS: Record<string, RegExp> = {
  money: /^(money|finances?|financial|budget|bills|income|savings|retirement|debts?|taxes)$/i,
  health: /^(health|medical|medications?|wellness)$/i,
};

/** Private topics a piece of text is about (for a message, or a memory's subject and content). */
export function topicsOf(text: string): Set<string> {
  return new Set(Object.entries(TOPIC_WORDS).filter(([, re]) => re.test(text)).map(([t]) => t));
}

/** The private topic of a memory, if any. */
export function memoryTopics(subject: string, content: string): Set<string> {
  const out = new Set<string>();
  for (const [t, re] of Object.entries(PRIVATE_SUBJECTS)) if (re.test(subject.trim())) out.add(t);
  for (const [t, re] of Object.entries(PRIVATE_WORDS)) if (re.test(content)) out.add(t);
  return out;
}

/** Whether a new memory starts out private. Meal-planning notes never do (the planner needs them). */
export function autoPrivate(subject: string, content: string, source = ""): boolean {
  if (source === "meals" || /^(kids )?meals$/i.test(subject.trim())) return false;
  return memoryTopics(subject, content).size > 0;
}

/** Whether a private memory may go to the AI for this message: only when the message is about the
 *  same topic (money, health), or, for a memory flagged by hand, mentions what it's about. */
export function shareable(m: { private: boolean; subject: string; content: string }, messageText: string): boolean {
  if (!m.private) return true;
  const mine = memoryTopics(m.subject, m.content);
  if (mine.size) {
    const asked = topicsOf(messageText);
    return [...mine].some((t) => asked.has(t));
  }
  const words = (m.subject.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
  const text = messageText.toLowerCase();
  return words.length > 0 && words.some((w) => new RegExp(`\\b${w}`).test(text));
}

// --- Every request to the AI goes through guardLlm ---

type Completer = { complete(opts: CompleteOptions): Promise<Completion> };
export type GuardOptions = { zeroRetention: () => boolean; blockSecrets: () => boolean; onRemoved?: (labels: string[]) => void };

/** Scrubs secrets out of every message (unless `blockSecrets` is off) and asks OpenRouter for
 *  providers that keep nothing (unless `zeroRetention` is off). Changes `llm` in place. */
export function guardLlm<T extends Completer>(llm: T, o: GuardOptions): T {
  const complete = llm.complete.bind(llm);
  llm.complete = (opts: CompleteOptions) => {
    let messages = opts.messages;
    if (o.blockSecrets()) {
      const removed = new Set<string>();
      const clean = (t: string) => {
        const r = scrubSecrets(t);
        r.removed.forEach((l) => removed.add(l));
        return r.text;
      };
      messages = messages.map((m): ChatMessage => {
        if (m.role === "assistant") {
          return {
            ...m,
            content: m.content == null ? m.content : clean(m.content),
            ...(m.tool_calls ? { tool_calls: m.tool_calls.map((c) => ({ ...c, function: { ...c.function, arguments: clean(c.function.arguments) } })) } : {}),
          };
        }
        return { ...m, content: clean(m.content) } as ChatMessage;
      });
      if (removed.size) o.onRemoved?.([...removed]);
    }
    const provider = o.zeroRetention() ? { ...opts.provider, zdr: true, data_collection: "deny" as const } : opts.provider;
    return complete({ ...opts, messages, ...(provider ? { provider } : {}) });
  };
  return llm;
}

export type ModelCheck = { job: string; label: string; model: string; zdr: boolean | null };
export type PrivacyStatus = { zeroRetention: boolean; checkedAt: string | null; models: ModelCheck[]; suggestion: string | null };

/** Whether each configured model is offered by a provider that keeps nothing, and a model to
 *  switch to if one isn't: a tools-capable, paid (free ones often log) model from the same maker if
 *  possible, else the cheapest. `zdrIds` is null when the list hasn't been fetched yet. */
export function checkModels(
  jobs: { job: string; label: string; model: string }[],
  zdrIds: string[] | null,
  catalog: { id: string; tools: boolean; promptPrice: number; completionPrice: number }[],
): { models: ModelCheck[]; suggestion: string | null } {
  const zdr = zdrIds ? new Set(zdrIds) : null;
  const models = jobs.map((j) => ({ ...j, zdr: zdr ? zdr.has(j.model.replace(/:.*$/, "")) : null }));
  const bad = models.find((m) => m.zdr === false);
  if (!bad || !zdr) return { models, suggestion: null };
  const maker = bad.model.split("/")[0];
  const options = catalog
    .filter((m) => zdr.has(m.id) && m.tools && m.promptPrice + m.completionPrice > 0)
    .sort((a, b) => Number(b.id.startsWith(`${maker}/`)) - Number(a.id.startsWith(`${maker}/`)) || (a.promptPrice + a.completionPrice) - (b.promptPrice + b.completionPrice));
  return { models, suggestion: options[0]?.id ?? null };
}
