// The run state of the schedules: the time from which a missed run counts, and
// the last run of each schedule.

import { readScheduleRuns, writeScheduleRuns } from "@tasma/engine";
import type { Schedule, ScheduleRunState } from "@tasma/engine";
import type { Diagnostic, ScheduleDay, Schedule as WireSchedule } from "@tasma/protocol";
import { dueRun, nextRun } from "./run-times.js";
import type { Clock, DueRun, RunRule } from "./run-times.js";
import { currentZone } from "./zone.js";

const DAY_MS = 86_400_000;

const WEEK: readonly ScheduleDay[] = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"];

export type LastRun = NonNullable<ScheduleRunState["last"]>;

/** The state of one schedule, and the run that must start now, if there is one. */
export type SyncedRun = { id: number; state: ScheduleRunState; due?: DueRun };

type Described = { schedules: WireSchedule[]; diagnostics: Diagnostic[] };

type Synced = { runs: SyncedRun[]; diagnostics: Diagnostic[] };

/**
 * `sync`, `reset`, `setLast` and `remove` read the file and replace it, and take
 * no turn: the caller holds the write turn of the project. They reject when the
 * read or the write fails. Damaged content is no failure: it is replaced.
 */
export type ScheduleRuns = {
  /** The schedules with `next` and `last`. It writes nothing. */
  describe(tag: string, schedules: readonly Schedule[]): Promise<Described>;
  /** Stores each state that changed. An entry with no given schedule stays. */
  sync(tag: string, schedules: readonly Schedule[]): Promise<Synced>;
  /**
   * Starts a new state for a schedule that was created. A `schedules.yml` that
   * was deleted by hand counts its ids from 1 again, so an old entry can have the id.
   */
  reset(tag: string, schedule: Schedule): Promise<void>;
  /** Does nothing when the schedule has no entry. */
  setLast(tag: string, id: number, last: LastRun): Promise<void>;
  remove(tag: string, id: number): Promise<void>;
};

/** The same text for each order of the days and the times. */
function ruleOf({ enabled, days, times }: RunRule): string {
  const week = WEEK.filter((day) => days.includes(day));
  return `${enabled ? "on" : "off"} ${week.join(",")} ${times.toSorted().join(",")}`;
}

function newState(schedule: Schedule, now: number): ScheduleRunState {
  return { since: new Date(now).toISOString(), rule: ruleOf(schedule) };
}

/** The state of `schedule` now: `entry` itself when it still holds. */
function currentState(schedule: Schedule, entry: ScheduleRunState | undefined, now: number): ScheduleRunState {
  const fresh = newState(schedule, now);
  if (entry === undefined) return fresh;
  const { since, rule, last } = entry;
  // A clock that was wrong and was set back leaves times ahead, which would stop
  // every run until then.
  const ahead = (time: string): boolean => Date.parse(time) - now > DAY_MS;
  if (ahead(since) || (last !== undefined && ahead(last.at))) return fresh;
  if (rule === fresh.rule) return entry;
  return last === undefined ? fresh : { ...fresh, last };
}

function described(schedule: Schedule, { last }: ScheduleRunState, clock: Clock): WireSchedule {
  const wire: WireSchedule = { ...schedule };
  const next = nextRun(schedule, last?.local, clock);
  if (next !== undefined) wire.next = next;
  if (last !== undefined) {
    const { at, result } = last;
    wire.last = result === undefined ? { at } : { at, result };
  }
  return wire;
}

/** `now` and `zone` are read one time in each call. */
export function createScheduleRuns(options: {
  root?: string;
  now?: () => number;
  zone?: () => string;
}): ScheduleRuns {
  const { root, now = Date.now, zone = currentZone } = options;

  const read = (tag: string) => readScheduleRuns({ project: tag, root });
  const readToWrite = async (tag: string) => {
    const found = await read(tag);
    if (found.unread !== undefined) throw found.unread;
    return found;
  };
  const write = (tag: string, runs: Record<string, unknown>) =>
    writeScheduleRuns({ project: tag, root }, runs);

  return {
    async describe(tag, schedules) {
      const { runs, diagnostics } = await read(tag);
      const clock = { now: now(), zone: zone() };
      return {
        schedules: schedules.map((schedule) =>
          described(schedule, currentState(schedule, runs[schedule.id], clock.now), clock)),
        diagnostics,
      };
    },
    async sync(tag, schedules) {
      const { runs, stored, diagnostics } = await readToWrite(tag);
      const clock = { now: now(), zone: zone() };
      const synced = schedules.map((schedule): SyncedRun => {
        const state = currentState(schedule, runs[schedule.id], clock.now);
        const due = dueRun(schedule, state, clock);
        return due === undefined ? { id: schedule.id, state } : { id: schedule.id, state, due };
      });
      const changed = synced.filter(({ id, state }) => state !== runs[id]);
      if (changed.length > 0) {
        await write(tag, { ...stored, ...Object.fromEntries(changed.map(({ id, state }) => [id, state])) });
      }
      return { runs: synced, diagnostics };
    },
    async reset(tag, schedule) {
      const { stored } = await readToWrite(tag);
      await write(tag, { ...stored, [schedule.id]: newState(schedule, now()) });
    },
    async setLast(tag, id, last) {
      const { runs, stored } = await readToWrite(tag);
      const entry = runs[id];
      if (entry !== undefined) await write(tag, { ...stored, [id]: { ...entry, last } });
    },
    async remove(tag, id) {
      const { [id]: entry, ...rest } = (await readToWrite(tag)).stored;
      if (entry !== undefined) await write(tag, rest);
    },
  };
}
