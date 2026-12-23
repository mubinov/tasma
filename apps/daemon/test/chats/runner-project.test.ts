import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { RequestError } from "@agentclientprotocol/sdk";
import type { ChatEvent, FeedEvent } from "@tasma/protocol";
import type { AgentAdapter } from "../../src/agents/adapter.js";
import { ChatStartRefusal } from "../../src/chats/runner.js";
import { chatFolder, logOf, logUntil, projectChatFolder, send, target, until } from "../helpers.js";
import { actAsAdapter, forever, modelOption, modeOption, PERMISSION, QUESTION, SESSION, text } from "../agents/fake-agent.js";
import type { Script } from "../agents/fake-agent.js";
import {
  defaultsFile,
  endedByRunner,
  fakeAdapter,
  filtered,
  foldersOf,
  heldTurns,
  NEXT,
  PICK,
  plantDefaults,
  projectFoldersOf,
  promptText,
  requestOf,
  SAVED_MANUAL,
  START,
  world,
} from "./runner-world.js";

const PROJECT_START = { tag: "ALPHA", title: "Plan the release", agent: "claude", text: "Build the parser", client: "app" } as const;

const USER_MESSAGE = { text: PROJECT_START.text, client: PROJECT_START.client } as const;

const STEP_PROMPT = "Mark each command.";

const USER_EVENT: ChatEvent = { kind: "user", ...USER_MESSAGE };

function projectChatEvents(feed: FeedEvent[]): FeedEvent[] {
  return feed.filter((event) => event.kind === "project-chat");
}

async function refusal(start: Promise<unknown>): Promise<ChatStartRefusal> {
  try {
    await start;
  } catch (error) {
    if (error instanceof ChatStartRefusal) return error;
    throw error;
  }
  throw new Error("the start was not refused");
}

describe("createChatRunner.startProjectChat", () => {
  it("makes chat 1 of the project in its folder, and gives the agent the text as its first prompt", async () => {
    const { runner, root, folder, processes, feed } = await world();

    const live = await runner.startProjectChat(PROJECT_START);
    const log = await logUntil(live, "turn-end");

    expect(live.chat).toMatchObject({ chat: 1, title: PROJECT_START.title, agent: "claude", folder, session: SESSION });
    const stored: unknown = JSON.parse(await readFile(join(projectChatFolder(root, "ALPHA", 1), "chat.json"), "utf8"));
    expect(stored).toMatchObject({ title: PROJECT_START.title, agent: "claude", folder });
    expect(processes[0]?.folder).toBe(folder);
    expect(processes[0]?.prompts.map(promptText)).toEqual([PROJECT_START.text]);
    expect(log).toEqual([USER_EVENT, { kind: "turn-end", stopReason: "end_turn" }]);
    expect(projectChatEvents(feed)).toEqual([
      { kind: "project-chat", tag: "ALPHA", chat: 1, state: "working" },
      { kind: "project-chat", tag: "ALPHA", chat: 1, state: "needs-you" },
    ]);
  });

  it("refuses an agent with no adapter and a project with no folder before it makes a chat", async () => {
    const supported = await world();
    expect(await refusal(supported.runner.startProjectChat({ ...PROJECT_START, agent: "codex" })))
      .toMatchObject({ code: "agent-not-supported" });
    await expect(supported.chats.getProjectChat("ALPHA", 1)).rejects.toMatchObject({ code: "chat-not-found" });

    const homeless = await world({ config: () => "name: Alpha\n" });
    expect(await refusal(homeless.runner.startProjectChat(PROJECT_START))).toMatchObject({ code: "project-has-no-folder" });
    await expect(homeless.chats.getProjectChat("ALPHA", 1)).rejects.toMatchObject({ code: "chat-not-found" });
  });

  it("writes the failure of the launch into the chat, and starts no agent", async () => {
    const { runner, processes } = await world({ adapter: fakeAdapter({ failed: "No agent here" }).adapter });

    const live = await runner.startProjectChat(PROJECT_START);

    expect(await logOf(live)).toEqual([USER_EVENT, { kind: "failed", reason: "No agent here" }]);
    expect(processes).toEqual([]);
  });
});

