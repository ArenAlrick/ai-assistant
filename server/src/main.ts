// Entry point: `node server/src/main.ts` (Node 24 runs TypeScript directly).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { App } from "./app.ts";
import { DB_PATH, HOST, PORT, REPO_ROOT, SKILLS_DIR, WEB_DIR } from "./config.ts";
import { createHttpServer } from "./http.ts";
import { inDesktopApp, onDesktop, tellDesktop } from "./desktop.ts";
import { openSecretStore } from "./secrets.ts";

const version = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")).version as string;
const secrets = await openSecretStore();
// After a restore is staged, whoever keeps us running (the desktop app, or systemd with
// Restart=on-failure) starts us again, and the new start swaps the backup in before the database
// opens. Run by hand (npm run dev), you restart it yourself.
const restart = () => {
  if (!process.env.INVOCATION_ID && !inDesktopApp()) return false;
  setTimeout(() => {
    app.stop();
    server.close();
    process.exit(75);
  }, 500);
  return true;
};
const app = new App({ dbPath: DB_PATH, skillsDir: SKILLS_DIR, secrets, restart });
const server = createHttpServer(app, { port: PORT, webDir: WEB_DIR, version });

server.on("error", (e: NodeJS.ErrnoException) => {
  if (e.code === "EADDRINUSE") {
    console.error(`Port ${PORT} is already in use. Is the assistant already running? Try ./start-assistant.sh`);
    process.exit(2);
  }
  throw e;
});

server.listen(PORT, HOST, () => {
  console.log(`Assistant ${version} listening on http://${HOST}:${PORT} (db ${DB_PATH})`);
  app.start();
  tellDesktop({ type: "ready", port: PORT });
});

// In the desktop app: it follows the login settings, and its update news reaches open windows.
if (inDesktopApp()) {
  const sendLogin = () => {
    const g = app.settings.get().general;
    tellDesktop({ type: "login", startAtLogin: g.startAtLogin !== false, openWindowAtLogin: !!g.openWindowAtLogin, name: g.assistantName || "" });
  };
  sendLogin();
  app.settings.onChange(sendLogin);
  onDesktop("update", (m) => app.events.emit("update", m));
}

const shutdown = () => {
  app.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};
process.on("SIGTERM", shutdown);
onDesktop("shutdown", shutdown); // the desktop app is quitting or installing an update
process.on("SIGINT", shutdown);
