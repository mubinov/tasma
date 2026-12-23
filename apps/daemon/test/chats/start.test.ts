import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { TaskStoreError } from "@tasma/engine";
import type { ChatAgent, ProjectChat } from "@tasma/protocol";
import type { IncomingFile } from "../../src/chats/files.js";
import { createChatRegistry } from "../../src/chats/registry.js";
import type { ChatRegistry, LiveChat } from "../../src/chats/registry.js";
import { ChatStartRefusal } from "../../src/chats/runner.js";
import type { ChatRunner } from "../../src/chats/runner.js";
import { createStepChats } from "../../src/chats/start.js";
import type { StepChats } from "../../src/chats/start.js";
import { DaemonError } from "../../src/http/failure.js";
import { createProjectHost } from "../../src/projects/host.js";
import { WriteQueue } from "../../src/tasks/serialize.js";
import {
  chatFolder,
  onWorkflow,
  plant,
  plantChat,
  plantSteps,
  plantWorkflow,
  projectConfig,
  projectsRoot,
  stepsOnly,
  stillPending,
  taskFile,
  taskText,
  userConfig,
} from "../helpers.js";

type StartInput = Parameters<ChatRunner["start"]>[0];

type ProjectStartInput = Parameters<ChatRunner["startProjectChat"]>[0];

type World = {
  root: string;
  chats: ChatRegistry;
  starts: StepChats;
  /** Each call of `start` of the runner, in call order. */
  calls: StartInput[];
  /** Each call of `startProjectChat` of the runner, in call order. */
  projectCalls: ProjectStartInput[];
  /** The chat and the client of each call of `end` of the runner, in call order. */
  ends: { chat: number; client: string }[];
  /** The name of each call of the runner, in call order. */
  order: ("start" | "end" | "startProjectChat")[];
  /** How many times the starts asked for the default agent of a new chat. */
  asked: { agent: number };
  /** Each agent whose availability the starts checked, in call order. */
  checked: ChatAgent[];
  /**
   * Replaces what the next calls of the runner, of the agent resolver and of
   * the availability check do. Without it, a start creates the chat with its
   * first message, an end does nothing, the resolver gives the agent of
   * `world`, and every agent is available.
   */
  next: {
    start?: (input: StartInput) => Promise<LiveChat>;
    end?: (live: LiveChat) => Promise<void>;
    startProjectChat?: (input: ProjectStartInput) => Promise<LiveChat<ProjectChat>>;
    agent?: () => Promise<ChatAgent>;
    unavailable?: (agent: ChatAgent) => Promise<string | undefined>;
  };
};

/**
 * Project ALPHA declares the workflow "flow", with the steps "plan" and
 * "build". ALPHA-1 is at "build", ALPHA-2 is at "plan", ALPHA-3 follows "flow"
 * with no step, and ALPHA-4 has no workflow. The daemon offers Claude and
 * Codex. The agent resolver gives `agent`.
 */
async function world(agent: ChatAgent = "claude"): Promise<World> {
  const root = await projectsRoot("ALPHA");
  await plantSteps(root, "flow", "plan", "build");
  await plant(projectConfig(root, "ALPHA"), "workflows: [flow]\n");
  await plant(taskFile(root, "ALPHA", "ALPHA-1"), onWorkflow("ALPHA-1", "flow", "build"));
  await plant(taskFile(root, "ALPHA", "ALPHA-2"), onWorkflow("ALPHA-2", "flow", "plan"));
  await plant(taskFile(root, "ALPHA", "ALPHA-3"), onWorkflow("ALPHA-3", "flow"));
  await plant(taskFile(root, "ALPHA", "ALPHA-4"), taskText("ALPHA-4"));
  const host = createProjectHost({ root });
  const chats = createChatRegistry({ root, host, writes: new WriteQueue() });
  onTestFinished(async () => {
    chats.close();
    await host.close();
  });
  const calls: StartInput[] = [];
  const projectCalls: ProjectStartInput[] = [];
  const ends: World["ends"] = [];
  const order: World["order"] = [];
  const asked = { agent: 0 };
  const next: World["next"] = {};
  const runner: Pick<ChatRunner, "start" | "end" | "startProjectChat"> = {
    start(input) {
      calls.push(input);
      order.push("start");
      if (next.start !== undefined) return next.start(input);
      const { tag, task, step, agent, text, client } = input;
      return chats.create(tag, task, { step, agent, folder: "/srv/alpha" }, { text, client });
    },
    async end(live, { client }) {
      ends.push({ chat: live.chat.chat, client });
      order.push("end");
      await next.end?.(live);
    },
    startProjectChat(input) {
      projectCalls.push(input);
      order.push("startProjectChat");
      if (next.startProjectChat !== undefined) return next.startProjectChat(input);
      const { tag, title, agent, text, client } = input;
      return chats.createProjectChat(tag, { title, agent, folder: "/srv/alpha" }, { text, client });
    },
  };
  const resolve = () => {
    asked.agent += 1;
    return next.agent === undefined ? Promise.resolve(agent) : next.agent();
  };
  const checked: ChatAgent[] = [];
  const unavailable = (one: ChatAgent) => {
    checked.push(one);
    return next.unavailable === undefined ? Promise.resolve(undefined) : next.unavailable(one);
  };
  const starts = createStepChats({ root, host, chats, runner, agent: resolve, offered: ["claude", "codex"], unavailable });
  return { root, chats, starts, calls, projectCalls, ends, order, asked, checked, next };
}

