// SQLite storage via Node's built-in node:sqlite: one file, WAL mode, FTS5 full-text search.
// No database server, so nothing runs while the assistant is idle. Migrations are tracked with
// PRAGMA user_version and only ever appended.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export const MIGRATIONS: string[] = [
  // 1: initial schema
  `
  CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);

  CREATE TABLE memories (
    id INTEGER PRIMARY KEY,
    kind TEXT NOT NULL DEFAULT 'fact',        -- fact | preference | episode | plan | profile
    subject TEXT NOT NULL DEFAULT '',         -- who or what it is about: 'Sam', 'groceries', 'meals'
    content TEXT NOT NULL,
    importance REAL NOT NULL DEFAULT 0.5,     -- 0..1; pinned memories are always in context
    pinned INTEGER NOT NULL DEFAULT 0,
    source TEXT NOT NULL DEFAULT 'chat',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    last_used_at TEXT,
    use_count INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0
  );
  CREATE VIRTUAL TABLE memories_fts USING fts5(subject, content, content='memories', content_rowid='id', tokenize='porter unicode61');
  CREATE TRIGGER memories_ai AFTER INSERT ON memories BEGIN
    INSERT INTO memories_fts(rowid, subject, content) VALUES (new.id, new.subject, new.content);
  END;
  CREATE TRIGGER memories_ad AFTER DELETE ON memories BEGIN
    INSERT INTO memories_fts(memories_fts, rowid, subject, content) VALUES ('delete', old.id, old.subject, old.content);
  END;
  CREATE TRIGGER memories_au AFTER UPDATE OF subject, content ON memories BEGIN
    INSERT INTO memories_fts(memories_fts, rowid, subject, content) VALUES ('delete', old.id, old.subject, old.content);
    INSERT INTO memories_fts(rowid, subject, content) VALUES (new.id, new.subject, new.content);
  END;
  -- Every automatic save is logged so the UI can show "Saved to memory" with Undo.
  CREATE TABLE memory_log (
    id INTEGER PRIMARY KEY,
    memory_id INTEGER,
    action TEXT NOT NULL,                     -- saved | updated | deleted | archived
    detail TEXT NOT NULL,
    conversation_id INTEGER,
    at TEXT NOT NULL
  );

  CREATE TABLE people (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    relation TEXT NOT NULL DEFAULT '',        -- self | spouse | son | daughter | ...
    birthday TEXT,                            -- MM-DD
    birth_year INTEGER,
    notes TEXT NOT NULL DEFAULT ''
  );
  -- Personal occasions other than birthdays (anniversary, custom days). Holidays are computed.
  CREATE TABLE occasions (
    id INTEGER PRIMARY KEY,
    key TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'custom',      -- anniversary | custom
    date TEXT NOT NULL,                       -- MM-DD
    start_year INTEGER
  );
  -- One plan per occasion per year.
  CREATE TABLE plans (
    id INTEGER PRIMARY KEY,
    occasion_key TEXT NOT NULL,
    year INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'not_started', -- not_started | planning | ready | skipped
    notes TEXT NOT NULL DEFAULT '',
    checklist TEXT NOT NULL DEFAULT '[]',     -- JSON [{text, done}]
    budget TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    UNIQUE(occasion_key, year)
  );

  CREATE TABLE lists (id INTEGER PRIMARY KEY, name TEXT NOT NULL UNIQUE);
  CREATE TABLE list_items (
    id INTEGER PRIMARY KEY,
    list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
    text TEXT NOT NULL,
    done INTEGER NOT NULL DEFAULT 0,
    added_by TEXT NOT NULL DEFAULT 'chat',
    external_id TEXT,                         -- id in Skylight once synced
    added_at TEXT NOT NULL,
    done_at TEXT
  );
  INSERT INTO lists(name) VALUES ('grocery');

  CREATE TABLE meal_plans (
    id INTEGER PRIMARY KEY,
    week_start TEXT NOT NULL,                 -- YYYY-MM-DD (Sunday)
    audience TEXT NOT NULL,                   -- adults | kids
    status TEXT NOT NULL DEFAULT 'draft',     -- draft | approved | sent
    days TEXT NOT NULL DEFAULT '[]',          -- JSON [{date, meal, notes, isNew}]
    updated_at TEXT NOT NULL,
    UNIQUE(week_start, audience)
  );

  CREATE TABLE conversations (
    id INTEGER PRIMARY KEY,
    started_at TEXT NOT NULL,
    last_at TEXT NOT NULL,
    turns INTEGER NOT NULL DEFAULT 0,
    closed INTEGER NOT NULL DEFAULT 0,
    summarized INTEGER NOT NULL DEFAULT 0,
    title TEXT NOT NULL DEFAULT ''
  );
  -- 'payload' is the exact message object sent to the model, replayed unchanged.
  CREATE TABLE messages (
    id INTEGER PRIMARY KEY,
    conversation_id INTEGER NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
    role TEXT NOT NULL,
    payload TEXT NOT NULL,
    display_text TEXT NOT NULL DEFAULT '',
    meta TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );
  CREATE INDEX messages_conv ON messages(conversation_id, id);

  CREATE TABLE nudges (
    id INTEGER PRIMARY KEY,
    key TEXT NOT NULL UNIQUE,                 -- idempotency key, e.g. occasion:birthday:sam:2027:60
    kind TEXT NOT NULL,                       -- grocery | grocery_list | shopping_check | meal_plan | occasion | calendar | event_prep
    ref TEXT,                                 -- occasion key, week start, ...
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    priority INTEGER NOT NULL DEFAULT 5,      -- lower is more urgent
    due_at TEXT NOT NULL,                     -- UTC ISO
    expires_at TEXT,                          -- UTC ISO; skipped if not delivered by then
    status TEXT NOT NULL DEFAULT 'pending',   -- pending | delivered | done | dismissed | skipped
    condition TEXT,
    delivered_at TEXT,
    resolved_at TEXT
  );
  CREATE INDEX nudges_due ON nudges(status, due_at);

  CREATE TABLE usage (
    id INTEGER PRIMARY KEY,
    at TEXT NOT NULL,
    model TEXT NOT NULL,
    purpose TEXT NOT NULL,
    prompt_tokens INTEGER NOT NULL DEFAULT 0,
    completion_tokens INTEGER NOT NULL DEFAULT 0,
    cost_usd REAL NOT NULL DEFAULT 0
  );

  CREATE TABLE sessions (token TEXT PRIMARY KEY, created_at TEXT NOT NULL, last_seen TEXT NOT NULL, device TEXT NOT NULL DEFAULT '');
  `,
  // 2: Skylight sync: items changed here that still need pushing, and deletions to push
  `
  ALTER TABLE list_items ADD COLUMN dirty INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE list_tombstones (
    id INTEGER PRIMARY KEY,
    list_id INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE,
    external_id TEXT NOT NULL
  );
  `,
  // 3: Spaces (project-like areas), several lists per space, per-list Skylight sync, space chats and notes
  `
  CREATE TABLE spaces (
    id INTEGER PRIMARY KEY,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#6ba1a7',
    date TEXT,                                -- YYYY-MM-DD, optional; dated spaces archive a week after
    description TEXT NOT NULL DEFAULT '',
    occasion_key TEXT,                        -- set when created by planning a birthday or holiday
    occasion_year INTEGER,
    archived INTEGER NOT NULL DEFAULT 0,
    archived_at TEXT,
    created_at TEXT NOT NULL
  );
  INSERT INTO spaces(id, slug, name, color, description, created_at)
    VALUES (1, 'home', 'Home', '#405542', 'Everyday life: the weekly groceries and the household.', strftime('%Y-%m-%dT%H:%M:%SZ', 'now'));
  ALTER TABLE lists ADD COLUMN space_id INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE lists ADD COLUMN title TEXT NOT NULL DEFAULT '';
  ALTER TABLE lists ADD COLUMN sync INTEGER NOT NULL DEFAULT 0;   -- 1 = synced with a Skylight list
  ALTER TABLE lists ADD COLUMN skylight_list_id TEXT;
  UPDATE lists SET title = upper(substr(name, 1, 1)) || substr(name, 2);
  ALTER TABLE conversations ADD COLUMN space_id INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE memories ADD COLUMN space_id INTEGER;                -- NULL = about life in general
  CREATE INDEX conversations_space ON conversations(space_id, closed);
  `,
  // 4: Weekly meal planning on the Meals tab: one row per week (approval, prep list, what went on the
  // grocery list), and weekly plans now start on Sunday's planning day.
  `
  CREATE TABLE meal_weeks (
    week_start TEXT PRIMARY KEY,              -- YYYY-MM-DD (Sunday)
    status TEXT NOT NULL DEFAULT 'draft',     -- draft | approved (approved weeks stay editable)
    prep TEXT NOT NULL DEFAULT '[]',          -- JSON [string]: prep-day steps
    grocery_added TEXT NOT NULL DEFAULT '[]', -- JSON [string]: items this week put on the grocery list
    grocery_declined TEXT NOT NULL DEFAULT '[]', -- JSON [string]: items unticked in the preview
    grocery_reviewed INTEGER NOT NULL DEFAULT 0,
    approved_at TEXT,
    updated_at TEXT NOT NULL
  );
  INSERT INTO meal_weeks(week_start, status, updated_at)
    SELECT week_start, CASE WHEN MIN(status) IN ('approved', 'sent') THEN 'approved' ELSE 'draft' END, MAX(updated_at) FROM meal_plans GROUP BY week_start;
  UPDATE kv SET value = json_set(value, '$.meals.planDay', 'sunday') WHERE key = 'settings' AND json_extract(value, '$.meals.planDay') = 'saturday';
  -- The grocery-list reminder comes after the 10 AM planning reminder, so the list includes the week's dinners.
  UPDATE kv SET value = json_set(value, '$.meals.groceryListTime', '11:00') WHERE key = 'settings' AND json_extract(value, '$.meals.groceryListTime') = '09:00';
  `,
  // 5: iPhone access: signed-in phones (only a hash of each sign-in token is kept) and their
  // notification subscriptions, which go away when the phone is signed out.
  `
  CREATE TABLE remote_sessions (
    id INTEGER PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,          -- sha256 of the cookie's token
    name TEXT NOT NULL,                       -- "iPhone", "iPad", ...
    tailscale_user TEXT,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE TABLE push_subscriptions (
    id INTEGER PRIMARY KEY,
    session_id INTEGER NOT NULL REFERENCES remote_sessions(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_ok_at TEXT,
    failures INTEGER NOT NULL DEFAULT 0
  );
  `,
  // 6: Coding team jobs and their activity log
  `
  CREATE TABLE agent_jobs (
    id INTEGER PRIMARY KEY,
    title TEXT NOT NULL,
    request TEXT NOT NULL,
    project TEXT NOT NULL,                    -- project folder, or "new:<name>" until it's created
    new_project INTEGER NOT NULL DEFAULT 0,
    branch TEXT NOT NULL DEFAULT '',
    base_branch TEXT NOT NULL DEFAULT '',
    workdir TEXT NOT NULL DEFAULT '',         -- the job's scratch copy (git worktree)
    status TEXT NOT NULL DEFAULT 'queued',    -- queued | working | waiting | ready | pushed | done | failed | cancelled | interrupted
    phase TEXT NOT NULL DEFAULT '',           -- plan | build | approve
    plan TEXT NOT NULL DEFAULT '[]',
    plan_summary TEXT NOT NULL DEFAULT '',
    summary TEXT NOT NULL DEFAULT '',
    pending TEXT,                             -- JSON question or approval the job is waiting on
    round INTEGER NOT NULL DEFAULT 0,
    budget_usd REAL NOT NULL,
    cost_usd REAL NOT NULL DEFAULT 0,
    feedback TEXT NOT NULL DEFAULT '',
    warning TEXT,
    pr_url TEXT,
    repo_url TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE agent_log (
    id INTEGER PRIMARY KEY,
    job_id INTEGER NOT NULL REFERENCES agent_jobs(id) ON DELETE CASCADE,
    at TEXT NOT NULL,
    role TEXT NOT NULL,
    kind TEXT NOT NULL,
    text TEXT NOT NULL
  );
  CREATE INDEX agent_log_job ON agent_log(job_id, id);
  `,
  // 7: One-time plans (a trip, a party): the year they happen. Yearly occasions leave it empty.
  `
  ALTER TABLE occasions ADD COLUMN once_year INTEGER;
  `,
  // 8: Planning work moves into spaces: a space can have a budget. (Plans' old checklist, notes and
  // budget columns stay as they were; App.movePlansToSpaces copies them into the occasion's space once.)
  `
  ALTER TABLE spaces ADD COLUMN budget TEXT NOT NULL DEFAULT '';
  `,
  // 9: Private memories (money, health, or flagged by hand) only go to the AI when a message is about them.
  `
  ALTER TABLE memories ADD COLUMN private INTEGER NOT NULL DEFAULT 0;
  `,
];

