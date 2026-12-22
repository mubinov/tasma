// A schedule of a project: a prompt, and when to run it.

import type { ChatAgent } from "./chat.js";

export type ScheduleDay = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

/** As the engine declares it; `test/protocol-contract.test.ts` keeps the two equal. */
export type ScheduleRunResult
  = | { kind: "started"; chat: number }
    | { kind: "skipped"; reason: string }
    | { kind: "failed"; reason: string };

/** A run, by its ISO 8601 time in UTC. A run with no `result` has not finished its start. */
export type ScheduleRun = { at: string; result?: ScheduleRunResult };

/**
 * The schedule of the engine with its run times, which the daemon calculates;
 * `test/protocol-contract.test.ts` keeps the other fields equal.
 */
export type Schedule = {
  /** The tag of the project. */
  tag: string;
  /** The number of the schedule in its project. */
  id: number;
  name: string;
  /** The message that a run sends to the agent. */
  prompt: string;
  days: ScheduleDay[];
  /** The times of each day, as `HH:MM`. */
  times: string[];
  enabled: boolean;
  agent?: ChatAgent;
  /** The value of each config option of the agent, by option id. Present only with `agent`. */
  options?: Record<string, string>;
  /** The ISO 8601 time of the next run, in UTC. Absent when the schedule is off. */
  next?: string;
  /** The last run. Absent when there was none. */
  last?: ScheduleRun;
};

/** What a create states. As the engine declares it; `test/protocol-contract.test.ts` keeps the two equal. */
export type ScheduleInput = Omit<Schedule, "tag" | "id" | "next" | "last">;

/**
 * The fields one edit sets. An absent key keeps its value.
 *
 * `agent: null` removes the agent and the options, and is refused together with
 * options that are not empty. An `agent` other than the stored one removes the
 * options when the change has no `options` key. `options` replaces the whole
 * map, and `null` or `{}` removes it.
 */
export type ScheduleChange = Partial<Omit<ScheduleInput, "agent" | "options">> & {
  agent?: ChatAgent | null;
  options?: Record<string, string> | null;
};

/** What a delete answers with: the schedule that is gone. */
export type ScheduleReceipt = { tag: string; id: number };
