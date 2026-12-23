import { describe, expect, expectTypeOf, it } from "vitest";
import { createClient, ProtocolError, TransportError } from "@tasma/protocol";
import type {
  Chat,
  ChatAgent,
  Client,
  CommentHeader,
  Failure,
  Method,
  ProjectChat,
  ProjectSummary,
  ScheduleInput,
  Success,
  TaskText,
  Transport,
  TransportReply,
  TransportRequest,
} from "@tasma/protocol";

function recorder(reply: TransportReply): { calls: TransportRequest[]; transport: Transport } {
  const calls: TransportRequest[] = [];
  return {
    calls,
    transport: async (request) => {
      calls.push(request);
      return reply;
    },
  };
}

function ok(data: unknown): TransportReply {
  return { status: 200, body: { ok: true, data, diagnostics: [] } };
}

/** One call per client method, with the request each one is required to send. */
type Invocation = {
  name: string;
  send: (client: Client) => Promise<unknown>;
  method: Method;
  path: string;
  body?: unknown;
};

const SCHEDULE: ScheduleInput = {
  name: "Watch",
  prompt: "check the sails",
  days: ["sun"],
  times: ["00:00"],
  enabled: true,
};

const invocations: Invocation[] = [
  {
    name: "readHealth",
    send: (client) => client.readHealth(),
    method: "GET",
    path: "/health",
  },
  {
    name: "listProjects",
    send: (client) => client.listProjects(),
    method: "GET",
    path: "/projects",
  },
  {
    name: "createProject",
    send: (client) => client.createProject({ path: "/srv/saga", name: "Saga" }),
    method: "POST",
    path: "/projects",
    body: { path: "/srv/saga", name: "Saga" },
  },
  {
    name: "readProject",
    send: (client) => client.readProject("SAGA"),
    method: "GET",
    path: "/projects/SAGA",
  },
  {
    name: "updateProject",
    send: (client) => client.updateProject("SAGA", { name: null }),
    method: "PATCH",
    path: "/projects/SAGA",
    body: { name: null },
  },
  {
    name: "deleteProject",
    send: (client) => client.deleteProject("SAGA"),
    method: "DELETE",
    path: "/projects/SAGA",
  },
  {
    name: "renameProject",
    send: (client) => client.renameProject("SAGA", { tag: "NEW" }),
    method: "POST",
    path: "/projects/SAGA/rename",
    body: { tag: "NEW" },
  },
  {
    name: "listProjectFiles",
    send: (client) => client.listProjectFiles("SAGA"),
    method: "GET",
    path: "/projects/SAGA/files",
  },
  {
    name: "listProjectFiles with a tag that needs encoding",
    send: (client) => client.listProjectFiles("a b?"),
    method: "GET",
    path: "/projects/a%20b%3F/files",
  },
  {
    // A path travels in the query, with its separators encoded.
    name: "readProjectFile",
    send: (client) => client.readProjectFile("SAGA", "/srv/repo/a b&c.ts"),
    method: "GET",
    path: "/projects/SAGA/file?path=%2Fsrv%2Frepo%2Fa%20b%26c.ts",
  },
  {
    name: "readProjectFile with the version that the caller has",
    send: (client) => client.readProjectFile("SAGA", "/srv/repo/cart.ts", "1-2-3"),
    method: "GET",
    path: "/projects/SAGA/file?path=%2Fsrv%2Frepo%2Fcart.ts&version=1-2-3",
  },
  {
    name: "resolveProject",
    send: (client) => client.resolveProject("/srv/repo"),
    method: "GET",
    path: "/project?path=%2Fsrv%2Frepo",
  },
  {
    name: "listTasks",
    send: (client) => client.listTasks("SAGA", { status: "To Do", label: ["dev"] }),
    method: "GET",
    path: "/projects/SAGA/tasks?status=To%20Do&label=dev",
  },
  {
    name: "createTask",
    send: (client) => client.createTask("SAGA", { title: "Write it", body: "text" }),
    method: "POST",
    path: "/projects/SAGA/tasks",
    body: { title: "Write it", body: "text" },
  },
  {
    name: "readTask",
    send: (client) => client.readTask("SAGA", "SAGA-3"),
    method: "GET",
    path: "/projects/SAGA/tasks/SAGA-3",
  },
  {
    name: "readTask without the comments",
    send: (client) => client.readTask("SAGA", "SAGA-3", { comments: false }),
    method: "GET",
    path: "/projects/SAGA/tasks/SAGA-3?comments=false",
  },
  {
    name: "readTaskText",
    send: (client) => client.readTaskText("SAGA", "SAGA-3"),
    method: "GET",
    path: "/projects/SAGA/tasks/SAGA-3/text",
  },
  {
    name: "readTaskText without the collapsed bodies",
    send: (client) => client.readTaskText("SAGA", "SAGA-3", { collapsed: false }),
    method: "GET",
    path: "/projects/SAGA/tasks/SAGA-3/text?collapsed=false",
  },
  {
    name: "readTaskText of one comment",
    send: (client) => client.readTaskText("SAGA", "SAGA-3", { comment: 2 }),
    method: "GET",
    path: "/projects/SAGA/tasks/SAGA-3/text?comment=2",
  },
  {
    name: "updateTask",
    send: (client) => client.updateTask("SAGA", "SAGA-3", { status: "Done" }),
    method: "PATCH",
    path: "/projects/SAGA/tasks/SAGA-3",
    body: { status: "Done" },
  },
  {
    name: "deleteTask",
    send: (client) => client.deleteTask("SAGA", "SAGA-3"),
    method: "DELETE",
    path: "/projects/SAGA/tasks/SAGA-3",
  },
  {
    name: "listComments",
    send: (client) => client.listComments("SAGA", "SAGA-3"),
    method: "GET",
    path: "/projects/SAGA/tasks/SAGA-3/comments",
  },
  {
    name: "addComment",
    send: (client) => client.addComment("SAGA", "SAGA-3", { title: "Note", body: "text" }),
    method: "POST",
    path: "/projects/SAGA/tasks/SAGA-3/comments",
    body: { title: "Note", body: "text" },
  },
  {
    name: "updateComment",
    send: (client) => client.updateComment("SAGA", "SAGA-3", 7, { collapsed: true }),
    method: "PATCH",
    path: "/projects/SAGA/tasks/SAGA-3/comments/7",
    body: { collapsed: true },
  },
  {
    name: "deleteComment",
    send: (client) => client.deleteComment("SAGA", "SAGA-3", 7),
    method: "DELETE",
    path: "/projects/SAGA/tasks/SAGA-3/comments/7",
  },
  {
    name: "listChats",
    send: (client) => client.listChats("SAGA", "SAGA-3"),
    method: "GET",
    path: "/projects/SAGA/tasks/SAGA-3/chats",
  },
  {
    name: "startChat",
    send: (client) => client.startChat("SAGA", "SAGA-3", { client: "app" }),
    method: "POST",
    path: "/projects/SAGA/tasks/SAGA-3/chats",
    body: { client: "app" },
  },
  {
    name: "startChat with a restart",
    send: (client) => client.startChat("SAGA", "SAGA-3", { client: "app", restart: true }),
    method: "POST",
    path: "/projects/SAGA/tasks/SAGA-3/chats",
    body: { client: "app", restart: true },
  },
  {
    name: "readChat",
    send: (client) => client.readChat("SAGA", "SAGA-3", 2),
    method: "GET",
    path: "/projects/SAGA/tasks/SAGA-3/chats/2",
  },
  {
    name: "readChatEvents",
    send: (client) => client.readChatEvents("SAGA", "SAGA-3", 2, 41),
    method: "GET",
    path: "/projects/SAGA/tasks/SAGA-3/chats/2/events?after=41",
  },
  {
    name: "readChatEvents with no cursor",
    send: (client) => client.readChatEvents("SAGA", "SAGA-3", 2),
    method: "GET",
    path: "/projects/SAGA/tasks/SAGA-3/chats/2/events",
  },
  {
    name: "sendChatMessage",
    send: (client) => client.sendChatMessage("SAGA", "SAGA-3", 2, { text: "  Build it\n", client: "app" }),
    method: "POST",
    path: "/projects/SAGA/tasks/SAGA-3/chats/2/messages",
    body: { text: "  Build it\n", client: "app" },
  },
  {
    name: "cancelChatTurn",
    send: (client) => client.cancelChatTurn("SAGA", "SAGA-3", 2, { client: "app" }),
    method: "POST",
    path: "/projects/SAGA/tasks/SAGA-3/chats/2/cancel",
    body: { client: "app" },
  },
  {
    name: "answerChatPermission",
    send: (client) => client.answerChatPermission("SAGA", "SAGA-3", 2, "req 1?", { optionId: "allow", client: "app" }),
    method: "POST",
    path: "/projects/SAGA/tasks/SAGA-3/chats/2/permissions/req%201%3F",
    body: { optionId: "allow", client: "app" },
  },
  {
    name: "answerChatQuestion",
    send: (client) => client.answerChatQuestion("SAGA", "SAGA-3", 2, "req 2?", {
      action: "accept",
      content: { parser: "peg", depth: 2, strict: true, tags: ["a"] },
      client: "app",
    }),
    method: "POST",
    path: "/projects/SAGA/tasks/SAGA-3/chats/2/questions/req%202%3F",
    body: { action: "accept", content: { parser: "peg", depth: 2, strict: true, tags: ["a"] }, client: "app" },
  },
  {
    name: "answerChatQuestion with a decline",
    send: (client) => client.answerChatQuestion("SAGA", "SAGA-3", 2, "req-2", { action: "decline", client: "app" }),
    method: "POST",
    path: "/projects/SAGA/tasks/SAGA-3/chats/2/questions/req-2",
    body: { action: "decline", client: "app" },
  },
  {
    name: "setChatOption",
    send: (client) => client.setChatOption("SAGA", "SAGA-3", 2, { configId: "mode", value: "acceptEdits", client: "app" }),
    method: "POST",
    path: "/projects/SAGA/tasks/SAGA-3/chats/2/options",
    body: { configId: "mode", value: "acceptEdits", client: "app" },
  },
  {
    name: "markChatSeen",
    send: (client) => client.markChatSeen("SAGA", "SAGA-3", 2, { seq: 14, client: "app" }),
    method: "POST",
    path: "/projects/SAGA/tasks/SAGA-3/chats/2/seen",
    body: { seq: 14, client: "app" },
  },
  {
    name: "markChatInactive",
    send: (client) => client.markChatInactive("SAGA", "SAGA-3", 2, { client: "app" }),
    method: "POST",
    path: "/projects/SAGA/tasks/SAGA-3/chats/2/inactive",
    body: { client: "app" },
  },
  {
    name: "readChat of a chat of a project",
    send: (client) => client.readChat("SAGA", undefined, 2),
    method: "GET",
    path: "/projects/SAGA/chats/2",
  },
  {
    name: "readChatEvents of a chat of a project",
    send: (client) => client.readChatEvents("SAGA", undefined, 2, 41),
    method: "GET",
    path: "/projects/SAGA/chats/2/events?after=41",
  },
  {
    name: "sendChatMessage of a chat of a project",
    send: (client) => client.sendChatMessage("SAGA", undefined, 2, { text: "  Build it\n", client: "app" }),
    method: "POST",
    path: "/projects/SAGA/chats/2/messages",
    body: { text: "  Build it\n", client: "app" },
  },
  {
    name: "cancelChatTurn of a chat of a project",
    send: (client) => client.cancelChatTurn("SAGA", undefined, 2, { client: "app" }),
    method: "POST",
    path: "/projects/SAGA/chats/2/cancel",
    body: { client: "app" },
  },
  {
    name: "answerChatPermission of a chat of a project",
    send: (client) => client.answerChatPermission("SAGA", undefined, 2, "req 1?", { optionId: "allow", client: "app" }),
    method: "POST",
    path: "/projects/SAGA/chats/2/permissions/req%201%3F",
    body: { optionId: "allow", client: "app" },
  },
  {
    name: "answerChatQuestion of a chat of a project",
    send: (client) => client.answerChatQuestion("SAGA", undefined, 2, "req 2?", {
      action: "accept",
      content: { parser: "peg", depth: 2, strict: true, tags: ["a"] },
      client: "app",
    }),
    method: "POST",
    path: "/projects/SAGA/chats/2/questions/req%202%3F",
    body: { action: "accept", content: { parser: "peg", depth: 2, strict: true, tags: ["a"] }, client: "app" },
  },
  {
    name: "setChatOption of a chat of a project",
    send: (client) => client.setChatOption("SAGA", undefined, 2, { configId: "mode", value: "acceptEdits", client: "app" }),
    method: "POST",
    path: "/projects/SAGA/chats/2/options",
    body: { configId: "mode", value: "acceptEdits", client: "app" },
  },
  {
    name: "markChatSeen of a chat of a project",
    send: (client) => client.markChatSeen("SAGA", undefined, 2, { seq: 14, client: "app" }),
    method: "POST",
    path: "/projects/SAGA/chats/2/seen",
    body: { seq: 14, client: "app" },
  },
  {
    name: "markChatInactive of a chat of a project",
    send: (client) => client.markChatInactive("SAGA", undefined, 2, { client: "app" }),
    method: "POST",
    path: "/projects/SAGA/chats/2/inactive",
    body: { client: "app" },
  },
  {
    name: "listAllChats",
    send: (client) => client.listAllChats({ project: "SAGA", q: "parse tree", after: "c0ffee" }),
    method: "GET",
    path: "/chats?project=SAGA&q=parse%20tree&after=c0ffee",
  },
  {
    name: "listAllChats with no query",
    send: (client) => client.listAllChats(),
    method: "GET",
    path: "/chats",
  },
  {
    name: "readChatItem",
    send: (client) => client.readChatItem("SAGA-3", 2),
    method: "GET",
    path: "/chats/SAGA-3/2",
  },
  {
    name: "readAgentState",
    send: (client) => client.readAgentState(),
    method: "GET",
    path: "/chats/state",
  },
  {
    name: "readAgentOptions",
    send: (client) => client.readAgentOptions("claude"),
    method: "GET",
    path: "/agents/claude/options",
  },
  {
    name: "readAgentCommands",
    send: (client) => client.readAgentCommands("SAGA", "codex"),
    method: "GET",
    path: "/projects/SAGA/agents/codex/commands",
  },
  {
    name: "readAgentCommands with segments that need encoding",
    send: (client) => client.readAgentCommands("a b", "c d?" as ChatAgent),
    method: "GET",
    path: "/projects/a%20b/agents/c%20d%3F/commands",
  },
  {
    name: "startProjectChat",
    send: (client) => client.startProjectChat("SAGA", { text: "Plan the parser", client: "app" }),
    method: "POST",
    path: "/projects/SAGA/chats",
    body: { text: "Plan the parser", client: "app" },
  },
  {
    name: "startProjectChat with options",
    send: (client) => client.startProjectChat("SAGA", { text: "Plan the parser", client: "app", options: { model: "large" } }),
    method: "POST",
    path: "/projects/SAGA/chats",
    body: { text: "Plan the parser", client: "app", options: { model: "large" } },
  },
  {
    name: "renameProjectChat",
    send: (client) => client.renameProjectChat("SAGA", 2, { title: "Release checklist", client: "app" }),
    method: "POST",
    path: "/projects/SAGA/chats/2/title",
    body: { title: "Release checklist", client: "app" },
  },
  {
    name: "readProjectChatItem",
    send: (client) => client.readProjectChatItem("SAGA", 2),
    method: "GET",
    path: "/projects/SAGA/chats/2/item",
  },
  {
    name: "listWorkflows",
    send: (client) => client.listWorkflows(),
    method: "GET",
    path: "/workflows",
  },
  {
    name: "createWorkflow",
    send: (client) => client.createWorkflow({ name: "dev", steps: [{ name: "a", owner: "agent", file: "/a.md" }] }),
    method: "POST",
    path: "/workflows",
    body: { name: "dev", steps: [{ name: "a", owner: "agent", file: "/a.md" }] },
  },
  {
    name: "readWorkflow",
    send: (client) => client.readWorkflow("dev"),
    method: "GET",
    path: "/workflows/dev",
  },
  {
    name: "updateWorkflow",
    send: (client) => client.updateWorkflow("dev", { title: null, instructions: ["~/rules.md"] }),
    method: "PATCH",
    path: "/workflows/dev",
    body: { title: null, instructions: ["~/rules.md"] },
  },
  {
    name: "deleteWorkflow",
    send: (client) => client.deleteWorkflow("dev"),
    method: "DELETE",
    path: "/workflows/dev",
  },
  {
    name: "installWorkflow",
    send: (client) => client.installWorkflow("dev"),
    method: "POST",
    path: "/workflows/dev/install",
    body: {},
  },
  {
    name: "readUserConfig",
    send: (client) => client.readUserConfig(),
    method: "GET",
    path: "/config",
  },
  {
    name: "updateUserConfig",
    send: (client) => client.updateUserConfig({ statuses: ["New", "Done"], workflows_path: null }),
    method: "PATCH",
    path: "/config",
    body: { statuses: ["New", "Done"], workflows_path: null },
  },
  {
    name: "listSchedules",
    send: (client) => client.listSchedules(),
    method: "GET",
    path: "/schedules",
  },
  {
    name: "listProjectSchedules",
    send: (client) => client.listProjectSchedules("SAGA"),
    method: "GET",
    path: "/projects/SAGA/schedules",
  },
  {
    name: "createSchedule",
    send: (client) => client.createSchedule("SAGA", SCHEDULE),
    method: "POST",
    path: "/projects/SAGA/schedules",
    body: SCHEDULE,
  },
  {
    name: "readSchedule",
    send: (client) => client.readSchedule("SAGA", 4),
    method: "GET",
    path: "/projects/SAGA/schedules/4",
  },
  {
    name: "updateSchedule",
    send: (client) => client.updateSchedule("SAGA", 4, { enabled: false, agent: null }),
    method: "PATCH",
    path: "/projects/SAGA/schedules/4",
    body: { enabled: false, agent: null },
  },
  {
    name: "deleteSchedule",
    send: (client) => client.deleteSchedule("SAGA", 4),
    method: "DELETE",
    path: "/projects/SAGA/schedules/4",
  },
  {
    name: "readSetup",
    send: (client) => client.readSetup({ mode: "full", skipSkill: true }),
    method: "GET",
    path: "/setup?mode=full&skipSkill=true",
  },
  {
    name: "readSetup with no query",
    send: (client) => client.readSetup(),
    method: "GET",
    path: "/setup",
  },
  {
    name: "installSkill with agents",
    send: (client) => client.installSkill({ agents: ["claude", "codex"] }),
    method: "POST",
    path: "/setup/skill-install",
    body: { agents: ["claude", "codex"] },
  },
  {
    name: "installSkill with a run",
    send: (client) => client.installSkill({ run: "2f6d1c0e-8a4b-4c3d-9e7f-1a2b3c4d5e6f" }),
    method: "POST",
    path: "/setup/skill-install",
    body: { run: "2f6d1c0e-8a4b-4c3d-9e7f-1a2b3c4d5e6f" },
  },
  {
    name: "readEvents",
    send: (client) => client.readEvents("4f0c9a1b2e3d-41"),
    method: "GET",
    path: "/events?after=4f0c9a1b2e3d-41",
  },
  {
    name: "readEvents with no cursor",
    send: (client) => client.readEvents(),
    method: "GET",
    path: "/events",
  },
];