describe("the options of the start of a project chat", () => {
  const OPTIONS = [modeOption(), modelOption()];

  /** A script with `OPTIONS` that records each set as `<configId>=<value>` and each prompt as `prompt <text>`. */
  function recording(extra: Script = {}): { script: Script; seen: string[] } {
    const seen: string[] = [];
    const script: Script = {
      configOptions: OPTIONS,
      ...extra,
      setConfigOption(params, fake) {
        seen.push(`${params.configId}=${String(params.value)}`);
        return (extra.setConfigOption ?? actAsAdapter)(params, fake);
      },
      async prompt(params) {
        seen.push(`prompt ${promptText(params)}`);
        return { stopReason: "end_turn" };
      },
    };
    return { script, seen };
  }

  async function storedChat(root: string): Promise<unknown> {
    return JSON.parse(await readFile(join(projectChatFolder(root, "ALPHA", 1), "chat.json"), "utf8"));
  }

  async function storedDefaults(root: string): Promise<unknown> {
    return JSON.parse(await readFile(defaultsFile(root), "utf8"));
  }

  it("sets the picks before the first prompt, the model first, and saves them to the chat and to the defaults", async () => {
    const { script, seen } = recording();
    const { runner, root, errors } = await world({ script });
    await plantDefaults(root, SAVED_MANUAL);

    const live = await runner.startProjectChat({ ...PROJECT_START, options: { mode: "acceptEdits", model: "large" } });
    await logUntil(live, "turn-end");

    expect(seen).toEqual(["model=large", "mode=acceptEdits", `prompt ${PROJECT_START.text}`]);
    expect(await storedChat(root)).toMatchObject({ options: { mode: "acceptEdits", model: "large" } });
    expect(await storedDefaults(root)).toEqual({ claude: { mode: "acceptEdits", model: "large" } });
    expect(errors).toEqual([]);
  });

  it("sets bypassPermissions and saves it to the chat, not to the defaults", async () => {
    const { script, seen } = recording();
    const { runner, root, errors } = await world({ script });
    await plantDefaults(root, SAVED_MANUAL);

    const live = await runner.startProjectChat({ ...PROJECT_START, options: { mode: "bypassPermissions" } });
    await logUntil(live, "turn-end");

    expect(seen).toEqual(["mode=bypassPermissions", `prompt ${PROJECT_START.text}`]);
    expect(await storedChat(root)).toMatchObject({ options: { mode: "bypassPermissions" } });
    expect(await storedDefaults(root)).toEqual(SAVED_MANUAL);
    expect(errors).toEqual([]);
  });

  it("replaces a saved default of the same option", async () => {
    const { script, seen } = recording();
    const { runner, root } = await world({ script });
    await plantDefaults(root, { claude: { mode: "acceptEdits" } });

    const live = await runner.startProjectChat({ ...PROJECT_START, options: { mode: "auto" } });
    await logUntil(live, "turn-end");

    expect(seen).toEqual(["mode=auto", `prompt ${PROJECT_START.text}`]);
    expect(await storedDefaults(root)).toEqual({ claude: { mode: "auto" } });
  });

  it("does not set or save a value that the session does not offer, writes one fault line and sends the prompt", async () => {
    const { script, seen } = recording();
    const { runner, root, errors } = await world({ script });
    await plantDefaults(root, SAVED_MANUAL);

    const live = await runner.startProjectChat({ ...PROJECT_START, options: { model: "huge" } });
    await logUntil(live, "turn-end");

    expect(seen).toEqual([`prompt ${PROJECT_START.text}`]);
    expect(await storedChat(root)).not.toHaveProperty("options");
    expect(await storedDefaults(root)).toEqual(SAVED_MANUAL);
    expect(errors).toEqual([
      'tasma-daemon: chat 1 of project ALPHA: the pick "huge" of "model" at the start did not apply: '
      + 'the agent of chat 1 of project ALPHA offers no value "huge" for "model"\n',
    ]);
  });

  it("writes a fault line when the agent refuses a pick, and sends the prompt", async () => {
    const { script, seen } = recording({
      setConfigOption: () => Promise.reject(new Error("auto needs another model")),
    });
    const { runner, root, errors } = await world({ script });
    await plantDefaults(root, SAVED_MANUAL);

    const live = await runner.startProjectChat({ ...PROJECT_START, options: { mode: "auto" } });
    await logUntil(live, "turn-end");

    expect(seen).toEqual(["mode=auto", `prompt ${PROJECT_START.text}`]);
    expect(await storedDefaults(root)).toEqual(SAVED_MANUAL);
    expect(errors).toEqual([
      'tasma-daemon: chat 1 of project ALPHA: the pick "auto" of "mode" at the start did not apply: '
      + 'the agent of chat 1 of project ALPHA refused "auto" for "mode": auto needs another model\n',
    ]);
  });

  it("writes one fault line for a pick whose save to the defaults fails", async () => {
    const { script, seen } = recording();
    const { runner, root, errors } = await world({ script });
    await mkdir(join(defaultsFile(root), "inside"), { recursive: true });

    const live = await runner.startProjectChat({ ...PROJECT_START, options: { mode: "acceptEdits" } });
    await logUntil(live, "turn-end");

    expect(seen).toEqual(["mode=acceptEdits", `prompt ${PROJECT_START.text}`]);
    expect(await storedChat(root)).toMatchObject({ options: { mode: "acceptEdits" } });
    const lines = errors.filter((line) => line.startsWith("tasma-daemon: chat 1 of project ALPHA: "));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^tasma-daemon: chat 1 of project ALPHA: the value "acceptEdits" of "mode" is not saved as the default of claude: /);
  });

  it("refuses a hidden value with option-refused before it makes a chat", async () => {
    const { runner, chats, processes } = await world();

    const error = await refusal(runner.startProjectChat({ ...PROJECT_START, options: { model: "large", mode: "plan" } }));

    expect(error).toMatchObject({ code: "option-refused", message: 'the agent claude offers no value "plan" for "mode"' });
    await expect(chats.getProjectChat("ALPHA", 1)).rejects.toMatchObject({ code: "chat-not-found" });
    expect(processes).toEqual([]);
  });

  it("applies and saves nothing when the daemon stops before the session opens", async () => {
    const script: Script = { configOptions: OPTIONS, newSession: () => forever() };
    const { runner, root, processes, errors } = await world({ script });

    const live = await runner.startProjectChat({ ...PROJECT_START, options: { mode: "acceptEdits" } });
    await until(() => processes[0]?.newSession !== undefined, "the agent opens the session");
    await runner.close();

    expect(processes[0]?.configSets).toEqual([]);
    expect(live.chat.options).toBeUndefined();
    expect(existsSync(defaultsFile(root))).toBe(false);
    expect(errors).toEqual([
      'tasma-daemon: chat 1 of project ALPHA: the pick "acceptEdits" of "mode" at the start did not apply: '
      + "chat 1 of project ALPHA cannot run: the daemon is stopping\n",
    ]);
  });
});

