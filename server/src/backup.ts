// Backups: every night a consistent copy of the database (VACUUM INTO) goes to a folder on this
// computer, and, when one is set up, a copy also goes to a network folder (SMB, NFS or SFTP; NFS on Linux only; see
// netshare.ts). Each backup is a single file: the database with your settings inside it, plus your
// family profile in a small `backup_meta` table. API keys and passwords are never included; they
// stay in the desktop keyring, so after restoring on a new computer you reconnect services once.
//
// The network copy is encrypted with a passphrase the user chooses (backup-crypto.ts), since it
// leaves this computer. Copies in the folder on this computer are not, so they restore without one.
//
// Restore never swaps the database under a running app. It checks the backup, saves a copy of how
// things are right now ("assistant-before-restore-…"), then leaves the backup next to the database
// as a pending restore and restarts. The swap happens at the next start, before the database opens.
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expandHome } from "./config.ts";
import { MIGRATIONS, nowIso, type Db } from "./db.ts";
import { decryptFile, encryptFile, isEncrypted } from "./backup-crypto.ts";
import { cleanShareConfig, describeShare, GioShare, ShareError, type ShareClient, type ShareConfig } from "./netshare.ts";
import { nativeShareClient } from "./netshare-native.ts";
import type { SecretStore } from "./secrets.ts";
import type { SettingsStore } from "./settings.ts";

export const SHARE_PASSWORD_KEY = "backup_share_password";
export const PASSPHRASE_KEY = "backup_passphrase";
const NO_PASSPHRASE = "Network backups are encrypted now, and no passphrase is set yet, so nothing was copied there. Open Settings > Backups, choose Change on the network folder, and pick a passphrase.";
const NETWORK_KV = "backups:network";
const STATUS_KV = "backups:status";
const FRESH_KV = "backups:freshInstall";
const STALE_DAYS = 3;
const SAFETY_KEEP = 3;

/** Nightly backups are `assistant-2026-12-15T03-00-00.db`; restores leave `assistant-before-restore-….db`. */
const NIGHTLY = /^assistant-(\d{4}-\d{2}-\d{2})T\d{2}-\d{2}-\d{2}(?:-\d+)?\.db$/;
const SAFETY = /^assistant-before-restore-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(?:-\d+)?\.db$/;
const isBackupName = (n: string) => NIGHTLY.test(n) || SAFETY.test(n);

export type BackupInfo = { file: string; bytes: number; at: string };
export type BackupEntry = { name: string; where: "local" | "network"; bytes: number; at: string; beforeRestore: boolean };
export type NetworkSetup = ShareConfig & { savedAt: string };
export type BackupStatus = {
  lastLocal?: { at: string; name: string };
  lastNetwork?: { at: string; name: string };
  lastError?: { at: string; where: "local" | "network"; message: string };
};
export type RunReport = { local?: BackupInfo; localError?: string; network?: { name: string; location: string }; networkError?: string };
export type TestResult = { ok: boolean; message: string; freeBytes?: number | null; newServer?: boolean };
export type ShareFactory = (c: ShareConfig, password: string) => ShareClient;
/** What the backups part needs from the rest of the app. */
export type BackupHooks = { alert: (a: { key: string; title: string; body: string }) => void; restart: () => boolean };

const stampOf = (now: Date) => now.toISOString().replace(/[:.]/g, "-").slice(0, 19);

/** When a backup was made, from its name (names are in UTC). */
export function backupTime(name: string): string | null {
  const m = name.match(/(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})/);
  return m ? `${m[1]}T${m[2]}:${m[3]}:${m[4]}.000Z` : null;
}

/** Which backups to keep: the newest `daily`, plus the newest of each of the last `weekly` weeks and
 *  `monthly` months. Names it doesn't recognize are always kept. */
export function chooseToKeep(names: string[], keep: { daily: number; weekly: number; monthly: number }): Set<string> {
  const nightly = names.filter((n) => NIGHTLY.test(n)).sort().reverse();
  const kept = new Set(names.filter((n) => !NIGHTLY.test(n)));
  nightly.slice(0, keep.daily).forEach((n) => kept.add(n));
  const newestPer = (bucket: (d: Date) => string, count: number) => {
    const seen = new Set<string>();
    for (const n of nightly) {
      const b = bucket(new Date(backupTime(n)!));
      if (seen.has(b)) continue;
      if (seen.size >= count) break;
      seen.add(b);
      kept.add(n);
    }
  };
  newestPer(isoWeek, keep.weekly);
  newestPer((d) => d.toISOString().slice(0, 7), keep.monthly);
  return kept;
}