export type Row = Record<string, any>;

export class Db {
  readonly raw: DatabaseSync;
  /** True when this start created the database (a fresh install). */
  isNew = false;

  constructor(path: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.raw = new DatabaseSync(path);
    for (const p of ["journal_mode=WAL", "synchronous=NORMAL", "foreign_keys=ON", "busy_timeout=5000", "cache_size=-2000"]) {
      this.raw.exec(`PRAGMA ${p}`); // cache_size -2000 = ~2 MB page cache, keeps idle memory low
    }
    this.migrate();
  }

  private migrate(): void {
    const version = (this.raw.prepare("PRAGMA user_version").get() as Row).user_version as number;
    this.isNew = version === 0;
    MIGRATIONS.slice(version).forEach((sql, i) => {
      this.raw.exec("BEGIN");
      try {
        this.raw.exec(sql);
        this.raw.exec(`PRAGMA user_version=${version + i + 1}`);
        this.raw.exec("COMMIT");
      } catch (e) {
        this.raw.exec("ROLLBACK");
        throw e;
      }
    });
  }

  all(sql: string, ...params: any[]): Row[] {
    return this.raw.prepare(sql).all(...params) as Row[];
  }
  get(sql: string, ...params: any[]): Row | undefined {
    return this.raw.prepare(sql).get(...params) as Row | undefined;
  }
  run(sql: string, ...params: any[]): { changes: number; lastId: number } {
    const r = this.raw.prepare(sql).run(...params);
    return { changes: Number(r.changes), lastId: Number(r.lastInsertRowid) };
  }
  tx<T>(fn: () => T): T {
    this.raw.exec("BEGIN");
    try {
      const out = fn();
      this.raw.exec("COMMIT");
      return out;
    } catch (e) {
      this.raw.exec("ROLLBACK");
      throw e;
    }
  }
  getKv<T>(key: string, fallback: T): T {
    const r = this.get("SELECT value FROM kv WHERE key=?", key);
    return r ? (JSON.parse(r.value) as T) : fallback;
  }
  setKv(key: string, value: unknown): void {
    this.run("INSERT INTO kv(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", key, JSON.stringify(value));
  }
  /** Nightly: keep the file and WAL small. */
  maintenance(): void {
    this.raw.exec("INSERT INTO memories_fts(memories_fts) VALUES('optimize')");
    this.raw.exec("PRAGMA optimize");
    this.raw.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  }
  close(): void {
    this.raw.close();
  }
}

export const nowIso = (d: Date = new Date()): string => d.toISOString().replace(/\.\d{3}Z$/, "Z");
