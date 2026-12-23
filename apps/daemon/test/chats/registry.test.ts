import { appendFile, chmod, link, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { MockInstance } from "vitest";
import { createChat, TaskStoreError } from "@tasma/engine";
import type { ChatLog, ChatLogEntry, ProjectChatLog } from "@tasma/engine";
import { CHAT_START, chatBusy } from "@tasma/protocol";
import type { ChatEntry, ChatEvent, ChatFile, FeedEvent } from "@tasma/protocol";
import type { IncomingFile } from "../../src/chats/files.js";
import { createChatRegistry, isProjectChat } from "../../src/chats/registry.js";
import type { ChatRegistry, LiveChat } from "../../src/chats/registry.js";
import { createProjectHost } from "../../src/projects/host.js";
import type { ProjectHost } from "../../src/projects/host.js";
import { projectRoutes } from "../../src/projects/routes.js";
import { taskRoutes } from "../../src/tasks/routes.js";
import { taskKey, WriteQueue } from "../../src/tasks/serialize.js";
import {
  chatFolder,
  filesOf,
  logFile,
  plant,
  plantProjectChat,
  projectChatFolder,
  projectLogFile,
  projectsRoot,
  send,
  startTestServer,
  stillPending,
  storedBytes,
  taskFile,
  taskText,
  TIMESTAMP,
  until,
} from "../helpers.js";
import type { TestServer } from "../helpers.js";

/**
 * The engine chat logs as the tests see them: how many were opened, the fault
 * the next open fails with, what each append waits for before it writes, what
 * the next append does in place of the write, which it gets to call, and the
 * fault that each store of a file after the first `storesBeforeFault` fails with.
 */
const engineLog = vi.hoisted(() => {
  const state: {
    opens: number;
    openFault?: unknown;
    appendsWait?: Promise<void>;
    nextAppend?: (write: () => Promise<ChatLogEntry>) => Promise<ChatLogEntry>;
    storeFault?: Error;
    storesBeforeFault: number;
  } = { opens: 0, storesBeforeFault: 0 };
  return state;
});

vi.mock("@tasma/engine", async (importActual) => {
  const actual = await importActual<typeof import("@tasma/engine")>();

  async function watched<L extends ChatLog | ProjectChatLog>(open: () => Promise<L>): Promise<L> {
    engineLog.opens += 1;
    const { openFault } = engineLog;
    if (openFault !== undefined) {
      engineLog.openFault = undefined;
      throw openFault;
    }
    const log = await open();
    const append = log.append.bind(log);
    log.append = async (event) => {
      await engineLog.appendsWait;
      const instead = engineLog.nextAppend;
      engineLog.nextAppend = undefined;
      return instead === undefined ? append(event) : instead(() => append(event));
    };
    return log;
  }

  return {
    ...actual,
    openChatLog: (...args: Parameters<typeof actual.openChatLog>) => watched(() => actual.openChatLog(...args)),
    openProjectChatLog: (...args: Parameters<typeof actual.openProjectChatLog>) =>
      watched(() => actual.openProjectChatLog(...args)),
    writeAttachment: (...args: Parameters<typeof actual.writeAttachment>) => {
      if (engineLog.storeFault === undefined) return actual.writeAttachment(...args);
      if (engineLog.storesBeforeFault === 0) return Promise.reject(engineLog.storeFault);
      engineLog.storesBeforeFault -= 1;
      return actual.writeAttachment(...args);
    },
  };
});

afterEach(() => {
  engineLog.openFault = undefined;
  engineLog.appendsWait = undefined;
  engineLog.nextAppend = undefined;
  engineLog.storeFault = undefined;
  engineLog.storesBeforeFault = 0;
});

const INPUT = { step: "dev:build", agent: "claude", folder: "/srv/alpha" } as const;

const MESSAGE = { text: "Build the parser", client: "app" };

const UPDATE: ChatEvent = { kind: "update", update: { sessionUpdate: "agent_message_chunk" } };

const TURN_END: ChatEvent = { kind: "turn-end", stopReason: "end_turn" };

const SUBAGENTS: ChatEvent = {
  kind: "subagents",
  subagents: [{ id: "child-1", name: "Read the parser", startedAt: "2026-09-01T10:00:00.000Z" }],
};

type World = { chats: ChatRegistry; writes: WriteQueue; events: FeedEvent[]; server: TestServer };

/** A tree holding project ALPHA with the tasks ALPHA-1 and ALPHA-2. */
async function tree(): Promise<string> {
  const root = await projectsRoot("ALPHA");
  await plant(taskFile(root, "ALPHA", "ALPHA-1"), taskText("ALPHA-1"));
  await plant(taskFile(root, "ALPHA", "ALPHA-2"), taskText("ALPHA-2"));
  return root;
}

/**
 * A daemon over a tree: the registry and the project and task routes, over one
 * host and one write queue. A second call over the same tree is a restart.
 */
async function world(
  root: string,
  wrap: (host: ProjectHost) => ProjectHost = (host) => host,
  stderr?: { write(text: string): unknown },
): Promise<World> {
  const inner = createProjectHost({ root });
  onTestFinished(() => inner.close());
  const host = wrap(inner);
  const writes = new WriteQueue();
  const events: FeedEvent[] = [];
  const chats = createChatRegistry({ root, host, writes, publish: (event) => events.push(event), stderr });
  const server = await startTestServer([...projectRoutes(host, writes, chats), ...taskRoutes(host, { writes, chats })]);
  return { chats, writes, events, server };
}

/** Makes the next append fail as the disk fails, before its line is written. */
function failNextAppend(): void {
  engineLog.nextAppend = () => Promise.reject(new Error("the disk is gone"));
}

async function logEntries(path: string): Promise<ChatEntry[]> {
  const text = await readFile(path, "utf8");
  return text.trimEnd().split("\n").map((line) => JSON.parse(line) as ChatEntry);
}

function chatEvent(chat: number, state: "working" | "needs-you" | "failed"): FeedEvent {
  return { kind: "chat", tag: "ALPHA", task: "ALPHA-1", chat, step: INPUT.step, state };
}

/** A promise a test settles by hand. */
function gate(): { wait: Promise<void>; open: () => void } {
  let open!: () => void;
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

/**
 * A host whose call of one method stops until the test releases it: before the
 * engine call, or after it and so before the hook of the route.
 */
function holding(method: "rename" | "remove", when: "before" | "after") {
  const reached = gate();
  const release = gate();
  async function stop(): Promise<void> {
    reached.open();
    await release.wait;
  }
  async function held<T>(call: () => Promise<T>): Promise<T> {
    if (when === "before") await stop();
    const answer = await call();
    if (when === "after") await stop();
    return answer;
  }
  const wrap = (inner: ProjectHost): ProjectHost => method === "rename"
    ? { ...inner, rename: (tag, rename) => held(() => inner.rename(tag, rename)) }
    : { ...inner, remove: (tag) => held(() => inner.remove(tag)) };
  return { wrap, reached: reached.wait, release: release.open };
}

/** The keys of each call that asks the queue for turns, from now on. */
function watchTurns(writes: WriteQueue): () => (readonly string[])[] {
  const run = vi.spyOn(writes, "runAll");
  return () => run.mock.calls.map(([keys]) => keys);
}

describe("creating a chat", () => {
  it("gives chat 1 in working with the user entry, and publishes one chat event", async () => {
    const { chats, events } = await world(await tree());

    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);

    expect(live.chat).toEqual({
      task: "ALPHA-1",
      chat: 1,
      ...INPUT,
      created: live.chat.created,
      seq: 1,
      stateSeq: 1,
      state: "working",
    });
    expect(live.fold).toEqual({ ...CHAT_START, turn: true, status: { state: "working" } });
    expect(live.diagnostics).toEqual([]);
    await expect(live.read(0)).resolves.toMatchObject([{ seq: 1, event: { kind: "user", ...MESSAGE } }]);
    expect(events).toEqual([chatEvent(1, "working")]);
  });

  it("gives the next number to the next chat of the task", async () => {
    const { chats } = await world(await tree());

    await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const second = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);

    expect(second.chat.chat).toBe(2);
  });

  it("rejects with the fault of the first append, publishes nothing, and leaves the chat with an empty log", async () => {
    const { chats, events } = await world(await tree());

    // JSON.stringify refuses a bigint, so the line of the first entry is never written.
    const unwritable = { text: 1n as unknown as string, client: "app" };
    await expect(chats.create("ALPHA", "ALPHA-1", INPUT, unwritable)).rejects.toThrow(TypeError);

    expect(events).toEqual([]);
    const left = await chats.get("ALPHA", "ALPHA-1", 1);
    expect(left.chat).toMatchObject({ chat: 1, seq: 0, state: "needs-you" });
  });

  it("gives the chat in working when its first entry reached the log before the append failed", async () => {
    const { chats, events } = await world(await tree());
    engineLog.nextAppend = async (write) => {
      await write();
      throw new Error("the disk could not flush");
    };

    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);

    expect(live.chat).toMatchObject({ chat: 1, seq: 1, state: "working" });
    expect(events).toEqual([chatEvent(1, "working")]);
    await expect(chats.get("ALPHA", "ALPHA-1", 1)).resolves.toBe(live);
    await expect(live.append(TURN_END)).resolves.toMatchObject({ seq: 2 });
  });

  it("rejects with the fault of the first append when the log cannot be opened again", async () => {
    const { chats, events } = await world(await tree());
    engineLog.nextAppend = async (write) => {
      await write();
      engineLog.openFault = new Error("the disk is gone");
      throw new Error("the disk could not flush");
    };

    await expect(chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE)).rejects.toThrow("the disk could not flush");

    expect(events).toEqual([]);
  });

  it("rejects with a refusal of the engine at the first append, and opens the log no second time", async () => {
    const { chats, events } = await world(await tree());
    const opened = engineLog.opens;
    const refusal = new TaskStoreError("chat-unreadable", "the event log of this chat is not a regular file", "/srv/alpha/log");
    engineLog.nextAppend = () => Promise.reject(refusal);

    await expect(chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE)).rejects.toBe(refusal);

    expect(engineLog.opens - opened).toBe(1);
    expect(events).toEqual([]);
  });
});

describe("a tag or a task that does not exist", () => {
  it("refuses a tag of no project with project-not-found, and a task of none with task-not-found", async () => {
    const { chats } = await world(await tree());

    await expect(chats.create("NOPE", "NOPE-1", INPUT, MESSAGE)).rejects.toMatchObject({ code: "project-not-found" });
    await expect(chats.get("NOPE", "NOPE-1", 1)).rejects.toMatchObject({ code: "project-not-found" });
    await expect(chats.list("NOPE", "NOPE-1")).rejects.toMatchObject({ code: "project-not-found" });
    await expect(chats.create("ALPHA", "ALPHA-9", INPUT, MESSAGE)).rejects.toMatchObject({ code: "task-not-found" });
    await expect(chats.get("ALPHA", "ALPHA-9", 1)).rejects.toMatchObject({ code: "task-not-found" });
    await expect(chats.list("ALPHA", "ALPHA-9")).rejects.toMatchObject({ code: "task-not-found" });
  });
});

