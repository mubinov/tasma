import type { Config, TaskInput } from "@tasma/protocol";

/** The fields of the create dialog, as they show them. */
export type TaskDraft = {
  title: string;
  status: string;
  /** `null` for none. */
  priority: string | null;
  labels: readonly string[];
  /** `null` when the project declares fewer than two workflows, and the dialog shows no Workflow row. */
  workflow: string | null;
  body: string;
};

/** What a create sends. It always names the status the draft shows. */
export type CreateInput = TaskInput & { title: string; status: string };

/** The workflow the Workflow field starts on, or `null` when the project has no Workflow field. */
function workflowFieldStart(workflows: readonly string[]): string | null {
  return workflows.length < 2 ? null : workflows[0]!;
}

export function firstDraft(status: string, workflows: readonly string[]): TaskDraft {
  return { title: "", status, priority: null, labels: [], workflow: workflowFieldStart(workflows), body: "" };
}

function sameList(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((item, index) => item === right[index]);
}

/** Whether the draft differs from the draft the dialog opened with, so a cancel would lose it. */
export function hasContent(first: TaskDraft, draft: TaskDraft): boolean {
  return draft.title !== first.title
    || draft.status !== first.status
    || draft.priority !== first.priority
    || !sameList(draft.labels, first.labels)
    || draft.workflow !== first.workflow
    || draft.body !== first.body;
}

/**
 * The values the user picked by hand in the Status, Priority and Workflow
 * menus. `priority: null` is a pick of None.
 */
export type PickedValues = { status?: string; priority?: string | null; workflow?: string };

function spelling(names: readonly string[], value: string): string | undefined {
  const key = value.toLowerCase();

  return names.find((name) => name.toLowerCase() === key);
}

/**
 * The draft in the project of `config`. A picked status or priority stays in
 * the spelling of that project when the project has it, without case. Else the
 * status is `columnStatus`, else the project's `default_status`, and the
 * priority is none. The workflow is `null` when the project declares fewer
 * than two workflows. Else a picked workflow stays when the project declares it
 * with the same case, since a workflow name is a folder name, and else the
 * workflow is the project's first one.
 */
export function draftForProject(
  draft: TaskDraft,
  picked: PickedValues,
  config: Pick<Config, "statuses" | "priorities" | "default_status" | "workflows">,
  columnStatus: string | undefined,
): TaskDraft {
  const status = picked.status === undefined ? undefined : spelling(config.statuses, picked.status);
  const priority = typeof picked.priority === "string" ? spelling(config.priorities, picked.priority) : undefined;
  const fieldStart = workflowFieldStart(config.workflows);
  const workflow = fieldStart !== null && picked.workflow !== undefined && config.workflows.includes(picked.workflow)
    ? picked.workflow
    : fieldStart;

  return { ...draft, status: status ?? columnStatus ?? config.default_status, priority: priority ?? null, workflow };
}

/**
 * A draft with no workflow names none, so the daemon applies the project's
 * first workflow. The daemon places the card by its column's rules, so a
 * create names no order.
 */
export function createInput(draft: TaskDraft): CreateInput {
  return {
    title: draft.title,
    status: draft.status,
    ...(draft.priority === null ? {} : { priority: draft.priority }),
    ...(draft.labels.length === 0 ? {} : { labels: [...draft.labels] }),
    ...(draft.workflow === null ? {} : { workflow: draft.workflow }),
    ...(draft.body === "" ? {} : { body: draft.body }),
  };
}
