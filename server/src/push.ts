// Push notifications to phones (Web Push: iPhone Home Screen apps from iOS 16.4, and Chrome on Android).
// The signing keys (VAPID) are made once: the private half lives in the keyring, the public half in
// the database. Each phone's subscription belongs to its sign-in, so signing a phone out stops its
// notifications too. Apple, like every push service, only sees encrypted payloads.
import { generateVAPIDKeys, sendNotification } from "web-push";
import type { Db } from "./db.ts";
import { nowIso } from "./db.ts";
import type { SecretStore } from "./secrets.ts";

/** `urgent` sends at high priority, so a sleeping Android phone shows it right away instead of
 *  holding it for its next wake-up. Used for reminders; tests and routine pushes stay normal. */
export type PushPayload = { title: string; body: string; url: string; tag?: string; badge?: number; urgent?: boolean };
export type Subscription = { endpoint: string; keys: { p256dh: string; auth: string } };
export type Vapid = { publicKey: string; privateKey: string; subject: string };
/** Sends one push; resolves with the push service's status code. Swapped out in tests. */
export type PushSender = (sub: Subscription, payload: string, vapid: Vapid, opts?: { urgent?: boolean }) => Promise<number>;

// Apple requires a contact URL or mailto: in each push. The project page avoids sharing an email address.
const SUBJECT = "https://github.com/ArenAlrick/ai-assistant";

const defaultSender: PushSender = async (sub, payload, vapid, opts = {}) => {
  const r = await sendNotification(sub, payload, {
    vapidDetails: { subject: vapid.subject, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
    TTL: 12 * 3600, // a reminder older than 12 hours isn't worth showing
    urgency: opts.urgent ? "high" : "normal",
  });
  return r.statusCode;
};

export class Push {
  private db: Db;
  private secrets: SecretStore;
  private sender: PushSender;
  private vapid: Vapid | null = null;

  constructor(db: Db, secrets: SecretStore, sender: PushSender = defaultSender) {
    this.db = db;
    this.secrets = secrets;
    this.sender = sender;
  }

  /** The signing keys, made on first use. */
  async keys(): Promise<Vapid> {
    if (this.vapid) return this.vapid;
    const pub = this.db.getKv<string | null>("push:vapidPublic", null);
    const priv = await this.secrets.get("push_vapid_private");
    if (pub && priv) return (this.vapid = { publicKey: pub, privateKey: priv, subject: SUBJECT });
    const k = generateVAPIDKeys();
    await this.secrets.set("push_vapid_private", k.privateKey);
    this.db.setKv("push:vapidPublic", k.publicKey);
    // Replacing lost keys makes the old subscriptions useless (each phone subscribes again).
    if (pub) this.db.run("DELETE FROM push_subscriptions");
    return (this.vapid = { publicKey: k.publicKey, privateKey: k.privateKey, subject: SUBJECT });
  }

  async publicKey(): Promise<string> {
    return (await this.keys()).publicKey;
  }

  subscribe(sessionId: number, sub: Subscription): void {
    if (!sub?.endpoint || !/^https:\/\//.test(sub.endpoint) || !sub.keys?.p256dh || !sub.keys?.auth) throw new Error("That isn't a valid notification subscription.");
    this.db.run(
      `INSERT INTO push_subscriptions(session_id, endpoint, p256dh, auth, created_at) VALUES(?,?,?,?,?)
       ON CONFLICT(endpoint) DO UPDATE SET session_id=excluded.session_id, p256dh=excluded.p256dh, auth=excluded.auth, failures=0`,
      sessionId, sub.endpoint, sub.keys.p256dh, sub.keys.auth, nowIso(),
    );
  }

  unsubscribe(sessionId: number): number {
    return this.db.run("DELETE FROM push_subscriptions WHERE session_id=?", sessionId).changes;
  }

  count(): number {
    return Number(this.db.get("SELECT COUNT(*) AS n FROM push_subscriptions")?.n ?? 0);
  }

  /** Sends to every subscribed phone (or one sign-in's phones). Gone subscriptions are removed. */
  async send(payload: PushPayload, opts: { sessionId?: number } = {}): Promise<{ sent: number; failed: number; removed: number }> {
    const rows = opts.sessionId === undefined
      ? this.db.all("SELECT id, endpoint, p256dh, auth, failures FROM push_subscriptions")
      : this.db.all("SELECT id, endpoint, p256dh, auth, failures FROM push_subscriptions WHERE session_id=?", opts.sessionId);
    const out = { sent: 0, failed: 0, removed: 0 };
    if (!rows.length) return out;
    const vapid = await this.keys();
    const { urgent, ...shown } = payload;
    const body = JSON.stringify(shown);
    await Promise.all(rows.map(async (r) => {
      let status: number;
      try {
        status = await this.sender({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } }, body, vapid, { urgent });
      } catch (e) {
        status = Number((e as { statusCode?: number }).statusCode ?? 0);
      }
      if (status >= 200 && status < 300) {
        out.sent++;
        this.db.run("UPDATE push_subscriptions SET last_ok_at=?, failures=0 WHERE id=?", nowIso(), r.id);
      } else if (status === 404 || status === 410 || r.failures + 1 >= 10) {
        // The phone removed the app or turned notifications off (or it has failed for days).
        out.removed++;
        this.db.run("DELETE FROM push_subscriptions WHERE id=?", r.id);
      } else {
        out.failed++;
        this.db.run("UPDATE push_subscriptions SET failures=failures+1 WHERE id=?", r.id);
      }
    }));
    return out;
  }
}
