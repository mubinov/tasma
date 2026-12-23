import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { ProtocolError, type Client } from "@tasma/protocol";
import { scheduleKey } from "../../lib/schedule-order";
import { reopenNotice, useNoticeStore } from "../../store/notices";
import { daemonKeys } from "../queries";
import { readsEnded, refusalWords, usePendingVariables, WriteError, type WriteFailure } from "./notices";

type ScheduleWrite = {
  tag: string;
  id: number;
  /** For the announcement. */
  name: string;
  failure: WriteFailure;
};

export type ScheduleSwitch = ScheduleWrite & { on: boolean };

export type ScheduleDelete = ScheduleWrite;

// Under the projects, because `usePendingVariables` reads only that prefix.
const SWITCH_KEY = [...daemonKeys.projects(), "schedule-switch"] as const;

const DELETE_KEY = [...daemonKeys.projects(), "schedule-delete"] as const;

/** One queue, so a delete is sent after a switch change of the same schedule. */
const SCHEDULE_WRITE_SCOPE = { id: "schedule-write" };

function failureKey(write: ScheduleWrite): string {
  return `schedule-write-failure:${scheduleKey(write)}`;
}

/**
 * The write stays pending until the list holds its result, so the screen shows
 * no old value for a moment. The announcement comes after that wait: the switch
 * refuses a change before it.
 */
async function writeEnded(queryClient: QueryClient, write: ScheduleWrite, result: string): Promise<void> {
  useNoticeStore.getState().closeNotice(failureKey(write));

  await queryClient.invalidateQueries({ queryKey: daemonKeys.schedules() });
  await readsEnded(queryClient, daemonKeys.schedules());

  useNoticeStore.getState().announce(`“${write.name}” was ${result}.`);
}

function writeFailed(queryClient: QueryClient, write: ScheduleWrite, error: WriteError): void {
  const { title, line } = write.failure;

  reopenNotice({ key: failureKey(write), form: "failure", title, line: line(error), words: [refusalWords(error)] });
  // A write whose answer is lost may have been carried out.
  void queryClient.invalidateQueries({ queryKey: daemonKeys.schedules() });
}

export function scheduleSwitchOptions(queryClient: QueryClient, client: Client) {
  return mutationOptions<void, WriteError, ScheduleSwitch>({
    mutationKey: SWITCH_KEY,
    mutationFn: async ({ tag, id, on }) => {
      try {
        await client.updateSchedule(tag, id, { enabled: on });
      } catch (cause) {
        throw new WriteError(cause);
      }
    },
    retry: 0,
    scope: SCHEDULE_WRITE_SCOPE,
    onSuccess: (_, write) => writeEnded(queryClient, write, write.on ? "turned on" : "turned off"),
    onError: (error, write) => {
      writeFailed(queryClient, write, error);
    },
  });
}

function isGone(cause: unknown): boolean {
  return cause instanceof ProtocolError && cause.failure.kind === "store" && cause.failure.code === "schedule-not-found";
}

export function scheduleDeleteOptions(queryClient: QueryClient, client: Client) {
  return mutationOptions<void, WriteError, ScheduleDelete>({
    mutationKey: DELETE_KEY,
    mutationFn: async ({ tag, id }) => {
      try {
        await client.deleteSchedule(tag, id);
      } catch (cause) {
        if (!isGone(cause)) {
          throw new WriteError(cause);
        }
      }
    },
    retry: 0,
    scope: SCHEDULE_WRITE_SCOPE,
    onSuccess: (_, write) => writeEnded(queryClient, write, "deleted"),
    onError: (error, write) => {
      writeFailed(queryClient, write, error);
    },
  });
}

/** The values that the pending and queued switch writes set, by `scheduleKey`. */
export function usePendingScheduleSwitches(): ReadonlyMap<string, boolean> {
  return new Map(
    usePendingVariables<ScheduleSwitch>(SWITCH_KEY).map(({ variables }) => [scheduleKey(variables), variables.on]),
  );
}

/** The schedules with a pending or queued delete, by `scheduleKey`. */
export function usePendingScheduleDeletes(): ReadonlySet<string> {
  return new Set(usePendingVariables<ScheduleDelete>(DELETE_KEY).map(({ variables }) => scheduleKey(variables)));
}
