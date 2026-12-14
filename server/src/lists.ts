// Lists. Every list belongs to a space; Home's "grocery" list is the weekly one. A list is named
// by its key: "grocery" for the weekly list, "<space-slug>:<list-slug>" for the rest.
// Skylight sync (skylight.ts) reads the `dirty` flags and tombstones left here to know what to push.
import type { Db, Row } from "./db.ts";
import { nowIso } from "./db.ts";
import { HOME_ID, slugify } from "./spaces.ts";

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, " ").replace(/(es|s)$/, "");

export type ListInfo = { id: number; key: string; title: string; spaceId: number; sync: boolean; skylightListId: string | null; open: number; total: number };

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

  /** The list's row id. Only the weekly "grocery" list is created on demand. */
  listId(key: string): number {
    const k = key.trim().toLowerCase();
    const r = this.db.get("SELECT id FROM lists WHERE name=?", k);
    if (r) return r.id as number;
    if (k === "grocery") return this.db.run("INSERT INTO lists(name, title, space_id) VALUES('grocery', 'Grocery', ?)", HOME_ID).lastId;
    throw new Error(`There's no list called "${key}".`);
  }
  exists(key: string): boolean {
    return !!this.db.get("SELECT 1 FROM lists WHERE name=?", key.trim().toLowerCase());
  }
  info(key: string): ListInfo {
    return this.all({ key })[0];
  }
  /** Every list with its space and open-item count. */
  all(opts: { spaceId?: number; key?: string } = {}): ListInfo[] {
    if (opts.key) this.listId(opts.key);
    const where: string[] = [];
    const params: any[] = [];
    if (opts.spaceId !== undefined) { where.push("l.space_id=?"); params.push(opts.spaceId); }
    if (opts.key) { where.push("l.name=?"); params.push(opts.key.trim().toLowerCase()); }
    return this.db.all(
      `SELECT l.*, (SELECT COUNT(*) FROM list_items i WHERE i.list_id=l.id AND i.done=0) open,
              (SELECT COUNT(*) FROM list_items i WHERE i.list_id=l.id) total
       FROM lists l ${where.length ? "WHERE " + where.join(" AND ") : ""} ORDER BY l.space_id, l.name<>'grocery', l.id`, ...params,
    ).map((r) => ({ id: r.id, key: r.name, title: r.title || r.name, spaceId: r.space_id, sync: !!r.sync, skylightListId: r.skylight_list_id ?? null, open: r.open, total: r.total }));
  }
  names(): string[] {
    return this.all().map((l) => l.key);
  }

  /** Creates a list in a space. Returns its key. */
  create(spaceId: number, spaceSlug: string, title: string): ListInfo {
    const t = title.trim();
    if (!t) throw new Error("A list needs a name.");
    const dupe = this.all({ spaceId }).find((l) => l.title.toLowerCase() === t.toLowerCase());
    if (dupe) return dupe;
    const base = `${spaceSlug}:${slugify(t)}`;
    let key = base;
    for (let i = 2; this.exists(key); i++) key = `${base}-${i}`;
    this.db.run("INSERT INTO lists(name, title, space_id) VALUES(?,?,?)", key, t, spaceId);
    this.changed(key);
    return this.info(key);
  }
  rename(key: string, title: string): void {
    if (!title.trim()) throw new Error("A list needs a name.");
    this.db.run("UPDATE lists SET title=? WHERE id=?", title.trim(), this.listId(key));
    this.changed(key);
  }
  /** Deletes a list and its items (not the weekly grocery list). */
  delete(key: string): void {
    if (key === "grocery") throw new Error("The weekly grocery list can't be deleted.");
    this.db.run("DELETE FROM lists WHERE id=?", this.listId(key));
    this.changed(key);
  }

  /**
   * Finds a list from what the assistant or user called it: a key, or a title, looking in the
   * given space first. Returns undefined when nothing matches.
   */
  resolve(ref: string, spaceId?: number): ListInfo | undefined {
    const q = ref.trim().toLowerCase();
    if (!q) return undefined;
    if (this.exists(q)) return this.info(q);
    const all = this.all();
    const inSpace = spaceId === undefined ? [] : all.filter((l) => l.spaceId === spaceId);
    for (const pool of [inSpace, all]) {
      const hit = pool.find((l) => l.title.toLowerCase() === q) ?? pool.find((l) => norm(l.title) === norm(q));
      if (hit) return hit;
    }
    if (q === "groceries" || q === "grocery list") return this.info("grocery");
    return undefined;
  }

  items(key: string, includeDone = false): Row[] {
    return this.db.all(
      `SELECT id, text, done, added_by, external_id, added_at, done_at FROM list_items
       WHERE list_id=? ${includeDone ? "" : "AND done=0"} ORDER BY done, id`,
      this.listId(key),
    );
  }
  /** Adds items, skipping ones already on the list (case- and plural-insensitive). Returns what was added. */
  add(key: string, texts: string[], addedBy = "chat"): string[] {
    const id = this.listId(key);
    const existing = new Set(this.items(key).map((r) => norm(r.text)));
    const added: string[] = [];
    for (const raw of texts) {
      const text = raw.trim();
      if (!text || existing.has(norm(text))) continue;
      this.db.run("INSERT INTO list_items(list_id, text, added_by, added_at) VALUES(?,?,?,?)", id, text, addedBy, nowIso());
      existing.add(norm(text));
      added.push(text);
    }
    if (added.length) this.changed(key);
    return added;
  }
  /** Marks items done by id or by matching text. Returns what was checked off. */
  check(key: string, refs: (number | string)[], done = true): string[] {
    const hit: string[] = [];
    for (const item of this.match(key, refs, true)) {
      this.db.run("UPDATE list_items SET done=?, done_at=?, dirty=? WHERE id=?", done ? 1 : 0, done ? nowIso() : null, item.external_id ? 1 : 0, item.id);
      hit.push(item.text);
    }
    if (hit.length) this.changed(key);
    return hit;
  }
  remove(key: string, refs: (number | string)[]): string[] {
    const hit: string[] = [];
    for (const item of this.match(key, refs, false)) {
      this.tombstone(item);
      this.db.run("DELETE FROM list_items WHERE id=?", item.id);
      hit.push(item.text);
    }
    if (hit.length) this.changed(key);
    return hit;
  }
  /** Moves items from one list to another (for example from groceries to a party list). */
  move(fromKey: string, toKey: string, refs: (number | string)[]): string[] {
    const items = this.match(fromKey, refs, true);
    if (!items.length) return [];
    const texts = items.map((i) => i.text as string);
    this.remove(fromKey, items.map((i) => i.id as number));
    this.add(toKey, texts, "moved");
    return texts;
  }
  clearDone(key: string): number {
    for (const item of this.items(key, true).filter((i) => i.done)) this.tombstone(item);
    const n = this.db.run("DELETE FROM list_items WHERE list_id=? AND done=1", this.listId(key)).changes;
    if (n) this.changed(key);
    return n;
  }
  openCount(key: string): number {
    return (this.db.get("SELECT COUNT(*) n FROM list_items WHERE list_id=? AND done=0", this.listId(key))!.n as number);
  }

  private match(key: string, refs: (number | string)[], fuzzy: boolean): Row[] {
    const items = this.items(key, true);
    const out: Row[] = [];
    for (const ref of refs) {
      const item = typeof ref === "number"
        ? items.find((i) => i.id === ref)
        : items.find((i) => norm(i.text) === norm(ref)) ?? (fuzzy ? items.find((i) => norm(i.text).includes(norm(ref))) : undefined);
      if (item && !out.includes(item)) out.push(item);
    }
    return out;
  }
  /** Remembers a synced item's removal so the sync can remove it from Skylight too. */
  private tombstone(item: Row): void {
    if (item.external_id) this.db.run("INSERT INTO list_tombstones(list_id, external_id) SELECT list_id, external_id FROM list_items WHERE id=?", item.id);
  }
}
