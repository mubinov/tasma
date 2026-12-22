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
import { isChatAgent, routes } from "@tasma/protocol";
import type { Schedule, ScheduleInput, ScheduleReceipt, Success } from "@tasma/protocol";
import { hiddenOption, isRecord } from "../chats/options.js";
import type { Publish } from "../events/feed.js";
import { DaemonError } from "../http/failure.js";
import type { RouteEntry } from "../http/router.js";
import { assertNoQuery } from "../tasks/filter.js";
import { scheduleIdOf, toChange } from "../tasks/input.js";
import type { WriteQueue } from "../tasks/serialize.js";

function isTexts(values: Record<string, unknown>): values is Record<string, string> {
  return Object.values(values).every((value) => typeof value === "string");
}

/**
 * Refuses an option that the start of a chat refuses. An agent or options of a
 * wrong shape pass: the engine refuses them.
 */
function checkOptions({ agent, options }: Record<string, unknown>): void {
  if (typeof agent !== "string" || !isChatAgent(agent)) return;
  if (!isRecord(options) || !isTexts(options)) return;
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
export function scheduleRoutes(options: { root?: string; writes: WriteQueue; publish: Publish }): RouteEntry[] {
  const { root, writes, publish } = options;

  return [
    {
      route: routes.listAllSchedules,
      handler: async (request): Promise<Success<Schedule[]>> => {
        assertNoQuery(request.query);
        const { schedules, diagnostics } = await readAllSchedules(root);
        return { data: schedules, diagnostics };
      },
    },
    {
      route: routes.listSchedules,
      handler: async (request): Promise<Success<Schedule[]>> => {
        assertNoQuery(request.query);
        const { schedules, diagnostics } = await readSchedules({ project: request.params.project!, root });
        return { data: schedules, diagnostics };
      },
    },
    {
      route: routes.createSchedule,
      handler: async (request): Promise<Success<Schedule>> => {
        assertNoQuery(request.query);
        const project = request.params.project!;
        const input = toChange(request.body);
        checkOptions(input);
        const { schedule, diagnostics } = await writes.run(project, () =>
          createSchedule({ project, root }, input as unknown as ScheduleInput));
        publish({ kind: "schedule", tag: project });
        return { data: schedule, diagnostics };
      },
    },
    {
      route: routes.readSchedule,
      handler: async (request): Promise<Success<Schedule>> => {
        assertNoQuery(request.query);
        const project = request.params.project!;
        const { schedule, diagnostics } = await readSchedule({ project, root }, scheduleIdOf(request.params.schedule!));
        return { data: schedule, diagnostics };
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
          return { data: schedule, diagnostics };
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
        await writes.run(project, () => deleteSchedule({ project, root }, id));
        publish({ kind: "schedule", tag: project });
        return { data: { tag: project, id }, diagnostics: [] };
      },
    },
  ];
}
