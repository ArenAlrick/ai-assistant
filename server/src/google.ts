// Google: one sign-in for Google Calendar (read only) and Gmail (send only).
//
// Sign-in is Google's official OAuth for desktop apps. The owner makes their own free Google Cloud
// project and pastes its client ID and secret (a desktop app's "secret" isn't really secret, but it
// stays in the keyring anyway). Google sends the browser back to this app on 127.0.0.1, which is
// the "loopback" flow Google supports for desktop apps. PKCE and a random state protect it.
//
// What the app may do (chosen by the owner): read calendars, send email. It can't read the inbox or
// change events. Tokens and client details live in the keyring, never in the database or the repo.
import { createHash, randomBytes } from "node:crypto";
import type { Db } from "./db.ts";
import { nowIso } from "./db.ts";
import type { SecretStore } from "./secrets.ts";
import type { CalendarEvent } from "./skylight.ts";
import { parseYmd, zonedToUtc } from "./time.ts";

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const CAL_API = "https://www.googleapis.com/calendar/v3";
const GMAIL_API = "https://gmail.googleapis.com/gmail/v1";
export const SCOPE_CALENDAR = "https://www.googleapis.com/auth/calendar.readonly";
export const SCOPE_GMAIL = "https://www.googleapis.com/auth/gmail.send";
const SCOPES = ["openid", "email", SCOPE_CALENDAR, SCOPE_GMAIL];
const SECRET = "google_auth";
export const CONFIG_KEY = "connector:google";
const CACHE_MS = 10 * 60_000;

/** What's kept in the keyring. */
type Auth = { clientId: string; clientSecret: string; refreshToken: string; accessToken: string; expiresAt: number };
export type GoogleCalendarInfo = { id: string; name: string; color: string | null; primary: boolean; suggested: boolean };
export type GoogleConfig = { account: string; clientId: string; calendars: { id: string; name: string; color: string | null }[]; connectedAt: string };

export class GoogleError extends Error {
  status?: number;
  constructor(message: string, status?: number) {
    super(message);
    this.status = status;
  }
}

/** One plain sentence for any Google failure. */
export function googleError(e: unknown): string {
  const err = e as GoogleError;
  if (err?.status === 401 || /invalid_grant/.test(String(err?.message))) return "Google didn't accept the saved sign-in (it may have been removed in your Google account). Open Settings > Connectors and choose Switch account to sign in again.";
  if (err?.status === 403) return "Google refused that request. Make sure the Google Calendar API and Gmail API are turned on in your Google Cloud project, then try again.";
  if (err?.status === 429) return "Google asked us to slow down. It'll try again later.";
  if (err?.status && err.status >= 500) return "Google's servers had a problem. It'll try again later.";
  const msg = String(err?.message ?? e);
  if (/fetch failed|ENOTFOUND|ECONNRESET|ETIMEDOUT|network/i.test(msg)) return "Couldn't reach Google (no internet?). It'll try again later.";
  return msg.length > 200 ? msg.slice(0, 200) + "…" : msg;
}

const b64url = (b: Buffer) => b.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

/** Google's own calendars (holidays, birthdays, moon phases) live under this domain. */
const isGoogleOwned = (id: string) => /@group\.v\.calendar\.google\.com$/.test(id);

/** A sign-in that's under way: Google hasn't sent the browser back yet, or it has and we hold new tokens. */
type Pending = {
  clientId: string; clientSecret: string;
  state?: string; verifier?: string; redirectUri?: string;
  auth?: Auth; email?: string; calendars?: GoogleCalendarInfo[]; error?: string;
};

export class Google {
  private db: Db;
  private secrets: SecretStore;
  private fetchImpl: Fetch;
  private auth: Auth | null = null;
  private cache = new Map<string, { at: number; events: CalendarEvent[] }>();
  private onSignedIn: () => void = () => {};
  /** The sign-in in progress. The current account stays until the wizard's last step. */
  pending: Pending | null = null;

  constructor(db: Db, secrets: SecretStore, fetchImpl: Fetch) {
    this.db = db;
    this.secrets = secrets;
    this.fetchImpl = fetchImpl;
  }

  /** Called when Google sends the browser back, so the wizard can move on by itself. */
  onBrowserReturn(fn: () => void): void {
    this.onSignedIn = fn;
  }

  config(): GoogleConfig | null {
    return this.db.getKv<GoogleConfig | null>(CONFIG_KEY, null);
  }

  // ---------- sign-in ----------

  /** Step 1: remember the client ID and secret the owner pasted. */
  startSignIn(clientId: string, clientSecret: string): void {
    this.pending = { clientId, clientSecret };
  }