describe("appending to a chat", () => {
  it("publishes one chat event for a change of status, and none for an append that keeps it", async () => {
    const { chats, events } = await world(await tree());
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);

    await expect(live.append(UPDATE)).resolves.toMatchObject({ seq: 2, event: UPDATE });
    expect(events).toEqual([chatEvent(1, "working")]);

    await live.append(TURN_END);

    expect(events).toEqual([chatEvent(1, "working"), chatEvent(1, "needs-you")]);
    expect(live.chat).toMatchObject({ seq: 3, state: "needs-you" });
  });

  it("publishes a change of where a chat continues", async () => {
    const { chats, events } = await world(await tree());
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);

    await live.append({ kind: "continued-outside", where: "vscode" });
    await live.append({ kind: "continued-outside", where: "vscode" });
    await live.append({ kind: "continued-outside", where: "terminal" });

    expect(events.slice(1)).toEqual([
      { kind: "chat", tag: "ALPHA", task: "ALPHA-1", chat: 1, step: INPUT.step, state: "continued-outside", where: "vscode" },
      { kind: "chat", tag: "ALPHA", task: "ALPHA-1", chat: 1, step: INPUT.step, state: "continued-outside", where: "terminal" },
    ]);
  });

  it("gives the entries to a read in order, after a seq and up to a size", async () => {
    const { chats } = await world(await tree());
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await live.append(UPDATE);
    await live.append(TURN_END);

    const all = await live.read(0);

    expect(all.map((entry) => [entry.seq, entry.event.kind])).toEqual([[1, "user"], [2, "update"], [3, "turn-end"]]);
    await expect(live.read(1)).resolves.toEqual(all.slice(1));
    await expect(live.read(0, 1)).resolves.toEqual(all.slice(0, 1));
  });

  it("changes nothing at a failed append, and opens the log again before the next one", async () => {
    const root = await tree();
    const { chats, events } = await world(root);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const log = logFile(root, "ALPHA", "1", 1);

    await chmod(log, 0o400);
    await expect(live.append(UPDATE)).rejects.toMatchObject({ code: "EACCES" });
    await chmod(log, 0o600);

    expect(live.chat).toMatchObject({ seq: 1, state: "working" });
    // The line a failed append can still leave on disk, which only a new open reads.
    await appendFile(log, `${JSON.stringify({ seq: 2, at: TIMESTAMP, event: TURN_END })}\n`);

    await expect(live.append({ kind: "user", text: "Go on", client: "cli" })).resolves.toMatchObject({ seq: 3 });

    expect(events).toEqual([chatEvent(1, "working"), chatEvent(1, "needs-you"), chatEvent(1, "working")]);
    expect((await logEntries(log)).map((entry) => entry.seq)).toEqual([1, 2, 3]);
  });

  it("resolves written after every write called before it has ended, a failed one too", async () => {
    const { chats, writes } = await world(await tree());
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const held = gate();
    void writes.run("ALPHA", () => held.wait);
    const ended: string[] = [];
    failNextAppend();
    void live.append(UPDATE).catch(() => ended.push("append"));
    void live.setSession("session-1").then(() => ended.push("session"));

    const written = live.written();

    expect(await stillPending(written)).toBe(true);
    held.open();
    await written;
    expect(ended).toEqual(["append", "session"]);
  });

  it("opens the log no second time after a refusal of the engine", async () => {
    const root = await tree();
    const { chats } = await world(root);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const log = logFile(root, "ALPHA", "1", 1);
    const opened = engineLog.opens;

    await link(log, `${log}.second`);
    await expect(live.append(UPDATE)).rejects.toMatchObject({ code: "chat-unreadable" });
    await rm(`${log}.second`);

    await expect(live.append(UPDATE)).resolves.toMatchObject({ seq: 2 });
    expect(engineLog.opens).toBe(opened);
  });

  it("refuses for good once an append finds the chat gone, and leaves a new chat of that number its own log", async () => {
    const root = await tree();
    const { chats } = await world(root);
    const gone = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await rm(chatFolder(root, "ALPHA", "1", 1), { recursive: true });

    await expect(gone.append(UPDATE)).rejects.toMatchObject({ code: "chat-not-found" });
    const next = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const opened = engineLog.opens;

    expect(next.chat.chat).toBe(1);
    await expect(gone.append(UPDATE)).rejects.toMatchObject({ code: "chat-not-found" });
    expect(engineLog.opens).toBe(opened);
    await expect(chats.get("ALPHA", "ALPHA-1", 1)).resolves.toBe(next);
    expect((await logEntries(logFile(root, "ALPHA", "1", 1))).map((entry) => entry.seq)).toEqual([1]);
  });

  it("makes a handle refuse once a create gives its chat number to a new chat", async () => {
    const root = await tree();
    const { chats } = await world(root);
    const gone = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    failNextAppend();
    await expect(gone.append(UPDATE)).rejects.toThrow("the disk is gone");
    await rm(chatFolder(root, "ALPHA", "1", 1), { recursive: true });

    const next = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);

    expect(next.chat.chat).toBe(1);
    await expect(gone.append(UPDATE)).rejects.toMatchObject({ code: "chat-not-found" });
    expect((await logEntries(logFile(root, "ALPHA", "1", 1))).map((entry) => entry.seq)).toEqual([1]);
  });

  it("makes the handle refuse once a new open of the log finds its task gone", async () => {
    const root = await tree();
    const { chats } = await world(root);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    failNextAppend();
    await expect(live.append(UPDATE)).rejects.toThrow("the disk is gone");
    await rm(taskFile(root, "ALPHA", "ALPHA-1"));

    await expect(live.append(UPDATE)).rejects.toMatchObject({ code: "task-not-found" });

    await expect(live.read(0)).rejects.toMatchObject({ code: "chat-not-found" });
  });
});

describe("the busy state of a chat", () => {
  const PERMISSION: ChatEvent = { kind: "permission", request: "p-1", permission: { toolCall: { title: "Edit" } } };
  const QUESTION: ChatEvent = { kind: "question", request: "q-1", question: { message: "Which one?" } };
  const PERMISSION_RESOLVED: ChatEvent = { kind: "permission-resolved", request: "p-1", outcome: { outcome: "cancelled" } };

  it.each<[string, ChatEvent[], (live: LiveChat) => Promise<unknown>]>([
    ["a permission request outside a turn is resolved", [TURN_END, PERMISSION], (live) => live.append(PERMISSION_RESOLVED)],
    [
      "a question outside a turn is resolved",
      [TURN_END, QUESTION],
      (live) => live.append({ kind: "question-resolved", request: "q-1", answer: { action: "cancel" } }),
    ],
    ["a turn ends while its request waits", [PERMISSION], (live) => live.append(TURN_END)],
    ["the daemon stops a chat whose request waits outside a turn", [TURN_END, PERMISSION], (live) => live.interrupt()],
    [
      "a job starts in a chat that continues outside",
      [TURN_END, { kind: "continued-outside", where: "vscode" }],
      (live) => live.append({ kind: "background", job: true, ownTurn: false }),
    ],
  ])("publishes one chat event when %s and the state stays", async (_case, appended, act) => {
    const { chats, events } = await world(await tree());
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    for (const event of appended) await live.append(event);
    const busy = chatBusy(live.fold);
    const { stateSeq, state } = live.chat;
    const published = events.length;

    await act(live);

    expect(chatBusy(live.fold)).toBe(!busy);
    expect(live.chat).toMatchObject({ stateSeq, state });
    expect(events).toHaveLength(published + 1);
    expect(events.at(-1)).toMatchObject({ kind: "chat", chat: 1, state });
  });

  it("is published when a new open of the log finds it changed and the state stays", async () => {
    const root = await tree();
    const { chats, events } = await world(root);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await live.append(TURN_END);
    await live.append(PERMISSION);
    const log = logFile(root, "ALPHA", "1", 1);
    await chmod(log, 0o400);
    await expect(live.append(UPDATE)).rejects.toMatchObject({ code: "EACCES" });
    await chmod(log, 0o600);
    await appendFile(log, `${JSON.stringify({ seq: 4, at: TIMESTAMP, event: PERMISSION_RESOLVED })}\n`);
    const published = events.length;

    await live.setSeen(0);

    expect(chatBusy(live.fold)).toBe(false);
    expect(live.chat).toMatchObject({ seq: 4, stateSeq: 3, state: "needs-you" });
    expect(events).toHaveLength(published + 1);
    expect(events.at(-1)).toEqual(chatEvent(1, "needs-you"));
  });
});

describe("the session of a chat", () => {
  it("is written to the record, which a restart reads", async () => {
    const root = await tree();
    const { chats } = await world(root);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);

    await live.setSession("session-7");

    expect(live.chat.session).toBe("session-7");
    const restarted = await world(root);
    await expect(restarted.chats.get("ALPHA", "ALPHA-1", 1)).resolves.toMatchObject({ chat: { session: "session-7" } });
  });

  it("is refused for a chat removed by hand, which the handle then stands for no more", async () => {
    const root = await tree();
    const { chats } = await world(root);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await rm(chatFolder(root, "ALPHA", "1", 1), { recursive: true });

    await expect(live.setSession("session-7")).rejects.toMatchObject({ code: "chat-not-found" });

    await expect(chats.get("ALPHA", "ALPHA-1", 1)).rejects.toMatchObject({ code: "chat-not-found" });
  });
});

describe("the options of a chat", () => {
  it("are written to the record with the session, one write after the other, and each keeps the other", async () => {
    const root = await tree();
    const { chats } = await world(root);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);

    await Promise.all([
      live.setSession("session-7"),
      live.setOptions({ mode: "auto" }),
      live.setSession("session-8"),
      live.setOptions({ mode: "auto", model: "large" }),
    ]);

    expect(live.chat).toMatchObject({ session: "session-8", options: { mode: "auto", model: "large" } });
    const restarted = await world(root);
    await expect(restarted.chats.get("ALPHA", "ALPHA-1", 1)).resolves.toMatchObject({
      chat: { session: "session-8", options: { mode: "auto", model: "large" } },
    });
  });
});

describe("the logged values of a chat", () => {
  const MODE = { id: "mode", name: "Mode", category: "mode", type: "select", currentValue: "default", options: [] };

  const MODEL = { id: "model", name: "Model", category: "model", type: "select", currentValue: "small", options: [] };

  function optionList(configOptions: unknown): ChatEvent {
    return { kind: "update", update: { sessionUpdate: "config_option_update", configOptions } };
  }

  function modeChange(currentModeId: string): ChatEvent {
    return { kind: "update", update: { sessionUpdate: "current_mode_update", currentModeId } };
  }

  /** Writes the events after the last entry of the log of chat 1 of ALPHA-1, as a hand edit does. */
  async function plantEvents(root: string, after: number, events: unknown[]): Promise<void> {
    const lines = events.map((event, index) => `${JSON.stringify({ seq: after + index + 1, at: TIMESTAMP, event })}\n`);
    await appendFile(logFile(root, "ALPHA", "1", 1), lines.join(""));
  }

  it("are empty for a log with no option list", async () => {
    const root = await tree();
    await createChat({ project: "ALPHA", root }, "ALPHA-1", INPUT);
    const { chats } = await world(root);

    const live = await chats.get("ALPHA", "ALPHA-1", 1);

    expect(live.loggedValues).toEqual({});
  });

  it("are the values of the last option list of the log, with each mode change after it", async () => {
    const root = await tree();
    await (await world(root)).chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await plantEvents(root, 1, [optionList([MODE, MODEL]), modeChange("auto"), UPDATE]);
    const { chats } = await world(root);

    const live = await chats.get("ALPHA", "ALPHA-1", 1);

    expect(live.loggedValues).toEqual({ mode: "auto", model: "small" });
  });

  it("follow each append of an option list", async () => {
    const live = await (await world(await tree())).chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);

    await live.append(optionList([MODE, MODEL]));
    await live.append(modeChange("acceptEdits"));
    expect(live.loggedValues).toEqual({ mode: "acceptEdits", model: "small" });

    await live.append(optionList([{ ...MODEL, currentValue: "large" }]));
    expect(live.loggedValues).toEqual({ model: "large" });
  });

  it("stay as they were after an append that fails", async () => {
    const live = await (await world(await tree())).chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await live.append(optionList([MODE, MODEL]));

    failNextAppend();
    await expect(live.append(modeChange("plan"))).rejects.toThrow("the disk is gone");

    expect(live.loggedValues).toEqual({ mode: "default", model: "small" });
  });

  it("are the values of the new open after an append that the disk failed", async () => {
    const root = await tree();
    const live = await (await world(root)).chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    failNextAppend();
    await expect(live.append(UPDATE)).rejects.toThrow("the disk is gone");
    await plantEvents(root, 1, [optionList([MODE, MODEL])]);

    await live.append(modeChange("auto"));

    expect(live.loggedValues).toEqual({ mode: "auto", model: "small" });
  });

  it.each([
    ["an update that is not an object", [{ kind: "update", update: null }], { mode: "default", model: "small" }],
    ["a list that is not an array", [optionList({ mode: "auto" })], { mode: "default", model: "small" }],
    ["a list that holds null, and then a mode change", [optionList([null, MODE]), modeChange("plan")], { mode: "plan" }],
  ])("load a log with %s with no fault", async (_case, events, values) => {
    const root = await tree();
    await (await world(root)).chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await plantEvents(root, 1, [optionList([MODE, MODEL]), ...events]);
    const { chats } = await world(root);

    const live = await chats.get("ALPHA", "ALPHA-1", 1);

    expect(live.loggedValues).toEqual(values);
    expect(live.diagnostics).toEqual([]);
  });
});

