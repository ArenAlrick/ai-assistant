// Server-sent events: pushes reminders, memory saves and list changes to every open window.
import type { ServerResponse } from "node:http";

export type AppEvent = { type: string; data: unknown };

export class EventHub {
  private clients = new Set<ServerResponse>();
  /** Streams from desktop app windows on this computer (not browser tabs, not the iPhone). */
  private appWindows = new Set<ServerResponse>();
  private heartbeat: NodeJS.Timeout;

  constructor() {
    // A comment line every 25 s keeps proxies (Tailscale) from closing idle streams.
    this.heartbeat = setInterval(() => this.clients.forEach((c) => c.write(": ping\n\n")), 25_000);
    this.heartbeat.unref();
  }
  attach(res: ServerResponse, opts: { appWindow?: boolean } = {}): void {
    res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive", "X-Accel-Buffering": "no" });
    res.write("retry: 3000\n\n");
    this.clients.add(res);
    if (opts.appWindow) this.appWindows.add(res);
    res.on("close", () => (this.clients.delete(res), this.appWindows.delete(res)));
  }
  emit(type: string, data: unknown): void {
    const payload = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of this.clients) c.write(payload);
  }
  get count(): number {
    return this.clients.size;
  }
  /** How many desktop app windows are open right now. */
  get appWindowCount(): number {
    return this.appWindows.size;
  }
  close(): void {
    clearInterval(this.heartbeat);
    for (const c of this.clients) c.end();
  }
}
