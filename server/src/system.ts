// Desktop integration: pop-up notifications and the app window. Inside the installed desktop app,
// the app shows both. Run on its own (the older Linux setup), pop-ups go through notify-send and the
// window is Brave in app mode.
import { execFile, spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { REPO_ROOT } from "./config.ts";
import { inDesktopApp, tellDesktop } from "./desktop.ts";
import { IS_LINUX, onPath, openExternal } from "./platform.ts";

export function notify(title: string, body: string, opts: { appName: string; sound?: boolean }): void {
  if (tellDesktop({ type: "notify", title, body, appName: opts.appName, sound: !!opts.sound })) return;
  if (!IS_LINUX || !onPath("notify-send")) return;
  const icon = join(REPO_ROOT, "web", "static", "icon-192.png");
  const args = ["-a", opts.appName, "-u", "normal", ...(existsSync(icon) ? ["-i", icon] : []), title, body];
  execFile("notify-send", args, () => {});
  if (opts.sound && onPath("canberra-gtk-play")) execFile("canberra-gtk-play", ["-i", "message-new-instant"], () => {});
}

/** Chromium-family browsers that support --app windows, Brave first. */
export function findAppBrowser(): string[] | null {
  if (process.env.ASSISTANT_BROWSER) return process.env.ASSISTANT_BROWSER.split(" ");
  for (const c of ["brave-browser", "brave", "brave-browser-stable"]) if (onPath(c)) return [c];
  if (existsSync("/snap/bin/brave")) return ["/snap/bin/brave"];
  if (onPath("flatpak") && spawnSync("flatpak", ["info", "com.brave.Browser"], { stdio: "ignore" }).status === 0) return ["flatpak", "run", "com.brave.Browser"];
  for (const c of ["chromium", "chromium-browser", "google-chrome", "google-chrome-stable", "microsoft-edge"]) if (onPath(c)) return [c];
  return null;
}

export type FocusResult = "focused" | "none" | "unsupported";

/** Brings an already-open app window to the front (see scripts/focus-window.sh). */
export function focusDesktopWindow(): FocusResult {
  if (inDesktopApp()) return tellDesktop({ type: "show" }) ? "focused" : "none";
  if (!IS_LINUX) return "unsupported";
  const script = join(REPO_ROOT, "scripts", "focus-window.sh");
  if (!existsSync(script)) return "unsupported";
  const status = spawnSync(script, [], { stdio: "ignore", timeout: 5000 }).status;
  return status === 0 ? "focused" : status === 1 ? "none" : "unsupported";
}

/** Opens the UI as its own window (no tabs or address bar). Falls back to a normal browser tab. */
export function openDesktopWindow(url: string): { method: string } {
  const browser = findAppBrowser();
  const appUrl = `${url}/?app=1`;
  if (browser) {
    const [cmd, ...pre] = browser;
    const child = spawn(cmd, [...pre, `--app=${appUrl}`, "--class=ai-assistant", "--window-size=1280,880"], { detached: true, stdio: "ignore" });
    child.unref();
    return { method: browser.join(" ") };
  }
  openExternal(url);
  return { method: "default browser" };
}