describe("the seen of a chat", () => {
  it("is written to the record with the options, one write after the other, and each keeps the other", async () => {
    const root = await tree();
    const { chats } = await world(root);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await live.append(TURN_END);

    await Promise.all([live.setSeen(2), live.setOptions({ mode: "auto" })]);

    expect(live.chat).toMatchObject({ seen: 2, options: { mode: "auto" } });
    const restarted = await world(root);
    await expect(restarted.chats.get("ALPHA", "ALPHA-1", 1)).resolves.toMatchObject({
      chat: { seen: 2, options: { mode: "auto" } },
    });
  });

  it("is clamped to the last seq that a new open of the log finds after a failed append", async () => {
    const root = await tree();
    const { chats } = await world(root);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const log = logFile(root, "ALPHA", "1", 1);
    await chmod(log, 0o400);
    await expect(live.append(UPDATE)).rejects.toMatchObject({ code: "EACCES" });
    await chmod(log, 0o600);
    await appendFile(log, `${JSON.stringify({ seq: 2, at: TIMESTAMP, event: TURN_END })}\n`);

    await live.setSeen(9);

    expect(live.chat).toMatchObject({ seq: 2, seen: 2 });
  });

  it("comes down to the last seq of a log that lost lines, before the next entry, also after a restart", async () => {
    const root = await tree();
    const live = await (await world(root)).chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await live.append(TURN_END);
    await live.append({ kind: "user", ...MESSAGE });
    await live.append(TURN_END);
    await live.setSeen(4);
    const log = logFile(root, "ALPHA", "1", 1);
    const kept = (await readFile(log, "utf8")).split("\n").slice(0, 2).join("\n");
    await writeFile(log, `${kept}\n`);
    const restarted = await (await world(root)).chats.get("ALPHA", "ALPHA-1", 1);

    await restarted.append({ kind: "user", ...MESSAGE });

    expect(restarted.chat).toMatchObject({ seq: 3, stateSeq: 3, seen: 2 });
    await expect((await world(root)).chats.get("ALPHA", "ALPHA-1", 1)).resolves.toMatchObject({ chat: { seen: 2 } });
  });

  it("comes down to the last seq of the log before a recovery writes, from a record edited by hand", async () => {
    const root = await tree();
    await (await world(root)).chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const record = join(chatFolder(root, "ALPHA", "1", 1), "chat.json");
    const stored = JSON.parse(await readFile(record, "utf8")) as Record<string, unknown>;
    await writeFile(record, JSON.stringify({ ...stored, seen: 9 }));

    const live = await (await world(root)).chats.get("ALPHA", "ALPHA-1", 1);

    expect(live.chat).toMatchObject({ seq: 2, stateSeq: 2, seen: 1, state: "needs-you" });
  });

  it("is refused for a chat removed by hand", async () => {
    const root = await tree();
    const { chats } = await world(root);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await rm(chatFolder(root, "ALPHA", "1", 1), { recursive: true });

    await expect(live.setSeen(1)).rejects.toMatchObject({ code: "chat-not-found" });
  });

  it("is written with no reset time of the limit of a task chat", async () => {
    const root = await tree();
    const { chats } = await world(root);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await live.append({ kind: "limit", resetsAt: "2026-01-15T19:00:00.000Z" });
    await live.append(TURN_END);

    await live.setSeen(3);

    const stored = JSON.parse(await readFile(join(chatFolder(root, "ALPHA", "1", 1), "chat.json"), "utf8")) as unknown;
    expect(stored).toMatchObject({ seen: 3 });
    expect(stored).not.toHaveProperty("limitResetsAt");
  });
});

describe("the inactive mark of a chat", () => {
  const PERMISSION: ChatEvent = { kind: "permission", request: "p-1", permission: { toolCall: { title: "Edit" } } };
  const QUESTION: ChatEvent = { kind: "question", request: "q-1", question: { message: "Which one?" } };

  function recordFile(root: string): string {
    return join(chatFolder(root, "ALPHA", "1", 1), "chat.json");
  }

  it("stores the last seq and publishes one chat event, and a second mark writes and publishes nothing", async () => {
    const root = await tree();
    const { chats, events } = await world(root);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await live.append(TURN_END);
    await live.append(UPDATE);

    await live.setInactive();

    expect(live.chat).toMatchObject({ seq: 3, stateSeq: 2, inactive: 3, state: "needs-you" });
    expect(JSON.parse(await readFile(recordFile(root), "utf8"))).toMatchObject({ inactive: 3 });
    expect(events).toEqual([chatEvent(1, "working"), chatEvent(1, "needs-you"), chatEvent(1, "needs-you")]);
    const { ino } = await stat(recordFile(root));

    await live.setInactive();

    expect(events).toHaveLength(3);
    expect((await stat(recordFile(root))).ino).toBe(ino);
  });

  it("stays after a restart", async () => {
    const root = await tree();
    const live = await (await world(root)).chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await live.append(TURN_END);
    await live.setInactive();

    const restarted = await (await world(root)).chats.get("ALPHA", "ALPHA-1", 1);

    expect(restarted.chat).toMatchObject({ seq: 2, stateSeq: 2, inactive: 2 });
  });

  it("is passed by the next entry that moves the seq of the state", async () => {
    const { chats } = await world(await tree());
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await live.append(TURN_END);
    await live.setInactive();

    await live.append({ kind: "user", ...MESSAGE });

    expect(live.chat).toMatchObject({ seq: 3, stateSeq: 3, inactive: 2, state: "working" });
  });

  it.each<[string, ChatEvent[]]>([
    ["a turn runs", []],
    ["a permission request of a turn waits", [PERMISSION]],
    ["a question waits after the turn end", [TURN_END, QUESTION]],
    ["a job runs", [TURN_END, { kind: "background", job: true, ownTurn: false }]],
    ["an own turn runs", [TURN_END, { kind: "background", job: false, ownTurn: true }]],
    ["a subagent works", [TURN_END, SUBAGENTS]],
  ])("is refused with turn-running while %s, and writes and publishes nothing", async (_case, appended) => {
    const root = await tree();
    const { chats, events } = await world(root);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    for (const event of appended) await live.append(event);
    const published = events.length;
    const before = await readFile(recordFile(root), "utf8");

    const refused = live.setInactive();

    await expect(refused).rejects.toMatchObject({ code: "turn-running" });
    await expect(refused).rejects.toThrow("chat 1 of ALPHA-1");
    expect(live.chat).not.toHaveProperty("inactive");
    await expect(readFile(recordFile(root), "utf8")).resolves.toBe(before);
    expect(events).toHaveLength(published);
  });

  it("stores the last seq that a new open of the log finds after a failed append", async () => {
    const root = await tree();
    const { chats } = await world(root);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const log = logFile(root, "ALPHA", "1", 1);
    await chmod(log, 0o400);
    await expect(live.append(UPDATE)).rejects.toMatchObject({ code: "EACCES" });
    await chmod(log, 0o600);
    await appendFile(log, `${JSON.stringify({ seq: 2, at: TIMESTAMP, event: TURN_END })}\n`);

    await live.setInactive();

    expect(live.chat).toMatchObject({ seq: 2, stateSeq: 2, inactive: 2, state: "needs-you" });
  });

  it("comes down to the last seq of a log that lost lines with seen, so the next state passes it", async () => {
    const root = await tree();
    const live = await (await world(root)).chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await live.append(TURN_END);
    await live.append({ kind: "user", ...MESSAGE });
    await live.append(TURN_END);
    await live.setSeen(4);
    await live.setInactive();
    const log = logFile(root, "ALPHA", "1", 1);
    const kept = (await readFile(log, "utf8")).split("\n").slice(0, 2).join("\n");
    await writeFile(log, `${kept}\n`);
    const restarted = await (await world(root)).chats.get("ALPHA", "ALPHA-1", 1);

    await restarted.append({ kind: "user", ...MESSAGE });

    expect(restarted.chat).toMatchObject({ seq: 3, stateSeq: 3, seen: 2, inactive: 2 });
    await expect((await world(root)).chats.get("ALPHA", "ALPHA-1", 1)).resolves.toMatchObject({
      chat: { seen: 2, inactive: 2 },
    });
  });

  it("comes down alone to the last seq of a log that lost lines, when seen is not above it", async () => {
    const root = await tree();
    const live = await (await world(root)).chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await live.append(TURN_END);
    await live.setSeen(1);
    await live.append({ kind: "user", ...MESSAGE });
    await live.append(TURN_END);
    await live.setInactive();
    const log = logFile(root, "ALPHA", "1", 1);
    const kept = (await readFile(log, "utf8")).split("\n").slice(0, 2).join("\n");
    await writeFile(log, `${kept}\n`);
    const restarted = await (await world(root)).chats.get("ALPHA", "ALPHA-1", 1);

    await restarted.append({ kind: "user", ...MESSAGE });

    expect(restarted.chat).toMatchObject({ seq: 3, seen: 1, inactive: 2 });
    await expect((await world(root)).chats.get("ALPHA", "ALPHA-1", 1)).resolves.toMatchObject({
      chat: { seen: 1, inactive: 2 },
    });
  });

  it("is refused for a chat removed by hand", async () => {
    const root = await tree();
    const { chats } = await world(root);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await live.append(TURN_END);
    await rm(chatFolder(root, "ALPHA", "1", 1), { recursive: true });

    await expect(live.setInactive()).rejects.toMatchObject({ code: "chat-not-found" });
  });
});

