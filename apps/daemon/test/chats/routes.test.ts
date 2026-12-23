import { appendFile, mkdir, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import type { PromptResponse } from "@agentclientprotocol/sdk";
import { openAgentCommands, openAgentDefaults, openAgentOptions } from "@tasma/engine";
import type {
  Chat,
  ChatEntry,
  ChatEvent,
  ChatEventsReply,
  ChatFile,
  ChatListPage,
  ChatStart,
  FeedEvent,
  ProjectChat,
  ProjectChatStart,
} from "@tasma/protocol";
import type { AgentAdapter } from "../../src/agents/adapter.js";
import { chatListRoutes } from "../../src/chats/list-routes.js";
import { createChatRegistry } from "../../src/chats/registry.js";
import type { ChatRegistry, LiveChat } from "../../src/chats/registry.js";
import { chatRoutes } from "../../src/chats/routes.js";
import { createChatRunner } from "../../src/chats/runner.js";
import type { ChatRunner, UserMessage } from "../../src/chats/runner.js";
import { createStepChats } from "../../src/chats/start.js";
import type { ProjectStart, StepChats } from "../../src/chats/start.js";
import { createProjectHost } from "../../src/projects/host.js";
import { projectRoutes } from "../../src/projects/routes.js";
import { taskRoutes } from "../../src/tasks/routes.js";
import { WriteQueue } from "../../src/tasks/serialize.js";
import { fakeAgent, forever, modeOption } from "../agents/fake-agent.js";
import type { FakeProcess, Script } from "../agents/fake-agent.js";
import { promptText, SAVED_MANUAL } from "./runner-world.js";
import {
  bearer,
  chatFolder,
  failure,
  filesOf,
  get,
  logFile,
  logOf,
  logUntil,
  onWorkflow,
  plant,
  plantSteps,
  plantWorkflow,
  projectChatFolder,
  projectConfig,
  projectsRoot,
  requestsOf,
  send,
  startTestServer,
  stillPending,
  storedBytes,
  success,
  target,
  taskFile,
  taskText,
  until,
  userConfig,
} from "../helpers.js";
import type { TestServer } from "../helpers.js";

/** A hold no test outlasts, for a read that an append has to end. */
const LONG_HOLD_MS = 10_000;

/** A hold a test waits out, to see that no entry follows. */
const SHORT_HOLD_MS = 300;

const CAP = 1024 * 1024;

const INPUT = { step: "dev:build", agent: "claude", folder: "/srv/alpha" } as const;

const MESSAGE = { text: "Build the parser", client: "app" };

const UPDATE: ChatEvent = { kind: "update", update: { sessionUpdate: "agent_message_chunk" } };

const TURN_END: ChatEvent = { kind: "turn-end", stopReason: "end_turn" };

const CHATS = "/projects/ALPHA/tasks/ALPHA-1/chats";

const LONG_CLIENT = "c".repeat(101);

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

const TEXT = Buffer.from("Plan the spring release.\n");

const IMAGE_FILE = { name: "chart.png", data: PNG.toString("base64") };

const TEXT_FILE = { name: "notes.txt", data: TEXT.toString("base64") };

/** A file of no accepted kind: a PDF with binary bytes. */
const PDF_FILE = { name: "report.pdf", data: Buffer.from([0x25, 0x50, 0x44, 0x46, 0xff, 0xfe]).toString("base64") };

/** `IMAGE_FILE` and `TEXT_FILE` as a `user` event names them, with any id. */
const STORED: ChatFile[] = [
  { kind: "image", mediaType: "image/png", id: expect.any(String) as string, name: "chart.png", size: PNG.length },
  { kind: "text", mediaType: "text/plain", id: expect.any(String) as string, name: "notes.txt", size: TEXT.length },
];

const ADAPTER: AgentAdapter = {
  agent: "claude",
  launch: () => ({ command: "fake-agent", args: [], env: {} }),
  loggedIn: async () => true,
  skillFiles: () => [],
  skillListed: async () => false,
  skillsAgent: "fake-agent",
  notLoggedIn: "Log in to the agent first",
  sessionGone: "The agent lost the chat",
  projectSessionGone: "The agent lost the project chat",
  filterUpdate: (update) => update,
};

type World = {
  chats: ChatRegistry;
  runner: ChatRunner;
  server: TestServer;
  events: FeedEvent[];
  processes: FakeProcess[];
  /** The arguments of each start of the chat of a step that the route gives, in call order. */
  stepStarts: Parameters<StepChats["start"]>[];
  /** The input of each start of a project chat that the route gives, in call order. */
  projectStarts: ProjectStart[];
  /** The input of each message that a message route gives the runner, in call order. */
  messages: UserMessage[];
  /** The lines that the runner writes on stderr. */
  errors: string[];
};

/** A tree holding project ALPHA with the tasks ALPHA-1 and ALPHA-2. */
async function tree(): Promise<string> {
  const root = await projectsRoot("ALPHA");
  await plant(taskFile(root, "ALPHA", "ALPHA-1"), taskText("ALPHA-1"));
  await plant(taskFile(root, "ALPHA", "ALPHA-2"), taskText("ALPHA-2"));
  return root;
}

/**
 * A daemon over a tree with the chat routes, whose agents are fake agents that
 * run `script`. A second call over the same tree is a restart.
 */
async function world(
  root: string,
  options: { holdMs?: number; script?: Script; adapters?: AgentAdapter[] } = {},
): Promise<World> {
  const adapters = options.adapters ?? [ADAPTER];
  const host = createProjectHost({ root });
  const writes = new WriteQueue();
  const events: FeedEvent[] = [];
  const publish = (event: FeedEvent) => events.push(event);
  const chats = createChatRegistry({ root, host, writes, publish, holdMs: options.holdMs ?? LONG_HOLD_MS });
  const { spawn, processes } = fakeAgent(options.script);
  const errors: string[] = [];
  const runner = createChatRunner({
    root,
    chats,
    adapters,
    env: {},
    spawn,
    stderr: { write: (line: string) => errors.push(line) },
    defaults: openAgentDefaults(root),
    agentOptions: openAgentOptions(root),
    agentCommands: openAgentCommands(root),
  });
  onTestFinished(async () => {
    await runner.close();
    chats.close();
    await host.close();
  });
  const steps = createStepChats({
    root,
    host,
    chats,
    runner,
    agent: () => Promise.resolve("claude"),
    offered: adapters.map((adapter) => adapter.agent),
    unavailable: (one) => runner.unavailable(one),
  });
  const stepStarts: World["stepStarts"] = [];
  const projectStarts: ProjectStart[] = [];
  const messages: UserMessage[] = [];
  const recorded: ChatRunner = {
    ...runner,
    message(live, input) {
      messages.push(input);
      return runner.message(live, input);
    },
  };
  const starts: StepChats = {
    start(...args) {
      stepStarts.push(args);
      return steps.start(...args);
    },
    startProject(tag, input) {
      projectStarts.push(input);
      return steps.startProject(tag, input);
    },
  };
  const server = await startTestServer([
    ...projectRoutes(host, writes, chats),
    ...taskRoutes(host, { writes, chats }),
    ...chatRoutes(chats, recorded, starts),
    ...chatListRoutes({ root, host, chats }),
  ]);
  return { chats, runner, server, events, processes, stepStarts, projectStarts, messages, errors };
}

/** A daemon whose project ALPHA has a folder. */
async function projectWorld(
  options: { script?: Script; adapters?: AgentAdapter[] } = {},
): Promise<World & { root: string }> {
  const root = await tree();
  await plant(projectConfig(root, "ALPHA"), `path: ${await target()}\n`);
  return { ...(await world(root, options)), root };
}

/** `projectWorld`, with chat 1 of ALPHA-1 started through the runner, over a defaults file of `defaults` when given. */
async function running(script?: Script, defaults?: unknown): Promise<World & { live: LiveChat; root: string }> {
  const started = await projectWorld({ script });
  if (defaults !== undefined) await plant(join(started.root, "agent-defaults.json"), JSON.stringify(defaults));
  const live = await started.runner.start({ tag: "ALPHA", task: "ALPHA-1", step: "dev:build", agent: "claude", ...MESSAGE });
  return { ...started, live };
}

/** A turn that asks a permission request and a question, and stays open until a cancel ends it. */
function asking(): Script {
  let stop: ((result: PromptResponse) => void) | undefined;
  return {
    prompt(_params, agent) {
      void agent.permission().catch(() => undefined);
      void agent.question().catch(() => undefined);
      return new Promise((resolve) => (stop = resolve));
    },
    cancel: () => stop?.({ stopReason: "cancelled" }),
  };
}

/** One read of a chat log, which has to succeed. */
async function readLog(server: TestServer, after?: number | string, path = `${CHATS}/1/events`): Promise<ChatEventsReply> {
  const response = await get(server, after === undefined ? path : `${path}?after=${after}`);
  expect(response.status).toBe(200);
  return (await success<ChatEventsReply>(response)).data;
}

/** The entries of a reply that is no `reset`. */
function entriesOf(reply: ChatEventsReply): ChatEntry[] {
  if ("reset" in reply) throw new Error("the chat log answered reset");
  return reply.entries;
}

describe("GET …/chats", () => {
  it("gives the chats of a task in number order with their seq and state", async () => {
    const { chats, server } = await world(await tree());
    const first = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await first.append(TURN_END);
    const second = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);

    const response = await get(server, CHATS);

    expect(response.status).toBe(200);
    const { data, diagnostics } = await success(response);
    expect(data).toEqual([first.chat, second.chat]);
    expect(data).toMatchObject([{ chat: 1, seq: 2, state: "needs-you" }, { chat: 2, seq: 1, state: "working" }]);
    expect(diagnostics).toEqual([]);
  });

  it("reports a chat folder that has no record", async () => {
    const root = await tree();
    const { chats, server } = await world(root);
    await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await mkdir(chatFolder(root, "ALPHA", "1", 2));

    const { data, diagnostics } = await success<unknown[]>(await get(server, CHATS));

    expect(data).toHaveLength(1);
    expect(diagnostics).toMatchObject([{ code: "chat-file-unreadable", path: join(chatFolder(root, "ALPHA", "1", 2), "chat.json") }]);
  });

  it("gives an empty list for a task with no chat", async () => {
    const { server } = await world(await tree());

    await expect(success(await get(server, "/projects/ALPHA/tasks/ALPHA-2/chats"))).resolves.toEqual({
      data: [],
      diagnostics: [],
    });
  });
});

