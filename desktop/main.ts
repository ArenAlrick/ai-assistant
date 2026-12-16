// The desktop app: one installable program for Linux, Windows and Mac.
//
// It runs the assistant's service (server/) in a background process using the Node.js that comes
// inside Electron, shows the UI in its own window, keeps an icon by the clock so it stays running
// when the window is closed, starts at login, shows pop-ups, keeps passwords in the system's
// protected storage (Windows and Mac), and installs updates from GitHub Releases.
//
// Layout once packaged (see stage.mjs): <app>/desktop/main.js (this file),
// <app>/server/dist/main.js (the service), <app>/web/build (the UI), <app>/skills.
import { app, BrowserWindow, dialog, Menu, nativeImage, Notification, safeStorage, shell, Tray, utilityProcess, type UtilityProcess } from "electron";
import electronUpdater from "electron-updater";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { defaultDirs } from "../server/src/config.ts";

const { autoUpdater } = electronUpdater;
const IS_WIN = process.platform === "win32";
const IS_MAC = process.platform === "darwin";
const IS_LINUX = process.platform === "linux";
const APP_ID = "ai-assistant";
const RELEASES = "https://github.com/ArenAlrick/ai-assistant/releases";
const ROOT = app.getAppPath();
const dirs = defaultDirs(process.platform, process.env, homedir());
const CONFIG_DIR = process.env.ASSISTANT_CONFIG_DIR ?? dirs.config;
const ICON = join(ROOT, "web", "build", "icon-512.png");

// --- one copy at a time --------------------------------------------------------------------------
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}
app.setAppUserModelId("com.arenalrick.aiassistant"); // Windows pop-ups need it to show the app's name

const startedHidden = process.argv.includes("--hidden") || (IS_MAC && app.getLoginItemSettings().wasOpenedAtLogin);
let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let service: UtilityProcess | null = null;
let port = 8765;
let serviceReady = false;
let quitting = false;
let login = { startAtLogin: true, openWindowAtLogin: false, name: "" };
let windowWanted = !startedHidden;

function appName(): string {
  return login.name || "AI Assistant";
}

// --- the window ----------------------------------------------------------------------------------
function showWindow(): void {
  windowWanted = true;
  if (!serviceReady) return; // it opens as soon as the service is up
  if (!win) {
    win = new BrowserWindow({
      width: 1280,
      height: 880,
      minWidth: 380,
      minHeight: 480,
      title: appName(),
      icon: ICON,
      show: false,
      autoHideMenuBar: true,
      backgroundColor: "#2c282c",
      webPreferences: { contextIsolation: true, sandbox: true, nodeIntegration: false },
    });
    const origin = `http://127.0.0.1:${port}`;
    // Links that open a new tab (Google sign-in, OpenRouter, help pages) go to your normal browser.
    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/.test(url)) void shell.openExternal(url);
      return { action: "deny" };
    });
    win.webContents.on("will-navigate", (e, url) => {
      if (!url.startsWith(origin)) {
        e.preventDefault();
        if (/^https?:/.test(url)) void shell.openExternal(url);
      }
    });
    win.on("close", (e) => {
      if (quitting) return;
      e.preventDefault(); // closing hides it; the assistant keeps running by the clock
      win?.hide();
    });
    win.on("closed", () => (win = null));
    win.once("ready-to-show", () => win?.show());
    void win.loadURL(`${origin}/?app=1`);
    return;
  }
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

// --- icon by the clock ---------------------------------------------------------------------------
function trayMenu(): void {
  if (!tray) return;
  const u = updateStatus;
  const items: Electron.MenuItemConstructorOptions[] = [
    { label: `Open ${appName()}`, click: showWindow },
    { type: "separator" },
  ];
  if (u.state === "ready") items.push({ label: `Restart to update (version ${u.version})`, click: installUpdate });
  else if (u.state === "manual") items.push({ label: `Download version ${u.version}…`, click: () => void shell.openExternal(u.url ?? RELEASES) });
  else items.push({ label: "Check for updates", enabled: app.isPackaged && u.state !== "checking" && u.state !== "downloading", click: () => void checkForUpdates(true) });
  items.push({ type: "separator" }, { label: "Quit", click: () => app.quit() });
  tray.setContextMenu(Menu.buildFromTemplate(items));
  tray.setToolTip(appName());
}

