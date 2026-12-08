import { existsSync } from "node:fs";
import { mkdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { SessionUpdate } from "@agentclientprotocol/sdk";
import { TaskStoreError } from "@tasma/engine";
import type { AgentCommandsStore } from "@tasma/engine";
import type { FeedEvent } from "@tasma/protocol";
import { taskKey } from "../../src/tasks/serialize.js";
import { logUntil, send, until } from "../helpers.js";
import { forever, text } from "../agents/fake-agent.js";
import type { Script } from "../agents/fake-agent.js";
import { commandsFile, filtered, gate, NEXT, START, world } from "./runner-world.js";

const REVIEW = { name: "review", description: "Review the changes", input: { hint: "branch" } };

const STATUS = { name: "status", description: "Show the session status" };

const PROJECT_START = { tag: "ALPHA", title: "Plan the release", agent: "claude", text: "Plan it", client: "app" } as const;

function commandsUpdate(availableCommands: unknown): SessionUpdate {
  return { sessionUpdate: "available_commands_update", availableCommands } as SessionUpdate;
}

/** A script whose agent sends each of `updates` in its first turn, and then ends the turn. */
function sending(...updates: SessionUpdate[]): Script {
  return {
    async prompt(_params, agent) {
      for (const update of updates) await agent.update(update);
      return { stopReason: "end_turn" };
    },
  };
}

/** A script whose turn stays open, and a function that sends `update` in it. */
function lateUpdate(update: SessionUpdate) {
  let late!: () => Promise<unknown>;
  const script: Script = {
    async prompt(_params, agent) {
      late = () => agent.update(update).catch(() => undefined);
      return forever();
    },
  };
  return { script, late: () => late() };
}

function commandEvents(feed: FeedEvent[]): FeedEvent[] {
  return feed.filter((event) => event.kind === "agent-commands");
}

async function storedCommands(root: string, tag = "ALPHA"): Promise<unknown> {
  return JSON.parse(await readFile(commandsFile(root, tag), "utf8"));
}

describe("the commands that an agent sends in a chat", () => {
  it("are saved for the project and the agent from a task step chat as the log holds them, and announced", async () => {
    const { runner, root, feed, errors } = await world({
      script: sending(commandsUpdate([REVIEW, "status", STATUS, null, [REVIEW]])),
    });

    const live = await runner.start(START);
    const log = await logUntil(live, "turn-end");
    await runner.close();

    expect(log).toContainEqual(filtered(commandsUpdate([REVIEW, STATUS])));
    expect(await storedCommands(root)).toEqual({ claude: [REVIEW, STATUS] });
    expect(commandEvents(feed)).toEqual([{ kind: "agent-commands", tag: "ALPHA", agent: "claude" }]);
    expect(errors).toEqual([]);
  });

  it("are saved from a project chat", async () => {
    const { runner, root, feed } = await world({ script: sending(commandsUpdate([STATUS])) });

    const live = await runner.startProjectChat(PROJECT_START);
    await logUntil(live, "turn-end");
    await runner.close();

    expect(await storedCommands(root)).toEqual({ claude: [STATUS] });
    expect(commandEvents(feed)).toEqual([{ kind: "agent-commands", tag: "ALPHA", agent: "claude" }]);
  });

  it("are written and announced once for one list sent three times in a turn and again in the next turn", async () => {
    const same = commandsUpdate([REVIEW]);
    const { runner, root, feed } = await world({ script: sending(same, same, same) });

    const live = await runner.start(START);
    await logUntil(live, "turn-end");
    await until(() => commandEvents(feed).length === 1, "the list is saved");
    const first = await stat(commandsFile(root));
    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");
    await runner.close();

    expect(commandEvents(feed)).toHaveLength(1);
    expect((await stat(commandsFile(root))).mtimeMs).toBe(first.mtimeMs);
  });

  it("are not saved from an update with no list of commands, nor from any other update", async () => {
    const { runner, root, feed, errors } = await world({
      script: sending(commandsUpdate(undefined), text("Done")),
    });

    const live = await runner.start(START);
    await logUntil(live, "turn-end");
    await runner.close();

    expect(existsSync(commandsFile(root))).toBe(false);
    expect(commandEvents(feed)).toEqual([]);
    expect(errors).toEqual([]);
  });

  it("give one fault line when their write fails, publish nothing, and the chat goes on", async () => {
    const { runner, root, feed, errors } = await world({ script: sending(commandsUpdate([REVIEW])) });
    await mkdir(join(commandsFile(root), "inside"), { recursive: true });

    const live = await runner.start(START);
    await logUntil(live, "turn-end");
    await until(() => errors.length > 0, "the write failed");
    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");
    await runner.close();

    expect(errors).toHaveLength(2);
    for (const line of errors) {
      expect(line).toMatch(new RegExp(`^tasma-daemon: ${commandsFile(root)}: the commands of claude are not saved: `));
    }
    expect(commandEvents(feed)).toEqual([]);
  });

  it.each([
    ["the task", "/projects/ALPHA/tasks/ALPHA-1"],
    ["the project", "/projects/ALPHA"],
  ])("give no line, write no file and publish nothing after a delete of %s", async (_name, path) => {
    const { script, late } = lateUpdate(commandsUpdate([REVIEW]));
    const { runner, root, server, processes, feed, errors } = await world({ script });
    await runner.start(START);
    await until(() => processes[0]?.prompts.length === 1, "the turn started");

    expect((await send(server, "DELETE", path)).status).toBe(200);
    await late();
    await runner.close();

    expect(existsSync(commandsFile(root))).toBe(false);
    expect(commandEvents(feed)).toEqual([]);
    expect(errors).toEqual([]);
  });

  it("give no line and publish nothing when the save finds the project gone, and the handle forgets the chat", async () => {
    let asked = false;
    const agentCommands: AgentCommandsStore = {
      read: async () => ({ lists: {}, diagnostics: [] }),
      save: () => {
        asked = true;
        return Promise.reject(new TaskStoreError("project-not-found", "there is no directory for this project"));
      },
      path: () => "/srv/tree/agent-commands.json",
    };
    const { runner, feed, errors } = await world({ script: sending(commandsUpdate([REVIEW])), agentCommands });
    const live = await runner.start(START);
    await until(() => asked, "the save ran");
    await runner.close();

    await expect(live.append({ kind: "interrupted" })).rejects.toMatchObject({ code: "chat-not-found" });
    expect(commandEvents(feed)).toEqual([]);
    expect(errors).toEqual([]);
  });

  it("make close() wait for their write, also of a chat that stopped running before close()", async () => {
    const held = gate();
    const order: string[] = [];
    let saving = false;
    const agentCommands: AgentCommandsStore = {
      read: async () => ({ lists: {}, diagnostics: [] }),
      async save() {
        saving = true;
        await held.opened;
        order.push("written");
        return true;
      },
      path: () => "/srv/tree/agent-commands.json",
    };
    const { runner, processes } = await world({ script: sending(commandsUpdate([REVIEW])), agentCommands });
    const live = await runner.start(START);
    await until(() => saving, "the save started");
    processes[0]?.exit({ code: 0, signal: null });
    await until(() => runner.running(live) === undefined, "the chat stopped running");

    const closed = runner.close().then(() => order.push("closed"));
    setTimeout(held.open, 50);
    await closed;

    expect(order).toEqual(["written", "closed"]);
  });

  it("go to the new tag after a rename of the project, also a list that came during the rename", async () => {
    const update = commandsUpdate([REVIEW]);
    const changed = commandsUpdate([REVIEW, STATUS]);
    const turn = gate();
    let second = false;
    const { runner, root, server, writes, feed, processes } = await world({
      script: {
        async prompt(_params, agent) {
          if (second) {
            await agent.update(changed);
            return { stopReason: "end_turn" };
          }
          second = true;
          await turn.opened;
          await agent.update(update);
          return { stopReason: "end_turn" };
        },
      },
    });
    const live = await runner.start(START);
    await until(() => processes[0]?.prompts.length === 1, "the turn started");
    const held = gate();
    const holding = writes.run("ALPHA", () => held.opened);
    const asked = vi.spyOn(writes, "runAll");
    const renaming = send(server, "POST", "/projects/ALPHA/rename", { tag: "BETA" });
    turn.open();
    const chatTurn = taskKey("ALPHA", "ALPHA-1");
    await until(() => asked.mock.calls.some(([keys]) => keys.includes(chatTurn)), "the update asked for its turns");
    held.open();
    await holding;

    expect((await renaming).status).toBe(200);
    await logUntil(live, "turn-end");
    await until(() => commandEvents(feed).length === 1, "the list is saved");
    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");
    await runner.close();

    expect(await storedCommands(root, "BETA")).toEqual({ claude: [REVIEW, STATUS] });
    expect(commandEvents(feed)).toEqual([
      { kind: "agent-commands", tag: "BETA", agent: "claude" },
      { kind: "agent-commands", tag: "BETA", agent: "claude" },
    ]);
  });
});
