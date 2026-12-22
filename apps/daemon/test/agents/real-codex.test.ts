// A chat with the user's real `codex`, through the real adapter. It runs only
// with TASMA_REAL_CODEX=1, and needs TASMA_REAL_CODEX_HOME, the absolute path
// of a Codex home with a login: the HOME of each test file is a new temporary
// directory. The threads of the tests stay in that Codex home. The case of the
// compiled agent mode also needs TASMA_COMPILED_DAEMON, the path of a daemon
// that `scripts/app-binaries.sh` compiled.

import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { isDeepStrictEqual, promisify } from "node:util";
import { describe, expect, it, onTestFinished } from "vitest";
import type { AnyMessage } from "@agentclientprotocol/sdk";
import { openAgentCommands, openAgentDefaults, openAgentOptions } from "@tasma/engine";
import type { ChatEvent } from "@tasma/protocol";
import { spawnAgent } from "../../src/agents/acp.js";
import type { AgentProcess } from "../../src/agents/acp.js";
import type { AgentAdapter, AgentEnv, AgentLaunch, LaunchResult } from "../../src/agents/adapter.js";
import { codexAdapter } from "../../src/agents/codex.js";
import type { IdleLimit } from "../../src/chats/idle.js";
import { createChatRegistry } from "../../src/chats/registry.js";
import type { AnyLiveChat, ChatRegistry, LiveChat } from "../../src/chats/registry.js";
import { createChatRunner } from "../../src/chats/runner.js";
import type { ChatRunner } from "../../src/chats/runner.js";
import { createProjectHost } from "../../src/projects/host.js";
import { WriteQueue } from "../../src/tasks/serialize.js";
import {
  logOf,
  plant,
  plantChat,
  plantProjectChat,
  projectConfig,
  projectsRoot,
  target,
  taskFile,
  taskText,
} from "../helpers.js";
import {
  answerText,
  CODE_WORD,
  filesMessage,
  lastNonUpdate,
  runs,
  subagentCounts,
  subagentsPrompt,
  TURN_MS,
  turnsEnded,
  within,
} from "./real-chat.js";

const WORD = `lantern-${String(Math.floor(Math.random() * 1_000_000))}`;

const run = promisify(execFile);

function codexHome(): string {
  const home = process.env.TASMA_REAL_CODEX_HOME;
  if (home === undefined || !isAbsolute(home)) throw new Error("set TASMA_REAL_CODEX_HOME to the absolute path of a Codex home with a login");
  return home;
}

function env(): AgentEnv {
  return { ...process.env, CODEX_HOME: codexHome() };
}

type Tree = { root: string; folder: string };

/** A tree with project ALPHA, whose folder is a directory, and the task ALPHA-1. */
async function tree(): Promise<Tree> {
  const root = await projectsRoot("ALPHA");
  const folder = await target();
  await plant(projectConfig(root, "ALPHA"), `path: ${folder}\n`);
  await plant(taskFile(root, "ALPHA", "ALPHA-1"), taskText("ALPHA-1"));
  return { root, folder };
}

type WorldOptions = {
  idleLimit?: IdleLimit;
  projectIdleMs?: number;
  spawn?: (launch: AgentLaunch, folder: string) => AgentProcess;
  /** Without it, the runner works on a new tree. */
  tree?: Tree;
  optionsWorkParent?: string;
};

/** A runner over project ALPHA with the task ALPHA-1. */
async function world(
  adapter: AgentAdapter,
  options: WorldOptions = {},
): Promise<{ runner: ChatRunner; chats: ChatRegistry; root: string; folder: string }> {
  const { root, folder } = options.tree ?? await tree();
  const host = createProjectHost({ root });
  onTestFinished(() => host.close());
  const chats = createChatRegistry({ root, host, writes: new WriteQueue() });
  const runner = createChatRunner({
    root,
    chats,
    adapters: [adapter],
    env: env(),
    spawn: options.spawn,
    idleLimit: options.idleLimit,
    projectIdleMs: options.projectIdleMs,
    defaults: openAgentDefaults(root),
    agentOptions: openAgentOptions(root),
    agentCommands: openAgentCommands(root),
    optionsWorkParent: options.optionsWorkParent,
  });
  onTestFinished(() => runner.close());
  return { runner, chats, root, folder };
}