function makeTray(): void {
  const img = nativeImage.createFromPath(ICON).resize({ width: IS_MAC ? 18 : 22, height: IS_MAC ? 18 : 22 });
  tray = new Tray(img);
  tray.on("click", showWindow); // Windows and some Linux desktops; others open the menu
  trayMenu();
}

// --- pop-ups -------------------------------------------------------------------------------------
function notify(title: string, body: string, sound: boolean): void {
  if (!Notification.isSupported()) return;
  const n = new Notification({ title, body, icon: ICON, silent: !sound });
  n.on("click", showWindow);
  n.show();
}

// --- passwords (Windows and Mac; Linux keeps using its keyring through secret-tool) ---------------
const SECRETS_FILE = join(CONFIG_DIR, "secrets.enc.json");
function readSecrets(): Record<string, string> {
  try {
    return JSON.parse(readFileSync(SECRETS_FILE, "utf8"));
  } catch {
    return {};
  }
}
function writeSecrets(data: Record<string, string>): void {
  mkdirSync(CONFIG_DIR, { recursive: true });
  writeFileSync(`${SECRETS_FILE}.tmp`, JSON.stringify(data, null, 2), { mode: 0o600 });
  renameSync(`${SECRETS_FILE}.tmp`, SECRETS_FILE);
}
function secret(op: string, name: string, value?: string): string | null {
  if (!safeStorage.isEncryptionAvailable()) throw new Error("This computer's protected password storage isn't available.");
  const data = readSecrets();
  if (op === "get") return data[name] ? safeStorage.decryptString(Buffer.from(data[name], "base64")) : null;
  if (op === "set") data[name] = safeStorage.encryptString(String(value ?? "")).toString("base64");
  else if (op === "delete") delete data[name];
  writeSecrets(data);
  return null;
}

// --- start at login ------------------------------------------------------------------------------
function applyLoginItem(): void {
  if (!app.isPackaged) return; // a development copy never adds itself
  if (!IS_LINUX) {
    app.setLoginItemSettings({ openAtLogin: login.startAtLogin, args: ["--hidden"] });
    return;
  }
  const file = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "autostart", `${APP_ID}.desktop`);
  if (!login.startAtLogin) {
    rmSync(file, { force: true });
    return;
  }
  const exe = process.env.APPIMAGE ?? process.execPath;
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(file, [
    "[Desktop Entry]",
    "Type=Application",
    "Name=AI Assistant",
    "Comment=Starts your assistant when you log in",
    `Exec="${exe.replace(/"/g, '\\"')}" --hidden`,
    `Icon=${APP_ID}`,
    "X-GNOME-Autostart-enabled=true",
    "X-GNOME-Autostart-Delay=5",
    "",
  ].join("\n"));
}

// --- moving over from the older Linux install (setup.sh) -----------------------------------------
// The data folders are the same, so memories, lists and sign-ins carry over by themselves. What has
// to go is the old background service (it would hold the same port) and its app-menu launcher (it
// would hide this app's own). Done once.
function migrateOldLinuxInstall(): void {
  if (!IS_LINUX || !app.isPackaged) return;
  const done = join(CONFIG_DIR, "desktop-app-migrated");
  if (existsSync(done)) return;
  const cfg = process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config");
  const unit = join(cfg, "systemd", "user", `${APP_ID}.service`);
  if (existsSync(unit)) {
    spawnSync("systemctl", ["--user", "disable", "--now", `${APP_ID}.service`], { stdio: "ignore", timeout: 20_000 });
    rmSync(unit, { force: true });
    spawnSync("systemctl", ["--user", "daemon-reload"], { stdio: "ignore", timeout: 20_000 });
  }
  const launcher = join(process.env.XDG_DATA_HOME ?? join(homedir(), ".local", "share"), "applications", `${APP_ID}.desktop`);
  if (existsSync(launcher) && readFileSync(launcher, "utf8").includes("start-assistant.sh")) rmSync(launcher, { force: true });
  // The old login item ran start-assistant.sh; applyLoginItem() writes the new one over it.
  mkdirSync(CONFIG_DIR, { recursive: true });
  writeFileSync(done, new Date().toISOString() + "\n");
}

