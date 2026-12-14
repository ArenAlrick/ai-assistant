// Nightly backups: a consistent copy of the database (VACUUM INTO) plus settings, written to any
// folder you can reach: local, an external drive, or a mounted network share (SMB/NFS appear as
// normal folders once mounted, e.g. /run/user/1000/gvfs/smb-share:server=nas,share=backups).
import { copyFileSync, existsSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { expandHome, PROFILE_PATH } from "./config.ts";
import type { Db } from "./db.ts";
import type { SettingsStore } from "./settings.ts";

export type BackupInfo = { file: string; bytes: number; at: string };

export function runBackup(db: Db, settings: SettingsStore, now = new Date()): BackupInfo {
  const s = settings.get().backups;
  const folder = expandHome(s.folder);
  if (/^[a-z]+:\/\//i.test(folder)) {
    throw new Error("Backup folder must be a mounted path, not a URL. Mount the share in Files first, then pick its folder.");
  }
  mkdirSync(folder, { recursive: true });
  const stamp = now.toISOString().replace(/[:.]/g, "-").slice(0, 19);
  let file = join(folder, `assistant-${stamp}.db`);
  for (let i = 2; existsSync(file); i++) file = join(folder, `assistant-${stamp}-${i}.db`);
  const esc = file.replace(/'/g, "''");
  db.raw.exec(`VACUUM INTO '${esc}'`);
  if (existsSync(PROFILE_PATH)) copyFileSync(PROFILE_PATH, join(folder, "profile.json"));
  prune(folder, s.keep);
  return { file, bytes: statSync(file).size, at: now.toISOString() };
}

export function listBackups(settings: SettingsStore): BackupInfo[] {
  const folder = expandHome(settings.get().backups.folder);
  if (!existsSync(folder)) return [];
  return readdirSync(folder)
    .filter((f) => /^assistant-.*\.db$/.test(f))
    .map((f) => ({ file: join(folder, f), bytes: statSync(join(folder, f)).size, at: statSync(join(folder, f)).mtime.toISOString() }))
    .sort((a, b) => b.at.localeCompare(a.at));
}

function prune(folder: string, keep: number): void {
  const files = readdirSync(folder).filter((f) => /^assistant-.*\.db$/.test(f)).sort().reverse();
  for (const f of files.slice(keep)) rmSync(join(folder, f));
}
