// Paths and process-level config. Personal data never lives in the repo.
import { homedir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const APP_ID = "ai-assistant";
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const home = homedir();

/** Where settings and personal data live on each system. Linux keeps the folders it always used. */
export function defaultDirs(platform: NodeJS.Platform, env: NodeJS.ProcessEnv, homeDir: string): { config: string; data: string } {
  if (platform === "win32") {
    const roaming = env.APPDATA ?? join(homeDir, "AppData", "Roaming");
    const local = env.LOCALAPPDATA ?? join(homeDir, "AppData", "Local");
    return { config: join(roaming, APP_ID), data: join(local, APP_ID) };
  }
  if (platform === "darwin") {
    const base = join(homeDir, "Library", "Application Support", APP_ID);
    return { config: join(base, "config"), data: join(base, "data") };
  }
  return {
    config: join(env.XDG_CONFIG_HOME ?? join(homeDir, ".config"), APP_ID),
    data: join(env.XDG_DATA_HOME ?? join(homeDir, ".local", "share"), APP_ID),
  };
}
const dirs = defaultDirs(process.platform, process.env, home);
export const CONFIG_DIR = process.env.ASSISTANT_CONFIG_DIR ?? dirs.config;
export const DATA_DIR = process.env.ASSISTANT_DATA_DIR ?? dirs.data;
export const DB_PATH = process.env.ASSISTANT_DB ?? join(DATA_DIR, "assistant.db");
export const PROFILE_PATH = join(CONFIG_DIR, "profile.json");
export const WEB_DIR = process.env.ASSISTANT_WEB_DIR ?? join(REPO_ROOT, "web", "build");
export const SKILLS_DIR = process.env.ASSISTANT_SKILLS_DIR ?? join(REPO_ROOT, "skills");
export const HOST = "127.0.0.1"; // never exposed directly; the iPhone reaches it through Tailscale serve
export const PORT = Number(process.env.ASSISTANT_PORT ?? 8765);

export function expandHome(p: string): string {
  if (p === "~") return home;
  return /^~[\\/]/.test(p) ? join(home, p.slice(2)) : p;
}
