// GitHub through the GitHub CLI (gh) and your own sign-in on this computer. Only the app calls these,
// and only after you approve: agents themselves can't push or open pull requests.
import { spawn } from "node:child_process";
import { homedir } from "node:os";
import { basename } from "node:path";
import { git, run } from "./workspace.ts";

export type GhStatus = { installed: boolean; signedIn: boolean; login?: string; error?: string };

export async function ghStatus(): Promise<GhStatus> {
  const v = await run("gh", ["--version"], { cwd: homedir(), timeoutMs: 10_000 });
  if (v.code === 127) return { installed: false, signedIn: false, error: `The GitHub CLI isn't installed. ${process.platform === "linux" ? "Install it with: sudo apt install gh" : "Download it from cli.github.com, then try again."}` };
  const u = await run("gh", ["api", "user", "--jq", ".login"], { cwd: homedir(), timeoutMs: 20_000 });
  if (u.code === 0 && u.output.trim()) return { installed: true, signedIn: true, login: u.output.trim() };
  return { installed: true, signedIn: false };
}

export type DeviceLogin = { code: string; url: string; finished: Promise<{ ok: boolean; output: string }> };

/**
 * Start GitHub's browser sign-in. gh prints a one-time code; you enter it at github.com/login/device
 * and gh finishes on its own. Afterwards git uses the same sign-in for pushes.
 */
export function startDeviceLogin(): Promise<DeviceLogin> {
  return new Promise((resolveStart, rejectStart) => {
    const child = spawn("gh", ["auth", "login", "--hostname", "github.com", "--git-protocol", "https", "--web", "--skip-ssh-key", "--scopes", "repo,read:org"],
      { cwd: homedir(), env: { ...process.env, GH_PROMPT_DISABLED: "1" }, stdio: ["pipe", "pipe", "pipe"] });
    let output = "";
    let started = false;
    const onData = (b: Buffer) => {
      output += b.toString("utf8");
      const code = output.match(/one-time code:\s*([A-Z0-9]{4}-[A-Z0-9]{4})/i)?.[1];
      if (code && !started) {
        started = true;
        child.stdin.write("\n"); // "Press Enter to open the browser", when asked
        resolveStart({ code, url: "https://github.com/login/device", finished });
      }
    };
    const finished = new Promise<{ ok: boolean; output: string }>((done) => {
      child.on("close", async (c) => {
        if (c === 0) await run("gh", ["auth", "setup-git"], { cwd: homedir(), timeoutMs: 20_000 });
        done({ ok: c === 0, output });
      });
    });
    child.stdout.on("data", onData);
    child.stderr.on("data", onData);
    child.on("error", (e) => rejectStart(new Error((e as NodeJS.ErrnoException).code === "ENOENT" ? "The GitHub CLI isn't installed. Download it from cli.github.com (on Linux: sudo apt install gh)." : String(e))));
    child.on("close", () => { if (!started) rejectStart(new Error(`GitHub sign-in didn't start: ${output.slice(0, 300)}`)); });
    setTimeout(() => { if (!started) { child.kill(); rejectStart(new Error("GitHub sign-in didn't start in time. Try again.")); } }, 30_000);
  });
}

export async function ghLogout(): Promise<void> {
  await run("gh", ["auth", "logout", "--hostname", "github.com"], { cwd: homedir(), input: "y\n" });
}

export async function hasRemote(dir: string): Promise<boolean> {
  return (await run("git", ["remote", "get-url", "origin"], { cwd: dir })).code === 0;
}

/** Create a private GitHub repo for a project that isn't on GitHub yet. */
export async function createPrivateRepo(project: string): Promise<string> {
  const name = basename(project);
  const r = await run("gh", ["repo", "create", name, "--private", "--source", project, "--remote", "origin"], { cwd: project, timeoutMs: 60_000 });
  if (r.code !== 0) throw new Error(`Couldn't create the GitHub repo: ${r.output.slice(0, 400)}`);
  return r.output.match(/https:\/\/github\.com\/\S+/)?.[0] ?? name;
}

export async function pushBranch(workdir: string, branch: string): Promise<void> {
  const r = await run("git", ["push", "-u", "origin", branch], { cwd: workdir, timeoutMs: 180_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
  if (r.code !== 0) {
    if (/Authentication|could not read Username|403|denied/i.test(r.output)) throw new Error("GitHub refused the push. Sign in again in Settings > Connectors > GitHub.");
    throw new Error(`Push failed: ${r.output.slice(0, 400)}`);
  }
}

/** Push the base branch too when the repo was just created, so the pull request has something to merge into. */
export async function pushBase(project: string, base: string): Promise<void> {
  await run("git", ["push", "-u", "origin", base], { cwd: project, timeoutMs: 180_000, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
}

export async function openPullRequest(workdir: string, o: { branch: string; base: string; title: string; body: string }): Promise<string> {
  const r = await run("gh", ["pr", "create", "--head", o.branch, "--base", o.base, "--title", o.title, "--body-file", "-"], { cwd: workdir, input: o.body, timeoutMs: 60_000 });
  if (r.code !== 0) {
    const existing = r.output.match(/https:\/\/github\.com\/\S+\/pull\/\d+/)?.[0];
    if (existing) return existing; // a pull request for this branch already exists
    throw new Error(`Couldn't open the pull request: ${r.output.slice(0, 400)}`);
  }
  return r.output.match(/https:\/\/github\.com\/\S+\/pull\/\d+/)?.[0] ?? r.output.trim();
}

export { git };
