// Remote access (an iPhone or Android phone): a 6-digit PIN signs a phone in for 90 days. The computer itself never
// needs the PIN. Only a hash of the PIN is stored (scrypt), and only a hash of each phone's session
// token, so a copy of the database can't be used to sign in.
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { Db } from "./db.ts";
import { nowIso } from "./db.ts";

export const SESSION_COOKIE = "asst_session";
export const PIN_LENGTH = 6;
export const SESSION_DAYS = 90;
export const MAX_TRIES = 5;
export const LOCKOUT_MINUTES = 15;

export type Device = { id: number; name: string; tailscaleUser: string | null; createdAt: string; lastSeenAt: string; expiresAt: string; notifications: boolean };
export type LoginResult = { ok: true; token: string; device: Device } | { ok: false; error: string; retryAfterSec?: number; triesLeft?: number };

type PinRecord = { salt: string; hash: string; setAt: string };
type Lockout = { fails: number; until: string | null };

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const hashPin = (pin: string, salt: string) => scryptSync(pin, Buffer.from(salt, "hex"), 32).toString("hex");

/** "iPhone", "iPad", "Mac" ... from a browser's User-Agent, for the signed-in phones list. */
export function deviceName(ua: string | undefined): string {
  const s = ua ?? "";
  if (/iPhone/.test(s)) return "iPhone";
  if (/iPad/.test(s)) return "iPad";
  if (/Android/.test(s)) return "Android phone";
  if (/Macintosh/.test(s)) return "Mac";
  if (/Windows/.test(s)) return "Windows computer";
  if (/Linux/.test(s)) return "Linux computer";
  return "Device";
}

export class RemoteAccess {
  private db: Db;
  private now: () => Date;
  private changeFns: (() => void)[] = [];

  constructor(db: Db, opts: { now?: () => Date } = {}) {
    this.db = db;
    this.now = opts.now ?? (() => new Date());
  }

  onChange(fn: () => void): void {
    this.changeFns.push(fn);
  }
  private changed(): void {
    for (const f of this.changeFns) f();
  }

  hasPin(): boolean {
    return !!this.db.getKv<PinRecord | null>("remote:pin", null);
  }

  /** Sets or changes the PIN. Changing it signs out every phone, so each one has to use the new PIN. */
  setPin(pin: string): { signedOut: number } {
    const p = String(pin ?? "").trim();
    if (!new RegExp(`^\\d{${PIN_LENGTH}}$`).test(p)) throw new Error(`The PIN must be ${PIN_LENGTH} digits.`);
    if (/^(\d)\1+$/.test(p) || "0123456789".includes(p) || "9876543210".includes(p)) throw new Error("Pick a PIN that's harder to guess than a repeated or counting number.");
    const salt = randomBytes(16).toString("hex");
    this.db.setKv("remote:pin", { salt, hash: hashPin(p, salt), setAt: nowIso(this.now()) } satisfies PinRecord);
    this.db.setKv("remote:lockout", { fails: 0, until: null } satisfies Lockout);
    const signedOut = this.signOutAll();
    this.changed();
    return { signedOut };
  }

  /** Turns remote access off: forgets the PIN and signs out every phone. */
  clear(): void {
    this.db.run("DELETE FROM kv WHERE key IN ('remote:pin','remote:lockout')");
    this.signOutAll();
    this.changed();
  }

  /** Seconds until PIN entry opens again after too many wrong tries (0 when open). */
  lockedFor(): number {
    const l = this.db.getKv<Lockout>("remote:lockout", { fails: 0, until: null });
    if (!l.until) return 0;
    return Math.max(0, Math.ceil((new Date(l.until).getTime() - this.now().getTime()) / 1000));
  }

