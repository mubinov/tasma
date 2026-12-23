import type { Schedule } from "@tasma/protocol";

/** Names a schedule among those of all projects. */
export function scheduleKey({ tag, id }: Pick<Schedule, "tag" | "id">): string {
  return `${tag}/${String(id)}`;
}

function runsAt({ next }: Schedule): number {
  return next === undefined ? Infinity : Date.parse(next);
}

/** The soonest next run first, and the schedules that are off last. Equal ones keep their order. */
export function firstOrder(schedules: readonly Schedule[]): Schedule[] {
  // A subtraction of two `Infinity` values gives NaN.
  return schedules.toSorted((a, b) => (runsAt(a) === runsAt(b) ? 0 : runsAt(a) - runsAt(b)));
}

function placeOf(added: Schedule, rows: readonly Schedule[]): number {
  if (added.next === undefined) {
    return rows.length;
  }

  const later = rows.findIndex((row) => row.next !== undefined && runsAt(row) > runsAt(added));
  return later === -1 ? rows.findLastIndex((row) => row.next !== undefined) + 1 : later;
}

/**
 * The schedules in the places that `keys` gives them. One that `keys` does not
 * hold goes before the first row with a later next run, else after the last row
 * with a next run, or to the end when it is off.
 */
export function keepOrder(schedules: readonly Schedule[], keys: readonly string[]): Schedule[] {
  const byKey = new Map(schedules.map((schedule) => [scheduleKey(schedule), schedule]));
  const rows = keys.flatMap((key) => byKey.get(key) ?? []);

  for (const added of firstOrder(schedules.filter((schedule) => !keys.includes(scheduleKey(schedule))))) {
    rows.splice(placeOf(added, rows), 0, added);
  }
  return rows;
}
