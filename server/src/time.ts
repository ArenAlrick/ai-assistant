// Time-zone helpers built on Intl (no dependencies). Dates as plain {y,m,d} are local calendar days.

export type Ymd = { y: number; m: number; d: number };

const dtfCache = new Map<string, Intl.DateTimeFormat>();
function dtf(tz: string): Intl.DateTimeFormat {
  let f = dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat("en-US", {
      timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", second: "2-digit", weekday: "short",
    });
    dtfCache.set(tz, f);
  }
  return f;
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** Wall-clock parts of an instant in a time zone. */
export function localParts(date: Date, tz: string) {
  const parts = Object.fromEntries(dtf(tz).formatToParts(date).map((p) => [p.type, p.value]));
  return {
    y: Number(parts.year), m: Number(parts.month), d: Number(parts.day),
    hour: Number(parts.hour), minute: Number(parts.minute), second: Number(parts.second),
    weekday: WEEKDAYS.indexOf(parts.weekday), // 0 = Sunday
  };
}

export function localDate(date: Date, tz: string): Ymd {
  const p = localParts(date, tz);
  return { y: p.y, m: p.m, d: p.d };
}

/** The UTC instant for a local wall-clock time in tz (handles DST by iterating the offset). */
export function zonedToUtc(ymd: Ymd, hhmm: string, tz: string): Date {
  const [h, mi] = hhmm.split(":").map(Number);
  const target = Date.UTC(ymd.y, ymd.m - 1, ymd.d, h, mi);
  let guess = target;
  for (let i = 0; i < 3; i++) {
    const p = localParts(new Date(guess), tz);
    const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.hour, p.minute);
    guess += target - asUtc;
  }
  return new Date(guess);
}

export function addDays(ymd: Ymd, n: number): Ymd {
  const t = new Date(Date.UTC(ymd.y, ymd.m - 1, ymd.d + n));
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate() };
}

export function weekday(ymd: Ymd): number {
  return new Date(Date.UTC(ymd.y, ymd.m - 1, ymd.d)).getUTCDay();
}

export function diffDays(a: Ymd, b: Ymd): number {
  return Math.round((Date.UTC(a.y, a.m - 1, a.d) - Date.UTC(b.y, b.m - 1, b.d)) / 86_400_000);
}

export function ymdStr(ymd: Ymd): string {
  return `${ymd.y}-${String(ymd.m).padStart(2, "0")}-${String(ymd.d).padStart(2, "0")}`;
}

export function parseYmd(s: string): Ymd {
  const [y, m, d] = s.split("-").map(Number);
  return { y, m, d };
}

export function cmpYmd(a: Ymd, b: Ymd): number {
  return diffDays(a, b);
}

export function formatDay(ymd: Ymd): string {
  return new Date(Date.UTC(ymd.y, ymd.m - 1, ymd.d)).toLocaleDateString("en-US", {
    weekday: "long", month: "long", day: "numeric", timeZone: "UTC",
  });
}

/** Minutes since local midnight for "HH:MM". */
export function hhmmToMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

/** True when local time falls inside quiet hours (which may wrap past midnight). */
export function inQuietHours(date: Date, tz: string, start: string, end: string): boolean {
  const p = localParts(date, tz);
  const now = p.hour * 60 + p.minute;
  const s = hhmmToMinutes(start);
  const e = hhmmToMinutes(end);
  if (s === e) return false;
  return s < e ? now >= s && now < e : now >= s || now < e;
}

/** Next instant at which quiet hours end, after `date`. */
export function quietEndsAt(date: Date, tz: string, end: string): Date {
  const today = localDate(date, tz);
  const candidate = zonedToUtc(today, end, tz);
  return candidate > date ? candidate : zonedToUtc(addDays(today, 1), end, tz);
}
