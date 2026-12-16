import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http, { type Server } from "node:http";
import { App } from "../src/app.ts";
import { createHttpServer } from "../src/http.ts";
import { MemorySecrets } from "../src/secrets.ts";
import { Db } from "../src/db.ts";
import { RemoteAccess, deviceName, readCookie } from "../src/remote.ts";
import { Push, type PushSender } from "../src/push.ts";
import { Tailscale, type TailscaleCli } from "../src/tailscale.ts";

const PORT = 18791;
const HOST = "desk.tail1234.ts.net";
const PIN = "482916";

// Fake `tailscale` command: signed in; `serve --bg` turns serving on.
let serving = false;
const cliCalls: string[][] = [];
const cli: TailscaleCli = async (args) => {
  cliCalls.push(args);
  if (args[0] === "status") return { code: 0, stderr: "", stdout: JSON.stringify({ BackendState: "Running", Self: { DNSName: `${HOST}.`, UserID: 7 }, User: { 7: { LoginName: "someone@example.com" } } }) };
  if (args[0] === "serve" && args[1] === "status") return { code: 0, stderr: "", stdout: serving ? JSON.stringify({ TCP: { 443: { HTTPS: true } }, Web: { [`${HOST}:443`]: { Handlers: { "/": { Proxy: `http://127.0.0.1:${PORT}` } } } } }) : "{}" };
  if (args[0] === "serve" && args[1] === "--bg") return (serving = true), { code: 0, stdout: "", stderr: "" };
  if (args[0] === "serve") return (serving = false), { code: 0, stdout: "", stderr: "" };
  return { code: 1, stdout: "", stderr: "unknown" };
};

// Fake push service: records what was sent; endpoints containing "gone" answer 410.
const pushed: { endpoint: string; payload: any; urgent: boolean }[] = [];
const sender: PushSender = async (sub, payload, _vapid, opts) => {
  pushed.push({ endpoint: sub.endpoint, payload: JSON.parse(payload), urgent: !!opts?.urgent });
  return sub.endpoint.includes("gone") ? 410 : 201;
};

let app: App;
let server: Server;

/** A request as it arrives through `tailscale serve` (from the phone), or from this computer. */
function call(method: string, path: string, opts: { body?: unknown; cookie?: string; local?: boolean; host?: string } = {}) {
  return new Promise<{ status: number; body: any; text: string; cookie: string | null }>((resolve, reject) => {
    const headers: Record<string, string> = { "Content-Type": "application/json", "X-Assistant": "1", "User-Agent": "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari" };
    if (opts.local) headers.Host = `127.0.0.1:${PORT}`;
    else Object.assign(headers, { Host: opts.host ?? HOST, "X-Forwarded-For": "100.101.102.103", "Tailscale-User-Login": "someone@example.com" });
    if (opts.cookie) headers.Cookie = opts.cookie;
    const req = http.request({ host: "127.0.0.1", port: PORT, path, method, headers }, (res) => {
      let text = "";
      res.on("data", (c) => (text += c));
      res.on("end", () => {
        let body: any = null;
        try { body = JSON.parse(text); } catch { /* html */ }
        const set = res.headers["set-cookie"]?.[0] ?? null;
        resolve({ status: res.statusCode!, body, text, cookie: set });
      });
    });
    req.on("error", reject);
    req.end(opts.body === undefined ? undefined : JSON.stringify(opts.body));
  });
}
const cookieOf = (setCookie: string | null) => setCookie!.split(";")[0];

before(async () => {
  app = new App({ dbPath: ":memory:", skillsDir: "skills", secrets: new MemorySecrets(), desktopNotifications: false, profilePath: "/nonexistent", tailscaleCli: cli, pushSender: sender, port: PORT });
  server = createHttpServer(app, { port: PORT, webDir: "/nonexistent", version: "test" });
  await new Promise<void>((r) => server.listen(PORT, "127.0.0.1", () => r()));
});
after(() => {
  app.stop();
  server.close();
});

