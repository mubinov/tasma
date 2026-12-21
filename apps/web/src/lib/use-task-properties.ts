import { useMutation, useQuery, type QueryClient } from "@tanstack/react-query";
import type { Client, Config, Frontmatter, TaskEntry, TaskInput, Workflow } from "@tasma/protocol";
import { taskWriteOptions, usePendingTaskWrites, type TaskWrites } from "../api/mutations";
import { workflowQuery } from "../api/queries";
import { applyPending, type TaskWrite } from "./board";
import { statusMoveWrites } from "./order";
import {
  applyPendingFrontmatter,
  priorityChoices,
  statusChoices,
  stepChoices,
  workflowChoices,
  type PickerRow,
  type PropertyRow,
} from "./task-properties";
import { pageFailureLine } from "./write-failure";

export type TaskPropertiesOptions = {
  queryClient: QueryClient;
  client: Client;
  /** The project the task belongs to. */
  tag: string;
  id: string;
  /** The frontmatter of the last read that landed. */
  frontmatter: Frontmatter;
  config: Config;
  /** Every task of the project, which a status change reads its target column from. */
  entries: readonly TaskEntry[];
};

export type TaskProperties = {
  /** The frontmatter with the pending writes of this task laid over it. */
  frontmatter: Frontmatter;
  status: PropertyRow;
  priority: PropertyRow;
  /** `null` when the project declares fewer than two workflows. */
  workflow: PropertyRow | null;
  /**
   * The workflow that `frontmatter` names. `null` for a workflow that does not
   * read, `undefined` while the read is in flight.
   */
  liveWorkflow: Workflow | null | undefined;
  /** `null` while the page knows no step to offer and the task holds none. */
  step: PropertyRow | null;
  /** Every task of the project, which the pickers offer. */
  entries: readonly TaskEntry[];
  labels: PickerRow<readonly string[]>;
  blockedBy: PickerRow<readonly string[]>;
  parent: PickerRow<string | null>;
};

/**
 * The editable values of the task sidebar: what each row offers, whether a
 * write of it is in flight, and what a pick sends. Each pick is its own write.
 */
export function useTaskProperties(options: TaskPropertiesOptions): TaskProperties {
  const { queryClient, client, tag, id, frontmatter, config, entries } = options;
  const { mutate: write, mutateAsync: writeAsync } = useMutation(taskWriteOptions(queryClient, client));
  const pending = usePendingTaskWrites([tag]);
  const live = applyPendingFrontmatter(frontmatter, pending.writes);
  // Not under Suspense: a read or a pick can bring a workflow name the loader
  // did not read, and a new key would suspend the page until its read lands.
  const { data: workflowRead } = useQuery({
    ...workflowQuery(client, live.workflow ?? ""),
    enabled: live.workflow !== undefined,
  });
  const liveWorkflow = workflowRead === null ? null : workflowRead?.data;

  function busy(key: string): boolean {
    return pending.writes.some((sent) => sent.id === id && key in sent.change);
  }

  /** One notice title covers every property, and the row names itself in the muted line. */
  function taskWrites(writes: readonly TaskWrite[], property: string): TaskWrites {
    return { id, writes, failure: { title: `${id} was not changed`, line: (error) => pageFailureLine(error, property) } };
  }

  function sendWrites(writes: readonly TaskWrite[], property: string): void {
    write(taskWrites(writes, property));
  }

  function send(change: TaskInput, property: string): void {
    sendWrites([{ id, change }], property);
  }

  /** An empty list is sent as `null`, which removes the key rather than leaving an empty list in the file. */
  function sendList(key: "labels" | "blocked_by", next: readonly string[], property: string): void {
    send({ [key]: next.length === 0 ? null : [...next] }, property);
  }

  /** The status write is the card menu's "Move to": the task lands at the top of its new column. */
  function pickStatus(value: string | null): void {
    if (value === null) {
      return;
    }

    // The page's own read, never the listing: the unchanged-values guard of
    // placeWrites answers against the value the menu fired on, so a listing
    // that lags behind the file cannot drop the write.
    const moved: TaskEntry = { id, path: "", frontmatter: live, blocked: false };

    sendWrites(statusMoveWrites({ tag, config }, applyPending(entries, pending.writes), moved, value), "Status");
  }

  /** The steps belong to the workflow, so a pick clears the step, and gives back the words that name it. */
  async function pickWorkflow(value: string | null): Promise<string | undefined> {
    const { step } = live;

    try {
      await writeAsync(taskWrites([{ id, change: { workflow: value, step: null } }], "Workflow"));
    } catch {
      // The factory opened the failure notice.
      return undefined;
    }

    return step === undefined ? undefined : `The step ${step} is cleared.`;
  }

  const steps = stepChoices(liveWorkflow);

  return {
    frontmatter: live,
    status: {
      choices: statusChoices(config),
      match: "without case",
      busy: busy("status"),
      onPick: pickStatus,
    },
    priority: {
      choices: priorityChoices(config),
      match: "without case",
      busy: busy("priority"),
      onPick: (value) => {
        send({ priority: value }, "Priority");
      },
    },
    workflow: config.workflows.length < 2
      ? null
      : {
          choices: workflowChoices(config),
          // A workflow name is a folder name.
          match: "exact",
          busy: busy("workflow"),
          onPick: pickWorkflow,
        },
    liveWorkflow,
    step: steps.length === 0 && live.step === undefined
      ? null
      : {
          choices: steps,
          // A step differing in case is a step the workflow does not declare,
          // and the menu has to leave it unchecked for a pick to repair the row.
          match: "exact",
          busy: busy("step"),
          onPick: (value) => {
            send({ step: value }, "Step");
          },
        },
    entries,
    labels: {
      busy: busy("labels"),
      onPick: (next) => {
        sendList("labels", next, "Labels");
      },
    },
    blockedBy: {
      busy: busy("blocked_by"),
      onPick: (next) => {
        sendList("blocked_by", next, "Blocked by");
      },
    },
    parent: {
      busy: busy("parent"),
      onPick: (value) => {
        send({ parent: value }, "Parent");
      },
    },
  };
}
