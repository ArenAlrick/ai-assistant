import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { App } from "../src/app.ts";
import { chooseToKeep, PASSPHRASE_KEY, SHARE_PASSWORD_KEY } from "../src/backup.ts";
import { decryptFile, encryptFile, isEncrypted } from "../src/backup-crypto.ts";
import { REPO_ROOT } from "../src/config.ts";
import { cleanShareConfig, describeShare, folderUri, plainShareError, rootUri, ShareError, type ShareClient, type ShareConfig } from "../src/netshare.ts";
import { MemorySecrets } from "../src/secrets.ts";

/** A "network folder" that is just a local folder, with switches to make it fail. */
class FolderShare implements ShareClient {
  static root = "";
  static down = false;
  static newServer = false;
  static connects = 0;
  static passwords: string[] = [];
  private dir: string;
  constructor(c: ShareConfig, password: string) {
    this.dir = join(FolderShare.root, c.server, c.share, c.folder);
    FolderShare.passwords.push(password);
  }
  async connect(o: { trustNewServer?: boolean } = {}) {
    FolderShare.connects++;
    if (FolderShare.down) throw new ShareError("nas.test didn't answer. Is it turned on and on the same network?");
    if (FolderShare.newServer && !o.trustNewServer) throw new ShareError("first time", true);
  }
  async disconnect() {}
  async ensureFolder() { mkdirSync(this.dir, { recursive: true }); }
  async put(local: string, name: string) { copyFileSync(local, join(this.dir, name)); }
  async get(name: string, local: string) { copyFileSync(join(this.dir, name), local); }
  async list() { return existsSync(this.dir) ? readdirSync(this.dir).map((name) => ({ name, bytes: statSync(join(this.dir, name)).size })) : []; }
  async remove(name: string) { rmSync(join(this.dir, name)); }
  async freeBytes() { return 5e9; }
}

const SMB = { kind: "smb", server: "nas.test", share: "backups", folder: "assistant", user: "pat", domain: "", port: "" };

let dir: string;
let app: App;
let restarts = 0;
const PHRASE = "maple syrup on tuesdays";
/** Tests start with a backup passphrase saved, as after the network folder wizard. */
const withPhrase = () => {
  const s = new MemorySecrets();
  s.data.set(PASSPHRASE_KEY, PHRASE);
  return s;
};
const make = (secrets = withPhrase()) => {
  const a = new App({
    dbPath: join(dir, "data", "a.db"), skillsDir: join(REPO_ROOT, "skills"), secrets, desktopNotifications: false,
    profilePath: join(dir, "profile.json"), shareFactory: (c, p) => new FolderShare(c, p), restart: () => (restarts++, true),
  });
  a.settings.update({ "backups.folder": join(dir, "local") });
  return a;
};

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "assistant-backup-"));
  FolderShare.root = join(dir, "net");
  FolderShare.down = false;
  FolderShare.newServer = false;
  FolderShare.connects = 0;
  FolderShare.passwords = [];
  restarts = 0;
  writeFileSync(join(dir, "profile.json"), JSON.stringify({ people: [{ name: "Sam", relation: "son", birthday: "01-22" }] }));
  app = make();
});
afterEach(() => {
  app.stop();
  rmSync(dir, { recursive: true, force: true });
});

test("keeps 14 nightly, plus weekly and monthly backups", () => {
  const names: string[] = [];
  for (let i = 0; i < 400; i++) names.push(`assistant-${new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString().slice(0, 10)}T08-00-00.db`);
  names.push("notes.txt");
  const keep = chooseToKeep(names, { daily: 14, weekly: 8, monthly: 12 });
  assert.ok(keep.has("notes.txt"));
  const nightly = [...keep].filter((n) => n.startsWith("assistant-")).sort();
  // 14 nightly + up to 8 weekly + up to 12 monthly, with overlaps counted once.
  assert.ok(nightly.length >= 14 + 6 && nightly.length <= 14 + 8 + 12, String(nightly.length));
  assert.ok(nightly.includes(names[399]));
  assert.equal(nightly[0].slice(10, 17), "2026-03", "the oldest kept is the newest of 12 months back");
});

