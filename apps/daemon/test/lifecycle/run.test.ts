import { once } from "node:events";
import { existsSync } from "node:fs";
import { chmod, readFile, writeFile } from "node:fs/promises";
import { Agent, request as httpRequest } from "node:http";
import type { IncomingHttpHeaders } from "node:http";
import { connect, Server as NetServer } from "node:net";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { writeAttachment } from "@tasma/engine";
import type {
  AgentOptions,
  Chat,
  ChatEntry,
  ChatEvent,
  ChatStart,
  DaemonRecord,
  EventsReply,
  FeedEvent,
  SetupStatus,
  SkillInstall,
} from "@tasma/protocol";
import type { AgentEnv } from "../../src/agents/adapter.js";
import { limitReason } from "../../src/chats/agent-limits.js";
import { CONTINUE_TEXT } from "../../src/chats/limit-continue.js";
import { probeDaemon } from "../../src/lifecycle/probe.js";
import { readRecord, recordPath } from "../../src/lifecycle/record.js";
import { holdsTree, runDaemon, startDaemon } from "../../src/lifecycle/run.js";
import type { DaemonIo, Start } from "../../src/lifecycle/run.js";
import {
  alive,
  bearer,
  chatFolder,
  failure,
  fakeDaemonPort,
  foreignPort,
  freePort,
  get,
  head,
  logFile,
  onWorkflow,
  OTHER_UID,
  plant,
  plantChat,
  plantSteps,
  plantWorkflow,
  projectConfig,
  projectDir,
  projectsRoot,
  seedRecord,
  send,
  stalledPort,
  startTestServer,
  success,
  target,
  taskFile,
  taskText,
  TIMESTAMP,
  until,
  untilPid,
  userConfig,
} from "../helpers.js";
import type { TestServer } from "../helpers.js";

type Serving = Extract<Start, { started: true }>;

/** The shape of the token a start writes: 32 random bytes as hex. */
const TOKEN = /^[0-9a-f]{64}$/;

/** The token the record of the running daemon holds. */
async function tokenOf(root: string): Promise<string> {
  const token = (await readRecord(root))?.token;
  if (token === undefined) throw new Error("the record holds no token");

  return token;
}

/** The record a start in this process writes for a port, with a token of the shape every start makes. */
function ownRecord(port: number): DaemonRecord {
  return { port, pid: process.pid, token: expect.stringMatching(TOKEN) as string };
}

/** The events a daemon installs a handler on, so a test counts what stands on them. */
const HANDLED = ["SIGINT", "SIGTERM", "SIGHUP", "uncaughtException", "unhandledRejection"];

/** A handler as a test calls it: the process types each event's own arguments. */
type Handler = (...args: unknown[]) => void;

/**
 * What stands on one event. Read through the emitter, which takes a name of any
 * shape: the process types `listeners` for its signals alone.
 */
function installedOn(event: string): Handler[] {
  return (process as NodeJS.EventEmitter).listeners(event) as Handler[];
}

function installed(): Handler[] {
  return HANDLED.flatMap(installedOn);
}

type Reply = { headers: IncomingHttpHeaders; body: string };

/**
 * One read through an agent, so a test controls which connection carries it.
 * `sent` resolves when the request has left the client.
 */
function call(agent: Agent, url: string, token: string, path: string): Promise<Reply> & { sent: Promise<void> } {
  let markSent!: () => void;
  const sent = new Promise<void>((resolve) => (markSent = resolve));
  const reply = new Promise<Reply>((resolve, reject) => {
    const outgoing = httpRequest(`${url}${path}`, { agent, headers: bearer(token) }, (response) => {
      let body = "";
      response.setEncoding("utf8");
      response.on("data", (chunk: string) => (body += chunk));
      response.on("end", () => resolve({ headers: response.headers, body }));
    });
    outgoing.on("error", reject);
    outgoing.on("finish", markSent);
    outgoing.end();
  });

  return Object.assign(reply, { sent });
}

/** The streams the daemon wrote to, collected as a test can assert on them. */
function capture(): { io: DaemonIo; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];

  return {
    io: { stdout: { write: (text: string) => out.push(text) }, stderr: { write: (text: string) => err.push(text) } },
    out,
    err,
  };
}

/** A real daemon over a temp tree, stopped when the test ends. */
async function daemonOn(
  root: string,
  options: { port?: number; drainMs?: number; env?: AgentEnv; continueTickMs?: number } = {},
): Promise<Serving> {
  const start = await startDaemon({ ...options, port: options.port ?? 0, root });
  if (!start.started) throw new Error(start.message);
  onTestFinished(() => start.stop());

  return start;
}

function portOf(url: string): number {
  return Number(new URL(url).port);
}

/** The arm a start that did not start carries. */
function refusal(start: Start): { code: number; message: string } {
  if (start.started) throw new Error(`the daemon started at ${start.url}`);

  return start;
}

/**
 * The one start of two that serves, with the other asserted to have stood down
 * to it. Which of the two wins is the race the test is about.
 */
function onlyServing(starts: Start[]): Serving {
  const serving = starts.find((start): start is Serving => start.started);
  const stood = starts.find((start) => !start.started);

  if (serving === undefined || stood === undefined) throw new Error("both starts came to the same end");
  onTestFinished(() => serving.stop());

  expect(refusal(stood).code).toBe(0);
  expect(refusal(stood).message).toContain(serving.url);

  return serving;
}

/** The address a running daemon reported, from the one line it wrote. */
function reportedPort(line: string): number {
  const found = /at http:\/\/127\.0\.0\.1:(\d+)\n$/.exec(line);
  if (found === null) throw new Error(`no address in ${JSON.stringify(line)}`);

  return Number(found[1]);
}

