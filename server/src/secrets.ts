// Secrets (API keys, passwords, OAuth tokens) live in the system's protected storage:
// - Linux: the keyring via `secret-tool` (GNOME Keyring on Zorin/Ubuntu), as it always has.
// - Windows and Mac, in the desktop app: the app encrypts them with the system's own protection
//   (Windows' per-user encryption, the Mac Keychain) and keeps only the encrypted copy on disk.
// If none of that is available, they fall back to a file readable only by you.
// Secrets are never written to the database or the repo.
import { execFile } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, mkdirSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { APP_ID, CONFIG_DIR } from "./config.ts";
import { askDesktop, inDesktopApp } from "./desktop.ts";
import { IS_LINUX } from "./platform.ts";

const run = promisify(execFile);
const FALLBACK = join(CONFIG_DIR, "secrets.json");

export interface SecretStore {
  get(name: string): Promise<string | null>;
  set(name: string, value: string): Promise<void>;
  delete(name: string): Promise<void>;
}

class FileStore implements SecretStore {
  private read(): Record<string, string> {
    return existsSync(FALLBACK) ? JSON.parse(readFileSync(FALLBACK, "utf8")) : {};
  }
  private write(data: Record<string, string>): void {
    mkdirSync(CONFIG_DIR, { recursive: true });
    writeFileSync(FALLBACK, JSON.stringify(data, null, 2), { mode: 0o600 });
    chmodSync(FALLBACK, 0o600);
  }
  async get(name: string) {
    return this.read()[name] ?? null;
  }
  async set(name: string, value: string) {
    this.write({ ...this.read(), [name]: value });
  }
  async delete(name: string) {
    const d = this.read();
    delete d[name];
    this.write(d);
  }
}

class KeyringStore implements SecretStore {
  async get(name: string) {
    try {
      const { stdout } = await run("secret-tool", ["lookup", "service", APP_ID, "account", name]);
      return stdout.length ? stdout.replace(/\n$/, "") : null;
    } catch {
      return null;
    }
  }
  async set(name: string, value: string) {
    await new Promise<void>((resolve, reject) => {
      const p = execFile("secret-tool", ["store", `--label=AI Assistant: ${name}`, "service", APP_ID, "account", name], (err) => (err ? reject(err) : resolve()));
      p.stdin!.end(value);
    });
  }
  async delete(name: string) {
    await run("secret-tool", ["clear", "service", APP_ID, "account", name]).catch(() => {});
  }
}

/** The desktop app keeps them, encrypted with the system's protection (Windows and Mac). */
export class DesktopStore implements SecretStore {
  async get(name: string) {
    return (await askDesktop<string | null>("secret", { op: "get", name })) ?? null;
  }
  async set(name: string, value: string) {
    await askDesktop("secret", { op: "set", name, value });
  }
  async delete(name: string) {
    await askDesktop("secret", { op: "delete", name });
  }
}

/** In-memory store for tests. */
export class MemorySecrets implements SecretStore {
  data = new Map<string, string>();
  async get(n: string) { return this.data.get(n) ?? null; }
  async set(n: string, v: string) { this.data.set(n, v); }
  async delete(n: string) { this.data.delete(n); }
}

export async function openSecretStore(): Promise<SecretStore> {
  // setup.sh picks the backend once and records it, so secrets never get split between stores.
  if (process.env.ASSISTANT_SECRETS === "file") return new FileStore();
  if (process.env.ASSISTANT_SECRETS === "keyring") return new KeyringStore();
  if (process.env.ASSISTANT_SECRETS === "desktop" && inDesktopApp()) return new DesktopStore();
  if (!IS_LINUX) return inDesktopApp() ? new DesktopStore() : new FileStore();
  try {
    await run("secret-tool", ["--version"]).catch(async () => run("which", ["secret-tool"]));
    // A round trip proves the keyring is unlocked and usable (it may not be in a headless session).
    const k = new KeyringStore();
    await k.set("_probe", "ok");
    if ((await k.get("_probe")) === "ok") {
      await k.delete("_probe");
      return k;
    }
  } catch {
    /* fall through */
  }
  return new FileStore();
}
