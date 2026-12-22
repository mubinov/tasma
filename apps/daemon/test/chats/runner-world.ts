// The chat runner of the tests: a daemon over one project with a fake agent,
// and the helpers that the runner tests share.

import { Buffer } from "node:buffer";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { expect, onTestFinished } from "vitest";
import type { ContentBlock, PromptResponse, SessionConfigOption, SessionUpdate } from "@agentclientprotocol/sdk";
import {
  attachmentPath,
  chatPath,
  openAgentCommands,
  openAgentDefaults,
  openAgentOptions,
  projectChatPath,
  readAttachment,
} from "@tasma/engine";
import type { AgentCommandsStore, AgentOptionsStore } from "@tasma/engine";
import type { AcpObject, ChatEvent, ChatFile, FeedEvent } from "@tasma/protocol";
import type { AgentProcess } from "../../src/agents/acp.js";
import type { AgentAdapter, AgentEnv, AgentLaunch, RunningCommand } from "../../src/agents/adapter.js";
import type { ShellEnv } from "../../src/agents/shell-env.js";
import type { AgentLimits } from "../../src/chats/agent-limits.js";
import { createChatRegistry } from "../../src/chats/registry.js";
import type { IdleLimit } from "../../src/chats/idle.js";
import type { ChatRegistry } from "../../src/chats/registry.js";
import { createChatRunner } from "../../src/chats/runner.js";
import type { ChatRunner, UserMessage } from "../../src/chats/runner.js";
import { createProjectHost } from "../../src/projects/host.js";
import { projectRoutes } from "../../src/projects/routes.js";
import { taskRoutes } from "../../src/tasks/routes.js";
import { WriteQueue } from "../../src/tasks/serialize.js";
import {
  plant,
  projectConfig,
  projectDir,
  projectsRoot,
  requestsOf,
  startTestServer,
  target,
  taskFile,
  taskText,
  until,
} from "../helpers.js";
import type { TestServer } from "../helpers.js";
import { fakeAgent } from "../agents/fake-agent.js";
import type { FakeProcess, Script } from "../agents/fake-agent.js";

export const START = { tag: "ALPHA", task: "ALPHA-1", step: "dev:build", agent: "claude", text: "Build the parser", client: "app" } as const;

export const LAUNCH: AgentLaunch = { command: "fake-agent", args: [], env: {} };

/** The `_meta` of `session/new` of a refresh of the options of the fake adapter. */
export const OPTIONS_META = { unsaved: true };

/** An adapter that launches the fake agent, records the environment it gets, and marks each update it filters. */
export function fakeAdapter(launch: AgentLaunch | { failed: string } = LAUNCH) {
  const envs: AgentEnv[] = [];
  const adapter: AgentAdapter = {
    agent: "claude",
    launch(env) {
      envs.push(env);
      return launch;
    },
    loggedIn: async () => true,
    skillFiles: () => [],
    skillListed: async () => false,
    skillsAgent: "fake-agent",
    notLoggedIn: "Log in to the agent first",
    sessionGone: "The agent lost the chat",
    projectSessionGone: "The agent lost the project chat",
    filterUpdate: (update) => ({ ...update, filtered: true }),
    optionsSessionMeta: OPTIONS_META,
    refusesCommands: true,
  };
  return { adapter, envs };
}

export type World = {
  root: string;
  folder: string;
  chats: ChatRegistry;
  runner: ChatRunner;
  /** The queue of the registry, in which a test can hold the turns of the chat writes. */
  writes: WriteQueue;
  feed: FeedEvent[];
  errors: string[];
  processes: FakeProcess[];
  envs: AgentEnv[];
  server: TestServer;
  /** The folder that holds the work folder of each refresh of the options. */
  workParent: string;
};

export type WorldOptions = {
  script?: Script;
  adapter?: AgentAdapter;
  /** Replaces `adapter`. */
  adapters?: AgentAdapter[];
  /** What the spawn does with each process it starts, before the runner gets it. */
  started?: (fake: FakeProcess) => void;
  config?: (folder: string) => string;
  chats?: (chats: ChatRegistry) => ChatRegistry;
  env?: AgentEnv;
  /** Replaces the spawn of the fake agent. */
  spawn?: (launch: AgentLaunch, folder: string) => AgentProcess;
  /** The read of the login shell. Without it, a read fails the test. With `null`, the runner uses its own read. */
  shellEnv?: ((signal: AbortSignal) => Promise<ShellEnv>) | null;
  /** Without it, the runner uses its default limit, which no test reaches. */
  idleLimit?: IdleLimit;
  /** Without it, the runner uses its default limit of a project chat, which no test reaches. */
  projectIdleMs?: number;
  /** Without it, the runner uses its default wait of `end`. */
  endGraceMs?: number;
  /** Without it, the runner uses its default hold of a running job. */
  jobHoldMs?: number;
  /** Without it, the runner uses its default wait for the own turn after the last subagent. */
  subagentWaitMs?: number;
  /** Without it, the runner uses its default wait for the close of a session. */
  closeLimitMs?: number;
  /** Without it, the runner keeps the options of the agents in the file of the tree. */
  agentOptions?: AgentOptionsStore;
  /** Without it, the runner keeps the commands of the agents in the file of each project. */
  agentCommands?: AgentCommandsStore;
  /** Without it, the runner gives the limits of the chats to no state. */
  agentLimits?: AgentLimits;
  /** Without it, the runner uses its default budget of a prompt. */
  promptBudget?: number;
  /** Without it, the runner reads the stored files with the engine. */
  readAttachment?: typeof readAttachment;
  /** The tree of an earlier world, for a restart of the daemon over it. */
  over?: World;
};

