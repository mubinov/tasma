// A schedule of a project: a prompt, and when to run it.

import type { ChatAgent } from "./chat.js";

export type ScheduleDay = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

/** As the engine declares it; `test/protocol-contract.test.ts` keeps the two equal. */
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
};
