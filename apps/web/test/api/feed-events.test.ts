import { matchQuery, QueryClient, type QueryKey } from "@tanstack/react-query";
import type { FeedEvent } from "@tasma/protocol";
import { describe, expect, it } from "vitest";
import { FEED_MAPPINGS, filtersOf, type FeedFilter } from "../../src/api/feed-events";
import { appKeys, daemonKeys } from "../../src/api/queries";

const queryClient = new QueryClient();

/** Whether any of the filters matches a query stored under `key`. */
function matches(filters: FeedFilter[], key: QueryKey): boolean {
  queryClient.setQueryData(key, null);
  const query = queryClient.getQueryCache().find({ queryKey: key, exact: true });
  if (query === undefined) {
    throw new Error("the query was not stored");
  }
  return filters.some((filter) => matchQuery(filter, query));
}

function keysMatched(event: FeedEvent, keys: Record<string, QueryKey>): string[] {
  const filters = filtersOf([event], FEED_MAPPINGS);
  return Object.entries(keys)
    .filter(([, key]) => matches(filters, key))
    .map(([name]) => name);
}

const sample = {
  task: daemonKeys.task("SAGA", "SAGA-1"),
  otherTask: daemonKeys.task("SAGA", "SAGA-2"),
  listing: daemonKeys.tasks("SAGA"),
  search: daemonKeys.taskSearch("SAGA", "login"),
  project: daemonKeys.project("SAGA"),
  projects: daemonKeys.projects(),
  otherProject: daemonKeys.project("ACME"),
  otherListing: daemonKeys.tasks("ACME"),
  otherProjectTask: daemonKeys.task("ACME", "ACME-1"),
  health: daemonKeys.health(),
  workflow: daemonKeys.workflow("review"),
  workflowRead: daemonKeys.workflowRead("review"),
  workflowList: daemonKeys.workflowList(),
  otherWorkflow: daemonKeys.workflow("triage"),
  otherWorkflowRead: daemonKeys.workflowRead("triage"),
  schedules: daemonKeys.schedules(),
  update: appKeys.update(),
};

const chatSample = {
  chatList: daemonKeys.chatList({}),
  chatItem: daemonKeys.chatItem("ACME-4", 1),
  taskChats: daemonKeys.taskChats("SAGA", "SAGA-1"),
  chatRecord: daemonKeys.chat("SAGA", "SAGA-1", 2),
  otherTaskChats: daemonKeys.taskChats("SAGA", "SAGA-2"),
  otherChatRecord: daemonKeys.chat("SAGA", "SAGA-2", 1),
};

describe("filtersOf", () => {
  it("returns one filter for each distinct key and match mode", () => {
    const event: FeedEvent = { kind: "task", tag: "SAGA", id: "SAGA-1", change: "changed" };

    expect(filtersOf([event, { ...event, change: "created" }], FEED_MAPPINGS)).toEqual(
      filtersOf([event], FEED_MAPPINGS),
    );
  });

  it("keeps an exact and a prefix filter of the same key apart", () => {
    const filters = filtersOf(
      [{ kind: "project", tag: "SAGA", change: "changed" }, { kind: "workflow", name: "review", change: "changed" }],
      FEED_MAPPINGS,
    );

    expect(filters).toContainEqual({ queryKey: daemonKeys.projects(), exact: true });
    expect(filters).toContainEqual({ queryKey: daemonKeys.projects() });
  });

  it("gives no filter for an event of a kind the table has no row for", () => {
    const event = { kind: "future", name: "x" } as unknown as FeedEvent;

    expect(filtersOf([event], FEED_MAPPINGS)).toEqual([]);
  });

  it("gives no filter for a kind that is only a name on the prototype of an object", () => {
    const event = { kind: "toString" } as unknown as FeedEvent;

    expect(filtersOf([event], FEED_MAPPINGS)).toEqual([]);
  });
});

