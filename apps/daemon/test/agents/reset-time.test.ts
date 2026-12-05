import { describe, expect, it } from "vitest";
import { resetInstant } from "../../src/agents/reset-time.js";
import type { WallClock } from "../../src/agents/reset-time.js";

/** 10:30 in Chicago, 01:30 of the next day in Tokyo. */
const NOW = Date.parse("2026-01-15T16:30:00.000Z");

const CHICAGO = "America/Chicago";

describe("resetInstant", () => {
  it.each<[string, string, WallClock, string]>([
    ["a time later today", CHICAGO, { hour: 13, minute: 0 }, "2026-01-15T19:00:00.000Z"],
    ["a time already past today", CHICAGO, { hour: 9, minute: 15 }, "2026-01-16T15:15:00.000Z"],
    ["the time of now", CHICAGO, { hour: 10, minute: 30 }, "2026-01-16T16:30:00.000Z"],
    ["midnight", CHICAGO, { hour: 0, minute: 40 }, "2026-01-16T06:40:00.000Z"],
    ["a time in another zone", "Asia/Tokyo", { hour: 13, minute: 0 }, "2026-01-16T04:00:00.000Z"],
    ["a month and day later this year", CHICAGO, { month: 11, day: 10, hour: 5, minute: 0 }, "2026-11-10T11:00:00.000Z"],
    ["a month and day already past", CHICAGO, { month: 1, day: 3, hour: 5, minute: 0 }, "2027-01-03T11:00:00.000Z"],
    ["a date with a year", CHICAGO, { year: 2026, month: 2, day: 1, hour: 8, minute: 0 }, "2026-02-01T14:00:00.000Z"],
    ["a date with a year in the past", CHICAGO, { year: 2025, month: 9, day: 12, hour: 15, minute: 4 }, "2025-09-12T20:04:00.000Z"],
  ])("gives %s", (_case, zone, wall, instant) => {
    expect(resetInstant(zone, wall, NOW)).toBe(instant);
  });

  it.each<[string, WallClock, string, string]>([
    ["the first pass, before it", { hour: 1, minute: 30 }, "2026-11-01T06:10:00.000Z", "2026-11-01T06:30:00.000Z"],
    ["the second pass, after the first", { hour: 1, minute: 30 }, "2026-11-01T07:10:00.000Z", "2026-11-01T07:30:00.000Z"],
    ["the first pass of a date, before it", { year: 2026, month: 11, day: 1, hour: 1, minute: 30 }, "2026-11-01T06:10:00.000Z", "2026-11-01T06:30:00.000Z"],
    ["the second pass of a date, after the first", { year: 2026, month: 11, day: 1, hour: 1, minute: 30 }, "2026-11-01T07:10:00.000Z", "2026-11-01T07:30:00.000Z"],
    ["the last pass of a date, after both", { year: 2026, month: 11, day: 1, hour: 1, minute: 30 }, "2026-11-02T12:00:00.000Z", "2026-11-01T07:30:00.000Z"],
  ])("takes %s in the hour that the end of summer time repeats", (_case, wall, now, instant) => {
    expect(resetInstant(CHICAGO, wall, Date.parse(now))).toBe(instant);
  });

  it.each<[string, WallClock]>([
    ["a time", { hour: 2, minute: 30 }],
    ["a date", { year: 2026, month: 3, day: 8, hour: 2, minute: 30 }],
  ])("takes the moment after the hour that the start of summer time skips, for %s in it", (_case, wall) => {
    expect(resetInstant(CHICAGO, wall, Date.parse("2026-03-08T07:00:00.000Z"))).toBe("2026-03-08T08:30:00.000Z");
  });

  it("gives undefined for a zone that Intl does not know", () => {
    expect(resetInstant("Mars/Olympus_Mons", { hour: 13, minute: 0 }, NOW)).toBeUndefined();
  });
});
