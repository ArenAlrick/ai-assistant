// The desktop app: per-system folders, the link to the app (passwords, pop-ups), the welcome wizard,
// and the Windows and Mac pieces (command checks, network folders).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Server } from "node:http";
import { App } from "../src/app.ts";
import { defaultDirs, REPO_ROOT } from "../src/config.ts";
import { askDesktop, inDesktopApp, setDesktopPortForTests, tellDesktop } from "../src/desktop.ts";
import { createHttpServer } from "../src/http.ts";
import { MemorySecrets, DesktopStore } from "../src/secrets.ts";
import { outsidePath, checkCommand } from "../src/agents/policy.ts";
import { cleanShareConfig } from "../src/netshare.ts";
import { netUseError, parseSftpListing, nativeShareClient, sftpError } from "../src/netshare-native.ts";
import { notify } from "../src/system.ts";

const PORT = 18793;
const base = `http://127.0.0.1:${PORT}`;
let dir: string;
let app: App;
let server: Server;
let secrets: MemorySecrets;

const api = async (path: string, init: RequestInit = {}) => {
  const res = await fetch(base + path, { ...init, headers: { "Content-Type": "application/json", "X-Assistant": "1", ...(init.headers ?? {}) } });
  return { status: res.status, body: await res.json() };
};

before(async () => {
  dir = mkdtempSync(join(tmpdir(), "assistant-desktop-"));
  secrets = new MemorySecrets();
  app = new App({ dbPath: join(dir, "a.db"), skillsDir: join(REPO_ROOT, "skills"), secrets, desktopNotifications: false, profilePath: join(dir, "none.json") });
  server = createHttpServer(app, { port: PORT, webDir: join(dir, "no-web"), version: "test" });
  await new Promise<void>((r) => server.listen(PORT, "127.0.0.1", () => r()));
});

after(() => {
  app.stop();
  server.close();
  setDesktopPortForTests(null);
});

test("each system keeps settings and data in its usual place; Linux keeps the folders it always used", () => {
  assert.deepEqual(defaultDirs("linux", {}, "/home/sam"), { config: "/home/sam/.config/ai-assistant", data: "/home/sam/.local/share/ai-assistant" });
  assert.deepEqual(defaultDirs("linux", { XDG_CONFIG_HOME: "/x/cfg" }, "/home/sam").config, "/x/cfg/ai-assistant");
  const mac = defaultDirs("darwin", {}, "/Users/sam");
  assert.equal(mac.config, "/Users/sam/Library/Application Support/ai-assistant/config");
  assert.equal(mac.data, "/Users/sam/Library/Application Support/ai-assistant/data");
  const win = defaultDirs("win32", { APPDATA: "C:/Users/sam/AppData/Roaming", LOCALAPPDATA: "C:/Users/sam/AppData/Local" }, "C:/Users/sam");
  assert.match(win.config, /Roaming.ai-assistant$/);
  assert.match(win.data, /Local.ai-assistant$/);
});

test("a new install gets the welcome wizard; name and time zone are saved; done never shows it again", async () => {
  let b = (await api("/api/bootstrap")).body;
  assert.equal(b.welcome, true);
  assert.equal(b.system.desktopApp, false);
  assert.equal(b.system.platform, process.platform);

  assert.equal((await api("/api/welcome/about", { method: "POST", body: JSON.stringify({ userName: "", timezone: "America/Chicago" }) })).status, 400);
  assert.equal((await api("/api/welcome/about", { method: "POST", body: JSON.stringify({ userName: "Sam", timezone: "Not/AZone" }) })).status, 400);
  const ok = await api("/api/welcome/about", { method: "POST", body: JSON.stringify({ userName: " Sam ", assistantName: "Pip", timezone: "America/Chicago" }) });
  assert.equal(ok.status, 200);
  const g = app.settings.get().general;
  assert.deepEqual([g.userName, g.assistantName, g.timezone], ["Sam", "Pip", "America/Chicago"]);
  assert.equal((await api("/api/bootstrap")).body.welcome, true, "still no OpenRouter key");

  await api("/api/welcome/done", { method: "POST" });
  b = (await api("/api/bootstrap")).body;
  assert.equal(b.welcome, false);
});

