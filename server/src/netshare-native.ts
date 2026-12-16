// Network folders for backups on Windows and Mac, where gvfs (see netshare.ts) doesn't exist.
// - SMB on Windows: the share is reached by its \\server\share path after `net use` signs in to it.
// - SMB on a Mac: `mount_smbfs` mounts the share in a folder of the app's own; no admin password needed.
// - SFTP on both: the system's own `sftp` command (built into Windows 10 and later, and every Mac),
//   given the password through SSH_ASKPASS so it never shows on a command line.
// - NFS isn't offered on Windows or Mac.
//
// Gotchas:
// - `net use` takes the password as an argument; it's only visible to this computer's own accounts for
//   the second it runs. Error numbers in its text: 86 or 1326 wrong password, 53 server not found,
//   67 share not found, 5 access denied, 1219 already signed in to that server as someone else (we then
//   use that sign-in).
// - SSH_ASKPASS needs SSH_ASKPASS_REQUIRE=force (OpenSSH 8.4+, which Windows 11 and current macOS have),
//   and a DISPLAY value on older versions, so both are set.
// - The server's identity is kept in the app's own known_hosts file. A new server is only accepted when
//   you choose "Trust this server" (StrictHostKeyChecking=accept-new); otherwise it must already be known.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, statfsSync, writeFileSync, chmodSync } from "node:fs";
import { basename, join } from "node:path";
import { CONFIG_DIR, DATA_DIR } from "./config.ts";
import { DEFAULT_PORTS, reachable, ShareError, type RemoteFile, type ShareClient, type ShareConfig } from "./netshare.ts";

type Run = { code: number; stdout: string; stderr: string };

function runCmd(cmd: string, args: string[], opts: { input?: string; env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<Run> {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { env: opts.env ?? process.env, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    let stdout = "", stderr = "";
    p.stdout.on("data", (d) => (stdout += d));
    p.stderr.on("data", (d) => (stderr += d));
    const t = setTimeout(() => p.kill(), opts.timeoutMs ?? 60_000);
    p.on("error", (e) => (clearTimeout(t), resolve({ code: 127, stdout, stderr: String(e) })));
    p.on("close", (code) => (clearTimeout(t), resolve({ code: code ?? 1, stdout, stderr })));
    p.stdin.end(opts.input ?? "");
  });
}

/** A share that shows up as an ordinary folder once connected (Windows \\server\share, a Mac mount). */
abstract class FolderBackedShare implements ShareClient {
  protected c: ShareConfig;
  protected password: string;
  constructor(c: ShareConfig, password: string) {
    this.c = c;
    this.password = password;
  }
  /** The share's own folder, once connected. */
  protected abstract root(): string;
  abstract connect(opts?: { trustNewServer?: boolean }): Promise<void>;
  abstract disconnect(): Promise<void>;

  protected dir(): string {
    return join(this.root(), ...this.c.folder.split("/").filter(Boolean));
  }
  private wrap<T>(fn: () => T): T {
    try {
      return fn();
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === "ENOENT") throw new ShareError(`The folder "${this.c.folder || "/"}" doesn't exist on the share.`);
      if (code === "EACCES" || code === "EPERM") throw new ShareError("The server lets this account read the folder but not save to it.");
      if (code === "ENOSPC") throw new ShareError("The network folder is full.");
      throw new ShareError((e as Error).message);
    }
  }
  async ensureFolder(): Promise<void> {
    this.wrap(() => mkdirSync(this.dir(), { recursive: true }));
  }
  /** Copies under a temporary name, then renames, so a half-copied file never looks like a backup. */
  async put(localPath: string, name: string): Promise<void> {
    const part = join(this.dir(), `${name}.part`);
    this.wrap(() => {
      copyFileSync(localPath, part);
      renameSync(part, join(this.dir(), name));
    });
  }
  async get(name: string, localPath: string): Promise<void> {
    this.wrap(() => copyFileSync(join(this.dir(), name), localPath));
  }
  async list(): Promise<RemoteFile[]> {
    return this.wrap(() =>
      readdirSync(this.dir(), { withFileTypes: true }).filter((d) => d.isFile()).map((d) => ({ name: d.name, bytes: statSync(join(this.dir(), d.name)).size })),
    );
  }
  async remove(name: string): Promise<void> {
    this.wrap(() => rmSync(join(this.dir(), name), { force: true }));
  }
  async freeBytes(): Promise<number | null> {
    try {
      const s = statfsSync(this.dir());
      return s.bavail * s.bsize;
    } catch {
      return null;
    }
  }
}