/** A daemon under `runDaemon`, held at the point where it has reported its address. */
async function running(root: string, argv: string[] = ["--port", "0"]): Promise<{
  code: Promise<number>;
  port: number;
  out: string[];
  err: string[];
}> {
  const { out, err, io } = capture();
  const code = runDaemon(argv, io, {}, root);
  // A test that fails before it signals would otherwise leave the daemon holding
  // the worker open and its fault handlers standing over every later test.
  onTestFinished(async () => {
    process.emit("SIGINT");
    await code;
  });
  await until(() => out.length > 0, "the daemon reported the address it bound");

  return { code, port: reportedPort(out.join("")), out, err };
}

describe("starting a daemon", () => {
  it("serves on the port it bound, and records where it listens", async () => {
    const root = await projectsRoot("ONE");
    const start = await daemonOn(root);
    const port = portOf(start.url);

    expect(await probeDaemon(port)).toBe("mine");
    expect(await readRecord(root)).toEqual(ownRecord(port));
    // The tree-level routes stand in the array too, and they are the one group
    // built over the root rather than over the host.
    const response = await fetch(`${start.url}/workflows`, { headers: bearer(await tokenOf(root)) });
    await expect(response.json()).resolves.toMatchObject({ ok: true, data: [] });
  });

  it("serves the schedules of the tree", async () => {
    const root = await projectsRoot("ONE");
    const entry = { id: 1, name: "Watch", prompt: "check the sails", days: ["sun"], times: ["00:00"], enabled: true };
    await plant(join(projectDir(root, "ONE"), "schedules.yml"), JSON.stringify({ schedules: [entry] }));
    const start = await daemonOn(root);

    const response = await fetch(`${start.url}/schedules`, { headers: bearer(await tokenOf(root)) });

    await expect(success(response)).resolves.toEqual({
      data: [{ tag: "ONE", ...entry, next: expect.any(String) as string }],
      diagnostics: [],
    });
  });

  it("serves a feed that the host, the workflow routes and the configuration route publish to", async () => {
    const root = await projectsRoot();
    const file = join(root, "docs", "one.md");
    await plant(file, "Do one.\n");
    const start = await daemonOn(root);
    const server: TestServer = { url: start.url, token: await tokenOf(root), close: start.stop };
    const read = async (path: string) => (await success<EventsReply>(await get(server, path))).data;
    const { cursor } = await read("/events");

    const writes: [string, string, unknown][] = [
      ["POST", "/projects", { path: await target(), tag: "BETA" }],
      ["POST", "/projects/BETA/tasks", { title: "New" }],
      ["POST", "/workflows", { name: "flow-a", steps: [{ name: "one", owner: "agent", file }] }],
      ["PATCH", "/config", { priorities: ["urgent", "later"] }],
    ];
    for (const [method, path, body] of writes) expect((await send(server, method, path, body)).status).toBe(200);

    // The tree watch can send a second event for each write, between them.
    const expected: FeedEvent[] = [
      { kind: "project", tag: "BETA", change: "created" },
      { kind: "task", tag: "BETA", id: "BETA-1", change: "created" },
      { kind: "workflow", name: "flow-a", change: "created" },
      { kind: "config" },
    ];
    const reply = await read(`/events?after=${cursor}`);
    const found: FeedEvent[] = [];
    for (const event of "events" in reply ? reply.events : []) {
      if (isDeepStrictEqual(event, expected[found.length])) found.push(event);
    }
    expect(found).toEqual(expected);
  });

  it("ends a held read of the feed with a config event for a hand edit of the root config.yml", { timeout: 10_000, retry: 3 }, async () => {
    const root = await projectsRoot();
    const start = await daemonOn(root);
    const server: TestServer = { url: start.url, token: await tokenOf(root), close: start.stop };
    const read = async (path: string) => (await success<EventsReply>(await get(server, path))).data;
    const { cursor } = await read("/events");
    const held = read(`/events?after=${cursor}`);

    await writeFile(userConfig(root), "priorities: [urgent, later]\n");

    await expect(held).resolves.toMatchObject({ events: [{ kind: "config" }] });
  });

  it("finds the daemon already serving this tree and binds nothing", async () => {
    const root = await projectsRoot();
    const first = await daemonOn(root);

    const second = refusal(await startDaemon({ port: 0, root }));

    expect(second.code).toBe(0);
    expect(second.message).toContain(first.url);
  });

  it("ends at the probe whatever port was asked for", async () => {
    const root = await projectsRoot();
    await daemonOn(root);

    // A port this process could never bind, so a start that reached the bind fails here.
    const second = refusal(await startDaemon({ port: 1, root }));

    expect(second.code).toBe(0);
  });

  it("overwrites a record whose port answers nothing", async () => {
    const root = await projectsRoot();
    await seedRecord(root, { port: await freePort(), pid: 4242 });

    const start = await daemonOn(root);

    expect(await readRecord(root)).toEqual(ownRecord(portOf(start.url)));
  });

  it("overwrites a record naming the very port it binds", async () => {
    const root = await projectsRoot();
    // What an ungraceful death leaves on the default port: the record names the
    // port the next start binds, so a probe of it would be answered by that
    // start itself.
    const port = await freePort();
    await seedRecord(root, { port, pid: 4242 });

    const start = await daemonOn(root, { port });

    expect(portOf(start.url)).toBe(port);
    expect(await readRecord(root)).toEqual(ownRecord(port));
  });

  it("lets one of two starts racing for the same tree serve it", async () => {
    const root = await projectsRoot();

    const starts = await Promise.all([startDaemon({ port: 0, root }), startDaemon({ port: 0, root })]);

    expect(await readRecord(root)).toEqual(ownRecord(portOf(onlyServing(starts).url)));
  });

  it("lets one of two starts racing to clear a record left behind serve the tree", async () => {
    const root = await projectsRoot();
    await seedRecord(root, { port: await freePort(), pid: 4242 });

    const starts = await Promise.all([startDaemon({ port: 0, root }), startDaemon({ port: 0, root })]);

    expect(await readRecord(root)).toEqual(ownRecord(portOf(onlyServing(starts).url)));
  });

  it("refuses a port another process holds", async () => {
    const port = await foreignPort('"hello"');

    const start = refusal(await startDaemon({ port, root: await projectsRoot() }));

    expect(start.code).toBe(1);
    expect(start.message).toContain(String(port));
  });

  it("stands down where the process holding the port is a daemon", async () => {
    const other = await startTestServer([]);

    const start = refusal(await startDaemon({ port: portOf(other.url), root: await projectsRoot() }));

    expect(start.code).toBe(0);
    expect(start.message).toContain(other.url);
  });

  it("reports a port that cannot be bound at all", async () => {
    const start = refusal(await startDaemon({ port: 70_000, root: await projectsRoot() }));

    expect(start.code).toBe(1);
    expect(start.message).toContain("70000");
  });

  it("reports a record it cannot write, and serves nothing", async () => {
    const root = join(await projectsRoot(), "file", "tree");

    const start = refusal(await startDaemon({ port: 0, root }));

    expect(start.code).toBe(1);
    expect(start.message).toContain(recordPath(root));
  });

  it("replaces a record whose port gives a daemon of another OS user", async () => {
    const root = await projectsRoot();
    await seedRecord(root, { port: await fakeDaemonPort({ uid: OTHER_UID }), pid: 4242 });

    const start = await daemonOn(root);

    expect(await readRecord(root)).toEqual(ownRecord(portOf(start.url)));
  });

  it("stops where the port of the record does not reply within 1 second, and leaves the record as it is", async () => {
    const root = await projectsRoot();
    const record = { port: await stalledPort(), pid: 4242 };
    await seedRecord(root, record);

    const start = refusal(await startDaemon({ port: 0, root }));

    expect(start).toEqual({
      started: false,
      code: 1,
      message: `the daemon at http://127.0.0.1:${record.port} that ${recordPath(root)} names did not answer within 1 second`,
    });
    expect(await readRecord(root)).toEqual(record);
  });

  it("refuses a port that the user gave, where a daemon of another OS user holds it", async () => {
    const port = await fakeDaemonPort({ uid: OTHER_UID });

    const start = refusal(await startDaemon({ port, root: await projectsRoot() }));

    expect(start).toEqual({ started: false, code: 1, message: `the daemon of another OS user holds port ${port}` });
  });
});

