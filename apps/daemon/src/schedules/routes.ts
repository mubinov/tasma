// The routes over the schedules of the projects of one tree: the lists, one
// schedule, and the create, the edit and the delete of one.

import {
  createSchedule,
  deleteSchedule,
  readAllSchedules,
  readSchedule,
  readSchedules,
  updateSchedule,
} from "@tasma/engine";
import { AGENT_OPTION_RULES, DAEMON_NAME, isChatAgent, printable, routes } from "@tasma/protocol";
import type { Diagnostic, Schedule, ScheduleInput, ScheduleReceipt, Success } from "@tasma/protocol";
import { hiddenOption, isRecord } from "../chats/options.js";
import type { Publish } from "../events/feed.js";
import { causeOf, DaemonError } from "../http/failure.js";
import type { RouteEntry } from "../http/router.js";
import { assertNoQuery } from "../tasks/filter.js";
import { scheduleIdOf, toChange } from "../tasks/input.js";
import type { WriteQueue } from "../tasks/serialize.js";
import type { ScheduleRuns } from "./runs.js";

function isTexts(values: Record<string, unknown>): values is Record<string, string> {
  return Object.values(values).every((value) => typeof value === "string");
}

/**
 * Refuses an option that the Auto values of the agent replace at each run, and
 * an option that the start of a chat refuses. An agent or options of a
 * wrong shape pass: the engine refuses them.
 */
function checkOptions({ agent, options }: Record<string, unknown>): void {
  if (typeof agent !== "string" || !isChatAgent(agent)) return;
  if (!isRecord(options) || !isTexts(options)) return;
  const replaced = Object.keys(AGENT_OPTION_RULES[agent].auto).find((configId) => Object.hasOwn(options, configId));
  if (replaced !== undefined) {
    const message = `a schedule cannot set "${replaced}": its chats always start in the Auto mode of the agent`;
    throw new DaemonError("option-refused", message);
  }
  const refusal = hiddenOption(agent, options);
  if (refusal !== undefined) throw new DaemonError("option-refused", refusal);
}

/** The fields of `schedule` after `change`, under the rules `ScheduleChange` states. */
function merged(schedule: Schedule, change: Record<string, unknown>): Record<string, unknown> {
  const fields: Record<string, unknown> = { ...schedule };
  delete fields.tag;
  delete fields.id;
  if (Object.hasOwn(change, "agent") && change.agent !== schedule.agent) delete fields.options;
  return { ...fields, ...change };
}

/**
 * The schedule routes, against the entries the contract declares.
 *
 * Each write takes the turn of its project in the queue the project routes
 * share, so it cannot land in the old folder of a project that is renamed. The
 * engine checks every field at run time, so the casts state no more than the
 * wire type does.
 */
export function scheduleRoutes(options: {
  root?: string;
  writes: WriteQueue;
  publish: Publish;
  runs: ScheduleRuns;
  /** Where a failed write of the run state is reported. */
  stderr?: { write(text: string): unknown };
}): RouteEntry[] {
  const { root, writes, publish, runs, stderr = process.stderr } = options;

  /**
   * Changes the run state after the write of a schedule. The schedule is saved
   * by then, so a failure does not refuse the request: the next `sync` repairs
   * the state.
   */
  async function changeState<T>(project: string, change: () => Promise<T>): Promise<T | undefined> {
    try {
      return await change();
    } catch (error) {
      const message = `the run state of the schedules of project ${project} is not saved: ${causeOf(error)}`;
      stderr.write(`${DAEMON_NAME}: ${printable(message)}\n`);
      return undefined;
    }
  }

  return [
    {
      route: routes.listAllSchedules,
      handler: async (request): Promise<Success<Schedule[]>> => {
        assertNoQuery(request.query);
        const { schedules, diagnostics } = await readAllSchedules(root);
        const data: Schedule[] = [];
        for (const tag of new Set(schedules.map((schedule) => schedule.tag))) {
          const described = await runs.describe(tag, schedules.filter((schedule) => schedule.tag === tag));
          data.push(...described.schedules);
          diagnostics.push(...described.diagnostics);
        }
        return { data, diagnostics };
      },
    },
    {
      route: routes.listSchedules,
      handler: async (request): Promise<Success<Schedule[]>> => {
        assertNoQuery(request.query);
        const project = request.params.project!;
        const { schedules, diagnostics } = await readSchedules({ project, root });
        const described = await runs.describe(project, schedules);
        return { data: described.schedules, diagnostics: [...diagnostics, ...described.diagnostics] };
      },
    },
    {
      route: routes.createSchedule,
      handler: async (request): Promise<Success<Schedule>> => {
        assertNoQuery(request.query);
        const project = request.params.project!;
        const input = toChange(request.body);
        checkOptions(input);
        const created = await writes.run(project, async () => {
          const { schedule, diagnostics } = await createSchedule({ project, root }, input as unknown as ScheduleInput);
          await changeState(project, () => runs.reset(project, schedule));
          const described = await runs.describe(project, [schedule]);
          return { data: described.schedules[0]!, diagnostics };
        });
        publish({ kind: "schedule", tag: project });
        return created;
      },
    },
    {
      route: routes.readSchedule,
      handler: async (request): Promise<Success<Schedule>> => {
        assertNoQuery(request.query);
        const project = request.params.project!;
        const { schedule, diagnostics } = await readSchedule({ project, root }, scheduleIdOf(request.params.schedule!));
        const described = await runs.describe(project, [schedule]);
        return { data: described.schedules[0]!, diagnostics: [...diagnostics, ...described.diagnostics] };
      },
    },
    {
      route: routes.updateSchedule,
      handler: async (request): Promise<Success<Schedule>> => {
        assertNoQuery(request.query);
        const project = request.params.project!;
        const id = scheduleIdOf(request.params.schedule!);
        const change = toChange(request.body);
        const updated = await writes.run(project, async () => {
          const stored = await readSchedule({ project, root }, id);
          const input = merged(stored.schedule, change);
          // Without either key the edit adds no refused option, and a schedule
          // whose file holds one can still be renamed or turned off.
          if (Object.hasOwn(change, "agent") || Object.hasOwn(change, "options")) checkOptions(input);
          const { schedule, diagnostics } = await updateSchedule({ project, root }, id, input as ScheduleInput);
          const synced = await changeState(project, () => runs.sync(project, [schedule]));
          const described = await runs.describe(project, [schedule]);
          // `sync` repairs a damaged file, so its own read is the one that finds the damage.
          const found: Diagnostic[] = (synced ?? described).diagnostics;
          return { data: described.schedules[0]!, diagnostics: [...diagnostics, ...found] };
        });
        publish({ kind: "schedule", tag: project });
        return updated;
      },
    },
    {
      route: routes.deleteSchedule,
      handler: async (request): Promise<Success<ScheduleReceipt>> => {
        assertNoQuery(request.query);
        const project = request.params.project!;
        const id = scheduleIdOf(request.params.schedule!);
        await writes.run(project, async () => {
          await deleteSchedule({ project, root }, id);
          await changeState(project, () => runs.remove(project, id));
        });
        publish({ kind: "schedule", tag: project });
        return { data: { tag: project, id }, diagnostics: [] };
      },
    },
  ];
}