describe("the commands of the runner on a project chat", () => {
  it("sends a message as the next turn", async () => {
    const { runner, processes } = await world();
    const live = await runner.startProjectChat(PROJECT_START);
    await logUntil(live, "turn-end");

    await runner.message(live, NEXT);
    await until(() => processes[0]?.prompts.length === 2, "the agent got the message");

    expect(processes[0]?.prompts.map(promptText)).toEqual([PROJECT_START.text, NEXT.text]);
  });

  it("cancels the turn that runs", async () => {
    const { script } = heldTurns();
    const { runner, processes } = await world({ script });
    const live = await runner.startProjectChat(PROJECT_START);
    await until(() => processes[0]?.prompts.length === 1, "the turn runs");

    await runner.cancel(live, { client: "web" });

    expect((await logUntil(live, "turn-end")).at(-1)).toEqual({ kind: "turn-end", stopReason: "cancelled" });
  });

  it("gives the answers of a permission request and of a question to the agent", async () => {
    const answers: unknown[] = [];
    const { runner } = await world({
      script: {
        async prompt(_params, agent) {
          answers.push(await agent.permission());
          answers.push(await agent.question());
          return { stopReason: "end_turn" };
        },
      },
    });
    const live = await runner.startProjectChat(PROJECT_START);

    const permission = requestOf(await logUntil(live, "permission"));
    await runner.answerPermission(live, permission, { optionId: "allow", client: "web" });
    const question = requestOf((await logUntil(live, "question")).filter((event) => event.kind === "question"));
    await runner.answerQuestion(live, question, { action: "decline", client: "web" });

    expect(await logUntil(live, "turn-end")).toEqual([
      USER_EVENT,
      { kind: "permission", request: permission, permission: PERMISSION },
      { kind: "permission-resolved", request: permission, outcome: { outcome: "selected", optionId: "allow" }, client: "web" },
      { kind: "question", request: question, question: QUESTION },
      { kind: "question-resolved", request: question, answer: { action: "decline" }, client: "web" },
      { kind: "turn-end", stopReason: "end_turn" },
    ]);
    expect(answers).toEqual([{ outcome: { outcome: "selected", optionId: "allow" } }, { action: "decline" }]);
  });

  it("sets a picked option and saves it in the record of the project chat", async () => {
    const { runner, root } = await world({ script: { configOptions: [modeOption()] } });
    const live = await runner.startProjectChat(PROJECT_START);
    await logUntil(live, "turn-end");

    await expect(runner.setOption(live, PICK)).resolves.toEqual([]);

    const stored: unknown = JSON.parse(await readFile(join(projectChatFolder(root, "ALPHA", 1), "chat.json"), "utf8"));
    expect(stored).toMatchObject({ options: { mode: "acceptEdits" } });
  });

  it("names the record of the project chat in the diagnostic of a pick it could not save", async () => {
    const { runner, root } = await world({ script: { configOptions: [modeOption()] } });
    const live = await runner.startProjectChat(PROJECT_START);
    await logUntil(live, "turn-end");
    vi.spyOn(live, "setOptions").mockRejectedValue(new Error("the disk is full"));

    await expect(runner.setOption(live, PICK)).resolves.toEqual([{
      code: "option-not-saved",
      message: 'the value "acceptEdits" of "mode" is not saved in this chat: the disk is full',
      path: join(projectChatFolder(root, "ALPHA", 1), "chat.json"),
    }]);
  });

  it("names the chat with its project in a refusal", async () => {
    const { runner } = await world({ script: { prompt: () => forever() } });
    const live = await runner.startProjectChat(PROJECT_START);

    await expect(runner.answerPermission(live, "r-9", { optionId: "allow", client: "web" }))
      .rejects.toMatchObject({ code: "already-answered", message: "request r-9 of chat 1 of project ALPHA is not open" });
    await expect(runner.stop(live))
      .rejects.toMatchObject({ code: "turn-running", message: "a turn of chat 1 of project ALPHA is running" });
  });

  it("interrupts a project chat in a turn at close", async () => {
    const { script } = heldTurns();
    const { runner, processes } = await world({ script });
    const live = await runner.startProjectChat(PROJECT_START);
    await until(() => processes[0]?.prompts.length === 1, "the turn runs");

    await runner.close();

    expect((await logOf(live)).at(-1)).toEqual({ kind: "interrupted" });
  });
});