describe("the seq of the state of a chat", () => {
  const PERMISSION: ChatEvent = { kind: "permission", request: "p-1", permission: { toolCall: { title: "Edit" } } };
  const QUESTION: ChatEvent = { kind: "question", request: "q-1", question: { message: "Which one?" } };

  it("is 0 for an empty log", async () => {
    const root = await tree();
    await createChat({ project: "ALPHA", root }, "ALPHA-1", INPUT);
    const { chats } = await world(root);

    const live = await chats.get("ALPHA", "ALPHA-1", 1);

    expect(live.chat).toMatchObject({ seq: 0, stateSeq: 0, state: "needs-you" });
  });

  it("is the seq of the turn end after a turn, and an update after it keeps it, also after a restart", async () => {
    const root = await tree();
    const { chats } = await world(root);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await live.append(UPDATE);

    expect(live.chat).toMatchObject({ seq: 2, stateSeq: 1 });

    await live.append(TURN_END);
    await live.append(UPDATE);

    expect(live.chat).toMatchObject({ seq: 4, stateSeq: 3 });
    const restarted = await world(root);
    await expect(restarted.chats.get("ALPHA", "ALPHA-1", 1)).resolves.toMatchObject({ chat: { seq: 4, stateSeq: 3 } });
  });

  it("moves at each permission request of a turn, also one that keeps the state", async () => {
    const { chats, events } = await world(await tree());
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);

    await live.append(PERMISSION);
    await live.append({ ...PERMISSION, request: "p-2" });

    expect(live.chat).toMatchObject({ seq: 3, stateSeq: 3, state: "needs-you" });
    expect(events).toEqual([chatEvent(1, "working"), chatEvent(1, "needs-you"), chatEvent(1, "needs-you")]);
  });

  it("moves at a question after the turn end, and publishes one chat event", async () => {
    const { chats, events } = await world(await tree());
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await live.append(TURN_END);

    await live.append(QUESTION);

    expect(live.chat).toMatchObject({ seq: 3, stateSeq: 3, state: "needs-you" });
    expect(events).toEqual([chatEvent(1, "working"), chatEvent(1, "needs-you"), chatEvent(1, "needs-you")]);
  });

  it("moves to a request line that a new open of the log finds after a failed append, and publishes it", async () => {
    const root = await tree();
    const { chats, events } = await world(root);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await live.append(TURN_END);
    const log = logFile(root, "ALPHA", "1", 1);
    await chmod(log, 0o400);
    await expect(live.append(UPDATE)).rejects.toMatchObject({ code: "EACCES" });
    await chmod(log, 0o600);
    await appendFile(log, `${JSON.stringify({ seq: 3, at: TIMESTAMP, event: { ...PERMISSION, permission: {} } })}\n`);

    await live.append(UPDATE);

    expect(live.chat).toMatchObject({ seq: 4, stateSeq: 3, state: "needs-you" });
    expect(events).toEqual([chatEvent(1, "working"), chatEvent(1, "needs-you"), chatEvent(1, "needs-you")]);
  });

  it("publishes when a new open of the log finds it lower, also when the state stays", async () => {
    const root = await tree();
    const { chats, events } = await world(root);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await live.append(TURN_END);
    await live.append(QUESTION);
    const log = logFile(root, "ALPHA", "1", 1);
    const kept = (await readFile(log, "utf8")).split("\n").slice(0, 2).join("\n");
    await chmod(log, 0o400);
    await expect(live.append(UPDATE)).rejects.toMatchObject({ code: "EACCES" });
    await chmod(log, 0o600);
    await writeFile(log, `${kept}\n`);

    await live.setSeen(0);

    expect(live.chat).toMatchObject({ seq: 2, stateSeq: 2, state: "needs-you" });
    expect(events).toHaveLength(4);
    expect(events.at(-1)).toEqual(chatEvent(1, "needs-you"));
  });

  it("moves at each change of the limit of a stopped chat, and publishes the limit", async () => {
    const { chats, events } = await world(await tree());
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await live.append({ kind: "failed", reason: "The agent process ended with exit code 1" });
    const failed = chatEvent(1, "failed");

    await live.append({ kind: "limit" });
    await live.append({ kind: "limit", resetsAt: "2026-01-15T19:00:00.000Z" });
    await live.append({ kind: "limit", resetsAt: "2026-01-15T19:00:00.000Z" });
    await live.append({ kind: "limit", resetsAt: "2026-01-16T00:20:00.000Z" });

    expect(live.chat).toMatchObject({ seq: 6, stateSeq: 6, state: "failed", limit: { resetsAt: "2026-01-16T00:20:00.000Z" } });
    expect(events.slice(2)).toEqual([
      { ...failed, limit: {} },
      { ...failed, limit: { resetsAt: "2026-01-15T19:00:00.000Z" } },
      { ...failed, limit: { resetsAt: "2026-01-16T00:20:00.000Z" } },
    ]);
  });

  it("does not move at a limit or its clear while the agent works", async () => {
    const { chats, events } = await world(await tree());
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);

    await live.append({ kind: "limit" });
    await live.append({ kind: "limit-cleared" });

    expect(live.chat).toMatchObject({ seq: 3, stateSeq: 1, state: "working" });
    expect(events).toEqual([chatEvent(1, "working")]);
  });
});

describe("loading a chat", () => {
  it("gives the same chat, seq and status after a restart, through get and through list", async () => {
    const root = await tree();
    const first = await world(root);
    const live = await first.chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await live.append(TURN_END);

    const byGet = await (await world(root)).chats.get("ALPHA", "ALPHA-1", 1);
    const byList = await (await world(root)).chats.list("ALPHA", "ALPHA-1");

    expect(byGet.chat).toEqual(live.chat);
    expect(byGet.fold).toEqual(live.fold);
    expect(byList.chats.map((listed) => listed.chat)).toEqual([live.chat]);
    expect(byList.diagnostics).toEqual([]);
  });

  it("opens the log one time for two gets of one chat", async () => {
    const root = await tree();
    await (await world(root)).chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const { chats } = await world(root);
    const before = engineLog.opens;

    const [one, two] = await Promise.all([chats.get("ALPHA", "ALPHA-1", 1), chats.get("ALPHA", "ALPHA-1", 1)]);

    expect(one).toBe(two);
    expect(engineLog.opens - before).toBe(1);
    await expect(chats.get("ALPHA", "ALPHA-1", 1)).resolves.toBe(one);
  });

  it("keeps nothing of a load that failed", async () => {
    const root = await tree();
    await (await (await world(root)).chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE)).append(TURN_END);
    const { chats } = await world(root);
    const record = join(chatFolder(root, "ALPHA", "1", 1), "chat.json");
    const text = await readFile(record, "utf8");

    await writeFile(record, "{", "utf8");
    await expect(chats.get("ALPHA", "ALPHA-1", 1)).rejects.toMatchObject({ code: "chat-unreadable" });
    await writeFile(record, text, "utf8");

    await expect(chats.get("ALPHA", "ALPHA-1", 1)).resolves.toMatchObject({ chat: { seq: 2, state: "needs-you" } });
  });

  it("reports the lines of a log that hold no entry", async () => {
    const root = await tree();
    await (await (await world(root)).chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE)).append(TURN_END);
    const log = logFile(root, "ALPHA", "1", 1);
    await appendFile(log, "not an entry\n");
    const { chats } = await world(root);

    const live = await chats.get("ALPHA", "ALPHA-1", 1);

    expect(live.chat.seq).toBe(2);
    expect(live.diagnostics).toMatchObject([{ code: "chat-file-unreadable", path: log, line: 3 }]);
    await expect(chats.list("ALPHA", "ALPHA-1")).resolves.toMatchObject({
      diagnostics: [{ code: "chat-file-unreadable", path: log, line: 3 }],
    });
  });
});

describe("the answers of the agent in a chat", () => {
  it("gives the messages after the last answer, after each append and after a restart", async () => {
    const root = await tree();
    const live = await (await world(root)).chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    expect([live.answered, live.unanswered]).toEqual([false, [{ text: MESSAGE.text }]]);

    await live.append({ kind: "update", update: { sessionUpdate: "available_commands_update" } });
    await live.append({ kind: "turn-end", stopReason: "cancelled" });
    await live.append({ kind: "user", text: "Add a printer", client: "web" });
    expect([live.answered, live.unanswered]).toEqual([false, [{ text: MESSAGE.text }, { text: "Add a printer" }]]);

    await live.append(UPDATE);
    expect([live.answered, live.unanswered]).toEqual([true, []]);
    await live.append(TURN_END);
    await live.append({ kind: "user", text: "Add a lexer", client: "web" });
    await live.append({ kind: "failed", reason: "No agent here" });

    const loaded = await (await world(root)).chats.get("ALPHA", "ALPHA-1", 1);
    expect([loaded.answered, loaded.unanswered]).toEqual([true, [{ text: "Add a lexer" }]]);
  });

  it("takes back the messages of a cancelled turn once the agent has answered, also after a restart", async () => {
    const root = await tree();
    const live = await (await world(root)).chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await live.append(TURN_END);
    await live.append({ kind: "user", text: "Delete the build folder", client: "web" });
    await live.append({ kind: "turn-end", stopReason: "cancelled" });
    expect([live.answered, live.unanswered]).toEqual([true, []]);

    await live.append({ kind: "user", text: "Add a lexer", client: "web" });
    await live.append({ kind: "interrupted" });

    const loaded = await (await world(root)).chats.get("ALPHA", "ALPHA-1", 1);
    expect([loaded.answered, loaded.unanswered]).toEqual([true, [{ text: "Add a lexer" }]]);
  });

  it("takes no output that came while the session opened for an answer, also after a restart", async () => {
    const root = await tree();
    const live = await (await world(root)).chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);

    await live.append({ kind: "update", update: { sessionUpdate: "agent_message_chunk" }, opening: true });

    const loaded = await (await world(root)).chats.get("ALPHA", "ALPHA-1", 1);
    for (const chat of [live, loaded]) {
      expect([chat.answered, chat.unanswered]).toEqual([false, [{ text: MESSAGE.text }]]);
    }
  });

  it.each([
    ["the last message", 0, [MESSAGE.text, "/clear"]],
    ["the message before the ones that came after it", 1, [MESSAGE.text, "Add a lexer"]],
    ["no message when the log holds fewer messages", 3, [MESSAGE.text, "/clear", "Add a lexer"]],
  ])("drops %s at a refused command, also after a restart", async (_case, unsent, left) => {
    const root = await tree();
    const live = await (await world(root)).chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await live.append({ kind: "user", text: "/clear", client: "web" });
    await live.append({ kind: "user", text: "Add a lexer", client: "web" });

    await live.append({ kind: "failed", reason: "Invalid request", unsent });

    const loaded = await (await world(root)).chats.get("ALPHA", "ALPHA-1", 1);
    for (const chat of [live, loaded]) {
      expect([chat.answered, chat.unanswered.map((message) => message.text)]).toEqual([false, left]);
    }
  });

  it("loads a log whose events hold fields of another shape, and takes them for no answer and no message", async () => {
    const root = await tree();
    await (await world(root)).chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const at = "2026-01-01T00:00:00.000Z";
    const lines = [
      { kind: "update", update: null },
      { kind: "update" },
      { kind: "update", update: "agent_message_chunk" },
      { kind: "failed", reason: "Invalid request", unsent: "0" },
      { kind: "user", text: 7, client: "web" },
    ].map((event, index) => `${JSON.stringify({ seq: index + 2, at, event })}\n`);
    await appendFile(logFile(root, "ALPHA", "1", 1), lines.join(""));
    const { chats } = await world(root);

    const live = await chats.get("ALPHA", "ALPHA-1", 1);

    expect([live.answered, live.unanswered]).toEqual([false, [{ text: MESSAGE.text }]]);
    expect(live.chat.state).toBe("needs-you");
    await expect(chats.list("ALPHA", "ALPHA-1")).resolves.toMatchObject({ chats: [live], diagnostics: [] });
  });

  it("keeps the files of each message, with no files key for a message with none, and clears them with the texts", async () => {
    const root = await tree();
    const live = await (await world(root)).chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const files: ChatFile[] = [
      { kind: "image", mediaType: "image/png", id: "3c9e1a7b-2d4f-4b6a-9e8c-5f1d2a3b4c6e", name: "shot.png", size: 120 },
      { kind: "text", mediaType: "text/plain", id: "7a2b4c6d-8e1f-4a3b-8c5d-9e0f1a2b3c4d", name: "notes.txt", size: 0 },
    ];

    await live.append({ kind: "user", text: "", client: "web", files });
    const loaded = await (await world(root)).chats.get("ALPHA", "ALPHA-1", 1);

    expect(live.unanswered).toStrictEqual([{ text: MESSAGE.text }, { text: "", files }]);
    expect(loaded.unanswered).toStrictEqual([{ text: MESSAGE.text }, { text: "", files }]);
    await live.append(UPDATE);
    expect(live.unanswered).toEqual([]);
  });

  it("keeps only the files of a log entry that have the shape of a stored file", async () => {
    const root = await tree();
    await (await world(root)).chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const valid = { kind: "text", mediaType: "text/plain", id: "7a2b4c6d-8e1f-4a3b-8c5d-9e0f1a2b3c4d", name: "notes.txt", size: 9 };
    const files = [
      null,
      "notes.txt",
      [valid],
      { ...valid, id: 7 },
      { ...valid, name: 7 },
      { ...valid, mediaType: null },
      { ...valid, kind: "video" },
      { ...valid, size: -1 },
      { ...valid, size: 1.5 },
      { ...valid, size: "9" },
      { ...valid, extra: true },
      valid,
    ];
    const lines = [
      { kind: "user", text: "Read the notes", client: "web", files },
      { kind: "user", text: "And these", client: "web", files: "notes.txt" },
    ].map((event, index) => `${JSON.stringify({ seq: index + 2, at: "2026-01-01T00:00:00.000Z", event })}\n`);
    await appendFile(logFile(root, "ALPHA", "1", 1), lines.join(""));

    const live = await (await world(root)).chats.get("ALPHA", "ALPHA-1", 1);

    expect(live.unanswered).toStrictEqual([
      { text: MESSAGE.text },
      { text: "Read the notes", files: [valid, valid] },
      { text: "And these" },
    ]);
  });

  it.each([
    ["a turn end", TURN_END],
    ["a permission request", { kind: "permission", request: "r-1", permission: {} }],
    ["a question", { kind: "question", request: "r-2", question: {} }],
    ...["agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update", "plan"].map((kind) => [
      `an update ${kind}`,
      { kind: "update", update: { sessionUpdate: kind } },
    ]),
  ] as [string, ChatEvent][])("takes %s for an answer", async (_name, event) => {
    const live = await (await world(await tree())).chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);

    await live.append(event);

    expect([live.answered, live.unanswered]).toEqual([true, []]);
  });
});

