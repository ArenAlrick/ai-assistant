// Paths and process-level config. Personal data never lives in the repo.
import { homedir } from "node:os";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

export const APP_ID = "ai-assistant";
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");

const home = homedir();
export const CONFIG_DIR = process.env.ASSISTANT_CONFIG_DIR ?? join(process.env.XDG_CONFIG_HOME ?? join(home, ".config"), APP_ID);
export const DATA_DIR = process.env.ASSISTANT_DATA_DIR ?? join(process.env.XDG_DATA_HOME ?? join(home, ".local", "share"), APP_ID);
export const DB_PATH = process.env.ASSISTANT_DB ?? join(DATA_DIR, "assistant.db");
export const PROFILE_PATH = join(CONFIG_DIR, "profile.json");
export const WEB_DIR = process.env.ASSISTANT_WEB_DIR ?? join(REPO_ROOT, "web", "build");
export const SKILLS_DIR = process.env.ASSISTANT_SKILLS_DIR ?? join(REPO_ROOT, "skills");
export const HOST = "127.0.0.1"; // never exposed directly; the iPhone reaches it through Tailscale serve
export const PORT = Number(process.env.ASSISTANT_PORT ?? 8765);

export function expandHome(p: string): string {
  return p.startsWith("~/") ? join(home, p.slice(2)) : p;
}
