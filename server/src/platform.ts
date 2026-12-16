// Small helpers that hide the differences between Linux, Windows and macOS.
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";

export const IS_WIN = process.platform === "win32";
export const IS_MAC = process.platform === "darwin";
export const IS_LINUX = process.platform === "linux";

const found = new Map<string, string | null>();

/** Full path of a program on PATH (with Windows' .exe/.cmd endings), or null. */
export function which(cmd: string): string | null {
  if (found.has(cmd)) return found.get(cmd)!;
  const exts = IS_WIN ? ["", ...(process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").map((e) => e.toLowerCase())] : [""];
  let hit: string | null = null;
  for (const dir of (process.env.PATH ?? "").split(delimiter).filter(Boolean)) {
    for (const ext of exts) {
      const p = join(dir, cmd + ext);
      try {
        if (statSync(p).isFile()) { hit = p; break; }
      } catch { /* not here */ }
    }
    if (hit) break;
  }
  found.set(cmd, hit);
  return hit;
}

export const onPath = (cmd: string) => which(cmd) !== null;

/** The first of these paths that exists, else the program found on PATH. */
export function findProgram(name: string, knownPaths: string[]): string | null {
  return knownPaths.find((p) => existsSync(p)) ?? which(name);
}

/**
 * bash for the coding team's commands. Linux and Mac have it; on Windows it comes with Git for
 * Windows (Git Bash), which the coding team needs anyway.
 */
export function findBash(): string | null {
  if (!IS_WIN) return which("bash") ?? "/bin/bash";
  const pf = [process.env.ProgramFiles, process.env["ProgramFiles(x86)"], process.env.LOCALAPPDATA && join(process.env.LOCALAPPDATA, "Programs")].filter(Boolean) as string[];
  const git = which("git");
  // git.exe lives in <Git>\cmd or <Git>\bin; bash.exe is in <Git>\bin.
  const fromGit = git ? [join(git, "..", "..", "bin", "bash.exe")] : [];
  return findProgram("bash", [...fromGit, ...pf.map((p) => join(p, "Git", "bin", "bash.exe"))]);
}

/** Opens a web address or file in the default app. */
export function openExternal(target: string): void {
  const [cmd, args] = IS_WIN ? ["cmd", ["/c", "start", "", target]] : IS_MAC ? ["open", [target]] : ["xdg-open", [target]];
  const child = spawn(cmd as string, args as string[], { detached: !IS_WIN, stdio: "ignore", windowsHide: true });
  child.on("error", () => {});
  child.unref();
}

/** Stops a process and everything it started. */
export function killTree(child: ChildProcess): void {
  if (!child.pid) return;
  try {
    if (IS_WIN) spawnSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    else process.kill(-child.pid, "SIGKILL"); // started with detached: true, so it leads its own group
  } catch {
    /* already gone */
  }
}
