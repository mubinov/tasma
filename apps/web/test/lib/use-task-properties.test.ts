import { QueryClientProvider } from "@tanstack/react-query";
import {
  createClient,
  type Config,
  type Frontmatter,
  type TaskEntry,
  type TransportReply,
  type Workflow,
} from "@tasma/protocol";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { createAppQueryClient } from "../../src/api/client";
import { useTaskProperties } from "../../src/lib/use-task-properties";
import { heldBack, refusalReply, stubTransport, successReply } from "../helpers";

const TAG = "NOTE";

const TASK_PATH = "/projects/NOTE/tasks/NOTE-3";

const PATCH = `PATCH ${TASK_PATH}`;

const CONFIG: Config = {
  statuses: ["Backlog", "In Progress", "Done"],
  default_status: "Backlog",
  final_statuses: ["Done"],
  priorities: ["high", "low"],
  workflows: [],
  instructions: [],
};

function frontmatter(fields: Partial<Frontmatter> = {}): Frontmatter {
  return {
    id: "NOTE-3",
    title: "Build the parser",
    status: "In Progress",
    created: "2026-09-01T10:00:00Z",
    updated: "2026-09-01T10:00:00Z",
    next_comment_id: 1,
    ...fields,
  };
}

const TWO_WORKFLOWS: Config = { ...CONFIG, workflows: ["docs", "dev"] };

function workflow(name: string, steps: readonly string[]): Workflow {
  return {
    name,
    file: `/w/${name}/workflow.yml`,
    instructions: [],
    steps: steps.map((step) => ({ name: step, file: `/w/${name}/${step}.md`, owner: "agent" })),
  };
}

const DEV = workflow("dev", ["research", "approve"]);

const DOCS = workflow("docs", ["outline", "publish"]);

type Options = {
  entries?: readonly TaskEntry[];
  config?: Config;
  fields?: Partial<Frontmatter>;
  replies?: Record<string, TransportReply | Promise<TransportReply>>;
};

