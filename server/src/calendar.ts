// The Calendar tab's event list: Skylight and Google events side by side, with copies merged.
// Skylight can copy a Google calendar onto the frame, so the same event can come back from both.
import type { CalendarEvent } from "./skylight.ts";

/** An event as the Calendar tab shows it. `sources` lists every calendar service it came from. */
export type ShownEvent = CalendarEvent & {
  sources: string[];
  /** The Skylight copy's id, when a Google event was also on Skylight. */
  skylightId?: string;
};

export type SourceStatus = { connected: boolean; error?: string };

const normTitle = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** When the event starts, as minutes since the epoch (timed) or the date (all day), for matching copies. */
function startKey(e: CalendarEvent): string {
  if (e.allDay) return "d:" + e.start.slice(0, 10);
  const t = Date.parse(e.start);
  return Number.isNaN(t) ? "s:" + e.start : "t:" + Math.round(t / 60_000);
}

const matchKey = (e: CalendarEvent) => normTitle(e.title) + "|" + startKey(e);

/**
 * Puts the Google and Skylight events in one list sorted by start time. An event with the same
 * title and start on both is shown once: Google's details (link, notes, color) win, and the
 * people listed on either are combined.
 */
export function mergeEvents(google: CalendarEvent[], skylight: CalendarEvent[]): ShownEvent[] {
  const out: ShownEvent[] = [];
  const byKey = new Map<string, ShownEvent>();
  for (const g of google) {
    const e: ShownEvent = { ...g, sources: ["google"] };
    out.push(e);
    const k = matchKey(g);
    if (!byKey.has(k)) byKey.set(k, e);
  }
  for (const s of skylight) {
    const k = matchKey(s);
    const twin = byKey.get(k);
    if (twin && !twin.sources.includes("skylight")) {
      twin.sources.push("skylight");
      twin.skylightId = s.id;
      for (const w of s.who) if (!twin.who.includes(w)) twin.who.push(w);
      if (!twin.location && s.location) twin.location = s.location;
      continue;
    }
    out.push({ ...s, sources: ["skylight"] });
  }
  return out.sort((a, b) => sortTime(a) - sortTime(b) || a.title.localeCompare(b.title));
}

/** All-day events sort before timed ones on the same day. */
function sortTime(e: CalendarEvent): number {
  if (e.allDay) return Date.parse(e.start.slice(0, 10) + "T00:00:00") - 1;
  const t = Date.parse(e.start);
  return Number.isNaN(t) ? 0 : t;
}