describe("the idle stop of a project chat", () => {
  it("ends the agent after the limit of a project chat, and resumes the stored session at the next message", async () => {
    const idleLimit = vi.fn(async () => 60_000);
    const { runner, processes } = await world({ idleLimit, projectIdleMs: 30 });
    const live = await runner.startProjectChat(PROJECT_START);
    await logUntil(live, "turn-end");

    await endedByRunner(processes[0]);
    await until(() => runner.running(live) === undefined, "the chat stopped running");
    await runner.message(live, NEXT);
    await until(() => processes[1]?.prompts.length === 1, "the agent got the message");

    expect(processes[1]?.resumes.map((resume) => resume.sessionId)).toEqual([SESSION]);
    expect(processes[1]?.prompts.map(promptText)).toEqual([NEXT.text]);
    expect(idleLimit).not.toHaveBeenCalled();
  });
});

describe("a project chat fails", () => {
  it("when the agent lost a session it answered in, with the project chat text of the adapter", async () => {
    const { runner } = await world({
      script: {
        async prompt(_params, agent) {
          await agent.update(text("Done"));
          return { stopReason: "end_turn" };
        },
        resume: () => Promise.reject(RequestError.resourceNotFound(SESSION)),
      },
    });
    const live = await runner.startProjectChat(PROJECT_START);
    await logUntil(live, "turn-end");
    await runner.stop(live);

    await runner.message(live, NEXT);

    expect((await logUntil(live, "failed")).slice(-2)).toEqual([
      { kind: "user", ...NEXT },
      { kind: "failed", reason: "The agent lost the project chat" },
    ]);
  });

  it("when its folder is gone at a relaunch, with no mention of a step", async () => {
    const { runner, chats, processes } = await world();
    const gone = join(await target(), "moved");
    const live = await chats.createProjectChat("ALPHA", { title: PROJECT_START.title, agent: "claude", folder: gone }, USER_MESSAGE);

    await runner.message(live, NEXT);

    expect((await logUntil(live, "failed")).at(-1)).toEqual({
      kind: "failed",
      reason: `The folder of this chat no longer exists: ${gone}. Start a new chat.`,
    });
    expect(processes).toEqual([]);
  });
});