/** Settings setup.sh recorded for the old service that still apply (which secret store, the port). */
function linuxEnvFile(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (const line of readFileSync(join(CONFIG_DIR, "env"), "utf8").split("\n")) {
      const m = line.match(/^(ASSISTANT_(?:SECRETS|PORT))=(.*)$/);
      if (m) out[m[1]] = m[2].trim();
    }
  } catch {
    /* a new install */
  }
  return out;
}

// --- the service ---------------------------------------------------------------------------------
let crashes: number[] = [];

function startService(): void {
  const env: Record<string, string> = { ...(process.env as Record<string, string>), ...(IS_LINUX ? linuxEnvFile() : { ASSISTANT_SECRETS: "desktop" }) };
  delete env.ELECTRON_RUN_AS_NODE;
  port = Number(env.ASSISTANT_PORT ?? 8765);
  service = utilityProcess.fork(join(ROOT, "server", "dist", "main.js"), [], {
    serviceName: "AI Assistant service",
    env,
    execArgv: ["--max-semi-space-size=1"],
    stdio: "pipe",
  });
  const log = (d: Buffer) => process.stdout.write(d);
  service.stdout?.on("data", log);
  service.stderr?.on("data", log);
  service.on("message", onServiceMessage);
  service.on("exit", (code) => {
    service = null;
    serviceReady = false;
    if (quitting) return;
    if (code === 75) return startService(); // a restore was staged: start again right away
    if (code === 2) {
      dialog.showErrorBox("AI Assistant", `Another program is using port ${port}, so the assistant can't start. If an older copy of the assistant is running, stop it and open the app again.`);
      return app.quit();
    }
    const now = Date.now();
    crashes = [...crashes.filter((t) => now - t < 60_000), now];
    if (crashes.length >= 5) {
      dialog.showErrorBox("AI Assistant", "The assistant keeps stopping. Quit the app and open it again; if it still happens, check for an update.");
      return;
    }
    setTimeout(startService, 3000);
  });
}

type Msg = { type: string; id?: number; [k: string]: any };

function reply(id: number | undefined, value: unknown, error?: string): void {
  if (id !== undefined) service?.postMessage({ type: "reply", id, value, error });
}

async function onServiceMessage(m: Msg): Promise<void> {
  try {
    switch (m.type) {
      case "ready":
        port = m.port ?? port;
        serviceReady = true;
        if (windowWanted) showWindow();
        return;
      case "login":
        login = { startAtLogin: m.startAtLogin !== false, openWindowAtLogin: !!m.openWindowAtLogin, name: String(m.name ?? "") };
        if (startedHidden && login.openWindowAtLogin) windowWanted = true;
        applyLoginItem();
        trayMenu();
        win?.setTitle(appName());
        if (windowWanted && serviceReady && !win) showWindow();
        return;
      case "notify":
        return notify(String(m.title), String(m.body), !!m.sound);
      case "show":
        return showWindow();
      case "secret":
        return reply(m.id, secret(m.op, m.name, m.value));
      case "updateStatus":
        return reply(m.id, updateStatus);
      case "checkUpdates":
        return reply(m.id, await checkForUpdates(true));
      case "installUpdate":
        return installUpdate();
    }
  } catch (e) {
    reply(m.id, null, (e as Error).message);
  }
}

// --- updates -------------------------------------------------------------------------------------
type UpdateStatus = { state: string; version?: string; percent?: number; error?: string; url?: string; current: string };
let updateStatus: UpdateStatus = { state: app.isPackaged ? "idle" : "unavailable", current: app.getVersion() };

function setUpdate(s: Partial<UpdateStatus>): void {
  updateStatus = { ...s, state: s.state ?? updateStatus.state, current: app.getVersion() } as UpdateStatus;
  service?.postMessage({ type: "update", ...updateStatus });
  trayMenu();
}