/** Writes the workflow "flow" again, with `fields` on the entry of `step`, for example `agent: codex`. */
async function plantStepFields(root: string, step: "plan" | "build", fields: string): Promise<void> {
  const entry = (name: string) =>
    `  - {name: "${name}", file: steps/${name}.md, owner: agent${name === step ? `, ${fields}` : ""}}`;
  await plantWorkflow(root, "flow", `steps:\n${entry("plan")}\n${entry("build")}\n`);
}

const NOT_INSTALLED = "Codex is not installed";

/** The refusal a start rejects with. */
async function refusal(start: Promise<unknown>): Promise<unknown> {
  return start.then(
    () => {
      throw new Error("the start was not refused");
    },
    (error: unknown) => error,
  );
}

describe("a start of the chat of a step", () => {
  it("starts a chat for the step of the task with the agent claude and the first message", async () => {
    const { starts, calls } = await world();

    const { live, started } = await starts.start("ALPHA", "ALPHA-1", "cli");

    expect(started).toBe(true);
    expect(live.chat).toMatchObject({ task: "ALPHA-1", chat: 1, step: "build", agent: "claude", seq: 1, state: "working" });
    expect(calls).toEqual([{
      tag: "ALPHA",
      task: "ALPHA-1",
      step: "build",
      agent: "claude",
      text: "Run the current step of Tasma task ALPHA-1.",
      client: "cli",
    }]);
  });

  it("starts a chat for the step with the agent of the resolver", async () => {
    const { starts, calls, asked } = await world("codex");

    const { live } = await starts.start("ALPHA", "ALPHA-1", "cli");

    expect(live.chat).toMatchObject({ task: "ALPHA-1", step: "build", agent: "codex" });
    expect(calls).toEqual([expect.objectContaining({ agent: "codex" })]);
    expect(asked.agent).toBe(1);
  });

  it("asks for the agent again at each new chat", async () => {
    const { starts, calls, next } = await world();
    await starts.start("ALPHA", "ALPHA-1", "cli");
    next.agent = () => Promise.resolve("codex");

    const { live } = await starts.start("ALPHA", "ALPHA-2", "cli");

    expect(live.chat).toMatchObject({ task: "ALPHA-2", agent: "codex" });
    expect(calls.map((call) => call.agent)).toEqual(["claude", "codex"]);
  });

  it("refuses a start whose agent resolver rejects, and calls no runner", async () => {
    const { starts, calls, next } = await world();
    const fault = new TaskStoreError("config-invalid", '"default_agent" must be a string', "/home/alice/.tasma/config.yml");
    next.agent = () => Promise.reject(fault);

    await expect(starts.start("ALPHA", "ALPHA-1", "cli")).rejects.toBe(fault);
    expect(calls).toEqual([]);
  });

  it("gives back the latest chat of the same step, and calls no runner and no agent resolver", async () => {
    const { starts, calls, asked } = await world();
    const first = await starts.start("ALPHA", "ALPHA-1", "cli");

    const second = await starts.start("ALPHA", "ALPHA-1", "app");

    expect(second.started).toBe(false);
    expect(second.live).toBe(first.live);
    expect(calls).toHaveLength(1);
    expect(asked.agent).toBe(1);
  });

  it("gives back a latest chat that needs the user", async () => {
    const { root, starts, calls } = await world();
    await plantChat(root, { tag: "ALPHA", digits: "1", chat: 1 }, { step: "build" }, [
      { kind: "user", text: "Build the parser", client: "app" },
      { kind: "turn-end", stopReason: "end_turn" },
    ]);

    const { live, started } = await starts.start("ALPHA", "ALPHA-1", "cli");

    expect(started).toBe(false);
    expect(live.chat).toMatchObject({ chat: 1, state: "needs-you" });
    expect(calls).toEqual([]);
  });

  it("starts a new chat when the latest chat is of another step", async () => {
    const { root, starts, calls } = await world();
    await plantChat(root, { tag: "ALPHA", digits: "1", chat: 1 }, { step: "build" }, [
      { kind: "user", text: "Build the parser", client: "app" },
    ]);
    await plantChat(root, { tag: "ALPHA", digits: "1", chat: 2 }, { step: "plan" }, [
      { kind: "user", text: "Plan the parser", client: "app" },
    ]);

    const { live, started } = await starts.start("ALPHA", "ALPHA-1", "cli");

    expect(started).toBe(true);
    expect(live.chat).toMatchObject({ chat: 3, step: "build" });
    expect(calls).toHaveLength(1);
  });

  it("starts a new chat when the latest chat of the step failed", async () => {
    const { starts } = await world();
    const first = await starts.start("ALPHA", "ALPHA-1", "cli");
    await first.live.append({ kind: "failed", reason: "The agent process ended with exit code 1" });

    const { live, started } = await starts.start("ALPHA", "ALPHA-1", "cli");

    expect(started).toBe(true);
    expect(live.chat).toMatchObject({ chat: 2, step: "build", state: "working" });
  });

  it("starts a new chat when the latest chat of the step has an empty log", async () => {
    const { root, starts } = await world();
    await plantChat(root, { tag: "ALPHA", digits: "1", chat: 1 }, { step: "build" }, []);

    const { live, started } = await starts.start("ALPHA", "ALPHA-1", "cli");

    expect(started).toBe(true);
    expect(live.chat).toMatchObject({ chat: 2, seq: 1 });
  });

  it("starts a task with no step at the first step of its workflow, and leaves the task as it is", async () => {
    const { root, starts, calls } = await world();
    const before = await readFile(taskFile(root, "ALPHA", "ALPHA-3"), "utf8");

    const first = await starts.start("ALPHA", "ALPHA-3", "cli");
    const second = await starts.start("ALPHA", "ALPHA-3", "cli");

    expect(first).toMatchObject({ started: true, live: { chat: { step: "plan" } } });
    expect(second.started).toBe(false);
    expect(second.live).toBe(first.live);
    expect(calls.map((call) => call.step)).toEqual(["plan"]);
    expect(await readFile(taskFile(root, "ALPHA", "ALPHA-3"), "utf8")).toBe(before);
  });

  it("refuses a task with no workflow with task-has-no-workflow", async () => {
    const { starts, calls } = await world();

    const error = await refusal(starts.start("ALPHA", "ALPHA-4", "cli"));

    expect(error).toBeInstanceOf(DaemonError);
    expect(error).toMatchObject({ code: "task-has-no-workflow" });
    expect(calls).toEqual([]);
  });

  it("refuses a workflow that the project does not declare with workflow-unknown", async () => {
    const { root, starts } = await world();
    await plantSteps(root, "other", "draft");
    await plant(taskFile(root, "ALPHA", "ALPHA-5"), onWorkflow("ALPHA-5", "other", "draft"));

    const error = await refusal(starts.start("ALPHA", "ALPHA-5", "cli"));

    expect(error).toBeInstanceOf(TaskStoreError);
    expect(error).toMatchObject({ code: "workflow-unknown" });
  });

  it("refuses a step that the workflow does not have with step-stale", async () => {
    const { root, starts, calls } = await world();
    await plant(taskFile(root, "ALPHA", "ALPHA-5"), onWorkflow("ALPHA-5", "flow", "ship"));

    const error = await refusal(starts.start("ALPHA", "ALPHA-5", "cli"));

    expect(error).toBeInstanceOf(DaemonError);
    expect(error).toMatchObject({ code: "step-stale" });
    expect(calls).toEqual([]);
  });

  it.each([
    ["an unknown task", "ALPHA", "ALPHA-9", "task-not-found"],
    ["an unknown project", "BETA", "BETA-1", "project-not-found"],
  ])("passes the refusal of %s through", async (_case, tag, task, code) => {
    const { starts } = await world();

    const error = await refusal(starts.start(tag, task, "cli"));

    expect(error).toBeInstanceOf(TaskStoreError);
    expect(error).toMatchObject({ code });
  });

  it.each(["project-has-no-folder", "agent-not-supported"] as const)(
    "turns the runner refusal %s into a refusal of the daemon with the same code",
    async (code) => {
      const { starts, next } = await world();
      next.start = () => Promise.reject(new ChatStartRefusal(code, `refused with ${code}`));

      const error = await refusal(starts.start("ALPHA", "ALPHA-1", "cli"));

      expect(error).toBeInstanceOf(DaemonError);
      expect(error).toMatchObject({ code, message: `refused with ${code}` });
    },
  );

  it("passes any other fault of the runner through", async () => {
    const { starts, next } = await world();
    const fault = new Error("the disk is full");
    next.start = () => Promise.reject(fault);

    await expect(starts.start("ALPHA", "ALPHA-1", "cli")).rejects.toBe(fault);
  });

  it("runs the next start of a task after a start that failed", async () => {
    const { starts, next } = await world();
    next.start = () => Promise.reject(new ChatStartRefusal("project-has-no-folder", "no folder"));
    await refusal(starts.start("ALPHA", "ALPHA-1", "cli"));
    delete next.start;

    const { started } = await starts.start("ALPHA", "ALPHA-1", "cli");

    expect(started).toBe(true);
  });

  it("makes one chat for two starts of one task at the same time", async () => {
    const { starts, calls } = await world();

    const [one, other] = await Promise.all([
      starts.start("ALPHA", "ALPHA-1", "cli"),
      starts.start("ALPHA", "ALPHA-1", "app"),
    ]);

    expect(calls).toHaveLength(1);
    expect(one.live).toBe(other.live);
    expect([one.started, other.started]).toEqual([true, false]);
  });

  it("does not make a start of one task wait for a start of another task", async () => {
    const { chats, starts, next } = await world();
    let release: (() => void) | undefined;
    next.start = async ({ tag, task, step, agent, text, client }) => {
      if (task === "ALPHA-1") await new Promise<void>((resolve) => (release = resolve));
      return chats.create(tag, task, { step, agent, folder: "/srv/alpha" }, { text, client });
    };

    const held = starts.start("ALPHA", "ALPHA-1", "cli");
    const other = await starts.start("ALPHA", "ALPHA-2", "cli");

    expect(other.started).toBe(true);
    expect(await stillPending(held)).toBe(true);
    release!();
    await expect(held).resolves.toMatchObject({ started: true });
  });

  it("reads the workflow from the directory that the user configuration names", async () => {
    const { root, starts } = await world();
    const elsewhere = join(root, "elsewhere");
    await plant(join(elsewhere, "flow", "workflow.yml"), stepsOnly("draft"));
    await plant(join(elsewhere, "flow", "steps", "draft.md"), "Do draft.\n");
    await plant(userConfig(root), `workflows_path: ${JSON.stringify(elsewhere)}\n`);

    const { live } = await starts.start("ALPHA", "ALPHA-3", "cli");

    expect(live.chat.step).toBe("draft");
  });

  it("gives the findings of its reads, each finding of the user configuration one time", async () => {
    const { root, starts } = await world();
    await plant(userConfig(root), "colour: blue\n");
    await mkdir(chatFolder(root, "ALPHA", "1", 1), { recursive: true });

    const { live, diagnostics } = await starts.start("ALPHA", "ALPHA-1", "cli");

    expect(live.chat.chat).toBe(2);
    expect(diagnostics.filter((diagnostic) => diagnostic.code === "config-key-unknown")).toEqual([
      expect.objectContaining({ path: userConfig(root) }),
    ]);
    expect(diagnostics.filter((diagnostic) => diagnostic.path?.startsWith(chatFolder(root, "ALPHA", "1", 1)))).toHaveLength(1);
  });
});

