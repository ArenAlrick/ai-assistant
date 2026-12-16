// Rules for the commands coding agents may run. These are guard rails on the command text; the real
// fence is the sandbox (see sandbox.ts), which makes everything outside the job's folder read-only.
import { isAbsolute, relative, resolve, win32 } from "node:path";
import { homedir } from "node:os";

export type CommandMode = "free" | "installs" | "every";
export type Verdict = { allow: true; ask?: string } | { allow: false; reason: string };

/** Commands that are never allowed, whatever the setting. */
const BLOCKED: { re: RegExp; reason: string }[] = [
  { re: /(^|[\s;&|(`$])(sudo|su|doas|pkexec|run0)(\s|$)/, reason: "Agents never run commands as administrator (sudo)." },
  { re: /(^|[\s;&|(`])git\s+(-[^\s]+\s+)*push(\s|$)/, reason: "Agents never push. You approve pushes on the Agents tab." },
  { re: /(^|[\s;&|(`])gh(\s|$)/, reason: "Agents don't use the GitHub CLI. Pull requests are opened after you approve them." },
  { re: /(^|[\s;&|(`])git\s+(-[^\s]+\s+)*(remote|config)\s+(add|set-url|--global|--system)/, reason: "Agents don't change git remotes or global git settings." },
  { re: /(^|[\s;&|(`])(shutdown|reboot|poweroff|halt|systemctl|loginctl|crontab|mkfs[\w.]*|dd)(\s|$)/, reason: "That command affects the whole computer." },
  { re: /(^|[\s;&|(`])(chmod|chown)\s+(-[^\s]+\s+)*[0-7]*\s*(\/|~)(\s|$)/, reason: "That changes permissions outside the project." },
  { re: /(^|[\s;&|(`])rm\s+(-[^\s]+\s+)*(\/|~|\$HOME|\.\.)(\/)?(\s|$)/, reason: "That would delete files outside the project." },
  { re: /:\(\)\s*\{\s*:\|:&\s*\};:/, reason: "That's a fork bomb." },
];

/** Package installs: asked about when the setting is "Ask only for installs". */
const INSTALL = /(^|[\s;&|(`])(npm\s+(i|install|add|ci)|pnpm\s+(i|install|add)|yarn(\s+(add|install))?(\s|$)|bun\s+(add|install|i)|pip3?\s+install|python3?\s+-m\s+pip\s+install|uv\s+(add|pip\s+install)|poetry\s+add|cargo\s+(add|install)|go\s+(get|install)|gem\s+install|bundle(\s+install)?(\s|$)|composer\s+(require|install)|dotnet\s+add|apt(-get)?\s|brew\s+install|snap\s+install|flatpak\s+install)/;

/** Paths that are fine to name even though they are outside the project (tools and throwaway space). */
const READ_OK = ["/usr", "/bin", "/sbin", "/lib", "/lib64", "/opt", "/etc", "/dev/null", "/dev/stdout", "/dev/stderr", "/tmp", "/proc/self"];
/** The same on a Mac: system tools, Homebrew and the per-user temp folders. */
const READ_OK_MAC = [...READ_OK, "/System", "/Library", "/Applications", "/private/tmp", "/private/var/folders", "/var/folders", "/opt/homebrew"];
/** Git Bash's own folders on Windows (they live inside Git's install folder). */
const GIT_BASH_OK = ["/usr", "/bin", "/tmp", "/dev", "/etc", "/proc", "/mingw64", "/mingw32"];

/** Does the command name a path outside the project folder (other than tools and temp space)? */
export function outsidePath(cmd: string, workdir: string, platform: NodeJS.Platform = process.platform, home = homedir()): string | null {
  if (platform === "win32") return outsidePathWindows(cmd, workdir, home);
  const ok = platform === "darwin" ? READ_OK_MAC : READ_OK;
  const tokens = cmd.match(/(?:^|[\s=<>'"(])((?:~|\.\.|\/)[^\s'";|&)<>]*)/g) ?? [];
  for (const raw of tokens) {
    const t = raw.replace(/^[\s=<>'"(]/, "");
    if (/^\/\//.test(t) || /^\/[a-z]+:/i.test(t)) continue; // URLs and regex-ish fragments
    const abs = t.startsWith("~") ? resolve(home, t.slice(1).replace(/^\//, "")) : isAbsolute(t) ? resolve(t) : resolve(workdir, t);
    if (ok.some((p) => abs === p || abs.startsWith(p + "/"))) continue;
    const rel = relative(workdir, abs);
    if (rel.startsWith("..") || isAbsolute(rel)) return t;
  }
  return null;
}

/**
 * Windows, where commands run in Git Bash: paths can be written C:\\x, C:/x or /c/x, and Git Bash's
 * own folders (/usr, /tmp) are fine. Anything else outside the project, or in the home folder, asks.
 */
function outsidePathWindows(cmd: string, workdir: string, home: string): string | null {
  const W = win32;
  const env = process.env;
  const ok = [env.ProgramFiles, env["ProgramFiles(x86)"], env.SystemRoot, env.TEMP, env.TMP].filter(Boolean).map((p) => W.resolve(p!).toLowerCase());
  const tokens = cmd.match(/(?:^|[\s=<>'"(])((?:~|\.\.|\/|[A-Za-z]:[\\/]|%USERPROFILE%|\$HOME|\$USERPROFILE)[^\s'";|&)<>]*)/gi) ?? [];
  for (const raw of tokens) {
    const t = raw.replace(/^[\s=<>'"(]/, "");
    if (/^\/\//.test(t)) continue; // URLs
    let abs: string;
    const drive = t.match(/^\/([a-zA-Z])(\/.*)?$/);
    if (drive) abs = W.resolve(`${drive[1].toUpperCase()}:\\`, (drive[2] ?? "").replace(/^\//, ""));
    else if (t.startsWith("/")) {
      if (GIT_BASH_OK.some((p) => t === p || t.startsWith(p + "/"))) continue;
      if (/^\/[a-z]+:/i.test(t)) continue; // regex-ish fragments
      return t;
    } else if (/^(~|%USERPROFILE%|\$HOME|\$USERPROFILE)/i.test(t)) abs = W.resolve(home, t.replace(/^(~|%USERPROFILE%|\$HOME|\$USERPROFILE)[\\/]?/i, ""));
    else abs = W.resolve(workdir, t);
    const lower = abs.toLowerCase();
    if (ok.some((p) => lower === p || lower.startsWith(p + "\\"))) continue;
    const rel = W.relative(W.resolve(workdir), abs);
    if (rel.startsWith("..") || W.isAbsolute(rel)) return t;
  }
  return null;
}

/**
 * Decide whether an agent may run a command. `ask` means the job pauses for your OK first.
 * With a working sandbox, paths outside the project are read-only anyway, so they aren't asked about.
 */
export function checkCommand(cmd: string, opts: { workdir: string; mode: CommandMode; sandboxed: boolean }): Verdict {
  const c = cmd.trim();
  if (!c) return { allow: false, reason: "Empty command." };
  for (const b of BLOCKED) if (b.re.test(c)) return { allow: false, reason: b.reason };
  if (opts.mode === "every") return { allow: true, ask: "Run this command?" };
  if (!opts.sandboxed) {
    const out = outsidePath(c, opts.workdir);
    if (out) return { allow: true, ask: `This command touches ${out}, which is outside the project. Run it?` };
  }
  if (opts.mode === "installs" && INSTALL.test(c)) return { allow: true, ask: "This installs packages. Run it?" };
  return { allow: true };
}

export const isInstall = (cmd: string) => INSTALL.test(cmd);