/** A daemon over project ALPHA, whose folder is a directory, with the task ALPHA-1. */
export async function world(options: WorldOptions = {}): Promise<World> {
  const { over } = options;
  const root = over?.root ?? await projectsRoot("ALPHA");
  const folder = over?.folder ?? await target();
  if (over === undefined) {
    await plant(projectConfig(root, "ALPHA"), options.config?.(folder) ?? `path: ${folder}\n`);
    await plant(taskFile(root, "ALPHA", "ALPHA-1"), taskText("ALPHA-1"));
  }
  const host = createProjectHost({ root });
  onTestFinished(() => host.close());
  const writes = new WriteQueue();
  const feed: FeedEvent[] = [];
  const publish = (event: FeedEvent) => feed.push(event);
  const registry = createChatRegistry({ root, host, writes, publish });
  const chats = options.chats?.(registry) ?? registry;
  const server = await startTestServer([
    ...projectRoutes(host, writes, registry),
    ...taskRoutes(host, { writes, chats: registry }),
  ]);
  const agents = fakeAgent(options.script);
  const { adapter, envs } = fakeAdapter();
  const errors: string[] = [];
  const workParent = join(root, "Caches");
  let unexpectedReads = 0;
  if (options.shellEnv === undefined) onTestFinished(() => expect(unexpectedReads, "reads of the shell").toBe(0));
  const unexpected = async (): Promise<ShellEnv> => {
    unexpectedReads += 1;
    return { failed: "The test reads no shell" };
  };
  const runner = createChatRunner({
    root,
    chats,
    adapters: options.adapters ?? [options.adapter ?? adapter],
    env: options.env ?? { PATH: "/usr/bin", HOME: "/home/alice" },
    spawn: options.spawn ?? ((launch, at) => {
      const fake = agents.spawn(launch, at);
      options.started?.(fake);
      return fake;
    }),
    shellEnv: options.shellEnv === null ? undefined : (options.shellEnv ?? unexpected),
    idleLimit: options.idleLimit,
    projectIdleMs: options.projectIdleMs,
    endGraceMs: options.endGraceMs,
    jobHoldMs: options.jobHoldMs,
    subagentWaitMs: options.subagentWaitMs,
    closeLimitMs: options.closeLimitMs,
    stderr: { write: (line: string) => errors.push(line) },
    defaults: openAgentDefaults(root),
    agentOptions: options.agentOptions ?? openAgentOptions(root),
    agentCommands: options.agentCommands ?? openAgentCommands(root),
    publish,
    optionsWorkParent: workParent,
    agentLimits: options.agentLimits,
    promptBudget: options.promptBudget,
    readAttachment: options.readAttachment,
  });
  onTestFinished(() => runner.close());
  return { root, folder, chats, runner, writes, feed, errors, processes: agents.processes, envs, server, workParent };
}

/** The attachments folder of chat 1, the one extra folder of its session. `task` is `undefined` for a project chat. */
export function attachmentsOf(root: string, task: string | undefined, tag = "ALPHA"): string {
  const options = { project: tag, root };
  return join(task === undefined ? projectChatPath(options, 1) : chatPath(options, task, 1), "attachments");
}

/** The fields of `session/new` and `session/resume` that name the attachments folder of chat 1 of ALPHA-1. */
export function foldersOf(root: string) {
  return { additionalDirectories: [attachmentsOf(root, START.task)] };
}

/** As `foldersOf`, for project chat 1. */
export function projectFoldersOf(root: string, tag = "ALPHA") {
  return { additionalDirectories: [attachmentsOf(root, undefined, tag)] };
}

/** A PNG file with one pixel. */
export const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
  "base64",
);

/** The image block of `PNG` in a prompt. */
export function imageOf(): ContentBlock {
  return { type: "image", data: PNG.toString("base64"), mimeType: "image/png" };
}

/**
 * A read of the stored files that waits for `release` before it reads, and
 * the number of reads that started.
 */
export function heldReads(): { read: typeof readAttachment; started: () => number; release: () => void } {
  const { opened, open } = gate();
  let started = 0;
  const read: typeof readAttachment = async (...args) => {
    started += 1;
    await opened;
    return readAttachment(...args);
  };
  return { read, started: () => started, release: open };
}

