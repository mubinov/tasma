import { onlineManager, QueryClient } from "@tanstack/react-query";
import {
  createClient,
  ProtocolError,
  TransportError,
  type Chat,
  type ProjectChat,
  type Success,
  type Transport,
} from "@tasma/protocol";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { createAppQueryClient, createDaemonClient, shouldRetry } from "../../src/api/client";
import { APP_PATH_PREFIX, DAEMON_PATH_PREFIX } from "../../src/api/paths";
import {
  agentCommandsQuery,
  agentOptionsQuery,
  agentSetupQuery,
  appKeys,
  chatItemQuery,
  chatListQuery,
  chatPlaceText,
  chatQuery,
  chatRecordKey,
  daemonKeys,
  healthQuery,
  projectFileQuery,
  projectPicturePath,
  projectQuery,
  projectsQuery,
  readUpdate,
  setupQuery,
  taskChatsQuery,
  taskQuery,
  taskSearchQuery,
  tasksQuery,
  updateQuery,
  userConfigQuery,
  workflowQuery,
  workflowReadQuery,
  workflowsQuery,
} from "../../src/api/queries";
import { filePath, fileRefusal, fileReply, pictureReply, unchangedReply } from "../file-daemon";
import { refusalReply, setupStatus, startOf, stubTransport, successReply, userConfig } from "../helpers";

const HEALTH = { name: "tasma-daemon", version: "0.0.0" };

const PROJECTS = [{ tag: "SAGA", name: "saga", path: "/repos/saga" }];

const PROJECT = { tag: "SAGA", name: "saga" };

const CHAT_ITEM = { tag: "SAGA", task: "SAGA-1", title: "Plan", chat: 2, step: "build", agent: "claude", created: "2026-09-01T10:00:00.000Z" };