describe("a default port that another process holds", () => {
  /** A start that may replace its port with a free one, with what it wrote to stderr. */
  async function fallbackStart(root: string, port: number): Promise<{ start: Start; err: string[] }> {
    const err: string[] = [];
    const stderr = { write: (text: string) => err.push(text) };
    const start = await startDaemon({ port, fallback: true, root, stderr });
    if (start.started) onTestFinished(() => start.stop());

    return { start, err };
  }

  it("is replaced by a free port where a daemon of another OS user holds it", async () => {
    const root = await projectsRoot();
    const port = await fakeDaemonPort({ uid: OTHER_UID });

    const { start, err } = await fallbackStart(root, port);

    if (!start.started) throw new Error(start.message);
    const bound = portOf(start.url);
    expect(bound).not.toBe(port);
    expect(await probeDaemon(bound)).toBe("mine");
    expect(await readRecord(root)).toEqual(ownRecord(bound));
    expect(err).toEqual([
      `tasma-daemon: port ${port} is held by the daemon of another OS user, so this daemon listens on port ${bound}\n`,
    ]);
  });

  it("is replaced by a free port where a process that is not Tasma holds it", async () => {
    const root = await projectsRoot();
    const port = await foreignPort('"hello"');

    const { start, err } = await fallbackStart(root, port);

    if (!start.started) throw new Error(start.message);
    const bound = portOf(start.url);
    expect(await readRecord(root)).toEqual(ownRecord(bound));
    expect(err).toEqual([`tasma-daemon: port ${port} is held by another process, so this daemon listens on port ${bound}\n`]);
  });

  it("is kept where a daemon of this OS user holds it, and the start stands down", async () => {
    const root = await projectsRoot();
    const port = await fakeDaemonPort({});

    const { start, err } = await fallbackStart(root, port);

    expect(start).toEqual({ started: false, code: 0, message: `a daemon is already serving at http://127.0.0.1:${port}` });
    expect(await readRecord(root)).toBeUndefined();
    expect(err).toEqual([]);
  });

  it("is kept where the process that holds it does not reply within 1 second, and the start fails", async () => {
    const root = await projectsRoot();
    const port = await stalledPort();

    const { start } = await fallbackStart(root, port);

    expect(start).toEqual({
      started: false,
      code: 1,
      message: `port ${port} is held by a process that did not answer within 1 second`,
    });
    expect(await readRecord(root)).toBeUndefined();
  });

  it("fails, and names no free port, where the free port cannot be bound either", async () => {
    const root = await projectsRoot();
    const port = await fakeDaemonPort({ uid: OTHER_UID });
    // The bind of the held port fails as the real one does; the bind of port 0 fails as no real one can be made to.
    const binds = vi.spyOn(NetServer.prototype, "listen").mockImplementation(function (this: NetServer, ...args) {
      const code = args[0] === 0 ? "EACCES" : "EADDRINUSE";

      process.nextTick(() => this.emit("error", Object.assign(new Error(`listen ${code}`), { code })));
      return this;
    });
    onTestFinished(() => binds.mockRestore());

    const { start, err } = await fallbackStart(root, port);

    expect(start).toEqual({ started: false, code: 1, message: "port 0 cannot be bound: listen EACCES" });
    expect(err).toEqual([]);
    expect(await readRecord(root)).toBeUndefined();
  });
});