/** The link block of a stored file of chat 1 of ALPHA-1 in a prompt. */
export function linkOf(root: string, file: ChatFile): ContentBlock {
  const uri = pathToFileURL(attachmentPath({ project: "ALPHA", root }, START.task, 1, file.id, file.name)).href;
  const mimeType = file.kind === "text" ? "text/plain" : file.mediaType;
  return { type: "resource_link", uri, name: file.name, mimeType, size: file.size };
}

/** The file of the config option defaults of the tree. */
export function defaultsFile(root: string): string {
  return join(root, "agent-defaults.json");
}

export async function plantDefaults(root: string, value: unknown): Promise<void> {
  await writeFile(defaultsFile(root), JSON.stringify(value));
}

/** The file of the options that each agent sent at its last new session. */
export function optionsFile(root: string): string {
  return join(root, "agent-options.json");
}

/** The file of the last command list that each agent sent in a chat of the project. */
export function commandsFile(root: string, tag = "ALPHA"): string {
  return join(projectDir(root, tag), "chats", "agent-commands.json");
}

/** A saved mode `default`: a new session keeps the mode that it opens in, with no start mode. */
export const SAVED_MANUAL = { claude: { mode: "default" } };

/** A list of options as the daemon writes it to the log. */
export function optionsUpdate(configOptions: SessionConfigOption[]): ChatEvent {
  return { kind: "update", update: { sessionUpdate: "config_option_update", configOptions } };
}

/** The `current_mode_update` of the agent as the log keeps it. */
export function modeUpdate(currentModeId: string): ChatEvent {
  return filtered({ sessionUpdate: "current_mode_update", currentModeId });
}

export const PICK = { configId: "mode", value: "acceptEdits", client: "web" } as const;

/** A promise and the function that resolves it. */
export function gate(): { opened: Promise<void>; open: () => void } {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

export const USER: ChatEvent = { kind: "user", text: START.text, client: START.client };

export function filtered(update: AcpObject): ChatEvent {
  return { kind: "update", update: { ...update, filtered: true } };
}

export function chatState(state: "working" | "needs-you" | "failed"): FeedEvent {
  return { kind: "chat", tag: "ALPHA", task: "ALPHA-1", chat: 1, step: START.step, state };
}

/** The text of a prompt or a steering request that the agent got. */
export function promptText({ prompt }: { prompt: readonly ContentBlock[] }): string {
  return prompt.map((block) => (block.type === "text" ? block.text : "")).join("");
}

/** The id the daemon gave the open request of the log, which a resolution names. */
export function requestOf(log: ChatEvent[]): string {
  const [first] = requestsOf(log);
  if (first === undefined) throw new Error("the log holds no request");
  return first;
}

/** Waits until the runner has ended the process. */
export async function endedByRunner(fake: FakeProcess | undefined): Promise<void> {
  await until(() => (fake?.endCalls ?? 0) > 0, "the runner ended the process");
}

/**
 * Makes each process exit `ms` after the runner ends it, as a real agent does
 * after its stdin closes. `first` runs when the end starts.
 */
export function slowEnd(ms: number, first: () => void = () => {}): (fake: FakeProcess) => void {
  return (fake) => {
    const end = fake.end.bind(fake);
    let ending: Promise<void> | undefined;
    fake.end = () => (ending ??= (async () => {
      first();
      await new Promise((resolve) => setTimeout(resolve, ms));
      await end();
    })());
  };
}

/**
 * A script whose prompts stay open until `finish`, or until a `session/cancel`
 * ends the oldest one with `cancelled`.
 */
export function heldTurns(): { script: Script; finish: () => void } {
  const turns: ((result: PromptResponse) => void)[] = [];
  const script: Script = {
    prompt: () => new Promise((resolve) => turns.push(resolve)),
    cancel: () => turns.shift()?.({ stopReason: "cancelled" }),
  };
  return { script, finish: () => turns.shift()?.({ stopReason: "end_turn" }) };
}

export const CANCEL = { client: "web" };

export const JOB = { mark: "job", name: "Test loop" } as const satisfies RunningCommand;

/** What Claude sends at the end of an own turn. */
export const MARKER: SessionUpdate = { sessionUpdate: "usage_update", used: 1, size: 2, cost: { amount: 0.01, currency: "USD" } };

export const PLAN: SessionUpdate = { sessionUpdate: "plan", entries: [] };

/** The end of a command, with no turn of a message. */
export const COMMAND_END = { sessionUpdate: "tool_call_update", toolCallId: "call-7", status: "completed" } as const satisfies SessionUpdate;

export const NEXT = { text: "Now the printer", client: "web" } as const;

/** A message with a stored text file, as the runner gets it. */
export const FILED: UserMessage = {
  text: "Read the notes",
  client: "web",
  files: [{ kind: "text", mediaType: "text/plain", id: "6f1c2a4e-8b3d-4c5f-9a7e-2d4b6c8e0f13", name: "notes.txt", size: 25 }],
};