  /** The Google page to send the browser to. Each call makes a fresh state and PKCE verifier. */
  authorizeUrl(redirectUri: string): string {
    const p = this.pending;
    if (!p) throw new GoogleError("Start from the first step of Connect Google in Settings > Connectors.");
    p.state = b64url(randomBytes(24));
    p.verifier = b64url(randomBytes(48));
    p.redirectUri = redirectUri;
    p.auth = undefined;
    p.error = undefined;
    const q = new URLSearchParams({
      client_id: p.clientId, redirect_uri: redirectUri, response_type: "code", scope: SCOPES.join(" "),
      access_type: "offline", prompt: "consent", include_granted_scopes: "true", state: p.state,
      code_challenge: b64url(createHash("sha256").update(p.verifier).digest()), code_challenge_method: "S256",
    });
    return `${AUTH_URL}?${q}`;
  }

  /** Google sent the browser back. Returns a sentence for the page the browser lands on. */
  async finishSignIn(q: URLSearchParams): Promise<{ ok: boolean; message: string }> {
    const p = this.pending;
    const fail = (message: string) => {
      if (p) p.error = message;
      this.onSignedIn();
      return { ok: false, message };
    };
    if (!p?.state || q.get("state") !== p.state) return { ok: false, message: "This sign-in link is old or didn't come from this app. Go back to the app and choose Sign in with Google again." };
    if (q.get("error")) return fail(q.get("error") === "access_denied" ? "You cancelled the Google sign-in. Go back to the app and try again when you're ready." : `Google said: ${q.get("error")}`);
    const code = q.get("code");
    if (!code) return fail("Google didn't send a sign-in code. Go back to the app and try again.");
    try {
      const t = await this.tokenRequest({
        grant_type: "authorization_code", code, client_id: p.clientId, client_secret: p.clientSecret,
        redirect_uri: p.redirectUri!, code_verifier: p.verifier!,
      });
      const granted = String(t.scope ?? "").split(" ");
      const missing = [granted.includes(SCOPE_CALENDAR) ? "" : "see your calendars", granted.includes(SCOPE_GMAIL) ? "" : "send email"].filter(Boolean);
      if (missing.length) return fail(`Google didn't give permission to ${missing.join(" or ")}. Go back to the app, sign in again, and leave every box checked on Google's permission page.`);
      if (!t.refresh_token) return fail("Google didn't send a long-term sign-in. Go back to the app and sign in again.");
      p.auth = { clientId: p.clientId, clientSecret: p.clientSecret, refreshToken: t.refresh_token, accessToken: t.access_token, expiresAt: Date.now() + Number(t.expires_in ?? 3600) * 1000 };
      p.email = emailFromIdToken(t.id_token) ?? "Google account";
      p.calendars = await this.listCalendars(p.auth);
      p.state = undefined; // one use only
      this.onSignedIn();
      return { ok: true, message: `Signed in as ${p.email}. You can close this tab and go back to the app.` };
    } catch (e) {
      return fail(googleError(e));
    }
  }

  /** Last step: keep the new sign-in and the chosen calendars. Replaces any earlier account only now. */
  async completeSignIn(calendarIds: string[]): Promise<GoogleConfig> {
    const p = this.pending;
    if (!p?.auth || !p.calendars) throw new GoogleError("Sign in with Google first.");
    const config = this.saveCalendars(p.email ?? "Google account", p.clientId, p.calendars, calendarIds);
    await this.secrets.set(SECRET, JSON.stringify(p.auth));
    this.auth = p.auth;
    this.pending = null;
    return config;
  }

  /** Change which calendars are read, without signing in again. */
  async chooseCalendars(calendarIds: string[]): Promise<GoogleConfig> {
    const cfg = this.config();
    if (!cfg) throw new GoogleError("Google isn't connected.");
    return this.saveCalendars(cfg.account, cfg.clientId, await this.calendars(), calendarIds);
  }

  private saveCalendars(account: string, clientId: string, all: GoogleCalendarInfo[], ids: string[]): GoogleConfig {
    const picked = all.filter((c) => ids.includes(c.id));
    if (!picked.length) throw new GoogleError("Pick at least one calendar.");
    const prev = this.config();
    const config: GoogleConfig = {
      account, clientId, calendars: picked.map(({ id, name, color }) => ({ id, name, color })),
      connectedAt: prev?.account === account ? prev.connectedAt : nowIso(),
    };
    this.db.setKv(CONFIG_KEY, config);
    this.cache.clear();
    return config;
  }

  /** The client ID and secret of the saved sign-in, so Switch account can reuse them. */
  async savedClient(): Promise<{ clientId: string; clientSecret: string } | null> {
    const a = await this.loadAuth().catch(() => null);
    return a ? { clientId: a.clientId, clientSecret: a.clientSecret } : null;
  }

