// The moment at which a usage limit ends, from the clock time that the limit
// text of an agent gives.

export const MONTHS: readonly string[] = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

const DAY_MS = 86_400_000;

/** `month` is 1 to 12. */
export type WallClock
  = | { hour: number; minute: number }
    | { month: number; day: number; hour: number; minute: number }
    | { year: number; month: number; day: number; hour: number; minute: number };

type WallParts = Record<"year" | "month" | "day" | "hour" | "minute" | "second", number>;

/** The clock of the zone of `format` at `instant`, as the UTC time with the same digits. */
export function wallTime(format: Intl.DateTimeFormat, instant: number): number {
  const entries = format.formatToParts(instant).map(({ type, value }) => [type, Number(value)]);
  const parts = Object.fromEntries(entries) as WallParts;
  return Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute, parts.second);
}

/**
 * The instants at which the clock of the zone of `format` shows `wall`, earliest
 * first: two in the hour that the end of summer time repeats. For a time in the
 * hour that the start of summer time skips, the instant with the offset before
 * the skip, which the clock shows as a time after the skip.
 */
export function instantsOf(format: Intl.DateTimeFormat, wall: number): number[] {
  const offset = (instant: number): number => wallTime(format, instant) - instant;
  const before = wall - offset(wall - DAY_MS);
  const shown = [before, wall - offset(wall + DAY_MS)].filter((instant) => wallTime(format, instant) === wall);
  return shown.length > 0 ? shown : [before];
}

export function zoneFormat(zone: string): Intl.DateTimeFormat | undefined {
  try {
    return new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
  } catch {
    return undefined;
  }
}

/**
 * The first instant after `now` at which the clock of `zone` shows `wall`, on
 * its next date when it has no year. For a date with a year that has no such
 * instant, the last instant that shows it. `undefined` for a zone that `Intl`
 * does not know.
 */
export function resetInstant(zone: string, wall: WallClock, now: number): string | undefined {
  const format = zoneFormat(zone);
  if (format === undefined) return undefined;
  const { hour, minute } = wall;
  if ("year" in wall) {
    const instants = instantsOf(format, Date.UTC(wall.year, wall.month - 1, wall.day, hour, minute));
    return new Date(instants.find((instant) => instant > now) ?? instants.at(-1)!).toISOString();
  }
  const today = new Date(wallTime(format, now));
  const thisYear = today.getUTCFullYear();
  const at = (later: number): number[] => instantsOf(format, "month" in wall
    ? Date.UTC(thisYear + later, wall.month - 1, wall.day, hour, minute)
    : Date.UTC(thisYear, today.getUTCMonth(), today.getUTCDate() + later, hour, minute));
  // The time on the next day, or in the next year, is always after `now`.
  return new Date([...at(0), ...at(1)].find((instant) => instant > now)!).toISOString();
}
