// Where coding agents work: the folders you allow, a separate scratch copy (git worktree) per job so
// your own copy is never touched, and a sandbox for the commands they run.
import { execFile, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join, relative, resolve, isAbsolute } from "node:path";
import { expandHome } from "../config.ts";
import { findBash, IS_LINUX, IS_WIN, killTree } from "../platform.ts";

export type RunResult = { code: number; output: string; timedOut: boolean };

/** Run a program (no shell) and collect its output. Never throws; check `code`. */
export function run(cmd: string, args: string[], opts: { cwd: string; timeoutMs?: number; input?: string; env?: NodeJS.ProcessEnv }): Promise<RunResult> {
  return new Promise((done) => {
    const child = execFile(cmd, args, { cwd: opts.cwd, timeout: opts.timeoutMs ?? 120_000, maxBuffer: 20 * 1024 * 1024, env: opts.env ?? process.env }, (err, stdout, stderr) => {
      const e = err as (NodeJS.ErrnoException & { code?: number | string; killed?: boolean }) | null;
      const code = !e ? 0 : typeof e.code === "number" ? e.code : e.code === "ENOENT" ? 127 : 1;
      done({ code, output: `${stdout}${stderr ? (stdout ? "\n" : "") + stderr : ""}`.trim(), timedOut: !!e?.killed });
    });
    if (opts.input !== undefined) child.stdin?.end(opts.input);
  });
}

export async function git(cwd: string, ...args: string[]): Promise<string> {
  const r = await run("git", args, { cwd });
  if (r.code !== 0) throw new Error(`git ${args[0]} failed: ${r.output.slice(0, 500)}`);
  return r.output;
}

/** Allowed folders, with ~ expanded and symlinks resolved. Missing folders are skipped. */
export function allowedRoots(folders: string[]): string[] {
  return folders.map((f) => resolve(expandHome(f.trim()))).filter((f) => existsSync(f)).map((f) => realpathSync(f));
}