test("a backup is one file with the profile inside, and the network folder gets a copy", async () => {
  const saved = await app.backups.saveNetwork(SMB, "pw1");
  assert.ok(saved.ok, saved.message);
  assert.equal(app.backups.network()?.domain, "WORKGROUP");
  const r = await app.backups.run(new Date("2026-12-15T08:00:00Z"));
  assert.equal(r.localError, undefined);
  assert.equal(r.networkError, undefined);
  assert.equal(r.network?.location, "SMB · nas.test/backups/assistant");
  const net = readdirSync(join(dir, "net", "nas.test", "backups", "assistant"));
  assert.deepEqual(net, ["assistant-2026-12-15T08-00-00.db"]);
  // The network copy is encrypted: unreadable as a database until unlocked with the passphrase.
  const sealed = join(dir, "net", "nas.test", "backups", "assistant", net[0]);
  assert.ok(isEncrypted(sealed));
  assert.ok(!readFileSync(sealed).includes(Buffer.from("Sam")), "no plain text in the network copy");
  await decryptFile(sealed, join(dir, "opened.db"), PHRASE);
  const copy = new DatabaseSync(join(dir, "opened.db"));
  assert.match((copy.prepare("SELECT value FROM backup_meta WHERE key='profile'").get() as any).value, /Sam/);
  copy.close();
  assert.ok(FolderShare.passwords.includes("pw1"));
  assert.equal(app.backups.status().lastNetwork?.name, net[0]);
  assert.equal(readdirSync(join(dir, "local")).filter((f) => f.endsWith(".db")).length, 1);
  assert.ok(!isEncrypted(join(dir, "local", readdirSync(join(dir, "local"))[0])), "copies on this computer aren't encrypted");
});

test("network backups need a passphrase: the wizard asks for one, and none is sent without it", async () => {
  const secrets = new MemorySecrets();
  app.stop();
  app = make(secrets);
  const none = await app.backups.saveNetwork(SMB, "pw");
  assert.equal(none.ok, false);
  assert.match(none.message, /passphrase/);
  const short = await app.backups.saveNetwork(SMB, "pw", false, "short");
  assert.match(short.message, /8 characters/);
  const ok = await app.backups.saveNetwork(SMB, "pw", false, PHRASE);
  assert.ok(ok.ok, ok.message);
  assert.equal(await secrets.get(PASSPHRASE_KEY), PHRASE);
  // An empty passphrase later keeps the saved one.
  await app.backups.saveNetwork({ ...SMB, folder: "other" }, "", false, "");
  assert.equal(await secrets.get(PASSPHRASE_KEY), PHRASE);
  // If the passphrase is gone (an older setup), nothing goes to the network and you're told why.
  await secrets.delete(PASSPHRASE_KEY);
  const r = await app.backups.run(new Date("2026-12-15T08:00:00Z"));
  assert.ok(r.local);
  assert.match(r.networkError!, /passphrase/);
  assert.equal(existsSync(join(dir, "net", "nas.test", "backups", "other")) && readdirSync(join(dir, "net", "nas.test", "backups", "other")).length, 0);
});

test("an encrypted backup only opens with the right passphrase", async () => {
  const src = join(dir, "plain.bin");
  writeFileSync(src, Buffer.alloc(300_000, 7));
  await encryptFile(src, join(dir, "sealed.bin"), PHRASE);
  await assert.rejects(decryptFile(join(dir, "sealed.bin"), join(dir, "out.bin"), "wrong phrase here"), /passphrase is different/);
  assert.ok(!existsSync(join(dir, "out.bin")));
  await decryptFile(join(dir, "sealed.bin"), join(dir, "out.bin"), PHRASE);
  assert.ok(readFileSync(join(dir, "out.bin")).equals(readFileSync(src)));
});

