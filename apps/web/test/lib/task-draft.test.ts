import { describe, expect, it } from "vitest";
import { createInput, draftForProject, firstDraft, hasContent, type TaskDraft } from "../../src/lib/task-draft";

describe("firstDraft", () => {
  it("carries the given status and nothing else when the project declares one workflow", () => {
    expect(firstDraft("To Do", ["dev"]))
      .toEqual({ title: "", status: "To Do", priority: null, labels: [], workflow: null, body: "" });
  });

  it("takes the first workflow when the project declares two or more", () => {
    expect(firstDraft("To Do", ["dev", "spike"]).workflow).toBe("dev");
  });

  it("gives no workflow when the project declares none", () => {
    expect(firstDraft("To Do", []).workflow).toBeNull();
  });
});

describe("hasContent", () => {
  const first = firstDraft("To Do", ["dev", "spike"]);

  it("is false for a first draft, whose status and workflow were prefilled", () => {
    expect(hasContent(first, firstDraft("To Do", ["dev", "spike"]))).toBe(false);
  });

  it.each<[string, Partial<TaskDraft>]>([
    ["the title", { title: "Draw the map" }],
    ["a title of spaces", { title: " " }],
    ["the status", { status: "Done" }],
    ["the priority", { priority: "low" }],
    ["the labels", { labels: ["web"] }],
    ["the workflow", { workflow: "spike" }],
    ["the body", { body: "Notes" }],
  ])("is true for a change of %s", (_field, change) => {
    expect(hasContent(first, { ...first, ...change })).toBe(true);
  });

  it("is false for labels equal to the first ones in a new list", () => {
    const labelled: TaskDraft = { ...first, labels: ["web"] };

    expect(hasContent(labelled, { ...labelled, labels: ["web"] })).toBe(false);
  });
});

describe("createInput", () => {
  it("sends the status and the title as typed, and leaves out a null priority, empty labels and an empty body", () => {
    expect(createInput({ ...firstDraft("Backlog", ["dev"]), title: "  Draw the map " })).toEqual({
      title: "  Draw the map ",
      status: "Backlog",
    });
  });

  it("sends a priority, the labels, the workflow and a body that are set", () => {
    expect(createInput({
      title: "Map",
      status: "Done",
      priority: "high",
      labels: ["web", "ops"],
      workflow: "spike",
      body: "Notes\n",
    })).toEqual({ title: "Map", status: "Done", priority: "high", labels: ["web", "ops"], workflow: "spike", body: "Notes\n" });
  });

  it("sends no workflow when the draft has none", () => {
    const input = createInput({ ...firstDraft("Done", []), title: "Map" });

    expect(Object.keys(input)).not.toContain("workflow");
  });

  it("never sends an order", () => {
    const input = createInput({
      title: "Map",
      status: "Done",
      priority: "high",
      labels: ["web"],
      workflow: "dev",
      body: "Notes",
    });

    expect(Object.keys(input)).not.toContain("order");
  });

  it("sends a copy of the labels, not the draft's own list", () => {
    const labels = ["web"];
    const input = createInput({ ...firstDraft("Done", []), title: "Map", labels });

    expect(input.labels).not.toBe(labels);
  });
});

describe("draftForProject", () => {
  const DELTA = {
    statuses: ["backlog", "Review", "Done"],
    default_status: "backlog",
    priorities: ["Urgent", "high"],
    workflows: ["spike", "dev"],
  };
  const draft: TaskDraft = {
    title: "Map",
    status: "To Do",
    priority: "medium",
    labels: ["web"],
    workflow: "triage",
    body: "Notes",
  };

  it("gives the status of the column with no pick, no priority and the first workflow", () => {
    expect(draftForProject(draft, {}, DELTA, "Review"))
      .toEqual({ ...draft, status: "Review", priority: null, workflow: "spike" });
  });

  it("gives the default status of the project with no pick and no column status", () => {
    expect(draftForProject(draft, {}, DELTA, undefined).status).toBe("backlog");
  });

  it("keeps a picked status that the project has, in the spelling of the project", () => {
    expect(draftForProject(draft, { status: "DONE" }, DELTA, "Review").status).toBe("Done");
  });

  it.each([
    { columnStatus: "Review", status: "Review" },
    { columnStatus: undefined, status: "backlog" },
  ])(
    "gives $status for a picked status that the project does not have, with the column status $columnStatus",
    ({ columnStatus, status }) => {
      expect(draftForProject(draft, { status: "To Do" }, DELTA, columnStatus).status).toBe(status);
    },
  );

  it("keeps a picked priority that the project has, in the spelling of the project", () => {
    expect(draftForProject(draft, { priority: "urgent" }, DELTA, undefined).priority).toBe("Urgent");
  });

  it.each([
    { picked: "medium" },
    { picked: null },
  ])("gives no priority for the picked priority $picked", ({ picked }) => {
    expect(draftForProject(draft, { priority: picked }, DELTA, undefined).priority).toBeNull();
  });

  it("keeps a picked workflow that the project declares", () => {
    expect(draftForProject(draft, { workflow: "dev" }, DELTA, undefined).workflow).toBe("dev");
  });

  it("gives the first workflow of the project for a picked workflow that the project does not declare", () => {
    expect(draftForProject(draft, { workflow: "triage" }, DELTA, undefined).workflow).toBe("spike");
  });

  it("does not match a picked workflow that differs in case", () => {
    expect(draftForProject(draft, { workflow: "DEV" }, DELTA, undefined).workflow).toBe("spike");
  });

  it.each([
    { what: "one workflow", workflows: ["dev"] },
    { what: "no workflow", workflows: [] },
  ])("gives no workflow when the project declares $what", ({ workflows }) => {
    expect(draftForProject(draft, { workflow: "dev" }, { ...DELTA, workflows }, undefined).workflow).toBeNull();
  });

  it("keeps the title, the labels and the body", () => {
    const next = draftForProject(draft, { status: "Done", priority: "high", workflow: "dev" }, DELTA, undefined);

    expect(next).toEqual({ title: "Map", status: "Done", priority: "high", labels: ["web"], workflow: "dev", body: "Notes" });
    expect(next.labels).toBe(draft.labels);
  });
});