describe("the claim of a record", () => {
  it("counts a daemon of this OS user and a late reply as a daemon that holds the tree", () => {
    expect(holdsTree("mine")).toBe(true);
    expect(holdsTree("late")).toBe(true);
    expect(holdsTree("foreign")).toBe(false);
    expect(holdsTree("none")).toBe(false);
  });
});

describe("a chat that an earlier daemon left in a turn", () => {
  it("is interrupted at its first read, with each open request resolved as cancelled", async () => {
    const root = await projectsRoot("ONE");
    await plant(taskFile(root, "ONE", "ONE-1"), taskText("ONE-1"));
    await plantChat(root, { tag: "ONE", digits: "1", chat: 1 }, {}, [
      { kind: "user", text: "Build the parser", client: "app" },
      { kind: "permission", request: "r-1", permission: { toolCall: { toolCallId: "c-1" } } },
    ]);
    const start = await daemonOn(root);
    const server: TestServer = { url: start.url, token: await tokenOf(root), close: start.stop };

    const { data } = await success<Chat>(await get(server, "/projects/ONE/tasks/ONE-1/chats/1"));

    expect(data).toMatchObject({ seq: 4, state: "needs-you" });
    const log = (await readFile(logFile(root, "ONE", "1", 1), "utf8")).trimEnd().split("\n");
    expect(log.slice(-2).map((line) => (JSON.parse(line) as ChatEntry).event)).toEqual([
      { kind: "permission-resolved", request: "r-1", outcome: { outcome: "cancelled" } },
      { kind: "interrupted" },
    ]);
  });
});

/**
 * The environment of a daemon on which no agent is ready: no agent is on PATH
 * and the login shell fails.
 */
async function noAgentEnv(): Promise<AgentEnv> {
  const home = await target();
  const shell = join(home, "shell");
  await writeFile(shell, "#!/bin/sh\nexit 1\n");
  await chmod(shell, 0o755);
  return { SHELL: shell, HOME: home, PATH: "" };
}

/** The events of chat 1 of task ONE-<digits>. */
async function eventsOf(root: string, digits: string): Promise<ChatEvent[]> {
  const lines = (await readFile(logFile(root, "ONE", digits, 1), "utf8")).trimEnd().split("\n");
  return lines.map((line) => (JSON.parse(line) as ChatEntry).event);
}

describe("a chat that a usage limit stopped", () => {
  const LIMITED: ChatEvent[] = [
    { kind: "user", text: "Build the parser", client: "app" },
    { kind: "limit", resetsAt: new Date(Date.now() - 2 * 60 * 1000).toISOString() },
    { kind: "turn-end", stopReason: "end_turn" },
  ];

  async function continued(root: string): Promise<ChatEvent[]> {
    let log: ChatEvent[] = [];
    await until(() => log.length > 3, "the continue message", async () => {
      log = await eventsOf(root, "1");
    }, 5);
    return log;
  }

  it("gets the continue message after its reset, with continue_after_limit on", async () => {
    const root = await projectsRoot("ONE");
    await plant(userConfig(root), "continue_after_limit: true\n");
    await plant(taskFile(root, "ONE", "ONE-1"), taskText("ONE-1"));
    await plantChat(root, { tag: "ONE", digits: "1", chat: 1 }, {}, LIMITED);
    await daemonOn(root, { env: await noAgentEnv() });

    const log = await continued(root);

    expect(log[3]).toEqual({ kind: "user", text: CONTINUE_TEXT, client: "tasma" });
  });

  it("gets the continue message for a limit that reaches the feed while the daemon runs", async () => {
    const root = await projectsRoot("ONE");
    await plant(userConfig(root), "continue_after_limit: true\n");
    await plant(taskFile(root, "ONE", "ONE-1"), taskText("ONE-1", "Planted", "Done"));
    await plantChat(root, { tag: "ONE", digits: "1", chat: 1 }, {}, LIMITED);
    await plant(taskFile(root, "ONE", "ONE-2"), taskText("ONE-2"));
    await plantChat(root, { tag: "ONE", digits: "2", chat: 1 }, {}, [{ kind: "user", text: "Write the tests", client: "app" }]);
    const start = await daemonOn(root, { env: await noAgentEnv(), continueTickMs: 20 });
    const server: TestServer = { url: start.url, token: await tokenOf(root), close: start.stop };
    // The start scan reads the task statuses before it loads the chat of ONE-2, and the load interrupts its turn.
    let other: ChatEvent[] = [];
    await until(() => other.at(-1)?.kind === "interrupted", "the load of the chat of ONE-2", async () => {
      other = await eventsOf(root, "2");
    }, 5);

    expect((await send(server, "PATCH", "/projects/ONE/tasks/ONE-1", { status: "To Do" })).status).toBe(200);
    expect((await send(server, "POST", "/projects/ONE/tasks/ONE-1/chats/1/seen", { seq: 1, client: "app" })).status).toBe(200);
    const log = await continued(root);

    expect(log[3]).toEqual({ kind: "user", text: CONTINUE_TEXT, client: "tasma" });
  });
});