test("before setup, the phone is told to finish setup on the computer", async () => {
  assert.equal((await call("GET", "/api/health")).status, 403);
  const page = await call("GET", "/");
  assert.equal(page.status, 403);
  assert.match(page.text, /Settings &gt; Connectors &gt; Phone/);
  // A remote request to any other host name is refused outright.
  assert.equal((await call("GET", "/api/health", { host: "evil.example" })).status, 421);
});

test("setup wizard: turns on the private address, checks the PIN, shows a QR code", async () => {
  const c = app.connectors.get("iphone");
  assert.equal((await c.status()).connected, false);
  assert.deepEqual(await c.submit("computer", {}), { next: "pin" });
  assert.ok(cliCalls.some((a) => a.join(" ") === `serve --bg http://127.0.0.1:${PORT}`));
  assert.match((await c.submit("pin", { pin: PIN, confirm: "482917" })).error!, /don't match/);
  assert.match((await c.submit("pin", { pin: "1234", confirm: "1234" })).error!, /6 digits/);
  assert.match((await c.submit("pin", { pin: "111111", confirm: "111111" })).error!, /harder to guess/);
  const r = await c.submit("pin", { pin: PIN, confirm: PIN });
  assert.equal(r.next, "phone");
  const phone = r.steps!.find((s) => s.id === "phone")!;
  assert.match(phone.image!.src, /^data:image\/png;base64,/);
  assert.match(phone.body, new RegExp(`https://${HOST}`));
  assert.equal((await c.submit("home", {})).done, true);
  const st = await c.status();
  assert.equal(st.connected, true);
  assert.equal(st.account, `https://${HOST}`);
  assert.equal(st.detail, "No phones signed in yet");
});

test("setup wizard: Android gets Play Store, Chrome and Install app steps", async () => {
  const c = app.connectors.get("iphone");
  assert.equal(c.name, "Phone");
  const first = c.steps()[0];
  assert.equal(first.id, "kind");
  assert.equal(first.inputs![0].value, "iphone");
  assert.match((await c.submit("kind", { kind: "pixel" })).error!, /Pick iPhone or Android/);
  const r = await c.submit("kind", { kind: "android" });
  assert.equal(r.next, "computer");
  const phone = r.steps!.find((s) => s.id === "phone")!;
  assert.match(phone.title, /Android phone/);
  assert.match(phone.body, /Chrome/);
  assert.match(phone.link!.url, /play\.google\.com/);
  const home = r.steps!.find((s) => s.id === "home")!;
  assert.match(home.body, /Install app/);
  assert.doesNotMatch(home.body, /Safari|Share/);
  // Remembered, and switching back gives the iPhone steps again.
  assert.equal(c.steps()[0].inputs![0].value, "android");
  const back = await c.submit("kind", { kind: "iphone" });
  assert.match(back.steps!.find((s) => s.id === "home")!.body, /Add to Home Screen/);
  assert.match(back.steps!.find((s) => s.id === "phone")!.link!.url, /apps\.apple\.com/);
});

test("the phone needs the PIN for everything but the sign-in screen", async () => {
  const me = await call("GET", "/api/remote/me");
  assert.equal(me.status, 200);
  assert.equal(me.body.remote, true);
  assert.equal(me.body.signedIn, false);
  assert.equal(me.body.pinLength, 6);
  const boot = await call("GET", "/api/bootstrap");
  assert.equal(boot.status, 401);
  assert.equal(boot.body.signIn, true);
  assert.equal((await call("GET", "/api/events")).status, 401);
  // The computer itself never needs it.
  const local = await call("GET", "/api/bootstrap", { local: true });
  assert.equal(local.status, 200);
  assert.equal(local.body.remote, false);
});

test("wrong PINs count down, then sign-in waits 15 minutes", () => {
  const db = new Db(":memory:");
  let now = new Date("2026-12-15T12:00:00Z");
  const r = new RemoteAccess(db, { now: () => now });
  r.setPin(PIN);
  for (let left = 4; left >= 1; left--) {
    const res = r.login("000000");
    assert.equal(res.ok, false);
    assert.match((res as any).error, new RegExp(`${left} tr(y|ies) left`));
  }
  const locked = r.login("000000");
  assert.equal((locked as any).retryAfterSec, 900);
  assert.equal(r.login(PIN).ok, false, "even the right PIN waits");
  now = new Date(now.getTime() + 15 * 60_000 + 1000);
  assert.equal(r.login(PIN).ok, true);
  db.close();
});

test("a sign-in lasts 90 days, and changing the PIN signs every phone out", () => {
  const db = new Db(":memory:");
  let now = new Date("2026-12-15T12:00:00Z");
  const r = new RemoteAccess(db, { now: () => now });
  r.setPin(PIN);
  const a = r.login(PIN, { userAgent: "iPhone" });
  assert.ok(a.ok);
  now = new Date(now.getTime() + 89 * 86_400_000);
  assert.ok(r.session(a.token));
  now = new Date(now.getTime() + 2 * 86_400_000);
  assert.equal(r.session(a.token), null);
  const b = r.login(PIN);
  assert.ok(b.ok);
  r.setPin("703581");
  assert.equal(r.session(b.token), null);
  assert.equal(r.devices().length, 0);
  db.close();
});

let cookie = "";

test("the right PIN gives a secure 90-day cookie; the phone can then use the app", async () => {
  const bad = await call("POST", "/api/remote/login", { body: { pin: "000000" } });
  assert.equal(bad.status, 401);
  assert.match(bad.body.error, /4 tries left/);
  const ok = await call("POST", "/api/remote/login", { body: { pin: PIN } });
  assert.equal(ok.status, 200);
  assert.equal(ok.body.device.name, "iPhone");
  assert.match(ok.cookie!, /HttpOnly/);
  assert.match(ok.cookie!, /Secure/);
  assert.match(ok.cookie!, /SameSite=Strict/);
  assert.match(ok.cookie!, /Max-Age=7776000/);
  cookie = cookieOf(ok.cookie);
  const boot = await call("GET", "/api/bootstrap", { cookie });
  assert.equal(boot.status, 200);
  assert.equal(boot.body.remote, true);
  assert.equal(boot.body.device.name, "iPhone");
  assert.equal((await call("POST", "/api/lists/grocery", { cookie, body: { items: ["milk"] } })).status, 200);
  // Writes still need the app's own header, so other web pages can't post with the cookie.
  const noHeader = await new Promise<number>((resolve) => {
    const req = http.request({ host: "127.0.0.1", port: PORT, path: "/api/lists/grocery", method: "POST", headers: { Host: HOST, "X-Forwarded-For": "100.1.1.1", Cookie: cookie } }, (res) => (res.resume(), resolve(res.statusCode!)));
    req.end("{}");
  });
  assert.equal(noHeader, 403);
});

test("Connectors, the PIN, backups and the desktop window stay on the computer", async () => {
  for (const [m, p] of [["GET", "/api/connectors"], ["POST", "/api/connectors/iphone/disconnect"], ["GET", "/api/backups"], ["POST", "/api/backups/run"],
    ["GET", "/api/remote/devices"], ["POST", "/api/desktop/open"]] as const) {
    assert.equal((await call(m, p, { cookie })).status, 403, `${m} ${p}`);
  }
  assert.equal((await call("PATCH", "/api/settings", { cookie, body: { changes: { "backups.keep": 3 } } })).status, 403);
  assert.equal((await call("PATCH", "/api/settings", { cookie, body: { changes: { "notifications.maxPerDay": 9 } } })).status, 200);
});

test("Home Screen name follows the assistant's name", async () => {
  app.settings.update({ "general.assistantName": "Juniper" });
  const m = await call("GET", "/manifest.webmanifest", { cookie });
  assert.equal(m.body.name, "Juniper");
  assert.equal(m.body.display, "standalone");
});

test("turning on notifications, then reminders go to the phone with a badge count", async () => {
  const key = await call("GET", "/api/push/key", { cookie });
  assert.match(key.body.publicKey, /^[A-Za-z0-9_-]{80,}$/);
  assert.equal(app.settings.get().notifications.phonePush, false);
  const sub = { endpoint: "https://web.push.apple.com/abc", keys: { p256dh: "p", auth: "a" } };
  assert.equal((await call("POST", "/api/push/subscribe", { cookie, body: { subscription: sub } })).status, 200);
  assert.equal(app.settings.get().notifications.phonePush, true, "turning it on from the phone switches the setting on");
  assert.equal((await call("POST", "/api/push/subscribe", { cookie, body: { subscription: { endpoint: "http://x" } } })).status, 400);
  assert.equal(app.remote.devices()[0].notifications, true);

  const noon = new Date("2026-12-16T17:00:00Z"); // midday in Detroit, outside quiet hours
  app.reminders.alert({ key: "t1", kind: "backup", title: "Backup failed", body: "Check the network folder." }, noon);
  app.reminders.tick(noon);
  await new Promise((r) => setTimeout(r, 20));
  const p = pushed.find((x) => x.payload.title === "Backup failed")!; // other reminders may be due that day too
  assert.equal(p.endpoint, sub.endpoint);
  assert.equal(p.payload.title, "Backup failed");
  assert.match(p.payload.url, /^\/today\?nudge=\d+$/);
  assert.ok(p.payload.badge >= 1);
  assert.equal(p.urgent, true, "reminders go out at high priority so a sleeping Android phone shows them");
  assert.equal(p.payload.urgent, undefined, "the priority isn't part of what the phone shows");
  assert.equal(pushed.at(-1)!.payload.badge, app.reminders.active().length);

  // Turned off in Settings: nothing goes to the phone.
  app.settings.update({ "notifications.phonePush": false });
  const before = pushed.length;
  app.reminders.alert({ key: "t2", kind: "backup", title: "Another", body: "x" }, noon);
  app.reminders.tick(noon);
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(pushed.length, before);
  app.settings.update({ "notifications.phonePush": true });

  // The connector's Test button sends a test notification.
  const t = await app.connectors.get("iphone").test();
  assert.match(t.detail!, /Test notification sent to 1 phone/);
  assert.equal(pushed.at(-1)!.urgent, false, "tests stay at normal priority");
});

test("a phone that removed the app stops getting notifications", async () => {
  const db = new Db(":memory:");
  const push = new Push(db, new MemorySecrets(), sender);
  const r = new RemoteAccess(db);
  r.setPin(PIN);
  const s = r.login(PIN);
  assert.ok(s.ok);
  push.subscribe(s.device.id, { endpoint: "https://push.example/gone", keys: { p256dh: "p", auth: "a" } });
  push.subscribe(s.device.id, { endpoint: "https://push.example/ok", keys: { p256dh: "p", auth: "a" } });
  const out = await push.send({ title: "t", body: "b", url: "/" });
  assert.deepEqual(out, { sent: 1, failed: 0, removed: 1 });
  assert.equal(push.count(), 1);
  // Signing the phone out drops its subscription too.
  r.signOut(s.device.id);
  assert.equal(push.count(), 0);
  db.close();
});

test("signing a phone out on the computer ends its session", async () => {
  const devices = (await call("GET", "/api/remote/devices", { local: true })).body;
  assert.equal(devices.length, 1);
  assert.equal(devices[0].tailscaleUser, "someone@example.com");
  assert.equal((await call("DELETE", `/api/remote/devices/${devices[0].id}`, { local: true })).body.ok, true);
  assert.equal((await call("GET", "/api/bootstrap", { cookie })).status, 401);
});

test("disconnecting turns the private address off and forgets the PIN", async () => {
  await app.connectors.get("iphone").disconnect();
  assert.equal(serving, false);
  assert.equal(app.remote.hasPin(), false);
  assert.equal((await app.connectors.get("iphone").status()).connected, false);
});

test("helpers: device names, cookies, serve config", () => {
  assert.equal(deviceName("Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)"), "iPad");
  assert.equal(readCookie("a=1; asst_session=abc%3D; b=2", "asst_session"), "abc=");
  const ts = new Tailscale(8765, cli);
  assert.equal(ts.servesUs(JSON.stringify({ Web: { "x:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:8765" } } } } })), true);
  assert.equal(ts.servesUs(JSON.stringify({ Web: { "x:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:3000" } } } } })), false);
  assert.equal(ts.servesUs("not json"), false);
});