describe("the session meta of a project chat", () => {
  const metaOf = (tag: string) => ({ systemPrompt: { append: `The project is ${tag}.` } });

  function withProjectMeta(): AgentAdapter {
    return { ...fakeAdapter().adapter, sessionMeta: { systemPrompt: { append: "A step chat." } }, projectSessionMeta: metaOf };
  }

  it("opens the session with the meta of the tag, and resumes it with the same meta in the next process", async () => {
    const { root, runner, processes, folder } = await world({ adapter: withProjectMeta() });
    const live = await runner.startProjectChat(PROJECT_START);
    await logUntil(live, "turn-end");

    await runner.stop(live);
    await runner.message(live, NEXT);
    await until(() => processes[1]?.prompts.length === 1, "the agent got the message");

    expect(processes[0]?.newSession).toEqual({ cwd: folder, mcpServers: [], ...projectFoldersOf(root), _meta: metaOf("ALPHA") });
    expect(processes[1]?.resumes).toEqual([{ sessionId: SESSION, cwd: folder, mcpServers: [], ...projectFoldersOf(root), _meta: metaOf("ALPHA") }]);
  });

  it("resumes with the new tag after a rename of the project", async () => {
    const { root, runner, processes, folder, server } = await world({ adapter: withProjectMeta() });
    const live = await runner.startProjectChat(PROJECT_START);
    await logUntil(live, "turn-end");

    await runner.stop(live);
    expect((await send(server, "POST", "/projects/ALPHA/rename", { tag: "BETA" })).status).toBe(200);
    await runner.message(live, NEXT);
    await until(() => processes[1]?.prompts.length === 1, "the agent got the message");

    expect(processes[1]?.resumes).toEqual([{ sessionId: SESSION, cwd: folder, mcpServers: [], ...projectFoldersOf(root, "BETA"), _meta: metaOf("BETA") }]);
  });

  it("opens the session with no meta when the adapter has no meta of a project chat", async () => {
    const { root, runner, processes, folder } = await world({
      adapter: { ...fakeAdapter().adapter, sessionMeta: { systemPrompt: { append: "A step chat." } } },
    });
    const live = await runner.startProjectChat(PROJECT_START);
    await logUntil(live, "turn-end");

    expect(processes[0]?.newSession).toEqual({ cwd: folder, mcpServers: [], ...projectFoldersOf(root) });
  });
});