describe("the start of a chat", () => {
  it("is served, and refuses a project with no folder before any agent starts", async () => {
    const root = await projectsRoot("ONE");
    await plantSteps(root, "flow", "build");
    await plant(projectConfig(root, "ONE"), "workflows: [flow]\n");
    await plant(taskFile(root, "ONE", "ONE-1"), onWorkflow("ONE-1", "flow"));
    const start = await daemonOn(root, { env: await noAgentEnv() });
    const server: TestServer = { url: start.url, token: await tokenOf(root), close: start.stop };

    const response = await send(server, "POST", "/projects/ONE/tasks/ONE-1/chats", { client: "cli" });

    expect(response.status).toBe(409);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "project-has-no-folder" });
  });

  /**
   * A daemon over project ONE, whose task ONE-1 follows a workflow, with the
   * user file `config`. No agent is ready: a chat fails before any agent starts.
   */
  async function noAgentReady(config: string | undefined): Promise<TestServer & { root: string }> {
    const root = await projectsRoot("ONE");
    await plantSteps(root, "flow", "build");
    await plant(projectConfig(root, "ONE"), `path: ${await target()}\nworkflows: [flow]\n`);
    await plant(taskFile(root, "ONE", "ONE-1"), onWorkflow("ONE-1", "flow"));
    if (config !== undefined) await plant(userConfig(root), config);
    const start = await daemonOn(root, { env: await noAgentEnv() });
    return { url: start.url, token: await tokenOf(root), close: start.stop, root };
  }

  it.each([
    ["Codex with default_agent: codex", "default_agent: codex\n", "codex"],
    ["Claude with no default_agent and no agent ready", undefined, "claude"],
  ])("starts with %s", async (_name, config, agent) => {
    const server = await noAgentReady(config);

    const response = await send(server, "POST", "/projects/ONE/tasks/ONE-1/chats", { client: "cli" });

    expect((await success<ChatStart>(response)).data).toMatchObject({ started: true, chat: { task: "ONE-1", agent } });
  });

  it("starts a step that prefers Codex, which the daemon cannot find, in the default agent, and gives the fallback", async () => {
    const server = await noAgentReady(undefined);
    await plantWorkflow(server.root, "flow", "steps:\n  - {name: build, file: steps/build.md, owner: agent, agent: codex}\n");

    const response = await send(server, "POST", "/projects/ONE/tasks/ONE-1/chats", { client: "cli" });

    expect((await success<ChatStart>(response)).data).toMatchObject({
      started: true,
      chat: { task: "ONE-1", agent: "claude" },
      fallback: { wanted: "codex", reason: expect.stringContaining("could not read the environment of your login shell") as string },
    });
  });

  describe("of a step that names Codex, while Codex is at its usage limit", () => {
    const LIMIT = { resetsAt: new Date(Date.now() + 3 * 24 * 60 * 60 * 1000).toISOString() };

    /** As `noAgentReady`, with a step `build` that names Codex, and the limit of Codex in the file. */
    async function codexAtLimit(resetsAt: string, required: boolean): Promise<TestServer & { root: string }> {
      const root = await projectsRoot("ONE");
      await plant(join(root, "agent-limits.json"), JSON.stringify({ codex: { at: TIMESTAMP, resetsAt } }));
      await plantSteps(root, "flow", "build");
      const step = `{name: build, file: steps/build.md, owner: agent, agent: codex, agent_required: ${String(required)}}`;
      await plantWorkflow(root, "flow", `steps:\n  - ${step}\n`);
      await plant(projectConfig(root, "ONE"), `path: ${await target()}\nworkflows: [flow]\n`);
      await plant(taskFile(root, "ONE", "ONE-1"), onWorkflow("ONE-1", "flow"));
      const start = await daemonOn(root, { env: await noAgentEnv() });
      return { url: start.url, token: await tokenOf(root), close: start.stop, root };
    }

    async function eventsUntilFailed(root: string): Promise<ChatEvent[]> {
      let log: ChatEvent[] = [];
      await until(() => log.at(-1)?.kind === "failed", "the failure of the chat", async () => {
        log = await eventsOf(root, "1");
      }, 5);
      return log;
    }

    it("starts a step that prefers Codex in the default agent, and gives the limit as the reason of the fallback", async () => {
      const server = await codexAtLimit(LIMIT.resetsAt, false);

      const response = await send(server, "POST", "/projects/ONE/tasks/ONE-1/chats", { client: "cli" });

      expect((await success<ChatStart>(response)).data).toMatchObject({
        started: true,
        chat: { task: "ONE-1", agent: "claude" },
        fallback: { wanted: "codex", reason: limitReason("codex", LIMIT) },
      });
    });

    it("fails a Codex chat of a step that requires Codex, with the limit as the reason", async () => {
      const server = await codexAtLimit(LIMIT.resetsAt, true);

      const response = await send(server, "POST", "/projects/ONE/tasks/ONE-1/chats", { client: "cli" });

      const { data } = await success<ChatStart>(response);
      expect(data.chat.agent).toBe("codex");
      expect(data).not.toHaveProperty("fallback");
      expect((await eventsUntilFailed(server.root)).at(-1)).toEqual({
        kind: "failed",
        reason: limitReason("codex", LIMIT),
      });
    });

    it("gives no limit reason after the reset time, and the next check decides", async () => {
      const server = await codexAtLimit(new Date(Date.now() - 60_000).toISOString(), false);

      const response = await send(server, "POST", "/projects/ONE/tasks/ONE-1/chats", { client: "cli" });

      expect((await success<ChatStart>(response)).data).toMatchObject({
        chat: { agent: "claude" },
        fallback: { wanted: "codex", reason: expect.stringContaining("could not read the environment of your login shell") as string },
      });
    });

    it("starts a Codex chat for a start that picks Codex, with no check", async () => {
      const server = await codexAtLimit(LIMIT.resetsAt, false);

      const response = await send(server, "POST", "/projects/ONE/tasks/ONE-1/chats", { client: "cli", agent: "codex" });

      const { data } = await success<ChatStart>(response);
      expect(data.chat.agent).toBe("codex");
      expect(data).not.toHaveProperty("fallback");
    });

    it("gives the limit of Codex in the full setup read", async () => {
      const server = await codexAtLimit(LIMIT.resetsAt, false);

      const { agents } = (await success<SetupStatus>(await get(server, "/setup?mode=full"))).data;

      expect(agents.map((entry) => entry.limit)).toEqual([undefined, LIMIT]);
    });
  });

  it("refuses a start with a default_agent the reader refuses, naming the file", async () => {
    const server = await noAgentReady("default_agent: 5\n");

    const response = await send(server, "POST", "/projects/ONE/tasks/ONE-1/chats", { client: "cli" });

    expect(response.status).toBe(422);
    await expect(failure(response)).resolves.toMatchObject({ kind: "store", code: "config-invalid", path: userConfig(server.root) });
  });
});

