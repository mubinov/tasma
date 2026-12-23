import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { ProtocolError, type Client, type ScheduleChange, type ScheduleInput } from "@tasma/protocol";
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

export type ScheduleCreate = { tag: string; input: ScheduleInput };

export type ScheduleEdit = { tag: string; id: number; change: ScheduleChange };

// Under the projects, because `usePendingVariables` reads only that prefix.
const SWITCH_KEY = [...daemonKeys.projects(), "schedule-switch"] as const;

const DELETE_KEY = [...daemonKeys.projects(), "schedule-delete"] as const;

const CREATE_KEY = [...daemonKeys.projects(), "schedule-create"] as const;

const EDIT_KEY = [...daemonKeys.projects(), "schedule-edit"] as const;

/** One queue, so a delete or an edit is sent after a switch change of the same schedule. */
const SCHEDULE_WRITE_SCOPE = { id: "schedule-write" };

function failureKey(write: ScheduleWrite): string {
  return `schedule-write-failure:${scheduleKey(write)}`;
}

/** Ends when the list holds the result of a write, so the screen shows no old value for a moment. */
async function listRead(queryClient: QueryClient): Promise<void> {
  await queryClient.invalidateQueries({ queryKey: daemonKeys.schedules() });
  await readsEnded(queryClient, daemonKeys.schedules());
}

/** The announcement comes after the wait: the switch refuses a change before it. */
async function writeEnded(queryClient: QueryClient, write: ScheduleWrite, result: string): Promise<void> {
  useNoticeStore.getState().closeNotice(failureKey(write));

  await listRead(queryClient);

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

/** A write of the schedule dialog, which stays open until the write ends and shows the failure itself. */
function dialogWriteOptions<Write>(
  queryClient: QueryClient,
  mutationKey: readonly string[],
  request: (write: Write) => Promise<unknown>,
) {
  return mutationOptions<void, WriteError, Write>({
    mutationKey,
    mutationFn: async (write) => {
      try {
        await request(write);
      } catch (cause) {
        throw new WriteError(cause);
      }
    },
    retry: 0,
    scope: SCHEDULE_WRITE_SCOPE,
    onSuccess: () => listRead(queryClient),
    onError: () => {
      void queryClient.invalidateQueries({ queryKey: daemonKeys.schedules() });
    },
  });
}

export function scheduleCreateOptions(queryClient: QueryClient, client: Client) {
  return dialogWriteOptions<ScheduleCreate>(queryClient, CREATE_KEY, ({ tag, input }) => (
    client.createSchedule(tag, input)
  ));
}

export function scheduleEditOptions(queryClient: QueryClient, client: Client) {
  return dialogWriteOptions<ScheduleEdit>(queryClient, EDIT_KEY, ({ tag, id, change }) => (
    client.updateSchedule(tag, id, change)
  ));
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