function renderProperties({ entries = [], config = CONFIG, fields = {}, replies = {} }: Options = {}) {
  const { transport, requests } = stubTransport({
    [PATCH]: successReply({ id: "NOTE-3" }),
    "/workflows/dev": successReply(DEV),
    "/workflows/docs": successReply(DOCS),
    ...replies,
  });
  const queryClient = createAppQueryClient();
  const client = createClient(transport);
  const wrapper = ({ children }: { children: ReactNode }) =>
    createElement(QueryClientProvider, { client: queryClient }, children);
  const rendered = renderHook(
    () => useTaskProperties({
      queryClient,
      client,
      tag: TAG,
      id: "NOTE-3",
      frontmatter: frontmatter(fields),
      config,
      entries,
    }),
    { wrapper },
  );

  /** Runs a pick and waits until its write is sent or dropped. */
  async function pick(run: () => void): Promise<void> {
    await act(async () => {
      run();
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }

  return { ...rendered, pick, writes: () => requests.filter(({ method }) => method === "PATCH").map(({ body }) => body) };
}

afterEach(() => {
  cleanup();
});

describe("the Status row", () => {
  it("sends the status and the order of the top of its new column", async () => {
    const { result, pick, writes } = renderProperties();

    await pick(() => {
      void result.current.status.onPick("Done");
    });

    expect(writes()).toEqual([{ status: "Done", order: 0 }]);
  });

  // The task page serves the listing from the cache the board filled, so the
  // listing can hold a status the task read has already moved on from.
  it("sends the write when the listing still holds the status the pick asks for", async () => {
    const stale: TaskEntry = {
      id: "NOTE-3",
      path: TASK_PATH,
      frontmatter: frontmatter({ status: "Done", order: 0 }),
      blocked: false,
    };
    const { result, pick, writes } = renderProperties({ entries: [stale] });

    await pick(() => {
      void result.current.status.onPick("Done");
    });

    expect(writes()).toEqual([{ status: "Done", order: 0 }]);
  });

  it("places the task at the top of the column that shows the status, for two statuses that differ only in case", async () => {
    const top: TaskEntry = {
      id: "NOTE-1",
      path: "/projects/NOTE/tasks/NOTE-1",
      frontmatter: frontmatter({ id: "NOTE-1", status: "Open", order: 500 }),
      blocked: false,
    };
    const { result, pick, writes } = renderProperties({ entries: [top], config: { ...CONFIG, statuses: ["Open", "open", "Done"] } });

    await pick(() => {
      void result.current.status.onPick("open");
    });

    expect(writes()).toEqual([{ status: "open", order: -500 }]);
  });

  // Status is required, so its menu offers no "None" and a null never arrives.
  it("sends nothing for a pick that clears it", async () => {
    const { result, pick, writes } = renderProperties();

    await pick(() => {
      void result.current.status.onPick(null);
    });

    expect(writes()).toEqual([]);
  });
});

describe("the Workflow row", () => {
  const ON_RESEARCH: Partial<Frontmatter> = { workflow: "dev", step: "research" };

  it.each([
    { what: "no workflow", workflows: [] },
    { what: "one workflow", workflows: ["dev"] },
  ])("is null when the project declares $what", ({ workflows }) => {
    const { result } = renderProperties({ config: { ...CONFIG, workflows } });

    expect(result.current.workflow).toBeNull();
  });

  it("offers two workflows in the order of the project, matched as written", () => {
    const { result } = renderProperties({ config: TWO_WORKFLOWS });

    expect(result.current.workflow).toMatchObject({
      choices: [{ value: "docs", label: "docs" }, { value: "dev", label: "dev" }],
      match: "exact",
      busy: false,
    });
  });

  it("sends the workflow with a cleared step, and is busy until the daemon answers", async () => {
    const write = heldBack();
    const { result, pick, writes } = renderProperties({
      config: TWO_WORKFLOWS,
      replies: { [PATCH]: write.reply },
    });

    await pick(() => {
      void result.current.workflow!.onPick("docs");
    });

    expect(writes()).toEqual([{ workflow: "docs", step: null }]);
    expect(result.current.workflow!.busy).toBe(true);

    write.answer(successReply({ id: "NOTE-3" }));

    await waitFor(() => {
      expect(result.current.workflow!.busy).toBe(false);
    });
  });

  it("reads the workflow of the pending write, and the stored one after a refusal", async () => {
    const write = heldBack();
    const { result, pick } = renderProperties({
      config: TWO_WORKFLOWS,
      fields: ON_RESEARCH,
      replies: { [PATCH]: write.reply },
    });
    await waitFor(() => {
      expect(result.current.liveWorkflow).toEqual(DEV);
    });

    await pick(() => {
      void result.current.workflow!.onPick("docs");
    });

    expect(result.current.liveWorkflow).toEqual(DOCS);
    expect(result.current.step!.choices.map(({ value }) => value)).toEqual(["outline", "publish"]);

    write.answer(refusalReply(422, { kind: "store", code: "workflow-unknown", message: "refused" }));

    await waitFor(() => {
      expect(result.current.liveWorkflow).toEqual(DEV);
    });
    expect(result.current.frontmatter).toMatchObject(ON_RESEARCH);
  });

  it("holds null for a workflow that does not read, and undefined while the read is in flight", async () => {
    const read = heldBack();
    const { result } = renderProperties({ fields: ON_RESEARCH, replies: { "/workflows/dev": read.reply } });
    expect(result.current.liveWorkflow).toBeUndefined();

    read.answer(refusalReply(404, { kind: "store", code: "workflow-unknown", message: "gone" }));

    await waitFor(() => {
      expect(result.current.liveWorkflow).toBeNull();
    });
  });

  const REFUSED = refusalReply(422, { kind: "store", code: "workflow-unknown", message: "refused" });

  it.each([
    { what: "the step it cleared, once the write lands", fields: ON_RESEARCH, reply: undefined, words: "The step research is cleared." },
    { what: "nothing for a task with no step", fields: { workflow: "dev" }, reply: undefined, words: undefined },
    { what: "nothing for a refused write", fields: ON_RESEARCH, reply: REFUSED, words: undefined },
  ])("gives back $what", async ({ fields, reply, words }) => {
    const { result, pick } = renderProperties({
      config: TWO_WORKFLOWS,
      fields,
      replies: reply === undefined ? {} : { [PATCH]: reply },
    });
    let given: unknown = "not settled";

    await pick(() => {
      void (result.current.workflow!.onPick("docs") as Promise<string | undefined>).then((value) => {
        given = value;
      });
    });

    await waitFor(() => {
      expect(given).toBe(words);
    });
  });

  it("gives back the step it cleared also when another row is picked before the write lands", async () => {
    const write = heldBack();
    const { result, pick, writes } = renderProperties({
      config: TWO_WORKFLOWS,
      fields: ON_RESEARCH,
      replies: { [PATCH]: write.reply },
    });
    let given: unknown = "not settled";

    await pick(() => {
      void (result.current.workflow!.onPick("docs") as Promise<string | undefined>).then((value) => {
        given = value;
      });
    });
    await pick(() => {
      void result.current.priority.onPick("high");
    });
    expect(given).toBe("not settled");

    write.answer(successReply({ id: "NOTE-3" }));

    await waitFor(() => {
      expect(given).toBe("The step research is cleared.");
    });
    await waitFor(() => {
      expect(writes()).toEqual([{ workflow: "docs", step: null }, { priority: "high" }]);
    });
  });
});

describe("the picker rows", () => {
  it.each([
    { row: "labels", next: ["web", "Infra"], body: { labels: ["web", "Infra"] } },
    { row: "labels", next: [], body: { labels: null } },
    { row: "blockedBy", next: ["NOTE-1"], body: { blocked_by: ["NOTE-1"] } },
    { row: "blockedBy", next: [], body: { blocked_by: null } },
  ] as const)("sends $body for a $row pick of $next", async ({ row, next, body }) => {
    const { result, pick, writes } = renderProperties();

    await pick(() => {
      result.current[row].onPick(next);
    });

    expect(writes()).toEqual([body]);
  });

  it.each([
    { value: "NOTE-1", body: { parent: "NOTE-1" } },
    { value: null, body: { parent: null } },
  ])("sends $body for a parent pick of $value", async ({ value, body }) => {
    const { result, pick, writes } = renderProperties();

    await pick(() => {
      result.current.parent.onPick(value);
    });

    expect(writes()).toEqual([body]);
  });

  it("hands the pickers the listing it was given", () => {
    const entries: TaskEntry[] = [{ id: "NOTE-1", path: "/n/NOTE-1.md", frontmatter: frontmatter(), blocked: false }];
    const { result } = renderProperties({ entries });

    expect(result.current.entries).toBe(entries);
  });
});
