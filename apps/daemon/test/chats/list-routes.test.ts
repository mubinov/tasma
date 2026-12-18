import { Buffer } from "node:buffer";
import { chmod, link, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { openTreeWorkflows, TaskStoreError } from "@tasma/engine";
import type {
  AgentState,
  AgentStateReply,
  AnyChatListItem,
  ChatEvent,
  ChatListItem,
  ChatListPage,
  Diagnostic,
  FeedEvent,
  ProjectChatListItem,
} from "@tasma/protocol";
import { chatListRoutes } from "../../src/chats/list-routes.js";
import { createChatRegistry } from "../../src/chats/registry.js";
import type { ChatRegistry } from "../../src/chats/registry.js";
import { createProjectHost } from "../../src/projects/host.js";
import type { ProjectHost } from "../../src/projects/host.js";
import { WriteQueue } from "../../src/tasks/serialize.js";
import {
  chatFolder,
  failure,
  get,
  logFile,
  onWorkflow,
  plant,
  plantChat,
  plantProjectChat,
  plantSteps,
  projectChatFolder,
  projectConfig,
  projectDir,
  projectLogFile,
  projectsRoot,
  startTestServer,
  success,
  taskFile,
  tasksDir,
  taskText,
  until,
} from "../helpers.js";
import type { TestServer } from "../helpers.js";

vi.mock("@tasma/engine", async (importActual) => {
  const actual = await importActual<typeof import("@tasma/engine")>();

  return { ...actual, openTreeWorkflows: vi.fn(actual.openTreeWorkflows) };
});

const USER: ChatEvent = { kind: "user", text: "Build the parser", client: "app" };

const TURN_END: ChatEvent = { kind: "turn-end", stopReason: "end_turn" };

const FAILED: ChatEvent = { kind: "failed", reason: "the agent stopped" };

const PERMISSION: ChatEvent = { kind: "permission", request: "r-1", permission: { toolCall: { toolCallId: "c-1" } } };

const HOUR = 60 * 60 * 1000;

type World = { server: TestServer; chats: ChatRegistry; events: FeedEvent[] };

/** A page whose items are of `T`. */
type Page<T extends AnyChatListItem> = Omit<ChatListPage, "items"> & { items: T[] };

function hoursAgo(hours: number): string {
  return new Date(Date.now() - hours * HOUR).toISOString();
}

async function plantTask(root: string, id: string, title?: string, status?: string): Promise<void> {
  await plant(taskFile(root, id.slice(0, id.indexOf("-")), id), taskText(id, title, status));
}

/** The place of one chat of a task, by the task id as written. */
function at(task: string, chat: number): { tag: string; digits: string; chat: number } {
  const dash = task.indexOf("-");
  return { tag: task.slice(0, dash), digits: task.slice(dash + 1), chat };
}

/** A daemon with the list routes over a tree. What `open` gives takes the place of the open of the host. */
async function world(root: string, open?: (host: ProjectHost) => ProjectHost["open"]): Promise<World> {
  const events: FeedEvent[] = [];
  const host = createProjectHost({ root, publish: (event) => events.push(event) });
  const chats = createChatRegistry({ root, host, writes: new WriteQueue() });
  onTestFinished(async () => {
    chats.close();
    await host.close();
  });
  const served = open === undefined ? host : { ...host, open: open(host) };
  const server = await startTestServer(chatListRoutes({ root, host: served, chats }));
  return { server, chats, events };
}

async function page<T extends AnyChatListItem = ChatListItem>(
  server: TestServer,
  query = "",
): Promise<{ data: Page<T>; diagnostics: Diagnostic[] }> {
  const response = await get(server, `/chats${query}`);
  expect(response.status).toBe(200);
  return success<Page<T>>(response);
}

async function item<T extends AnyChatListItem = ChatListItem>(
  server: TestServer,
  path: string,
): Promise<{ data: T; diagnostics: Diagnostic[] }> {
  const response = await get(server, path);
  expect(response.status).toBe(200);
  return success<T>(response);
}

/** `<task>/<chat>` for a task chat and `<tag>/<chat>` for a project chat. */
function places(items: AnyChatListItem[]): string[] {
  return items.map((listed) => `${"task" in listed ? listed.task : listed.tag}/${listed.chat}`);
}

async function allPages<T extends AnyChatListItem = ChatListItem>(server: TestServer): Promise<Page<T>[]> {
  const pages = [(await page<T>(server)).data];
  while (pages.at(-1)!.next !== undefined) {
    pages.push((await page<T>(server, `?after=${pages.at(-1)!.next}`)).data);
  }
  return pages;
}

/** ALPHA-1, ALPHA-2 and BETA-1, each with one chat, at three different times. */
async function threeTasks(): Promise<string> {
  const root = await projectsRoot("ALPHA", "BETA");
  await plantTask(root, "ALPHA-1", "Parse the tree");
  await plantTask(root, "ALPHA-2", "Draw the board");
  await plantTask(root, "BETA-1", "Parse the board");
  await plantChat(root, at("ALPHA-1", 1), { created: "2026-01-01T10:00:00+03:00" }, [USER, TURN_END]);
  await plantChat(root, at("ALPHA-2", 1), { step: "dev:review", created: "2026-01-01T09:00:00+00:00" }, [USER, TURN_END]);
  await plantChat(root, at("BETA-1", 1), { created: "2026-01-01T08:00:00+00:00" }, [USER, TURN_END]);
  return root;
}

/**
 * ALPHA-1 on `workflow` at `taskStep`, with one chat on `dev:build` whose turn
 * ended at seq 2, followed by an update at seq 3. The workflow "flow" has the
 * steps `dev:build` and `dev:review`.
 */
async function endedChat(taskStep: string | undefined, workflow = "flow"): Promise<World> {
  const root = await projectsRoot("ALPHA");
  await plantSteps(root, "flow", "dev:build", "dev:review");
  await plant(taskFile(root, "ALPHA", "ALPHA-1"), onWorkflow("ALPHA-1", workflow, taskStep));
  const update: ChatEvent = { kind: "update", update: { sessionUpdate: "usage_update" } };
  await plantChat(root, at("ALPHA-1", 1), { step: "dev:build" }, [USER, TURN_END, update]);
  return world(root);
}

/** The status of chat 1 of ALPHA-1 in the list and in the item, which agree. */
async function statusOf(server: TestServer): Promise<ChatListItem["status"]> {
  const listed = (await page(server)).data.items[0]!.status;
  expect((await item(server, "/chats/ALPHA-1/1")).data.status).toEqual(listed);
  return listed;
}

/**
 * One chat of each task, one minute apart: ALPHA-1 needs you, ALPHA-2 failed,
 * ALPHA-3 with no mark, ALPHA-4 continued outside, BETA-1 needs you.
 */
async function markedTasks(): Promise<string> {
  const root = await projectsRoot("ALPHA", "BETA");
  const tasks: [string, string, ChatEvent[]][] = [
    ["ALPHA-1", "Parse the tree", [USER, TURN_END]],
    ["ALPHA-2", "Draw the board", [USER, FAILED]],
    ["ALPHA-3", "Parse the board", []],
    ["ALPHA-4", "Draw the tree", [USER, { kind: "continued-outside", where: "terminal" }]],
    ["BETA-1", "Parse the list", [USER, TURN_END]],
  ];
  for (const [minute, [task, title, events]] of tasks.entries()) {
    await plantTask(root, task, title);
    await plantChat(root, at(task, 1), { created: `2026-01-01T00:0${String(minute)}:00Z` }, events);
  }
  return root;
}

/**
 * ALPHA-1 to ALPHA-60 with one chat each, one minute apart. The chats of
 * ALPHA-1 to ALPHA-55 need you, the others have no mark.
 */
async function sixtyTasks(): Promise<string> {
  const root = await projectsRoot("ALPHA");
  for (let number = 1; number <= 60; number += 1) {
    const task = `ALPHA-${String(number)}`;
    await plantTask(root, task);
    const created = `2026-01-01T00:${String(number - 1).padStart(2, "0")}:00Z`;
    await plantChat(root, at(task, 1), { created }, number <= 55 ? [USER, TURN_END] : []);
  }
  return root;
}

/** The places `ALPHA-<from>/1` down to `ALPHA-<to>/1`. */
function placesDown(from: number, to: number): string[] {
  return Array.from({ length: from - to + 1 }, (_, at) => `ALPHA-${String(from - at)}/1`);
}

/** A cursor that holds `key`. */
function cursor(key: unknown[]): string {
  return Buffer.from(JSON.stringify(key)).toString("base64url");
}

/** ALPHA-1 with 60 chats, one minute apart. */
async function sixtyChats(): Promise<string> {
  const root = await projectsRoot("ALPHA");
  await plantTask(root, "ALPHA-1");
  for (let chat = 1; chat <= 60; chat += 1) {
    await plantChat(root, at("ALPHA-1", chat), { created: `2026-01-01T00:${String(chat - 1).padStart(2, "0")}:00Z` });
  }
  return root;
}

describe("GET /chats", () => {
  it("lists the chats of all projects newest first, each with its task, step, agent, time and state", async () => {
    const { server } = await world(await threeTasks());

    const { data, diagnostics } = await page(server);

    expect(data).toEqual({
      items: [
        { tag: "ALPHA", task: "ALPHA-2", title: "Draw the board", chat: 1, step: "dev:review", agent: "claude", created: "2026-01-01T09:00:00+00:00", status: { state: "needs-you" } },
        { tag: "BETA", task: "BETA-1", title: "Parse the board", chat: 1, step: "dev:build", agent: "claude", created: "2026-01-01T08:00:00+00:00", status: { state: "needs-you" } },
        { tag: "ALPHA", task: "ALPHA-1", title: "Parse the tree", chat: 1, step: "dev:build", agent: "claude", created: "2026-01-01T10:00:00+03:00", status: { state: "needs-you" } },
      ],
      total: 3,
      active: 3,
    });
    expect(diagnostics).toEqual([]);
  });

  it("lists the active chats first, then the other chats, each group newest first", async () => {
    const { server } = await world(await markedTasks());

    const { data } = await page(server);

    expect(data.items.map((listed) => [listed.task, listed.status?.state])).toEqual([
      ["BETA-1", "needs-you"],
      ["ALPHA-2", "failed"],
      ["ALPHA-1", "needs-you"],
      ["ALPHA-4", "continued-outside"],
      ["ALPHA-3", undefined],
    ]);
    expect([data.total, data.active]).toEqual([5, 3]);
  });

  it("puts a failed chat with no state in the other group: the latest chat of a task in a final status, and a chat that a newer chat of its task follows", async () => {
    const root = await projectsRoot("ALPHA");
    await plantTask(root, "ALPHA-1", "Parse the tree", "Done");
    await plantTask(root, "ALPHA-2", "Draw the board");
    await plantChat(root, at("ALPHA-1", 1), { created: "2026-01-01T00:03:00Z" }, [USER, FAILED]);
    await plantChat(root, at("ALPHA-2", 1), { created: "2026-01-01T00:01:00Z" }, [USER, FAILED]);
    await plantChat(root, at("ALPHA-2", 2), { created: "2026-01-01T00:02:00Z" }, [USER, TURN_END]);
    const { server } = await world(root);

    const { data } = await page(server);

    expect(data.items.map((listed) => [listed.task, listed.chat, listed.status])).toEqual([
      ["ALPHA-2", 2, { state: "needs-you" }],
      ["ALPHA-1", 1, undefined],
      ["ALPHA-2", 1, undefined],
    ]);
    expect(data.active).toBe(1);
  });

  it.each([
    ["no filter", "", ["BETA-1/1", "ALPHA-2/1", "ALPHA-1/1", "ALPHA-4/1", "ALPHA-3/1"], 3],
    ["project", "?project=ALPHA", ["ALPHA-2/1", "ALPHA-1/1", "ALPHA-4/1", "ALPHA-3/1"], 2],
    ["q", "?q=parse", ["BETA-1/1", "ALPHA-1/1", "ALPHA-3/1"], 2],
    ["project and q", "?project=ALPHA&q=draw", ["ALPHA-2/1", "ALPHA-4/1"], 1],
  ])("counts the active chats that %s keeps", async (_name, query, expected, active) => {
    const { server } = await world(await markedTasks());

    const { data } = await page(server, query);

    expect(places(data.items)).toEqual(expected);
    expect([data.total, data.active]).toEqual([expected.length, active]);
  });

  it("serves a page that ends inside the active group, and goes on with the next active chat", async () => {
    const { server } = await world(await sixtyTasks());

    const pages = await allPages(server);

    expect(pages.map((one) => [one.items.length, one.total, one.active, one.next !== undefined])).toEqual([
      [50, 60, 55, true],
      [10, 60, 55, false],
    ]);
    expect(pages.flatMap((one) => places(one.items))).toEqual([...placesDown(55, 1), ...placesDown(60, 56)]);
  });

  it("puts a chat whose log does not open in the other group, and reports it on its page alone", async () => {
    const root = await sixtyTasks();
    await chmod(logFile(root, "ALPHA", "55", 1), 0o000);
    onTestFinished(() => chmod(logFile(root, "ALPHA", "55", 1), 0o600));
    const { server } = await world(root);

    const first = await page(server);
    const second = await page(server, `?after=${first.data.next}`);

    expect(places(first.data.items)).toEqual(placesDown(54, 5));
    expect(first.data.active).toBe(54);
    expect(first.diagnostics).toEqual([]);
    expect(places(second.data.items)).toEqual([...placesDown(4, 1), ...placesDown(60, 56), "ALPHA-55/1"]);
    expect(second.data.items.at(-1)!.status).toBeUndefined();
    expect(second.diagnostics).toMatchObject([{ code: "chat-file-unreadable", path: logFile(root, "ALPHA", "55", 1) }]);
  });

  it("orders chats of one time by the tag, the task number high first, the task id, and the chat number high first", async () => {
    const root = await projectsRoot("ALPHA", "BETA");
    const times = ["2026-01-01T00:00:00+03:00", "2025-12-31T21:00:00Z", "2026-01-01T01:00:00+04:00"];
    const chats: [string, number][] = [["BETA-1", 1], ["ALPHA-7", 1], ["ALPHA-7", 2], ["ALPHA-007", 1], ["ALPHA-12", 1]];
    for (const [position, [task, chat]] of chats.entries()) {
      await plantTask(root, task);
      await plantChat(root, at(task, chat), { created: times[position % times.length] });
    }
    const { server } = await world(root);

    const { data } = await page(server);

    expect(places(data.items)).toEqual(["ALPHA-12/1", "ALPHA-007/1", "ALPHA-7/2", "ALPHA-7/1", "BETA-1/1"]);
  });

  it("serves the list in pages of 50, each chat in exactly one page", async () => {
    const root = await projectsRoot("ALPHA");
    const planted: string[] = [];
    for (const task of ["ALPHA-1", "ALPHA-2", "ALPHA-3"]) {
      await plantTask(root, task);
      for (let chat = 1; chat <= 40; chat += 1) {
        const minute = String(planted.length % 60).padStart(2, "0");
        const hour = String(Math.floor(planted.length / 60)).padStart(2, "0");
        await plantChat(root, at(task, chat), { created: `2026-01-01T${hour}:${minute}:00Z` });
        planted.push(`${task}/${chat}`);
      }
    }
    const { server } = await world(root);

    const pages = await allPages(server);

    expect(pages.map((one) => [one.items.length, one.total, one.next !== undefined])).toEqual([
      [50, 120, true],
      [50, 120, true],
      [20, 120, false],
    ]);
    expect(pages.flatMap((one) => places(one.items))).toEqual(planted.toReversed());
  });

  it("starts a page after the cursor also when the chat of the cursor is gone", async () => {
    const root = await sixtyChats();
    const { server } = await world(root);
    const first = (await page(server)).data;
    const second = (await page(server, `?after=${first.next}`)).data;

    await rm(chatFolder(root, "ALPHA", "1", first.items.at(-1)!.chat), { recursive: true });

    const again = await page(server, `?after=${first.next}`);
    expect(places(again.data.items)).toEqual(places(second.items));
    expect(again.data.total).toBe(59);
  });

  it("answers an empty last page for a cursor that no chat comes after", async () => {
    const root = await sixtyChats();
    const { server } = await world(root);
    const first = (await page(server)).data;

    for (let chat = 1; chat <= 10; chat += 1) await rm(chatFolder(root, "ALPHA", "1", chat), { recursive: true });

    await expect(page(server, `?after=${first.next}`)).resolves.toEqual({
      data: { items: [], total: 50, active: 0 },
      diagnostics: [],
    });
  });

  it.each([
    ["no base64url JSON", "not-a-cursor"],
    ["a JSON value of another shape", cursor([1, "ALPHA"])],
    ["a key in the form without the group", cursor([1_767_225_600_000, "ALPHA", 1, 1, "ALPHA-1", 1])],
    ["a key in the form without the kind", cursor([0, 1_767_225_600_000, "ALPHA", 1, "ALPHA-1", 1])],
    ["a key with a group other than 0 and 1", cursor([2, 1_767_225_600_000, "ALPHA", 1, 1, "ALPHA-1", 1])],
    ["a key with a time that is no number", cursor([0, "x", "ALPHA", 1, 1, "ALPHA-1", 1])],
    ["a key with a kind other than 0 and 1", cursor([0, 1_767_225_600_000, "ALPHA", 2, 1, "ALPHA-1", 1])],
  ])("refuses a cursor that holds %s with malformed-request", async (_name, after) => {
    const { server } = await world(await threeTasks());

    const response = await get(server, `/chats?after=${after}`);

    expect(response.status).toBe(400);
    expect(await failure(response)).toMatchObject({ code: "malformed-request" });
  });

  it.each([
    ["a key it does not declare", "?status=Done"],
    ["a key stated twice", "?q=parse&q=tree"],
  ])("refuses %s with malformed-request", async (_name, query) => {
    const { server } = await world(await threeTasks());

    const response = await get(server, `/chats${query}`);

    expect(response.status).toBe(400);
    expect(await failure(response)).toMatchObject({ code: "malformed-request" });
  });

  it("keeps the chats of the project that project names", async () => {
    const { server } = await world(await threeTasks());

    const { data } = await page(server, "?project=ALPHA");

    expect(places(data.items)).toEqual(["ALPHA-2/1", "ALPHA-1/1"]);
    expect(data.total).toBe(2);
  });

  it("refuses a project the tree does not hold with project-not-found", async () => {
    const { server } = await world(await threeTasks());

    const response = await get(server, "/chats?project=GAMMA");

    expect(response.status).toBe(404);
    expect(await failure(response)).toMatchObject({ code: "project-not-found" });
  });

  it.each([
    ["the task id", "beta-1", ["BETA-1/1"]],
    ["the title, in any case", "TREE", ["ALPHA-1/1"]],
    ["the step", "review", ["ALPHA-2/1"]],
    ["two words in any order", "board%20parse", ["BETA-1/1"]],
    ["only spaces", "%20%20", ["ALPHA-2/1", "BETA-1/1", "ALPHA-1/1"]],
    ["no text across two fields", "1parse", []],
  ])("matches q against %s", async (_name, q, expected) => {
    const { server } = await world(await threeTasks());

    const { data } = await page(server, `?q=${q}`);

    expect(places(data.items)).toEqual(expected);
    expect(data.total).toBe(expected.length);
  });

  it("narrows by project and q together", async () => {
    const { server } = await world(await threeTasks());

    const { data } = await page(server, "?project=ALPHA&q=parse");

    expect(places(data.items)).toEqual(["ALPHA-1/1"]);
    expect(data.total).toBe(1);
  });

  it("gives a state to the latest chat of a task alone, the state the registry folds", async () => {
    const root = await projectsRoot("ALPHA");
    await plantTask(root, "ALPHA-1");
    await plantTask(root, "ALPHA-2");
    await plantChat(root, at("ALPHA-1", 1), { created: "2026-01-01T00:01:00Z" }, [USER, TURN_END]);
    await plantChat(root, at("ALPHA-1", 2), { created: "2026-01-01T00:02:00Z" }, [USER]);
    await plantChat(root, at("ALPHA-2", 1), { created: "2026-01-01T00:03:00Z" }, [USER, { kind: "continued-outside", where: "vscode" }]);
    const { server, chats } = await world(root);

    const { data } = await page(server);

    expect(data.items.map((listed) => [listed.task, listed.chat, listed.status])).toEqual([
      ["ALPHA-1", 2, { state: "needs-you" }],
      ["ALPHA-2", 1, { state: "continued-outside", where: "vscode" }],
      ["ALPHA-1", 1, undefined],
    ]);
    expect(data.items[0]!.status).toEqual((await chats.get("ALPHA", "ALPHA-1", 2)).fold.status);
  });

  it("gives the limit with the state of a chat that a usage limit stopped, in the list and in the item", async () => {
    const root = await projectsRoot("ALPHA");
    await plantTask(root, "ALPHA-1");
    const limit: ChatEvent = { kind: "limit", resetsAt: "2026-01-15T19:00:00.000Z" };
    await plantChat(root, at("ALPHA-1", 1), {}, [USER, limit, FAILED]);
    const { server } = await world(root);

    expect(await statusOf(server)).toEqual({ state: "failed", limit: { resetsAt: "2026-01-15T19:00:00.000Z" } });
  });

  it("gives the limit with the state of a project chat that a usage limit stopped, in the list and in the item", async () => {
    const root = await projectsRoot("ALPHA");
    await plantProjectChat(root, { tag: "ALPHA", chat: 1 }, [USER, { kind: "limit" }, TURN_END], { title: "Plan the release" });
    const { server } = await world(root);

    expect(await projectStatusOf(server)).toEqual({ state: "needs-you", limit: {} });
  });

  it("gives a state to the latest chat on a past step until seen reaches the entry that set the state", async () => {
    const { server, chats } = await endedChat("dev:review");
    const live = await chats.get("ALPHA", "ALPHA-1", 1);

    expect(await statusOf(server)).toEqual({ state: "needs-you" });
    await live.setSeen(1);
    expect(await statusOf(server)).toEqual({ state: "needs-you" });
    await live.setSeen(2);
    expect(await statusOf(server)).toBeUndefined();
  });

  it.each<[string, string | undefined]>([
    ["on the step of the task", "dev:build"],
    ["on the first step of the workflow of a task with no step", undefined],
  ])("keeps the state of the latest chat %s after seen reaches the entry that set it", async (_case, taskStep) => {
    const { server, chats } = await endedChat(taskStep);

    await (await chats.get("ALPHA", "ALPHA-1", 1)).setSeen(2);

    expect(await statusOf(server)).toEqual({ state: "needs-you" });
  });

  it("counts no current step for a task with no step whose workflow is not read", async () => {
    const { server, chats } = await endedChat(undefined, "gone");

    await (await chats.get("ALPHA", "ALPHA-1", 1)).setSeen(2);

    expect(await statusOf(server)).toBeUndefined();
  });

  it("reads the workflow of the tasks with no step one time for each request", async () => {
    const root = await projectsRoot("ALPHA");
    await plantSteps(root, "flow", "dev:build", "dev:review");
    for (const task of ["ALPHA-1", "ALPHA-2"]) {
      await plant(taskFile(root, "ALPHA", task), onWorkflow(task, "flow"));
      await plantChat(root, at(task, 1), { step: "dev:build" }, [USER, TURN_END]);
    }
    const { server, chats } = await world(root);
    for (const task of ["ALPHA-1", "ALPHA-2"]) await (await chats.get("ALPHA", task, 1)).setSeen(2);
    vi.mocked(openTreeWorkflows).mockClear();

    const { data } = await page(server);
    await item(server, "/chats/ALPHA-1/1");

    expect(data.items.map((listed) => listed.status)).toEqual([{ state: "needs-you" }, { state: "needs-you" }]);
    expect(openTreeWorkflows).toHaveBeenCalledTimes(2);
  });

  it("gives the state and busy of one moment when a turn ends during the read of the workflow", async () => {
    const root = await projectsRoot("ALPHA");
    await plantSteps(root, "flow", "dev:build", "dev:review");
    await plant(taskFile(root, "ALPHA", "ALPHA-1"), onWorkflow("ALPHA-1", "flow"));
    const { server, chats } = await world(root);
    const input = { step: "dev:build", agent: "claude", folder: "/srv/alpha" } as const;
    const live = await chats.create("ALPHA", "ALPHA-1", input, { text: "Build the parser", client: "app" });
    const read = vi.mocked(openTreeWorkflows).getMockImplementation()!;
    vi.mocked(openTreeWorkflows).mockImplementationOnce(async (...args) => {
      await live.append(TURN_END);
      return read(...args);
    });

    const listed = (await page(server)).data.items[0]!;

    expect(listed.status).toEqual({ state: "needs-you" });
    expect(listed).not.toHaveProperty("busy");
  });

  it("gives no state to a latest chat marked as not active, also after a restart, until its state moves", async () => {
    const root = await projectsRoot("ALPHA");
    await plantTask(root, "ALPHA-1");
    await plantChat(root, at("ALPHA-1", 1), {}, [USER, TURN_END]);
    await (await (await world(root)).chats.get("ALPHA", "ALPHA-1", 1)).setInactive();
    const { server, chats } = await world(root);
    const live = await chats.get("ALPHA", "ALPHA-1", 1);

    expect(await statusOf(server)).toBeUndefined();
    expect((await page(server)).data).toMatchObject({ total: 1, active: 0 });
    await live.append({ kind: "update", update: { sessionUpdate: "usage_update" } });
    expect(await statusOf(server)).toBeUndefined();
    await live.append(USER);
    expect(await statusOf(server)).toEqual({ state: "working" });
    await live.append(TURN_END);
    expect(await statusOf(server)).toEqual({ state: "needs-you" });
    expect((await page(server)).data.active).toBe(1);
  });

  it("gives busy to the row of a task chat while a turn runs and while a request waits, and at no other time", async () => {
    const root = await projectsRoot("ALPHA");
    await plantTask(root, "ALPHA-1");
    await plantTask(root, "ALPHA-2", "Planted", "Done");
    await plantChat(root, at("ALPHA-1", 1), { created: "2026-01-01T00:01:00Z" }, [USER, TURN_END]);
    await plantChat(root, at("ALPHA-2", 1), { created: "2026-01-01T00:02:00Z" }, [USER, TURN_END]);
    const { server, chats } = await world(root);
    const live = await chats.get("ALPHA", "ALPHA-1", 1);
    await (await chats.get("ALPHA", "ALPHA-2", 1)).append(USER);
    const rows = async () => {
      const listed = (await page(server)).data.items.map((one) => [one.task, one.status?.state, one.busy]);
      expect((await item(server, "/chats/ALPHA-1/1")).data.busy).toBe(listed.find(([task]) => task === "ALPHA-1")![2]);
      return listed;
    };

    expect(await rows()).toEqual([["ALPHA-1", "needs-you", undefined], ["ALPHA-2", undefined, undefined]]);
    await live.append(USER);
    expect(await rows()).toEqual([["ALPHA-1", "working", true], ["ALPHA-2", undefined, undefined]]);
    await live.append(PERMISSION);
    expect(await rows()).toEqual([["ALPHA-1", "needs-you", true], ["ALPHA-2", undefined, undefined]]);
    await live.append(TURN_END);
    expect((await page(server)).data.items[0]).not.toHaveProperty("busy");
  });

  it.each(["Done", "dOnE"])("gives no state to the chats of a task whose status is %s", async (status) => {
    const root = await projectsRoot("ALPHA");
    await plantTask(root, "ALPHA-1", "Planted", status);
    await plantChat(root, at("ALPHA-1", 1), {}, [USER]);
    const { server } = await world(root);

    const { data } = await page(server);

    expect(data.items).toHaveLength(1);
    expect(data.items[0]!.status).toBeUndefined();
  });

  it("gives no state to an older chat that q keeps when the latest chat does not match", async () => {
    const root = await projectsRoot("ALPHA");
    await plantTask(root, "ALPHA-1");
    await plantChat(root, at("ALPHA-1", 1), { step: "dev:review", created: "2026-01-01T00:01:00Z" });
    await plantChat(root, at("ALPHA-1", 2), { step: "dev:build", created: "2026-01-01T00:02:00Z" });
    const { server } = await world(root);

    const { data } = await page(server, "?q=review");

    expect(data.items.map((listed) => [listed.chat, listed.status])).toEqual([[1, undefined]]);
  });

  it("takes the chat before a broken latest chat as the latest, and reports the broken one", async () => {
    const root = await projectsRoot("ALPHA");
    await plantTask(root, "ALPHA-1");
    await plantChat(root, at("ALPHA-1", 1), {}, [USER]);
    await plant(join(chatFolder(root, "ALPHA", "1", 2), "chat.json"), "{");
    const { server } = await world(root);

    const { data, diagnostics } = await page(server);

    expect(data.items.map((listed) => [listed.chat, listed.status])).toEqual([[1, { state: "needs-you" }]]);
    expect(diagnostics).toMatchObject([{ code: "chat-file-unreadable", path: join(chatFolder(root, "ALPHA", "1", 2), "chat.json") }]);
  });

  it("gives no state, and the finding, for a latest chat whose log does not open", async () => {
    const root = await projectsRoot("ALPHA");
    await plantTask(root, "ALPHA-1");
    await plantChat(root, at("ALPHA-1", 1), {}, [USER]);
    await chmod(logFile(root, "ALPHA", "1", 1), 0o000);
    onTestFinished(() => chmod(logFile(root, "ALPHA", "1", 1), 0o600));
    const { server } = await world(root);

    const { data, diagnostics } = await page(server);

    expect(data.items).toHaveLength(1);
    expect(data.items[0]!.status).toBeUndefined();
    expect(diagnostics).toMatchObject([{ code: "chat-file-unreadable" }]);
  });

  it("leaves out a chat whose task has no entry, with no finding", async () => {
    const root = await threeTasks();
    await plantChat(root, at("ALPHA-9", 1));
    const { server } = await world(root);

    const { data, diagnostics } = await page(server);

    expect(data.total).toBe(3);
    expect(diagnostics).toEqual([]);
  });

  it.each([
    ["whose index does not open", async (root: string) => {
      await chmod(tasksDir(root, "BETA"), 0o000);
      onTestFinished(() => chmod(tasksDir(root, "BETA"), 0o700));
    }],
    ["whose configuration cannot be read", (root: string) => plant(projectConfig(root, "BETA"), "path: [")],
    ["whose chats directory is a file", async (root: string) => {
      await rm(join(projectDir(root, "BETA"), "chats"), { recursive: true });
      await writeFile(join(projectDir(root, "BETA"), "chats"), "no directory");
    }],
  ])("leaves out a project %s with project-unreadable, and lists the others", async (_name, build) => {
    const root = await threeTasks();
    await build(root);
    const { server } = await world(root);

    const { data, diagnostics } = await page(server);

    expect(places(data.items)).toEqual(["ALPHA-2/1", "ALPHA-1/1"]);
    expect(diagnostics).toEqual([{ code: "project-unreadable", message: expect.any(String) as string, path: projectDir(root, "BETA") }]);
  });

  it("answers an empty page with project-unreadable when project names a project it leaves out", async () => {
    const root = await threeTasks();
    await rm(join(projectDir(root, "BETA"), "chats"), { recursive: true });
    await writeFile(join(projectDir(root, "BETA"), "chats"), "no directory");
    const { server } = await world(root);

    const { data, diagnostics } = await page(server, "?project=BETA");

    expect(data).toEqual({ items: [], total: 0, active: 0 });
    expect(diagnostics).toMatchObject([{ code: "project-unreadable", path: projectDir(root, "BETA") }]);
  });

  it.each(["project-not-found", "index-closed"] as const)(
    "leaves out a project whose index open answers %s, with no finding of it or of its chats",
    async (code) => {
      const root = await threeTasks();
      await plant(join(chatFolder(root, "ALPHA", "1", 2), "chat.json"), "{");
      await plantProjectChat(root, { tag: "ALPHA", chat: 1 }, [USER, TURN_END], { seen: 2 });
      await plant(join(projectChatFolder(root, "ALPHA", 2), "chat.json"), "{");
      const gone = async (): Promise<never> => {
        throw new TaskStoreError(code, "this project went away");
      };
      const { server } = await world(root, () => gone);

      await expect(page(server)).resolves.toEqual({ data: { items: [], total: 0, active: 0 }, diagnostics: [] });
    },
  );

  it("opens no index for a project with no task chats, also when it has an old, seen project chat", async () => {
    const root = await threeTasks();
    await plantTask(root, "GAMMA-1");
    await plantProjectChat(root, { tag: "GAMMA", chat: 1 }, [USER, TURN_END], { seen: 2 });
    const opened: string[] = [];
    const { server } = await world(root, (host) => (tag) => {
      opened.push(tag);
      return host.open(tag);
    });

    const { data } = await page(server);

    expect(data.total).toBe(4);
    expect(opened.toSorted()).toEqual(["ALPHA", "BETA"]);
  });

  it("opens the index of a project with chats, so an edit of one of its tasks reaches the feed", async () => {
    const root = await threeTasks();
    const { server, events } = await world(root);

    await page(server);

    await until(
      () => events.some((event) => event.kind === "task" && event.tag === "BETA" && event.id === "BETA-1"),
      "a task event of BETA-1",
      () => plantTask(root, "BETA-1", `Parse the board ${Date.now()}`),
    );
  });
});

/**
 * The chats of `threeTasks`, and two project chats seen to their end. The last
 * event of ALPHA chat 1 is an hour old, and that of BETA chat 1 is more than 2
 * days old.
 */
async function withProjectChats(): Promise<string> {
  const root = await threeTasks();
  await plantProjectChat(root, { tag: "ALPHA", chat: 1 }, [USER, TURN_END], {
    seen: 2,
    title: "Plan the release",
    created: "2026-01-01T09:30:00Z",
    at: hoursAgo(1),
  });
  await plantProjectChat(root, { tag: "BETA", chat: 1 }, [USER, TURN_END], {
    seen: 2,
    title: "Draw the roadmap",
    created: "2026-01-01T11:00:00Z",
  });
  return root;
}

/** The status of project chat 1 of ALPHA in the list and in the item, which agree. */
async function projectStatusOf(server: TestServer): Promise<ProjectChatListItem["status"]> {
  const { items } = (await page<AnyChatListItem>(server)).data;
  const listed = items.find((one) => !("task" in one) && one.tag === "ALPHA" && one.chat === 1)!.status;
  expect((await item<ProjectChatListItem>(server, "/projects/ALPHA/chats/1/item")).data.status).toEqual(listed);
  return listed;
}

/** Makes `Date.now` of the daemon run `hours` ahead, until the test ends. */
function later(hours: number): void {
  const now = Date.now.bind(Date);
  const moved = vi.spyOn(Date, "now").mockImplementation(() => now() + hours * HOUR);
  onTestFinished(() => moved.mockRestore());
}

describe("GET /chats with project chats", () => {
  it("lists the project chats with the task chats, each with its tag, title, agent, time and state", async () => {
    const { server } = await world(await withProjectChats());

    const { data, diagnostics } = await page<AnyChatListItem>(server);

    expect(places(data.items)).toEqual(["ALPHA/1", "ALPHA-2/1", "BETA-1/1", "ALPHA-1/1", "BETA/1"]);
    expect(data.items[0]).toEqual({
      tag: "ALPHA",
      title: "Plan the release",
      chat: 1,
      agent: "claude",
      created: "2026-01-01T09:30:00Z",
      status: { state: "needs-you" },
    });
    expect(data.items[4]).toEqual({ tag: "BETA", title: "Draw the roadmap", chat: 1, agent: "claude", created: "2026-01-01T11:00:00Z" });
    expect([data.total, data.active]).toEqual([5, 4]);
    expect(diagnostics).toEqual([]);
  });

  it("serves pages across both kinds of chat, each chat in exactly one page", async () => {
    const root = await projectsRoot("ALPHA");
    await plantTask(root, "ALPHA-1", "Planted", "Done");
    const planted: string[] = [];
    for (let minute = 0; minute < 60; minute += 1) {
      const created = `2026-01-01T00:${String(minute).padStart(2, "0")}:00Z`;
      const chat = Math.floor(minute / 2) + 1;
      if (minute % 2 === 0) await plantChat(root, at("ALPHA-1", chat), { created });
      else await plantProjectChat(root, { tag: "ALPHA", chat }, [], { created });
      planted.push(minute % 2 === 0 ? `ALPHA-1/${chat}` : `ALPHA/${chat}`);
    }
    const { server } = await world(root);

    const pages = await allPages<AnyChatListItem>(server);

    expect(pages.map((one) => [one.items.length, one.total, one.next !== undefined])).toEqual([
      [50, 60, true],
      [10, 60, false],
    ]);
    expect(pages.flatMap((one) => places(one.items))).toEqual(planted.toReversed());
  });

  it("puts a project chat before a task chat of one time and tag, and two project chats by chat number high first", async () => {
    const root = await projectsRoot("ALPHA", "BETA");
    await plantTask(root, "ALPHA-1", "Planted", "Done");
    await plantChat(root, at("ALPHA-1", 1), { created: "2026-01-01T03:00:00+03:00" });
    for (const [tag, chat] of [["BETA", 1], ["ALPHA", 1], ["ALPHA", 2]] as const) {
      await plantProjectChat(root, { tag, chat }, [], { created: "2026-01-01T00:00:00Z" });
    }
    const { server } = await world(root);

    const { data } = await page<AnyChatListItem>(server);

    expect(places(data.items)).toEqual(["ALPHA/2", "ALPHA/1", "ALPHA-1/1", "BETA/1"]);
  });

  it.each([
    ["project", "?project=BETA", ["BETA-1/1", "BETA/1"]],
    ["q against the tag", "?q=alpha", ["ALPHA/1", "ALPHA-2/1", "ALPHA-1/1"]],
    ["q against the title", "?q=ROADMAP", ["BETA/1"]],
    ["q against the tag and the title", "?q=release%20alpha", ["ALPHA/1"]],
    ["project and q", "?project=ALPHA&q=release", ["ALPHA/1"]],
  ])("keeps the project chats that %s keeps", async (_name, query, expected) => {
    const { server } = await world(await withProjectChats());

    const { data } = await page<AnyChatListItem>(server, query);

    expect(places(data.items)).toEqual(expected);
  });

  it.each<[string, ChatEvent[], { seen?: number; created?: string; at?: string }, ProjectChatListItem["status"]]>([
    ["a seen answer less than 2 days after its last event", [USER, TURN_END], { seen: 2, at: hoursAgo(47) }, { state: "needs-you" }],
    ["a seen answer 2 days after its last event", [USER, TURN_END], { seen: 2, at: hoursAgo(49) }, undefined],
    ["an unseen answer 2 days after its last event", [USER, TURN_END], { seen: 1, at: hoursAgo(72) }, { state: "needs-you" }],
    ["an answer nobody saw 2 days after its last event", [USER, TURN_END], { at: hoursAgo(72) }, { state: "needs-you" }],
    ["a seen failed chat 2 days after its last event", [USER, FAILED], { seen: 2, at: hoursAgo(72) }, undefined],
    ["an empty log less than 2 days after the chat was created", [], { created: hoursAgo(1) }, { state: "needs-you" }],
    ["an empty log 2 days after the chat was created", [], { created: hoursAgo(72) }, undefined],
  ])("gives the mark of %s", async (_name, events, fields, status) => {
    const root = await projectsRoot("ALPHA");
    await plantProjectChat(root, { tag: "ALPHA", chat: 1 }, events, fields);
    const { server } = await world(root);

    expect(await projectStatusOf(server)).toEqual(status);
  });

  it("returns an old chat to the Active group at a new message, and not at a load", async () => {
    const root = await projectsRoot("ALPHA");
    await plantProjectChat(root, { tag: "ALPHA", chat: 1 }, [USER, TURN_END], { seen: 2 });
    const { server, chats } = await world(root);
    expect(await projectStatusOf(server)).toBeUndefined();

    const live = await chats.getProjectChat("ALPHA", 1);
    expect(await projectStatusOf(server)).toBeUndefined();
    await live.append(USER);
    await live.append(TURN_END);
    await live.setSeen(4);

    expect(await projectStatusOf(server)).toEqual({ state: "needs-you" });
    expect((await page(server)).data.active).toBe(1);
  });

  it("does not load an old, fully seen chat to list it", async () => {
    const root = await projectsRoot("ALPHA");
    await plantProjectChat(root, { tag: "ALPHA", chat: 1 }, [USER, TURN_END], { seen: 2 });
    const { server, chats } = await world(root);
    const loads = vi.spyOn(chats, "getProjectChat");

    expect(await projectStatusOf(server)).toBeUndefined();

    expect(loads).not.toHaveBeenCalled();
    expect(chats.loadedProjectChat("ALPHA", 1)).toBeUndefined();
  });

  describe("with the reset time of a limit in the record, not in memory, seen to its end 3 days after its last entry", () => {
    function limited(resetsAt: string): ChatEvent[] {
      return [USER, { kind: "limit", resetsAt }, TURN_END];
    }

    it("gives the limit mark when the reset is in the future", async () => {
      const root = await projectsRoot("ALPHA");
      const resetsAt = hoursAgo(-24);
      const fields = { seen: 3, at: hoursAgo(72), limitResetsAt: resetsAt };
      await plantProjectChat(root, { tag: "ALPHA", chat: 1 }, limited(resetsAt), fields);
      const { server } = await world(root);

      expect(await projectStatusOf(server)).toEqual({ state: "needs-you", limit: { resetsAt } });
    });

    it("gives no mark, and does not load the chat, when the reset was 3 days ago", async () => {
      const root = await projectsRoot("ALPHA");
      const resetsAt = hoursAgo(72);
      const fields = { seen: 3, at: hoursAgo(72), limitResetsAt: resetsAt };
      await plantProjectChat(root, { tag: "ALPHA", chat: 1 }, limited(resetsAt), fields);
      const { server, chats } = await world(root);
      const loads = vi.spyOn(chats, "getProjectChat");

      expect(await projectStatusOf(server)).toBeUndefined();

      expect(loads).not.toHaveBeenCalled();
      expect(chats.loadedProjectChat("ALPHA", 1)).toBeUndefined();
    });

    it("gives no mark when the log has no limit", async () => {
      const root = await projectsRoot("ALPHA");
      const fields = { seen: 2, at: hoursAgo(72), limitResetsAt: hoursAgo(-24) };
      await plantProjectChat(root, { tag: "ALPHA", chat: 1 }, [USER, TURN_END], fields);
      const { server } = await world(root);

      expect(await projectStatusOf(server)).toBeUndefined();
    });
  });

  it("loads a chat whose seen is above the last entry on disk, and gives the limit mark of its log", async () => {
    const root = await projectsRoot("ALPHA");
    const resetsAt = hoursAgo(-24);
    const events: ChatEvent[] = [USER, TURN_END, { kind: "limit", resetsAt }];
    await plantProjectChat(root, { tag: "ALPHA", chat: 1 }, events, { seen: 5, at: hoursAgo(72) });
    const { server, chats } = await world(root);
    const loads = vi.spyOn(chats, "getProjectChat");

    expect(await projectStatusOf(server)).toEqual({ state: "needs-you", limit: { resetsAt } });

    expect(loads).toHaveBeenCalled();
  });

  it("keeps the mark of a chat in memory with a waiting request 2 days later, also when seen reaches the last seq", async () => {
    const root = await projectsRoot("ALPHA");
    await plantProjectChat(root, { tag: "ALPHA", chat: 1 }, [USER, TURN_END]);
    const { server, chats } = await world(root);
    const live = await chats.getProjectChat("ALPHA", 1);
    await live.append(PERMISSION);
    await live.setSeen(3);
    expect(live.chat).toMatchObject({ seen: 3, seq: 3, stateSeq: 3 });

    later(72);

    expect(await projectStatusOf(server)).toEqual({ state: "needs-you" });
  });

  it("gives no state to a project chat marked as not active, also after a restart, until its state moves", async () => {
    const root = await projectsRoot("ALPHA");
    await plantProjectChat(root, { tag: "ALPHA", chat: 1 }, [USER, TURN_END], { at: hoursAgo(1) });
    await (await (await world(root)).chats.getProjectChat("ALPHA", 1)).setInactive();
    const { server, chats } = await world(root);
    const loads = vi.spyOn(chats, "getProjectChat");

    expect(await projectStatusOf(server)).toBeUndefined();
    expect((await page(server)).data).toMatchObject({ total: 1, active: 0 });
    expect(loads).not.toHaveBeenCalled();
    expect(chats.loadedProjectChat("ALPHA", 1)).toBeUndefined();

    const live = await chats.getProjectChat("ALPHA", 1);
    expect(await projectStatusOf(server)).toBeUndefined();
    await live.append(USER);
    await live.append(TURN_END);
    expect(await projectStatusOf(server)).toEqual({ state: "needs-you" });
    expect((await page(server)).data.active).toBe(1);
  });

  it.each<[string, ChatEvent[], number, ProjectChatListItem["status"]]>([
    ["at its last entry", [USER, TURN_END], 2, undefined],
    ["after its last entry, by a log that lost lines", [USER, TURN_END], 5, undefined],
    ["before its last entry", [USER, TURN_END], 1, { state: "needs-you" }],
    ["with an empty log", [], 0, undefined],
  ])("loads a project chat marked as not active %s only when the mark is below its last entry", async (
    _case,
    events,
    inactive,
    status,
  ) => {
    const root = await projectsRoot("ALPHA");
    await plantProjectChat(root, { tag: "ALPHA", chat: 1 }, events, { inactive, created: hoursAgo(1), at: hoursAgo(1) });
    const { server, chats } = await world(root);
    const loads = vi.spyOn(chats, "getProjectChat");

    expect(await projectStatusOf(server)).toEqual(status);
    expect(loads.mock.calls.length > 0).toBe(status !== undefined);
  });

  it("gives busy to the row of a project chat while a turn runs and while a request waits, and at no other time", async () => {
    const root = await projectsRoot("ALPHA");
    await plantProjectChat(root, { tag: "ALPHA", chat: 1 }, [USER, TURN_END], { at: hoursAgo(1) });
    const { server, chats } = await world(root);
    const busyOf = async () => {
      const listed = (await page<ProjectChatListItem>(server)).data.items[0]!.busy;
      expect((await item<ProjectChatListItem>(server, "/projects/ALPHA/chats/1/item")).data.busy).toBe(listed);
      return listed;
    };

    expect(await busyOf()).toBeUndefined();
    const live = await chats.getProjectChat("ALPHA", 1);
    await live.append(USER);
    expect(await busyOf()).toBe(true);
    await live.append(PERMISSION);
    expect(await busyOf()).toBe(true);
    await live.append(TURN_END);
    expect(await busyOf()).toBeUndefined();
  });

  it("gives no state to a project chat whose log does not open, and reports it on its page alone", async () => {
    const root = await sixtyTasks();
    await plantProjectChat(root, { tag: "ALPHA", chat: 1 }, [USER, TURN_END], { created: "2026-01-01T00:30:00Z" });
    await chmod(projectLogFile(root, "ALPHA", 1), 0o000);
    onTestFinished(() => chmod(projectLogFile(root, "ALPHA", 1), 0o600));
    const { server } = await world(root);

    const first = await page<AnyChatListItem>(server);
    const second = await page<AnyChatListItem>(server, `?after=${first.data.next}`);

    expect(first.diagnostics).toEqual([]);
    expect(places(second.data.items)).toEqual([...placesDown(5, 1), ...placesDown(60, 56), "ALPHA/1"]);
    expect(second.data.items.at(-1)!.status).toBeUndefined();
    expect(second.diagnostics).toMatchObject([{ code: "chat-file-unreadable", path: projectLogFile(root, "ALPHA", 1) }]);
  });

  it("keeps the project chats of a project whose index does not open, with no state for a chat that must load", async () => {
    const root = await threeTasks();
    await plantProjectChat(root, { tag: "BETA", chat: 1 }, [USER, TURN_END], { seen: 2 });
    await plantProjectChat(root, { tag: "BETA", chat: 2 }, [USER, TURN_END], { at: hoursAgo(1) });
    await chmod(tasksDir(root, "BETA"), 0o000);
    onTestFinished(() => chmod(tasksDir(root, "BETA"), 0o700));
    const { server } = await world(root);

    const { data, diagnostics } = await page<AnyChatListItem>(server);

    expect(data.items.map((listed) => [places([listed])[0], listed.status])).toEqual([
      ["ALPHA-2/1", { state: "needs-you" }],
      ["ALPHA-1/1", { state: "needs-you" }],
      ["BETA/2", undefined],
      ["BETA/1", undefined],
    ]);
    expect(diagnostics.map((one) => one.code)).toEqual(["project-unreadable", "chat-file-unreadable"]);
  });
});

describe("GET /chats/state", () => {
  async function stateOf(server: TestServer): Promise<{ state: AgentState; diagnostics: Diagnostic[] }> {
    const response = await get(server, "/chats/state");
    expect(response.status).toBe(200);
    const { data, diagnostics } = await success<AgentStateReply>(response);
    return { state: data.state, diagnostics };
  }

  it("answers off with no chats", async () => {
    const { server } = await world(await projectsRoot("ALPHA"));

    expect(await stateOf(server)).toEqual({ state: "off", diagnostics: [] });
  });

  /** A log read from disk holds no running turn, so only a loaded chat can be working. */
  async function startTurn(chats: ChatRegistry, task: string, chat: number): Promise<void> {
    await (await chats.get(task.slice(0, task.indexOf("-")), task, chat)).append(USER);
  }

  it("answers running for one working chat", async () => {
    const root = await projectsRoot("ALPHA");
    await plantTask(root, "ALPHA-1");
    await plantChat(root, at("ALPHA-1", 1));
    const { server, chats } = await world(root);
    await startTurn(chats, "ALPHA-1", 1);

    expect((await stateOf(server)).state).toBe("running");
  });

  it("answers needs-you for a chat that needs you beside a working one, across projects", async () => {
    const root = await projectsRoot("ALPHA", "BETA");
    await plantTask(root, "ALPHA-1");
    await plantChat(root, at("ALPHA-1", 1));
    await plantTask(root, "BETA-1");
    await plantChat(root, at("BETA-1", 1), {}, [USER, TURN_END]);
    const { server, chats } = await world(root);
    await startTurn(chats, "ALPHA-1", 1);

    expect((await stateOf(server)).state).toBe("needs-you");
  });

  it("counts a failed chat as needs-you", async () => {
    const root = await projectsRoot("ALPHA");
    await plantTask(root, "ALPHA-1");
    await plantChat(root, at("ALPHA-1", 1), {}, [USER, FAILED]);
    const { server } = await world(root);

    expect((await stateOf(server)).state).toBe("needs-you");
  });

  it("does not count a chat of a task with a final status", async () => {
    const root = await projectsRoot("ALPHA");
    await plantTask(root, "ALPHA-1", "Planted", "Done");
    await plantChat(root, at("ALPHA-1", 1), {}, [USER]);
    const { server } = await world(root);

    expect((await stateOf(server)).state).toBe("off");
  });

  it("does not count a chat that is not the latest chat of its task", async () => {
    const root = await projectsRoot("ALPHA");
    await plantTask(root, "ALPHA-1");
    await plantChat(root, at("ALPHA-1", 1));
    await plantChat(root, at("ALPHA-1", 2), {}, [USER, { kind: "continued-outside", where: "terminal" }]);
    const { server, chats } = await world(root);
    await startTurn(chats, "ALPHA-1", 1);

    expect((await stateOf(server)).state).toBe("off");
  });

  it("agrees with the Active group of the list", async () => {
    const { server } = await world(await markedTasks());

    expect((await page(server)).data.active).toBe(3);
    expect((await stateOf(server)).state).toBe("needs-you");
  });

  it.each<[string, { seen?: number; at?: string }, AgentState, number]>([
    ["counts a seen project chat less than 2 days after its last event as needs-you", { seen: 2, at: hoursAgo(1) }, "needs-you", 1],
    ["does not count a seen project chat 2 days after its last event", { seen: 2 }, "off", 0],
  ])("%s, as the Active group does", async (_name, fields, state, active) => {
    const root = await projectsRoot("ALPHA");
    await plantProjectChat(root, { tag: "ALPHA", chat: 1 }, [USER, TURN_END], fields);
    const { server } = await world(root);

    expect((await stateOf(server)).state).toBe(state);
    expect((await page(server)).data.active).toBe(active);
  });

  it("does not count a chat of either kind marked as not active", async () => {
    const root = await projectsRoot("ALPHA");
    await plantTask(root, "ALPHA-1");
    await plantChat(root, at("ALPHA-1", 1), {}, [USER, TURN_END]);
    await plantProjectChat(root, { tag: "ALPHA", chat: 1 }, [USER, TURN_END], { at: hoursAgo(1) });
    const { server, chats } = await world(root);
    expect((await stateOf(server)).state).toBe("needs-you");

    await (await chats.get("ALPHA", "ALPHA-1", 1)).setInactive();
    expect((await stateOf(server)).state).toBe("needs-you");
    await (await chats.getProjectChat("ALPHA", 1)).setInactive();

    expect((await stateOf(server)).state).toBe("off");
  });

  it("answers running for one working project chat", async () => {
    const root = await projectsRoot("ALPHA");
    await plantProjectChat(root, { tag: "ALPHA", chat: 1 });
    const { server, chats } = await world(root);
    await (await chats.getProjectChat("ALPHA", 1)).append(USER);

    expect((await stateOf(server)).state).toBe("running");
  });

  it("answers with the diagnostics of the listings", async () => {
    const root = await projectsRoot("ALPHA");
    await plantTask(root, "ALPHA-1");
    await plantChat(root, at("ALPHA-1", 1));
    await plant(join(chatFolder(root, "ALPHA", "1", 2), "chat.json"), "{");
    const { server, chats } = await world(root);
    await startTurn(chats, "ALPHA-1", 1);

    const { state, diagnostics } = await stateOf(server);

    expect(state).toBe("running");
    expect(diagnostics).toMatchObject([{ code: "chat-file-unreadable" }]);
  });

  it("refuses a query", async () => {
    const { server } = await world(await projectsRoot("ALPHA"));

    const response = await get(server, "/chats/state?project=ALPHA");

    expect(response.status).toBe(400);
    expect(await failure(response)).toMatchObject({ code: "malformed-request" });
  });
});

describe("GET /chats/{id}/{chat}", () => {
  /** ALPHA-1 with chat 1 ended and chat 2 running. */
  async function twoChats(): Promise<World> {
    const root = await projectsRoot("ALPHA");
    await plantTask(root, "ALPHA-1", "Parse the tree");
    await plantChat(root, at("ALPHA-1", 1), { created: "2026-01-01T00:01:00Z" }, [USER, TURN_END]);
    await plantChat(root, at("ALPHA-1", 2), { created: "2026-01-01T00:02:00Z" }, [USER]);
    return world(root);
  }

  it.each([1, 2])("gives chat %d as the list gives it", async (chat) => {
    const { server } = await twoChats();
    const listed = (await page(server)).data.items.find((one) => one.chat === chat);

    const { data, diagnostics } = await item(server, `/chats/ALPHA-1/${chat}`);

    expect(data).toEqual(listed);
    expect(data.status === undefined).toBe(chat === 1);
    expect(diagnostics).toEqual([]);
  });

  it("gives no state to the latest chat of a task in a final status", async () => {
    const root = await projectsRoot("ALPHA");
    await plantTask(root, "ALPHA-1", "Planted", "Done");
    await plantChat(root, at("ALPHA-1", 1), {}, [USER]);
    const { server } = await world(root);

    const { data } = await item(server, "/chats/ALPHA-1/1");

    expect(data.status).toBeUndefined();
  });

  it("takes the chat before a broken latest chat as the latest, and reports the broken one", async () => {
    const root = await projectsRoot("ALPHA");
    await plantTask(root, "ALPHA-1");
    await plantChat(root, at("ALPHA-1", 1), {}, [USER]);
    await plant(join(chatFolder(root, "ALPHA", "1", 2), "chat.json"), "{");
    const { server } = await world(root);

    const { data, diagnostics } = await item(server, "/chats/ALPHA-1/1");

    expect(data.status).toEqual({ state: "needs-you" });
    expect(diagnostics).toMatchObject([{ code: "chat-file-unreadable" }]);
  });

  it.each([
    ["an unknown project", "/chats/GAMMA-1/1", 404, "project-not-found"],
    ["a task the index does not hold", "/chats/ALPHA-9/1", 404, "task-not-found"],
    ["an id with no dash", "/chats/ALPHA/1", 404, "task-not-found"],
    ["a chat that does not exist", "/chats/ALPHA-1/5", 404, "chat-not-found"],
    ["a query", "/chats/ALPHA-1/1?full=true", 400, "malformed-request"],
  ])("refuses %s", async (_name, path, status, code) => {
    const { server } = await twoChats();

    const response = await get(server, path);

    expect(response.status).toBe(status);
    expect(await failure(response)).toMatchObject({ code });
  });

  it.each([
    ["of 0", "0"],
    ["with a leading zero", "01"],
    ["that is a word", "last"],
  ])("refuses a chat number %s with chat-not-found, as the chat routes of one task do", async (_name, chat) => {
    const { server } = await twoChats();

    const response = await get(server, `/chats/ALPHA-1/${chat}`);

    expect(response.status).toBe(404);
    expect(await failure(response)).toEqual({ kind: "store", code: "chat-not-found", message: "this is not a chat number" });
  });

  it.each([
    ["a broken record", (chat: string) => plant(join(chat, "chat.json"), "{")],
    ["no event log", (chat: string) => rm(join(chat, "events.jsonl"))],
    ["an event log with a second name", (chat: string) => link(join(chat, "events.jsonl"), join(chat, "copy.jsonl"))],
  ])("refuses a chat with %s, which the list leaves out, with chat-unreadable", async (_name, build) => {
    const root = await projectsRoot("ALPHA");
    await plantTask(root, "ALPHA-1");
    await plantChat(root, at("ALPHA-1", 1));
    await build(chatFolder(root, "ALPHA", "1", 1));
    const { server } = await world(root);

    const response = await get(server, "/chats/ALPHA-1/1");

    expect(response.status).toBe(422);
    expect(await failure(response)).toMatchObject({ code: "chat-unreadable" });
    expect((await page(server)).data.items).toEqual([]);
  });
});

describe("GET /projects/{project}/chats/{chat}/item", () => {
  it.each(["ALPHA", "BETA"])("gives chat 1 of %s as the list gives it", async (tag) => {
    const { server } = await world(await withProjectChats());
    const listed = (await page<AnyChatListItem>(server)).data.items
      .find((one) => !("task" in one) && one.tag === tag && one.chat === 1);

    const { data, diagnostics } = await item<ProjectChatListItem>(server, `/projects/${tag}/chats/1/item`);

    expect(data).toEqual(listed);
    expect(data.status === undefined).toBe(tag === "BETA");
    expect(diagnostics).toEqual([]);
  });

  it.each([
    ["an unknown project", "/projects/GAMMA/chats/1/item", 404, "project-not-found"],
    ["a chat that does not exist", "/projects/ALPHA/chats/5/item", 404, "chat-not-found"],
    ["a chat number of 0", "/projects/ALPHA/chats/0/item", 404, "chat-not-found"],
    ["a chat number that is a word", "/projects/ALPHA/chats/last/item", 404, "chat-not-found"],
    ["a query", "/projects/ALPHA/chats/1/item?full=true", 400, "malformed-request"],
  ])("refuses %s", async (_name, path, status, code) => {
    const { server } = await world(await withProjectChats());

    const response = await get(server, path);

    expect(response.status).toBe(status);
    expect(await failure(response)).toMatchObject({ code });
  });

  it("refuses a chat with no event log with chat-unreadable, and the list leaves it out and reports it", async () => {
    const root = await projectsRoot("ALPHA");
    await plantProjectChat(root, { tag: "ALPHA", chat: 1 });
    await rm(projectLogFile(root, "ALPHA", 1));
    const { server } = await world(root);

    const response = await get(server, "/projects/ALPHA/chats/1/item");
    const { data, diagnostics } = await page<AnyChatListItem>(server);

    expect(response.status).toBe(422);
    expect(await failure(response)).toMatchObject({ code: "chat-unreadable" });
    expect(data.items).toEqual([]);
    expect(diagnostics).toMatchObject([{ code: "chat-file-unreadable", path: projectLogFile(root, "ALPHA", 1) }]);
  });
});