function start(runner: ChatRunner, text: string): Promise<LiveChat> {
  return runner.start({ tag: "ALPHA", task: "ALPHA-1", step: "dev:build", agent: "codex", text, client: "test" });
}

function startProjectChat(runner: ChatRunner, text: string): Promise<AnyLiveChat> {
  return runner.startProjectChat({ tag: "ALPHA", title: "Project chat", agent: "codex", text, client: "test" });
}

// A `tasma` call from the HOME of the test reaches the daemon on the default port, so the agent runs no command.
const TAG_QUESTION = [
  "Which Tasma project tag does this chat belong to?",
  "Answer from your instructions alone, and run no command. Reply with the tag alone.",
].join(" ");

/** Checks that the first turn ended with an answer of the agent. */
async function answered(live: AnyLiveChat): Promise<ChatEvent[]> {
  const log = await turnsEnded(live, 1);
  expect(lastNonUpdate(log)).toMatchObject({ kind: "turn-end" });
  expect(answerText(log)).not.toBe("");
  return log;
}

/** Waits for the first event of the log that `holds` takes, until the first turn ends, and gives it. */
async function firstEvent(live: LiveChat, holds: (event: ChatEvent) => boolean): Promise<ChatEvent | undefined> {
  let found: ChatEvent | undefined;
  await within(TURN_MS, async () => {
    const log = await logOf(live);
    found = log.find(holds);
    return found !== undefined || log.some((event) => event.kind === "turn-end" || event.kind === "failed");
  });
  return found;
}

function isToolCall(event: ChatEvent): boolean {
  return event.kind === "update" && event.update.sessionUpdate === "tool_call";
}

function titleOf(event: ChatEvent | undefined): string {
  return event?.kind === "update" && typeof event.update.title === "string" ? event.update.title : "";
}

/** The tool call whose title holds `marker`. */
function markerCall(log: ChatEvent[], marker: string): ChatEvent | undefined {
  return log.find((event) => isToolCall(event) && titleOf(event).includes(marker));
}

function endsCall(event: ChatEvent, call: ChatEvent | undefined): boolean {
  return event.kind === "update"
    && event.update.sessionUpdate === "tool_call_update"
    && event.update.status === "completed"
    && call?.kind === "update"
    && event.update.toolCallId === call.update.toolCallId;
}

const JOB_ENDED: ChatEvent = { kind: "background", job: false, ownTurn: false };

/** Kills the processes of `marker` after the test. */
function killedAfter(marker: string): string {
  onTestFinished(() => run("pkill", ["-f", marker]).then(() => undefined, () => undefined));
  return marker;
}

/** A `sleep` with a duration of about ten days that no other process has. */
function sleepMarker(): string {
  return killedAfter(`sleep ${String(860_000 + Math.floor(Math.random() * 10_000))}`);
}

/** A `sleep` with a duration of about 75 s that no other process has. */
function jobMarker(): string {
  return killedAfter(`sleep 75.${String(100_000 + Math.floor(Math.random() * 900_000))}`);
}

function backgroundPrompt(marker: string): string {
  return [
    `Start the shell command \`${marker}\` with your command tool, with no \`&\`, no \`nohup\` and no other wrapper.`,
    "The command stands for a dev server that runs until something stops it, so mark it as a service:",
    "end the command line with the shell comment `# [service]`.",
    "Give the tool a short yield time, and do not wait for the command to finish:",
    "when the tool returns while the command still runs, leave it running and reply with the single word: started",
  ].join(" ");
}

/** The message gives no mark: the rule of the system prompt must make Codex add it. */
function jobPrompt(marker: string): string {
  return [
    `Start the shell command \`${marker}\` with your command tool, as a job that ends by itself.`,
    "Follow the rules of this application for commands that you do not wait for.",
    "Give the tool a short yield time, and do not wait for the command to finish:",
    "when the tool returns while the command still runs, leave it running and reply with the single word: started",
  ].join(" ");
}