/** The right network folder client for this computer. */
export function nativeShareClient(c: ShareConfig, password: string): ShareClient {
  if (c.kind === "sftp") return new SftpCliShare(c, password);
  if (c.kind === "smb") return process.platform === "win32" ? new WindowsSmbShare(c, password) : new MacSmbShare(c, password);
  throw new ShareError("NFS network folders only work on Linux. Use SMB or SFTP instead.");
}

/** Plain-language text for `net use` errors. */
export function netUseError(text: string, c: ShareConfig): string {
  const n = text.match(/System error (\d+)/i)?.[1] ?? text.match(/error (\d+)/i)?.[1];
  if (n === "86" || n === "1326" || /password is not correct|user name or password/i.test(text)) return "The server turned down the user name or password.";
  if (n === "53" || /network path was not found/i.test(text)) return `${c.server} didn't answer. Is it turned on and on the same network?`;
  if (n === "67" || /network name cannot be found/i.test(text)) return `The server has no share called "${c.share}".`;
  if (n === "5" || /access is denied/i.test(text)) return "The server turned this account away from that share.";
  return text.trim().split("\n").filter(Boolean).pop() ?? "Windows couldn't connect to the share.";
}

/** SMB on Windows. */
export class WindowsSmbShare extends FolderBackedShare {
  private signedInByUs = false;
  /** Windows always uses the standard SMB port, so a custom port isn't supported here. */
  private unc(): string {
    return `\\\\${this.c.server}\\${this.c.share.replace(/\//g, "\\")}`;
  }
  protected root(): string {
    return this.unc();
  }
  async connect(): Promise<void> {
    if (this.c.port && this.c.port !== DEFAULT_PORTS.smb) throw new ShareError("Windows can only reach SMB shares on the standard port (445). Leave the port empty.");
    await reachable(this.c);
    const user = this.c.domain && this.c.domain !== "WORKGROUP" ? `${this.c.domain}\\${this.c.user}` : this.c.user;
    const args = ["use", this.unc(), ...(this.c.user ? [this.password, `/user:${user}`] : []), "/persistent:no"];
    const r = await runCmd("net", args, { timeoutMs: 45_000 });
    const out = `${r.stdout}\n${r.stderr}`;
    if (r.code === 0) {
      this.signedInByUs = true;
      return;
    }
    if (/\b(1219|85)\b/.test(out)) return; // already connected (perhaps as you, in File Explorer): use that
    throw new ShareError(netUseError(out, this.c));
  }
  async disconnect(): Promise<void> {
    if (!this.signedInByUs) return;
    this.signedInByUs = false;
    await runCmd("net", ["use", this.unc(), "/delete", "/y"], { timeoutMs: 20_000 });
  }
}