  async disconnect(): Promise<void> {
    const auth = await this.loadAuth().catch(() => null);
    // Tell Google too, so the app disappears from the account's "third-party access" list.
    if (auth) await this.fetchImpl(REVOKE_URL, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: auth.refreshToken }).toString() }).catch(() => undefined);
    await this.secrets.delete(SECRET);
    this.db.setKv(CONFIG_KEY, null);
    this.auth = null;
    this.pending = null;
    this.cache.clear();
  }

  // ---------- tokens and requests ----------

  private async tokenRequest(form: Record<string, string>): Promise<any> {
    const res = await this.fetchImpl(TOKEN_URL, {
      method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams(form).toString(),
    });
    const body: any = await res.json().catch(() => ({}));
    if (!res.ok) {
      if (body.error === "invalid_client") throw new GoogleError("Google didn't recognize the client ID and secret. Check you copied both from the Desktop app client, then try again.", 400);
      if (body.error === "invalid_grant") throw new GoogleError("invalid_grant", 401);
      throw new GoogleError(body.error_description ?? body.error ?? `Google sign-in failed (${res.status})`, res.status);
    }
    return body;
  }

  private async loadAuth(): Promise<Auth> {
    if (this.auth) return this.auth;
    const raw = await this.secrets.get(SECRET);
    if (!raw) throw new GoogleError("Google isn't connected.");
    return (this.auth = JSON.parse(raw) as Auth);
  }

  private async accessToken(auth: Auth, force = false): Promise<string> {
    if (!force && auth.expiresAt - 60_000 > Date.now()) return auth.accessToken;
    const t = await this.tokenRequest({ grant_type: "refresh_token", refresh_token: auth.refreshToken, client_id: auth.clientId, client_secret: auth.clientSecret });
    auth.accessToken = t.access_token;
    auth.expiresAt = Date.now() + Number(t.expires_in ?? 3600) * 1000;
    if (t.refresh_token) auth.refreshToken = t.refresh_token;
    if (auth === this.auth) await this.secrets.set(SECRET, JSON.stringify(auth));
    return auth.accessToken;
  }

  private async request(url: string, init: RequestInit = {}, auth?: Auth): Promise<any> {
    const a = auth ?? (await this.loadAuth());
    for (let attempt = 0; ; attempt++) {
      const token = await this.accessToken(a, attempt > 0);
      const res = await this.fetchImpl(url, { ...init, headers: { ...(init.headers as Record<string, string> ?? {}), Authorization: `Bearer ${token}` } });
      if (res.status === 401 && attempt === 0) continue; // token revoked early: refresh once
      const body: any = await res.json().catch(() => ({}));
      if (!res.ok) throw new GoogleError(body?.error?.message ?? `Google request failed (${res.status})`, res.status);
      return body;
    }
  }

  // ---------- calendar ----------

  private async listCalendars(auth?: Auth): Promise<GoogleCalendarInfo[]> {
    const out: GoogleCalendarInfo[] = [];
    let pageToken = "";
    do {
      const body = await this.request(`${CAL_API}/users/me/calendarList?maxResults=250${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`, {}, auth);
      for (const c of body.items ?? []) {
        if (c.deleted || c.hidden) continue;
        const id = String(c.id);
        out.push({ id, name: String(c.summaryOverride ?? c.summary ?? id), color: c.backgroundColor ?? null, primary: Boolean(c.primary), suggested: !isGoogleOwned(id) });
      }
      pageToken = body.nextPageToken ?? "";
    } while (pageToken);
    return out.sort((a, b) => Number(b.primary) - Number(a.primary) || Number(b.suggested) - Number(a.suggested) || a.name.localeCompare(b.name));
  }

  /** Every calendar the account can see, with the chosen ones' names kept current. */
  async calendars(): Promise<GoogleCalendarInfo[]> {
    return this.listCalendars();
  }

  /**
   * Events from the chosen calendars between `from` and `toExclusive` (YYYY-MM-DD, in `timezone`),
   * sorted by start. Repeating events come as separate events. Cancelled events and ones the owner
   * declined are left out. Results are cached for 10 minutes. Throws if Google can't be reached.
   */
  async events(from: string, toExclusive: string, timezone: string): Promise<CalendarEvent[]> {
    const cfg = this.config();
    if (!cfg) return [];
    const key = `${from}|${toExclusive}|${timezone}|${cfg.calendars.map((c) => c.id).join(",")}`;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.events;
    const timeMin = zonedToUtc(parseYmd(from), "00:00", timezone).toISOString();
    const timeMax = zonedToUtc(parseYmd(toExclusive), "00:00", timezone).toISOString();
    const all: CalendarEvent[] = [];
    for (const cal of cfg.calendars) {
      let pageToken = "";
      do {
        const q = new URLSearchParams({ timeMin, timeMax, timeZone: timezone, singleEvents: "true", orderBy: "startTime", maxResults: "250" });
        if (pageToken) q.set("pageToken", pageToken);
        const body = await this.request(`${CAL_API}/calendars/${encodeURIComponent(cal.id)}/events?${q}`);
        for (const e of body.items ?? []) {
          const ev = toEvent(e, cal);
          if (ev) all.push(ev);
        }
        pageToken = body.nextPageToken ?? "";
      } while (pageToken);
    }
    all.sort((a, b) => startMs(a, timezone) - startMs(b, timezone) || a.title.localeCompare(b.title));
    this.cache.set(key, { at: Date.now(), events: all });
    if (this.cache.size > 20) this.cache.delete(this.cache.keys().next().value!);
    return all;
  }

  // ---------- email ----------

  /** Sends one email from the signed-in Gmail account. `to` defaults to the account itself. */
  async sendEmail(m: { to?: string; subject: string; text: string; html?: string }): Promise<{ to: string; id: string }> {
    const cfg = this.config();
    if (!cfg) throw new GoogleError("Google isn't connected.");
    const to = m.to || cfg.account;
    const raw = buildMime({ from: cfg.account, to, subject: m.subject, text: m.text, html: m.html });
    const body = await this.request(`${GMAIL_API}/users/me/messages/send`, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ raw: b64url(Buffer.from(raw, "utf8")) }),
    });
    return { to, id: String(body.id ?? "") };
  }
}