/** Answers every call with one envelope, and records the paths asked for. */
function stubDaemon(data: unknown = HEALTH) {
  const paths: string[] = [];

  vi.stubGlobal("fetch", (input: string) => {
    paths.push(input);
    return Promise.resolve(Response.json({ ok: true, data, diagnostics: [] }));
  });

  return paths;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

/*
 * The whole chain in one test: the query options, the daemon client, the fetch
 * transport, the proxy prefix and the envelope read. Anything that breaks
 * between a loader and the daemon breaks here.
 */
it("resolves a query through the transport, the client and the envelope read", async () => {
  const paths = stubDaemon();

  const success = await createAppQueryClient().query({
    ...healthQuery(createDaemonClient()),
    staleTime: "static",
  });

  expect(paths).toEqual([`${DAEMON_PATH_PREFIX}/health`]);
  expect(success).toEqual({ data: HEALTH, diagnostics: [] });
});

it("reads while the browser reports offline, because the daemon is on this machine", async () => {
  const paths = stubDaemon();
  onlineManager.setOnline(false);

  try {
    const read = createAppQueryClient().query({ ...healthQuery(createDaemonClient()), staleTime: "static" });

    await vi.waitFor(() => {
      expect(paths).toEqual([`${DAEMON_PATH_PREFIX}/health`]);
    });
    expect(await read).toEqual({ data: HEALTH, diagnostics: [] });
  } finally {
    onlineManager.setOnline(true);
  }
});

// What is cached is the whole envelope, not the data inside it.
it("caches the whole success envelope, diagnostics included", async () => {
  stubDaemon();

  const queryClient = createAppQueryClient();
  await queryClient.query({
    ...healthQuery(createDaemonClient()),
    staleTime: "static",
  });

  expect(queryClient.getQueryData(daemonKeys.health())).toEqual({ data: HEALTH, diagnostics: [] });
});

/*
 * The property one prefix invalidation depends on, asked of every key there is.
 * The builders are read off `daemonKeys` rather than listed, so a key added
 * there is covered by existing; a key ignores the arguments it does not take.
 */
it("descends every key from the one prefix that invalidates the daemon's answers", () => {
  const builders = Object.values(daemonKeys).filter(
    (value) => typeof value === "function",
  ) as ((...args: unknown[]) => readonly unknown[])[];

  expect(builders.length).toBeGreaterThan(0);
  for (const build of builders) {
    const key = build("SAGA", "SAGA-1", 2);
    expect(key.slice(0, daemonKeys.all.length), key.join("/")).toEqual([...daemonKeys.all]);
  }
});

it("resolves the projects list through the same chain and caches the whole envelope", async () => {
  const paths = stubDaemon(PROJECTS);
  const queryClient = createAppQueryClient();

  const success = await queryClient.query({
    ...projectsQuery(createDaemonClient()),
    staleTime: "static",
  });

  expect(paths).toEqual([`${DAEMON_PATH_PREFIX}/projects`]);
  expect(success).toEqual({ data: PROJECTS, diagnostics: [] });
  expect(queryClient.getQueryData(daemonKeys.projects())).toEqual({ data: PROJECTS, diagnostics: [] });
});

it("asks for one project by the tag it is given", async () => {
  const paths = stubDaemon(PROJECT);

  const success = await createAppQueryClient().query({
    ...projectQuery(createDaemonClient(), "SAGA"),
    staleTime: "static",
  });

  expect(paths).toEqual([`${DAEMON_PATH_PREFIX}/projects/SAGA`]);
  expect(success).toEqual({ data: PROJECT, diagnostics: [] });
});

// The nesting a write depends on: invalidating the list drops every project
// under it, and one project's key drops that project alone.
it("nests one project's key inside the list's", () => {
  const projects = daemonKeys.projects();

  expect(daemonKeys.project("SAGA").slice(0, projects.length)).toEqual([...projects]);
});

it("nests a project's tasks inside the project, and one workflow inside the workflows", () => {
  const project = daemonKeys.project("SAGA");
  const workflows = daemonKeys.workflows();

  expect(daemonKeys.tasks("SAGA").slice(0, project.length)).toEqual([...project]);
  expect(daemonKeys.workflow("dev").slice(0, workflows.length)).toEqual([...workflows]);
});

// An invalidation of a project's tasks after a write reaches an open task page.
it("nests one task inside the tasks of its project", () => {
  const tasks = daemonKeys.tasks("SAGA");

  expect(daemonKeys.task("SAGA", "SAGA-1")).toEqual([...tasks, "SAGA-1"]);
});

it("asks for one task with its comments in one request", async () => {
  const task = { frontmatter: { id: "SAGA-1" }, body: "", comments: [] };
  const paths = stubDaemon(task);

  const success = await createAppQueryClient().query({
    ...taskQuery(createDaemonClient(), "SAGA", "SAGA-1"),
    staleTime: "static",
  });

  expect(paths).toEqual([`${DAEMON_PATH_PREFIX}/projects/SAGA/tasks/SAGA-1`]);
  expect(success).toEqual({ data: task, diagnostics: [] });
});

it("asks for one chat of a task", async () => {
  const chat = { task: "SAGA-1", chat: 2, step: "build", agent: "claude", folder: "/repos/saga", seq: 4, stateSeq: 1, state: "working" };
  const paths = stubDaemon(chat);

  const success = await createAppQueryClient().query({
    ...chatQuery(createDaemonClient(), "SAGA", "SAGA-1", 2),
    staleTime: "static",
  });

  expect(paths).toEqual([`${DAEMON_PATH_PREFIX}/projects/SAGA/tasks/SAGA-1/chats/2`]);
  expect(success).toEqual({ data: chat, diagnostics: [] });
});

it("asks for the chats of a task", async () => {
  const chats = [{ task: "SAGA-1", chat: 1, step: "build", agent: "claude", folder: "/repos/saga", seq: 4, stateSeq: 1, state: "working" }];
  const paths = stubDaemon(chats);

  const success = await createAppQueryClient().query({
    ...taskChatsQuery(createDaemonClient(), "SAGA", "SAGA-1"),
    staleTime: "static",
  });

  expect(paths).toEqual([`${DAEMON_PATH_PREFIX}/projects/SAGA/tasks/SAGA-1/chats`]);
  expect(success).toEqual({ data: chats, diagnostics: [] });
});

it("nests the chats of a task inside the task, and each chat inside them, apart from the exact key of the task", () => {
  expect(daemonKeys.taskChats("SAGA", "SAGA-1")).toEqual([...daemonKeys.task("SAGA", "SAGA-1"), "chats"]);
  expect(daemonKeys.chat("SAGA", "SAGA-1", 2)).toEqual([...daemonKeys.taskChats("SAGA", "SAGA-1"), 2]);
});

it("asks for one chat of a project, and caches it under the key of its project", async () => {
  const chat = { chat: 2, title: "Plan the release", agent: "claude", folder: "/repos/saga", seq: 4, stateSeq: 1, state: "working" };
  const paths = stubDaemon(chat);
  const queryClient = createAppQueryClient();

  const success = await queryClient.query({
    ...chatQuery(createDaemonClient(), "SAGA", undefined, 2),
    staleTime: "static",
  });

  expect(paths).toEqual([`${DAEMON_PATH_PREFIX}/projects/SAGA/chats/2`]);
  expect(success).toEqual({ data: chat, diagnostics: [] });
  expect(queryClient.getQueryData(daemonKeys.projectChat("SAGA", 2))).toEqual({ data: chat, diagnostics: [] });
});

it("gives the data of chatQuery the type of the chat that its id selects", () => {
  const client = createDaemonClient();
  const queryClient = new QueryClient();
  const task = "SAGA-1" as string | undefined;

  expectTypeOf(queryClient.getQueryData(chatQuery(client, "SAGA", "SAGA-1", 2).queryKey))
    .toEqualTypeOf<Success<Chat> | undefined>();
  expectTypeOf(queryClient.getQueryData(chatQuery(client, "SAGA", undefined, 2).queryKey))
    .toEqualTypeOf<Success<ProjectChat> | undefined>();
  expectTypeOf(queryClient.getQueryData(chatQuery(client, "SAGA", task, 2).queryKey))
    .toEqualTypeOf<Success<Chat | ProjectChat> | undefined>();
});

it("nests the record of a chat of a project in the project, beside its tasks", () => {
  expect(daemonKeys.projectChat("SAGA", 2)).toEqual([...daemonKeys.project("SAGA"), "chats", 2]);
});

describe("chatRecordKey", () => {
  it("keys the record of a chat of a task under its task, and of a chat of a project under its project", () => {
    expect(chatRecordKey({ tag: "SAGA", task: "SAGA-1", chat: 2 })).toEqual(daemonKeys.chat("SAGA", "SAGA-1", 2));
    expect(chatRecordKey({ tag: "SAGA", task: undefined, chat: 2 })).toEqual(daemonKeys.projectChat("SAGA", 2));
  });
});

describe("chatPlaceText", () => {
  it("gives the tag, the task and the number of a chat of a task, and the tag and the number of a chat of a project", () => {
    expect(chatPlaceText({ tag: "SAGA", task: "SAGA-3", chat: 2 })).toBe("SAGA/SAGA-3/2");
    expect(chatPlaceText({ tag: "SAGA", task: undefined, chat: 2 })).toBe("SAGA/2");
  });
});

it("nests the list of the chats of all projects and one item of it under one prefix", () => {
  const chats = daemonKeys.chats();

  expect(chats).toEqual([...daemonKeys.all, "chats"]);
  expect(daemonKeys.chatList({})).toEqual([...chats, {}]);
  expect(daemonKeys.chatList({ project: "SAGA", q: "plan" })).toEqual([...chats, { project: "SAGA", q: "plan" }]);
  expect(daemonKeys.chatItem("SAGA-1", 2)).toEqual([...chats, "SAGA-1", 2]);
  expect(daemonKeys.projectChatItem("SAGA", 2)).toEqual([...chats, "SAGA", 2]);
});

describe("chatListQuery", () => {
  it("asks for the first page with no cursor, and for the next page after the cursor of the page before", async () => {
    const { transport, paths } = stubTransport({
      "/chats": successReply({ items: [CHAT_ITEM], total: 2, active: 0, next: "c1" }),
      "/chats?after=c1": successReply({ items: [{ ...CHAT_ITEM, chat: 1 }], total: 2, active: 0 }),
    });
    const queryClient = createAppQueryClient();
    const options = chatListQuery(createClient(transport), {});

    const first = await queryClient.infiniteQuery({ ...options, staleTime: "static" });
    expect(first.pages).toEqual([{ data: { items: [CHAT_ITEM], total: 2, active: 0, next: "c1" }, diagnostics: [] }]);
    expect(options.getNextPageParam(first.pages[0]!, first.pages, undefined, [undefined])).toBe("c1");

    const both = await queryClient.infiniteQuery({ ...options, pages: 2, staleTime: 0 });
    expect(both.pages.map((page) => page.data.items[0]?.chat)).toEqual([2, 1]);
    expect(options.getNextPageParam(both.pages[1]!, both.pages, "c1", [undefined, "c1"])).toBeUndefined();
    expect(paths.filter((path) => path.startsWith("/chats"))).toEqual(["/chats", "/chats", "/chats?after=c1"]);
    expect(queryClient.getQueryData(daemonKeys.chatList({}))).toEqual(both);
  });

  it("asks for the project and the search of the filter, on the first page and after the cursor", async () => {
    const { transport, paths } = stubTransport({
      "/chats?project=SAGA&q=plan%20it": successReply({ items: [CHAT_ITEM], total: 2, active: 0, next: "c1" }),
      "/chats?project=SAGA&q=plan%20it&after=c1": successReply({ items: [{ ...CHAT_ITEM, chat: 1 }], total: 2, active: 0 }),
    });
    const queryClient = createAppQueryClient();
    const filter = { project: "SAGA", q: "plan it" };
    const options = chatListQuery(createClient(transport), filter);

    const both = await queryClient.infiniteQuery({ ...options, pages: 2, staleTime: "static" });

    expect(both.pages.map((page) => page.data.items[0]?.chat)).toEqual([2, 1]);
    expect(paths).toEqual(["/chats?project=SAGA&q=plan%20it", "/chats?project=SAGA&q=plan%20it&after=c1"]);
    expect(queryClient.getQueryData(daemonKeys.chatList(filter))).toEqual(both);
  });
});

it("asks for one chat of the list by the id of its task", async () => {
  const { transport, paths } = stubTransport({ "/chats/SAGA-1/2": successReply(CHAT_ITEM) });

  const success = await createAppQueryClient().query({
    ...chatItemQuery(createClient(transport), "SAGA", "SAGA-1", 2),
    staleTime: "static",
  });

  expect(paths).toEqual(["/chats/SAGA-1/2"]);
  expect(success).toEqual({ data: CHAT_ITEM, diagnostics: [] });
});

it("asks for one chat of the list by its project, with no task id", async () => {
  const item = { tag: "SAGA", title: "Plan the release", chat: 2, agent: "claude", created: "2026-10-22T10:00:00.000Z" };
  const { transport, paths } = stubTransport({ "/projects/SAGA/chats/2/item": successReply(item) });
  const queryClient = createAppQueryClient();

  const success = await queryClient.query({
    ...chatItemQuery(createClient(transport), "SAGA", undefined, 2),
    staleTime: "static",
  });

  expect(paths).toEqual(["/projects/SAGA/chats/2/item"]);
  expect(success).toEqual({ data: item, diagnostics: [] });
  expect(queryClient.getQueryData(daemonKeys.projectChatItem("SAGA", 2))).toEqual(success);
});

describe("agentOptionsQuery", () => {
  const options = { agent: "claude", options: [{ id: "mode", type: "select", currentValue: "auto" }], updated: "2026-09-01T10:00:00.000Z" };

  it("asks for the options of one agent, and caches them under the key of the agent", async () => {
    const { transport, paths } = stubTransport({ "/agents/claude/options": successReply(options) });
    const queryClient = createAppQueryClient();

    const success = await queryClient.query({ ...agentOptionsQuery(createClient(transport), "claude"), staleTime: "static" });

    expect(paths).toEqual(["/agents/claude/options"]);
    expect(success).toEqual({ data: options, diagnostics: [] });
    expect(queryClient.getQueryData(daemonKeys.agentOptions("claude"))).toEqual(success);
  });

  it("keys the options of each agent apart, under the one prefix of the daemon", () => {
    expect(daemonKeys.agentOptions("claude")).toEqual([...daemonKeys.all, "agent-options", "claude"]);
    expect(daemonKeys.agentOptions("codex")).not.toEqual(daemonKeys.agentOptions("claude"));
  });
});

describe("agentCommandsQuery", () => {
  const commands = { agent: "codex", commands: [{ name: "status", description: "Show the session status" }] };

  it("asks for the commands of one agent in one project, and caches them under the key of the pair", async () => {
    const { transport, paths } = stubTransport({ "/projects/SAGA/agents/codex/commands": successReply(commands) });
    const queryClient = createAppQueryClient();

    const success = await queryClient.query({ ...agentCommandsQuery(createClient(transport), "SAGA", "codex"), staleTime: "static" });

    expect(paths).toEqual(["/projects/SAGA/agents/codex/commands"]);
    expect(success).toEqual({ data: commands, diagnostics: [] });
    expect(queryClient.getQueryData(daemonKeys.agentCommands("SAGA", "codex"))).toEqual(success);
  });

  it("keys the commands of each pair apart, under the key of the project", () => {
    expect(daemonKeys.agentCommands("SAGA", "claude")).toEqual([...daemonKeys.project("SAGA"), "agent-commands", "claude"]);
    expect(daemonKeys.agentCommands("SAGA", "codex")).not.toEqual(daemonKeys.agentCommands("SAGA", "claude"));
    expect(daemonKeys.agentCommands("ACME", "claude")).not.toEqual(daemonKeys.agentCommands("SAGA", "claude"));
  });
});

it("asks for the tasks of one project, with no filter", async () => {
  const listing = { entries: [], excluded: [] };
  const paths = stubDaemon(listing);

  const success = await createAppQueryClient().query({
    ...tasksQuery(createDaemonClient(), "SAGA"),
    staleTime: "static",
  });

  expect(paths).toEqual([`${DAEMON_PATH_PREFIX}/projects/SAGA/tasks`]);
  expect(success).toEqual({ data: listing, diagnostics: [] });
});

it("asks for the tasks of one project that match a search text", async () => {
  const listing = { entries: [], excluded: [] };
  const paths = stubDaemon(listing);

  const success = await createAppQueryClient().query({
    ...taskSearchQuery(createDaemonClient(), "SAGA", "fix parser"),
    staleTime: "static",
  });

  expect(paths).toEqual([`${DAEMON_PATH_PREFIX}/projects/SAGA/tasks?q=fix%20parser`]);
  expect(success).toEqual({ data: listing, diagnostics: [] });
});

// A write invalidates the tasks of its project, and the search refetches with them.
it("nests a search of a project's tasks inside the tasks of the project", () => {
  const tasks = daemonKeys.tasks("SAGA");

  expect(taskSearchQuery(createDaemonClient(), "SAGA", "fix parser").queryKey).toEqual([...tasks, "search", "fix parser"]);
});

it("nests every search of a project under one key of its searches", () => {
  expect(daemonKeys.taskSearches("SAGA")).toEqual([...daemonKeys.tasks("SAGA"), "search"]);
  expect(daemonKeys.taskSearch("SAGA", "fix parser")).toEqual([...daemonKeys.taskSearches("SAGA"), "fix parser"]);
});

describe("workflowQuery", () => {
  const WORKFLOW = { name: "dev", file: "/w/dev/workflow.yml", steps: [], instructions: [] };

  function readWorkflow(transport: Transport, name: string) {
    return createAppQueryClient().query({ ...workflowQuery(createClient(transport), name), staleTime: "static" });
  }

  it("answers the workflow's envelope", async () => {
    const { transport, paths } = stubTransport({ "/workflows/dev": successReply(WORKFLOW) });

    await expect(readWorkflow(transport, "dev")).resolves.toEqual({ data: WORKFLOW, diagnostics: [] });
    expect(paths).toEqual(["/workflows/dev"]);
  });

  it("answers null for a refusal", async () => {
    const { transport } = stubTransport({
      "/workflows/gone": refusalReply(404, { kind: "store", code: "workflow-unknown", message: "no workflow is named gone" }),
    });

    await expect(readWorkflow(transport, "gone")).resolves.toBeNull();
  });

  it.each([{ name: "" }, { name: ".." }, { name: "a/b" }])(
    "answers null with no request for the name \"$name\"",
    async ({ name }) => {
      const { transport, paths } = stubTransport();

      await expect(readWorkflow(transport, name)).resolves.toBeNull();
      expect(paths).toEqual([]);
    },
  );

  it("throws a transport fault", async () => {
    const fault = new Error("connection refused");
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    await expect(
      queryClient.query({ ...workflowQuery(createClient(() => Promise.reject(fault)), "dev"), staleTime: "static" }),
    ).rejects.toBeInstanceOf(TransportError);
  });
});

// A transport fault and nothing else, once and no more.
it.each([
  { case: "a transport fault", error: new TransportError("GET /health reached no daemon"), count: 0, retried: true },
  { case: "the same fault twice", error: new TransportError("GET /health reached no daemon"), count: 1, retried: false },
  {
    case: "a refusal the daemon spelled out",
    error: new ProtocolError({ kind: "store", code: "task-not-found", message: "no such task" }, 404),
    count: 0,
    retried: false,
  },
  { case: "a fault in our own code", error: new Error("no value for the path parameter"), count: 0, retried: false },
])("retries $case: $retried", ({ error, count, retried }) => {
  expect(shouldRetry(count, error)).toBe(retried);
});

it("hands the query client the retry rule and a stale time that survives an alt-tab", () => {
  const queries = createAppQueryClient().getDefaultOptions().queries;

  expect(queries?.retry).toBe(shouldRetry);
  expect(queries?.staleTime).toBe(30_000);
});

// Factories, not instances: a module-scope client would carry one test's cache
// and one screen's stale answers into the next.
it("builds a fresh cache every time it is called", () => {
  expect(createAppQueryClient()).not.toBe(createAppQueryClient());
  expect(createDaemonClient()).not.toBe(createDaemonClient());
});

describe("workflowsQuery", () => {
  it("answers the names and the diagnostics", async () => {
    const warning = { code: "workflow-missing", message: "this directory holds no workflow.yml", path: "/w/scratch" } as const;
    const { transport, paths } = stubTransport({ "/workflows": successReply(["design", "dev"], [warning]) });

    const success = await createAppQueryClient().query({ ...workflowsQuery(createClient(transport)), staleTime: "static" });

    expect(success).toEqual({ data: ["design", "dev"], diagnostics: [warning] });
    expect(paths).toEqual(["/workflows"]);
  });
});

describe("workflowReadQuery", () => {
  const WORKFLOW = { name: "dev", file: "/w/dev/workflow.yml", steps: [], instructions: [] };

  function read(transport: Transport, name: string) {
    return new QueryClient({ defaultOptions: { queries: { retry: false } } })
      .query({ ...workflowReadQuery(createClient(transport), name), staleTime: "static" });
  }

  it("answers a read with the workflow and its diagnostics", async () => {
    const warning = { code: "workflow-key-unknown", message: "unknown key: colour", path: "/w/dev/workflow.yml" } as const;
    const { transport } = stubTransport({ "/workflows/dev": successReply(WORKFLOW, [warning]) });

    await expect(read(transport, "dev")).resolves.toEqual({ ok: true, workflow: WORKFLOW, diagnostics: [warning] });
  });

  it.each([
    {
      status: 422,
      failure: { kind: "store", code: "workflow-invalid", message: "the file is not valid YAML", path: "/w/dev/workflow.yml" },
    },
    { status: 400, failure: { kind: "store", code: "workflow-unknown", message: "no workflow is named dev", path: "/w/dev" } },
  ] as const)("answers the refusal $failure.code with its status", async ({ status, failure }) => {
    const { transport } = stubTransport({ "/workflows/dev": refusalReply(status, failure) });

    await expect(read(transport, "dev")).resolves.toEqual({ ok: false, failure, status });
  });

  it("throws a transport fault", async () => {
    await expect(read(() => Promise.reject(new Error("connection refused")), "dev")).rejects.toBeInstanceOf(TransportError);
  });
});

describe("projectFileQuery", () => {
  const PATH = "/repos/saga/cart.ts";

  function setUp() {
    const stub = stubTransport({ [filePath(PATH)]: fileReply("one", "1") });
    const queryClient = createAppQueryClient();
    const query = projectFileQuery(createClient(stub.transport), "SAGA", PATH);
    return { stub, queryClient, query, read: () => queryClient.query(query) };
  }

  it("gives the text, and sends its version with the next read", async () => {
    const { stub, read } = setUp();
    expect(await read()).toEqual({ file: { version: "1", kind: "text", text: "one" }, failure: undefined });

    stub.replies[filePath(PATH, "1")] = fileReply("two", "2");
    expect(await read()).toEqual({ file: { version: "2", kind: "text", text: "two" }, failure: undefined });
    expect(stub.paths).toEqual([filePath(PATH), filePath(PATH, "1")]);
  });

  it("keeps the same result for a file that did not change", async () => {
    const { stub, read, queryClient, query } = setUp();
    await read();
    const before = queryClient.getQueryData(query.queryKey);
    stub.replies[filePath(PATH, "1")] = unchangedReply("1");
    await read();

    expect(queryClient.getQueryData(query.queryKey)).toBe(before);
  });

  it("gives the kind and the version of a picture, and keeps them after a failure", async () => {
    const { stub, read } = setUp();
    const file = { version: "1", kind: "image" };
    stub.replies[filePath(PATH)] = pictureReply("1");
    expect(await read()).toEqual({ file, failure: undefined });

    stub.replies[filePath(PATH, "1")] = fileRefusal("file-not-found");
    expect(await read()).toEqual({ file, failure: "file-not-found" });
  });

  it("gives each version of a picture its own address, under the prefix of the daemon", () => {
    expect(projectPicturePath("SAGA", "/repos/saga/a b&c.png", "1-2")).toBe(
      `${DAEMON_PATH_PREFIX}/projects/SAGA/file/picture?path=%2Frepos%2Fsaga%2Fa%20b%26c.png&version=1-2`,
    );
  });

  it("keeps the last text after a failure, until a good read", async () => {
    const { stub, read } = setUp();
    await read();
    stub.replies[filePath(PATH, "1")] = fileRefusal("file-not-found");
    expect(await read()).toEqual({ file: { version: "1", kind: "text", text: "one" }, failure: "file-not-found" });

    stub.replies[filePath(PATH, "1")] = unchangedReply("1");
    expect(await read()).toEqual({ file: { version: "1", kind: "text", text: "one" }, failure: undefined });
  });

  it("gives a failure with no text when there was no good read", async () => {
    const { stub, read } = setUp();
    stub.replies[filePath(PATH)] = fileRefusal("file-not-text");
    expect(await read()).toEqual({ file: undefined, failure: "file-not-text" });

    stub.replies[filePath(PATH)] = Promise.reject(new Error("connection refused"));
    expect(await read()).toEqual({ file: undefined, failure: "no-answer" });
  });

  it("has a key that a change of a project or a task does not reach", () => {
    const { query } = setUp();

    expect(query.queryKey[0]).toBe(daemonKeys.all[0]);
    expect(query.queryKey.slice(0, 2)).not.toEqual(daemonKeys.projects());
  });
});

it("keeps the keys of the workflows screens outside the board's workflow keys", () => {
  const client = createClient(stubTransport().transport);
  const workflows = daemonKeys.workflows();

  expect(workflowsQuery(client).queryKey).toEqual(daemonKeys.workflowList());
  expect(workflowReadQuery(client, "list").queryKey).toEqual(daemonKeys.workflowRead("list"));
  for (const key of [daemonKeys.workflowList(), daemonKeys.workflowRead("list")]) {
    expect(key.slice(0, workflows.length)).not.toEqual([...workflows]);
    expect(key[0]).toBe(daemonKeys.all[0]);
  }
});

describe("the update query", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function answering(response: Response | Error) {
    const fetch = vi.fn<(input: string) => Promise<Response>>(() =>
      response instanceof Error ? Promise.reject(response) : Promise.resolve(response));
    vi.stubGlobal("fetch", fetch);

    return fetch;
  }

  async function read() {
    return new QueryClient().query(updateQuery());
  }

  it("reads the app's route, under a key of its own outside the daemon's", async () => {
    const fetch = answering(new Response(JSON.stringify({ state: "none", current: "1.0.0" })));

    expect(await read()).toEqual({ state: "none", current: "1.0.0", version: "", releaseUrl: "", progress: 0, error: "" });
    expect(fetch).toHaveBeenCalledWith(`${APP_PATH_PREFIX}/update`);
    expect(updateQuery().queryKey).toEqual(appKeys.update());
    expect(appKeys.update()[0]).not.toBe(daemonKeys.all[0]);
  });

  it("answers null where no app answers", async () => {
    answering(new Response("", { status: 404 }));
    expect(await read()).toBeNull();

    answering(new TypeError("Failed to fetch"));
    expect(await read()).toBeNull();

    answering(new Response("<!doctype html>"));
    expect(await read()).toBeNull();
  });
});