test("old network backups are pruned, other files are left alone", async () => {
  await app.backups.saveNetwork(SMB, "pw");
  const net = join(dir, "net", "nas.test", "backups", "assistant");
  writeFileSync(join(net, "my-notes.txt"), "keep me");
  app.settings.update({ "backups.keep": 2, "backups.keepWeekly": 0, "backups.keepMonthly": 0 });
  for (let d = 10; d < 15; d++) await app.backups.run(new Date(`2026-12-${d}T08:00:00Z`));
  assert.deepEqual(readdirSync(net).sort(), ["assistant-2026-12-13T08-00-00.db", "assistant-2026-12-14T08-00-00.db", "my-notes.txt"]);
});

test("a failed network copy keeps the local one, shows the error and sends one alert", async () => {
  await app.backups.saveNetwork(SMB, "pw");
  FolderShare.down = true;
  const r = await app.backups.run(new Date("2026-12-15T08:00:00Z"));
  assert.ok(r.local);
  assert.match(r.networkError!, /didn't answer/);
  assert.equal(app.backups.status().lastError?.where, "network");
  await app.backups.run(new Date("2026-12-15T09:00:00Z"));
  const alerts = app.db.all("SELECT * FROM nudges WHERE kind='backup'");
  assert.equal(alerts.length, 1);
  assert.match(alerts[0].title, /network folder/);
  FolderShare.down = false;
  await app.backups.run(new Date("2026-12-16T08:00:00Z"));
  assert.equal(app.backups.status().lastError, undefined);
});

test("warns when the network folder hasn't had a backup in 3 days", async () => {
  await app.backups.saveNetwork(SMB, "pw");
  await app.backups.run(new Date());
  app.backups.checkStale(new Date(Date.now() + 2 * 86_400_000));
  assert.equal(app.db.all("SELECT * FROM nudges WHERE kind='backup'").length, 0);
  app.backups.checkStale(new Date(Date.now() + 4 * 86_400_000));
  app.backups.checkStale(new Date(Date.now() + 5 * 86_400_000));
  assert.equal(app.db.all("SELECT * FROM nudges WHERE kind='backup'").length, 1);
});

test("the wizard's test reports problems and doesn't save", async () => {
  FolderShare.down = true;
  const r = await app.backups.saveNetwork(SMB, "pw");
  assert.equal(r.ok, false);
  assert.equal(app.backups.network(), null);
  const bad = await app.backups.test({ ...SMB, server: "" });
  assert.match(bad.message, /server's name/);
});

test("SFTP asks before trusting a new server", async () => {
  FolderShare.newServer = true;
  const sftp = { kind: "sftp", server: "box.test", folder: "/home/pat/backups", user: "pat" };
  const first = await app.backups.test(sftp, "pw");
  assert.equal(first.newServer, true);
  const second = await app.backups.saveNetwork(sftp, "pw", true);
  assert.ok(second.ok, second.message);
  assert.equal(second.freeBytes, 5e9);
});

test("an empty password keeps the saved one; turning off forgets it", async () => {
  const secrets = withPhrase();
  app.stop();
  app = make(secrets);
  await app.backups.saveNetwork(SMB, "first");
  await app.backups.saveNetwork({ ...SMB, folder: "other" }, "");
  assert.equal(await secrets.get(SHARE_PASSWORD_KEY), "first");
  assert.equal(app.backups.network()?.folder, "other");
  await app.backups.removeNetwork();
  assert.equal(app.backups.network(), null);
  assert.equal(await secrets.get(SHARE_PASSWORD_KEY), null);
});

test("restore from the network: safety copy first, then the backup is in place after restart", async () => {
  await app.backups.saveNetwork(SMB, "pw");
  app.lists.add("grocery", ["Milk"]);
  app.settings.update({ "general.userName": "Old name" });
  const r = await app.backups.run(new Date("2026-12-14T08:00:00Z"));
  app.lists.add("grocery", ["Eggs"]);
  app.settings.update({ "general.userName": "New name", "backups.time": "04:00" });
  writeFileSync(join(dir, "profile.json"), "{}");

  const res = await app.backups.restore("network", r.network!.name, new Date("2026-12-15T08:00:00Z"));
  assert.equal(res.restarting, true);
  assert.equal(restarts, 1);
  assert.match(res.safetyCopy, /^assistant-before-restore-/);
  assert.ok(existsSync(join(dir, "local", res.safetyCopy)));

  app.stop();
  app = make();
  const items = app.lists.items("grocery").map((i: any) => i.text);
  assert.ok(items.includes("Milk") && !items.includes("Eggs"), items.join());
  assert.equal(app.settings.get().general.userName, "Old name");
  assert.equal(app.settings.get().backups.time, "04:00", "this computer's backup settings are kept");
  assert.ok(app.backups.network(), "the network folder stays set up");
  assert.match(readFileSync(join(dir, "profile.json"), "utf8"), /Sam/);
  assert.equal(app.db.all("SELECT name FROM sqlite_master WHERE name='backup_meta'").length, 0);
  assert.ok(app.db.getKv("backups:restoredAt", null));

  // The safety copy can be restored too, which undoes the restore.
  await app.backups.restore("local", res.safetyCopy);
  app.stop();
  app = make();
  assert.ok(app.lists.items("grocery").some((i: any) => i.text === "Eggs"));
});

test("a damaged or foreign file is refused and nothing changes", async () => {
  mkdirSync(join(dir, "local"), { recursive: true });
  writeFileSync(join(dir, "local", "assistant-2026-12-01T08-00-00.db"), "not a database at all, just text ".repeat(200));
  await assert.rejects(app.backups.restore("local", "assistant-2026-12-01T08-00-00.db"), /damaged|isn't a backup/);
  const other = new DatabaseSync(join(dir, "local", "assistant-2026-12-02T08-00-00.db"));
  other.exec("CREATE TABLE t(x)");
  other.close();
  await assert.rejects(app.backups.restore("local", "assistant-2026-12-02T08-00-00.db"), /isn't an assistant backup/);
  await assert.rejects(app.backups.restore("local", "../a.db"), /isn't a backup/);
  assert.equal(restarts, 0);
  assert.deepEqual(readdirSync(join(dir, "data")).filter((f) => f.includes("restore")), []);
});

test("a fresh install offers a restore until dismissed", () => {
  assert.equal(app.backups.freshInstall(), true);
  app.backups.dismissFreshInstall();
  app.stop();
  app = make();
  assert.equal(app.backups.freshInstall(), false);
});

test("share addresses and plain errors", () => {
  const smb = cleanShareConfig({ ...SMB, server: "smb://nas.test/", folder: "/My Backups/assistant/" });
  assert.equal(rootUri(smb), "smb://pat@nas.test/backups");
  assert.equal(folderUri(smb), "smb://pat@nas.test/backups/My%20Backups/assistant");
  assert.equal(describeShare(smb), "SMB · nas.test/backups/My Backups/assistant");
  const nfs = cleanShareConfig({ kind: "nfs", server: "10.0.0.5", share: "/volume1/backups", folder: "", user: "x" });
  assert.equal(folderUri(nfs), "nfs://10.0.0.5/volume1/backups");
  assert.equal(nfs.user, "");
  const sftp = cleanShareConfig({ kind: "sftp", server: "box", folder: "/home/pat/bk", user: "pat", port: "2222" });
  assert.equal(folderUri(sftp), "sftp://pat@box:2222/home/pat/bk");
  assert.throws(() => cleanShareConfig({ ...SMB, folder: "a/../b" }), /\.\./);
  assert.throws(() => cleanShareConfig({ ...SMB, kind: "ftp" }), /SMB, NFS or SFTP/);
  assert.match(plainShareError("gio: smb://x/: Failed to mount Windows share: Permission denied", smb), /user name or password/);
  assert.match(plainShareError("gio: sftp://x/: Connection refused by server", sftp), /didn't answer/);
  assert.match(plainShareError("gio: nfs://x/: Failed to mount NFS share: Invalid argument", nfs), /insecure/);
});