describe("the system prompt of a project chat", () => {
  const promptOf = (tag: string) => `The project is ${tag}.`;
  const fieldOf = (tag: string) => ({ mode: "append", content: [{ type: "text", text: promptOf(tag) }] });

  function withSystemPrompt(): AgentAdapter {
    return { ...fakeAdapter().adapter, projectSystemPrompt: promptOf };
  }

  it("opens the session with the text of the tag, and resumes it with the same text in the next process", async () => {
    const { root, runner, processes, folder } = await world({ adapter: withSystemPrompt() });
    const live = await runner.startProjectChat(PROJECT_START);
    await logUntil(live, "turn-end");

    await runner.stop(live);
    await runner.message(live, NEXT);
    await until(() => processes[1]?.prompts.length === 1, "the agent got the message");

    expect(processes[0]?.newSession).toEqual({ cwd: folder, mcpServers: [], ...projectFoldersOf(root), systemPrompt: fieldOf("ALPHA") });
    expect(processes[1]?.resumes).toEqual([{ sessionId: SESSION, cwd: folder, mcpServers: [], ...projectFoldersOf(root), systemPrompt: fieldOf("ALPHA") }]);
  });

  it("resumes with the new tag after a rename of the project", async () => {
    const { root, runner, processes, folder, server } = await world({ adapter: withSystemPrompt() });
    const live = await runner.startProjectChat(PROJECT_START);
    await logUntil(live, "turn-end");

    await runner.stop(live);
    expect((await send(server, "POST", "/projects/ALPHA/rename", { tag: "BETA" })).status).toBe(200);
    await runner.message(live, NEXT);
    await until(() => processes[1]?.prompts.length === 1, "the agent got the message");

    expect(processes[1]?.resumes).toEqual([{ sessionId: SESSION, cwd: folder, mcpServers: [], ...projectFoldersOf(root, "BETA"), systemPrompt: fieldOf("BETA") }]);
  });

  it("is the text of the project also when the adapter has a text of a step chat", async () => {
    const adapter = { ...withSystemPrompt(), stepSystemPrompt: STEP_PROMPT };
    const { root, runner, processes, folder } = await world({ adapter });
    const live = await runner.startProjectChat(PROJECT_START);
    await logUntil(live, "turn-end");

    expect(processes[0]?.newSession).toEqual({ cwd: folder, mcpServers: [], ...projectFoldersOf(root), systemPrompt: fieldOf("ALPHA") });
  });

  it("is not sent on the new and the resumed session of a step chat", async () => {
    const { root, runner, processes, folder } = await world({ adapter: withSystemPrompt() });
    const live = await runner.start(START);
    await logUntil(live, "turn-end");

    await runner.stop(live);
    await runner.message(live, NEXT);
    await until(() => processes[1]?.prompts.length === 1, "the agent got the message");

    expect(processes[0]?.newSession).toEqual({ cwd: folder, mcpServers: [], ...foldersOf(root) });
    expect(processes[1]?.resumes).toEqual([{ sessionId: SESSION, cwd: folder, mcpServers: [], ...foldersOf(root) }]);
  });
});

describe("the system prompt of a step chat", () => {
  it("opens the session with the text of the adapter, and resumes it with the same text in the next process", async () => {
    const adapter = { ...fakeAdapter().adapter, stepSystemPrompt: STEP_PROMPT };
    const { root, runner, processes, folder } = await world({ adapter });
    const live = await runner.start(START);
    await logUntil(live, "turn-end");

    await runner.stop(live);
    await runner.message(live, NEXT);
    await until(() => processes[1]?.prompts.length === 1, "the agent got the message");

    const systemPrompt = { mode: "append", content: [{ type: "text", text: STEP_PROMPT }] };
    expect(processes[0]?.newSession).toEqual({ cwd: folder, mcpServers: [], ...foldersOf(root), systemPrompt });
    expect(processes[1]?.resumes).toEqual([
      { sessionId: SESSION, cwd: folder, mcpServers: [], ...foldersOf(root), systemPrompt },
    ]);
  });
});

describe("a rename of the project of a running project chat", () => {
  it("keeps the run on the same handle, which answers a message and publishes with the new tag", async () => {
    const { runner, processes, feed, server } = await world({
      script: {
        async prompt(_params, agent) {
          await agent.update(text("Done"));
          return { stopReason: "end_turn" };
        },
      },
    });
    const live = await runner.startProjectChat(PROJECT_START);
    await logUntil(live, "turn-end");

    expect((await send(server, "POST", "/projects/ALPHA/rename", { tag: "BETA" })).status).toBe(200);
    await runner.message(live, NEXT);
    const log = await logUntil(live, "turn-end");

    expect(live.tag).toBe("BETA");
    expect(log.slice(-3)).toEqual([{ kind: "user", ...NEXT }, filtered(text("Done")), { kind: "turn-end", stopReason: "end_turn" }]);
    expect(processes).toHaveLength(1);
    expect(projectChatEvents(feed).slice(-2)).toEqual([
      { kind: "project-chat", tag: "BETA", chat: 1, state: "working" },
      { kind: "project-chat", tag: "BETA", chat: 1, state: "needs-you" },
    ]);
  });
});