describe("recovering a chat that an earlier daemon left in a turn or with an open request", () => {
  const PERMISSION: ChatEvent = { kind: "permission", request: "r-1", permission: { toolCall: { toolCallId: "c-1" } } };
  const QUESTION: ChatEvent = { kind: "question", request: "r-2", question: { message: "Which parser?" } };
  const INTERRUPTED: ChatEvent = { kind: "interrupted" };

  /** Writes chat 1 of ALPHA-1 with `events` through one daemon, and gives a new daemon over the tree. */
  async function planted(events: ChatEvent[]) {
    const root = await tree();
    const before = await world(root);
    const live = await before.chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    for (const event of events) await live.append(event);
    const errors: string[] = [];
    const after = await world(root, (host) => host, { write: (text: string) => errors.push(text) });
    return { ...after, root, errors };
  }

  async function logOfChat(root: string): Promise<ChatEvent[]> {
    return (await logEntries(logFile(root, "ALPHA", "1", 1))).map((entry) => entry.event);
  }

  it("interrupts a log that ends during a turn at the first get, and publishes the change of state", async () => {
    const { chats, events, root } = await planted([UPDATE]);

    const live = await chats.get("ALPHA", "ALPHA-1", 1);

    expect(live.chat.state).toBe("needs-you");
    expect(await logOfChat(root)).toEqual([{ kind: "user", ...MESSAGE }, UPDATE, INTERRUPTED]);
    expect(events).toEqual([chatEvent(1, "needs-you")]);
    await chats.get("ALPHA", "ALPHA-1", 1);
    expect(await logOfChat(root)).toHaveLength(3);
  });

  it.each<[string, ChatEvent]>([
    ["a job", { kind: "background", job: true, ownTurn: false }],
    ["an own turn", { kind: "background", job: false, ownTurn: true }],
    ["a subagent that works", SUBAGENTS],
  ])("interrupts a log that ends with %s, and publishes the change of state", async (_case, active) => {
    const { chats, events, root } = await planted([active, TURN_END]);

    const live = await chats.get("ALPHA", "ALPHA-1", 1);

    expect(live.chat.state).toBe("needs-you");
    expect(live.fold).toEqual(CHAT_START);
    expect((await logOfChat(root)).at(-1)).toEqual(INTERRUPTED);
    expect(events).toEqual([chatEvent(1, "needs-you")]);
  });

  it("writes nothing for a log whose background event cleared both values", async () => {
    const { chats, root } = await planted([{ kind: "background", job: true, ownTurn: false }, TURN_END, { kind: "background", job: false, ownTurn: false }]);

    await chats.get("ALPHA", "ALPHA-1", 1);

    expect((await logOfChat(root)).at(-1)).toEqual({ kind: "background", job: false, ownTurn: false });
  });

  it("resolves each open request as cancelled with no client, then interrupts, through list", async () => {
    const { chats, root } = await planted([PERMISSION, QUESTION, TURN_END, { kind: "user", ...MESSAGE }, PERMISSION]);

    const { chats: listed } = await chats.list("ALPHA", "ALPHA-1");

    expect(listed[0]?.fold).toEqual(CHAT_START);
    expect((await logOfChat(root)).slice(-3)).toEqual([
      PERMISSION,
      { kind: "permission-resolved", request: "r-1", outcome: { outcome: "cancelled" } },
      INTERRUPTED,
    ]);
  });

  it("resolves an open request outside a turn, and a question", async () => {
    const { chats, root } = await planted([TURN_END, QUESTION]);

    await chats.get("ALPHA", "ALPHA-1", 1);

    expect((await logOfChat(root)).slice(-2)).toEqual([
      { kind: "question-resolved", request: "r-2", answer: { action: "cancel" } },
      INTERRUPTED,
    ]);
  });

  it.each([
    ["a turn end", [TURN_END]],
    ["a failure", [{ kind: "failed", reason: "The agent process ended with exit code 1" }]],
  ] as [string, ChatEvent[]][])("writes nothing to a log that ends with %s", async (_name, ended) => {
    const { chats, root, events } = await planted(ended);

    await chats.get("ALPHA", "ALPHA-1", 1);

    expect(await logOfChat(root)).toEqual([{ kind: "user", ...MESSAGE }, ...ended]);
    expect(events).toEqual([]);
  });

  it("keeps the chat as on disk when a write fails, reports the fault, and interrupts it at the next interrupt", async () => {
    const { chats, root, errors } = await planted([]);
    failNextAppend();

    const live = await chats.get("ALPHA", "ALPHA-1", 1);

    expect(live.chat.state).toBe("working");
    expect(errors).toEqual(["tasma-daemon: chat 1 of ALPHA-1: the disk is gone\n"]);
    await live.interrupt();
    expect(await logOfChat(root)).toEqual([{ kind: "user", ...MESSAGE }, INTERRUPTED]);
    expect(live.chat.state).toBe("needs-you");
  });
});

describe("listing the chats of a task", () => {
  it("gives them in number order, and reports a chat folder that has no record", async () => {
    const root = await tree();
    const { chats } = await world(root);
    await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const folder = chatFolder(root, "ALPHA", "1", 3);
    await mkdir(folder);

    const { chats: listed, diagnostics } = await (await world(root)).chats.list("ALPHA", "ALPHA-1");

    expect(listed.map((live) => live.chat.chat)).toEqual([1, 2]);
    expect(diagnostics).toMatchObject([{ code: "chat-file-unreadable", path: join(folder, "chat.json") }]);
  });

  it("gives a loaded chat as its handle", async () => {
    const { chats } = await world(await tree());
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);

    const { chats: listed } = await chats.list("ALPHA", "ALPHA-1");

    expect(listed).toHaveLength(1);
    expect(listed[0]).toBe(live);
  });

  it("gives an empty list for a task with no chat", async () => {
    const { chats } = await world(await tree());

    await expect(chats.list("ALPHA", "ALPHA-2")).resolves.toEqual({ chats: [], diagnostics: [] });
  });

  it("leaves out and reports a chat whose log cannot be opened, by the chat folder for a fault that names no path", async () => {
    const root = await tree();
    const first = await world(root);
    await first.chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await first.chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const { chats } = await world(root);

    engineLog.openFault = new TaskStoreError("chat-unreadable", "the event log changed under this chat", "/srv/alpha/log");
    const refused = await chats.list("ALPHA", "ALPHA-1");
    engineLog.openFault = new Error("the disk is gone");
    const faulted = await chats.list("ALPHA", "ALPHA-1");

    expect(refused.chats.map((live) => live.chat.chat)).toEqual([2]);
    expect(refused.diagnostics).toEqual([
      { code: "chat-file-unreadable", message: "the event log changed under this chat", path: "/srv/alpha/log" },
    ]);
    expect(faulted.chats.map((live) => live.chat.chat)).toEqual([2]);
    expect(faulted.diagnostics).toEqual([
      { code: "chat-file-unreadable", message: "this chat cannot be read: the disk is gone", path: chatFolder(root, "ALPHA", "1", 1) },
    ]);
  });
});