  login(pin: string, info: { userAgent?: string; tailscaleUser?: string | null } = {}): LoginResult {
    const rec = this.db.getKv<PinRecord | null>("remote:pin", null);
    if (!rec) return { ok: false, error: "Remote access isn't set up yet. Set a PIN on the computer in Settings > Connectors > Phone." };
    const wait = this.lockedFor();
    if (wait > 0) return { ok: false, error: `Too many wrong PINs. Try again in ${Math.ceil(wait / 60)} minutes.`, retryAfterSec: wait };
    const given = Buffer.from(hashPin(String(pin ?? "").trim(), rec.salt), "hex");
    if (!timingSafeEqual(given, Buffer.from(rec.hash, "hex"))) {
      const l = this.db.getKv<Lockout>("remote:lockout", { fails: 0, until: null });
      const fails = (l.until ? 0 : l.fails) + 1;
      if (fails >= MAX_TRIES) {
        const until = new Date(this.now().getTime() + LOCKOUT_MINUTES * 60_000);
        this.db.setKv("remote:lockout", { fails: 0, until: nowIso(until) } satisfies Lockout);
        return { ok: false, error: `Too many wrong PINs. Try again in ${LOCKOUT_MINUTES} minutes.`, retryAfterSec: LOCKOUT_MINUTES * 60 };
      }
      this.db.setKv("remote:lockout", { fails, until: null } satisfies Lockout);
      const left = MAX_TRIES - fails;
      return { ok: false, error: `That PIN isn't right. ${left} ${left === 1 ? "try" : "tries"} left.`, triesLeft: left };
    }
    this.db.setKv("remote:lockout", { fails: 0, until: null } satisfies Lockout);
    const token = randomBytes(32).toString("base64url");
    const now = this.now();
    const expires = new Date(now.getTime() + SESSION_DAYS * 86_400_000);
    const { lastId } = this.db.run(
      "INSERT INTO remote_sessions(token_hash, name, tailscale_user, created_at, last_seen_at, expires_at) VALUES(?,?,?,?,?,?)",
      sha256(token), deviceName(info.userAgent), info.tailscaleUser ?? null, nowIso(now), nowIso(now), nowIso(expires),
    );
    this.changed();
    return { ok: true, token, device: this.devices().find((d) => d.id === lastId)! };
  }

  /** The signed-in device for a session token, or null when it's unknown or past its 90 days. */
  session(token: string | null | undefined): Device | null {
    if (!token) return null;
    const row = this.db.get("SELECT id, expires_at, last_seen_at FROM remote_sessions WHERE token_hash=?", sha256(token));
    if (!row) return null;
    const now = this.now();
    if (new Date(row.expires_at).getTime() <= now.getTime()) {
      this.db.run("DELETE FROM remote_sessions WHERE id=?", row.id);
      return null;
    }
    // Record when the phone was last used, at most every 5 minutes.
    if (now.getTime() - new Date(row.last_seen_at).getTime() > 5 * 60_000) this.db.run("UPDATE remote_sessions SET last_seen_at=? WHERE id=?", nowIso(now), row.id);
    return this.devices().find((d) => d.id === row.id) ?? null;
  }

  devices(): Device[] {
    this.db.run("DELETE FROM remote_sessions WHERE expires_at<=?", nowIso(this.now()));
    return this.db.all(
      `SELECT s.id, s.name, s.tailscale_user, s.created_at, s.last_seen_at, s.expires_at,
              EXISTS(SELECT 1 FROM push_subscriptions p WHERE p.session_id=s.id) AS notifications
       FROM remote_sessions s ORDER BY s.last_seen_at DESC`,
    ).map((r) => ({
      id: r.id, name: r.name, tailscaleUser: r.tailscale_user, createdAt: r.created_at, lastSeenAt: r.last_seen_at, expiresAt: r.expires_at, notifications: !!r.notifications,
    }));
  }

  signOut(id: number): boolean {
    const n = this.db.run("DELETE FROM remote_sessions WHERE id=?", id).changes > 0;
    if (n) this.changed();
    return n;
  }

  signOutAll(): number {
    return this.db.run("DELETE FROM remote_sessions").changes;
  }
}

/** Reads one cookie from a Cookie header. */
export function readCookie(header: string | undefined, name: string): string | null {
  for (const part of (header ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}

export function sessionCookie(token: string): string {
  return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${SESSION_DAYS * 86_400}`;
}
export const clearedCookie = `${SESSION_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=0`;