describe("agent titles", () => {
  const request = "Build the parser\n" + "with detailed diagnostics ".repeat(20);
  const initial = { ...PROJECT_START, text: request, title: "Build the parser" };
  const echo = request.replace(/\s+/g, " ").slice(0, 255) + "…";

  it.each([
    [[echo], initial.title],
    [[echo, "Parser diagnostics"], "Parser diagnostics"],
    [["First summary", "  Final summary\nsecond line"], "Final summary"],
    [["😀".repeat(202)], "😀".repeat(200)],
    [["  "], initial.title],
  ] as const)("applies title updates %j in order", async (titles, expected) => {
    const { runner, feed } = await world({ script: {
      async prompt(_params, agent) {
        for (const title of titles) await agent.update({ sessionUpdate: "session_info_update", title });
        await agent.update({ sessionUpdate: "session_info_update", _meta: {} });
        await agent.update({ sessionUpdate: "session_info_update", title: null });
        return { stopReason: "end_turn" };
      },
    } });
    const live = await runner.startProjectChat(initial);
    await logUntil(live, "turn-end");
    expect(live.chat.title).toBe(expected);
    if (titles[0] === echo) expect(projectChatEvents(feed)).toHaveLength(expected === initial.title ? 2 : 3);
  });

  it("keeps a generated title when a later prompt repeats as the title", async () => {
    const { runner } = await world({ script: {
      async prompt(params, agent) {
        const words = promptText(params);
        await agent.update({ sessionUpdate: "session_info_update", title: words === initial.text ? "Parser" : words });
        return { stopReason: "end_turn" };
      },
    } });
    const live = await runner.startProjectChat(initial);
    await logUntil(live, "turn-end");
    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");
    expect(live.chat.title).toBe("Parser");
  });

  it("keeps the name that the user gave during the turn", async () => {
    const { script, finish } = heldTurns();
    const { runner, processes } = await world({ script });
    const live = await runner.startProjectChat(initial);
    await until(() => processes[0]?.prompts.length === 1, "the turn started");
    await live.rename("Release checklist");
    await processes[0]!.update({ sessionUpdate: "session_info_update", title: "Parser" });
    await logUntil(live, "update");
    finish();
    await logUntil(live, "turn-end");
    await live.written();
    expect(live.chat.title).toBe("Release checklist");
  });

  it("filters a steer echoed by the agent", async () => {
    const { script, finish } = heldTurns();
    script.steer = async (params, agent) => {
      await agent.update({ sessionUpdate: "session_info_update", title: promptText(params) });
      return { outcome: "injected" };
    };
    const { runner, processes } = await world({ script });
    const live = await runner.startProjectChat(initial);
    await until(() => processes[0]?.prompts.length === 1, "the turn started");
    await runner.message(live, NEXT);
    await logUntil(live, "update");
    finish();
    await logUntil(live, "turn-end");
    expect(live.chat.title).toBe(initial.title);
  });

  it("filters the complete prompt after a stopped service adds a note", async () => {
    const { runner, processes } = await world({
      projectIdleMs: 50,
      adapter: { ...fakeAdapter().adapter, backgroundCommands: () => ({
        note() {},
        running: async () => ({ jobsEnded: 0, running: [{ mark: "service", name: "Preview" }] }),
      }) },
      script: { async prompt(params, agent) {
        await agent.update({ sessionUpdate: "session_info_update", title: promptText(params) });
        return { stopReason: "end_turn" };
      } },
    });
    const live = await runner.startProjectChat(initial);
    await logUntil(live, "turn-end");
    await endedByRunner(processes[0]);
    await until(() => runner.running(live) === undefined, "the chat stopped running");
    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");
    expect(promptText(processes[1]!.prompts[0]!)).toContain("Preview");
    expect(live.chat.title).toBe(initial.title);
  });

  it("keeps agent titles out of task chat records", async () => {
    const { root, runner } = await world({ script: { async prompt(_params, agent) {
      await agent.update({ sessionUpdate: "session_info_update", title: "Parser" });
      return { stopReason: "end_turn" };
    } } });
    const live = await runner.start(START);
    await logUntil(live, "turn-end");
    const file = join(chatFolder(root, live.tag, "1", live.chat.chat), "chat.json");
    expect(JSON.parse(await readFile(file, "utf8"))).not.toHaveProperty("title");
  });

  it("reports a failed title write and lets the turn finish", async () => {
    const { script, finish } = heldTurns();
    const { runner, processes, errors } = await world({ script });
    const live = await runner.startProjectChat(initial);
    await until(() => processes[0]?.prompts.length === 1, "the turn started");
    vi.spyOn(live, "setTitle").mockRejectedValueOnce(new Error("title write failed"));
    await processes[0]!.update({ sessionUpdate: "session_info_update", title: "Parser" });
    await until(() => errors.some((line) => line.includes("title write failed")), "the failure was reported");
    finish();
    await logUntil(live, "turn-end");
    expect(live.chat.title).toBe(initial.title);
  });
});
