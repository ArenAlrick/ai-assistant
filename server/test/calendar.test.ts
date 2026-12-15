import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeEvents } from "../src/calendar.ts";
import type { CalendarEvent } from "../src/skylight.ts";

const ev = (o: Partial<CalendarEvent> & { id: string; title: string; start: string }): CalendarEvent => ({
  end: null, allDay: false, location: null, who: [], source: "skylight", ...o,
});

test("an event on both Google and Skylight is shown once, with Google's details", () => {
  const google = [ev({ id: "g1", title: "Soccer practice", start: "2027-01-04T17:30:00-05:00", source: "google", who: ["Coach"], url: "https://calendar.google.com/x", color: "#0b8043", calendar: "Family" })];
  const skylight = [ev({ id: "s1", title: "Soccer Practice!", start: "2027-01-04T22:30:00Z", who: ["Sam"], location: "Field 2" })];
  const out = mergeEvents(google, skylight);
  assert.equal(out.length, 1);
  assert.deepEqual(out[0].sources, ["google", "skylight"]);
  assert.equal(out[0].url, "https://calendar.google.com/x");
  assert.equal(out[0].color, "#0b8043");
  assert.deepEqual(out[0].who, ["Coach", "Sam"]);
  assert.equal(out[0].location, "Field 2");
  assert.equal(out[0].skylightId, "s1");
});

test("events with different times or titles stay separate, sorted with all-day first", () => {
  const google = [
    ev({ id: "g1", title: "Dentist", start: "2027-01-05T09:00:00-05:00", source: "google" }),
    ev({ id: "g2", title: "School closed", start: "2027-01-05", allDay: true, source: "google" }),
  ];
  const skylight = [
    ev({ id: "s1", title: "Dentist", start: "2027-01-05T10:00:00-05:00" }),
    ev({ id: "s2", title: "Pizza night", start: "2027-01-04T18:00:00-05:00" }),
  ];
  const out = mergeEvents(google, skylight);
  assert.deepEqual(out.map((e) => e.id), ["s2", "g2", "g1", "s1"]);
  assert.deepEqual(out.map((e) => e.sources.join()), ["skylight", "google", "google", "skylight"]);
});

test("all-day events match on the date", () => {
  const out = mergeEvents(
    [ev({ id: "g1", title: "Grandma visiting", start: "2027-01-06", allDay: true, source: "google" })],
    [ev({ id: "s1", title: "Grandma visiting", start: "2027-01-06T00:00:00", allDay: true })],
  );
  assert.equal(out.length, 1);
});

test("two Skylight copies of one Google event only merge once", () => {
  const out = mergeEvents(
    [ev({ id: "g1", title: "Recital", start: "2027-01-07T18:00:00Z", source: "google" })],
    [ev({ id: "s1", title: "Recital", start: "2027-01-07T18:00:00Z" }), ev({ id: "s2", title: "Recital", start: "2027-01-07T18:00:00Z" })],
  );
  assert.equal(out.length, 2);
});