describe("a rename of the project of a live chat", () => {
  it("moves the handle to the new tag, which appends into the renamed project", async () => {
    const root = await tree();
    await plant(taskFile(root, "GAMMA", "GAMMA-1"), taskText("GAMMA-1"));
    const { chats, events, server } = await world(root);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const other = await chats.create("GAMMA", "GAMMA-1", INPUT, MESSAGE);

    expect((await send(server, "POST", "/projects/ALPHA/rename", { tag: "BETA" })).status).toBe(200);
    await live.append(TURN_END);

    expect(live.chat).toMatchObject({ task: "BETA-1", chat: 1, seq: 2, state: "needs-you" });
    expect((await logEntries(logFile(root, "BETA", "1", 1))).map((entry) => entry.seq)).toEqual([1, 2]);
    expect(events.at(-1)).toEqual({ ...chatEvent(1, "needs-you"), tag: "BETA", task: "BETA-1" });
    await expect(chats.get("BETA", "BETA-1", 1)).resolves.toBe(live);
    await expect(chats.get("ALPHA", "ALPHA-1", 1)).rejects.toMatchObject({ code: "project-not-found" });
    expect(other.chat.task).toBe("GAMMA-1");
    await expect(chats.get("GAMMA", "GAMMA-1", 1)).resolves.toBe(other);
  });

  it("makes an append called after the engine rename wait, and land in the renamed project", async () => {
    const root = await tree();
    const held = holding("rename", "after");
    const { chats, server } = await world(root, held.wrap);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);

    const renaming = send(server, "POST", "/projects/ALPHA/rename", { tag: "BETA" });
    await held.reached;
    const appending = live.append(TURN_END);
    held.release();

    expect((await renaming).status).toBe(200);
    await expect(appending).resolves.toMatchObject({ seq: 2 });
    expect((await logEntries(logFile(root, "BETA", "1", 1))).map((entry) => entry.seq)).toEqual([1, 2]);
  });

  it("makes a delete of the task right after the rename wait for an append that waited for the rename", async () => {
    const root = await tree();
    const held = holding("rename", "after");
    const { chats, writes, server } = await world(root, held.wrap);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const asked = watchTurns(writes);
    const write = gate();
    engineLog.appendsWait = write.wait;

    const renaming = send(server, "POST", "/projects/ALPHA/rename", { tag: "BETA" });
    await held.reached;
    const appending = live.append(TURN_END);
    held.release();
    expect((await renaming).status).toBe(200);
    const deleting = send(server, "DELETE", "/projects/BETA/tasks/BETA-1");
    // The append asks for these turns again once the rename ends, and the delete asks for them after it.
    const deleteTurn = taskKey("BETA", "BETA-1");
    await until(() => asked().filter((keys) => keys.includes(deleteTurn)).length === 2, "the delete asked for its turns");
    write.open();

    await expect(appending).resolves.toMatchObject({ seq: 2 });
    expect((await deleting).status).toBe(200);
    await expect(live.append(UPDATE)).rejects.toMatchObject({ code: "chat-not-found" });
  });

  it("gives two appends called during the rename their seq in the order of the calls", async () => {
    const root = await tree();
    const held = holding("rename", "before");
    let second: Promise<ChatEntry> | undefined;
    // The rename reads its project back under the new tag after its hook, so the
    // second append comes for the new tag while the first one still waits for
    // the old tag.
    const wrap = (inner: ProjectHost): ProjectHost => {
      const host = held.wrap(inner);
      return {
        ...host,
        async open(tag) {
          if (tag === "BETA") second ??= live.append(TURN_END);
          return host.open(tag);
        },
      };
    };
    const { chats, server } = await world(root, wrap);
    const live: LiveChat = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);

    const renaming = send(server, "POST", "/projects/ALPHA/rename", { tag: "BETA" });
    await held.reached;
    const first = live.append(UPDATE);
    held.release();

    expect((await renaming).status).toBe(200);
    await expect(first).resolves.toMatchObject({ seq: 2, event: UPDATE });
    await expect(second).resolves.toMatchObject({ seq: 3, event: TURN_END });
    const entries = await logEntries(logFile(root, "BETA", "1", 1));
    expect(entries.map((entry) => entry.event.kind)).toEqual(["user", "update", "turn-end"]);
  });

  it("gives the moved handle to a get of the new tag that waited behind the rename", async () => {
    const root = await tree();
    const held = holding("rename", "after");
    const { chats, writes, server } = await world(root, held.wrap);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const opened = engineLog.opens;
    const asked = watchTurns(writes);

    const renaming = send(server, "POST", "/projects/ALPHA/rename", { tag: "BETA" });
    await held.reached;
    const getting = chats.get("BETA", "BETA-1", 1);
    await until(() => asked().some((keys) => keys.includes(taskKey("BETA", "BETA-1"))), "the get asked for its turns");
    held.release();

    expect((await renaming).status).toBe(200);
    await expect(getting).resolves.toBe(live);
    expect(engineLog.opens).toBe(opened);
  });

  it("makes a handle refuse that a moved handle takes the place of", async () => {
    const root = await tree();
    await plant(taskFile(root, "BETA", "BETA-1"), taskText("BETA-1"));
    const { chats } = await world(root);
    const moved = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const replaced = await chats.create("BETA", "BETA-1", INPUT, MESSAGE);

    chats.projectRenamed("ALPHA", "BETA");

    await expect(replaced.append(UPDATE)).rejects.toMatchObject({ code: "chat-not-found" });
    await expect(chats.get("BETA", "BETA-1", 1)).resolves.toBe(moved);
  });
});

describe("the files of a chat", () => {
  const PROJECT_INPUT = { title: "Plan the release", agent: "claude", folder: "/srv/alpha" } as const;

  const TEXT = Buffer.from("Plan the spring release.\n");

  const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);

  const FILES: IncomingFile[] = [
    { name: "chart.png", bytes: PNG, kind: { kind: "image", mediaType: "image/png" } },
    { name: "notes.txt", bytes: TEXT, kind: { kind: "text", mediaType: "text/plain" } },
  ];

  const STORED: ChatFile[] = [
    { kind: "image", mediaType: "image/png", id: expect.any(String) as string, name: "chart.png", size: PNG.length },
    { kind: "text", mediaType: "text/plain", id: expect.any(String) as string, name: "notes.txt", size: TEXT.length },
  ];

  it("stores the files of a task chat in order, in the turns of the chat, and gives them as the user event names them", async () => {
    const root = await tree();
    const { chats, writes } = await world(root);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const asked = watchTurns(writes);

    const stored = await live.storeFiles(FILES);

    expect(stored).toEqual(STORED);
    await expect(storedBytes(chatFolder(root, "ALPHA", "1", 1), stored)).resolves.toEqual([PNG, TEXT]);
    expect(asked()).toEqual([["ALPHA", taskKey("ALPHA", "ALPHA-1")]]);
  });

  it("stores under the new tag and the new task id after a rename of the project", async () => {
    const root = await tree();
    const { chats, server } = await world(root);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    expect((await send(server, "POST", "/projects/ALPHA/rename", { tag: "BETA" })).status).toBe(200);

    const stored = await live.storeFiles(FILES);

    await expect(storedBytes(chatFolder(root, "BETA", "1", 1), stored)).resolves.toEqual([PNG, TEXT]);
  });

  it("refuses with chat-not-found after a delete of the task, and stores nothing", async () => {
    const root = await tree();
    const { chats, server } = await world(root);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    expect((await send(server, "DELETE", "/projects/ALPHA/tasks/ALPHA-1")).status).toBe(200);

    await expect(live.storeFiles(FILES)).rejects.toMatchObject({ code: "chat-not-found" });
    await expect(stat(chatFolder(root, "ALPHA", "1", 1))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps the files stored before a failed store", async () => {
    const root = await tree();
    const { chats } = await world(root);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    engineLog.storeFault = new Error("the disk is full");
    engineLog.storesBeforeFault = 1;

    await expect(live.storeFiles(FILES)).rejects.toThrow("the disk is full");

    const folders = await readdir(join(chatFolder(root, "ALPHA", "1", 1), "attachments"));
    expect(folders).toHaveLength(1);
    await expect(readdir(join(chatFolder(root, "ALPHA", "1", 1), "attachments", folders[0]!))).resolves.toEqual(["chart.png"]);
  });

  it("stores the files of the first message of a project chat, and its first user event names them", async () => {
    const root = await tree();
    const { chats } = await world(root);

    const live = await chats.createProjectChat("ALPHA", PROJECT_INPUT, { ...MESSAGE, files: FILES });

    const [entry] = await logEntries(projectLogFile(root, "ALPHA", 1));
    expect(entry?.event).toEqual({ kind: "user", ...MESSAGE, files: STORED });
    expect(live.chat).toMatchObject({ chat: 1, seq: 1, state: "working" });
    await expect(storedBytes(projectChatFolder(root, "ALPHA", 1), filesOf(entry?.event))).resolves.toEqual([PNG, TEXT]);
  });

  it("writes no files key in the user event of a message with no files", async () => {
    const root = await tree();
    const { chats } = await world(root);

    await chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);
    await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);

    for (const path of [projectLogFile(root, "ALPHA", 1), logFile(root, "ALPHA", "1", 1)]) {
      const [entry] = await logEntries(path);
      expect(Object.keys(entry!.event)).toEqual(["kind", "text", "client"]);
    }
  });

  it("refuses the create of a project chat with the fault of a store, and leaves the chat with an empty log", async () => {
    const root = await tree();
    const { chats, events } = await world(root);
    engineLog.storeFault = new Error("the disk is full");

    await expect(chats.createProjectChat("ALPHA", PROJECT_INPUT, { ...MESSAGE, files: FILES })).rejects.toThrow("the disk is full");

    expect(events).toEqual([]);
    const live = await chats.getProjectChat("ALPHA", 1);
    expect(live.chat).toMatchObject({ chat: 1, seq: 0 });
  });
});

describe("work in the turns of a chat", () => {
  it("runs after the writes called before it, in the turns of the task chat, with the tag", async () => {
    const { chats, writes } = await world(await tree());
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const asked = watchTurns(writes);
    const write = gate();
    engineLog.appendsWait = write.wait;
    const seen: { tag: string; seq: number }[] = [];

    const appending = live.append(UPDATE);
    const working = live.inTurns(async (tag) => {
      seen.push({ tag, seq: live.chat.seq });
      return 7;
    });
    expect(await stillPending(working)).toBe(true);
    write.open();

    await expect(working).resolves.toBe(7);
    await appending;
    expect(seen).toEqual([{ tag: "ALPHA", seq: 2 }]);
    expect(asked()).toEqual([["ALPHA", taskKey("ALPHA", "ALPHA-1")], ["ALPHA", taskKey("ALPHA", "ALPHA-1")]]);
  });

  it("takes the turn of the tag alone for a project chat", async () => {
    const { chats, writes } = await world(await tree());
    const live = await chats.createProjectChat("ALPHA", { title: "Plan", agent: "codex", folder: "/srv/alpha" }, MESSAGE);
    const asked = watchTurns(writes);

    await expect(live.inTurns(async (tag) => tag)).resolves.toBe("ALPHA");

    expect(asked()).toEqual([["ALPHA"]]);
  });

  it("gives the new tag to work that waited behind a rename of the project", async () => {
    const root = await tree();
    const held = holding("rename", "after");
    const { chats, server } = await world(root, held.wrap);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);

    const renaming = send(server, "POST", "/projects/ALPHA/rename", { tag: "BETA" });
    await held.reached;
    const working = live.inTurns(async (tag) => tag);
    held.release();

    expect((await renaming).status).toBe(200);
    await expect(working).resolves.toBe("BETA");
  });

  it("refuses with chat-not-found after a delete of the project, and does not run the work", async () => {
    const { chats, server } = await world(await tree());
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const work = vi.fn(async () => undefined);

    expect((await send(server, "DELETE", "/projects/ALPHA")).status).toBe(200);

    await expect(live.inTurns(work)).rejects.toMatchObject({ code: "chat-not-found" });
    expect(work).not.toHaveBeenCalled();
  });

  it("makes the handle refuse once the work finds the chat gone, and keeps it after another fault", async () => {
    const { chats } = await world(await tree());
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);

    await expect(live.inTurns(() => Promise.reject(new Error("the disk is full")))).rejects.toThrow("the disk is full");
    await expect(live.append(UPDATE)).resolves.toMatchObject({ seq: 2 });

    const gone = new TaskStoreError("project-not-found", "there is no directory for this project");
    await expect(live.inTurns(() => Promise.reject(gone))).rejects.toBe(gone);
    await expect(live.append(UPDATE)).rejects.toMatchObject({ code: "chat-not-found" });
  });
});