/** SMB on a Mac: mounted in the app's own folder, so it never clashes with shares you open in Finder. */
export class MacSmbShare extends FolderBackedShare {
  private mountedByUs = false;
  private mountPoint(): string {
    const id = createHash("sha256").update(`${this.c.server}/${this.c.share}/${this.c.user}`).digest("hex").slice(0, 12);
    return join(DATA_DIR, "network-folders", id);
  }
  protected root(): string {
    return this.mountPoint();
  }
  private async isMounted(): Promise<boolean> {
    const r = await runCmd("mount", []);
    return r.stdout.includes(` on ${this.mountPoint()} `);
  }
  async connect(): Promise<void> {
    await reachable(this.c);
    if (await this.isMounted()) return;
    mkdirSync(this.mountPoint(), { recursive: true });
    const enc = encodeURIComponent;
    const auth = this.c.user ? `${this.c.domain && this.c.domain !== "WORKGROUP" ? `${enc(this.c.domain)};` : ""}${enc(this.c.user)}:${enc(this.password)}@` : "";
    const port = this.c.port && this.c.port !== DEFAULT_PORTS.smb ? `:${this.c.port}` : "";
    const r = await runCmd("mount_smbfs", ["-N", `//${auth}${this.c.server}${port}/${this.c.share.split("/").map(enc).join("/")}`, this.mountPoint()], { timeoutMs: 45_000 });
    if (r.code === 0) {
      this.mountedByUs = true;
      return;
    }
    const out = `${r.stdout}\n${r.stderr}`;
    if (/authentication error|password|permission denied/i.test(out)) throw new ShareError("The server turned down the user name or password.");
    if (/no such file|not found|share does not exist/i.test(out)) throw new ShareError(`The server has no share called "${this.c.share}".`);
    throw new ShareError(out.trim().split("\n").filter(Boolean).pop() ?? "Couldn't connect to the share.");
  }
  async disconnect(): Promise<void> {
    if (!this.mountedByUs) return;
    this.mountedByUs = false;
    await runCmd("umount", [this.mountPoint()], { timeoutMs: 20_000 });
  }
}

/** Parses `ls -l` lines from sftp into files (directories and links are skipped). */
export function parseSftpListing(text: string): RemoteFile[] {
  const files: RemoteFile[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = line.match(/^-\S+\s+\d+\s+\S+\s+\S+\s+(\d+)\s+\S+\s+\d+\s+[\d:]+\s+(.+)$/);
    if (m) files.push({ name: basename(m[2].trim()), bytes: Number(m[1]) });
  }
  return files;
}