function emailFromIdToken(idToken: unknown): string | null {
  if (typeof idToken !== "string") return null;
  try {
    const payload = JSON.parse(Buffer.from(idToken.split(".")[1], "base64url").toString("utf8"));
    return typeof payload.email === "string" ? payload.email : null;
  } catch {
    return null;
  }
}

function startMs(e: CalendarEvent, tz: string): number {
  return e.allDay ? zonedToUtc(parseYmd(e.start.slice(0, 10)), "00:00", tz).getTime() : new Date(e.start).getTime();
}

/** Google's event shape to the app's (the same one Skylight events use). */
export function toEvent(e: any, cal: { id: string; name: string; color: string | null }): CalendarEvent | null {
  if (e.status === "cancelled") return null;
  const self = (e.attendees ?? []).find((a: any) => a.self);
  if (self?.responseStatus === "declined") return null;
  const allDay = Boolean(e.start?.date);
  const start = allDay ? String(e.start.date) : String(e.start?.dateTime ?? "");
  if (!start) return null;
  const who = (e.attendees ?? []).filter((a: any) => !a.resource).map((a: any) => String(a.displayName || a.email || "")).filter(Boolean);
  return {
    id: String(e.id),
    title: String(e.summary ?? "(No title)"),
    start,
    end: allDay ? (e.end?.date ?? null) : (e.end?.dateTime ?? null), // an all-day end date is the day after
    allDay,
    location: e.location ?? null,
    who,
    source: "google",
    calendar: cal.name,
    calendarId: cal.id,
    color: cal.color ?? undefined,
    url: e.htmlLink ?? undefined,
    notes: e.description ?? undefined,
  };
}

// ---------- email building ----------

const encodeHeader = (s: string) => (/^[\x20-\x7e]*$/.test(s) ? s : `=?UTF-8?B?${Buffer.from(s, "utf8").toString("base64")}?=`);
const wrap76 = (s: string) => s.replace(/(.{76})/g, "$1\r\n");

/** A plain RFC 5322 message, with an HTML part when given. Both parts are base64 so any text is safe. */
export function buildMime(m: { from: string; to: string; subject: string; text: string; html?: string }): string {
  const head = [`From: ${m.from}`, `To: ${m.to}`, `Subject: ${encodeHeader(m.subject)}`, "MIME-Version: 1.0"];
  const part = (type: string, body: string) => [`Content-Type: ${type}; charset="UTF-8"`, "Content-Transfer-Encoding: base64", "", wrap76(Buffer.from(body, "utf8").toString("base64"))].join("\r\n");
  if (!m.html) return [...head, part("text/plain", m.text)].join("\r\n");
  const boundary = `b_${randomBytes(12).toString("hex")}`;
  return [
    ...head, `Content-Type: multipart/alternative; boundary="${boundary}"`, "",
    `--${boundary}`, part("text/plain", m.text), `--${boundary}`, part("text/html", m.html), `--${boundary}--`, "",
  ].join("\r\n");
}
