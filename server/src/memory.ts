// Long-term memory: facts, preferences, episodes. Ranked full-text recall (FTS5 bm25) blended with
// importance and recency, so only the few relevant memories go into each request.
import type { Db, Row } from "./db.ts";
import { nowIso } from "./db.ts";

export type Memory = {
  id: number; kind: string; subject: string; content: string; importance: number; pinned: boolean;
  source: string; createdAt: string; updatedAt: string; useCount: number; spaceId: number | null;
};

const STOP = new Set("a an and are as at be but by can do for from has have how i i'm in is it its me my of on or our so that the their them there they this to up us was we what when where which who will with you your".split(" "));

const toMemory = (r: Row): Memory => ({
  id: r.id, kind: r.kind, subject: r.subject, content: r.content, importance: r.importance, pinned: !!r.pinned,
  source: r.source, createdAt: r.created_at, updatedAt: r.updated_at, useCount: r.use_count, spaceId: r.space_id ?? null,
});

/** Turn free text into a safe FTS5 OR-query of prefix terms. */
export function ftsQuery(text: string): string {
  const terms = [...new Set((text.toLowerCase().match(/[a-z0-9']+/g) ?? []).map((t) => t.replace(/'/g, "")).filter((t) => t.length > 1 && !STOP.has(t)))];
  return terms.slice(0, 24).map((t) => `"${t}"*`).join(" OR ");
}

export class MemoryStore {
  private listeners: ((e: { action: string; memory: Memory }) => void)[] = [];
  private db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  onChange(fn: (e: { action: string; memory: Memory }) => void): void {
    this.listeners.push(fn);
  }
  private emit(action: string, memory: Memory, conversationId?: number): void {
    this.db.run("INSERT INTO memory_log(memory_id, action, detail, conversation_id, at) VALUES(?,?,?,?,?)",
      memory.id, action, memory.content, conversationId ?? null, nowIso());
    for (const l of this.listeners) l({ action, memory });
  }

  get(id: number): Memory | undefined {
    const r = this.db.get("SELECT * FROM memories WHERE id=?", id);
    return r ? toMemory(r) : undefined;
  }

  /**
   * Save a memory. If a very similar one exists for the same subject, update it instead of
   * duplicating (the nightly upkeep merges anything this misses).
   */
  save(input: { content: string; subject?: string; kind?: string; importance?: number; pinned?: boolean; source?: string; spaceId?: number | null }, conversationId?: number): { memory: Memory; action: "saved" | "updated" } {
    const content = input.content.trim();
    if (!content) throw new Error("empty memory");
    const subject = (input.subject ?? "").trim();
    const dup = this.findDuplicate(content, subject);
    const now = nowIso();
    if (dup) {
      this.db.run("UPDATE memories SET content=?, importance=MAX(importance, ?), updated_at=?, archived=0 WHERE id=?",
        content, input.importance ?? dup.importance, now, dup.id);
      const m = this.get(dup.id)!;
      this.emit("updated", m, conversationId);
      return { memory: m, action: "updated" };
    }
    const id = this.db.run(
      "INSERT INTO memories(kind, subject, content, importance, pinned, source, created_at, updated_at, space_id) VALUES(?,?,?,?,?,?,?,?,?)",
      input.kind ?? "fact", subject, content, clamp(input.importance ?? 0.5), input.pinned ? 1 : 0, input.source ?? "chat", now, now, input.spaceId ?? null,
    ).lastId;
    const m = this.get(id)!;
    this.emit("saved", m, conversationId);
    return { memory: m, action: "saved" };
  }

  update(id: number, patch: Partial<Pick<Memory, "content" | "subject" | "kind" | "importance" | "pinned" | "spaceId">>): Memory {
    const cur = this.get(id);
    if (!cur) throw new Error(`no memory ${id}`);
    const next = { ...cur, ...patch };
    this.db.run("UPDATE memories SET content=?, subject=?, kind=?, importance=?, pinned=?, space_id=?, updated_at=? WHERE id=?",
      next.content, next.subject, next.kind, clamp(next.importance), next.pinned ? 1 : 0, next.spaceId ?? null, nowIso(), id);
    const m = this.get(id)!;
    this.emit("updated", m);
    return m;
  }

  delete(id: number): Memory | undefined {
    const m = this.get(id);
    if (!m) return undefined;
    this.db.run("DELETE FROM memories WHERE id=?", id);
    this.emit("deleted", m);
    return m;
  }

  private findDuplicate(content: string, subject: string): Memory | undefined {
    const q = ftsQuery(content);
    if (!q) return undefined;
    const words = new Set(content.toLowerCase().match(/[a-z0-9]+/g) ?? []);
    for (const r of this.db.all(
      `SELECT m.* FROM memories_fts f JOIN memories m ON m.id=f.rowid
       WHERE memories_fts MATCH ? AND m.archived=0 AND m.subject=? ORDER BY bm25(memories_fts) LIMIT 5`, q, subject)) {
      const other = new Set(String(r.content).toLowerCase().match(/[a-z0-9]+/g) ?? []);
      const inter = [...words].filter((w) => other.has(w)).length;
      const jaccard = inter / (words.size + other.size - inter || 1);
      if (jaccard >= 0.8) return toMemory(r);
    }
    return undefined;
  }

  /** Relevant memories for a request: pinned ones plus the best FTS matches, re-ranked. */
  recall(text: string, limit = 8): Memory[] {
    const pinned = this.db.all("SELECT * FROM memories WHERE pinned=1 AND archived=0 ORDER BY importance DESC LIMIT 20").map(toMemory);
    const q = ftsQuery(text);
    let hits: Memory[] = [];
    if (q) {
      const rows = this.db.all(
        `SELECT m.*, bm25(memories_fts, 2.0, 1.0) AS rank FROM memories_fts f JOIN memories m ON m.id=f.rowid
         WHERE memories_fts MATCH ? AND m.archived=0 AND m.pinned=0 ORDER BY rank LIMIT 40`, q);
      const now = Date.now();
      hits = rows
        .map((r) => {
          const ageDays = (now - Date.parse(r.updated_at)) / 86_400_000;
          const relevance = -Number(r.rank); // bm25: more negative is better
          const score = relevance * (0.6 + 0.8 * r.importance) * (1 / (1 + ageDays / 180));
          return { m: toMemory(r), score };
        })
        .sort((a, b) => b.score - a.score)
        .slice(0, limit)
        .map((x) => x.m);
    }
    if (hits.length) {
      const ids = hits.map((m) => m.id);
      this.db.run(`UPDATE memories SET use_count=use_count+1, last_used_at=? WHERE id IN (${ids.map(() => "?").join(",")})`, nowIso(), ...ids);
    }
    return [...pinned, ...hits];
  }

  search(text: string, limit = 50): Memory[] {
    const q = ftsQuery(text);
    if (!q) return this.list({ limit });
    return this.db.all(
      `SELECT m.* FROM memories_fts f JOIN memories m ON m.id=f.rowid WHERE memories_fts MATCH ? AND m.archived=0
       ORDER BY bm25(memories_fts) LIMIT ?`, q, limit).map(toMemory);
  }

  list(opts: { subject?: string; kind?: string; limit?: number; spaceId?: number } = {}): Memory[] {
    const where = ["archived=0"];
    const params: any[] = [];
    if (opts.spaceId !== undefined) { where.push("space_id=?"); params.push(opts.spaceId); }
    if (opts.subject) { where.push("subject=?"); params.push(opts.subject); }
    if (opts.kind) { where.push("kind=?"); params.push(opts.kind); }
    return this.db.all(`SELECT * FROM memories WHERE ${where.join(" AND ")} ORDER BY pinned DESC, updated_at DESC LIMIT ?`, ...params, opts.limit ?? 500).map(toMemory);
  }

  log(limit = 100): Row[] {
    return this.db.all("SELECT * FROM memory_log ORDER BY id DESC LIMIT ?", limit);
  }

  /** Nightly decay: archive old, unimportant, never-used memories. Nothing is deleted. */
  decay(olderThanDays = 365): number {
    const cutoff = new Date(Date.now() - olderThanDays * 86_400_000).toISOString();
    return this.db.run("UPDATE memories SET archived=1 WHERE archived=0 AND pinned=0 AND importance<0.3 AND use_count=0 AND updated_at<?", cutoff).changes;
  }
}

const clamp = (n: number) => Math.max(0, Math.min(1, n));