describe("a delete under a live chat", () => {
  it("makes the handle refuse with chat-not-found after a delete of its project", async () => {
    const { chats, server } = await world(await tree());
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);

    expect((await send(server, "DELETE", "/projects/ALPHA")).status).toBe(200);

    await expect(live.append(UPDATE)).rejects.toMatchObject({ code: "chat-not-found" });
    await expect(live.setSession("session-7")).rejects.toMatchObject({ code: "chat-not-found" });
    await expect(live.read(0)).rejects.toMatchObject({ code: "chat-not-found" });
  });

  it("makes the handles of the deleted task alone refuse after a delete of a task", async () => {
    const { chats, server } = await world(await tree());
    const deleted = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const kept = await chats.create("ALPHA", "ALPHA-2", INPUT, MESSAGE);

    expect((await send(server, "DELETE", "/projects/ALPHA/tasks/ALPHA-1")).status).toBe(200);

    await expect(deleted.append(UPDATE)).rejects.toMatchObject({ code: "chat-not-found" });
    await expect(kept.append(UPDATE)).resolves.toMatchObject({ seq: 2 });
    await expect(chats.get("ALPHA", "ALPHA-1", 1)).rejects.toMatchObject({ code: "task-not-found" });
  });

  it("makes a delete of a task under the new tag wait for the rename, and then removes the moved handle", async () => {
    const root = await tree();
    const held = holding("rename", "after");
    let deletes: MockInstance | undefined;
    const wrap = (inner: ProjectHost): ProjectHost => {
      const host = held.wrap(inner);
      return {
        ...host,
        async open(tag) {
          const opened = await host.open(tag);
          if (tag === "BETA") deletes ??= vi.spyOn(opened.index, "deleteTask");
          return opened;
        },
      };
    };
    const { chats, writes, server } = await world(root, wrap);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const asked = watchTurns(writes);

    const renaming = send(server, "POST", "/projects/ALPHA/rename", { tag: "BETA" });
    await held.reached;
    const deleting = send(server, "DELETE", "/projects/BETA/tasks/BETA-1");
    await until(() => asked().some((keys) => keys.includes(taskKey("BETA", "BETA-1"))), "the delete asked for its turns");

    expect(deletes?.mock.calls).toEqual([]);
    held.release();
    expect((await renaming).status).toBe(200);
    expect((await deleting).status).toBe(200);
    await expect(chats.get("BETA", "BETA-1", 1)).rejects.toMatchObject({ code: "task-not-found" });
    await expect(live.append(UPDATE)).rejects.toMatchObject({ code: "chat-not-found" });
  });

  it("refuses a get that waited behind a delete of the project, and keeps nothing of it", async () => {
    const root = await tree();
    await (await world(root)).chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const held = holding("remove", "before");
    const { chats, writes, server } = await world(root, held.wrap);
    const asked = watchTurns(writes);

    const removing = send(server, "DELETE", "/projects/ALPHA");
    await held.reached;
    const getting = chats.get("ALPHA", "ALPHA-1", 1);
    await until(() => asked().some((keys) => keys.includes(taskKey("ALPHA", "ALPHA-1"))), "the get asked for its turns");
    held.release();

    await expect(getting).rejects.toMatchObject({ code: "project-not-found" });
    expect((await removing).status).toBe(200);
    // A project, a task and a chat under the same names again.
    await plant(taskFile(root, "ALPHA", "ALPHA-1"), taskText("ALPHA-1"));
    await createChat({ project: "ALPHA", root }, "ALPHA-1", { ...INPUT, step: "dev:again" });
    await expect(chats.get("ALPHA", "ALPHA-1", 1)).resolves.toMatchObject({ chat: { step: "dev:again", seq: 0 } });
  });
});

describe("waiting for the next entry of a chat", () => {
  it("ends a wait at an append, and holds a wait that starts after it", async () => {
    const { chats } = await world(await tree());
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    // The append of the create releases in the next turn of the event loop.
    await new Promise((resolve) => setImmediate(resolve));
    const waited = live.wait();

    expect(await stillPending(waited)).toBe(true);
    await live.append(UPDATE);

    expect(await stillPending(waited)).toBe(false);
    expect(await stillPending(live.wait())).toBe(true);
  });

  it("ends a wait when a new open of the log finds the line of a failed append", async () => {
    const root = await tree();
    const { chats } = await world(root);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const log = logFile(root, "ALPHA", "1", 1);
    await chmod(log, 0o400);
    await expect(live.append(UPDATE)).rejects.toMatchObject({ code: "EACCES" });
    await chmod(log, 0o600);
    await appendFile(log, `${JSON.stringify({ seq: 2, at: TIMESTAMP, event: UPDATE })}\n`);
    const waited = live.wait();
    expect(await stillPending(waited)).toBe(true);

    failNextAppend();
    await expect(live.append(TURN_END)).rejects.toThrow("the disk is gone");

    expect(await stillPending(waited)).toBe(false);
    expect(live.chat.seq).toBe(2);
  });

  it("ends every wait at a close, and makes a wait resolve at once for a chat loaded after it", async () => {
    const root = await tree();
    const { chats } = await world(root);
    const live = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    await createChat({ project: "ALPHA", root }, "ALPHA-2", INPUT);
    const waited = live.wait();

    chats.close();

    expect(await stillPending(waited)).toBe(false);
    expect(await stillPending(live.wait())).toBe(false);
    const later = await chats.get("ALPHA", "ALPHA-2", 1);
    expect(await stillPending(later.wait())).toBe(false);
  });
});