describe("an update answer", () => {
  it("keeps the fields it knows, of the types it knows, and leaves the rest empty", () => {
    expect(readUpdate({
      state: "installing",
      current: "1.0.0",
      version: "1.1.0",
      releaseUrl: "https://example.invalid/r",
      progress: 42,
      error: 7,
      other: true,
    })).toEqual({
      state: "installing",
      current: "1.0.0",
      version: "1.1.0",
      releaseUrl: "https://example.invalid/r",
      progress: 42,
      error: "",
    });
    expect(readUpdate({
      state: "failed",
      current: "1.0.0",
      version: "1.1.0",
      releaseUrl: "https://example.invalid/r",
      progress: "half",
      error: "The download failed.",
    })).toMatchObject({ progress: 0, error: "The download failed." });
  });

  it("is null for anything that names no known state and current version", () => {
    expect(readUpdate(null)).toBeNull();
    expect(readUpdate("ready")).toBeNull();
    expect(readUpdate({ state: "done", current: "1.0.0" })).toBeNull();
    expect(readUpdate({ state: "none" })).toBeNull();
    expect(readUpdate({ state: "none", current: 1 })).toBeNull();
  });

  it("is null for an update that names no version or no release page", () => {
    expect(readUpdate({ state: "ready", current: "1.0.0", releaseUrl: "https://example.invalid/r" })).toBeNull();
    expect(readUpdate({ state: "ready", current: "1.0.0", version: "1.1.0" })).toBeNull();
  });
});