test("an install from before the wizard (named, with a key) never sees it", async () => {
  app.db.setKv("welcome:done", false);
  await secrets.set("openrouter_api_key", "sk-or-test");
  assert.equal((await api("/api/bootstrap")).body.welcome, false);
  assert.equal(app.db.getKv("welcome:done", false), true);
});

test("updates are only offered inside the desktop app", async () => {
  assert.deepEqual((await api("/api/desktop/updates")).body, { state: "unavailable" });
  assert.equal((await api("/api/desktop/updates/check", { method: "POST" })).status, 400);
});

test("login is on by default and the window starts hidden", () => {
  const g = app.settings.get().general;
  assert.equal(g.startAtLogin, true);
  assert.equal(g.openWindowAtLogin, false);
});

test("inside the desktop app: passwords, pop-ups and update checks go through the app", async () => {
  const sent: any[] = [];
  const stored = new Map<string, string>();
  let listener: (e: { data: any }) => void = () => {};
  setDesktopPortForTests({
    postMessage(m) {
      sent.push(m);
      // The app answers secret requests the way desktop/main.ts does.
      if (m.type === "secret") {
        const { op, name, value } = m as any;
        let v: string | null = null;
        if (op === "get") v = stored.get(name) ?? null;
        else if (op === "set") stored.set(name, value);
        else stored.delete(name);
        setTimeout(() => listener({ data: { type: "reply", id: m.id, value: v } }));
      }
      if (m.type === "updateStatus") setTimeout(() => listener({ data: { type: "reply", id: m.id, value: { state: "ready", version: "0.2.9" } } }));
      if (m.type === "boom") setTimeout(() => listener({ data: { type: "reply", id: m.id, error: "storage locked" } }));
    },
    on(_ev, cb) {
      listener = cb;
    },
  });
  assert.equal(inDesktopApp(), true);

  const store = new DesktopStore();
  await store.set("openrouter_api_key", "sk-1");
  assert.equal(await store.get("openrouter_api_key"), "sk-1");
  await store.delete("openrouter_api_key");
  assert.equal(await store.get("openrouter_api_key"), null);
  await assert.rejects(askDesktop("boom"), /storage locked/);
  await assert.rejects(askDesktop("nobody-answers", {}, 50), /didn't answer/);

  notify("Jo's birthday", "In 60 days", { appName: "Pip", sound: true });
  assert.deepEqual(sent.find((m) => m.type === "notify"), { type: "notify", title: "Jo's birthday", body: "In 60 days", appName: "Pip", sound: true });

  assert.deepEqual((await api("/api/desktop/updates")).body, { state: "ready", version: "0.2.9" });
  assert.equal((await api("/api/desktop/updates/install", { method: "POST" })).status, 200);
  assert.ok(sent.some((m) => m.type === "installUpdate"));
  assert.equal((await api("/api/bootstrap")).body.system.desktopApp, true);
  assert.equal(tellDesktop({ type: "show" }), true);

  setDesktopPortForTests(null);
  assert.equal(inDesktopApp(), false);
});

test("Windows: paths outside the project ask first, in any spelling; Git Bash's own folders don't", () => {
  const wd = "C:\\Users\\sam\\code\\app";
  const home = "C:\\Users\\sam";
  const out = (cmd: string) => outsidePath(cmd, wd, "win32", home);
  assert.equal(out("npm test"), null);
  assert.equal(out("cat ./src/x.ts ../app/y"), null);
  assert.equal(out("ls /usr/bin && echo hi > /tmp/x"), null);
  assert.equal(out("cat C:\\Users\\sam\\code\\app\\README.md"), null);
  assert.equal(out("rm -rf C:\\Users\\sam\\Documents"), "C:\\Users\\sam\\Documents");
  assert.equal(out("rm -rf C:/Windows/../Users/sam/Pictures"), "C:/Windows/../Users/sam/Pictures");
  assert.equal(out("rm -rf /c/Users/sam/Desktop"), "/c/Users/sam/Desktop");
  assert.equal(out("cp x /c/Users/sam/code/app/y"), null);
  assert.equal(out("cat ~/secrets.txt"), "~/secrets.txt");
  assert.equal(out("cat ../other/file"), "../other/file");
  assert.equal(out("ls /home/whatever"), "/home/whatever");
});

test("Mac: system folders and Homebrew are fine to read, the home folder asks", () => {
  const out = (cmd: string) => outsidePath(cmd, "/Users/sam/code/app", "darwin", "/Users/sam");
  assert.equal(out("ls /opt/homebrew/bin /Applications/Xcode.app /private/var/folders/x"), null);
  assert.equal(out("cat ~/Documents/taxes.pdf"), "~/Documents/taxes.pdf");
  assert.equal(out("rm /Users/sam/Desktop/x"), "/Users/sam/Desktop/x");
});

test("without a sandbox, a command that names a path outside the project waits for your OK", () => {
  const v = checkCommand("rm -rf ~/Pictures", { workdir: "/home/sam/code/app", mode: "free", sandboxed: false });
  assert.ok(v.allow && v.ask);
  assert.deepEqual(checkCommand("npm test", { workdir: "/home/sam/code/app", mode: "free", sandboxed: false }), { allow: true });
});

test("network folders: NFS is Linux only; Windows and Mac get their own SMB and SFTP clients", () => {
  const nfs = { kind: "nfs", server: "nas.local", share: "/volume1/b", folder: "" };
  assert.equal(cleanShareConfig(nfs, "linux").kind, "nfs");
  assert.throws(() => cleanShareConfig(nfs, "win32"), /only work on Linux/);
  assert.throws(() => cleanShareConfig(nfs, "darwin"), /only work on Linux/);
  const smb = cleanShareConfig({ kind: "smb", server: "nas.local", share: "backups", folder: "AI", user: "sam" }, "win32");
  assert.match(nativeShareClient(smb, "pw").constructor.name, /SmbShare$/);
  const sftp = cleanShareConfig({ kind: "sftp", server: "pi.local", folder: "/home/pi/b", user: "pi" }, "darwin");
  assert.equal(nativeShareClient(sftp, "pw").constructor.name, "SftpCliShare");
});

test("network folders: errors from Windows and sftp read plainly; sftp listings parse", () => {
  const c = cleanShareConfig({ kind: "smb", server: "nas.local", share: "backups", folder: "", user: "sam" }, "win32");
  assert.match(netUseError("System error 86 has occurred.\r\n\r\nThe specified network password is not correct.", c), /user name or password/);
  assert.match(netUseError("System error 53 has occurred.\r\nThe network path was not found.", c), /didn't answer/);
  assert.match(netUseError("System error 67 has occurred.", c), /no share called "backups"/);
  assert.match(sftpError("pi@pi.local: Permission denied (publickey,password).", c), /user name or password/);
  assert.match(sftpError("ssh: connect to host pi.local port 22: Connection refused", c), /didn't answer/);
  const files = parseSftpListing([
    "sftp> ls -l \"/home/pi/b\"",
    "-rw-r--r--    1 pi       pi         192512 Dec 16 03:00 assistant-2026-12-16T03-00-00.db.enc",
    "drwxr-xr-x    2 pi       pi           4096 Dec 15 03:00 old",
    "-rw-r--r--    1 pi       pi            100 Jan  2  2025 notes with spaces.txt",
  ].join("\n"));
  assert.deepEqual(files, [{ name: "assistant-2026-12-16T03-00-00.db.enc", bytes: 192512 }, { name: "notes with spaces.txt", bytes: 100 }]);
});