export function isInside(path: string, root: string): boolean {
  const rel = relative(root, path);
  return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

/** Throws unless `path` is inside one of the allowed folders. Returns the real path. */
export function checkProjectPath(path: string, folders: string[]): string {
  const abs = resolve(expandHome(path));
  const real = existsSync(abs) ? realpathSync(abs) : abs;
  const roots = allowedRoots(folders);
  if (!roots.some((r) => isInside(real, r))) {
    throw new Error(`${path} isn't in a folder the coding team may use. Allowed: ${folders.join(", ")} (change in Settings > Coding agents).`);
  }
  return real;
}

/** Git projects inside the allowed folders (two levels deep), for the "New job" picker. */
export function listProjects(folders: string[]): { name: string; path: string }[] {
  const out: { name: string; path: string }[] = [];
  const seen = new Set<string>();
  const visit = (dir: string, depth: number) => {
    if (seen.has(dir)) return;
    seen.add(dir);
    if (existsSync(join(dir, ".git"))) return void out.push({ name: basename(dir), path: dir });
    if (depth === 0) return;
    let entries: string[] = [];
    try { entries = readdirSync(dir); } catch { return; }
    for (const e of entries) {
      if (e.startsWith(".") || e === "node_modules") continue;
      const p = join(dir, e);
      try { if (statSync(p).isDirectory()) visit(p, depth - 1); } catch { /* unreadable */ }
    }
  };
  for (const r of allowedRoots(folders)) visit(r, 2);
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "work";

/** Start a new local project folder with git, inside the first allowed folder. */
export async function createProject(name: string, folders: string[]): Promise<string> {
  const roots = allowedRoots(folders);
  if (!roots.length) throw new Error("None of the coding team's folders exist yet. Add one in Settings > Coding agents.");
  const dir = join(roots[0], slugify(name));
  if (existsSync(dir)) throw new Error(`A folder called ${basename(dir)} already exists in ${roots[0]}. Pick it from the project list instead.`);
  mkdirSync(dir, { recursive: true });
  await git(dir, "init", "-b", "main");
  writeFileSync(join(dir, "README.md"), `# ${name}\n`);
  await git(dir, "add", "README.md");
  await commit(dir, "Start the project");
  return dir;
}

/** The branch the project is on (falls back to the default branch for a detached HEAD). */
export async function currentBranch(project: string): Promise<string> {
  const b = (await git(project, "rev-parse", "--abbrev-ref", "HEAD")).trim();
  if (b !== "HEAD") return b;
  const r = await run("git", ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"], { cwd: project });
  return r.code === 0 ? r.output.trim().replace(/^origin\//, "") : "main";
}

export async function addWorktree(project: string, workdir: string, branch: string, base: string): Promise<void> {
  mkdirSync(resolve(workdir, ".."), { recursive: true });
  if (existsSync(workdir)) return; // resuming: the scratch copy is still there
  await run("git", ["worktree", "prune"], { cwd: project }); // forget scratch copies that were deleted by hand
  if (await branchExists(project, branch)) await git(project, "worktree", "add", workdir, branch);
  else await git(project, "worktree", "add", "-b", branch, workdir, base);
}

export async function branchExists(project: string, branch: string): Promise<boolean> {
  return (await run("git", ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`], { cwd: project })).code === 0;
}

export async function removeWorktree(project: string, workdir: string): Promise<void> {
  if (!existsSync(workdir)) return;
  await run("git", ["worktree", "remove", "--force", workdir], { cwd: project });
}

/** Commit everything in the scratch copy with your own git name and email. Returns false if nothing changed. */
export async function commit(dir: string, message: string): Promise<boolean> {
  await git(dir, "add", "-A");
  const staged = await run("git", ["diff", "--cached", "--quiet"], { cwd: dir });
  if (staged.code === 0) return false;
  const r = await run("git", ["commit", "-q", "-m", message], { cwd: dir });
  if (r.code !== 0 && /user\.(name|email)|identity/i.test(r.output)) {
    // No git identity on this computer yet: commit as the assistant rather than fail.
    await git(dir, "-c", "user.name=AI Assistant", "-c", "user.email=assistant@localhost", "commit", "-q", "-m", message);
  } else if (r.code !== 0) throw new Error(`git commit failed: ${r.output.slice(0, 400)}`);
  return true;
}

export async function changedFiles(dir: string, base: string): Promise<{ file: string; added: number; removed: number }[]> {
  const out = await git(dir, "diff", "--numstat", `${base}...HEAD`);
  return out.split("\n").filter(Boolean).map((l) => {
    const [a, r, ...f] = l.split("\t");
    return { file: f.join("\t"), added: Number(a) || 0, removed: Number(r) || 0 };
  });
}

// --- sandbox --------------------------------------------------------------------------------

let sandboxOk: boolean | null = null;

/** Whether bubblewrap works on this computer (it needs unprivileged user namespaces). */
export function sandboxAvailable(): boolean {
  if (process.env.ASSISTANT_NO_SANDBOX === "1" || !IS_LINUX) return false; // bubblewrap is Linux only
  if (sandboxOk === null) {
    const r = spawnSync("bwrap", ["--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "true"], { stdio: "ignore", timeout: 5000 });
    sandboxOk = r.status === 0;
  }
  return sandboxOk;
}

/** Folders tools write their caches to; writable in the sandbox so installs and builds work. */
const CACHE_DIRS = [".npm", ".cache", ".cargo", ".rustup", "go", ".m2", ".gradle", ".nuget", ".local/share/pnpm", ".bun", ".yarn"];

/** Environment for agent commands: yours, minus anything that looks like a secret. */
function agentEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!/KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i.test(k)) env[k] = v;
  env.CI = "1"; // tools skip prompts and watch modes
  env.GIT_TERMINAL_PROMPT = "0";
  return env;
}

/**
 * Run an agent's shell command inside the job's scratch copy. In the sandbox the whole computer is
 * read-only except that folder, /tmp and tool caches; without it, the command runs normally there.
 */
export function runCommand(cmd: string, workdir: string, opts: { timeoutMs?: number; signal?: AbortSignal } = {}): Promise<RunResult> {
  const home = homedir();
  const argv = sandboxAvailable()
    ? ["bwrap", "--ro-bind", "/", "/", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp",
      ...CACHE_DIRS.flatMap((d) => (existsSync(join(home, d)) ? ["--bind", join(home, d), join(home, d)] : [])),
      "--bind", workdir, workdir, "--chdir", workdir, "--die-with-parent", "--", "bash", "-c", cmd]
    : [findBash() ?? "bash", "-c", cmd];
  return new Promise((done) => {
    const child = spawn(argv[0], argv.slice(1), { cwd: workdir, env: agentEnv(), stdio: ["ignore", "pipe", "pipe"], detached: !IS_WIN, windowsHide: true });
    let output = "";
    let timedOut = false;
    const add = (b: Buffer) => {
      output += b.toString("utf8");
      if (output.length > 200_000) output = output.slice(-100_000); // keep the end, where errors are
    };
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    const kill = () => killTree(child);
    const timer = setTimeout(() => { timedOut = true; kill(); }, opts.timeoutMs ?? 600_000);
    opts.signal?.addEventListener("abort", kill, { once: true });
    child.on("error", (e) => { output += String(e); });
    child.on("close", (code) => {
      clearTimeout(timer);
      done({ code: code ?? 1, output: output.trim(), timedOut });
    });
  });
}
