import type { RegisteredRouter } from "@tanstack/react-router";
import type { Chat, Frontmatter, Workflow } from "@tasma/protocol";
import { isFinalStatus } from "./board";

const STEP_ACTION = "data-step-action";

export const STEP_ACTION_MARK = { [STEP_ACTION]: "" };

export const STEP_ACTION_SELECTOR = `[${STEP_ACTION}]`;

/** The latest location is the task view of the task. A navigation that still loads counts as done. */
export function latestOnTask(router: RegisteredRouter, tag: string, id: string): boolean {
  const { pathname } = router.buildLocation({ to: "/tasks/$project/$task", params: { project: tag, task: id } });

  return router.latestLocation.pathname === pathname;
}

/**
 * Opens the task view from the board, and then `chat` in its panel by a
 * replace. The task view opens first, so the panel takes focus as there: a
 * change of the path moves focus to <main>, and the panel takes it only when
 * `?chat` changes on the task view. A navigation away during its load stays.
 */
export async function openFromBoard(router: RegisteredRouter, tag: string, id: string, chat?: number): Promise<void> {
  const params = { project: tag, task: id };

  await router.navigate({ to: "/tasks/$project/$task", params });
  if (chat !== undefined && latestOnTask(router, tag, id)) {
    await router.navigate({ to: "/tasks/$project/$task", params, search: { chat: String(chat) }, replace: true });
  }
}

/**
 * The step that the start route runs for the task, or null when the task has
 * no workflow, its workflow is not read, or its step is not in the workflow.
 */
export function actionStep(
  { workflow: name, step }: Pick<Frontmatter, "workflow" | "step">,
  workflow: Workflow | null | undefined,
): string | null {
  if (name === undefined || !workflow) {
    return null;
  }
  if (step === undefined) {
    return workflow.steps[0]?.name ?? null;
  }
  return workflow.steps.some((candidate) => candidate.name === step) ? step : null;
}

export type StepAction
  = | { kind: "start"; step: string }
    | { kind: "open"; step: string; chat: number };

/**
 * `chats` in the order the daemon lists them, oldest first. The rule must agree
 * with `continues` of the start route in `apps/daemon/src/chats/start.ts`.
 */
export function stepAction(step: string, chats: readonly Chat[]): StepAction {
  const latest = chats.at(-1);

  return latest?.step === step && latest.seq > 0 && latest.state !== "failed"
    ? { kind: "open", step, chat: latest.chat }
    : { kind: "start", step };
}

export type StepMove
  = | { kind: "move"; step: string }
    | { kind: "complete"; status: string };

/**
 * What the Chat menu of `chat` does to the task: move it to the next step, or
 * complete it on the last step. `chats` in the order the daemon lists them,
 * oldest first.
 */
export function stepMove(
  task: Pick<Frontmatter, "workflow" | "step" | "status">,
  workflow: Workflow | null | undefined,
  chats: readonly Chat[],
  chat: number,
  finalStatuses: readonly string[],
): StepMove | null {
  const step = actionStep(task, workflow);
  const latest = chats.at(-1);

  if (step === null || latest?.chat !== chat || latest.step !== step || isFinalStatus(task.status, finalStatuses)) {
    return null;
  }

  const steps = workflow!.steps;
  const next = steps[steps.findIndex((candidate) => candidate.name === step) + 1];

  // The engine refuses an empty `final_statuses`.
  return next === undefined ? { kind: "complete", status: finalStatuses[0]! } : { kind: "move", step: next.name };
}

export function stepActionVerb({ kind }: StepAction): string {
  return kind === "start" ? "Start" : "Open";
}
