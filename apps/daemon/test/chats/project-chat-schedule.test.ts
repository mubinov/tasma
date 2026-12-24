import { describe, expect, it, onTestFinished } from "vitest";
import type { ProjectChatInput } from "@tasma/engine";
import type { AgentStateReply, ChatListPage, ProjectChat, ProjectChatListItem } from "@tasma/protocol";
import { chatListRoutes } from "../../src/chats/list-routes.js";
import { createChatRegistry } from "../../src/chats/registry.js";
import type { ChatRegistry } from "../../src/chats/registry.js";
import { chatRoutes } from "../../src/chats/routes.js";
import type { ChatRunner } from "../../src/chats/runner.js";
import type { StepChats } from "../../src/chats/start.js";
import { createProjectHost } from "../../src/projects/host.js";
import { WriteQueue } from "../../src/tasks/serialize.js";
import { get, projectsRoot, startTestServer, success } from "../helpers.js";
import type { TestServer } from "../helpers.js";

const INPUT: ProjectChatInput = { title: "Sort the inbox", agent: "claude", folder: "/srv/alpha" };

const SCHEDULE = { id: 3, name: "Morning inbox", at: "2026-03-04T08:00:00+02:00" };

const PROMPT = { text: "Sort the new letters", client: "schedule" };

const MESSAGE = { text: "Sort the new letters", client: "app" };

/** A daemon with the chat read and the list routes over a tree. A second call over the same tree is a restart. */
async function world(root: string): Promise<{ chats: ChatRegistry; server: TestServer }> {
  const host = createProjectHost({ root });
  const chats = createChatRegistry({ root, host, writes: new WriteQueue() });
  onTestFinished(async () => {
    chats.close();
    await host.close();
  });
  const server = await startTestServer([
    // The read of a chat uses neither the runner nor the starts.
    ...chatRoutes(chats, {} as ChatRunner, {} as StepChats),
    ...chatListRoutes({ root, host, chats }),
  ]);
  return { chats, server };
}

async function data<T>(server: TestServer, path: string): Promise<T> {
  const response = await get(server, path);
  expect(response.status).toBe(200);
  const answer = await success<T>(response);
  expect(answer.diagnostics).toEqual([]);
  return answer.data;
}

/** Chat 1 of ALPHA in the chat read, in the list and in the route of one item. */
async function reads(server: TestServer): Promise<(ProjectChat | ProjectChatListItem)[]> {
  const page = await data<ChatListPage>(server, "/chats");
  expect(page.items).toHaveLength(1);
  return [
    await data<ProjectChat>(server, "/projects/ALPHA/chats/1"),
    page.items[0] as ProjectChatListItem,
    await data<ProjectChatListItem>(server, "/projects/ALPHA/chats/1/item"),
  ];
}

describe("the schedule of a project chat", () => {
  it("is in the chat read and in the list item, and stays after a restart", async () => {
    const root = await projectsRoot("ALPHA");
    const before = await world(root);
    await before.chats.createProjectChat("ALPHA", { ...INPUT, schedule: SCHEDULE }, MESSAGE);

    for (const read of await reads(before.server)) expect(read.schedule).toEqual(SCHEDULE);

    const after = await world(root);
    for (const read of await reads(after.server)) expect(read.schedule).toEqual(SCHEDULE);
  });

  it("takes the chat out of Active when its turn ends, and after a restart the list does not load it", async () => {
    const root = await projectsRoot("ALPHA");
    const before = await world(root);
    const live = await before.chats.createProjectChat("ALPHA", { ...INPUT, schedule: SCHEDULE }, PROMPT);
    await live.append({ kind: "turn-end", stopReason: "end_turn" });
    const after = await world(root);

    for (const { server } of [before, after]) {
      const page = await data<ChatListPage>(server, "/chats");
      expect(page).toMatchObject({ total: 1, active: 0 });
      expect(page.items[0]).not.toHaveProperty("status");
      expect(await data<AgentStateReply>(server, "/chats/state")).toEqual({ state: "off" });
    }
    expect(after.chats.loadedProjectChat("ALPHA", 1)).toBeUndefined();
  });

  it("keeps an interrupted chat in Active with needs-you", async () => {
    const root = await projectsRoot("ALPHA");
    await (await world(root)).chats.createProjectChat("ALPHA", { ...INPUT, schedule: SCHEDULE }, PROMPT);

    const { server } = await world(root);

    const page = await data<ChatListPage>(server, "/chats");
    expect(page).toMatchObject({ active: 1, items: [{ status: { state: "needs-you" } }] });
    expect(await data<AgentStateReply>(server, "/chats/state")).toEqual({ state: "needs-you" });
  });

  it("is no key of a chat that no schedule started", async () => {
    const { chats, server } = await world(await projectsRoot("ALPHA"));
    const live = await chats.createProjectChat("ALPHA", INPUT, MESSAGE);

    expect(live.chat).not.toHaveProperty("schedule");
    for (const read of await reads(server)) expect(read).not.toHaveProperty("schedule");
  });
});
