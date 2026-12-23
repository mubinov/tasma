import type { ScheduleDay } from "@tasma/protocol";
import { describe, expect, it } from "vitest";
import { daysAndTimes, daysText, nextRunDay, pastRunTime, runTime } from "../../src/lib/schedule-text";

/** An instant from a local date, so each test holds in every time zone. */
function local(year: number, month: number, day: number, hours = 0, minutes = 0): Date {
  return new Date(year, month - 1, day, hours, minutes);
}

const NOW = local(2026, 12, 22, 10).getTime();

describe("daysAndTimes", () => {
  it.each<[string, ScheduleDay[], string[], string]>([
    ["all 7 days", ["mon", "tue", "wed", "thu", "fri", "sat", "sun"], ["08:00"], "Every day at 08:00"],
    ["one day", ["fri"], ["20:00"], "Every Fri at 20:00"],
    ["two days", ["tue", "thu"], ["10:00"], "Every Tue, Thu at 10:00"],
    ["two days in a row", ["mon", "tue"], ["10:00"], "Every Mon, Tue at 10:00"],
    ["three days in a row", ["mon", "tue", "wed"], ["09:00"], "Every Mon–Wed at 09:00"],
    ["five days in a row", ["mon", "tue", "wed", "thu", "fri"], ["09:00"], "Every Mon–Fri at 09:00"],
    ["a range and a day", ["mon", "tue", "wed", "sat"], ["09:00"], "Every Mon–Wed, Sat at 09:00"],
    ["Saturday, Sunday and Monday", ["sat", "sun", "mon"], ["09:00"], "Every Mon, Sat, Sun at 09:00"],
    ["days and times in another order", ["wed", "fri", "mon", "tue"], ["18:00", "09:00"], "Every Mon–Wed, Fri at 09:00, 18:00"],
    ["all 7 days in another order", ["sun", "sat", "fri", "thu", "wed", "tue", "mon"], ["08:00"], "Every day at 08:00"],
  ])("gives %s", (_name, days, times, text) => {
    expect(daysAndTimes({ days, times })).toBe(text);
  });
});

describe("daysText", () => {
  it.each<[ScheduleDay[], string]>([
    [["mon", "wed", "fri"], "Mon, Wed, Fri"],
    [["mon", "tue", "wed", "sat"], "Mon–Wed, Sat"],
  ])("gives the short names of %j", (days, text) => {
    expect(daysText(days)).toBe(text);
  });
});

describe("runTime", () => {
  it.each<[string, Date, number, string]>([
    ["the start of today", local(2026, 12, 22), NOW, "today 00:00"],
    ["the end of today", local(2026, 12, 22, 23, 59), NOW, "today 23:59"],
    ["tomorrow", local(2026, 12, 23, 8, 5), NOW, "tomorrow 08:05"],
    ["yesterday", local(2026, 12, 21, 18), NOW, "yesterday 18:00"],
    ["two days ahead", local(2026, 12, 24, 10), NOW, "Thu 24 Dec 10:00"],
    ["two days ago", local(2026, 12, 20, 10), NOW, "Sun 20 Dec 10:00"],
    ["a day in the next year", local(2027, 1, 1, 20), NOW, "Fri 1 Jan 2027 20:00"],
    ["a day in the year before", local(2025, 12, 22, 20), NOW, "Mon 22 Dec 2025 20:00"],
    ["tomorrow across a month end", local(2026, 12, 1, 9), local(2026, 11, 30, 23, 59).getTime(), "tomorrow 09:00"],
    ["yesterday across a month end", local(2026, 11, 30, 9), local(2026, 12, 1).getTime(), "yesterday 09:00"],
    ["tomorrow across a year end", local(2027, 1, 1, 9), local(2026, 12, 31, 12).getTime(), "tomorrow 09:00"],
    ["yesterday across a year end", local(2026, 12, 31, 9), local(2027, 1, 1, 12).getTime(), "yesterday 09:00"],
  ])("gives %s", (_name, at, now, text) => {
    expect(runTime(at.toISOString(), now)).toBe(text);
  });
});

describe("pastRunTime", () => {
  it.each<[string, Date, Date, string]>([
    ["today for a run after a clock that is late", local(2026, 12, 22), local(2026, 12, 21, 23, 59), "today 00:00"],
    ["yesterday for a run of the day before", local(2026, 12, 21, 9), local(2026, 12, 22, 10), "yesterday 09:00"],
  ])("gives %s", (_name, at, now, text) => {
    expect(pastRunTime(at.toISOString(), now.getTime())).toBe(text);
  });
});

describe("nextRunDay", () => {
  it.each<[Date, string]>([
    [local(2026, 12, 22, 18), "Today"],
    [local(2026, 12, 23, 8), "Tomorrow"],
    [local(2026, 12, 25, 20), "Fri 25 Dec"],
    [local(2027, 1, 1, 20), "Fri 1 Jan 2027"],
  ])("starts the day of %s with a capital letter", (at, text) => {
    expect(nextRunDay(at.toISOString(), NOW)).toBe(text);
  });
});
