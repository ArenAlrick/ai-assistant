// Lists (the grocery list first). Skylight sync (skylight.ts) reads the `dirty` flags and
// tombstones left here to know what to push.
import type { Db, Row } from "./db.ts";
import { nowIso } from "./db.ts";

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ").replace(/(es|s)$/, "");

export class Lists {
  private listeners: ((list: string) => void)[] = [];
  private db: Db;
  constructor(db: Db) {
    this.db = db;
  }

  onChange(fn: (list: string) => void): void {
    this.listeners.push(fn);
  }
  private changed(list: string): void {
    for (const l of this.listeners) l(list);
  }

  listId(name: string): number {
    const n = name.trim().toLowerCase();
    const r = this.db.get("SELECT id FROM lists WHERE name=?", n);
    return r ? (r.id as number) : this.db.run("INSERT INTO lists(name) VALUES(?)", n).lastId;
  }
  names(): string[] {
    return this.db.all("SELECT name FROM lists ORDER BY id").map((r) => r.name as string);
  }
  items(name: string, includeDone = false): Row[] {
    return this.db.all(
      `SELECT id, text, done, added_by, external_id, added_at, done_at FROM list_items
       WHERE list_id=? ${includeDone ? "" : "AND done=0"} ORDER BY done, id`,
      this.listId(name),
    );
  }
  /** Adds items, skipping ones already on the list (case- and plural-insensitive). Returns what was added. */
  add(name: string, texts: string[], addedBy = "chat"): string[] {
    const id = this.listId(name);
    const existing = new Set(this.items(name).map((r) => norm(r.text)));
    const added: string[] = [];
    for (const raw of texts) {
      const text = raw.trim();
      if (!text || existing.has(norm(text))) continue;
      this.db.run("INSERT INTO list_items(list_id, text, added_by, added_at) VALUES(?,?,?,?)", id, text, addedBy, nowIso());
      existing.add(norm(text));
      added.push(text);
    }
    if (added.length) this.changed(name);
    return added;
  }
  /** Marks items done by id or by matching text. Returns what was checked off. */
  check(name: string, refs: (number | string)[], done = true): string[] {
    const items = this.items(name, true);
    const hit: string[] = [];
    for (const ref of refs) {
      const item = typeof ref === "number" ? items.find((i) => i.id === ref) : items.find((i) => norm(i.text) === norm(ref) || norm(i.text).includes(norm(ref)));
      if (!item) continue;
      this.db.run("UPDATE list_items SET done=?, done_at=?, dirty=? WHERE id=?", done ? 1 : 0, done ? nowIso() : null, item.external_id ? 1 : 0, item.id);
      hit.push(item.text);
    }
    if (hit.length) this.changed(name);
    return hit;
  }
  remove(name: string, refs: (number | string)[]): string[] {
    const items = this.items(name, true);
    const hit: string[] = [];
    for (const ref of refs) {
      const item = typeof ref === "number" ? items.find((i) => i.id === ref) : items.find((i) => norm(i.text) === norm(ref));
      if (!item) continue;
      this.tombstone(item);
      this.db.run("DELETE FROM list_items WHERE id=?", item.id);
      hit.push(item.text);
    }
    if (hit.length) this.changed(name);
    return hit;
  }
  clearDone(name: string): number {
    for (const item of this.items(name, true).filter((i) => i.done)) this.tombstone(item);
    const n = this.db.run("DELETE FROM list_items WHERE list_id=? AND done=1", this.listId(name)).changes;
    if (n) this.changed(name);
    return n;
  }
  /** Remembers a synced item's removal so the sync can remove it from Skylight too. */
  private tombstone(item: Row): void {
    if (item.external_id) this.db.run("INSERT INTO list_tombstones(list_id, external_id) SELECT list_id, external_id FROM list_items WHERE id=?", item.id);
  }
  openCount(name: string): number {
    return (this.db.get("SELECT COUNT(*) n FROM list_items WHERE list_id=? AND done=0", this.listId(name))!.n as number);
  }
}
