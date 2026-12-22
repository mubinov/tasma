import { describe, expect, it } from "vitest";
import type { ScheduleDay } from "@tasma/protocol";
import { dueRun, nextRun } from "../../src/schedules/run-times.js";
import type { RunRule } from "../../src/schedules/run-times.js";

const HELSINKI = "Europe/Helsinki";
const NUUK = "America/Godthab";
const EVERY_DAY: ScheduleDay[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

function rule(days: ScheduleDay[], ...times: string[]): RunRule {
  return { days, times, enabled: true };
}

function next(schedule: RunRule, now: string, zone = HELSINKI, last?: string): string | undefined {
  return nextRun(schedule, last, { now: Date.parse(now), zone });
}

function due(
  schedule: RunRule,
  now: string,
  { zone = HELSINKI, since = "2026-01-01T00:00:00.000Z", last }: { zone?: string; since?: string; last?: string } = {},
) {
  const state = { since, rule: "", ...(last !== undefined && { last: { at: since, local: last } }) };
  return dueRun(schedule, state, { now: Date.parse(now), zone });
}

describe("nextRun", () => {
  it.each<[string, RunRule, string, string]>([
    ["a time later today", rule(["thu"], "20:00"), "2026-01-15T10:00:00Z", "2026-01-15T18:00:00.000Z"],
    ["the next day of the list", rule(["mon", "fri"], "08:30"), "2026-01-15T10:00:00Z", "2026-01-16T06:30:00.000Z"],
    ["the same day of the next week", rule(["thu"], "08:30"), "2026-01-15T10:00:00Z", "2026-01-22T06:30:00.000Z"],
    ["a day of the next year", rule(["fri"], "00:00"), "2026-12-31T10:00:00Z", "2026-12-31T22:00:00.000Z"],
    ["the earliest of the times that are left", rule(["thu"], "20:00", "08:30", "14:00"), "2026-01-15T10:00:00Z", "2026-01-15T12:00:00.000Z"],
    ["the run after the one at the time of now", rule(EVERY_DAY, "12:00"), "2026-01-15T10:00:00Z", "2026-01-16T10:00:00.000Z"],
  ])("gives %s", (_name, schedule, now, expected) => {
    expect(next(schedule, now)).toBe(expected);
  });

  it("uses the date of the zone, which is not the UTC date", () => {
    expect(next(rule(["fri"], "08:00"), "2026-01-15T22:30:00Z", "Asia/Tokyo")).toBe("2026-01-15T23:00:00.000Z");
  });

  it("gives none for a schedule that is off", () => {
    expect(next({ ...rule(EVERY_DAY, "12:00"), enabled: false }, "2026-01-15T10:00:00Z")).toBeUndefined();
  });

  it("gives a time in the skipped hour the offset from before the change", () => {
    expect(next(rule(["sun"], "03:30"), "2026-03-28T22:30:00Z")).toBe("2026-03-29T01:30:00.000Z");
  });

  it("compares the runs by their instants: a skipped 03:30 comes after 04:10", () => {
    const schedule = rule(["sun"], "03:30", "04:10");

    expect(next(schedule, "2026-03-28T22:30:00Z")).toBe("2026-03-29T01:10:00.000Z");
    expect(next(schedule, "2026-03-29T01:10:00Z")).toBe("2026-03-29T01:30:00.000Z");
  });

  it("gives one run for two times with the same instant", () => {
    const schedule = rule(["sun"], "03:30", "04:30");

    expect(next(schedule, "2026-03-28T22:30:00Z")).toBe("2026-03-29T01:30:00.000Z");
    expect(next(schedule, "2026-03-29T01:30:00Z", HELSINKI, "2026-03-29T04:30")).toBe("2026-04-05T00:30:00.000Z");
  });

  it("gives a time in the repeated hour its first instant only", () => {
    const schedule = rule(EVERY_DAY, "03:30");

    expect(next(schedule, "2026-10-25T00:00:00Z")).toBe("2026-10-25T00:30:00.000Z");
    expect(next(schedule, "2026-10-25T01:10:00Z")).toBe("2026-10-26T01:30:00.000Z");
  });

  it("finds a run that a skipped hour before midnight moves to the next date", () => {
    expect(next(rule(["sat"], "23:30"), "2026-03-29T01:10:00Z", NUUK)).toBe("2026-03-29T01:30:00.000Z");
  });

  it("compares the first run that fits with the runs of the date after it", () => {
    expect(next(rule(["sat", "sun"], "23:30", "00:10"), "2026-03-29T01:05:00Z", NUUK, "2026-03-28T22:30"))
      .toBe("2026-03-29T01:10:00.000Z");
  });

  it("skips the local time of the last run after a zone change to the west", () => {
    expect(next(rule(["thu"], "20:00"), "2026-01-15T19:00:00Z", "Europe/London", "2026-01-15T20:00"))
      .toBe("2026-01-22T20:00:00.000Z");
  });
});

describe("dueRun", () => {
  it.each<[string, RunRule, string, { at: string; local: string } | undefined]>([
    ["the run at the time of now", rule(["thu"], "12:00"), "2026-01-15T10:00:00Z", { at: "2026-01-15T10:00:00.000Z", local: "2026-01-15T12:00" }],
    ["no run that is still ahead", rule(["thu"], "12:00"), "2026-01-15T09:59:59Z", undefined],
    ["a missed run just under 24 hours old", rule(["thu"], "12:00"), "2026-01-16T09:59:59Z", { at: "2026-01-15T10:00:00.000Z", local: "2026-01-15T12:00" }],
    ["no missed run 24 hours old", rule(["thu"], "12:00"), "2026-01-16T10:00:00Z", undefined],
    ["the later of two missed runs", rule(["thu"], "20:00", "08:30"), "2026-01-15T19:00:00Z", { at: "2026-01-15T18:00:00.000Z", local: "2026-01-15T20:00" }],
    ["a run of the year before", rule(["thu"], "23:30"), "2026-12-31T22:30:00Z", { at: "2026-12-31T21:30:00.000Z", local: "2026-12-31T23:30" }],
    ["a run in the skipped hour, with the time after the skip", rule(["sun"], "03:30"), "2026-03-29T01:30:00Z", { at: "2026-03-29T01:30:00.000Z", local: "2026-03-29T04:30" }],
    ["a run in the repeated hour, at its first instant", rule(["sun"], "03:30"), "2026-10-25T01:30:00Z", { at: "2026-10-25T00:30:00.000Z", local: "2026-10-25T03:30" }],
    ["a run of two dates before, after a spring change", rule(["sat"], "23:30"), "2026-03-29T21:10:00Z", { at: "2026-03-28T21:30:00.000Z", local: "2026-03-28T23:30" }],
  ])("gives %s", (_name, schedule, now, expected) => {
    expect(due(schedule, now)).toEqual(expected);
  });

  it("gives none for a schedule that is off", () => {
    expect(due({ ...rule(["thu"], "12:00"), enabled: false }, "2026-01-15T10:00:00Z")).toBeUndefined();
  });

  it("gives a run at since, and none before it", () => {
    const schedule = rule(["thu"], "12:00");

    expect(due(schedule, "2026-01-15T11:00:00Z", { since: "2026-01-15T10:00:00.000Z" })).toMatchObject({ local: "2026-01-15T12:00" });
    expect(due(schedule, "2026-01-15T11:00:00Z", { since: "2026-01-15T10:00:00.001Z" })).toBeUndefined();
  });

  it.each<[string, RunRule, string, string, string]>([
    ["the same run", rule(["thu"], "12:00"), "2026-01-15T10:00:30Z", HELSINKI, "2026-01-15T12:00"],
    ["the same local time after a zone change to the west", rule(["thu"], "20:00"), "2026-01-15T20:00:00Z", "Europe/London", "2026-01-15T20:00"],
    ["the second time with one instant", rule(["sun"], "03:30", "04:30"), "2026-03-29T01:30:30Z", HELSINKI, "2026-03-29T04:30"],
    ["the second pass of a repeated hour", rule(["sun"], "03:30"), "2026-10-25T01:30:00Z", HELSINKI, "2026-10-25T03:30"],
  ])("does not give %s a second time", (_name, schedule, now, zone, last) => {
    expect(due(schedule, now, { zone, last })).toBeUndefined();
  });

  it("gives a time that a zone change to the east makes a missed run", () => {
    const schedule = rule(["thu"], "20:00");
    const now = "2026-01-15T17:30:00Z";

    expect(due(schedule, now)).toBeUndefined();
    expect(due(schedule, now, { zone: "Asia/Tokyo" })).toEqual({ at: "2026-01-15T11:00:00.000Z", local: "2026-01-15T20:00" });
  });
});
