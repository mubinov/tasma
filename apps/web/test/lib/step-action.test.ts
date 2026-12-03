import type { Chat, Workflow } from "@tasma/protocol";
import { describe, expect, it } from "vitest";
import { actionStep, stepAction, stepActionVerb, stepMove } from "../../src/lib/step-action";
import { chatRecord } from "../chat-daemon";
import { WORKFLOW } from "../task-screen-fixtures";

function chat(number: number, fields: Partial<Chat> = {}): Chat {
  return chatRecord({ chat: number, step: "research", seq: 4, state: "working", ...fields });
}

describe("actionStep", () => {
  it("gives null for a task with no workflow", () => {
    expect(actionStep({ step: "research" }, WORKFLOW)).toBeNull();
  });

  it.each([undefined, null])("gives null while the workflow is %s", (workflow) => {
    expect(actionStep({ workflow: "dev", step: "research" }, workflow)).toBeNull();
  });

  it("gives null for a step that the workflow does not have", () => {
    expect(actionStep({ workflow: "dev", step: "deploy" }, WORKFLOW)).toBeNull();
  });

  it("gives the first step of the workflow for a task with no step", () => {
    expect(actionStep({ workflow: "dev" }, WORKFLOW)).toBe("research");
  });

  it("gives null for a task with no step when the workflow has no step", () => {
    const empty: Workflow = { ...WORKFLOW, steps: [] };

    expect(actionStep({ workflow: "dev" }, empty)).toBeNull();
  });

  it("gives the step of the task", () => {
    expect(actionStep({ workflow: "dev", step: "approve" }, WORKFLOW)).toBe("approve");
  });
});

describe("stepAction", () => {
  it("starts when the task has no chat", () => {
    expect(stepAction("research", [])).toEqual({ kind: "start", step: "research" });
  });

  it.each([
    ["working", { state: "working" }],
    ["needs-you", { state: "needs-you" }],
    ["continued-outside", { state: "continued-outside", where: "vscode" }],
  ] as const)("opens the latest chat of the step when it is %s", (_name, status) => {
    expect(stepAction("research", [chat(1), chat(2, status)])).toEqual({ kind: "open", step: "research", chat: 2 });
  });

  it("starts when the latest chat of the step failed", () => {
    expect(stepAction("research", [chat(1), chat(2, { state: "failed" })])).toEqual({ kind: "start", step: "research" });
  });

  it("starts when the latest chat of the step has no first message", () => {
    expect(stepAction("research", [chat(1, { seq: 0 })])).toEqual({ kind: "start", step: "research" });
  });

  it("starts when the latest chat is of another step, also when an older chat is of the step", () => {
    expect(stepAction("research", [chat(1), chat(2, { step: "approve" })])).toEqual({ kind: "start", step: "research" });
  });
});

describe("stepMove", () => {
  const THREE_STEPS: Workflow = {
    ...WORKFLOW,
    steps: [
      { name: "research", file: "/w/dev/research.md", owner: "agent" },
      { name: "build", file: "/w/dev/build.md", owner: "agent" },
      { name: "approve", file: "/w/dev/approve.md", owner: "human" },
    ],
  };
  const FINAL = ["Done", "Dropped"];
  const OPEN = "In Progress";

  it("moves a task on a middle step to the next step", () => {
    const task = { workflow: "dev", step: "build", status: OPEN };

    expect(stepMove(task, THREE_STEPS, [chat(1), chat(2, { step: "build" })], 2, FINAL))
      .toEqual({ kind: "move", step: "approve" });
  });

  it("moves a task with no step, whose newest chat is on the first step, to the second step", () => {
    expect(stepMove({ workflow: "dev", status: OPEN }, THREE_STEPS, [chat(1)], 1, FINAL))
      .toEqual({ kind: "move", step: "build" });
  });

  it("completes a task on the last step with the first final status", () => {
    const task = { workflow: "dev", step: "approve", status: OPEN };

    expect(stepMove(task, THREE_STEPS, [chat(3, { step: "approve" })], 3, FINAL))
      .toEqual({ kind: "complete", status: "Done" });
  });

  it("gives null for a task with no workflow", () => {
    expect(stepMove({ step: "build", status: OPEN }, THREE_STEPS, [chat(2, { step: "build" })], 2, FINAL)).toBeNull();
  });

  it.each([undefined, null])("gives null while the workflow is %s", (workflow) => {
    const task = { workflow: "dev", step: "build", status: OPEN };

    expect(stepMove(task, workflow, [chat(2, { step: "build" })], 2, FINAL)).toBeNull();
  });

  it("gives null for a step that the workflow does not have", () => {
    const task = { workflow: "dev", step: "deploy", status: OPEN };

    expect(stepMove(task, THREE_STEPS, [chat(2, { step: "deploy" })], 2, FINAL)).toBeNull();
  });

  it("gives null for a chat that is not the newest chat of the task", () => {
    const task = { workflow: "dev", step: "build", status: OPEN };

    expect(stepMove(task, THREE_STEPS, [chat(1, { step: "build" }), chat(2, { step: "build" })], 1, FINAL)).toBeNull();
  });

  it("gives null for the newest chat when it is of another step", () => {
    const task = { workflow: "dev", step: "build", status: OPEN };

    expect(stepMove(task, THREE_STEPS, [chat(1, { step: "build" }), chat(2)], 2, FINAL)).toBeNull();
  });

  it.each(["Done", "dropped"])("gives null for a task with the final status %s", (status) => {
    const task = { workflow: "dev", step: "build", status };

    expect(stepMove(task, THREE_STEPS, [chat(2, { step: "build" })], 2, FINAL)).toBeNull();
  });
});

describe("stepActionVerb", () => {
  it("says Start for a start and Open for an open", () => {
    expect(stepActionVerb({ kind: "start", step: "research" })).toBe("Start");
    expect(stepActionVerb({ kind: "open", step: "research", chat: 2 })).toBe("Open");
  });
});