describe("a project chat", () => {
  const PROJECT_INPUT = { title: "Plan the release", agent: "claude", folder: "/srv/alpha" } as const;

  const PERMISSION: ChatEvent = { kind: "permission", request: "r-1", permission: { toolCall: { toolCallId: "c-1" } } };

  function projectChatEvent(chat: number, state: "working" | "needs-you", tag = "ALPHA"): FeedEvent {
    return { kind: "project-chat", tag, chat, state };
  }

  async function record(root: string, chat: number): Promise<unknown> {
    return JSON.parse(await readFile(join(projectChatFolder(root, "ALPHA", chat), "chat.json"), "utf8"));
  }

  it("is created as chat 1 and then 2 under chats/project, each with its user entry, and publishes project-chat", async () => {
    const root = await tree();
    const { chats, events } = await world(root);

    const first = await chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);
    const second = await chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);

    expect(first.chat).toEqual({
      chat: 1,
      ...PROJECT_INPUT,
      created: first.chat.created,
      seq: 1,
      stateSeq: 1,
      state: "working",
    });
    expect(first.tag).toBe("ALPHA");
    expect(second.chat.chat).toBe(2);
    for (const chat of [1, 2]) {
      expect((await logEntries(projectLogFile(root, "ALPHA", chat))).map((entry) => entry.event)).toEqual([
        { kind: "user", ...MESSAGE },
      ]);
    }
    expect(events).toEqual([projectChatEvent(1, "working"), projectChatEvent(2, "working")]);
  });

  it("gives chats 1 and 2 to two creates at one time", async () => {
    const { chats } = await world(await tree());

    const created = await Promise.all([
      chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE),
      chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE),
    ]);

    expect(created.map((live) => live.chat.chat).sort()).toEqual([1, 2]);
  });

  it("takes the turn of its tag alone for its create, its writes and its load", async () => {
    const root = await tree();
    const { chats, writes } = await world(root);
    const asked = watchTurns(writes);

    const live = await chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);
    await live.append(TURN_END);
    await live.setSeen(2);
    const restarted = await world(root);
    const askedAfterRestart = watchTurns(restarted.writes);
    await restarted.chats.getProjectChat("ALPHA", 1);

    expect(asked()).toEqual([["ALPHA"], ["ALPHA"], ["ALPHA"]]);
    expect(askedAfterRestart()).toEqual([["ALPHA"]]);
  });

  it("is a handle apart from the chat of a task with the same number", async () => {
    const { chats } = await world(await tree());

    const taskChat = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const projectChat = await chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);

    expect(projectChat.chat.chat).toBe(1);
    expect(projectChat).not.toBe(taskChat);
    expect(isProjectChat(projectChat)).toBe(true);
    expect(isProjectChat(taskChat)).toBe(false);
    await expect(chats.getProjectChat("ALPHA", 1)).resolves.toBe(projectChat);
    await expect(chats.get("ALPHA", "ALPHA-1", 1)).resolves.toBe(taskChat);
  });

  it("is the same handle for two gets, and is loaded from disk after a restart", async () => {
    const root = await tree();
    const before = await world(root);
    const live = await before.chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);
    await live.append(TURN_END);
    await expect(before.chats.getProjectChat("ALPHA", 1)).resolves.toBe(live);

    const { chats } = await world(root);
    const [one, other] = await Promise.all([chats.getProjectChat("ALPHA", 1), chats.getProjectChat("ALPHA", 1)]);

    expect(one).toBe(other);
    expect(one).not.toBe(live);
    expect(one.chat).toEqual({ ...live.chat });
    await expect(chats.getProjectChat("ALPHA", 1)).resolves.toBe(one);
  });

  it("refuses a malformed or missing chat number with chat-not-found, and a tag of no project", async () => {
    const { chats } = await world(await tree());

    await expect(chats.getProjectChat("ALPHA", 0)).rejects.toMatchObject({ code: "chat-not-found" });
    await expect(chats.getProjectChat("ALPHA", 4)).rejects.toMatchObject({ code: "chat-not-found" });
    await expect(chats.getProjectChat("NOPE", 1)).rejects.toMatchObject({ code: "project-not-found" });
    await expect(chats.createProjectChat("NOPE", PROJECT_INPUT, MESSAGE)).rejects.toMatchObject({ code: "project-not-found" });
    await expect(chats.createProjectChat("ALPHA", { ...PROJECT_INPUT, title: "" }, MESSAGE))
      .rejects.toMatchObject({ code: "field-required" });
  });

  it("resolves an open request as cancelled and interrupts an open turn at its load, and publishes the state", async () => {
    const root = await tree();
    await plantProjectChat(root, { tag: "ALPHA", chat: 1 }, [{ kind: "user", ...MESSAGE }, PERMISSION]);
    const { chats, events } = await world(root);

    const live = await chats.getProjectChat("ALPHA", 1);

    expect(live.chat.state).toBe("needs-you");
    expect((await logEntries(projectLogFile(root, "ALPHA", 1))).map((entry) => entry.event)).toEqual([
      { kind: "user", ...MESSAGE },
      PERMISSION,
      { kind: "permission-resolved", request: "r-1", outcome: { outcome: "cancelled" } },
      { kind: "interrupted" },
    ]);
    expect(events.at(-1)).toEqual(projectChatEvent(1, "needs-you"));
  });

  it("keeps the chat as on disk when the write of its recovery fails, and reports the fault with the project", async () => {
    const root = await tree();
    await plantProjectChat(root, { tag: "ALPHA", chat: 1 }, [{ kind: "user", ...MESSAGE }]);
    const errors: string[] = [];
    const { chats } = await world(root, (host) => host, { write: (text: string) => errors.push(text) });
    failNextAppend();

    const live = await chats.getProjectChat("ALPHA", 1);

    expect(live.chat.state).toBe("working");
    expect(errors).toEqual(["tasma-daemon: chat 1 of project ALPHA: the disk is gone\n"]);
  });

  it("stores titles in call order and publishes only changes", async () => {
    const root = await tree();
    const { chats, events } = await world(root);
    const live = await chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);
    const title = "Release checklist";
    await Promise.all([live.setTitle("Draft"), live.setTitle(title)]);
    const file = join(projectChatFolder(root, "ALPHA", 1), "chat.json");
    const before = await stat(file);
    await live.setTitle(title);
    expect((await stat(file)).ino).toBe(before.ino);
    expect(live.chat.title).toBe(title);
    expect(await record(root, 1)).toMatchObject({ title });
    expect(events).toEqual(Array.from({ length: 3 }, () => projectChatEvent(1, "working")));
    chats.projectRemoved("ALPHA");
    await expect(live.setTitle(title)).rejects.toMatchObject({ code: "chat-not-found" });
  });

  describe("a rename by the user", () => {
    const NAME = "Release checklist";

    it("stores the title and the mark, publishes one event, and gives no mark in the chat", async () => {
      const root = await tree();
      const { chats, events } = await world(root);
      const live = await chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);

      await live.rename(NAME);

      expect(await record(root, 1)).toMatchObject({ title: NAME, named: true });
      expect(live.chat.title).toBe(NAME);
      expect(live.chat).not.toHaveProperty("named");
      expect(events).toEqual([projectChatEvent(1, "working"), projectChatEvent(1, "working")]);
    });

    it("makes the chat ignore each later title of the agent, also one that waits behind the rename", async () => {
      const root = await tree();
      const { chats, events } = await world(root);
      const live = await chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);

      await Promise.all([live.rename(NAME), live.setTitle("Draft")]);
      await live.setTitle("Second draft");

      expect(live.chat.title).toBe(NAME);
      expect(await record(root, 1)).toMatchObject({ title: NAME, named: true });
      expect(events).toHaveLength(2);
    });

    it("wins over a title of the agent called before it", async () => {
      const { chats } = await world(await tree());
      const live = await chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);

      await Promise.all([live.setTitle("Draft"), live.rename(NAME)]);

      expect(live.chat.title).toBe(NAME);
    });

    it("to the current title stores the mark and publishes nothing, and writes nothing the second time", async () => {
      const root = await tree();
      const { chats, events } = await world(root);
      const live = await chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);
      const file = join(projectChatFolder(root, "ALPHA", 1), "chat.json");

      await live.rename(PROJECT_INPUT.title);
      const before = await stat(file);
      await live.rename(PROJECT_INPUT.title);

      expect((await stat(file)).ino).toBe(before.ino);
      expect(await record(root, 1)).toMatchObject({ title: PROJECT_INPUT.title, named: true });
      expect(events).toEqual([projectChatEvent(1, "working")]);
    });

    it("replaces a name that the user gave before", async () => {
      const root = await tree();
      const { chats, events } = await world(root);
      const live = await chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);

      await live.rename("Draft");
      await live.rename(NAME);

      expect(await record(root, 1)).toMatchObject({ title: NAME, named: true });
      expect(events).toHaveLength(3);
    });

    it("stays after a restart", async () => {
      const root = await tree();
      await (await (await world(root)).chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE)).rename(NAME);

      const live = await (await world(root)).chats.getProjectChat("ALPHA", 1);
      await live.setTitle("Draft");

      expect(live.chat.title).toBe(NAME);
      expect(live.chat).not.toHaveProperty("named");
    });

    it("stays after a rename of the project", async () => {
      const { chats, server } = await world(await tree());
      const live = await chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);
      await live.rename(NAME);

      expect((await send(server, "POST", "/projects/ALPHA/rename", { tag: "BETA" })).status).toBe(200);
      await live.setTitle("Draft");

      expect(live.tag).toBe("BETA");
      expect(live.chat.title).toBe(NAME);
    });

    it("that cannot be written keeps the old title, and the titles of the agent still apply", async () => {
      const root = await tree();
      const { chats, events } = await world(root);
      const live = await chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);
      const folder = projectChatFolder(root, "ALPHA", 1);
      await chmod(folder, 0o500);
      onTestFinished(() => chmod(folder, 0o700));

      await expect(live.rename(NAME)).rejects.toMatchObject({ code: "EACCES" });

      await chmod(folder, 0o700);
      expect(live.chat.title).toBe(PROJECT_INPUT.title);
      expect(await record(root, 1)).not.toHaveProperty("named");
      expect(events).toHaveLength(1);
      await live.setTitle("Draft");
      expect(live.chat.title).toBe("Draft");
    });

    it("is refused with chat-not-found for a chat that is gone", async () => {
      const { chats } = await world(await tree());
      const live = await chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);
      chats.projectRemoved("ALPHA");

      await expect(live.rename(NAME)).rejects.toMatchObject({ code: "chat-not-found" });
    });
  });

  it("writes its session, its options and its seen to its record, and publishes project-chat when seen moves", async () => {
    const root = await tree();
    const { chats, events } = await world(root);
    const live = await chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);

    await live.setSession("session-7");
    await live.setOptions({ mode: "plan" });
    await live.setSeen(1);

    const written = { ...PROJECT_INPUT, session: "session-7", options: { mode: "plan" }, seen: 1 };
    expect(await record(root, 1)).toMatchObject(written);
    expect(live.chat).toMatchObject(written);
    expect(events).toEqual([projectChatEvent(1, "working"), projectChatEvent(1, "working")]);
  });

  describe("the reset time of its limit", () => {
    const RESETS_AT = "2026-01-15T19:00:00.000Z";

    it("is stored with seen, and removed at the next move of seen after a message", async () => {
      const root = await tree();
      const { chats } = await world(root);
      const live = await chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);
      await live.append({ kind: "limit", resetsAt: RESETS_AT });
      await live.append(TURN_END);

      await live.setSeen(3);

      expect(await record(root, 1)).toMatchObject({ seen: 3, limitResetsAt: RESETS_AT });
      expect(live.chat).toMatchObject({ seen: 3, limitResetsAt: RESETS_AT });

      await live.append({ kind: "user", ...MESSAGE });
      await live.setSeen(4);

      expect(await record(root, 1)).toMatchObject({ seen: 4 });
      expect(await record(root, 1)).not.toHaveProperty("limitResetsAt");
      expect(live.chat).not.toHaveProperty("limitResetsAt");
    });

    it.each([
      ["no reset time", undefined],
      ["a reset time that is no time", "soon"],
      ["a reset time after the year 9999", "+010000-01-01T00:00:00.000Z"],
    ])("is removed by a new limit with %s, and seen moves", async (_name, resetsAt) => {
      const root = await tree();
      const { chats } = await world(root);
      const live = await chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);
      await live.append({ kind: "limit", resetsAt: RESETS_AT });
      await live.append(TURN_END);
      await live.setSeen(3);
      await live.append(resetsAt === undefined ? { kind: "limit" } : { kind: "limit", resetsAt });

      await live.setSeen(4);

      expect(live.chat).toMatchObject({ seen: 4, state: "needs-you" });
      expect(await record(root, 1)).toMatchObject({ seen: 4 });
      expect(await record(root, 1)).not.toHaveProperty("limitResetsAt");
    });

    it("is stored from the shorter log when a log that lost lines lowers seen, also when the next entry is refused", async () => {
      const root = await tree();
      const live = await (await world(root)).chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);
      await live.append({ kind: "limit", resetsAt: RESETS_AT });
      await live.append(TURN_END);
      await live.append({ kind: "user", ...MESSAGE });
      await live.setSeen(4);
      const log = projectLogFile(root, "ALPHA", 1);
      const kept = (await readFile(log, "utf8")).split("\n").slice(0, 3).join("\n");
      await writeFile(log, `${kept}\n`);
      const restarted = await (await world(root)).chats.getProjectChat("ALPHA", 1);
      failNextAppend();

      await expect(restarted.append({ kind: "user", ...MESSAGE })).rejects.toThrow("the disk is gone");

      expect(await record(root, 1)).toMatchObject({ seen: 3, limitResetsAt: RESETS_AT });
      expect(restarted.chat).toMatchObject({ seq: 3, seen: 3, limitResetsAt: RESETS_AT });
    });

    it("is not written when seen does not move", async () => {
      const root = await tree();
      const { chats } = await world(root);
      const live = await chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);
      await live.append(TURN_END);
      await live.setSeen(2);
      await live.append({ kind: "limit", resetsAt: RESETS_AT });

      await live.setSeen(2);

      expect(await record(root, 1)).not.toHaveProperty("limitResetsAt");
    });
  });

  it("writes its inactive mark to its record, publishes project-chat, and refuses the mark while a turn runs", async () => {
    const root = await tree();
    const { chats, events } = await world(root);
    const live = await chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);

    await expect(live.setInactive()).rejects.toMatchObject({ code: "turn-running" });
    await live.append(TURN_END);
    await live.setInactive();

    expect(await record(root, 1)).toMatchObject({ inactive: 2 });
    expect(live.chat).toMatchObject({ seq: 2, stateSeq: 2, inactive: 2 });
    expect(events).toEqual([projectChatEvent(1, "working"), projectChatEvent(1, "needs-you"), projectChatEvent(1, "needs-you")]);
    await expect((await world(root)).chats.getProjectChat("ALPHA", 1)).resolves.toMatchObject({ chat: { inactive: 2 } });
  });

  it("keeps its handle through a rename of the project, which appends into the moved log under the new tag", async () => {
    const root = await tree();
    const { chats, events, server } = await world(root);
    const live = await chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);

    expect((await send(server, "POST", "/projects/ALPHA/rename", { tag: "BETA" })).status).toBe(200);
    await live.append(TURN_END);

    expect(live.tag).toBe("BETA");
    expect(live.chat).toMatchObject({ chat: 1, title: PROJECT_INPUT.title, seq: 2, state: "needs-you" });
    expect((await logEntries(projectLogFile(root, "BETA", 1))).map((entry) => entry.seq)).toEqual([1, 2]);
    expect(events.at(-1)).toEqual(projectChatEvent(1, "needs-you", "BETA"));
    await expect(chats.getProjectChat("BETA", 1)).resolves.toBe(live);
    await expect(chats.getProjectChat("ALPHA", 1)).rejects.toMatchObject({ code: "project-not-found" });
  });

  it("refuses with chat-not-found after a delete of its project", async () => {
    const { chats, server } = await world(await tree());
    const live = await chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);

    expect((await send(server, "DELETE", "/projects/ALPHA")).status).toBe(200);

    await expect(live.append(UPDATE)).rejects.toMatchObject({ code: "chat-not-found" });
  });

  it("keeps working after a delete of a task whose chat has its number", async () => {
    const { chats, server } = await world(await tree());
    const taskChat = await chats.create("ALPHA", "ALPHA-1", INPUT, MESSAGE);
    const projectChat = await chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);

    expect((await send(server, "DELETE", "/projects/ALPHA/tasks/ALPHA-1")).status).toBe(200);

    await expect(taskChat.append(UPDATE)).rejects.toMatchObject({ code: "chat-not-found" });
    await expect(projectChat.append(UPDATE)).resolves.toMatchObject({ seq: 2 });
  });

  it("ends its waits at a close of the registry", async () => {
    const { chats } = await world(await tree());
    const live = await chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);
    await new Promise((resolve) => setImmediate(resolve));
    const waited = live.wait();

    chats.close();

    expect(await stillPending(waited)).toBe(false);
  });

  describe("loadedProjectChat", () => {
    it("gives nothing before a load and reads no log, and gives the handle after the load", async () => {
      const root = await tree();
      await plantProjectChat(root, { tag: "ALPHA", chat: 1 }, [{ kind: "user", ...MESSAGE }, TURN_END]);
      const { chats, writes } = await world(root);
      const asked = watchTurns(writes);
      const opens = engineLog.opens;

      expect(chats.loadedProjectChat("ALPHA", 1)).toBeUndefined();
      expect(engineLog.opens).toBe(opens);
      expect(asked()).toEqual([]);

      const live = await chats.getProjectChat("ALPHA", 1);

      expect(chats.loadedProjectChat("ALPHA", 1)).toBe(live);
      expect(chats.loadedProjectChat("ALPHA", 2)).toBeUndefined();
    });

    it("gives the handle under the new tag after a rename of the project", async () => {
      const { chats, server } = await world(await tree());
      const live = await chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);

      expect((await send(server, "POST", "/projects/ALPHA/rename", { tag: "BETA" })).status).toBe(200);

      expect(chats.loadedProjectChat("BETA", 1)).toBe(live);
      expect(chats.loadedProjectChat("ALPHA", 1)).toBeUndefined();
    });

    it("gives nothing after a delete of the project", async () => {
      const { chats, server } = await world(await tree());
      await chats.createProjectChat("ALPHA", PROJECT_INPUT, MESSAGE);

      expect((await send(server, "DELETE", "/projects/ALPHA")).status).toBe(200);

      expect(chats.loadedProjectChat("ALPHA", 1)).toBeUndefined();
    });
  });
});