function isoWeek(d: Date): string {
  const t = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7));
  const week = Math.ceil(((t.getTime() - Date.UTC(t.getUTCFullYear(), 0, 1)) / 86_400_000 + 1) / 7);
  return `${t.getUTCFullYear()}-W${week}`;
}

/** Writes one backup file into `folder` and returns it. */
export function writeBackupFile(db: Db, folder: string, profilePath: string, now = new Date(), prefix = "assistant-"): BackupInfo {
  mkdirSync(folder, { recursive: true });
  const stamp = stampOf(now);
  let file = join(folder, `${prefix}${stamp}.db`);
  for (let i = 2; existsSync(file); i++) file = join(folder, `${prefix}${stamp}-${i}.db`);
  const part = `${file}.part`;
  rmSync(part, { force: true });
  db.raw.exec(`VACUUM INTO '${part.replace(/'/g, "''")}'`);
  const copy = new DatabaseSync(part);
  try {
    copy.exec("CREATE TABLE backup_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const put = copy.prepare("INSERT INTO backup_meta(key, value) VALUES(?, ?)");
    put.run("createdAt", now.toISOString());
    if (existsSync(profilePath)) put.run("profile", readFileSync(profilePath, "utf8"));
  } finally {
    copy.close();
  }
  renameSync(part, file);
  return { file, bytes: statSync(file).size, at: now.toISOString() };
}

/** Path of a restore waiting for the next start. */
const pendingPath = (dbPath: string) => `${dbPath}.restore-pending`;
const pendingProfilePath = (dbPath: string) => `${dbPath}.restore-profile.json`;

/** Called at startup, before the database opens: puts a staged restore in place. */
export function applyPendingRestore(dbPath: string, profilePath: string): boolean {
  const pending = pendingPath(dbPath);
  if (!existsSync(pending)) return false;
  for (const f of [`${dbPath}-wal`, `${dbPath}-shm`]) rmSync(f, { force: true });
  renameSync(pending, dbPath);
  const prof = pendingProfilePath(dbPath);
  if (existsSync(prof)) {
    mkdirSync(dirname(profilePath), { recursive: true });
    copyFileSync(prof, profilePath);
    rmSync(prof);
  }
  return true;
}

export class Backups {
  private db: Db;
  private dbPath: string;
  private settings: SettingsStore;
  private secrets: SecretStore;
  private profilePath: string;
  private shareFactory: ShareFactory;
  private hooks: BackupHooks;
  private busy: Promise<unknown> = Promise.resolve();

  constructor(o: { db: Db; dbPath: string; settings: SettingsStore; secrets: SecretStore; profilePath: string; shareFactory?: ShareFactory; hooks: BackupHooks }) {
    this.db = o.db;
    this.dbPath = o.dbPath;
    this.settings = o.settings;
    this.secrets = o.secrets;
    this.profilePath = o.profilePath;
    this.shareFactory = o.shareFactory ?? ((c, p) => (process.platform === "linux" ? new GioShare(c, p) : nativeShareClient(c, p)));
    this.hooks = o.hooks;
  }

  /** One backup job at a time (a restore must not overlap a backup). */
  private exclusive<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.busy.then(fn, fn);
    this.busy = run.catch(() => {});
    return run;
  }

  folder(): string {
    const folder = expandHome(this.settings.get().backups.folder);
    if (/^[a-z]+:\/\//i.test(folder)) {
      throw new Error("The backup folder must be a folder on this computer. To copy backups to a NAS or another computer, set up a network folder below.");
    }
    return folder;
  }
  network(): NetworkSetup | null {
    return this.db.getKv<NetworkSetup | null>(NETWORK_KV, null);
  }
  status(): BackupStatus {
    return this.db.getKv<BackupStatus>(STATUS_KV, {});
  }
  private setStatus(change: Partial<BackupStatus>): void {
    this.db.setKv(STATUS_KV, { ...this.status(), ...change });
  }

  /** First start on this computer: offer to restore from a backup. */
  markFreshInstall(): void {
    this.db.setKv(FRESH_KV, true);
  }
  freshInstall(): boolean {
    return this.db.getKv(FRESH_KV, false);
  }
  dismissFreshInstall(): void {
    this.db.setKv(FRESH_KV, false);
  }

  private async client(): Promise<ShareClient | null> {
    const n = this.network();
    if (!n) return null;
    return this.shareFactory(n, (await this.secrets.get(SHARE_PASSWORD_KEY)) ?? "");
  }

  /** The nightly job: local copy, then the network copy. Never throws; problems go in the report. */
  run(now = new Date()): Promise<RunReport> {
    return this.exclusive(async () => {
      const report: RunReport = {};
      const s = this.settings.get().backups;
      try {
        const folder = this.folder();
        report.local = writeBackupFile(this.db, folder, this.profilePath, now);
        this.prune(folder, { daily: s.keep, weekly: 0, monthly: 0 });
        this.setStatus({ lastLocal: { at: report.local.at, name: basename(report.local.file) } });
      } catch (e) {
        report.localError = (e as Error).message;
        this.failed("local", report.localError, now);
        return report;
      }
      const n = this.network();
      if (n) {
        const share = (await this.client())!;
        const name = basename(report.local.file);
        const sealed = join(tmpdir(), `assistant-sealed-${process.pid}-${Date.now()}.db`);
        try {
          const passphrase = await this.secrets.get(PASSPHRASE_KEY);
          if (!passphrase) throw new Error(NO_PASSPHRASE);
          await encryptFile(report.local.file, sealed, passphrase);
          await share.connect();
          await share.ensureFolder();
          await share.put(sealed, name);
          const files = (await share.list()).map((f) => f.name).filter(isBackupName);
          const keep = chooseToKeep(files, { daily: s.keep, weekly: s.keepWeekly, monthly: s.keepMonthly });
          for (const f of files) if (!keep.has(f)) await share.remove(f);
          report.network = { name, location: describeShare(n) };
          this.setStatus({ lastNetwork: { at: report.local.at, name } });
        } catch (e) {
          report.networkError = (e as Error).message;
          this.failed("network", report.networkError, now);
        } finally {
          rmSync(sealed, { force: true });
          await share.disconnect().catch(() => {});
        }
      }
      if (!report.localError && !report.networkError) this.setStatus({ lastError: undefined });
      return report;
    });
  }

  private failed(where: "local" | "network", message: string, now: Date): void {
    this.setStatus({ lastError: { at: now.toISOString(), where, message } });
    const n = this.network();
    this.hooks.alert({
      key: `backup-failed:${now.toISOString().slice(0, 10)}`,
      title: where === "local" ? "Last night's backup didn't finish" : "Last night's backup didn't reach the network folder",
      body: `${message} ${where === "network" && n ? `(${describeShare(n)}) ` : ""}Open Settings > Backups to test it.`,
    });
  }

  /** Warns once if the network folder hasn't had a good backup in a few days. */
  checkStale(now = new Date()): void {
    const n = this.network();
    if (!n) return;
    const last = this.status().lastNetwork?.at ?? n.savedAt;
    const days = (now.getTime() - new Date(last).getTime()) / 86_400_000;
    if (days < STALE_DAYS) return;
    this.hooks.alert({
      key: `backup-stale:${last}`,
      title: "No network backup for a few days",
      body: `The last copy to ${describeShare(n)} was ${Math.floor(days)} days ago. Open Settings > Backups and choose Test to see what's wrong.`,
    });
  }

  private prune(folder: string, keep: { daily: number; weekly: number; monthly: number }): void {
    const names = readdirSync(folder).filter(isBackupName);
    const kept = chooseToKeep(names, keep);
    for (const n of names) if (!kept.has(n) && NIGHTLY.test(n)) rmSync(join(folder, n));
    // Safety copies made before a restore: keep the newest few.
    for (const n of names.filter((x) => SAFETY.test(x)).sort().reverse().slice(SAFETY_KEEP)) rmSync(join(folder, n));
  }

  /** Backups on this computer, newest first. */
  listLocal(): BackupEntry[] {
    let folder: string;
    try {
      folder = this.folder();
    } catch {
      return [];
    }
    if (!existsSync(folder)) return [];
    return readdirSync(folder).filter(isBackupName).map((name) => ({
      name, where: "local" as const, bytes: statSync(join(folder, name)).size,
      at: backupTime(name) ?? statSync(join(folder, name)).mtime.toISOString(), beforeRestore: SAFETY.test(name),
    })).sort((a, b) => b.at.localeCompare(a.at));
  }

  /** Backups in the network folder, newest first. */
  listNetwork(): Promise<BackupEntry[]> {
    return this.exclusive(async () => {
      const share = await this.client();
      if (!share) return [];
      try {
        await share.connect();
        return (await share.list()).filter((f) => isBackupName(f.name)).map((f) => ({
          name: f.name, where: "network" as const, bytes: f.bytes, at: backupTime(f.name)!, beforeRestore: SAFETY.test(f.name),
        })).sort((a, b) => b.at.localeCompare(a.at));
      } finally {
        await share.disconnect().catch(() => {});
      }
    });
  }

  /** The wizard's Test: connect, write a small file, read it back, delete it, report free space. */
  test(raw?: unknown, password?: string, trustNewServer = false): Promise<TestResult> {
    return this.exclusive(async () => {
      let c: ShareConfig;
      let pw: string;
      try {
        c = raw ? cleanShareConfig(raw) : this.network() ?? (() => { throw new ShareError("No network folder is set up yet."); })();
        pw = password || (await this.secrets.get(SHARE_PASSWORD_KEY)) || "";
      } catch (e) {
        return { ok: false, message: (e as Error).message };
      }
      const share = this.shareFactory(c, pw);
      const dir = join(tmpdir(), `assistant-test-${process.pid}-${Date.now()}`);
      mkdirSync(dir, { recursive: true });
      try {
        await share.connect({ trustNewServer });
        await share.ensureFolder();
        const name = `assistant-test-${Date.now()}.txt`;
        const text = `AI Assistant backup test ${nowIso()}\n`;
        writeFileSync(join(dir, "out.txt"), text);
        await share.put(join(dir, "out.txt"), name);
        await share.get(name, join(dir, "back.txt"));
        await share.remove(name);
        if (readFileSync(join(dir, "back.txt"), "utf8") !== text) return { ok: false, message: "A test file was saved, but it came back different. The network folder may be unreliable." };
        const freeBytes = await share.freeBytes().catch(() => null);
        return { ok: true, message: `Connected to ${describeShare(c)}. Saved, read back and removed a test file.`, freeBytes };
      } catch (e) {
        return { ok: false, message: (e as Error).message, newServer: e instanceof ShareError && e.newServer };
      } finally {
        await share.disconnect().catch(() => {});
        rmSync(dir, { recursive: true, force: true });
      }
    });
  }

  /** Whether a passphrase for encrypting network backups is saved. */
  async hasPassphrase(): Promise<boolean> {
    return !!(await this.secrets.get(PASSPHRASE_KEY));
  }

  /** Saves the network folder after a passing test. An empty password or passphrase keeps the saved one. */
  async saveNetwork(raw: unknown, password?: string, trustNewServer = false, passphrase?: string): Promise<TestResult> {
    const phrase = (passphrase ?? "").trim() ? passphrase! : "";
    if (!phrase && !(await this.hasPassphrase())) return { ok: false, message: "Choose a passphrase. Network backups are encrypted with it, and you'll need it to restore one." };
    if (phrase && phrase.length < 8) return { ok: false, message: "Make the passphrase at least 8 characters. A few words in a row works well." };
    const r = await this.test(raw, password, trustNewServer);
    if (!r.ok) return r;
    const c = cleanShareConfig(raw);
    if (phrase) await this.secrets.set(PASSPHRASE_KEY, phrase);
    if (password) await this.secrets.set(SHARE_PASSWORD_KEY, password);
    else if (c.kind === "nfs") await this.secrets.delete(SHARE_PASSWORD_KEY);
    this.db.setKv(NETWORK_KV, { ...c, savedAt: nowIso() } satisfies NetworkSetup);
    return { ...r, message: `${r.message} Backups will also go here every night.` };
  }

  /** Stops copying to the network folder. Backups already there are left alone. */
  async removeNetwork(): Promise<void> {
    this.db.setKv(NETWORK_KV, null);
    await this.secrets.delete(SHARE_PASSWORD_KEY);
    const s = this.status();
    delete s.lastNetwork;
    if (s.lastError?.where === "network") delete s.lastError;
    this.db.setKv(STATUS_KV, s);
  }

  /** Checks a backup, saves how things are now, stages the backup and restarts the app. */
  restore(where: "local" | "network", name: string, now = new Date()): Promise<{ restarting: boolean; safetyCopy: string }> {
    return this.exclusive(async () => {
      if (!isBackupName(name)) throw new Error("That isn't a backup file.");
      const staged = `${pendingPath(this.dbPath)}.part`;
      rmSync(staged, { force: true });
      if (where === "local") {
        const file = join(this.folder(), name);
        if (!existsSync(file)) throw new Error("That backup isn't in the backup folder any more.");
        copyFileSync(file, staged);
      } else {
        const share = await this.client();
        if (!share) throw new Error("No network folder is set up.");
        try {
          await share.connect();
          await share.get(name, staged);
        } finally {
          await share.disconnect().catch(() => {});
        }
      }
      try {
        if (isEncrypted(staged)) {
          const plain = `${staged}.open`;
          await decryptFile(staged, plain, (await this.secrets.get(PASSPHRASE_KEY)) ?? "");
          renameSync(plain, staged);
        }
        this.prepare(staged);
      } catch (e) {
        rmSync(staged, { force: true });
        rmSync(pendingProfilePath(this.dbPath), { force: true });
        throw e;
      }
      const safety = writeBackupFile(this.db, this.folder(), this.profilePath, now, "assistant-before-restore-");
      this.prune(this.folder(), { daily: this.settings.get().backups.keep, weekly: 0, monthly: 0 });
      renameSync(staged, pendingPath(this.dbPath));
      this.dismissFreshInstall();
      return { restarting: this.hooks.restart(), safetyCopy: basename(safety.file) };
    });
  }

  /** Makes sure a backup opens and is whole, takes out the profile, and keeps this computer's backup settings. */
  private prepare(file: string): void {
    let copy: DatabaseSync;
    try {
      copy = new DatabaseSync(file);
    } catch {
      throw new Error("That file isn't a backup the assistant can read.");
    }
    try {
      const check = (() => {
        try { return (copy.prepare("PRAGMA integrity_check").get() as any)?.integrity_check; } catch { return "unreadable"; }
      })();
      if (check !== "ok") throw new Error("That backup is damaged, so it wasn't restored. Try an older one.");
      const version = (copy.prepare("PRAGMA user_version").get() as any).user_version as number;
      if (version > MIGRATIONS.length) throw new Error("That backup was made by a newer version of the assistant. Update the app (Settings > About > Check for updates), then restore.");
      const hasKv = copy.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='kv'").get();
      if (!hasKv) throw new Error("That file isn't an assistant backup.");
      const hasMeta = copy.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='backup_meta'").get();
      if (hasMeta) {
        const profile = copy.prepare("SELECT value FROM backup_meta WHERE key='profile'").get() as any;
        if (profile) writeFileSync(pendingProfilePath(this.dbPath), profile.value, { mode: 0o600 });
        copy.exec("DROP TABLE backup_meta");
      }
      // Keep where and how this computer backs up, whatever the backup says.
      const getKv = (k: string) => (copy.prepare("SELECT value FROM kv WHERE key=?").get(k) as any)?.value;
      const setKv = (k: string, v: unknown) => copy.prepare("INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(k, JSON.stringify(v));
      const settings = JSON.parse(getKv("settings") ?? "{}");
      setKv("settings", { ...settings, backups: this.settings.get().backups });
      setKv(NETWORK_KV, this.network());
      setKv(STATUS_KV, this.status());
      setKv(FRESH_KV, false);
    } finally {
      copy.close();
    }
  }
}