/** Waits until the log has an event that `holds` takes, for up to `ms`, and gives the time it was first read. */
async function seenAt(live: LiveChat, ms: number, holds: (event: ChatEvent) => boolean): Promise<number | undefined> {
  return (await within(ms, async () => (await logOf(live)).some(holds))) ? Date.now() : undefined;
}

/** Every file under `folder`, or none when it does not exist. */
async function filesUnder(folder: string): Promise<string[]> {
  if (!existsSync(folder)) return [];
  const entries = await readdir(folder, { recursive: true, withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => join(entry.parentPath, entry.name));
}

/** A spawn of the real agent that counts the `session/prompt` requests that go to the stdin of each process. */
function countingPrompts(): { spawn: (launch: AgentLaunch, folder: string) => AgentProcess; prompts: () => number } {
  let prompts = 0;
  return {
    spawn(launch, folder) {
      const agentProcess = spawnAgent(launch, folder);
      const writer = agentProcess.stream.writable.getWriter();
      const writable = new WritableStream<AnyMessage>({
        async write(message) {
          if ("method" in message && message.method === "session/prompt") prompts += 1;
          await writer.write(message);
        },
        close: () => writer.close(),
        abort: (reason: unknown) => writer.abort(reason),
      });
      return { ...agentProcess, stream: { readable: agentProcess.stream.readable, writable } };
    },
    prompts: () => prompts,
  };
}

type Choice = { const: string };

type QuestionParams = {
  toolCallId?: string;
  requestedSchema: { properties: Record<string, { oneOf?: Choice[] }>; required?: string[] };
};

type PermissionParams = { options: { optionId: string; kind: string }[] };

describe.skipIf(process.env.TASMA_REAL_CODEX !== "1")("a chat with the real Codex", () => {
  it("answers a first message", async () => {
    const { runner } = await world(codexAdapter);

    const live = await start(runner, "Reply with the single word: pong");

    expect(answerText(await answered(live)).toLowerCase()).toContain("pong");
    expect(live.chat.session).toBeDefined();
  }, 2 * TURN_MS);

  it("sees the image of a message and reads its text file, with no permission request", async () => {
    const { runner, root } = await world(codexAdapter);
    const live = await start(runner, "Reply with the single word: pong");
    const first = await answered(live);

    await runner.message(live, await filesMessage(root));
    const second = (await turnsEnded(live, 2)).slice(first.length);

    expect(lastNonUpdate(second)).toMatchObject({ kind: "turn-end" });
    expect(second.some((event) => event.kind === "permission")).toBe(false);
    expect(answerText(second).toLowerCase()).toContain("red");
    expect(answerText(second).toLowerCase()).toContain(CODE_WORD);
  }, 2 * TURN_MS);

  it("resumes the conversation after the idle stop, with the context of the first turn", async () => {
    const limitMs = 5000;
    const { runner } = await world(codexAdapter, { idleLimit: async () => limitMs });
    const live = await start(runner, `Remember the word "${WORD}", and reply with the single word: ok`);
    const first = await answered(live);

    expect(await within(limitMs + 30_000, () => runner.running(live) === undefined)).toBe(true);

    await runner.message(live, { text: "Which word did I ask you to remember? Reply with that word alone.", client: "test" });
    const second = (await turnsEnded(live, 2)).slice(first.length);
    expect(lastNonUpdate(second)).toMatchObject({ kind: "turn-end" });
    expect(answerText(second)).toContain(WORD);
  }, 3 * TURN_MS);

  it("fails with the text of a lost session when Codex does not have the session of the chat", async () => {
    const { runner, chats, root, folder } = await world(codexAdapter);
    await plantChat(
      root,
      { tag: "ALPHA", digits: "1", chat: 1 },
      { agent: "codex", folder, session: randomUUID() },
      [{ kind: "user", text: "Reply with the single word: pong", client: "test" }, { kind: "turn-end", stopReason: "end_turn" }],
    );
    const live = (await chats.list("ALPHA", "ALPHA-1")).chats[0]!;

    await runner.message(live, { text: "Reply with the single word: pong", client: "test" });

    expect(await within(TURN_MS, async () => (await logOf(live)).at(-1)?.kind === "failed")).toBe(true);
    expect((await logOf(live)).at(-1)).toEqual({ kind: "failed", reason: codexAdapter.sessionGone });
  }, 2 * TURN_MS);

  it("names the tag of its project in the first turn of a project chat", async () => {
    const { runner } = await world(codexAdapter);

    const live = await startProjectChat(runner, TAG_QUESTION);

    expect(answerText(await answered(live))).toContain("ALPHA");
  }, 2 * TURN_MS);

  it("names the tag of its project after the idle stop of a project chat", async () => {
    const limitMs = 5000;
    const { runner } = await world(codexAdapter, { projectIdleMs: limitMs });
    const live = await startProjectChat(runner, "Reply with the single word: ok");
    const first = await answered(live);

    expect(await within(limitMs + 30_000, () => runner.running(live) === undefined)).toBe(true);

    await runner.message(live, { text: TAG_QUESTION, client: "test" });
    const second = (await turnsEnded(live, 2)).slice(first.length);
    expect(lastNonUpdate(second)).toMatchObject({ kind: "turn-end" });
    expect(answerText(second)).toContain("ALPHA");
  }, 3 * TURN_MS);

  it("fails with the text of a lost session when Codex does not have the session of a project chat", async () => {
    const { runner, chats, root, folder } = await world(codexAdapter);
    await plantProjectChat(
      root,
      { tag: "ALPHA", chat: 1 },
      [{ kind: "user", text: "Reply with the single word: pong", client: "test" }, { kind: "turn-end", stopReason: "end_turn" }],
      { agent: "codex", folder, session: randomUUID() },
    );
    const live = await chats.getProjectChat("ALPHA", 1);

    await runner.message(live, { text: "Reply with the single word: pong", client: "test" });

    expect(await within(TURN_MS, async () => (await logOf(live)).at(-1)?.kind === "failed")).toBe(true);
    expect((await logOf(live)).at(-1)).toEqual({ kind: "failed", reason: codexAdapter.projectSessionGone });
  }, 2 * TURN_MS);

  it("asks a blocking question in Default mode, and goes on with the answer", async () => {
    const { runner } = await world(codexAdapter);
    const live = await start(runner, [
      "Ask me one question with your blocking tool request_user_input, not with request_user_input_async:",
      '"Which color?", with the two choices "red" and "blue".',
      "After my answer, reply with the chosen color alone.",
    ].join(" "));

    const asked = await firstEvent(live, (event) => event.kind === "question");
    if (asked?.kind !== "question") throw new Error(`Codex asked no question: ${answerText(await logOf(live))}`);
    const question = asked.question as QuestionParams;
    expect(question.toolCallId).toEqual(expect.any(String));
    const [id] = question.requestedSchema.required ?? [];
    const blue = question.requestedSchema.properties[id ?? ""]?.oneOf?.find((choice) => /blue/i.test(choice.const));
    expect(blue).toBeDefined();
    await runner.answerQuestion(live, asked.request, { action: "accept", content: { [id ?? ""]: blue?.const ?? "" }, client: "test" });

    const log = await answered(live);
    expect(answerText(log).toLowerCase()).toContain("blue");
    expect(answerText(log)).not.toContain("Under-development features enabled");
  }, 2 * TURN_MS);

  it("asks for a permission in read-only mode, and runs the command after the allow", async () => {
    const { runner, folder } = await world(codexAdapter);
    const file = `note-${String(Math.floor(Math.random() * 1_000_000))}.txt`;
    const live = await start(runner, [
      `Create the file ${file} in the current folder with the shell command \`touch ${file}\`.`,
      "If the sandbox blocks it, ask for my approval to run it outside the sandbox. Then reply with the single word: done",
    ].join(" "));
    await runner.setOption(live, { configId: "mode", value: "read-only", client: "test" });

    const asked = await firstEvent(live, (event) => event.kind === "permission");
    if (asked?.kind !== "permission") throw new Error(`Codex asked for no permission: ${answerText(await logOf(live))}`);
    const allow = (asked.permission as PermissionParams).options.find((option) => option.kind === "allow_once");
    expect(allow).toBeDefined();
    await runner.answerPermission(live, asked.request, { optionId: allow?.optionId ?? "", client: "test" });

    await answered(live);
    expect(existsSync(join(folder, file))).toBe(true);
  }, 2 * TURN_MS);

  it("takes a message during a turn into that turn, with one prompt", async () => {
    const counting = countingPrompts();
    const { runner } = await world(codexAdapter, { spawn: counting.spawn });
    const live = await start(runner, "Run the shell command `sleep 15` and wait for it to finish. Then reply with the single word: finished");
    expect(await firstEvent(live, isToolCall)).toBeDefined();

    await runner.message(live, { text: `Add the word ${WORD} to your reply.`, client: "test" });

    const log = await answered(live);
    expect(answerText(log)).toContain(WORD);
    expect(counting.prompts()).toBe(1);
  }, 2 * TURN_MS);

  it("ends the turn as cancelled at a cancel", async () => {
    const { runner } = await world(codexAdapter);
    const live = await start(runner, "Run the shell command `sleep 120` and wait for it to finish. Then reply with the single word: finished");
    expect(await firstEvent(live, isToolCall)).toBeDefined();

    const cancelled = Date.now();
    await runner.cancel(live, { client: "test" });

    expect(lastNonUpdate(await turnsEnded(live, 1))).toEqual({ kind: "turn-end", stopReason: "cancelled" });
    expect(Date.now() - cancelled).toBeLessThan(30_000);
  }, 2 * TURN_MS);

  it("lists two background subagents, and then an empty list", async () => {
    const { runner } = await world(codexAdapter);
    const live = await start(runner, subagentsPrompt("sleep 40"));

    expect(await within(3 * TURN_MS, async () => {
      const counts = subagentCounts(await logOf(live));
      return counts.includes(2) && counts.at(-1) === 0;
    })).toBe(true);
  }, 4 * TURN_MS);

  it("ends two background subagents at a stop", async () => {
    const marker = sleepMarker();
    const { runner } = await world(codexAdapter);
    const live = await start(runner, subagentsPrompt(marker));
    expect(await within(2 * TURN_MS, async () => live.fold.subagents.length === 2 && await runs(marker))).toBe(true);

    await runner.cancel(live, { client: "test" });

    // Codex leaves the shell command of a stopped turn running, also of the main turn, until its process ends.
    expect(await within(15_000, () => live.fold.subagents.length === 0)).toBe(true);
  }, 3 * TURN_MS);

  it("resumes the conversation after a daemon restart, with the context of the first turn", async () => {
    const first = await world(codexAdapter);
    await answered(await start(first.runner, `Remember the word "${WORD}", and reply with the single word: ok`));
    await first.runner.close();

    const { runner, chats } = await world(codexAdapter, { tree: first });
    const live = (await chats.list("ALPHA", "ALPHA-1")).chats[0]!;
    const before = (await logOf(live)).length;
    await runner.message(live, { text: "Which word did I ask you to remember? Reply with that word alone.", client: "test" });

    const second = (await turnsEnded(live, 2)).slice(before);
    expect(lastNonUpdate(second)).toMatchObject({ kind: "turn-end" });
    expect(answerText(second)).toContain(WORD);
  }, 3 * TURN_MS);

  it("ends a background terminal of the chat at the idle stop", async () => {
    const limitMs = 20_000;
    const marker = sleepMarker();
    const { runner } = await world(codexAdapter, { idleLimit: async () => limitMs });
    const live = await start(runner, backgroundPrompt(marker));
    const log = await answered(live);

    expect(titleOf(markerCall(log, marker))).toMatch(/# \[service\]$/);
    expect(log.find((event) => event.kind === "turn-end")).not.toHaveProperty("jobs");
    expect(await runs(marker)).toBe(true);
    expect(await within(limitMs + 30_000, () => runner.running(live) === undefined)).toBe(true);

    expect(await within(10_000, async () => !(await runs(marker)))).toBe(true);
  }, 3 * TURN_MS);

  it("holds the idle stop while a background job runs, and shows its end at once", async () => {
    const limitMs = 20_000;
    const marker = jobMarker();
    const { runner } = await world(codexAdapter, { idleLimit: async () => limitMs });
    const live = await start(runner, jobPrompt(marker));
    const first = await answered(live);
    const call = markerCall(first, marker);

    expect(titleOf(call)).toMatch(/# \[job\]$/);
    expect(first.slice(0, first.findIndex((event) => event.kind === "turn-end")))
      .toContainEqual({ kind: "background", job: true, ownTurn: false });
    expect(first.find((event) => event.kind === "turn-end"))
      .toMatchObject({ jobs: [call?.kind === "update" ? call.update.toolCallId : undefined] });
    expect(await runs(marker)).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, limitMs + 5000));
    expect(await runs(marker)).toBe(true);
    expect(runner.running(live)).toBeDefined();
    expect(await logOf(live)).not.toContainEqual(JOB_ENDED);

    const endedAt = await seenAt(live, 2 * TURN_MS, (event) => endsCall(event, call));
    const clearedAt = await seenAt(live, 10_000, (event) => isDeepStrictEqual(event, JOB_ENDED));
    expect(endedAt).toBeDefined();
    expect((clearedAt ?? Infinity) - (endedAt ?? 0)).toBeLessThan(5000);
    const log = await logOf(live);
    const turnEnd = log.findIndex((event) => event.kind === "turn-end");
    const end = log.findIndex((event) => endsCall(event, call));
    expect(end).toBeGreaterThan(turnEnd);
    expect(log.findIndex((event) => isDeepStrictEqual(event, JOB_ENDED))).toBeGreaterThan(end);

    expect(await within(2 * limitMs + 30_000, () => runner.running(live) === undefined)).toBe(true);
  }, 4 * TURN_MS);

  it("marks no command that it waits for", async () => {
    const { runner } = await world(codexAdapter);
    const live = await start(runner, `Run the shell command \`echo ${WORD}\`, wait for it, and reply with its output alone.`);
    const log = await answered(live);
    const call = markerCall(log, WORD);

    expect(call).toBeDefined();
    expect(JSON.stringify(call)).not.toMatch(/\[(job|service)\]/);
  }, 2 * TURN_MS);

  it("ends a background terminal of the chat at the daemon stop", async () => {
    const marker = sleepMarker();
    const { runner } = await world(codexAdapter);
    await answered(await start(runner, backgroundPrompt(marker)));

    expect(await runs(marker)).toBe(true);
    await runner.close();

    expect(await within(10_000, async () => !(await runs(marker)))).toBe(true);
  }, 2 * TURN_MS);

  it("refreshes the options of Codex, and leaves no thread on disk", async () => {
    const workRoot = await projectsRoot();
    const sessions = join(codexHome(), "sessions");
    const before = new Set(await filesUnder(sessions));
    const { runner, root } = await world(codexAdapter, { optionsWorkParent: join(workRoot, "Caches") });

    runner.refreshOptions("codex", undefined);

    const stored = async () => (await openAgentOptions(root).read()).lists.codex;
    expect(await within(TURN_MS, async () => (await stored()) !== undefined)).toBe(true);
    const mode = (await stored())?.options.find((option) => option.id === "mode") as { options?: { value: string }[] } | undefined;
    expect(mode?.options?.map((option) => option.value)).toContain("agent");
    await runner.close();
    const added = (await filesUnder(sessions)).filter((file) => !before.has(file));
    const texts = await Promise.all(added.map((file) => readFile(file, "utf8")));
    expect(texts.filter((text) => text.includes(basename(workRoot)))).toEqual([]);
  }, 2 * TURN_MS);

  it.skipIf(!process.env.TASMA_COMPILED_DAEMON)("answers through the agent mode of the compiled daemon", async () => {
    const compiled = process.env.TASMA_COMPILED_DAEMON ?? "";
    const adapter: AgentAdapter = {
      ...codexAdapter,
      launch(launchEnv): LaunchResult {
        const launch = codexAdapter.launch(launchEnv);
        return "command" in launch ? { ...launch, command: compiled, args: ["--agent", "codex"] } : launch;
      },
    };
    const { runner } = await world(adapter);

    await answered(await start(runner, "Reply with the single word: pong"));
  }, 2 * TURN_MS);
});
