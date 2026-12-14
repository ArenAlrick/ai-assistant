// Entry point: `node server/src/main.ts` (Node 24 runs TypeScript directly).
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { App } from "./app.ts";
import { DB_PATH, HOST, PORT, REPO_ROOT, SKILLS_DIR, WEB_DIR } from "./config.ts";
import { createHttpServer } from "./http.ts";
import { openSecretStore } from "./secrets.ts";

const version = JSON.parse(readFileSync(join(REPO_ROOT, "package.json"), "utf8")).version as string;
const secrets = await openSecretStore();
const app = new App({ dbPath: DB_PATH, skillsDir: SKILLS_DIR, secrets });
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
});

const shutdown = () => {
  app.stop();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 3000).unref();
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