describe("FEED_MAPPINGS", () => {
  it("makes a task event refresh its task, its listing and the searches of its project", () => {
    expect(keysMatched({ kind: "task", tag: "SAGA", id: "SAGA-1", change: "changed" }, sample)).toEqual([
      "task",
      "listing",
      "search",
    ]);
  });

  it("makes a deleted task refresh the deleted task too", () => {
    expect(keysMatched({ kind: "task", tag: "SAGA", id: "SAGA-1", change: "deleted" }, sample)).toContain("task");
  });

  it("makes a project event refresh the project list, the project, its tasks and the schedules", () => {
    expect(keysMatched({ kind: "project", tag: "SAGA", change: "changed" }, sample)).toEqual([
      "task",
      "otherTask",
      "listing",
      "search",
      "project",
      "projects",
      "schedules",
    ]);
  });

  it("makes a renamed project refresh the old and the new tag, and the schedules", () => {
    expect(keysMatched({ kind: "project", tag: "SAGA", change: "renamed", to: "ACME" }, sample)).toEqual([
      "task",
      "otherTask",
      "listing",
      "search",
      "project",
      "projects",
      "otherProject",
      "otherListing",
      "otherProjectTask",
      "schedules",
    ]);
  });

  it("makes a config event refresh every daemon key", () => {
    const { update, ...daemon } = sample;

    expect(keysMatched({ kind: "config" }, sample)).toEqual(Object.keys(daemon));
    expect(keysMatched({ kind: "config" }, { update })).toEqual([]);
  });

  it("makes a workflow event refresh its own keys, the workflow list and the task reads", () => {
    expect(keysMatched({ kind: "workflow", name: "review", change: "changed" }, sample)).toEqual([
      "task",
      "otherTask",
      "listing",
      "search",
      "project",
      "projects",
      "otherProject",
      "otherListing",
      "otherProjectTask",
      "workflow",
      "workflowRead",
      "workflowList",
    ]);
  });

  it("makes a chat event refresh the chats of all projects, their items and the chats of its task, and nothing else", () => {
    const event: FeedEvent = { kind: "chat", tag: "SAGA", task: "SAGA-1", chat: 1, step: "build", state: "working" };

    expect(keysMatched(event, { ...sample, ...chatSample })).toEqual(["chatList", "chatItem", "taskChats"]);
  });

  it("gives a chat event the exact filter of the chats of its task", () => {
    const event: FeedEvent = { kind: "chat", tag: "SAGA", task: "SAGA-1", chat: 1, step: "build", state: "working" };

    expect(filtersOf([event], FEED_MAPPINGS)).toEqual([
      { queryKey: daemonKeys.chats() },
      { queryKey: daemonKeys.taskChats("SAGA", "SAGA-1"), exact: true },
    ]);
  });

  it("makes a project chat event refresh the chats of all projects and their items, and nothing else", () => {
    const event: FeedEvent = { kind: "project-chat", tag: "SAGA", chat: 1, state: "working" };

    expect(keysMatched(event, { ...sample, ...chatSample })).toEqual(["chatList", "chatItem"]);
  });

  it("gives a project chat event the filter of the chats of all projects alone", () => {
    const event: FeedEvent = { kind: "project-chat", tag: "SAGA", chat: 1, state: "continued-outside", where: "terminal" };

    expect(filtersOf([event], FEED_MAPPINGS)).toEqual([{ queryKey: daemonKeys.chats() }]);
  });

  it("makes a task event refresh the chats of all projects and their items", () => {
    expect(keysMatched({ kind: "task", tag: "SAGA", id: "SAGA-1", change: "changed" }, chatSample)).toEqual([
      "chatList",
      "chatItem",
    ]);
  });

  // A record read of a chat of a deleted task reads again, and then refuses.
  it("makes a deleted task refresh its own chats and their record reads", () => {
    expect(keysMatched({ kind: "task", tag: "SAGA", id: "SAGA-1", change: "deleted" }, chatSample)).toEqual([
      "chatList",
      "chatItem",
      "taskChats",
      "chatRecord",
    ]);
  });

  describe("the record read of a chat of a project", () => {
    const records = {
      record: daemonKeys.projectChat("SAGA", 2),
      otherRecord: daemonKeys.projectChat("ACME", 2),
    };

    it("reads again on a project event of its project, and not of another project", () => {
      expect(keysMatched({ kind: "project", tag: "SAGA", change: "changed" }, records)).toEqual(["record"]);
    });

    it.each<[string, FeedEvent]>([
      ["a chat", { kind: "chat", tag: "SAGA", task: "SAGA-1", chat: 2, step: "build", state: "working" }],
      ["a project-chat", { kind: "project-chat", tag: "SAGA", chat: 2, state: "working" }],
      ["a changed task", { kind: "task", tag: "SAGA", id: "SAGA-1", change: "changed" }],
      ["a deleted task", { kind: "task", tag: "SAGA", id: "SAGA-1", change: "deleted" }],
    ])("does not read again on %s event", (_name, event) => {
      expect(keysMatched(event, records)).toEqual([]);
    });
  });

  it("makes a project event refresh the chats of all projects, their items, and the chats and record reads of the project", () => {
    expect(keysMatched({ kind: "project", tag: "SAGA", change: "deleted" }, chatSample)).toEqual([
      "chatList",
      "chatItem",
      "taskChats",
      "chatRecord",
      "otherTaskChats",
      "otherChatRecord",
    ]);
  });
});

