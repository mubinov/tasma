// The run times of a schedule: one run for each date whose weekday is in `days`
// and each time in `times`, on the clock of the zone.

import type { Schedule, ScheduleRunState } from "@tasma/engine";
import type { ScheduleDay } from "@tasma/protocol";
import { instantsOf, wallTime, zoneFormat } from "../agents/reset-time.js";

const DAY_MS = 86_400_000;

/** By the number that `getUTCDay` gives. */
const WEEKDAYS: readonly ScheduleDay[] = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/** What sets the run times of a schedule. */
export type RunRule = Pick<Schedule, "days" | "times" | "enabled">;

/** The time of now, and an IANA zone that `Intl` knows. */
export type Clock = { now: number; zone: string };

/** `local` is the `YYYY-MM-DDTHH:MM` that the clock of the zone shows at the instant `at`. */
export type DueRun = { at: string; local: string };

type Run = { instant: number; local: string };

/** The date that `wall` falls on, as its UTC midnight. */
function dateOf(wall: number): number {
  return wall - (((wall % DAY_MS) + DAY_MS) % DAY_MS);
}

/** The runs of one date. The local time of a run in a skipped hour is the time after the skip. */
function runsOn(date: number, { days, times }: RunRule, format: Intl.DateTimeFormat): Run[] {
  if (!days.includes(WEEKDAYS[new Date(date).getUTCDay()]!)) return [];
  return times.map((time) => {
    const [hour, minute] = time.split(":").map(Number) as [number, number];
    const instant = instantsOf(format, date + (hour * 60 + minute) * 60_000)[0]!;
    return { instant, local: new Date(wallTime(format, instant)).toISOString().slice(0, 16) };
  });
}

/**
 * The time of the first run after now whose local time is later than `last`, the
 * local time of the last run. None for a schedule that is off.
 */
export function nextRun(rule: RunRule, last: string | undefined, { now, zone }: Clock): string | undefined {
  if (!rule.enabled) return undefined;
  const format = zoneFormat(zone)!;
  const fitting = (date: number): number[] => runsOn(date, rule, format)
    .filter(({ instant, local }) => instant > now && (last === undefined || local > last))
    .map(({ instant }) => instant);

  // A skipped hour before midnight moves a run to the next date, so the search
  // starts one date early and covers one date after the first that fits.
  let date = dateOf(wallTime(format, now)) - DAY_MS;
  let found = fitting(date);
  while (found.length === 0) found = fitting(date += DAY_MS);
  return new Date(Math.min(...found, ...fitting(date + DAY_MS))).toISOString();
}

/**
 * The latest run that is not after now, is less than 24 hours old, is not before
 * `since` and has a later local time than the last run.
 */
export function dueRun(rule: RunRule, { since, last }: ScheduleRunState, { now, zone }: Clock): DueRun | undefined {
  if (!rule.enabled) return undefined;
  const format = zoneFormat(zone)!;
  const today = dateOf(wallTime(format, now));
  // After a spring change, a run of two dates before can be less than 24 hours old.
  const due = [today - 2 * DAY_MS, today - DAY_MS, today]
    .flatMap((date) => runsOn(date, rule, format))
    .filter(({ instant, local }) =>
      instant <= now
      && now - instant < DAY_MS
      && instant >= Date.parse(since)
      && (last === undefined || local > last.local))
    .sort((a, b) => a.instant - b.instant)
    .at(-1);
  return due && { at: new Date(due.instant).toISOString(), local: due.local };
}
