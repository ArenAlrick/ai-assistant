// Tailscale on this computer: is it installed and signed in, what's its private address, and is
// `tailscale serve` passing that address's HTTPS traffic to the assistant? Only devices signed in to
// the same Tailscale account can reach that address; nothing is opened to the internet (no Funnel).
import { execFile } from "node:child_process";
import { join } from "node:path";
import { findProgram, IS_LINUX, IS_MAC, IS_WIN } from "./platform.ts";

/** Where to get Tailscale for this computer. */
export const TAILSCALE_DOWNLOAD = "https://tailscale.com/download";

/** The tailscale command: on PATH on Linux; inside the app on a Mac; in Program Files on Windows. */
function tailscaleBin(): string {
  if (IS_MAC) return findProgram("tailscale", ["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale"]) ?? "tailscale";
  if (IS_WIN) return findProgram("tailscale", [join(process.env.ProgramFiles ?? "C:\\Program Files", "Tailscale", "tailscale.exe")]) ?? "tailscale";
  return "tailscale";
}

export type TailscaleState = {
  installed: boolean;
  running: boolean;
  /** e.g. "zorin-desktop.tail1234.ts.net" */
  dnsName: string | null;
  account: string | null;
  serving: boolean;
  /** The address to open on the iPhone, once serving. */
  url: string | null;
  error?: string;
};

/** Runs the tailscale command; swapped out in tests. */
export type TailscaleCli = (args: string[], timeoutMs?: number) => Promise<{ code: number; stdout: string; stderr: string }>;

export const realCli: TailscaleCli = (args, timeoutMs = 8000) =>
  new Promise((resolve) => {
    execFile(tailscaleBin(), args, { timeout: timeoutMs, windowsHide: true }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { code?: number | string }) | null;
      resolve({ code: e ? (e.code === "ENOENT" ? 127 : typeof e.code === "number" ? e.code : 1) : 0, stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
    });
  });

export class Tailscale {
  private cli: TailscaleCli;
  private port: number;
  private cached: TailscaleState | null = null;

  constructor(port: number, cli: TailscaleCli = realCli) {
    this.port = port;
    this.cli = cli;
  }

  /** The last known state (for checking a request's Host without running the command each time). */
  get last(): TailscaleState | null {
    return this.cached;
  }

  async state(): Promise<TailscaleState> {
    const empty: TailscaleState = { installed: false, running: false, dnsName: null, account: null, serving: false, url: null };
    const st = await this.cli(["status", "--json"]);
    if (st.code === 127) return (this.cached = empty);
    let json: any = null;
    try { json = JSON.parse(st.stdout); } catch { /* not running */ }
    if (!json) return (this.cached = { ...empty, installed: true, error: (st.stderr || st.stdout).trim().split("\n")[0] || undefined });
    const dnsName = String(json.Self?.DNSName ?? "").replace(/\.$/, "") || null;
    const userId = json.Self?.UserID;
    const account = userId !== undefined ? (json.User?.[userId]?.LoginName ?? null) : null;
    const running = json.BackendState === "Running";
    let serving = false;
    if (running) {
      const sv = await this.cli(["serve", "status", "--json"]);
      serving = this.servesUs(sv.stdout);
    }
    return (this.cached = { installed: true, running, dnsName, account, serving, url: serving && dnsName ? `https://${dnsName}` : null });
  }

  /** True when the serve config sends the HTTPS address to this app's port. */
  servesUs(serveJson: string): boolean {
    let cfg: any;
    try { cfg = JSON.parse(serveJson); } catch { return false; }
    for (const site of Object.values<any>(cfg?.Web ?? {})) {
      for (const h of Object.values<any>(site?.Handlers ?? {})) {
        const proxy = String(h?.Proxy ?? "");
        if (new RegExp(`^(https?://)?(127\\.0\\.0\\.1|localhost)?:?${this.port}/?$`).test(proxy)) return true;
      }
    }
    return false;
  }

  /**
   * Turns on the private HTTPS address. Returns a link when Tailscale wants HTTPS certificates turned
   * on for the account first, or a plain-language error.
   */
  async serve(): Promise<{ ok: boolean; error?: string; link?: string }> {
    const r = await this.cli(["serve", "--bg", `http://127.0.0.1:${this.port}`], 20_000);
    const out = `${r.stdout}\n${r.stderr}`;
    const link = out.match(/https:\/\/login\.tailscale\.com\/\S+/)?.[0];
    if (r.code === 0 && !link) {
      const s = await this.state();
      return s.serving ? { ok: true } : { ok: false, error: "Tailscale didn't report the address as on. Try again in a moment." };
    }
    if (link) return { ok: false, link, error: "Tailscale needs HTTPS turned on for your account first. Open the link, turn it on, then try again." };
    if (/access denied|permission|operator/i.test(out)) {
      return { ok: false, error: IS_LINUX
        ? "This computer's account isn't allowed to change Tailscale settings yet. Open a terminal and run this once: sudo tailscale set --operator=$USER  Then try again."
        : "Tailscale turned the request down. Make sure you're signed in to the Tailscale app, then try again." };
    }
    if (r.code === 127) return { ok: false, error: "Tailscale isn't installed on this computer yet. Use Download Tailscale above, then try again." };
    return { ok: false, error: out.trim().split("\n")[0] || "Tailscale couldn't turn on the address." };
  }

  /** Turns the private address off (when the iPhone connector is disconnected). */
  async unserve(): Promise<void> {
    await this.cli(["serve", "--https=443", "off"], 10_000).catch(() => undefined);
    await this.state().catch(() => undefined);
  }
}