describe("the schedules of all projects", () => {
  const schedules = { schedules: daemonKeys.schedules(), under: [...daemonKeys.schedules(), "SAGA"] };

  it("read again on a schedule event, and nothing else reads again", () => {
    expect(keysMatched({ kind: "schedule", tag: "SAGA" }, { ...sample, ...chatSample, ...schedules })).toEqual([
      "schedules",
      "under",
    ]);
  });

  it.each<FeedEvent & { kind: "project" }>([
    { kind: "project", tag: "SAGA", change: "created" },
    { kind: "project", tag: "SAGA", change: "changed" },
    { kind: "project", tag: "SAGA", change: "deleted" },
    { kind: "project", tag: "SAGA", change: "renamed", to: "ACME" },
  ])("read again on a project event with $change", (event) => {
    expect(keysMatched(event, schedules)).toEqual(["schedules", "under"]);
  });

  it("do not read again on a task event", () => {
    expect(keysMatched({ kind: "task", tag: "SAGA", id: "SAGA-1", change: "changed" }, schedules)).toEqual([]);
  });
});

describe("the setup reads", () => {
  const setup = { setup: [...daemonKeys.setup(), "full", undefined] };

  it.each<FeedEvent>([
    { kind: "project", tag: "SAGA", change: "created" },
    { kind: "workflow", name: "review", change: "changed" },
    { kind: "config" },
  ])("reads again on a $kind event", (event) => {
    expect(keysMatched(event, setup)).toEqual(["setup"]);
  });

  it("does not read again on a task event or a chat event", () => {
    expect(keysMatched({ kind: "task", tag: "SAGA", id: "SAGA-1", change: "changed" }, setup)).toEqual([]);
    expect(keysMatched({ kind: "chat", tag: "SAGA", task: "SAGA-1", chat: 1, step: "build", state: "working" }, setup)).toEqual([]);
  });
});

describe("the options of an agent", () => {
  const agentSample = {
    claudeOptions: daemonKeys.agentOptions("claude"),
    codexOptions: daemonKeys.agentOptions("codex"),
  };

  it("read again on an agent-options event of their agent, and nothing else reads again", () => {
    const keys = { ...sample, ...chatSample, ...agentSample };

    expect(keysMatched({ kind: "agent-options", agent: "claude" }, keys)).toEqual(["claudeOptions"]);
  });

  it("give an agent-options event the exact filter of the options of its agent alone", () => {
    expect(filtersOf([{ kind: "agent-options", agent: "codex" }], FEED_MAPPINGS)).toEqual([
      { queryKey: daemonKeys.agentOptions("codex"), exact: true },
    ]);
  });

  it("read again on a config event", () => {
    expect(keysMatched({ kind: "config" }, agentSample)).toEqual(["claudeOptions", "codexOptions"]);
  });
});

describe("the commands of an agent in a project", () => {
  const commandsSample = {
    claudeCommands: daemonKeys.agentCommands("SAGA", "claude"),
    codexCommands: daemonKeys.agentCommands("SAGA", "codex"),
    otherProjectCommands: daemonKeys.agentCommands("ACME", "claude"),
    claudeOptions: daemonKeys.agentOptions("claude"),
  };

  it("read again on an agent-commands event of their pair, and nothing else reads again", () => {
    const keys = { ...sample, ...chatSample, ...commandsSample };

    expect(keysMatched({ kind: "agent-commands", tag: "SAGA", agent: "claude" }, keys)).toEqual(["claudeCommands"]);
  });

  it("give an agent-commands event the exact filter of its pair alone", () => {
    expect(filtersOf([{ kind: "agent-commands", tag: "SAGA", agent: "codex" }], FEED_MAPPINGS)).toEqual([
      { queryKey: daemonKeys.agentCommands("SAGA", "codex"), exact: true },
    ]);
  });

  it("read again on a project event of their project, also under the new tag of a rename", () => {
    expect(keysMatched({ kind: "project", tag: "SAGA", change: "changed" }, commandsSample)).toEqual([
      "claudeCommands",
      "codexCommands",
    ]);
    expect(keysMatched({ kind: "project", tag: "OLD", change: "renamed", to: "ACME" }, commandsSample)).toEqual([
      "otherProjectCommands",
    ]);
  });
});