describe("setupQuery", () => {
  const STATUS = startOf(setupStatus({ agents: [] }));

  it("reads the mode and the skip flag, and gives the whole envelope", async () => {
    const { transport, paths } = stubTransport({
      "/setup?mode=start&skipSkill=true": successReply(STATUS),
    });
    const client = createClient(transport);

    await expect(createAppQueryClient().query({ ...setupQuery(client, { mode: "start", skipSkill: true }), staleTime: "static" }))
      .resolves.toEqual({ data: STATUS, diagnostics: [] });
    expect(paths).toEqual(["/setup?mode=start&skipSkill=true"]);
  });

  it("keys an entry by the mode and the skip flag, under the setup key", () => {
    const client = createClient(stubTransport().transport);

    expect(setupQuery(client, { mode: "full" }).queryKey).toEqual(["daemon", "setup", "full", undefined]);
    expect(setupQuery(client, { mode: "start", skipSkill: true }).queryKey).toEqual(["daemon", "setup", "start", true]);
  });

  it("keeps an entry for the whole session", () => {
    expect(setupQuery(createClient(stubTransport().transport), { mode: "start" }).gcTime).toBe(Infinity);
  });
});

describe("agentSetupQuery", () => {
  const STATUS = setupStatus({ defaultAgent: "claude" });

  it("reads in full mode without the skill check, and gives the whole envelope", async () => {
    const { transport, paths } = stubTransport({ "/setup?mode=full&skipSkill=true": successReply(STATUS) });

    await expect(createAppQueryClient().query({ ...agentSetupQuery(createClient(transport)), staleTime: "static" }))
      .resolves.toEqual({ data: STATUS, diagnostics: [] });
    expect(paths).toEqual(["/setup?mode=full&skipSkill=true"]);
  });

  it("has a key that is under the daemon key and not under the setup key", () => {
    const { queryKey } = agentSetupQuery(createClient(stubTransport().transport));

    expect(queryKey).toEqual(["daemon", "agent-setup"]);
    expect(queryKey.slice(0, daemonKeys.setup().length)).not.toEqual(daemonKeys.setup());
  });

  it("reads again at each mount, not at a focus of the window, and keeps its answer for the whole session", () => {
    const options = agentSetupQuery(createClient(stubTransport().transport));

    expect(options).toMatchObject({ staleTime: 0, gcTime: Infinity, refetchOnWindowFocus: false });
  });
});

describe("userConfigQuery", () => {
  it("reads the main configuration, and caches the whole envelope under the config key", async () => {
    const config = userConfig({ continue_after_limit: { value: true, set: true } });
    const { transport, requests } = stubTransport({ "/config": successReply(config) });
    const queryClient = createAppQueryClient();

    const success = await queryClient.query({ ...userConfigQuery(createClient(transport)), staleTime: "static" });

    expect(requests.map(({ method, path }) => `${method} ${path}`)).toEqual(["GET /config"]);
    expect(success).toEqual({ data: config, diagnostics: [] });
    expect(queryClient.getQueryData(daemonKeys.config())).toEqual(success);
  });

  it("has a key under the one prefix of the daemon", () => {
    expect(daemonKeys.config()).toEqual([...daemonKeys.all, "config"]);
  });
});
