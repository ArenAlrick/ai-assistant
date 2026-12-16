// Network folders for backups: SMB (Windows shares, most NAS boxes), NFS and SFTP.
// The app connects by itself through gvfs, the same layer the Files app uses for "Other Locations",
// so nothing needs mounting by hand and no admin password is needed. Every step is a `gio` command
// run against the share's URI (smb://, nfs://, sftp://).
//
// Gotchas, all found by trying it against real servers:
// - `gio mount` asks for the password on stdout and reads the answer from stdin. Its prompts are
//   only flushed when stdout is unbuffered, so it runs under `stdbuf -o0`, with LC_ALL=C so the
//   prompts are in English.
// - SMB always asks "Domain [WORKGROUP]:" before "Password:", even with the user in the URI. A second
//   "Password:" prompt means the first one was wrong.
// - SMB asks for a password even when the server doesn't exist, then fails with "Invalid argument".
//   So the server and port are checked first, which gives a plain error instead.
// - Mount the share itself (smb://user@server/share), never a folder inside it: mounting a
//   sub-folder fails with "No such file or directory".
// - "Location is already mounted" is success. We only unmount what we mounted ourselves, so a share
//   you have open in Files stays open.
// - NFS through gvfs connects from an unprivileged port, so the server's export needs the `insecure`
//   option (on a Synology: "Allow connections from non-privileged ports").
// - The service runs as a systemd user unit; gvfs needs the session bus, which user units get from
//   dbus-user-session (the default on Zorin and Ubuntu).
import { spawn } from "node:child_process";
import { lookup } from "node:dns/promises";
import { Socket } from "node:net";

export type ShareKind = "smb" | "nfs" | "sftp";
export type ShareConfig = {
  kind: ShareKind;
  server: string;  // name or address: nas.local, 192.168.1.20
  share: string;   // SMB: share name. NFS: export path (/volume1/backups). SFTP: unused
  folder: string;  // folder inside the share; for SFTP the full path on the server
  user: string;    // SMB and SFTP
  domain: string;  // SMB only; usually WORKGROUP
  port: number | null;
};
export type RemoteFile = { name: string; bytes: number };

/** Everything backups need from a network folder. Tests swap in a plain local folder. */
export interface ShareClient {
  /** Connect (mount) if needed. `trustNewServer` answers yes when SFTP can't confirm the server's identity
   *  (gvfs accepts a brand-new server on its own; it asks when a known server's key changes). Nightly runs never do. */
  connect(opts?: { trustNewServer?: boolean }): Promise<void>;
  /** Disconnect, if this client did the connecting. */
  disconnect(): Promise<void>;
  ensureFolder(): Promise<void>;
  put(localPath: string, name: string): Promise<void>;
  get(name: string, localPath: string): Promise<void>;
  list(): Promise<RemoteFile[]>;
  remove(name: string): Promise<void>;
  freeBytes(): Promise<number | null>;
}

/** A problem worth showing as is. `newServer` means SFTP wants you to confirm the server first. */
export class ShareError extends Error {
  newServer: boolean;
  constructor(message: string, newServer = false) {
    super(message);
    this.newServer = newServer;
  }
}

export const DEFAULT_PORTS: Record<ShareKind, number> = { smb: 445, nfs: 2049, sftp: 22 };
export const KIND_LABEL: Record<ShareKind, string> = { smb: "SMB", nfs: "NFS", sftp: "SFTP" };

const seg = (p: string) => p.split("/").filter(Boolean).map(encodeURIComponent).join("/");

/** The URI that gets mounted: the share (SMB), the export (NFS) or the server (SFTP). */
export function rootUri(c: ShareConfig): string {
  const port = c.port && c.port !== DEFAULT_PORTS[c.kind] ? `:${c.port}` : "";
  const user = c.user ? `${encodeURIComponent(c.user)}@` : "";
  if (c.kind === "smb") return `smb://${user}${c.server}${port}/${seg(c.share)}`;
  if (c.kind === "nfs") return `nfs://${c.server}${port}/${seg(c.share)}`;
  return `sftp://${user}${c.server}${port}/`;
}