describe("the options of an agent", () => {
  it("are served, and a read of a list of now starts no refresh", async () => {
    const root = await projectsRoot();
    const home = await target();
    const options = [{ id: "model", name: "Model", type: "select", currentValue: "small", options: [{ value: "small", name: "Small" }] }];
    await writeFile(join(root, "agent-options.json"), JSON.stringify({ claude: { options, updated: new Date().toISOString() } }));
    // A binary on the PATH: a refresh makes its work parent with no read of the login shell.
    const bin = await target();
    await writeFile(join(bin, "claude"), "#!/bin/sh\nexit 1\n");
    await chmod(join(bin, "claude"), 0o755);
    const start = await daemonOn(root, { env: { HOME: home, PATH: bin } });

    const response = await fetch(`${start.url}/agents/claude/options`, { headers: bearer(await tokenOf(root)) });
    const { data } = await success<AgentOptions>(response);
    await start.stop();

    expect(data).toEqual({ agent: "claude", options, updated: expect.any(String) as string });
    expect(existsSync(join(home, "Library"))).toBe(false);
  });
});

describe("the stored files of a chat", () => {
  it("are served with their bytes, and HEAD tells a stored file from a missing one", async () => {
    const root = await projectsRoot("ONE");
    await plant(taskFile(root, "ONE", "ONE-1"), taskText("ONE-1"));
    await plantChat(root, { tag: "ONE", digits: "1", chat: 1 });
    const stored = await writeAttachment({ project: "ONE", root }, "ONE-1", 1, { name: "a.txt", bytes: Buffer.from("notes") });
    const start = await daemonOn(root);
    const server: TestServer = { url: start.url, token: await tokenOf(root), close: start.stop };
    const path = `/projects/ONE/tasks/ONE-1/chats/1/attachments/${stored.id}/a.txt`;
    const missing = path.replace(stored.id, "00000000-0000-4000-8000-000000000000");

    const response = await get(server, path);

    expect(await response.text()).toBe("notes");
    expect([(await head(server, path)).status, (await head(server, missing)).status]).toEqual([200, 404]);
  });
});

describe("stopping a daemon", () => {
  it("closes every open index, however many times it is stopped", async () => {
    const root = await projectsRoot("ONE");
    const start = await daemonOn(root);

    // The second call joins the first rather than starting another shutdown.
    await Promise.all([start.stop(), start.stop()]);

    await expect(start.host.list()).rejects.toMatchObject({ code: "index-closed" });
  });

  it("closes a request that outlives the drain deadline", async () => {
    const root = await projectsRoot("ONE");
    const start = await daemonOn(root, { drainMs: 50 });
    const port = portOf(start.url);
    const socket = connect(port, "127.0.0.1");
    onTestFinished(() => void socket.destroy());
    await once(socket, "connect");

    // Headers complete and a body that never finishes: the request is running,
    // so the drain waits on it rather than closing the connection as idle.
    const request = [
      "POST /projects/ONE/tasks HTTP/1.1",
      `host: 127.0.0.1:${port}`,
      `authorization: Bearer ${await tokenOf(root)}`,
      "content-type: application/json",
      "content-length: 64",
      "",
      "{",
    ].join("\r\n");
    await new Promise<void>((resolve) => socket.write(request, () => resolve()));
    // A round trip on another connection, so the daemon has read the one above.
    expect(await probeDaemon(port)).toBe("mine");

    const began = performance.now();
    await start.stop();

    expect(performance.now() - began).toBeGreaterThanOrEqual(50);
  });

  it("answers every held read of the feed and closes its connection, well before the drain deadline", async () => {
    const root = await projectsRoot();
    const start = await daemonOn(root, { drainMs: 30_000 });
    const token = await tokenOf(root);
    const agent = new Agent({ keepAlive: true });
    onTestFinished(() => agent.destroy());
    const { body } = await call(agent, start.url, token, "/events");
    const { cursor } = (JSON.parse(body) as { data: { cursor: string } }).data;

    const held = [0, 1].map(() => call(agent, start.url, token, `/events?after=${cursor}`));
    await Promise.all(held.map((reply) => reply.sent));
    // A round trip on another connection, so the daemon has read the two above.
    expect(await probeDaemon(portOf(start.url))).toBe("mine");

    const began = performance.now();
    await start.stop();

    expect(performance.now() - began).toBeLessThan(1000);
    for (const reply of await Promise.all(held)) {
      expect(reply.headers.connection).toBe("close");
      expect(JSON.parse(reply.body)).toMatchObject({ ok: true, data: { cursor, events: [] } });
    }
    await expect(call(agent, start.url, token, "/events")).rejects.toMatchObject({ code: "ECONNREFUSED" });
  });

  it("answers a held read of a chat log at a stop, well before the drain deadline", async () => {
    const root = await projectsRoot("ONE");
    await plant(taskFile(root, "ONE", "ONE-1"), taskText("ONE-1"));
    const record = { step: "dev:build", agent: "claude", folder: "/srv/one", created: TIMESTAMP };
    await plant(join(chatFolder(root, "ONE", "1", 1), "chat.json"), JSON.stringify(record));
    await plant(logFile(root, "ONE", "1", 1), "");
    const start = await daemonOn(root, { drainMs: 30_000 });
    const token = await tokenOf(root);
    const agent = new Agent({ keepAlive: true });
    onTestFinished(() => agent.destroy());

    const held = call(agent, start.url, token, "/projects/ONE/tasks/ONE-1/chats/1/events?after=0");
    await held.sent;
    // A round trip on another connection, so the daemon has read the one above.
    expect(await probeDaemon(portOf(start.url))).toBe("mine");

    const began = performance.now();
    await start.stop();

    expect(performance.now() - began).toBeLessThan(1000);
    const reply = await held;
    expect(reply.headers.connection).toBe("close");
    expect(JSON.parse(reply.body)).toMatchObject({ ok: true, data: { cursor: 0, entries: [] } });
  });

  it("stops with a reply part way out, which it leaves to the drain deadline", async () => {
    const root = await projectsRoot("ONE");
    // Larger than the socket buffers, so the reply cannot leave while the client reads nothing.
    await plant(taskFile(root, "ONE", "ONE-1"), taskText("ONE-1").replace("Body.", "x".repeat(32 * 1024 * 1024)));
    const start = await daemonOn(root, { drainMs: 50 });
    const port = portOf(start.url);
    const socket = connect(port, "127.0.0.1");
    onTestFinished(() => void socket.destroy());
    await once(socket, "connect");

    const textPath = "/projects/ONE/tasks/ONE-1/text";
    socket.write(`GET ${textPath} HTTP/1.1\r\nhost: 127.0.0.1:${port}\r\nauthorization: Bearer ${await tokenOf(root)}\r\n\r\n`);
    const [head] = (await once(socket, "data")) as [Buffer];
    socket.pause();
    expect(head.toString("latin1")).toMatch(/^HTTP\/1\.1 200 /);

    await expect(start.stop()).resolves.toBeUndefined();
  });

  it("closes the connection of a request that arrives during the stop", async () => {
    const root = await projectsRoot();
    const start = await daemonOn(root, { drainMs: 30_000 });
    const port = portOf(start.url);
    const socket = connect(port, "127.0.0.1");
    onTestFinished(() => void socket.destroy());
    await once(socket, "connect");
    let reply = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => (reply += chunk));
    const ended = once(socket, "end");

    // A request begun and not ended: the drain does not close its connection as idle.
    await new Promise<void>((resolve) => socket.write(`GET /health HTTP/1.1\r\nhost: 127.0.0.1:${port}\r\n`, () => resolve()));
    expect(await probeDaemon(port)).toBe("mine");
    const stopping = start.stop();
    socket.write("\r\n");
    await ended;
    await stopping;

    expect(reply).toMatch(/^HTTP\/1\.1 200 /);
    expect(reply.toLowerCase()).toContain("\r\nconnection: close\r\n");
  });
});