/** Quotes a path for an sftp batch line. */
const q = (p: string) => `"${p.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;

/** SFTP through the system's own sftp command. */
export class SftpCliShare implements ShareClient {
  private c: ShareConfig;
  private password: string;
  private trust = false;
  constructor(c: ShareConfig, password: string) {
    this.c = c;
    this.password = password;
  }

  /** A tiny program sftp runs to get the password (it reads it from this process's environment). */
  private askpass(): string {
    const dir = join(CONFIG_DIR, "ssh");
    mkdirSync(dir, { recursive: true });
    const win = process.platform === "win32";
    const file = join(dir, win ? "askpass.cmd" : "askpass.sh");
    if (!existsSync(file)) {
      writeFileSync(file, win
        ? '@powershell -NoProfile -NonInteractive -Command "[Console]::Out.Write($env:ASSISTANT_SFTP_PASSWORD)"\r\n'
        : '#!/bin/sh\nprintf \'%s\' "$ASSISTANT_SFTP_PASSWORD"\n');
      if (!win) chmodSync(file, 0o700);
    }
    return file;
  }

  /** Runs sftp commands in one session. */
  private async sftp(commands: string[], timeoutMs = 60_000): Promise<Run> {
    const dir = join(CONFIG_DIR, "ssh");
    mkdirSync(dir, { recursive: true });
    const args = [
      "-b", "-",
      "-o", `StrictHostKeyChecking=${this.trust ? "accept-new" : "yes"}`,
      "-o", `UserKnownHostsFile=${join(dir, "known_hosts")}`,
      "-o", "PreferredAuthentications=password,keyboard-interactive,publickey",
      "-o", "NumberOfPasswordPrompts=1",
      "-o", "ConnectTimeout=15",
      ...(this.c.port ? ["-P", String(this.c.port)] : []),
      `${this.c.user}@${this.c.server}`,
    ];
    const env = { ...process.env, SSH_ASKPASS: this.askpass(), SSH_ASKPASS_REQUIRE: "force", DISPLAY: process.env.DISPLAY ?? ":0", ASSISTANT_SFTP_PASSWORD: this.password };
    return runCmd("sftp", args, { input: commands.join("\n") + "\n", env, timeoutMs });
  }
  private async must(commands: string[], timeoutMs?: number): Promise<Run> {
    const r = await this.sftp(commands, timeoutMs);
    if (r.code !== 0) throw new ShareError(sftpError(`${r.stderr}\n${r.stdout}`, this.c));
    return r;
  }
  private path(name?: string): string {
    const base = "/" + this.c.folder.split("/").filter(Boolean).join("/");
    return name ? `${base}/${name}` : base;
  }

  async connect(opts: { trustNewServer?: boolean } = {}): Promise<void> {
    await reachable(this.c);
    this.trust = !!opts.trustNewServer;
    const r = await this.sftp(["pwd"], 45_000);
    this.trust = false; // only the test from the wizard may trust a new server
    if (r.code === 0) return;
    const out = `${r.stderr}\n${r.stdout}`;
    if (/host key verification failed|no .* host key is known|REMOTE HOST IDENTIFICATION HAS CHANGED/i.test(out)) {
      throw new ShareError(`Couldn't confirm ${this.c.server} is the computer it says it is: it's new to this computer, or its identity changed since last time. If it's yours, choose "Trust this server".`, true);
    }
    throw new ShareError(sftpError(out, this.c));
  }
  async disconnect(): Promise<void> {}
  async ensureFolder(): Promise<void> {
    // "-mkdir" ignores "already exists"; make each level so nested folders work.
    const parts = this.c.folder.split("/").filter(Boolean);
    await this.must(parts.map((_, i) => `-mkdir ${q("/" + parts.slice(0, i + 1).join("/"))}`));
  }
  async put(localPath: string, name: string): Promise<void> {
    await this.must([`put ${q(localPath)} ${q(this.path(`${name}.part`))}`, `-rm ${q(this.path(name))}`, `rename ${q(this.path(`${name}.part`))} ${q(this.path(name))}`], 30 * 60_000);
  }
  async get(name: string, localPath: string): Promise<void> {
    await this.must([`get ${q(this.path(name))} ${q(localPath)}`], 30 * 60_000);
  }
  async list(): Promise<RemoteFile[]> {
    const r = await this.must([`ls -l ${q(this.path())}`]);
    return parseSftpListing(r.stdout);
  }
  async remove(name: string): Promise<void> {
    await this.must([`rm ${q(this.path(name))}`]);
  }
  async freeBytes(): Promise<number | null> {
    const r = await this.sftp([`df ${q(this.path())}`]);
    // "Size Used Avail (root) %Capacity" in KiB
    const line = r.stdout.split(/\r?\n/).find((l) => /^\s*\d+\s+\d+\s+\d+/.test(l));
    return line ? Number(line.trim().split(/\s+/)[2]) * 1024 : null;
  }
}

export function sftpError(text: string, c: ShareConfig): string {
  if (/ENOENT|spawn sftp|not recognized/i.test(text)) return "This computer is missing the sftp command (it comes with Windows 10 and later, and with every Mac).";
  if (/permission denied \(|authentication failed|too many authentication failures/i.test(text)) return "The server turned down the user name or password.";
  if (/no such file|not found/i.test(text)) return "That folder doesn't exist on the server.";
  if (/permission denied/i.test(text)) return "The server lets this account read the folder but not save to it.";
  if (/connection refused|timed out|no route|could not resolve/i.test(text)) return `${c.server} didn't answer. Is it turned on and on the same network?`;
  return text.trim().split(/\r?\n/).filter((l) => l && !/^sftp>/.test(l)).pop() ?? "Something went wrong talking to the network folder.";
}