/** The backup folder's URI. */
export function folderUri(c: ShareConfig): string {
  const root = rootUri(c).replace(/\/$/, "");
  const f = seg(c.folder);
  return f ? `${root}/${f}` : root;
}

/** How the location reads in the app: "SMB · nas.local/backups/assistant". */
export function describeShare(c: ShareConfig): string {
  const where = c.kind === "sftp" ? `${c.server}/${seg(c.folder)}` : [c.server, seg(c.share), seg(c.folder)].filter(Boolean).join("/");
  return `${KIND_LABEL[c.kind]} · ${where.replace(/%20/g, " ")}`;
}

/** Checks a config from the wizard and returns it cleaned up, or throws a plain-language error. */
export function cleanShareConfig(raw: any, platform: NodeJS.Platform = process.platform): ShareConfig {
  const kind = raw?.kind;
  if (kind !== "smb" && kind !== "nfs" && kind !== "sftp") throw new ShareError("Pick SMB, NFS or SFTP.");
  if (kind === "nfs" && platform !== "linux") throw new ShareError("NFS network folders only work on Linux. Use SMB or SFTP instead.");
  const str = (v: unknown) => String(v ?? "").trim();
  const c: ShareConfig = {
    kind,
    server: str(raw.server).replace(/^[a-z]+:\/\//i, "").replace(/\/.*$/, ""),
    share: str(raw.share).replace(/^\/+|\/+$/g, ""),
    folder: str(raw.folder).replace(/^\/+|\/+$/g, ""),
    user: str(raw.user),
    domain: str(raw.domain),
    port: raw.port === "" || raw.port == null ? null : Number(raw.port),
  };
  if (!c.server) throw new ShareError("Enter the server's name or address, like nas.local or 192.168.1.20.");
  if (!/^[A-Za-z0-9.\-_\[\]:]+$/.test(c.server)) throw new ShareError("The server name can only have letters, numbers, dots and dashes.");
  if (c.port != null && !(Number.isInteger(c.port) && c.port > 0 && c.port < 65536)) throw new ShareError("The port must be a number from 1 to 65535.");
  if (c.kind !== "sftp" && !c.share) throw new ShareError(c.kind === "smb" ? "Enter the share name, like backups." : "Enter the export path, like /volume1/backups.");
  if (c.kind === "sftp" && !c.folder) throw new ShareError("Enter the full path of the folder on the server, like /home/you/backups.");
  if (c.kind === "sftp" && !c.user) throw new ShareError("Enter the user name you sign in to that computer with.");
  if (c.kind === "nfs") { c.user = ""; c.domain = ""; }
  if (c.kind === "smb" && !c.domain) c.domain = "WORKGROUP";
  if (c.kind !== "smb") c.domain = "";
  if (c.kind === "sftp") c.share = "";
  if ([c.share, c.folder].some((p) => p.split("/").includes(".."))) throw new ShareError("Folder names can't contain \"..\".");
  return c;
}

/** Can we reach the server at all? Turns gvfs's vague errors into plain ones. */
export async function reachable(c: ShareConfig, timeoutMs = 5000): Promise<void> {
  let address: string;
  try {
    address = (await lookup(c.server)).address;
  } catch {
    throw new ShareError(`Couldn't find a computer called "${c.server}" on the network. Check the name, or try its address (like 192.168.1.20).`);
  }
  const port = c.port ?? DEFAULT_PORTS[c.kind];
  await new Promise<void>((resolve, reject) => {
    const s = new Socket();
    const fail = (why: string) => {
      s.destroy();
      reject(new ShareError(`Found ${c.server}, but it ${why} on port ${port} (${KIND_LABEL[c.kind]}). Is ${KIND_LABEL[c.kind]} turned on there?`));
    };
    s.setTimeout(timeoutMs, () => fail("didn't answer"));
    s.once("error", () => fail("turned the connection away"));
    s.connect(port, address, () => (s.destroy(), resolve()));
  });
}

type Run = { code: number; stdout: string; stderr: string };

/** Turns gio's error text into something a person can act on. */
export function plainShareError(text: string, c: ShareConfig): string {
  const msg = (text.match(/gio: [^\n]*?: ([^\n]+)/)?.[1] ?? text.trim().split("\n").pop() ?? "").trim();
  if (/ENOENT|gio: not found|spawn .*ENOENT/i.test(text)) return "This computer is missing the network folder tools. Install them with: sudo apt install gvfs-backends libglib2.0-bin";
  if (/permission denied|access denied|login|authenticat|logon/i.test(msg)) return "The server turned down the user name or password.";
  if (/no such file|not found|doesn.t exist|does not exist|bad network name/i.test(msg)) {
    return c.kind === "sftp" ? "That folder doesn't exist on the server." : `The server has no ${c.kind === "smb" ? "share" : "export"} called "${c.share}", or the folder inside it doesn't exist.`;
  }
  if (/read.only|not permitted|EACCES/i.test(msg)) return "The server lets this account read the folder but not save to it.";
  if (/no space/i.test(msg)) return "The network folder is full.";
  if (/connection refused|timed out|no route|unreachable|could not connect/i.test(msg)) return `${c.server} didn't answer. Is it turned on and on the same network?`;
  if (c.kind === "nfs" && /invalid argument|not supported|mount/i.test(msg)) {
    return `The NFS server refused the connection. Make sure the export allows this computer and has the "insecure" option (on a Synology: "Allow connections from non-privileged ports"). (${msg})`;
  }
  return msg || "Something went wrong talking to the network folder.";
}

/** The real client, through gvfs and `gio`. */
export class GioShare implements ShareClient {
  private c: ShareConfig;
  private password: string;
  private mountedByUs = false;
  constructor(c: ShareConfig, password: string) {
    this.c = c;
    this.password = password;
  }

  private gio(args: string[], timeoutMs = 60_000): Promise<Run> {
    return new Promise((resolve) => {
      const p = spawn("gio", args, { env: { ...process.env, LC_ALL: "C" }, stdio: ["ignore", "pipe", "pipe"] });
      let stdout = "", stderr = "";
      p.stdout.on("data", (d) => (stdout += d));
      p.stderr.on("data", (d) => (stderr += d));
      const t = setTimeout(() => p.kill(), timeoutMs);
      p.on("error", (e) => (clearTimeout(t), resolve({ code: 127, stdout, stderr: String(e) })));
      p.on("close", (code) => (clearTimeout(t), resolve({ code: code ?? 1, stdout, stderr })));
    });
  }
  private async must(args: string[], timeoutMs?: number): Promise<Run> {
    const r = await this.gio(args, timeoutMs);
    if (r.code !== 0) throw new ShareError(plainShareError(r.stderr || r.stdout, this.c));
    return r;
  }
  private uri(name?: string): string {
    return name ? `${folderUri(this.c)}/${encodeURIComponent(name)}` : folderUri(this.c);
  }

  async connect(opts: { trustNewServer?: boolean } = {}): Promise<void> {
    await reachable(this.c);
    const r = await this.mount(opts.trustNewServer ?? false);
    if (r.newServer) {
      throw new ShareError(`Couldn't confirm ${this.c.server} is the computer it says it is: it's new to this computer, or its identity changed since last time. If it's yours, choose "Trust this server".`, true);
    }
    if (r.wrongPassword) throw new ShareError("The server turned down the user name or password.");
    if (r.code === 0) {
      this.mountedByUs = true;
      return;
    }
    if (/already mounted/i.test(r.out)) return;
    throw new ShareError(plainShareError(r.out, this.c));
  }

  /** Runs `gio mount` and answers its questions. */
  private mount(trustNewServer: boolean): Promise<{ code: number; out: string; wrongPassword: boolean; newServer: boolean }> {
    return new Promise((resolve) => {
      const p = spawn("stdbuf", ["-o0", "-e0", "gio", "mount", rootUri(this.c)], { env: { ...process.env, LC_ALL: "C" } });
      let out = "", pending = "", passwords = 0, wrongPassword = false, newServer = false;
      const answer = (s: string) => p.stdin.write(s + "\n");
      const stop = () => (p.stdin.end(), p.kill());
      const onData = (d: Buffer) => {
        out += d;
        pending += d;
        if (!/: $/.test(pending)) return;
        const prompt = pending.trimEnd().split("\n").pop() ?? "";
        const block = pending;
        pending = "";
        if (/^User\b/.test(prompt)) answer(this.c.user);
        else if (/^Domain\b/.test(prompt)) answer(this.c.domain);
        else if (/^Password\b/.test(prompt)) {
          if (++passwords > 1) return (wrongPassword = true, stop());
          answer(this.password);
        } else if (/^Choice\b/.test(prompt)) {
          // A question with numbered choices; for SFTP this is "can't verify the server's identity".
          const choices = [...block.matchAll(/^\[(\d+)\] (.+)$/gm)].map((m) => ({ n: m[1], label: m[2] }));
          const yes = choices.find((ch) => /log in anyway|connect|yes|accept|trust/i.test(ch.label));
          if (trustNewServer && yes) answer(yes.n);
          else return (newServer = true, stop());
        } else stop(); // a question we don't know how to answer
      };
      p.stdout.on("data", onData);
      p.stderr.on("data", onData);
      const t = setTimeout(stop, 45_000);
      p.on("error", (e) => (clearTimeout(t), resolve({ code: 127, out: String(e), wrongPassword, newServer })));
      p.on("close", (code) => (clearTimeout(t), resolve({ code: code ?? 1, out, wrongPassword, newServer })));
    });
  }

  async disconnect(): Promise<void> {
    if (!this.mountedByUs) return;
    this.mountedByUs = false;
    await this.gio(["mount", "-u", rootUri(this.c)]);
  }
  async ensureFolder(): Promise<void> {
    if (!seg(this.c.folder)) return;
    const r = await this.gio(["mkdir", "-p", this.uri()]);
    if (r.code !== 0 && !/exists/i.test(r.stderr)) throw new ShareError(plainShareError(r.stderr, this.c));
  }
  /** Copies under a temporary name, then renames, so a half-copied file never looks like a backup. */
  async put(localPath: string, name: string): Promise<void> {
    const part = `${name}.part`;
    await this.must(["copy", localPath, this.uri(part)], 30 * 60_000);
    await this.gio(["remove", this.uri(name)]); // gio rename won't replace an existing file
    await this.must(["rename", this.uri(part), name]);
  }
  async get(name: string, localPath: string): Promise<void> {
    await this.must(["copy", this.uri(name), localPath], 30 * 60_000);
  }
  async list(): Promise<RemoteFile[]> {
    const r = await this.must(["list", "-l", this.uri()]);
    return r.stdout.split("\n").filter(Boolean).map((line) => {
      const [name, size, type] = line.split("\t");
      return { name, bytes: Number(size) || 0, type };
    }).filter((f) => f.type === "(regular)").map(({ name, bytes }) => ({ name, bytes }));
  }
  async remove(name: string): Promise<void> {
    await this.must(["remove", this.uri(name)]);
  }
  async freeBytes(): Promise<number | null> {
    const r = await this.gio(["info", "-f", "-a", "filesystem::free", this.uri()]);
    const m = r.stdout.match(/filesystem::free: (\d+)/);
    return m ? Number(m[1]) : null;
  }
}