describe("the daemon as a process", () => {
  it("reports the address it bound, and answers a signal by stopping", async () => {
    const root = await projectsRoot("ONE");
    const before = installed();

    const daemon = await running(root);

    expect(daemon.out.join("")).toMatch(/^tasma-daemon \d+\.\d+\.\d+ at http:\/\/127\.0\.0\.1:\d+\n$/);
    expect(await readRecord(root)).toEqual(ownRecord(daemon.port));
    expect(installed().length - before.length, "one handler per signal and per fault").toBe(5);

    // Twice, as a terminal sends it. The handlers stand until the shutdown has
    // run, because removing the last one restores the signal's own disposition
    // and the second would then end the process outright.
    process.emit("SIGINT");
    expect(installed().length - before.length, "the handlers stand through the shutdown").toBe(5);
    process.emit("SIGINT");

    expect(await daemon.code).toBe(0);
    expect(await readRecord(root)).toBeUndefined();
    expect(await probeDaemon(daemon.port)).toBe("none");
    expect(installed().length, "every handler is removed once it has stopped").toBe(before.length);
  });

  it("reports an uncaught exception, stops, and fails", async () => {
    const root = await projectsRoot();
    const before = installedOn("uncaughtException");
    const daemon = await running(root);

    // Called rather than emitted, so vitest's own handler does not report a
    // fault this test raised on purpose.
    const [handler] = installedOn("uncaughtException").filter((listener) => !before.includes(listener));
    handler!(new Error("a defect"), "uncaughtException");

    expect(await daemon.code).toBe(1);
    expect(daemon.err).toEqual(["tasma-daemon: a defect\n"]);
    expect(await readRecord(root)).toBeUndefined();
  });

  it("reports a rejection nothing handled, whatever it carries", async () => {
    const root = await projectsRoot();
    const before = installedOn("unhandledRejection");
    const daemon = await running(root);

    const [handler] = installedOn("unhandledRejection").filter((listener) => !before.includes(listener));
    handler!("no reason at all", Promise.resolve());

    expect(await daemon.code).toBe(1);
    expect(daemon.err).toEqual(["tasma-daemon: no reason at all\n"]);
  });

  it("reports a shutdown that fails, and fails with it", async () => {
    const root = await projectsRoot();
    const daemon = await running(root);

    // The record can be read and not removed, which is what a shutdown meets on
    // a tree it no longer has write access to.
    await chmod(root, 0o500);
    onTestFinished(() => chmod(root, 0o700));

    process.emit("SIGINT");

    expect(await daemon.code).toBe(1);
    expect(daemon.err.join("")).toMatch(/^tasma-daemon: /);
  });

  it("refuses a bad port, and an option it does not take, without binding", async () => {
    const root = await projectsRoot();
    const bad = capture();
    const unknown = capture();

    expect(await runDaemon(["--port", "nonsense"], bad.io, {}, root)).toBe(1);
    expect(await runDaemon(["--nonsense"], unknown.io, {}, root)).toBe(1);

    expect(bad.err).toEqual(['tasma-daemon: --port must be a whole number from 0 to 65535: "nonsense"\n']);
    expect(unknown.err.join("")).toMatch(/^tasma-daemon: .*--nonsense/);
    expect(bad.out).toEqual([]);
    expect(await readRecord(root)).toBeUndefined();
  });

  it("writes one line for an argument carrying a break, whatever the break is", async () => {
    const { err, io } = capture();

    expect(await runDaemon(["--forged\nline\u2028break"], io, {}, await projectsRoot())).toBe(1);

    expect(err).toHaveLength(1);
    expect(err[0]).toContain("--forged\\u000aline\\u2028break");
    expect(err[0]!.indexOf("\n")).toBe(err[0]!.length - 1);
  });

  it("reports a daemon already serving the tree, and stands down", async () => {
    const root = await projectsRoot();
    const first = await daemonOn(root);
    const { err, io, out } = capture();

    expect(await runDaemon(["--port", "0"], io, {}, root)).toBe(0);

    expect(err).toEqual([`tasma-daemon: a daemon is already serving this tree at ${first.url}\n`]);
    expect(out).toEqual([]);
  });
});