describe("POST …/chats", () => {
  /**
   * The tree of `tree()`, where ALPHA declares the workflow "flow" and has a
   * folder unless `folder` is false. ALPHA-3 is at the step "build" of "flow",
   * and ALPHA-4 at the step "ship", which "flow" does not have.
   */
  async function stepTree(options: { folder?: boolean } = {}): Promise<string> {
    const root = await tree();
    await plantSteps(root, "flow", "plan", "build");
    const path = options.folder === false ? "" : `path: ${await target()}\n`;
    await plant(projectConfig(root, "ALPHA"), `${path}workflows: [flow]\n`);
    await plant(taskFile(root, "ALPHA", "ALPHA-3"), onWorkflow("ALPHA-3", "flow", "build"));
    await plant(taskFile(root, "ALPHA", "ALPHA-4"), onWorkflow("ALPHA-4", "flow", "ship"));
    return root;
  }

  const START = "/projects/ALPHA/tasks/ALPHA-3/chats";

  it("starts the chat of the step, and gives it back to the next start", async () => {
    const root = await stepTree();
    await plant(userConfig(root), "colour: blue\n");
    const { server } = await world(root);

    const first = await send(server, "POST", START, { client: "cli" });
    const second = await send(server, "POST", START, { client: "app" });

    expect([first.status, second.status]).toEqual([200, 200]);
    const started = await success<ChatStart>(first);
    expect(started.data).toMatchObject({ started: true, chat: { task: "ALPHA-3", chat: 1, step: "build", agent: "claude" } });
    expect(started.data).not.toHaveProperty("fallback");
    expect(started.diagnostics).toMatchObject([{ code: "config-key-unknown", path: userConfig(root) }]);
    const again = await success<ChatStart>(second);
    expect(again.data).toMatchObject({ started: false, chat: { chat: 1, step: "build" } });
    expect(again.data).not.toHaveProperty("fallback");
  });

  it("gives the fallback of a start whose step prefers an agent that is not available", async () => {
    const root = await stepTree();
    await plantWorkflow(root, "flow", [
      "steps:",
      "  - {name: plan, file: steps/plan.md, owner: agent}",
      "  - {name: build, file: steps/build.md, owner: agent, agent: codex}",
      "",
    ].join("\n"));
    const { server } = await world(root);

    const response = await send(server, "POST", START, { client: "cli" });

    expect(response.status).toBe(200);
    const { data } = await success<ChatStart>(response);
    expect(data).toMatchObject({
      started: true,
      chat: { chat: 1, agent: "claude" },
      fallback: { wanted: "codex", reason: "Tasma cannot run codex yet" },
    });
  });

  it.each([
    ["a body that is not an object", ["cli"]],
    ["no body", undefined],
    ["a missing client", {}],
    ["an empty client", { client: "" }],
    ["a client of 101 characters", { client: LONG_CLIENT }],
    ["a client that is not a string", { client: 7 }],
    ["an extra key", { client: "cli", step: "build" }],
    ["a restart with no client", { restart: true }],
    ["a restart with an extra key", { client: "cli", restart: true, step: "build" }],
    ["an agent with no client", { agent: "claude" }],
    ["an agent with an extra key", { client: "cli", agent: "claude", step: "build" }],
    ["a restart and an agent with an extra key", { client: "cli", restart: true, agent: "claude", step: "build" }],
    ["an agent with a restart that is not a boolean", { client: "cli", restart: "true", agent: "claude" }],
  ])("refuses %s with 400 before it reads the task", async (_case, body) => {
    const { server } = await world(await stepTree());

    const response = await send(server, "POST", "/projects/ALPHA/tasks/ALPHA-9/chats", body);

    expect(response.status).toBe(400);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "malformed-request" });
  });

  it("refuses a replaces with 400 before it reads the task", async () => {
    const { server } = await world(await stepTree());

    const response = await send(server, "POST", "/projects/ALPHA/tasks/ALPHA-9/chats", { client: "cli", replaces: 1 });

    expect(response.status).toBe(400);
    await expect(failure(response)).resolves.toEqual({
      kind: "daemon",
      code: "malformed-request",
      message: 'the request body takes the key "client", and optionally "restart" and "agent"',
    });
  });

  it("restarts the chat of the step with a new chat of the step", async () => {
    const { server } = await world(await stepTree());
    await send(server, "POST", START, { client: "cli" });

    const response = await send(server, "POST", START, { client: "app", restart: true });

    expect(response.status).toBe(200);
    const { data } = await success<ChatStart>(response);
    expect(data).toMatchObject({ started: true, chat: { task: "ALPHA-3", chat: 2, step: "build" } });
  });

  it("gives back the chat of the step to a restart of false", async () => {
    const { server } = await world(await stepTree());
    await send(server, "POST", START, { client: "cli" });

    const response = await send(server, "POST", START, { client: "app", restart: false });

    expect(response.status).toBe(200);
    const { data } = await success<ChatStart>(response);
    expect(data).toMatchObject({ started: false, chat: { task: "ALPHA-3", chat: 1, step: "build" } });
  });

  it.each(["true", 1, 0, null])("refuses a restart of %j with 400 before it reads the task", async (restart) => {
    const { server } = await world(await stepTree());

    const response = await send(server, "POST", "/projects/ALPHA/tasks/ALPHA-9/chats", { client: "cli", restart });

    expect(response.status).toBe(400);
    await expect(failure(response)).resolves.toEqual({
      kind: "daemon",
      code: "malformed-request",
      message: '"restart" takes true or false',
    });
  });

  it("starts the chat of the step with the agent of the body", async () => {
    const { server, stepStarts } = await world(await stepTree(), { adapters: [ADAPTER, { ...ADAPTER, agent: "codex" }] });

    const response = await send(server, "POST", START, { client: "cli", agent: "codex" });

    expect(response.status).toBe(200);
    const { data } = await success<ChatStart>(response);
    expect(data).toMatchObject({ started: true, chat: { task: "ALPHA-3", chat: 1, step: "build", agent: "codex" } });
    expect(stepStarts).toEqual([["ALPHA", "ALPHA-3", "cli", false, "codex"]]);
  });

  it("restarts the chat of the step with the agent of the body", async () => {
    const { server, stepStarts } = await world(await stepTree(), { adapters: [ADAPTER, { ...ADAPTER, agent: "codex" }] });
    await send(server, "POST", START, { client: "cli" });

    const response = await send(server, "POST", START, { client: "app", restart: true, agent: "codex" });

    expect(response.status).toBe(200);
    const { data } = await success<ChatStart>(response);
    expect(data).toMatchObject({ started: true, chat: { chat: 2, step: "build", agent: "codex" } });
    expect(stepStarts[1]).toEqual(["ALPHA", "ALPHA-3", "app", true, "codex"]);
  });

  it("gives no agent to the start when the body has none", async () => {
    const { server, stepStarts } = await world(await stepTree());

    await send(server, "POST", START, { client: "cli" });

    expect(stepStarts).toEqual([["ALPHA", "ALPHA-3", "cli", false, undefined]]);
  });

  it("refuses with chat-agent-differs and 409 a start with another agent than the chat of the step that continues", async () => {
    const { server, chats } = await world(await stepTree(), { adapters: [ADAPTER, { ...ADAPTER, agent: "codex" }] });
    await send(server, "POST", START, { client: "cli" });

    const response = await send(server, "POST", START, { client: "app", agent: "codex" });

    expect(response.status).toBe(409);
    await expect(failure(response)).resolves.toEqual({
      kind: "daemon",
      code: "chat-agent-differs",
      message: "chat 1 of ALPHA-3 continues in claude, so no codex chat started. Restart the step to start a chat in codex",
    });
    expect((await chats.list("ALPHA", "ALPHA-3")).chats).toHaveLength(1);
  });

  it.each([
    ["an agent that Tasma does not know", { client: "cli", agent: "other" }],
    ["an agent that names a property of every object", { client: "cli", agent: "toString" }],
    ["an agent that is not a string", { client: "cli", agent: 5 }],
    ["an agent that is null", { client: "cli", agent: null }],
    ["an empty agent", { client: "cli", agent: "" }],
    ["a restart with an agent that Tasma does not know", { client: "cli", restart: true, agent: "other" }],
  ])("refuses %s with 400, and runs no start", async (_case, body) => {
    const { server, stepStarts } = await world(await stepTree());

    const response = await send(server, "POST", START, body);

    expect(response.status).toBe(400);
    await expect(failure(response)).resolves.toEqual({
      kind: "daemon",
      code: "malformed-request",
      message: '"agent" takes the name of an agent that Tasma knows',
    });
    expect(stepStarts).toEqual([]);
  });

  it("refuses a query with 400", async () => {
    const { server } = await world(await stepTree());

    const response = await send(server, "POST", `${START}?step=build`, { client: "cli" });

    expect(response.status).toBe(400);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "malformed-request" });
  });

  it("refuses a body that is not JSON with 415", async () => {
    const { server } = await world(await stepTree());

    const response = await fetch(`${server.url}${START}`, {
      method: "POST",
      headers: { "content-type": "text/plain", ...bearer(server.token) },
      body: JSON.stringify({ client: "cli" }),
    });

    expect(response.status).toBe(415);
  });

  it("refuses a start without the token with 401", async () => {
    const { server } = await world(await stepTree());

    const response = await fetch(`${server.url}${START}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ client: "cli" }),
    });

    expect(response.status).toBe(401);
  });

  it.each([
    ["an unknown task", 404, "task-not-found", "/projects/ALPHA/tasks/ALPHA-9/chats"],
    ["an unknown project", 404, "project-not-found", "/projects/BETA/tasks/BETA-1/chats"],
    ["a task with no workflow", 409, "task-has-no-workflow", "/projects/ALPHA/tasks/ALPHA-1/chats"],
    ["a step that the workflow does not have", 409, "step-stale", "/projects/ALPHA/tasks/ALPHA-4/chats"],
  ])("refuses %s with %i %s", async (_case, status, code, path) => {
    const { server } = await world(await stepTree());

    const response = await send(server, "POST", path, { client: "cli" });

    expect(response.status).toBe(status);
    await expect(failure(response)).resolves.toMatchObject({ code });
  });

  it("refuses a workflow that the project does not declare with 400", async () => {
    const root = await stepTree();
    await plantSteps(root, "other", "draft");
    await plant(taskFile(root, "ALPHA", "ALPHA-5"), onWorkflow("ALPHA-5", "other", "draft"));
    const { server } = await world(root);

    const response = await send(server, "POST", "/projects/ALPHA/tasks/ALPHA-5/chats", { client: "cli" });

    expect(response.status).toBe(400);
    await expect(failure(response)).resolves.toMatchObject({ kind: "store", code: "workflow-unknown" });
  });

  it("refuses a project with no folder with 409", async () => {
    const { server } = await world(await stepTree({ folder: false }));

    const response = await send(server, "POST", START, { client: "cli" });

    expect(response.status).toBe(409);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "project-has-no-folder" });
  });

  it("refuses an agent that Tasma cannot run with 409", async () => {
    const { server } = await world(await stepTree(), { adapters: [] });

    const response = await send(server, "POST", START, { client: "cli" });

    expect(response.status).toBe(409);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "agent-not-supported" });
  });
});

describe("GET …/chats/{chat}", () => {
  it("gives one chat with the findings of its log, which a read of the log leaves out", async () => {
    const root = await tree();
    const live = await (await world(root)).chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await live.append(TURN_END);
    const log = logFile(root, "ALPHA", "1", 1);
    await appendFile(log, "not an entry\n");
    const { server } = await world(root);

    const { data, diagnostics } = await success(await get(server, `${CHATS}/1`));
    const read = await success(await get(server, `${CHATS}/1/events?after=0`));

    expect(data).toEqual(live.chat);
    expect(diagnostics).toMatchObject([{ code: "chat-file-unreadable", path: log, line: 3 }]);
    expect(read.diagnostics).toEqual([]);
  });
});

describe("a chat that is not there", () => {
  it.each([
    ["an unknown project", "/projects/OMEGA/tasks/OMEGA-1/chats", "project-not-found"],
    ["an unknown project and a malformed chat number", "/projects/OMEGA/tasks/OMEGA-1/chats/x/events", "project-not-found"],
    ["a missing task", "/projects/ALPHA/tasks/ALPHA-9/chats", "task-not-found"],
    ["a missing task and a chat", "/projects/ALPHA/tasks/ALPHA-9/chats/1", "task-not-found"],
    ["a missing chat", `${CHATS}/7`, "chat-not-found"],
    ["a missing chat in a read of its log", `${CHATS}/7/events`, "chat-not-found"],
    ["chat 0", `${CHATS}/0`, "chat-not-found"],
    ["a chat number with a leading zero", `${CHATS}/01`, "chat-not-found"],
    ["a chat number that is a word", `${CHATS}/x/events`, "chat-not-found"],
    ["a chat number with a fraction", `${CHATS}/1.0`, "chat-not-found"],
    ["a chat number above the safe-integer limit", `${CHATS}/9007199254740993`, "chat-not-found"],
    ["a missing task and a malformed chat number", "/projects/ALPHA/tasks/ALPHA-9/chats/x", "chat-not-found"],
  ])("gives 404 for %s", async (_case, path, code) => {
    const { chats, server } = await world(await tree());
    await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);

    const response = await get(server, path);

    expect(response.status).toBe(404);
    await expect(failure(response)).resolves.toMatchObject({ code });
  });
});

describe("GET …/chats/{chat}/events", () => {
  it("replays every entry in order from 0, and gives a cursor only the newer ones", async () => {
    const { chats, server } = await world(await tree());
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await live.append(UPDATE);
    await live.append(TURN_END);
    const all = await live.read(0);

    await expect(readLog(server, 0)).resolves.toEqual({ cursor: 3, entries: all });
    await expect(readLog(server)).resolves.toEqual({ cursor: 3, entries: all });
    await expect(readLog(server, "")).resolves.toEqual({ cursor: 3, entries: all });
    await expect(readLog(server, 1)).resolves.toEqual({ cursor: 3, entries: all.slice(1) });
    expect(all.map((entry) => entry.event.kind)).toEqual(["user", "update", "turn-end"]);
  });

  it("replays a long log over several reads, each under the cap, which together give every entry one time", async () => {
    const { chats, server } = await world(await tree());
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    for (let index = 0; index < 12; index += 1) {
      await live.append({ kind: "update", update: { sessionUpdate: "agent_message_chunk", text: "x".repeat(250_000) } });
    }

    const seen: number[] = [];
    let cursor = 0;
    let reads = 0;
    while (cursor < live.chat.seq) {
      const reply = await readLog(server, cursor);
      const entries = entriesOf(reply);
      reads += 1;
      const bytes = entries.reduce((total, entry) => total + Buffer.byteLength(JSON.stringify(entry)), 0);
      expect(bytes).toBeLessThanOrEqual(CAP);
      seen.push(...entries.map((entry) => entry.seq));
      expect(reply.cursor).toBe(entries.at(-1)?.seq);
      cursor = reply.cursor;
    }

    expect(reads).toBeGreaterThan(1);
    expect(seen).toEqual(Array.from({ length: 13 }, (_value, index) => index + 1));
  });

  it("ends a held read at an append with exactly the new entry", async () => {
    const { chats, server } = await world(await tree());
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const held = readLog(server, 1);

    expect(await stillPending(held)).toBe(true);
    const entry = await live.append(UPDATE);

    await expect(held).resolves.toEqual({ cursor: 2, entries: [entry] });
  });

  it("ends a held read at the end of the hold with no entries and the same cursor", async () => {
    const { chats, server } = await world(await tree(), { holdMs: SHORT_HOLD_MS });
    await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);

    await expect(readLog(server, 1)).resolves.toEqual({ cursor: 1, entries: [] });
  });

  it("answers reset for an after above the last seq", async () => {
    const { chats, server } = await world(await tree());
    await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);

    await expect(readLog(server, 9)).resolves.toEqual({ reset: true, cursor: 0 });
  });

  it.each([
    ["a delete of the task", "/projects/ALPHA/tasks/ALPHA-1", "task-not-found"],
    ["a delete of the project", "/projects/ALPHA", "project-not-found"],
  ])("releases a held read at %s, which then gets 404", async (_case, path, code) => {
    const { chats, server } = await world(await tree());
    await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const held = get(server, `${CHATS}/1/events?after=1`);

    expect(await stillPending(held)).toBe(true);
    expect((await send(server, "DELETE", path)).status).toBe(200);

    const response = await held;
    expect(response.status).toBe(404);
    await expect(failure(response)).resolves.toMatchObject({ code });
  });

  it("releases a held read with the old tag at a rename, and holds a read with the new tag until an append", async () => {
    const { chats, server } = await world(await tree());
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const old = get(server, `${CHATS}/1/events?after=1`);

    expect(await stillPending(old)).toBe(true);
    expect((await send(server, "POST", "/projects/ALPHA/rename", { tag: "BETA" })).status).toBe(200);

    const response = await old;
    expect(response.status).toBe(404);
    await expect(failure(response)).resolves.toMatchObject({ code: "project-not-found" });

    const renamed = readLog(server, 1, "/projects/BETA/tasks/BETA-1/chats/1/events");
    expect(await stillPending(renamed)).toBe(true);
    const entry = await live.append(UPDATE);
    await expect(renamed).resolves.toEqual({ cursor: 2, entries: [entry] });
  });

  it("gives the same entries for the same cursors after a restart", async () => {
    const root = await tree();
    const first = await world(root);
    const live = await first.chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await live.append(UPDATE);
    await live.append(TURN_END);
    const before = [await readLog(first.server, 0), await readLog(first.server, 2)];

    const { server } = await world(root);

    await expect(success(await get(server, `${CHATS}/1`))).resolves.toEqual({ data: live.chat, diagnostics: [] });
    expect([await readLog(server, 0), await readLog(server, 2)]).toEqual(before);
  });

  it.each([
    ["an after that is no number", `${CHATS}/1/events?after=last`],
    ["a negative after", `${CHATS}/1/events?after=-1`],
    ["an after above the safe-integer limit", `${CHATS}/1/events?after=9007199254740992`],
    ["the cursor stated twice", `${CHATS}/1/events?after=1&after=2`],
    ["a key the read of a log does not declare", `${CHATS}/1/events?since=1`],
    ["a query on the list", `${CHATS}?after=1`],
    ["a query on one chat", `${CHATS}/1?after=1`],
  ])("refuses %s with 400", async (_case, path) => {
    const { chats, server } = await world(await tree());
    await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);

    const response = await get(server, path);

    expect(response.status).toBe(400);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "malformed-request" });
  });

  it("refuses a read without the token with 401", async () => {
    const { server } = await world(await tree());

    const response = await fetch(`${server.url}${CHATS}/1/events`);

    expect(response.status).toBe(401);
  });
});

describe("the chat commands", () => {
  it("answers a message with the chat, which is then working", async () => {
    const { live, server } = await running();
    await logUntil(live, "turn-end");

    const response = await send(server, "POST", `${CHATS}/1/messages`, { text: "Now the printer", client: "web" });

    expect(response.status).toBe(200);
    const { data, diagnostics } = await success<Chat>(response);
    expect(data).toMatchObject({ task: "ALPHA-1", chat: 1, state: "working", seq: 3 });
    expect(diagnostics).toEqual([]);
    expect((await logOf(live))[2]).toEqual({ kind: "user", text: "Now the printer", client: "web" });
  });

  it("answers a permission answer, a question answer and a cancel with the chat", async () => {
    const { live, server } = await running(asking());
    const [permission, question] = requestsOf(await logUntil(live, "question"));

    const answered = await send(server, "POST", `${CHATS}/1/permissions/${permission}`, { optionId: "allow", client: "web" });
    expect(answered.status).toBe(200);
    expect((await success<Chat>(answered)).data).toMatchObject({ chat: 1, state: "needs-you" });

    const replied = await send(server, "POST", `${CHATS}/1/questions/${question}`, {
      action: "accept",
      content: { parser: "peg", depth: 2, strict: true, tags: ["fast"] },
      client: "web",
    });
    expect(replied.status).toBe(200);
    expect((await success<Chat>(replied)).data).toMatchObject({ chat: 1, state: "working" });

    const cancelled = await send(server, "POST", `${CHATS}/1/cancel`, { client: "app" });
    expect(cancelled.status).toBe(200);
    expect((await success<Chat>(cancelled)).data).toMatchObject({ chat: 1 });
    expect((await logUntil(live, "turn-end")).slice(-3)).toEqual([
      { kind: "permission-resolved", request: permission, outcome: { outcome: "selected", optionId: "allow" }, client: "web" },
      {
        kind: "question-resolved",
        request: question,
        answer: { action: "accept", content: { parser: "peg", depth: 2, strict: true, tags: ["fast"] } },
        client: "web",
      },
      { kind: "turn-end", stopReason: "cancelled" },
    ]);
  });

  it("answers a decline of a question with the chat", async () => {
    const { live, server } = await running(asking());
    const [, question] = requestsOf(await logUntil(live, "question"));

    const response = await send(server, "POST", `${CHATS}/1/questions/${question}`, { action: "decline", client: "web" });

    expect(response.status).toBe(200);
    expect((await logOf(live)).at(-1)).toEqual({ kind: "question-resolved", request: question, answer: { action: "decline" }, client: "web" });
  });

  it.each([
    ["a body that is not an object", "messages", ["Build"]],
    ["a body that is null", "messages", null],
    ["no body", "messages", undefined],
    ["a missing key", "messages", { text: "Build" }],
    ["an extra key", "messages", { text: "Build", client: "web", step: "dev" }],
    ["an empty client", "messages", { text: "Build", client: "" }],
    ["a client of 101 characters", "messages", { text: "Build", client: LONG_CLIENT }],
    ["a client that is not a string", "messages", { text: "Build", client: 7 }],
    ["an empty text", "messages", { text: "", client: "web" }],
    ["a text of whitespace only", "messages", { text: " \n\t", client: "web" }],
    ["a text that is not a string", "messages", { text: ["Build"], client: "web" }],
    ["an empty text with an empty list of files", "messages", { text: "", client: "web", files: [] }],
    ["files that are not a list", "messages", { text: "Build", client: "web", files: TEXT_FILE }],
    ["a file with an extra key", "messages", { text: "Build", client: "web", files: [{ ...TEXT_FILE, size: 25 }] }],
    ["a file with an empty name", "messages", { text: "Build", client: "web", files: [{ ...TEXT_FILE, name: "" }] }],
    ["a file whose data is not base64", "messages", { text: "Build", client: "web", files: [{ ...TEXT_FILE, data: "YQ" }] }],
    ["a cancel with no client", "cancel", {}],
    ["a cancel with an extra key", "cancel", { client: "web", text: "Stop" }],
    ["an empty optionId", "permissions/req-1", { optionId: "", client: "web" }],
    ["an optionId that is not a string", "permissions/req-1", { optionId: 1, client: "web" }],
    ["a permission answer with no optionId", "permissions/req-1", { client: "web" }],
    ["an accept with no content", "questions/req-1", { action: "accept", client: "web" }],
    ["a content value that is an object", "questions/req-1", { action: "accept", content: { parser: { name: "peg" } }, client: "web" }],
    ["a content value that is an array of numbers", "questions/req-1", { action: "accept", content: { sizes: [1] }, client: "web" }],
    ["a content that is an array", "questions/req-1", { action: "accept", content: ["peg"], client: "web" }],
    ["a decline with content", "questions/req-1", { action: "decline", content: {}, client: "web" }],
    ["another action", "questions/req-1", { action: "cancel", client: "web" }],
    ["an answer to a question with no client", "questions/req-1", { action: "decline" }],
    ["a pick with no value", "options", { configId: "mode", client: "web" }],
    ["a pick with an extra key", "options", { configId: "mode", value: "auto", client: "web", agent: "claude" }],
    ["a pick with an empty configId", "options", { configId: "", value: "auto", client: "web" }],
    ["a pick with a configId that is not a string", "options", { configId: 1, value: "auto", client: "web" }],
    ["a pick with an empty value", "options", { configId: "mode", value: "", client: "web" }],
    ["a pick with a value that is not a string", "options", { configId: "fast", value: true, client: "web" }],
    ["a pick with an empty client", "options", { configId: "mode", value: "auto", client: "" }],
    ["a seen with no seq", "seen", { client: "web" }],
    ["a seen with a negative seq", "seen", { seq: -1, client: "web" }],
    ["a seen with a fractional seq", "seen", { seq: 1.5, client: "web" }],
    ["a seen with a seq that is a string", "seen", { seq: "3", client: "web" }],
    ["a seen with a seq above the safe integers", "seen", { seq: 2 ** 53, client: "web" }],
    ["a seen with an extra key", "seen", { seq: 1, client: "web", chat: 1 }],
    ["a seen with no client", "seen", { seq: 1 }],
    ["a seen with an empty client", "seen", { seq: 1, client: "" }],
    ["an inactive mark with no client", "inactive", {}],
    ["an inactive mark with an extra key", "inactive", { client: "web", seq: 1 }],
    ["an inactive mark with an empty client", "inactive", { client: "" }],
    ["an inactive mark that is not an object", "inactive", ["web"]],
  ])("refuses %s with 400 before it reads the chat", async (_case, command, body) => {
    const { server } = await world(await tree());

    const response = await send(server, "POST", `${CHATS}/7/${command}`, body);

    expect(response.status).toBe(400);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "malformed-request" });
  });

  it("names the keys of a message when the body has an extra key", async () => {
    const { server } = await world(await tree());

    const response = await send(server, "POST", `${CHATS}/7/messages`, { text: "Build", client: "web", step: "dev" });

    await expect(failure(response)).resolves.toMatchObject({
      code: "malformed-request",
      message: 'the request body takes the keys "text", "client", and optionally "files"',
    });
  });

  it.each([
    ["no text with files", { client: "web", files: [TEXT_FILE] }, '"text" takes a string'],
    ["a text that is not a string with files", { text: 7, client: "web", files: [TEXT_FILE] }, '"text" takes a string'],
    [
      "a text of whitespace only with an empty list of files",
      { text: " ", client: "web", files: [] },
      '"text" takes a string with at least one character that is not whitespace',
    ],
  ])("names the rule of the text of a message with %s", async (_case, body, message) => {
    const { server } = await world(await tree());

    const response = await send(server, "POST", `${CHATS}/7/messages`, body);

    await expect(failure(response)).resolves.toMatchObject({ code: "malformed-request", message });
  });

  it("stores the files of a message in the folder of the chat, and names them in the user event", async () => {
    const { live, server, root, messages } = await running();
    await logUntil(live, "turn-end");

    const response = await send(server, "POST", `${CHATS}/1/messages`, {
      text: "Read these",
      client: "web",
      files: [IMAGE_FILE, TEXT_FILE],
    });

    expect(response.status).toBe(200);
    const event = (await logOf(live))[2];
    expect(event).toEqual({ kind: "user", text: "Read these", client: "web", files: STORED });
    expect(messages).toEqual([{ text: "Read these", client: "web", files: filesOf(event) }]);
    await expect(storedBytes(chatFolder(root, "ALPHA", "1", 1), filesOf(event))).resolves.toEqual([PNG, TEXT]);
  });

  it("takes a message with files and an empty text", async () => {
    const { live, server } = await running();
    await logUntil(live, "turn-end");

    const response = await send(server, "POST", `${CHATS}/1/messages`, { text: "", client: "web", files: [TEXT_FILE] });

    expect(response.status).toBe(200);
    expect((await logOf(live))[2]).toEqual({ kind: "user", text: "", client: "web", files: [STORED[1]] });
  });

  it("writes no files key in the user event of a message with an empty list of files", async () => {
    const { live, server, messages } = await running();
    await logUntil(live, "turn-end");

    const response = await send(server, "POST", `${CHATS}/1/messages`, { text: "Build", client: "web", files: [] });

    expect(response.status).toBe(200);
    expect((await logOf(live))[2]).toEqual({ kind: "user", text: "Build", client: "web" });
    expect(messages).toEqual([{ text: "Build", client: "web" }]);
  });

  it.each([
    ["a file of a refused kind with 422", PDF_FILE, 422, "attachment-refused"],
    ["a file whose data is not base64 with 400", { ...TEXT_FILE, data: "YQ" }, 400, "malformed-request"],
  ])("refuses %s, and stores nothing and writes no event", async (_case, file, status, code) => {
    const { live, server, root, messages } = await running();
    const before = await logUntil(live, "turn-end");

    const response = await send(server, "POST", `${CHATS}/1/messages`, { text: "Read", client: "web", files: [TEXT_FILE, file] });

    expect(response.status).toBe(status);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code });
    expect(messages).toEqual([]);
    expect(await logOf(live)).toEqual(before);
    expect(await readdir(join(chatFolder(root, "ALPHA", "1", 1), "attachments"))).toEqual([]);
  });

  it("refuses a query on a command with 400", async () => {
    const { server } = await world(await tree());

    const response = await send(server, "POST", `${CHATS}/1/cancel?now=1`, { client: "web" });

    expect(response.status).toBe(400);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "malformed-request" });
  });

  it("takes a message during a turn", async () => {
    const { live, server } = await running({ prompt: forever });
    await until(() => live.chat.seq === 1 && live.chat.state === "working", "the turn runs");

    const response = await send(server, "POST", `${CHATS}/1/messages`, { text: "Use the other parser", client: "web" });

    expect(response.status).toBe(200);
    expect((await logOf(live)).at(-1)).toEqual({ kind: "user", text: "Use the other parser", client: "web" });
  });

  it("sends turn-running, chat-not-running and already-answered with 409, and a missing chat with 404", async () => {
    let prompted = false;
    const { live, server, chats, runner } = await running({
      prompt() {
        prompted = true;
        return forever();
      },
    });
    await until(() => prompted, "the turn runs");
    const idle = await chats.create("ALPHA", "ALPHA-2", INPUT, MESSAGE);
    await idle.append(TURN_END);
    // The end waits for the turn, which ends only at the daemon stop.
    const ended = runner.end(live, { client: "web" }).catch(() => undefined);
    const turnRunning = await send(server, "POST", `${CHATS}/1/messages`, MESSAGE);
    runner.stopStarts();
    await ended;

    const refusals = [
      [turnRunning, "turn-running", 409],
      [await send(server, "POST", `/projects/ALPHA/tasks/ALPHA-2/chats/${idle.chat.chat}/messages`, MESSAGE), "chat-not-running", 409],
      [await send(server, "POST", `${CHATS}/1/permissions/unknown`, { optionId: "allow", client: "web" }), "already-answered", 409],
      [await send(server, "POST", `${CHATS}/7/cancel`, { client: "web" }), "chat-not-found", 404],
    ] as const;

    for (const [response, code, status] of refusals) {
      expect(response.status).toBe(status);
      await expect(failure(response)).resolves.toMatchObject({ code });
    }
  });

  it("answers a pick with the chat, which holds the pick", async () => {
    const { live, server } = await running({ configOptions: [modeOption()] });
    await logUntil(live, "turn-end");

    const response = await send(server, "POST", `${CHATS}/1/options`, { configId: "mode", value: "acceptEdits", client: "web" });

    expect(response.status).toBe(200);
    const { data, diagnostics } = await success<Chat>(response);
    expect(data).toMatchObject({ task: "ALPHA-1", chat: 1, state: "needs-you", options: { mode: "acceptEdits" } });
    expect(diagnostics).toEqual([]);
  });

  it.each([
    ["a hidden value", "mode", "plan", /offers no value "plan" for "mode"/],
    ["a value the session does not offer", "mode", "fast", /offers no value "fast" for "mode"/],
    ["an option named constructor", "constructor", "plan", /offers no value "plan" for "constructor"/],
    ["an option named toString", "toString", "plan", /offers no value "plan" for "toString"/],
    ["an option named __proto__", "__proto__", "plan", /offers no value "plan" for "__proto__"/],
    ["an option named hasOwnProperty", "hasOwnProperty", "plan", /offers no value "plan" for "hasOwnProperty"/],
  ])("refuses %s with option-refused and 422", async (_case, configId, value, message) => {
    const { live, server } = await running({ configOptions: [modeOption()] });
    await logUntil(live, "turn-end");

    const response = await send(server, "POST", `${CHATS}/1/options`, { configId, value, client: "web" });

    expect(response.status).toBe(422);
    const refused = await failure(response);
    expect(refused).toMatchObject({ kind: "daemon", code: "option-refused" });
    expect(refused.message).toMatch(message);
    expect(live.chat.options).toBeUndefined();
  });

  it("refuses a value the agent refuses with option-refused and the message of the agent", async () => {
    const { live, server } = await running({
      configOptions: [modeOption()],
      setConfigOption: () => Promise.reject(new Error("auto needs another model")),
    }, SAVED_MANUAL);
    await logUntil(live, "turn-end");

    const response = await send(server, "POST", `${CHATS}/1/options`, { configId: "mode", value: "auto", client: "web" });

    expect(response.status).toBe(422);
    await expect(failure(response)).resolves.toMatchObject({
      code: "option-refused",
      message: 'the agent of chat 1 of ALPHA-1 refused "auto" for "mode": auto needs another model',
    });
  });

  it("answers a pick with a diagnostic that names the file a write missed", async () => {
    const { live, server, root } = await running({ configOptions: [modeOption()] });
    await logUntil(live, "turn-end");
    await mkdir(join(root, "agent-defaults.json", "inside"), { recursive: true });

    const response = await send(server, "POST", `${CHATS}/1/options`, { configId: "mode", value: "auto", client: "web" });

    expect(response.status).toBe(200);
    const { data, diagnostics } = await success<Chat>(response);
    expect(data.options).toEqual({ mode: "auto" });
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({ code: "option-not-saved", path: join(root, "agent-defaults.json") });
    expect(diagnostics[0]?.message).toMatch(/^the value "auto" of "mode" is not saved as the default of claude: /);
  });

  it("names the rule of seq when it refuses a seen", async () => {
    const { server } = await world(await tree());

    const response = await send(server, "POST", `${CHATS}/7/seen`, { seq: -1, client: "web" });

    await expect(failure(response)).resolves.toMatchObject({ message: '"seq" takes a non-negative integer' });
  });

  it("answers a seen with the chat, which holds it, and publishes one chat event", async () => {
    const { chats, server, events } = await world(await tree());
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await live.append(TURN_END);
    events.length = 0;

    const response = await send(server, "POST", `${CHATS}/1/seen`, { seq: 2, client: "web" });

    expect(response.status).toBe(200);
    const { data, diagnostics } = await success<Chat>(response);
    expect(data).toMatchObject({ task: "ALPHA-1", chat: 1, seq: 2, stateSeq: 2, seen: 2, state: "needs-you" });
    expect(diagnostics).toEqual([]);
    expect((await success<Chat>(await get(server, `${CHATS}/1`))).data.seen).toBe(2);
    expect(events).toEqual([{ kind: "chat", tag: "ALPHA", task: "ALPHA-1", chat: 1, step: INPUT.step, state: "needs-you" }]);
  });

  it("keeps the stored seen for a seq that is not above it, clamps a seq above the log, and publishes only a move", async () => {
    const { chats, server, events } = await world(await tree());
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await live.append(UPDATE);
    await live.append(TURN_END);
    events.length = 0;
    const seen = async (seq: number) =>
      (await success<Chat>(await send(server, "POST", `${CHATS}/1/seen`, { seq, client: "web" }))).data.seen;

    await expect(seen(0)).resolves.toBeUndefined();
    await expect(seen(2)).resolves.toBe(2);
    await expect(seen(1)).resolves.toBe(2);
    await expect(seen(2)).resolves.toBe(2);
    await expect(seen(40)).resolves.toBe(3);
    await expect(seen(41)).resolves.toBe(3);

    expect(events).toHaveLength(2);
  });

  it("answers a seen of a chat that is not there with chat-not-found and 404", async () => {
    const { server } = await world(await tree());

    const response = await send(server, "POST", `${CHATS}/7/seen`, { seq: 1, client: "web" });

    expect(response.status).toBe(404);
    await expect(failure(response)).resolves.toMatchObject({ code: "chat-not-found" });
  });

  it("answers an inactive mark with the chat, which holds it, writes no log entry, and publishes one chat event", async () => {
    const { chats, server, events } = await world(await tree());
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await live.append(TURN_END);
    await live.append(UPDATE);
    events.length = 0;

    const response = await send(server, "POST", `${CHATS}/1/inactive`, { client: "web" });

    expect(response.status).toBe(200);
    const { data, diagnostics } = await success<Chat>(response);
    expect(data).toMatchObject({ task: "ALPHA-1", chat: 1, seq: 3, stateSeq: 2, inactive: 3, state: "needs-you" });
    expect(diagnostics).toEqual([]);
    expect((await success<Chat>(await get(server, `${CHATS}/1`))).data.inactive).toBe(3);
    expect(await logOf(live)).toEqual([{ kind: "user", ...MESSAGE }, TURN_END, UPDATE]);
    expect(events).toEqual([{ kind: "chat", tag: "ALPHA", task: "ALPHA-1", chat: 1, step: INPUT.step, state: "needs-you" }]);
  });

  it("refuses an inactive mark while a turn runs with turn-running and 409", async () => {
    const { chats, server } = await world(await tree());
    await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);

    const response = await send(server, "POST", `${CHATS}/1/inactive`, { client: "web" });

    expect(response.status).toBe(409);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "turn-running" });
  });

  it("answers an inactive mark of a chat that is not there with chat-not-found and 404", async () => {
    const { server } = await world(await tree());

    const response = await send(server, "POST", `${CHATS}/7/inactive`, { client: "web" });

    expect(response.status).toBe(404);
    await expect(failure(response)).resolves.toMatchObject({ code: "chat-not-found" });
  });

  it("closes a permission request for both of two clients that answer it at once", async () => {
    const { live, server } = await running(asking());
    const [permission] = requestsOf(await logUntil(live, "question"));
    const path = `${CHATS}/1/permissions/${permission}`;

    const responses = await Promise.all(["web", "app"].map((client) => send(server, "POST", path, { optionId: "allow", client })));

    expect(responses.map((response) => response.status).sort()).toEqual([200, 409]);
    const winner = responses[0]?.status === 200 ? "web" : "app";
    await expect(failure(responses.find((response) => response.status === 409)!)).resolves.toMatchObject({ code: "already-answered" });
    expect((await logOf(live)).filter((event) => event.kind === "permission-resolved")).toEqual([
      { kind: "permission-resolved", request: permission, outcome: { outcome: "selected", optionId: "allow" }, client: winner },
    ]);
  });
});

const PROJECT_CHATS = "/projects/ALPHA/chats";

const FIRST_MESSAGE = { text: "Plan the release", client: "app" };

/** `projectWorld`, with chat 1 of the project started through the route. */
async function projectChat(script?: Script): Promise<World & { root: string; live: LiveChat<ProjectChat> }> {
  const started = await projectWorld({ script });
  const response = await send(started.server, "POST", PROJECT_CHATS, FIRST_MESSAGE);
  expect(response.status).toBe(200);
  return { ...started, live: await started.chats.getProjectChat("ALPHA", 1) };
}

describe("POST /projects/{project}/chats", () => {
  it("starts a chat with no task and no step, whose agent gets the text as typed", async () => {
    const text = "  Plan the release\n\nThen ship it";
    const { server, chats, processes } = await projectWorld();

    const response = await send(server, "POST", PROJECT_CHATS, { text, client: "app" });

    expect(response.status).toBe(200);
    const { data, diagnostics } = await success<ProjectChatStart>(response);
    expect(data.chat).toMatchObject({ chat: 1, title: "Plan the release", agent: "claude" });
    expect(data.chat).not.toHaveProperty("task");
    expect(data.chat).not.toHaveProperty("step");
    expect(diagnostics).toEqual([]);
    await logUntil(await chats.getProjectChat("ALPHA", 1), "turn-end");
    expect(processes[0]?.prompts.map(promptText)).toEqual([text]);
  });

  it("makes a new chat at each start", async () => {
    const { server } = await projectWorld();

    const first = await success<ProjectChatStart>(await send(server, "POST", PROJECT_CHATS, FIRST_MESSAGE));
    const second = await success<ProjectChatStart>(await send(server, "POST", PROJECT_CHATS, FIRST_MESSAGE));

    expect([first.data.chat.chat, second.data.chat.chat]).toEqual([1, 2]);
  });

  it.each([
    ["the first of two lines", "Plan the release\nThen ship it", "Plan the release"],
    ["the first line with text, after blank lines and whitespace", "\n  \n\t  Plan the release  \nThen ship it", "Plan the release"],
    ["a line that ends with \\r\\n", "Plan the release\r\nThen ship it", "Plan the release"],
    ["a line that ends with \\r", "Plan the release\rThen ship it", "Plan the release"],
    ["a line of more than 200 characters", "a".repeat(250), "a".repeat(200)],
    ["a line with a surrogate pair at characters 200 and 201", `${"a".repeat(199)}😀b`, `${"a".repeat(199)}😀`],
    ["a line of more than 200 surrogate pairs", "😀".repeat(250), "😀".repeat(200)],
  ])("stores as the title %s", async (_case, text, title) => {
    const { server, root } = await projectWorld();

    const response = await send(server, "POST", PROJECT_CHATS, { text, client: "app" });

    expect((await success<ProjectChatStart>(response)).data.chat.title).toBe(title);
    const stored: unknown = JSON.parse(await readFile(join(projectChatFolder(root, "ALPHA", 1), "chat.json"), "utf8"));
    expect(stored).toMatchObject({ title });
  });

  it.each([
    ["a body that is not an object", ["Plan"]],
    ["no body", undefined],
    ["no text", { client: "app" }],
    ["a text that is not a string", { text: 7, client: "app" }],
    ["an empty text", { text: "", client: "app" }],
    ["a text of whitespace only", { text: " \n\t", client: "app" }],
    ["no client", { text: "Plan" }],
    ["a client of 101 characters", { text: "Plan", client: LONG_CLIENT }],
    ["an extra key", { text: "Plan", client: "app", restart: true }],
    ["an agent with an extra key", { text: "Plan", client: "app", agent: "claude", restart: true }],
    ["options and an agent with an extra key", { text: "Plan", client: "app", options: { mode: "auto" }, agent: "claude", restart: true }],
    ["an agent that is not a string", { text: "Plan", client: "app", agent: 5 }],
    ["an agent that is null", { text: "Plan", client: "app", agent: null }],
    ["an empty agent", { text: "Plan", client: "app", agent: "" }],
    ["an agent that Tasma does not know", { text: "Plan", client: "app", agent: "other" }],
    ["an agent that names a property of every object", { text: "Plan", client: "app", agent: "toString" }],
    ["an empty text with an empty list of files", { text: "", client: "app", files: [] }],
    ["a file with no data", { text: "Plan", client: "app", files: [{ name: "notes.txt" }] }],
  ])("refuses %s with 400 before it reads the project", async (_case, body) => {
    const { server } = await projectWorld();

    const response = await send(server, "POST", "/projects/OMEGA/chats", body);

    expect(response.status).toBe(400);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "malformed-request" });
  });

  it.each([
    [
      "an extra key",
      { ...FIRST_MESSAGE, restart: true },
      'the request body takes the keys "text", "client", and optionally "options", "agent" and "files"',
    ],
    ["an agent that Tasma does not know", { ...FIRST_MESSAGE, agent: "other" }, '"agent" takes the name of an agent that Tasma knows'],
  ])("names the rule that %s breaks", async (_case, body, message) => {
    const { server } = await projectWorld();

    const response = await send(server, "POST", PROJECT_CHATS, body);

    await expect(failure(response)).resolves.toMatchObject({ code: "malformed-request", message });
  });

  it.each([
    ["no options", {}],
    ["options", { options: { mode: "auto" } }],
  ])("starts a chat with the agent of the body, with %s", async (_case, extra) => {
    const { server, projectStarts } = await projectWorld({ adapters: [ADAPTER, { ...ADAPTER, agent: "codex" }] });

    const response = await send(server, "POST", PROJECT_CHATS, { ...FIRST_MESSAGE, ...extra, agent: "codex" });

    expect(response.status).toBe(200);
    expect((await success<ProjectChatStart>(response)).data.chat).toMatchObject({ chat: 1, agent: "codex" });
    expect(projectStarts).toEqual([{ ...FIRST_MESSAGE, ...extra, agent: "codex" }]);
  });

  it("starts a chat with no agent in the start when the body has none", async () => {
    const { server, projectStarts } = await projectWorld();

    await send(server, "POST", PROJECT_CHATS, FIRST_MESSAGE);

    expect(projectStarts[0]).not.toHaveProperty("agent");
  });

  it("refuses an agent that the daemon does not offer with agent-not-supported and 409, and creates no chat", async () => {
    const { server, chats } = await projectWorld();

    const response = await send(server, "POST", PROJECT_CHATS, { ...FIRST_MESSAGE, agent: "codex" });

    expect(response.status).toBe(409);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "agent-not-supported" });
    await expect(chats.getProjectChat("ALPHA", 1)).rejects.toMatchObject({ code: "chat-not-found" });
  });

  it("starts a chat with options, whose agent gets them before the first prompt", async () => {
    const script = { configOptions: [modeOption()] };
    const { server, chats, processes, projectStarts } = await projectWorld({ script });
    const options = { mode: "acceptEdits" };

    const response = await send(server, "POST", PROJECT_CHATS, { ...FIRST_MESSAGE, options });

    expect(response.status).toBe(200);
    expect((await success<ProjectChatStart>(response)).data.chat).toMatchObject({ chat: 1, title: "Plan the release" });
    expect(projectStarts).toEqual([{ ...FIRST_MESSAGE, options }]);
    await logUntil(await chats.getProjectChat("ALPHA", 1), "turn-end");
    expect(processes[0]?.configSets).toEqual([expect.objectContaining({ configId: "mode", value: "acceptEdits" })]);
  });

  it("starts a chat with empty options as a start with no options", async () => {
    const { server, projectStarts } = await projectWorld();

    const response = await send(server, "POST", PROJECT_CHATS, { ...FIRST_MESSAGE, options: {} });

    expect(response.status).toBe(200);
    expect(projectStarts).toEqual([FIRST_MESSAGE]);
    expect(projectStarts[0]).not.toHaveProperty("options");
  });

  it("takes options of 16 entries", async () => {
    const { server, chats, projectStarts, errors } = await projectWorld();
    const options = Object.fromEntries(Array.from({ length: 16 }, (_, index) => [`option-${String(index)}`, "on"]));

    const response = await send(server, "POST", PROJECT_CHATS, { ...FIRST_MESSAGE, options });

    expect(response.status).toBe(200);
    expect(projectStarts).toEqual([{ ...FIRST_MESSAGE, options }]);
    await logUntil(await chats.getProjectChat("ALPHA", 1), "turn-end");
    // The session of the fake agent offers no option.
    expect(errors).toHaveLength(16);
  });

  it.each([
    ["options that are a string", "auto"],
    ["options that are an array", [["mode", "auto"]]],
    ["options that are null", null],
    ["options of 17 entries", Object.fromEntries(Array.from({ length: 17 }, (_, index) => [`option-${String(index)}`, "on"]))],
    ["an option with an empty id", { "": "auto" }],
    ["a value that is not a string", { mode: 1 }],
    ["an empty value", { mode: "" }],
  ])("refuses %s with 400, and creates no chat", async (_case, options) => {
    const { server, chats, projectStarts } = await projectWorld();

    const response = await send(server, "POST", PROJECT_CHATS, { ...FIRST_MESSAGE, options });

    expect(response.status).toBe(400);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "malformed-request" });
    expect(projectStarts).toEqual([]);
    await expect(chats.getProjectChat("ALPHA", 1)).rejects.toMatchObject({ code: "chat-not-found" });
  });

  it("refuses options with an extra key with 400", async () => {
    const { server, projectStarts } = await projectWorld();

    const response = await send(server, "POST", PROJECT_CHATS, { ...FIRST_MESSAGE, options: { mode: "auto" }, restart: true });

    expect(response.status).toBe(400);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "malformed-request" });
    expect(projectStarts).toEqual([]);
  });

  it("refuses a hidden value with option-refused and 422, and creates no chat", async () => {
    const { server, chats } = await projectWorld();

    const response = await send(server, "POST", PROJECT_CHATS, { ...FIRST_MESSAGE, options: { mode: "plan" } });

    expect(response.status).toBe(422);
    await expect(failure(response)).resolves.toMatchObject({
      kind: "daemon",
      code: "option-refused",
      message: 'the agent claude offers no value "plan" for "mode"',
    });
    await expect(chats.getProjectChat("ALPHA", 1)).rejects.toMatchObject({ code: "chat-not-found" });
  });

  it("starts a chat with files and no text, stores the files, and takes the name of its first file as its title", async () => {
    const { server, chats, projectStarts, root } = await projectWorld();

    const response = await send(server, "POST", PROJECT_CHATS, { text: "", client: "app", files: [TEXT_FILE, IMAGE_FILE] });

    expect(response.status).toBe(200);
    expect((await success<ProjectChatStart>(response)).data.chat).toMatchObject({ chat: 1, title: "notes.txt" });
    expect(projectStarts).toEqual([{
      text: "",
      client: "app",
      files: [
        { name: "notes.txt", bytes: TEXT, kind: { kind: "text", mediaType: "text/plain" } },
        { name: "chart.png", bytes: PNG, kind: { kind: "image", mediaType: "image/png" } },
      ],
    }]);
    const [first] = await logOf(await chats.getProjectChat("ALPHA", 1));
    expect(first).toEqual({ kind: "user", text: "", client: "app", files: [STORED[1], STORED[0]] });
    await expect(storedBytes(projectChatFolder(root, "ALPHA", 1), filesOf(first))).resolves.toEqual([TEXT, PNG]);
  });

  it("refuses a file of a refused kind with attachment-refused and 422, and creates no chat", async () => {
    const { server, chats, projectStarts } = await projectWorld();

    const response = await send(server, "POST", PROJECT_CHATS, { ...FIRST_MESSAGE, files: [TEXT_FILE, PDF_FILE] });

    expect(response.status).toBe(422);
    await expect(failure(response)).resolves.toMatchObject({
      kind: "daemon",
      code: "attachment-refused",
      message: "file 2 (report.pdf) is not an image (PNG, JPEG, GIF or WebP) or a UTF-8 text file",
    });
    expect(projectStarts).toEqual([]);
    await expect(chats.getProjectChat("ALPHA", 1)).rejects.toMatchObject({ code: "chat-not-found" });
  });

  it("refuses a query with 400", async () => {
    const { server } = await projectWorld();

    const response = await send(server, "POST", `${PROJECT_CHATS}?now=1`, FIRST_MESSAGE);

    expect(response.status).toBe(400);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "malformed-request" });
  });

  it("refuses a project with no folder with 409", async () => {
    const { server } = await world(await tree());

    const response = await send(server, "POST", PROJECT_CHATS, FIRST_MESSAGE);

    expect(response.status).toBe(409);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "project-has-no-folder" });
  });

  it("refuses an agent that Tasma cannot run with 409, before it checks the folder", async () => {
    const { server } = await world(await tree(), { adapters: [] });

    const response = await send(server, "POST", PROJECT_CHATS, FIRST_MESSAGE);

    expect(response.status).toBe(409);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "agent-not-supported" });
  });

  it.each(["BETA", "alpha"])("refuses the tag %s with project-not-found and 404", async (tag) => {
    const { server } = await projectWorld();

    const response = await send(server, "POST", `/projects/${tag}/chats`, FIRST_MESSAGE);

    expect(response.status).toBe(404);
    await expect(failure(response)).resolves.toMatchObject({ code: "project-not-found" });
  });

  it("answers a launch that fails with the chat, whose log holds the failure", async () => {
    const adapter: AgentAdapter = { ...ADAPTER, launch: () => ({ failed: "No agent here" }) };
    const { server, chats } = await projectWorld({ adapters: [adapter] });

    const response = await send(server, "POST", PROJECT_CHATS, FIRST_MESSAGE);

    expect(response.status).toBe(200);
    expect((await success<ProjectChatStart>(response)).data.chat).toMatchObject({ chat: 1 });
    expect(await logOf(await chats.getProjectChat("ALPHA", 1))).toEqual([
      { kind: "user", ...FIRST_MESSAGE },
      { kind: "failed", reason: "No agent here" },
    ]);
  });
});

describe("the per-chat routes of a project chat", () => {
  const PROJECT_CHAT = `${PROJECT_CHATS}/1`;

  it("reads the chat, with the findings of its log", async () => {
    const { server, live, root } = await projectChat();
    await logUntil(live, "turn-end");
    await appendFile(join(projectChatFolder(root, "ALPHA", 1), "events.jsonl"), "not an entry\n");
    const { server: restarted } = await world(root);

    const fresh = await success<ProjectChat>(await get(restarted, PROJECT_CHAT));

    expect(fresh.data).toMatchObject({ chat: 1, title: FIRST_MESSAGE.text, state: "needs-you" });
    expect(fresh.data).not.toHaveProperty("task");
    expect(fresh.diagnostics).toMatchObject([{ code: "chat-file-unreadable" }]);
    expect((await success<ProjectChat>(await get(server, PROJECT_CHAT))).data).toEqual(live.chat);
  });

  it("reads the log after a cursor, and ends a long-poll at a new entry", async () => {
    const { server, live } = await projectChat();
    await logUntil(live, "turn-end");
    const all = await live.read(0);

    await expect(readLog(server, 0, `${PROJECT_CHAT}/events`)).resolves.toEqual({ cursor: 2, entries: all });

    const held = readLog(server, 2, `${PROJECT_CHAT}/events`);
    expect(await stillPending(held)).toBe(true);
    const entry = await live.append(UPDATE);
    await expect(held).resolves.toEqual({ cursor: 3, entries: [entry] });
  });

  it("releases a held read with the old tag at a rename, and holds a read with the new tag until an append", async () => {
    const { server, live } = await projectChat();
    await logUntil(live, "turn-end");
    const old = get(server, `${PROJECT_CHAT}/events?after=2`);

    expect(await stillPending(old)).toBe(true);
    expect((await send(server, "POST", "/projects/ALPHA/rename", { tag: "BETA" })).status).toBe(200);

    const response = await old;
    expect(response.status).toBe(404);
    await expect(failure(response)).resolves.toMatchObject({ code: "project-not-found" });

    const renamed = readLog(server, 2, "/projects/BETA/chats/1/events");
    expect(await stillPending(renamed)).toBe(true);
    const entry = await live.append(UPDATE);
    await expect(renamed).resolves.toEqual({ cursor: 3, entries: [entry] });
  });

  it("answers a message with the chat, which is then working", async () => {
    const { server, live, processes } = await projectChat();
    await logUntil(live, "turn-end");

    const response = await send(server, "POST", `${PROJECT_CHAT}/messages`, { text: "Now the printer", client: "web" });

    expect(response.status).toBe(200);
    const { data, diagnostics } = await success<ProjectChat>(response);
    expect(data).toMatchObject({ chat: 1, title: FIRST_MESSAGE.text, state: "working", seq: 3 });
    expect(diagnostics).toEqual([]);
    expect((await logOf(live))[2]).toEqual({ kind: "user", text: "Now the printer", client: "web" });
    await until(() => processes[0]?.prompts.length === 2, "the agent got the message");
  });

  it("stores the files of a message in the folder of the chat, and names them in the user event", async () => {
    const { server, live, root, messages } = await projectChat();
    await logUntil(live, "turn-end");

    const response = await send(server, "POST", `${PROJECT_CHAT}/messages`, {
      text: "Read these",
      client: "web",
      files: [IMAGE_FILE, TEXT_FILE],
    });

    expect(response.status).toBe(200);
    const event = (await logOf(live))[2];
    expect(event).toEqual({ kind: "user", text: "Read these", client: "web", files: STORED });
    expect(messages).toEqual([{ text: "Read these", client: "web", files: filesOf(event) }]);
    await expect(storedBytes(projectChatFolder(root, "ALPHA", 1), filesOf(event))).resolves.toEqual([PNG, TEXT]);
  });

  it("answers a permission answer, a question answer and a cancel with the chat", async () => {
    const { server, live } = await projectChat(asking());
    const [permission, question] = requestsOf(await logUntil(live, "question"));

    const answered = await send(server, "POST", `${PROJECT_CHAT}/permissions/${permission}`, { optionId: "allow", client: "web" });
    expect(answered.status).toBe(200);
    expect((await success<ProjectChat>(answered)).data).toMatchObject({ chat: 1, title: FIRST_MESSAGE.text, state: "needs-you" });

    const replied = await send(server, "POST", `${PROJECT_CHAT}/questions/${question}`, {
      action: "accept",
      content: { parser: "peg" },
      client: "web",
    });
    expect(replied.status).toBe(200);
    expect((await success<ProjectChat>(replied)).data).toMatchObject({ chat: 1, title: FIRST_MESSAGE.text, state: "working" });

    const cancelled = await send(server, "POST", `${PROJECT_CHAT}/cancel`, { client: "app" });
    expect(cancelled.status).toBe(200);
    expect((await success<ProjectChat>(cancelled)).data).toMatchObject({ chat: 1, title: FIRST_MESSAGE.text });
    expect((await logUntil(live, "turn-end")).slice(-3)).toEqual([
      { kind: "permission-resolved", request: permission, outcome: { outcome: "selected", optionId: "allow" }, client: "web" },
      { kind: "question-resolved", request: question, answer: { action: "accept", content: { parser: "peg" } }, client: "web" },
      { kind: "turn-end", stopReason: "cancelled" },
    ]);
  });

  it("answers a pick with the chat, which holds the pick", async () => {
    const { server, live } = await projectChat({ configOptions: [modeOption()] });
    await logUntil(live, "turn-end");

    const response = await send(server, "POST", `${PROJECT_CHAT}/options`, { configId: "mode", value: "acceptEdits", client: "web" });

    expect(response.status).toBe(200);
    const { data } = await success<ProjectChat>(response);
    expect(data).toMatchObject({ chat: 1, title: FIRST_MESSAGE.text, options: { mode: "acceptEdits" } });
  });

  it("answers a seen with the chat, which holds it", async () => {
    const { server, live } = await projectChat();
    await logUntil(live, "turn-end");

    const response = await send(server, "POST", `${PROJECT_CHAT}/seen`, { seq: 2, client: "web" });

    expect(response.status).toBe(200);
    expect((await success<ProjectChat>(response)).data).toMatchObject({ chat: 1, title: FIRST_MESSAGE.text, seen: 2 });
    expect((await success<ProjectChat>(await get(server, PROJECT_CHAT))).data.seen).toBe(2);
  });

  it("answers an inactive mark with the chat, which holds it, and refuses it with 409 while a turn runs", async () => {
    let finish: ((result: PromptResponse) => void) | undefined;
    const { server, live } = await projectChat({ prompt: () => new Promise((resolve) => (finish = resolve)) });
    await until(() => finish !== undefined, "the turn runs");

    const refused = await send(server, "POST", `${PROJECT_CHAT}/inactive`, { client: "web" });
    finish!({ stopReason: "end_turn" });
    await logUntil(live, "turn-end");
    const response = await send(server, "POST", `${PROJECT_CHAT}/inactive`, { client: "web" });

    expect(refused.status).toBe(409);
    await expect(failure(refused)).resolves.toMatchObject({
      code: "turn-running",
      message: "chat 1 of project ALPHA has a working agent or a waiting request",
    });
    expect(response.status).toBe(200);
    const { data } = await success<ProjectChat>(response);
    expect(data).toMatchObject({ chat: 1, title: FIRST_MESSAGE.text, inactive: 2 });
    expect((await success<ProjectChat>(await get(server, PROJECT_CHAT))).data.inactive).toBe(2);
    expect(await logOf(live)).toEqual([{ kind: "user", ...FIRST_MESSAGE }, { kind: "turn-end", stopReason: "end_turn" }]);
  });

  it("names the project chat in a refusal of the runner", async () => {
    const { server, live, runner } = await projectChat();
    await logUntil(live, "turn-end");
    runner.stopStarts();

    const response = await send(server, "POST", `${PROJECT_CHAT}/messages`, MESSAGE);

    expect(response.status).toBe(409);
    await expect(failure(response)).resolves.toMatchObject({
      code: "chat-not-running",
      message: "chat 1 of project ALPHA cannot run: the daemon is stopping",
    });
  });

  it.each([
    ["an unknown project", "/projects/OMEGA/chats/1", "project-not-found"],
    ["an unknown project and a malformed chat number", "/projects/OMEGA/chats/x/events", "project-not-found"],
    ["a missing chat", `${PROJECT_CHATS}/7`, "chat-not-found"],
    ["a missing chat in a read of its log", `${PROJECT_CHATS}/7/events`, "chat-not-found"],
    ["chat 0", `${PROJECT_CHATS}/0`, "chat-not-found"],
    ["a chat number with a leading zero", `${PROJECT_CHATS}/01`, "chat-not-found"],
    ["a chat number that is a word", `${PROJECT_CHATS}/x`, "chat-not-found"],
  ])("gives 404 for a read of %s", async (_case, path, code) => {
    const { server } = await projectChat();

    const response = await get(server, path);

    expect(response.status).toBe(404);
    await expect(failure(response)).resolves.toMatchObject({ code });
  });

  it.each([
    ["an unknown project", "/projects/OMEGA/chats/1/cancel", "project-not-found"],
    ["a missing chat", `${PROJECT_CHATS}/7/cancel`, "chat-not-found"],
    ["a malformed chat number", `${PROJECT_CHATS}/x/cancel`, "chat-not-found"],
    ["a missing chat, by an inactive mark", `${PROJECT_CHATS}/7/inactive`, "chat-not-found"],
  ])("gives 404 for a command on %s", async (_case, path, code) => {
    const { server } = await projectChat();

    const response = await send(server, "POST", path, { client: "web" });

    expect(response.status).toBe(404);
    await expect(failure(response)).resolves.toMatchObject({ code });
  });

  it("refuses a bad body with 400 before it reads the chat", async () => {
    const { server } = await projectChat();

    const response = await send(server, "POST", `${PROJECT_CHATS}/7/messages`, { text: "Build" });

    expect(response.status).toBe(400);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "malformed-request" });
  });

  it("keeps a project chat and a task chat with the same number apart", async () => {
    const { server, live, runner } = await projectChat();
    await logUntil(live, "turn-end");
    const taskChat = await runner.start({ tag: "ALPHA", task: "ALPHA-1", step: "dev:build", agent: "claude", ...MESSAGE });
    await logUntil(taskChat, "turn-end");
    const before = await logOf(taskChat);

    const response = await send(server, "POST", `${PROJECT_CHAT}/messages`, { text: "Only the project chat", client: "web" });

    expect(response.status).toBe(200);
    expect(taskChat.chat.chat).toBe(live.chat.chat);
    expect((await logOf(live)).at(2)).toEqual({ kind: "user", text: "Only the project chat", client: "web" });
    expect(await logOf(taskChat)).toEqual(before);
    expect(entriesOf(await readLog(server, 0, `${CHATS}/1/events`)).map((entry) => entry.event)).toEqual(before);
  });
});

describe("POST /projects/{project}/chats/{chat}/title", () => {
  const TITLE = `${PROJECT_CHATS}/1/title`;

  it("answers the chat with the trimmed title, which a read and the list of all chats give too", async () => {
    const { server, live } = await projectChat();
    await logUntil(live, "turn-end");

    const response = await send(server, "POST", TITLE, { title: " \n Release checklist\r\n", client: "web" });

    expect(response.status).toBe(200);
    const { data, diagnostics } = await success<ProjectChat>(response);
    expect(data).toEqual({ ...live.chat, title: "Release checklist" });
    expect(data).not.toHaveProperty("named");
    expect(diagnostics).toEqual([]);
    expect((await success<ProjectChat>(await get(server, `${PROJECT_CHATS}/1`))).data).toEqual(data);
    const listed = await success<ChatListPage>(await get(server, "/chats?q=checklist"));
    expect(listed.data.items).toMatchObject([{ tag: "ALPHA", chat: 1, title: "Release checklist" }]);
  });

  it("renames the chat while a turn runs, and the turn continues", async () => {
    let finish: ((result: PromptResponse) => void) | undefined;
    const { server, live } = await projectChat({ prompt: () => new Promise((resolve) => (finish = resolve)) });
    await until(() => finish !== undefined, "the turn runs");

    const response = await send(server, "POST", TITLE, { title: "Release checklist", client: "web" });

    expect(response.status).toBe(200);
    expect((await success<ProjectChat>(response)).data).toMatchObject({ title: "Release checklist", state: "working" });
    finish!({ stopReason: "end_turn" });
    await logUntil(live, "turn-end");
    expect(await logOf(live)).toEqual([{ kind: "user", ...FIRST_MESSAGE }, { kind: "turn-end", stopReason: "end_turn" }]);
  });

  it("takes a title of 200 code points outside the Basic Multilingual Plane", async () => {
    const { server } = await projectChat();
    const title = "😀".repeat(200);

    const response = await send(server, "POST", TITLE, { title, client: "web" });

    expect(response.status).toBe(200);
    expect((await success<ProjectChat>(response)).data.title).toBe(title);
  });

  it.each([
    ["a title that is no string", { title: 7, client: "web" }, '"title" takes a string'],
    ["an empty title", { title: "", client: "web" }, '"title" takes at least one character that is not whitespace'],
    ["a title of whitespace", { title: " \n\t", client: "web" }, '"title" takes at least one character that is not whitespace'],
    ["a line feed in the title", { title: "Release\nchecklist", client: "web" }, '"title" takes no line break'],
    ["a carriage return in the title", { title: "Release\rchecklist", client: "web" }, '"title" takes no line break'],
    ["201 code points", { title: "😀".repeat(201), client: "web" }, '"title" takes at most 200 characters'],
    ["no title", { client: "web" }, 'the request body takes exactly the keys "title", "client"'],
    ["no client", { title: "Release" }, 'the request body takes exactly the keys "title", "client"'],
    ["an unknown key", { title: "Release", client: "web", named: true }, 'the request body takes exactly the keys "title", "client"'],
    ["a client that is too long", { title: "Release", client: LONG_CLIENT }, '"client" takes a string of 1 to 100 characters'],
  ])("refuses %s with 400 and keeps the title", async (_case, body, message) => {
    const { server, live } = await projectChat();

    const response = await send(server, "POST", TITLE, body);

    expect(response.status).toBe(400);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "malformed-request", message });
    expect(live.chat.title).toBe(FIRST_MESSAGE.text);
  });

  it("refuses a query with 400", async () => {
    const { server } = await projectChat();

    const response = await send(server, "POST", `${TITLE}?now=1`, { title: "Release", client: "web" });

    expect(response.status).toBe(400);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "malformed-request" });
  });

  it.each([
    ["an unknown project", "/projects/OMEGA/chats/1/title", "project-not-found"],
    ["a missing chat", `${PROJECT_CHATS}/7/title`, "chat-not-found"],
  ])("gives 404 for %s", async (_case, path, code) => {
    const { server } = await projectChat();

    const response = await send(server, "POST", path, { title: "Release", client: "web" });

    expect(response.status).toBe(404);
    await expect(failure(response)).resolves.toMatchObject({ code });
  });
});