describe("a start that restarts the step", () => {
  it("ends the latest chat of the step, and then starts a new chat of the step with the first message", async () => {
    const { starts, calls, ends, order } = await world();
    await starts.start("ALPHA", "ALPHA-1", "cli");

    const { live, started } = await starts.start("ALPHA", "ALPHA-1", "app", true);

    expect(started).toBe(true);
    expect(live.chat).toMatchObject({ task: "ALPHA-1", chat: 2, step: "build", agent: "claude", state: "working" });
    expect(ends).toEqual([{ chat: 1, client: "app" }]);
    expect(order).toEqual(["start", "end", "start"]);
    expect(calls[1]).toEqual({ ...calls[0], client: "app" });
  });

  it("starts the new chat with the agent that the resolver gives at the restart", async () => {
    const { starts, calls, asked, next } = await world();
    await starts.start("ALPHA", "ALPHA-1", "cli");
    next.agent = () => Promise.resolve("codex");

    const { live } = await starts.start("ALPHA", "ALPHA-1", "app", true);

    expect(live.chat).toMatchObject({ chat: 2, agent: "codex" });
    expect(calls.map((call) => call.agent)).toEqual(["claude", "codex"]);
    expect(asked.agent).toBe(2);
  });

  it("asks for the agent before it ends the latest chat", async () => {
    const { starts, ends, next } = await world();
    await starts.start("ALPHA", "ALPHA-1", "cli");
    let endsWhenAsked: number | undefined;
    next.agent = () => {
      endsWhenAsked = ends.length;
      return Promise.resolve("codex");
    };

    await starts.start("ALPHA", "ALPHA-1", "app", true);

    expect(endsWhenAsked).toBe(0);
    expect(ends).toHaveLength(1);
  });

  it("refuses a restart whose agent resolver rejects, and ends no chat and starts none", async () => {
    const { starts, calls, ends, next } = await world();
    await starts.start("ALPHA", "ALPHA-1", "cli");
    const fault = new TaskStoreError("config-invalid", '"default_agent" must be a string', "/home/alice/.tasma/config.yml");
    next.agent = () => Promise.reject(fault);

    await expect(starts.start("ALPHA", "ALPHA-1", "app", true)).rejects.toBe(fault);
    expect(ends).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it.each([
    ["failed", [{ kind: "user", text: "Build the parser", client: "app" }, { kind: "failed", reason: "No agent here" }]],
    ["has an empty log", []],
  ] as const)("ends a latest chat of the step that %s, and starts a new chat", async (_case, log) => {
    const { root, starts, ends } = await world();
    await plantChat(root, { tag: "ALPHA", digits: "1", chat: 1 }, { step: "build" }, [...log]);

    const { live, started } = await starts.start("ALPHA", "ALPHA-1", "cli", true);

    expect(started).toBe(true);
    expect(live.chat.chat).toBe(2);
    expect(ends).toEqual([{ chat: 1, client: "cli" }]);
  });

  it.each([
    ["no chat", [], 1],
    ["a latest chat of another step", ["build", "plan"], 3],
  ])("starts a new chat of the step for a task with %s, and ends no chat", async (_case, steps, chat) => {
    const { root, starts, calls, ends } = await world();
    for (const [index, step] of steps.entries()) {
      await plantChat(root, { tag: "ALPHA", digits: "1", chat: index + 1 }, { step }, [
        { kind: "user", text: "Build the parser", client: "app" },
      ]);
    }

    const { live, started } = await starts.start("ALPHA", "ALPHA-1", "cli", true);

    expect(started).toBe(true);
    expect(live.chat).toMatchObject({ chat, step: "build" });
    expect(calls).toHaveLength(1);
    expect(ends).toEqual([]);
  });

  it("gives back the latest chat of the step for a restart of false", async () => {
    const { starts, calls, ends } = await world();
    const first = await starts.start("ALPHA", "ALPHA-1", "cli");

    const second = await starts.start("ALPHA", "ALPHA-1", "app", false);

    expect(second.started).toBe(false);
    expect(second.live).toBe(first.live);
    expect(calls).toHaveLength(1);
    expect(ends).toEqual([]);
  });

  it.each([
    ["a task with no workflow", "4", "build", "task-has-no-workflow"],
    ["a step that the workflow does not have", "5", "ship", "step-stale"],
  ])("refuses %s before it ends its latest chat", async (_case, digits, step, code) => {
    const { root, starts, ends } = await world();
    await plant(taskFile(root, "ALPHA", "ALPHA-5"), onWorkflow("ALPHA-5", "flow", "ship"));
    await plantChat(root, { tag: "ALPHA", digits, chat: 1 }, { step }, [
      { kind: "user", text: "Build the parser", client: "app" },
    ]);

    const error = await refusal(starts.start("ALPHA", `ALPHA-${digits}`, "cli", true));

    expect(error).toMatchObject({ code });
    expect(ends).toEqual([]);
  });

  it("refuses with chat-not-current when the task moves to another step during the end, and starts no chat", async () => {
    const { root, starts, calls, next } = await world();
    await starts.start("ALPHA", "ALPHA-1", "cli");
    next.end = () => plant(taskFile(root, "ALPHA", "ALPHA-1"), onWorkflow("ALPHA-1", "flow", "plan"));

    const error = await refusal(starts.start("ALPHA", "ALPHA-1", "app", true));

    expect(error).toBeInstanceOf(DaemonError);
    expect(error).toMatchObject({
      code: "chat-not-current",
      message: 'ALPHA-1 moved to the step "plan" while the agent of chat 1 stopped, so no chat started',
    });
    expect(calls).toHaveLength(1);
  });

  it("passes the refusal of an end through, and starts no chat", async () => {
    const { starts, calls, next } = await world();
    await starts.start("ALPHA", "ALPHA-1", "cli");
    const stop = new DaemonError("chat-not-running", "chat 1 of ALPHA-1 cannot run: the daemon is stopping");
    next.end = () => Promise.reject(stop);

    await expect(starts.start("ALPHA", "ALPHA-1", "app", true)).rejects.toBe(stop);
    expect(calls).toHaveLength(1);
  });

  it("turns a refusal of the runner start after the end into a refusal of the daemon", async () => {
    const { starts, ends, next } = await world();
    await starts.start("ALPHA", "ALPHA-1", "cli");
    next.start = () => Promise.reject(new ChatStartRefusal("project-has-no-folder", "no folder"));

    const error = await refusal(starts.start("ALPHA", "ALPHA-1", "app", true));

    expect(error).toBeInstanceOf(DaemonError);
    expect(error).toMatchObject({ code: "project-has-no-folder", message: "no folder" });
    expect(ends).toHaveLength(1);
  });

  it("runs two restarts of one task at the same time one after the other, each with a new chat", async () => {
    const { starts, ends } = await world();
    await starts.start("ALPHA", "ALPHA-1", "cli");

    const [one, other] = await Promise.all([
      starts.start("ALPHA", "ALPHA-1", "cli", true),
      starts.start("ALPHA", "ALPHA-1", "app", true),
    ]);

    expect(one).toMatchObject({ started: true, live: { chat: { chat: 2 } } });
    expect(other).toMatchObject({ started: true, live: { chat: { chat: 3 } } });
    expect(ends).toEqual([{ chat: 1, client: "cli" }, { chat: 2, client: "app" }]);
  });

  it("gives back the new chat to a start without restart that waits for the restart", async () => {
    const { starts } = await world();
    await starts.start("ALPHA", "ALPHA-1", "cli");

    const [restarted, plain] = await Promise.all([
      starts.start("ALPHA", "ALPHA-1", "app", true),
      starts.start("ALPHA", "ALPHA-1", "cli"),
    ]);

    expect(plain).toMatchObject({ started: false });
    expect(plain.live).toBe(restarted.live);
  });

  it("starts the new chat with the agent of the start, and does not ask the resolver", async () => {
    const { starts, calls, ends, asked } = await world();
    await starts.start("ALPHA", "ALPHA-1", "cli");

    const { live, started } = await starts.start("ALPHA", "ALPHA-1", "app", true, "codex");

    expect(started).toBe(true);
    expect(live.chat).toMatchObject({ chat: 2, step: "build", agent: "codex" });
    expect(ends).toEqual([{ chat: 1, client: "app" }]);
    expect(calls.map((call) => call.agent)).toEqual(["claude", "codex"]);
    expect(asked.agent).toBe(1);
  });

  it("starts the new chat with the agent of the resolver, not the agent of the old chat, for a restart with no agent", async () => {
    const { starts, calls } = await world();
    await starts.start("ALPHA", "ALPHA-1", "cli", false, "codex");

    const { live } = await starts.start("ALPHA", "ALPHA-1", "app", true);

    expect(live.chat).toMatchObject({ chat: 2, agent: "claude" });
    expect(calls.map((call) => call.agent)).toEqual(["codex", "claude"]);
  });

  it("gives the findings of its reads, each finding of the user configuration one time", async () => {
    const { root, starts } = await world();
    await starts.start("ALPHA", "ALPHA-1", "cli");
    await plant(userConfig(root), "colour: blue\n");
    await mkdir(chatFolder(root, "ALPHA", "1", 2), { recursive: true });

    const { live, diagnostics } = await starts.start("ALPHA", "ALPHA-1", "cli", true);

    expect(live.chat.chat).toBe(3);
    expect(diagnostics.filter((diagnostic) => diagnostic.code === "config-key-unknown")).toEqual([
      expect.objectContaining({ path: userConfig(root) }),
    ]);
    expect(diagnostics.filter((diagnostic) => diagnostic.path?.startsWith(chatFolder(root, "ALPHA", "1", 2)))).toHaveLength(1);
  });
});

describe("a start of the chat of a step with an agent", () => {
  it("starts a chat for the step with that agent, and does not ask the resolver", async () => {
    const { starts, calls, asked } = await world();

    const { live, started } = await starts.start("ALPHA", "ALPHA-1", "cli", false, "codex");

    expect(started).toBe(true);
    expect(live.chat).toMatchObject({ chat: 1, step: "build", agent: "codex" });
    expect(calls).toEqual([expect.objectContaining({ step: "build", agent: "codex" })]);
    expect(asked.agent).toBe(0);
  });

  it("gives back the chat of the step that continues in the same agent, and calls no runner", async () => {
    const { starts, calls, ends, asked } = await world();
    const first = await starts.start("ALPHA", "ALPHA-1", "cli", false, "codex");

    const second = await starts.start("ALPHA", "ALPHA-1", "app", false, "codex");

    expect(second.started).toBe(false);
    expect(second.live).toBe(first.live);
    expect(calls).toHaveLength(1);
    expect(ends).toEqual([]);
    expect(asked.agent).toBe(0);
  });

  it("refuses with chat-agent-differs another agent than the agent of the chat of the step that continues", async () => {
    const { starts, calls, ends, asked } = await world();
    await starts.start("ALPHA", "ALPHA-1", "cli");

    const error = await refusal(starts.start("ALPHA", "ALPHA-1", "app", false, "codex"));

    expect(error).toBeInstanceOf(DaemonError);
    expect(error).toMatchObject({
      code: "chat-agent-differs",
      message: "chat 1 of ALPHA-1 continues in claude, so no codex chat started. Restart the step to start a chat in codex",
    });
    expect(calls).toHaveLength(1);
    expect(ends).toEqual([]);
    expect(asked.agent).toBe(1);
  });

  it.each([
    ["failed", "build", [{ kind: "user", text: "Build the parser", client: "app" }, { kind: "failed", reason: "No agent here" }]],
    ["is of another step", "plan", [{ kind: "user", text: "Plan the parser", client: "app" }]],
  ] as const)("starts a new chat with that agent when the latest chat %s", async (_case, step, log) => {
    const { root, starts, calls, ends } = await world();
    await plantChat(root, { tag: "ALPHA", digits: "1", chat: 1 }, { step, agent: "claude" }, [...log]);

    const { live, started } = await starts.start("ALPHA", "ALPHA-1", "cli", false, "codex");

    expect(started).toBe(true);
    expect(live.chat).toMatchObject({ chat: 2, step: "build", agent: "codex" });
    expect(calls).toEqual([expect.objectContaining({ agent: "codex" })]);
    expect(ends).toEqual([]);
  });
});

describe("a start of the chat of a step that names an agent", () => {
  it("starts a chat in the agent of the step when it is available, and does not ask the resolver", async () => {
    const { root, starts, calls, asked, checked } = await world("claude");
    await plantStepFields(root, "build", "agent: codex");

    const reply = await starts.start("ALPHA", "ALPHA-1", "cli");

    expect(reply).toMatchObject({ started: true, live: { chat: { step: "build", agent: "codex" } } });
    expect(reply.fallback).toBeUndefined();
    expect(calls).toEqual([{
      tag: "ALPHA",
      task: "ALPHA-1",
      step: "build",
      agent: "codex",
      text: "Run the current step of Tasma task ALPHA-1.",
      client: "cli",
    }]);
    expect(checked).toEqual(["codex"]);
    expect(asked.agent).toBe(0);
  });

  it("starts a task with no step in the agent of the first step of its workflow", async () => {
    const { root, starts, checked } = await world("claude");
    await plantStepFields(root, "plan", "agent: codex");

    const { live } = await starts.start("ALPHA", "ALPHA-3", "cli");

    expect(live.chat).toMatchObject({ step: "plan", agent: "codex" });
    expect(checked).toEqual(["codex"]);
  });

  it("starts a chat in the default agent for a preferred agent that is not available, and gives the fallback", async () => {
    const { root, starts, calls, next } = await world("claude");
    await plantStepFields(root, "build", "agent: codex");
    next.unavailable = () => Promise.resolve(NOT_INSTALLED);

    const reply = await starts.start("ALPHA", "ALPHA-1", "cli");

    const fallback = { wanted: "codex", reason: NOT_INSTALLED };
    expect(reply).toMatchObject({ started: true, fallback, live: { chat: { agent: "claude" } } });
    expect(calls).toEqual([expect.objectContaining({ agent: "claude", fallback })]);
    expect(calls[0]).not.toHaveProperty("failure");
  });

  it("gives the runner the required agent that is not available with its failure, and no fallback", async () => {
    const { root, starts, calls, asked, next } = await world("claude");
    await plantStepFields(root, "build", "agent: codex, agent_required: true");
    next.unavailable = () => Promise.resolve(NOT_INSTALLED);

    const reply = await starts.start("ALPHA", "ALPHA-1", "cli");

    expect(reply.fallback).toBeUndefined();
    expect(calls).toEqual([expect.objectContaining({ agent: "codex", failure: NOT_INSTALLED })]);
    expect(calls[0]).not.toHaveProperty("fallback");
    expect(asked.agent).toBe(0);
  });

  it("refuses with agent-not-supported a step that requires an agent that the daemon does not offer, and starts no chat", async () => {
    const { root, starts, calls } = await world();
    await plantStepFields(root, "build", "agent: gemini, agent_required: true");

    const error = await refusal(starts.start("ALPHA", "ALPHA-1", "cli"));

    expect(error).toBeInstanceOf(DaemonError);
    expect(error).toMatchObject({ code: "agent-not-supported" });
    expect(calls).toEqual([]);
  });

  it("refuses a restart of a step that requires an agent that the daemon does not offer, and leaves the old chat running", async () => {
    const { root, starts, calls, ends } = await world();
    await starts.start("ALPHA", "ALPHA-1", "cli");
    await plantStepFields(root, "build", "agent: gemini, agent_required: true");

    const error = await refusal(starts.start("ALPHA", "ALPHA-1", "app", true));

    expect(error).toMatchObject({ code: "agent-not-supported" });
    expect(ends).toEqual([]);
    expect(calls).toHaveLength(1);
  });

  it("restarts a step that names Codex in Codex, after a chat in Claude", async () => {
    const { root, starts, calls } = await world("claude");
    await starts.start("ALPHA", "ALPHA-1", "cli");
    await plantStepFields(root, "build", "agent: codex");

    const { live, started } = await starts.start("ALPHA", "ALPHA-1", "app", true);

    expect(started).toBe(true);
    expect(live.chat).toMatchObject({ chat: 2, agent: "codex" });
    expect(calls.map((call) => call.agent)).toEqual(["claude", "codex"]);
  });

  it("starts a chat in the agent of the start, and checks no agent", async () => {
    const { root, starts, calls, checked } = await world();
    await plantStepFields(root, "build", "agent: codex");

    const { live } = await starts.start("ALPHA", "ALPHA-1", "cli", false, "claude");

    expect(live.chat.agent).toBe("claude");
    expect(calls.map((call) => call.agent)).toEqual(["claude"]);
    expect(checked).toEqual([]);
  });

  it("starts a step with no agent in the default agent, and checks no agent", async () => {
    const { starts, calls, asked, checked } = await world("codex");

    await starts.start("ALPHA", "ALPHA-1", "cli");

    expect(calls.map((call) => call.agent)).toEqual(["codex"]);
    expect(asked.agent).toBe(1);
    expect(checked).toEqual([]);
  });

  it("gives back the chat of the step in another agent than the agent of the step, and checks no agent", async () => {
    const { root, starts, calls, checked } = await world();
    await starts.start("ALPHA", "ALPHA-1", "cli");
    await plantStepFields(root, "build", "agent: codex");

    const { live, started } = await starts.start("ALPHA", "ALPHA-1", "cli");

    expect(started).toBe(false);
    expect(live.chat.agent).toBe("claude");
    expect(calls).toHaveLength(1);
    expect(checked).toEqual([]);
  });
});

describe("a start of a project chat", () => {
  const INPUT = { text: "Plan the release\nThen ship it", client: "app" };

  it("gives the runner the agent claude, the title, the text as typed and the client", async () => {
    const { starts, projectCalls, calls } = await world();

    const live = await starts.startProject("ALPHA", INPUT);

    expect(live.chat).toMatchObject({ chat: 1, title: "Plan the release", agent: "claude" });
    expect(projectCalls).toEqual([{
      tag: "ALPHA",
      title: "Plan the release",
      agent: "claude",
      text: INPUT.text,
      client: "app",
    }]);
    expect(calls).toEqual([]);
  });

  it("gives the runner the agent of the resolver, which it asks at each start", async () => {
    const { starts, projectCalls, asked, next } = await world("codex");

    const live = await starts.startProject("ALPHA", INPUT);
    next.agent = () => Promise.resolve("claude");
    await starts.startProject("ALPHA", INPUT);

    expect(live.chat).toMatchObject({ chat: 1, agent: "codex" });
    expect(projectCalls.map((call) => call.agent)).toEqual(["codex", "claude"]);
    expect(asked.agent).toBe(2);
  });

  it("gives the runner the agent of the start, and does not ask the resolver", async () => {
    const { starts, projectCalls, asked } = await world();

    const live = await starts.startProject("ALPHA", { ...INPUT, agent: "codex" });

    expect(live.chat).toMatchObject({ chat: 1, agent: "codex" });
    expect(projectCalls.map((call) => call.agent)).toEqual(["codex"]);
    expect(asked.agent).toBe(0);
  });

  it("asks the resolver one time for a start with no agent", async () => {
    const { starts, projectCalls, asked } = await world("codex");

    await starts.startProject("ALPHA", INPUT);

    expect(projectCalls.map((call) => call.agent)).toEqual(["codex"]);
    expect(asked.agent).toBe(1);
  });

  it("gives the runner the options of the start", async () => {
    const { starts, projectCalls } = await world();
    const options = { model: "large", mode: "acceptEdits" };

    await starts.startProject("ALPHA", { ...INPUT, options });

    expect(projectCalls).toEqual([{
      tag: "ALPHA",
      title: "Plan the release",
      agent: "claude",
      text: INPUT.text,
      client: "app",
      options,
    }]);
  });

  it("gives the runner the schedule of the start, and uses the default agent when the start names none", async () => {
    const { starts, projectCalls } = await world("codex");
    const schedule = { id: 3, name: "Morning inbox", at: "2026-01-15T10:30:00.000Z" };

    await starts.startProject("ALPHA", { ...INPUT, schedule });

    expect(projectCalls).toEqual([{
      tag: "ALPHA",
      title: "Plan the release",
      agent: "codex",
      text: INPUT.text,
      client: "app",
      schedule,
    }]);
  });

  it("gives the runner no options when the start has none", async () => {
    const { starts, projectCalls } = await world();

    await starts.startProject("ALPHA", INPUT);

    expect(projectCalls[0]).not.toHaveProperty("options");
    expect(projectCalls[0]).not.toHaveProperty("files");
    expect(projectCalls[0]).not.toHaveProperty("schedule");
  });

  describe("with files", () => {
    const FILES: IncomingFile[] = [
      { name: " \nbudget.txt\nsecond line", bytes: Buffer.from("Rent: 1200\n"), kind: { kind: "text", mediaType: "text/plain" } },
      { name: "chart.png", bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), kind: { kind: "image", mediaType: "image/png" } },
    ];

    it("gives the runner the files, and takes the title from the text", async () => {
      const { starts, projectCalls } = await world();

      await starts.startProject("ALPHA", { ...INPUT, files: FILES });

      expect(projectCalls).toEqual([{
        tag: "ALPHA",
        title: "Plan the release",
        agent: "claude",
        text: INPUT.text,
        client: "app",
        files: FILES,
      }]);
    });

    it.each([
      ["empty", ""],
      ["of whitespace only", " \n\t"],
    ])("takes the title from the first line with text of the name of the first file when the text is %s", async (_case, text) => {
      const { starts, projectCalls } = await world();

      const live = await starts.startProject("ALPHA", { text, client: "app", files: FILES });

      expect(live.chat).toMatchObject({ chat: 1, title: "budget.txt" });
      expect(projectCalls).toEqual([expect.objectContaining({ title: "budget.txt", text, files: FILES })]);
    });
  });

  it.each(["project-has-no-folder", "agent-not-supported", "option-refused"] as const)(
    "turns the runner refusal %s into a refusal of the daemon with the same code and message",
    async (code) => {
      const { starts, next } = await world();
      next.startProjectChat = () => Promise.reject(new ChatStartRefusal(code, `refused with ${code}`));

      const error = await refusal(starts.startProject("ALPHA", INPUT));

      expect(error).toBeInstanceOf(DaemonError);
      expect(error).toMatchObject({ code, message: `refused with ${code}` });
    },
  );

  it("passes any other fault of the runner through", async () => {
    const { starts, next } = await world();
    const fault = new Error("the disk is full");
    next.startProjectChat = () => Promise.reject(fault);

    await expect(starts.startProject("ALPHA", INPUT)).rejects.toBe(fault);
  });

  it.each(["BETA", "alpha"])("refuses the tag %s with project-not-found, and calls no runner", async (tag) => {
    const { starts, projectCalls } = await world();

    const error = await refusal(starts.startProject(tag, INPUT));

    expect(error).toBeInstanceOf(TaskStoreError);
    expect(error).toMatchObject({ code: "project-not-found" });
    expect(projectCalls).toEqual([]);
  });
});