describe("the setup route", () => {
  it("answers with the checks of the tree and of Claude and Codex", async () => {
    const root = await projectsRoot();
    const home = await target();
    // A skill file for each agent, so that no check reads the login shell.
    await plant(join(home, ".claude", "skills", "tasma", "SKILL.md"), "");
    await plant(join(home, ".agents", "skills", "tasma", "SKILL.md"), "");
    const start = await daemonOn(root, { env: { HOME: home, PATH: "" } });

    const response = await fetch(`${start.url}/setup`, { headers: bearer(await tokenOf(root)) });

    expect(response.status).toBe(200);
    expect((await success<SetupStatus>(response)).data).toEqual({
      project: "fail",
      workflow: "fail",
      cli: "not-run",
      agents: [
        { agent: "claude", installed: "not-run", loggedIn: "not-run", skill: "pass" },
        { agent: "codex", installed: "not-run", loggedIn: "not-run", skill: "pass" },
      ],
    });
  });

  it("does not hold a stop with a full request that waits for the login shell", async () => {
    const root = await projectsRoot();
    const home = await target();
    const shell = join(home, "slow-shell");
    await writeFile(shell, "#!/bin/sh\n: > \"$HOME/started\"; exec /bin/sleep 30\n");
    await chmod(shell, 0o755);
    const start = await startDaemon({ port: 0, root, env: { SHELL: shell, HOME: home, PATH: "" }, drainMs: 60_000 });
    if (!start.started) throw new Error(start.message);
    onTestFinished(() => start.stop());

    const reply = fetch(`${start.url}/setup?mode=full`, { headers: bearer(await tokenOf(root)) });
    await until(() => existsSync(join(home, "started")), "the login shell started");
    await start.stop();

    const response = await reply;
    expect(response.status).toBe(200);
    expect((await success<SetupStatus>(response)).data).toMatchObject({ cli: "unknown" });
  });

  it("does not hold a stop with a skill install that runs, and ends it", async () => {
    const root = await projectsRoot();
    const home = await target();
    const bin = await target();
    await writeFile(join(bin, "npx"), "#!/bin/sh\necho $$ > \"$HOME/npx\"; exec /bin/sleep 30\n");
    await chmod(join(bin, "npx"), 0o755);
    // A login shell whose PATH holds the npx above, which runs the script that reads its environment.
    const shell = join(home, "shell");
    await writeFile(shell, `#!/bin/sh\nPATH='${bin}'; export PATH\neval "$4"\n`);
    await chmod(shell, 0o755);
    const start = await startDaemon({ port: 0, root, env: { SHELL: shell, HOME: home, PATH: "" }, drainMs: 60_000 });
    if (!start.started) throw new Error(start.message);
    onTestFinished(() => start.stop());

    const reply = fetch(`${start.url}/setup/skill-install`, {
      method: "POST",
      headers: { "content-type": "application/json", ...bearer(await tokenOf(root)) },
      body: JSON.stringify({ agents: ["claude"] }),
    });
    const npx = await untilPid(join(home, "npx"), "npx started");
    await start.stop();

    const response = await reply;
    expect(response.status).toBe(200);
    expect((await success<SkillInstall>(response)).data).toEqual({
      result: "ended",
      agents: [{ agent: "claude", result: "failed", output: "The daemon stopped." }],
    });
    await until(() => !alive(npx), "npx is gone");
  });
});

describe("the token of a run", () => {
  it("is required by every route but the liveness route", async () => {
    const root = await projectsRoot();
    const start = await daemonOn(root);

    expect((await fetch(`${start.url}/workflows`)).status).toBe(401);
    expect((await fetch(`${start.url}/workflows`, { headers: bearer(await tokenOf(root)) })).status).toBe(200);
  });

  it("is new at each start", async () => {
    const root = await projectsRoot();
    const first = await daemonOn(root);
    const before = await tokenOf(root);
    await first.stop();

    await daemonOn(root);

    expect(await tokenOf(root)).not.toBe(before);
  });

  it("stays as it is when a start stands down to the daemon serving the tree", async () => {
    const root = await projectsRoot();
    await daemonOn(root);
    const before = await readRecord(root);

    refusal(await startDaemon({ port: 0, root }));

    expect(await readRecord(root)).toEqual(before);
  });

  it("is not needed to find a daemon of an earlier version through its record", async () => {
    const root = await projectsRoot();
    const other = await startTestServer([]);
    await seedRecord(root, { port: portOf(other.url), pid: 4242 });

    const start = refusal(await startDaemon({ port: 0, root }));

    expect(start.code).toBe(0);
    expect(start.message).toContain(other.url);
    expect(await readRecord(root)).toEqual({ port: portOf(other.url), pid: 4242 });
  });
});
