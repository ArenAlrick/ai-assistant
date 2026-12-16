// Spaces: project-like areas such as "New Year's Eve" or "Kitchen remodel", each with its own
// chat, lists and notes. "Home" (id 1) is the everyday space that holds the weekly grocery list.
// Dated spaces archive themselves a week after their date; archived ones stay searchable and
// can be restored.
import type { Db, Row } from "./db.ts";
import { nowIso } from "./db.ts";

export const HOME_ID = 1;
export const SPACE_COLORS = ["#d7b14d", "#af4931", "#6ba1a7", "#405542", "#acaa60", "#4c2d2a", "#8a6fb0", "#c9772f"];

export type Space = {
  id: number; slug: string; name: string; color: string; date: string | null; description: string; budget: string;
  occasionKey: string | null; occasionYear: number | null; archived: boolean; archivedAt: string | null; createdAt: string;
};

const toSpace = (r: Row): Space => ({
  id: r.id, slug: r.slug, name: r.name, color: r.color, date: r.date ?? null, description: r.description, budget: r.budget ?? "",
  occasionKey: r.occasion_key ?? null, occasionYear: r.occasion_year ?? null, archived: !!r.archived,
  archivedAt: r.archived_at ?? null, createdAt: r.created_at,
});

export const slugify = (s: string) => s.toLowerCase().replace(/['’]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "space";

export class Spaces {
  private db: Db;
  private listeners: (() => void)[] = [];
  constructor(db: Db) {
    this.db = db;
  }
  onChange(fn: () => void): void {
    this.listeners.push(fn);
  }
  private changed(): void {
    for (const l of this.listeners) l();
  }

  list(opts: { archived?: boolean } = {}): Space[] {
    // Home first, then dated spaces soonest first, then the rest by name.
    return this.db.all(
      `SELECT * FROM spaces ${opts.archived ? "" : "WHERE archived=0"}
       ORDER BY id=1 DESC, archived, date IS NULL, date, name COLLATE NOCASE`,
    ).map(toSpace);
  }
  get(ref: number | string): Space | undefined {
    const r = typeof ref === "number" ? this.db.get("SELECT * FROM spaces WHERE id=?", ref) : this.db.get("SELECT * FROM spaces WHERE slug=?", ref);
    return r ? toSpace(r) : undefined;
  }
  /** Finds a space by slug or (loosely) by name, for the assistant's tools. Active spaces win. */
  find(ref: string): Space | undefined {
    const q = ref.trim().toLowerCase();
    if (!q) return undefined;
    const all = this.list({ archived: true });
    return all.find((s) => s.slug === slugify(q)) ?? all.find((s) => s.name.toLowerCase() === q)
      ?? all.find((s) => !s.archived && (s.name.toLowerCase().includes(q) || q.includes(s.name.toLowerCase())));
  }

  create(input: { name: string; color?: string; date?: string | null; description?: string; budget?: string; occasionKey?: string; occasionYear?: number }): Space {
    const name = input.name.trim();
    if (!name) throw new Error("A space needs a name.");
    if (input.date && !/^\d{4}-\d{2}-\d{2}$/.test(input.date)) throw new Error("date must be YYYY-MM-DD");
    let slug = slugify(name);
    for (let i = 2; this.db.get("SELECT 1 FROM spaces WHERE slug=?", slug); i++) slug = `${slugify(name)}-${i}`;
    const color = input.color && /^#[0-9a-f]{6}$/i.test(input.color) ? input.color
      : SPACE_COLORS[(this.db.get("SELECT COUNT(*) n FROM spaces")!.n as number) % SPACE_COLORS.length];
    const id = this.db.run(
      "INSERT INTO spaces(slug, name, color, date, description, budget, occasion_key, occasion_year, created_at) VALUES(?,?,?,?,?,?,?,?,?)",
      slug, name, color, input.date || null, (input.description ?? "").trim(), String(input.budget ?? "").trim(), input.occasionKey ?? null, input.occasionYear ?? null, nowIso(),
    ).lastId;
    this.changed();
    return this.get(id)!;
  }

  update(id: number, patch: { name?: string; color?: string; date?: string | null; description?: string; budget?: string }): Space {
    const cur = this.get(id);
    if (!cur) throw new Error("No such space.");
    if (patch.date && !/^\d{4}-\d{2}-\d{2}$/.test(patch.date)) throw new Error("date must be YYYY-MM-DD");
    if (patch.color && !/^#[0-9a-f]{6}$/i.test(patch.color)) throw new Error("color must look like #aabbcc");
    const name = patch.name?.trim() || cur.name;
    this.db.run("UPDATE spaces SET name=?, color=?, date=?, description=?, budget=? WHERE id=?",
      name, patch.color ?? cur.color, patch.date === undefined ? cur.date : patch.date || null, patch.description ?? cur.description,
      patch.budget === undefined ? cur.budget : String(patch.budget).trim(), id);
    this.changed();
    return this.get(id)!;
  }

  setArchived(id: number, archived: boolean): Space {
    if (id === HOME_ID && archived) throw new Error("Home can't be archived.");
    this.db.run("UPDATE spaces SET archived=?, archived_at=? WHERE id=?", archived ? 1 : 0, archived ? nowIso() : null, id);
    this.changed();
    return this.get(id)!;
  }

  /** Archives dated spaces once a week has passed since their date. Returns how many. */
  autoArchive(todayYmd: string): number {
    const cutoff = new Date(`${todayYmd}T12:00:00Z`);
    cutoff.setUTCDate(cutoff.getUTCDate() - 7);
    const n = this.db.run("UPDATE spaces SET archived=1, archived_at=? WHERE archived=0 AND id<>1 AND date IS NOT NULL AND date<?",
      nowIso(), cutoff.toISOString().slice(0, 10)).changes;
    if (n) this.changed();
    return n;
  }

  /** The space for an occasion's plan, created the first time planning starts. */
  forOccasion(key: string, year: number, name: string, date: string): Space {
    const r = this.db.get("SELECT * FROM spaces WHERE occasion_key=? AND occasion_year=?", key, year);
    if (r) return toSpace(r);
    // A space the user already made by hand for it (same name, not tied to another occasion) is adopted.
    const same = this.db.get("SELECT * FROM spaces WHERE archived=0 AND occasion_key IS NULL AND id<>1 AND lower(name)=lower(?)", name);
    if (same) {
      this.db.run("UPDATE spaces SET occasion_key=?, occasion_year=?, date=coalesce(date, ?) WHERE id=?", key, year, date, same.id);
      this.changed();
      return this.get(same.id as number)!;
    }
    return this.create({ name, date, occasionKey: key, occasionYear: year, description: `Planning ${name}.` });
  }
  /** Every space made for an occasion, any year, newest year first. */
  forOccasionKey(key: string): Space[] {
    return this.db.all("SELECT * FROM spaces WHERE occasion_key=? ORDER BY occasion_year DESC", key).map(toSpace);
  }
  byOccasion(): Map<string, Space> {
    return new Map(this.db.all("SELECT * FROM spaces WHERE occasion_key IS NOT NULL").map((r) => [`${r.occasion_key}:${r.occasion_year}`, toSpace(r)]));
  }
}
