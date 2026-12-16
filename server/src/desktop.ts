// The link to the desktop app. When the service runs inside the installed app (an Electron utility
// process), it can ask the app to show a pop-up, bring its window forward, keep a password in the
// system's protected storage, or check for updates. Run on its own (npm run dev, the old systemd
// service), there is no link and everything falls back to what the service does by itself.

type Message = { type: string; id?: number; [k: string]: unknown };
type ParentPort = { postMessage(m: Message): void; on(ev: "message", cb: (e: { data: Message }) => void): void };

let port: ParentPort | null = (process as any).parentPort ?? null;
let nextId = 1;
const waiting = new Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();
const handlers = new Map<string, (m: Message) => void>();

function listen(p: ParentPort) {
  p.on("message", (e) => {
    const m = e.data;
    if (m?.type === "reply" && typeof m.id === "number") {
      const w = waiting.get(m.id);
      if (!w) return;
      waiting.delete(m.id);
      clearTimeout(w.timer);
      if (m.error) w.reject(new Error(String(m.error)));
      else w.resolve(m.value);
      return;
    }
    handlers.get(m?.type)?.(m);
  });
}
if (port) listen(port);

/** True when running inside the installed desktop app. */
export function inDesktopApp(): boolean {
  return port !== null;
}

/** Tells the app something; no answer expected. */
export function tellDesktop(m: Message): boolean {
  if (!port) return false;
  port.postMessage(m);
  return true;
}

/** Asks the app something and waits for its answer. */
export function askDesktop<T = unknown>(type: string, body: Record<string, unknown> = {}, timeoutMs = 15_000): Promise<T> {
  if (!port) return Promise.reject(new Error("Not running in the desktop app."));
  const id = nextId++;
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      waiting.delete(id);
      reject(new Error("The desktop app didn't answer."));
    }, timeoutMs);
    waiting.set(id, { resolve, reject, timer });
    port!.postMessage({ ...body, type, id });
  });
}

/** Handles a message the app sends on its own (like "update ready"). */
export function onDesktop(type: string, handler: (m: Message) => void): void {
  handlers.set(type, handler);
}

/** Tests plug in a fake app. */
export function setDesktopPortForTests(p: ParentPort | null): void {
  port = p;
  if (p) listen(p);
}