/** The client method one invocation calls, which its name states before the case it covers. */
function methodOf(name: string): string {
  const space = name.indexOf(" ");
  return space === -1 ? name : name.slice(0, space);
}

describe("the client", () => {
  it.each(invocations)("sends the request $name declares", async (invocation) => {
    const { calls, transport } = recorder(ok(null));
    await invocation.send(createClient(transport));

    expect(calls).toEqual([{ method: invocation.method, path: invocation.path, body: invocation.body }]);
  });

  it("declares an invocation for every method the client carries", () => {
    const tested = new Set(invocations.map((invocation) => methodOf(invocation.name)));
    const client = createClient(async () => ({ status: 200, body: { ok: true, data: null, diagnostics: [] } }));

    expect(Object.keys(client).filter((name) => !tested.has(name))).toEqual([]);
  });

  it("returns the data and the diagnostics of a success", async () => {
    const diagnostics = [{ code: "temp-file-left" as const, message: "a temporary file was left behind" }];
    const transport: Transport = async () => ({ status: 200, body: { ok: true, data: { id: "SAGA-3" }, diagnostics } });

    await expect(createClient(transport).deleteTask("SAGA", "SAGA-3")).resolves.toEqual({
      data: { id: "SAGA-3" },
      diagnostics,
    });
  });

  it("returns a project listing as the summaries it carries", async () => {
    const data: ProjectSummary[] = [{ tag: "ACME" }, { tag: "SAGA", name: "Saga", path: "/srv/saga" }];
    const transport: Transport = async () => ({ status: 200, body: { ok: true, data, diagnostics: [] } });

    await expect(createClient(transport).listProjects()).resolves.toEqual({ data, diagnostics: [] });
  });

  it("returns a resolution that no project answered as a plain null", async () => {
    const transport: Transport = async () => ({ status: 200, body: { ok: true, data: null, diagnostics: [] } });

    await expect(createClient(transport).resolveProject("/srv/repo")).resolves.toEqual({ data: null, diagnostics: [] });
  });

  it("returns a comment map as the headers it carries", async () => {
    const data: CommentHeader[] = [
      { id: 1, title: "Note", created: "2026-01-01T00:00:00+03:00", collapsed: true, bytes: 12 },
    ];
    const transport: Transport = async () => ({ status: 200, body: { ok: true, data, diagnostics: [] } });

    await expect(createClient(transport).listComments("SAGA", "SAGA-3")).resolves.toEqual({ data, diagnostics: [] });
  });

  it("returns a task's text as the text and the comments left out of it", async () => {
    const data: TaskText = { text: "---\nid: SAGA-3\n---\n", hidden: [2] };
    const transport: Transport = async () => ({ status: 200, body: { ok: true, data, diagnostics: [] } });

    await expect(createClient(transport).readTaskText("SAGA", "SAGA-3", { collapsed: false })).resolves.toEqual({
      data,
      diagnostics: [],
    });
  });

  it("throws the whole failure of a refusal", async () => {
    const failure: Failure = { kind: "store", code: "task-not-found", message: "no such task", path: "/tmp/SAGA-3.md" };
    const transport: Transport = async () => ({ status: 404, body: { ok: false, error: failure } });

    const error = await createClient(transport)
      .readTask("SAGA", "SAGA-3")
      .catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(ProtocolError);
    expect(error).toMatchObject({ failure, status: 404, message: "no such task" });
  });

  it("gives the chat a chat command answers", async () => {
    const data = { task: "SAGA-3", chat: 2, step: "dev", agent: "claude", folder: "/srv/saga", created: "x", seq: 4, stateSeq: 1, state: "working" };
    const transport: Transport = async () => ({ status: 200, body: { ok: true, data, diagnostics: [] } });

    await expect(createClient(transport).sendChatMessage("SAGA", "SAGA-3", 2, { text: "Go", client: "app" }))
      .resolves.toEqual({ data, diagnostics: [] });
  });

  it("answers a chat of a task with a task id, a chat of a project with none, and either with either", async () => {
    const client = createClient(recorder(ok(null)).transport);
    const either = "SAGA-3" as string | undefined;
    const input = { text: "Go", client: "app" };

    expectTypeOf(await client.readChat("SAGA", "SAGA-3", 2)).toEqualTypeOf<Success<Chat>>();
    expectTypeOf(await client.readChat("SAGA", undefined, 2)).toEqualTypeOf<Success<ProjectChat>>();
    expectTypeOf(await client.readChat("SAGA", either, 2)).toEqualTypeOf<Success<Chat | ProjectChat>>();
    expectTypeOf(await client.sendChatMessage("SAGA", "SAGA-3", 2, input)).toEqualTypeOf<Success<Chat>>();
    expectTypeOf(await client.sendChatMessage("SAGA", undefined, 2, input)).toEqualTypeOf<Success<ProjectChat>>();
    expectTypeOf(await client.sendChatMessage("SAGA", either, 2, input)).toEqualTypeOf<Success<Chat | ProjectChat>>();
  });

  it.each(["turn-running", "chat-not-running", "already-answered"] as const)(
    "throws the refusal %s of a chat command with its code",
    async (code) => {
      const failure: Failure = { kind: "daemon", code, message: code };
      const transport: Transport = async () => ({ status: 409, body: { ok: false, error: failure } });

      const error = await createClient(transport)
        .answerChatPermission("SAGA", "SAGA-3", 2, "req-1", { optionId: "allow", client: "app" })
        .catch((thrown: unknown) => thrown);

      expect(error).toBeInstanceOf(ProtocolError);
      expect(error).toMatchObject({ failure, status: 409 });
    },
  );

  it("throws a refusal of a pick with its code", async () => {
    const failure: Failure = { kind: "daemon", code: "option-refused", message: "no such mode" };
    const transport: Transport = async () => ({ status: 422, body: { ok: false, error: failure } });

    const error = await createClient(transport)
      .setChatOption("SAGA", "SAGA-3", 2, { configId: "mode", value: "fast", client: "app" })
      .catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(ProtocolError);
    expect(error).toMatchObject({ failure, status: 422 });
  });

  it("throws a transport fault when the transport rejects", async () => {
    const cause = new Error("connection refused");
    const transport: Transport = () => Promise.reject(cause);

    const error = await createClient(transport)
      .listProjects()
      .catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(TransportError);
    expect(error).toMatchObject({ status: undefined, cause });
  });

  it("puts the signal of a feed read on the request", async () => {
    const { calls, transport } = recorder(ok({ cursor: "4f0c9a1b2e3d-42", events: [] }));
    const { signal } = new AbortController();

    await createClient(transport).readEvents("4f0c9a1b2e3d-41", { signal });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.signal).toBe(signal);
  });

  it("sends no signal key on a feed read with no options", async () => {
    const { calls, transport } = recorder(ok({ cursor: "4f0c9a1b2e3d-42", events: [] }));

    await createClient(transport).readEvents("4f0c9a1b2e3d-41");

    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toHaveProperty("signal");
  });

  it("puts the signal of a chat log read on the request", async () => {
    const { calls, transport } = recorder(ok({ cursor: 5, entries: [] }));
    const { signal } = new AbortController();

    await createClient(transport).readChatEvents("SAGA", "SAGA-3", 2, 5, { signal });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.signal).toBe(signal);
    expect(calls[0]?.path).toBe("/projects/SAGA/tasks/SAGA-3/chats/2/events?after=5");
  });

  it("sends no signal key on a chat log read with no options", async () => {
    const { calls, transport } = recorder(ok({ cursor: 5, entries: [] }));

    await createClient(transport).readChatEvents("SAGA", "SAGA-3", 2, 5);

    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toHaveProperty("signal");
  });

  it("puts the signal of a skill install on the request", async () => {
    const { calls, transport } = recorder(ok({ result: "running", run: "2f6d1c0e-8a4b-4c3d-9e7f-1a2b3c4d5e6f" }));
    const { signal } = new AbortController();

    await createClient(transport).installSkill({ agents: ["claude"] }, { signal });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.signal).toBe(signal);
    expect(calls[0]?.body).toEqual({ agents: ["claude"] });
  });

  it("sends no signal key on a skill install with no options", async () => {
    const { calls, transport } = recorder(ok({ result: "npx-missing" }));

    await createClient(transport).installSkill({ run: "2f6d1c0e-8a4b-4c3d-9e7f-1a2b3c4d5e6f" });

    expect(calls).toHaveLength(1);
    expect(calls[0]).not.toHaveProperty("signal");
  });

  const hostile = { toString: 1 };

  const unusable: [string, unknown][] = [
    ["a body that is not an object", "not an envelope"],
    ["a missing body", undefined],
    ["a null body", null],
    ["an ok that is not a boolean", { ok: "yes", data: null, diagnostics: [] }],
    ["a success with no data", { ok: true, diagnostics: [] }],
    ["a success with no diagnostics", { ok: true, data: null }],
    ["a success whose diagnostics are not a list", { ok: true, data: null, diagnostics: "none" }],
    ["a refusal with no error", { ok: false }],
    ["a refusal whose error is not an object", { ok: false, error: "task-not-found" }],
    ["a refusal whose error names no kind", { ok: false, error: { message: "later" } }],
    ["a refusal of a kind this client does not know", { ok: false, error: { kind: "quota", message: "later" } }],
    ["a refusal whose code is not a string", { ok: false, error: { kind: "store", code: 7, message: "later" } }],
    ["a message that refuses to coerce", { ok: false, error: { kind: "store", code: "c", message: hostile } }],
  ];

  it.each(unusable)("throws a transport fault, carrying the status, on %s", async (_description, body) => {
    const transport: Transport = async () => ({ status: 500, body });

    const error = await createClient(transport)
      .listProjects()
      .catch((thrown: unknown) => thrown);

    expect(error).toBeInstanceOf(TransportError);
    expect(error).toMatchObject({ status: 500 });
  });
});