autoUpdater.autoDownload = !IS_MAC; // a Mac can't install an unsigned update by itself
autoUpdater.autoInstallOnAppQuit = !IS_MAC;
autoUpdater.on("checking-for-update", () => setUpdate({ state: "checking" }));
autoUpdater.on("update-not-available", () => setUpdate({ state: "none" }));
autoUpdater.on("update-available", (info) => {
  if (IS_MAC) {
    const url = `${RELEASES}/tag/v${info.version}`;
    setUpdate({ state: "manual", version: info.version, url });
    notify(`Version ${info.version} is out`, "Open Settings > About to download it.", false);
  } else setUpdate({ state: "downloading", version: info.version, percent: 0 });
});
autoUpdater.on("download-progress", (p) => setUpdate({ state: "downloading", version: updateStatus.version, percent: p.percent }));
autoUpdater.on("error", (e) => setUpdate({ state: "error", error: plainUpdateError(e) }));
autoUpdater.on("update-downloaded", async (info) => {
  setUpdate({ state: "ready", version: info.version });
  if (win?.isVisible()) {
    const r = await dialog.showMessageBox(win, {
      type: "info",
      title: "Update ready",
      message: `Version ${info.version} is ready. Restart now?`,
      detail: "It takes a few seconds, and nothing you've saved is lost. If you choose Later, it installs the next time the app restarts.",
      buttons: ["Restart now", "Later"],
      defaultId: 0,
      cancelId: 1,
    });
    if (r.response === 0) installUpdate();
  } else {
    const n = new Notification({ title: "Update ready", body: `Version ${info.version} is ready. Click to restart now, or it installs the next time the app restarts.`, icon: ICON });
    n.on("click", installUpdate);
    n.show();
  }
});

function plainUpdateError(e: Error): string {
  const msg = String(e?.message ?? e);
  if (/ENOTFOUND|ECONNREFUSED|ETIMEDOUT|net::/i.test(msg)) return "Couldn't reach GitHub. It tries again later.";
  if (/404|latest.*\.yml/i.test(msg)) return "No published version was found yet.";
  return msg.split("\n")[0].slice(0, 200);
}

async function checkForUpdates(manual = false): Promise<UpdateStatus> {
  if (!app.isPackaged) return updateStatus;
  if (updateStatus.state === "ready" || updateStatus.state === "downloading") return updateStatus;
  try {
    await autoUpdater.checkForUpdates();
  } catch (e) {
    setUpdate({ state: "error", error: plainUpdateError(e as Error) });
  }
  if (manual && updateStatus.state === "checking") await new Promise((r) => setTimeout(r, 1500));
  return updateStatus;
}

function installUpdate(): void {
  if (updateStatus.state !== "ready") return;
  quitting = true;
  stopService().then(() => autoUpdater.quitAndInstall(false, true));
}

// --- quitting ------------------------------------------------------------------------------------
/** Asks the service to finish what it's writing and stop; forces it after 4 seconds. */
function stopService(): Promise<void> {
  const s = service;
  if (!s) return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(() => (s.kill(), resolve()), 4000);
    s.once("exit", () => (clearTimeout(t), resolve()));
    s.postMessage({ type: "shutdown" });
  });
}

app.on("before-quit", (e) => {
  if (service) {
    e.preventDefault();
    quitting = true;
    void stopService().then(() => app.quit());
    return;
  }
  quitting = true;
});
app.on("second-instance", () => showWindow());
app.on("activate", () => showWindow()); // clicking the Dock icon on a Mac
app.on("window-all-closed", () => {
  /* keep running by the clock */
});

app.whenReady().then(() => {
  if (IS_MAC) app.dock?.setIcon(ICON);
  Menu.setApplicationMenu(IS_MAC ? Menu.buildFromTemplate([{ role: "appMenu" }, { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" }]) : null);
  migrateOldLinuxInstall();
  makeTray();
  startService();
  if (app.isPackaged) {
    setTimeout(() => void checkForUpdates(), 30_000);
    setInterval(() => void checkForUpdates(), 6 * 60 * 60 * 1000);
  }
});
