// The agents of the chats. One chat has at most one agent process, which the
// daemon owns: the runner starts it with the first message of the chat, writes
// every event of the agent into the chat log, ends the process when the chat
// is idle, and starts it again on the same session with the next message. The
// commands of the clients on a chat run here too: a message, a cancel, an
// answer and a pick of a config option. A session that opens gets the values
// of the chat before its first prompt.

import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { isDeepStrictEqual } from "node:util";
import type { RequestPermissionRequest, SessionConfigOption } from "@agentclientprotocol/sdk";
import { attachmentsDirectory, readAttachment, TaskStoreError } from "@tasma/engine";
import type {
  AgentCommandsStore,
  AgentDefaultsStore,
  AgentOptionsEntry,
  AgentOptionsStore,
  TaskStoreErrorCode,
} from "@tasma/engine";
import { AGENT_OPTION_RULES, chatBusy } from "@tasma/protocol";
import type {
  AcpObject,
  AgentFallback,
  ChatAgent,
  ChatCancelInput,
  ChatEvent,
  ChatFile,
  ChatLimit,
  ChatOptionChange,
  ChatSubagent,
  Diagnostic,
  PermissionAnswer,
  ProjectChat,
  ProjectChatSchedule,
  QuestionAnswer,
} from "@tasma/protocol";
import { AgentClosed, connectAgent, errorReason, isInvalidRequest, SessionNotFound, spawnAgent } from "../agents/acp.js";
import type { AgentConnection, AgentEnd, AgentHandlers, AgentProcess, AgentSession } from "../agents/acp.js";
import { cannotRun } from "../agents/adapter.js";
import type {
  AgentAdapter,
  AgentEnv,
  AgentLaunch,
  BackgroundCommands,
  BackgroundState,
  LimitSignal,
  LimitWatch,
} from "../agents/adapter.js";
import { cachesFolder } from "../agents/process.js";
import { readShellEnv } from "../agents/shell-env.js";
import type { ShellEnv } from "../agents/shell-env.js";
import { subagentTracker } from "../agents/subagents.js";
import type { SubagentTracker } from "../agents/subagents.js";
import type { Publish } from "../events/feed.js";
import { causeOf, DaemonError } from "../http/failure.js";
import { isDirectory, projectFolder } from "../projects/folder.js";
import { limitReason } from "./agent-limits.js";
import type { AgentLimits } from "./agent-limits.js";
import {
  AGENT_STEP_IDLE_MS,
  holdReason,
  idleTimer,
  JOB_HOLD_MS,
  ownTurnReason,
  PROJECT_CHAT_IDLE_MS,
  stopNote,
  subagentsReason,
} from "./idle.js";
import type { IdleLimit, IdleTimer } from "./idle.js";
import { createOptionRefresh } from "./option-refresh.js";
import { foldOptions } from "./option-list.js";
import { applyPlan, hiddenOption, isHidden, offering, optionFiles, optionsEvent, resumedValues, valueToSend } from "./options.js";
import type { IncomingFile } from "./files.js";
import { buildPrompt, PROMPT_BUDGET } from "./prompt.js";
import type { Prompt, UnsentMessage } from "./prompt.js";
import { CANCELLED, chatFault, chatName, isProjectChat, resolution, userEvent } from "./registry.js";
import type { AnyLiveChat, ChatRegistry, LiveChat, RequestKind } from "./registry.js";
import { agentTitle, isFallbackTitle, normalTitleText, titleOf } from "./title.js";

/** The refusals of a chat write that mean the chat is gone: a delete of its project or of its task. */
const GONE: ReadonlySet<TaskStoreErrorCode> = new Set(["chat-not-found", "task-not-found", "project-not-found"]);

const KIND_NAME = { permission: "permission request", question: "question" } as const;

const END_GRACE_MS = 10_000;

const SUBAGENT_WAIT_MS = 10_000;

/**
 * The daemon stop runs within the 10 s that `tasma daemon stop` and the app
 * give it: the drain, this limit and the end of the group of an agent take
 * 9.5 s at most.
 */
const CLOSE_LIMIT_MS = 1000;

/** The kinds of update that show an own turn when no turn of a message runs. */
const AGENT_OUTPUT: ReadonlySet<unknown> = new Set(["agent_message_chunk", "agent_thought_chunk", "tool_call"]);

/** The updates that hold the prompt and the reply of a subagent, which the log does not keep. */
const SESSION_MESSAGES: ReadonlySet<unknown> = new Set(["session_message", "session_message_chunk"]);

export class ChatStartRefusal extends Error {
  readonly code: "agent-not-supported" | "project-has-no-folder" | "option-refused";

  constructor(code: ChatStartRefusal["code"], message: string) {
    super(message);
    this.name = "ChatStartRefusal";
    this.code = code;
  }
}

/** A message as the runner gets it: the files are stored, and the `user` event names them. */
export type UserMessage = { text: string; client: string; files?: readonly ChatFile[] };

export type OpenRequest = {
  kind: RequestKind;
  /** The params of the request, as the SDK gives them. */
  params: AcpObject;
  /** A subagent sent the request, so it can outlive the turn. */
  subagent: boolean;
  /** Sends the response to the agent. Only the runner calls it, once, after it takes the request out of `open`. */
  answer(result: AcpObject): void;
};

export type RunningChat = {
  live: AnyLiveChat;
  /** Set at the spawn. A restart has none while it waits for the last process of the chat and while it launches. */
  process: AgentProcess | undefined;
  /** Set once the agent has opened the session. */
  session: AgentSession | undefined;
  /** The requests of the agent that wait for an answer, keyed by the `request` of their log event, in open order. */
  open: Map<string, OpenRequest>;
  /** The config options of the session as its answers and the notifications of the agent leave them. */
  options: SessionConfigOption[];
};

/**
 * Each command resolves when its events are in the log. A refusal is a
 * `DaemonError`. A fault of the log rejects the command after the run halts.
 */
export type ChatRunner = {
  /**
   * Creates the chat with its first message, so it is `working`, and starts
   * its agent in the background. A `ChatStartRefusal` comes before the chat is
   * created. A start waits for a read of the login shell, before the create,
   * when the agent binary is neither on the `PATH` of the daemon nor in the
   * shell environment of an earlier start. `fallback` is written right after
   * the first message. With `failure`, the chat fails with it, and no binary
   * search runs and no agent starts.
   */
  start(input: {
    tag: string;
    task: string;
    step: string;
    agent: ChatAgent;
    text: string;
    client: string;
    fallback?: AgentFallback;
    failure?: string;
  }): Promise<LiveChat>;
  /**
   * As `start`, for a project chat in the folder of the project. The agent
   * gets `text` as its first prompt. The files are stored before the first
   * `user` event, which names them. The chat stores `title` as it is given.
   * Each entry of `options` waits for the session as a pick does, and applies
   * before the first prompt; no caller waits for it, so a fault of it is a
   * line on stderr. A hidden value in `options` is an `option-refused` refusal.
   * With `schedule`, the chat states it, and the `auto` values of the agent
   * replace the options of the same ids, before the check for a hidden value.
   * These options are no picks: the record of the chat has them from its
   * creation, so each session of the chat gets them, and they do not become the
   * defaults of the agent.
   */
  startProjectChat(input: {
    tag: string;
    title: string;
    agent: ChatAgent;
    text: string;
    client: string;
    options?: Readonly<Record<string, string>>;
    files?: readonly IncomingFile[];
    schedule?: ProjectChatSchedule;
  }): Promise<LiveChat<ProjectChat>>;
  running(live: AnyLiveChat): RunningChat | undefined;
  /**
   * Whether `agent`, one of the agents of the runner, is installed and logged
   * in. The binary search is the one of a start, and shares its read of the
   * login shell. Never rejects: a search or a login check that fails or
   * cannot tell gives `false`, and so does a check that `stopStarts()` ends.
   */
  ready(agent: ChatAgent): Promise<boolean>;
  /**
   * Why `agent`, one of the agents of the runner, is not available for a new
   * chat, or `undefined` when it is available. The binary search is the one of
   * a start, and shares its read of the login shell. A login check that cannot
   * tell counts as available. An agent at its usage limit by `agentLimits` is
   * not available, and no search or login check runs. Never rejects.
   */
  unavailable(agent: ChatAgent): Promise<string | undefined>;
  /**
   * Writes the `user` event, which names the stored files of the message, and
   * starts a turn with the message, and with the earlier messages of the chat
   * that the agent has still to get. A chat with no
   * agent process gets its agent started again in the background, on the
   * stored session, after the last process of the chat has ended. A message
   * while a pick starts the agent again joins that start: its `user` event
   * comes after the interrupt of the start, and its turn starts once the
   * session has that pick and each pick that came before the message.
   *
   * A message during a turn goes into that turn. Before the build of the
   * first prompt starts, it joins the first prompt, and its `user` event comes
   * after those of the messages before it. After that, the agent gets it at
   * its next step through a steer, or else in a next prompt of the same turn.
   * While a prompt is built or other messages wait for the next prompt, it
   * goes in a next prompt after them, with no steer. It never waits for the
   * agent. Refused with
   * `turn-running` while the chat ends for a restart, and with
   * `chat-not-running` once `stopStarts()` was called.
   */
  message(live: AnyLiveChat, input: UserMessage): Promise<void>;
  /**
   * Cancels the turn that runs, also an own turn, and each subagent that works,
   * also with no turn, and resolves the open requests in the name of `client`.
   * Each message that the agent has not got yet is dropped, except in
   * a chat with no answer of the agent, before the first prompt and while a
   * prompt is built, as `LiveChat.unanswered` keeps them. Sends no cancel of
   * the turn to the agent when no turn runs, while a prompt is built, during
   * the check after the prompt of a turn returned, and while a pick starts the
   * agent again and no message has joined that start. An agent with
   * `cancelStopsSubagents` gets one cancel of the session for the turn and all
   * its subagents, so a subagent that works makes the runner send it also with
   * no turn, during a build and during the check. For every other agent, a
   * subagent that starts later is cancelled too, until the next message or own turn.
   */
  cancel(live: AnyLiveChat, input: ChatCancelInput): Promise<void>;
  answerPermission(live: AnyLiveChat, request: string, answer: PermissionAnswer): Promise<void>;
  answerQuestion(live: AnyLiveChat, request: string, answer: QuestionAnswer): Promise<void>;
  /**
   * Sets one config option on the agent of the chat. An accepted value is
   * saved in the chat and, unless `AGENT_OPTION_RULES` lists it as unsaved, as
   * the default of the agent. The picks of one chat run one after the other. A
   * chat whose session is not open yet gets the value as the session opens. A
   * chat with no agent process gets its agent started again, with no prompt
   * unless a message joins the start. Resolves with a diagnostic for each file
   * that a write missed. Refused with `option-refused` when the agent does not
   * offer or does not take the value, and with `turn-running` while the chat
   * ends for a restart.
   */
  setOption(live: AnyLiveChat, change: ChatOptionChange): Promise<Diagnostic[]>;
  /**
   * Ends the agent of the chat, and resolves when every process of the chat
   * has ended. The only events are a `background` event that clears a job or an
   * own turn, and an empty `subagents` event. Refused with `turn-running` while
   * a turn runs or a request of the agent is open.
   */
  stop(live: AnyLiveChat): Promise<void>;
  /**
   * Cancels the turn that runs, as `cancel` does, waits up to `endGraceMs` for
   * the turn to end, and then ends the agent of the chat. A turn that does not
   * end in time is interrupted, as `close()` interrupts each chat. A turn of a
   * message is interrupted at once, with no cancel and no wait, until the
   * build of its first prompt starts. So is the turn of a pick that starts the agent again with
   * no message, until its session is open. Between turns, the open requests
   * are cancelled in the name of `client`, a `background` event clears a job or
   * an own turn, and an empty `subagents` event clears the subagents. The end
   * of the process writes no event. Resolves when every process of the chat
   * has ended. Until it settles, a message and a pick of the chat are refused
   * with `turn-running`.
   * Refused with `chat-not-running` when the daemon stops before it resolves.
   */
  end(live: LiveChat, input: ChatCancelInput): Promise<void>;
  /**
   * Starts a refresh of the stored options of the agent in the background when
   * `entry`, its stored list, is missing or old. Never throws.
   */
  refreshOptions(agent: ChatAgent, entry: AgentOptionsEntry | undefined): void;
  /**
   * Aborts a read of the login shell in progress and does not wait for it, and
   * clears every idle timer, so no idle stop starts after it. A start that has
   * not spawned its agent yet then spawns none, a restart and a message that
   * joined a start get no prompt, a message that waits at the end of a prompt
   * gets no next prompt, and a later message is refused. The agent of a
   * refresh of the options ends, and no refresh starts after it. `close()`
   * does the same.
   */
  stopStarts(): void;
  /**
   * Interrupts each chat in a turn or with an open request, as `LiveChat.interrupt`
   * does, and ends every agent process, after `session/close` for an agent
   * with `closeBeforeEnd`, as at each end. Resolves when every process has ended,
   * every refresh of the options has ended and its folder is removed, and every
   * write is done; a fault of a write is reported.
   */
  close(): Promise<void>;
};

/** A pick that waits for the session of its run to open. */
type WaitingPick = {
  configId: string;
  value: string;
  resolve(diagnostics: Diagnostic[]): void;
  reject(error: unknown): void;
};

/** Sends the result of one waiting pick to its caller. */
type PickAnswer = () => void;

/** A session that just opened. `logged` is empty for a created session. */
type OpenedSession = { session: AgentSession; created: boolean; logged: Readonly<Record<string, string>> };

/** A message of the chat that the agent has not got. Its identity tells it from another message with the same words. */
type Unsent = UnsentMessage;

function unsentOf(messages: readonly UnsentMessage[]): Unsent[] {
  return messages.map((message) => ({ ...message }));
}

function entryOf({ text, files }: UserMessage): Unsent {
  return { text, files };
}

/** A text that the adapter can take as a command of the agent. */
function isCommand(text: string): boolean {
  return text.trimStart().startsWith("/");
}

type Run = RunningChat & {
  /** The picks that the session takes as it opens, in arrival order. */
  waiting: WaitingPick[];
  /**
   * Set for a relaunch that a pick starts, until a message joins it or its
   * session has the pick. While it is set, the session gets no prompt.
   */
  pickRelaunch: boolean;
  /** The wait for the last process and the interrupt of a restart, and of a relaunch that a pick starts. */
  reopened: Promise<void> | undefined;
  /**
   * The writes of the `user` events of the messages that came before the
   * build of the first prompt of the run started, each with the push of its
   * message into `unsent`, in message order. Each message adds its write at
   * the end.
   */
  held: Promise<void> | undefined;
  /**
   * The cancels of the turn before the build of its first prompt starts. A
   * message records the count at its arrival.
   */
  earlyCancels: number;
  /** The end of the picks of the chat that came before the message that joined a pick relaunch. */
  earlierPicks: Promise<void> | undefined;
  /** Set with the process. */
  adapter: AgentAdapter | undefined;
  /** Set with the process. */
  idle: IdleTimer | undefined;
  /** Set with the process, when its adapter reports background commands. */
  background: BackgroundCommands | undefined;
  /** Set with the process, when its adapter watches for usage limits. */
  limitWatch: LimitWatch | undefined;
  /**
   * The limit of the chat as the writes of the run leave it, changed in the
   * step that calls the write. The fold changes only once a write is on disk.
   */
  limit: ChatLimit | undefined;
  /** The `job` commands that the checks of `background` found ended since the last idle check. */
  jobsEnded: number;
  /** The last `job` of a `background` event of this run. A `user` event clears it, as the fold does. */
  job: boolean;
  /** The last `ownTurn` of a `background` event of this run. A `user` event clears it, as the fold does. */
  ownTurn: boolean;
  /** Set with the process. */
  subagents: SubagentTracker | undefined;
  /** The list of the last `subagents` event of this run. */
  loggedSubagents: readonly ChatSubagent[];
  /** Set while the write of an empty list waits for the own turn that follows the last subagent. */
  subagentWait: NodeJS.Timeout | undefined;
  /**
   * Set by a stop until the next message or the start of an own turn, which
   * can be the start of a subagent. Without `cancelStopsSubagents`, each
   * subagent that starts or changes is then cancelled. With `unlogged`, no
   * event has the stop yet, so the next empty list gets the stop reason.
   */
  subagentStop: "logged" | "unlogged" | undefined;
  /** The tool calls that a permission request of a subagent named. Their updates go to the log. */
  askedCalls: Set<unknown>;
  /** The outputs of the agent with no turn of a message. A check of a marker that sees it change has an old result. */
  outputs: number;
  /** The messages that started a turn in this run. A check that sees it change has an old result. */
  messages: number;
  /** The stop reason of a prompt of a turn, from its return until the turn ends or its next prompt is sent. */
  returnedStopReason: string | undefined;
  /** Set during the check of a stop of an own turn. A check of a marker then writes nothing, so the notice stays. */
  stopCheck: boolean;
  /** Set by a stop of an own turn until the next marker or message. Output until then is late output of that turn. */
  ownTurnStopped: boolean;
  /**
   * Set while a change of an option waits for its answer. Output until then is
   * a notice of the change, for example of a mode that the agent changed with
   * the model, and no own turn.
   */
  settingOption: boolean;
  /**
   * Set from the send of a prompt that starts with a command of the agent until
   * the check of its turn end, and cleared when a steer takes a message whose
   * text is no command into that turn. An adapter can answer a command with no request to
   * the model, so its output and its end show nothing about the limit of the agent.
   */
  commandPrompt: boolean;
  /**
   * The messages of the chat that no prompt and no steer has taken to the
   * agent, in log order. A new session takes every message.
   */
  unsent: Unsent[];
  /** The messages of `unsent` at the start of the last build of a prompt of a turn. The first one starts the prompt. */
  built: readonly Unsent[];
  /** Set when the first prompt of the run goes to the agent. Output before it answers no message. */
  prompted: boolean;
  /** The steers of the run whose answer has not come, from their message on. */
  steering: Set<Promise<void>>;
  /** Resolves once the last steer of the run is sent or dropped. The next steer makes its blocks after it. */
  steerSent: Promise<void>;
  /** The `normalTitleText` of the first text block of each prompt and steer of a project chat, for the title filter. */
  sentTexts: string[];
  /**
   * Set by a cancel or an `end` of a turn whose first prompt is sent or built,
   * until the next build. A message then sends no steer.
   */
  cancelAsked: boolean;
  /**
   * Set while a turn builds its next prompt: from the moment it takes the
   * messages of `unsent` until it sends the prompt or ends the turn. The agent
   * has no prompt of the turn then, so a cancel sends nothing to it.
   */
  building: boolean;
  /** Set by a message that joins the turn, and cleared by each cancel and `end`. */
  messageAfterCancel: boolean;
  /**
   * Set while messages wait for the next prompt of the turn from the send of
   * the prompt that runs: messages that did not fit in it, and messages that
   * came while it was built.
   */
  queued: boolean;
  /** Set when the run writes no more events: at a failure, once the chat is gone, and at a stop. */
  quiet: boolean;
  /** Set at the first refusal or fault of the log. */
  halted: boolean;
  /** Set from the message that starts a turn until the turn ends. While it is clear, the session is open. */
  turning: boolean;
  /**
   * Set when `begin` reads `cancelledEarly`, after the session id is written,
   * and for a pick relaunch before its `resumed` event. Then `end` sends a
   * cancel to the agent, and so does `cancel()` while `pickRelaunch` is clear.
   * A message that joins a pick relaunch clears it.
   */
  cancelReachesAgent: boolean;
  /**
   * Set by a cancel of a turn of a message before `cancelReachesAgent`, and
   * cleared by a message after it. `begin` then sends no first prompt, and
   * ends the first turn.
   */
  cancelledEarly: boolean;
  /**
   * Set while `end` waits for the turn to end. Called where `turning` becomes
   * false in a run that is not quiet. A run becomes quiet only where its
   * process ends or the daemon stops, and each of them ends the wait too.
   */
  turnEnded: (() => void) | undefined;
};

function cleanExit(end: AgentEnd): boolean {
  return !("error" in end) && end.code === 0;
}

function endReason(end: AgentEnd): string {
  if ("error" in end) return `The agent could not start: ${end.error.message}`;
  return end.signal === null
    ? `The agent process ended with exit code ${String(end.code)}`
    : `The agent process ended with signal ${end.signal}`;
}

/** The SDK checks the params of a permission request against the ACP schema before a handler gets them. */
function offers(params: AcpObject, optionId: string): boolean {
  return (params as RequestPermissionRequest).options.some((option) => option.optionId === optionId);
}

function notRunning(live: AnyLiveChat): DaemonError {
  return new DaemonError("chat-not-running", `${chatName(live)} has no agent process`);
}

function daemonStopping(live: AnyLiveChat): DaemonError {
  return new DaemonError("chat-not-running", `${chatName(live)} cannot run: the daemon is stopping`);
}

function turnRunning(live: AnyLiveChat): DaemonError {
  return new DaemonError("turn-running", `a turn of ${chatName(live)} is running`);
}

function endingForRestart(live: AnyLiveChat): DaemonError {
  return new DaemonError("turn-running", `${chatName(live)} is ending for a restart`);
}

function couldNotRun(live: AnyLiveChat, reason: string): DaemonError {
  return new DaemonError("chat-not-running", `${chatName(live)} has no agent process: ${reason}`);
}

function notOffered(live: AnyLiveChat, configId: string, value: string): DaemonError {
  return new DaemonError("option-refused", `the agent of ${chatName(live)} offers no value "${value}" for "${configId}"`);
}

function refusedBy(live: AnyLiveChat, configId: string, value: string, reason: string): DaemonError {
  return new DaemonError("option-refused", `the agent of ${chatName(live)} refused "${value}" for "${configId}": ${reason}`);
}

function answerAll(answers: PickAnswer[]): void {
  for (const answer of answers) answer();
}

function jobRuns(state: BackgroundState | undefined): boolean {
  return state?.running.some((command) => command.mark === "job") === true;
}

/** The open tool calls of the jobs that run. */
function jobCalls(state: BackgroundState | undefined): string[] {
  return (state?.running ?? []).flatMap(({ mark, toolCallId }) => (mark === "job" && toolCallId !== undefined ? [toolCallId] : []));
}

function newRun(live: AnyLiveChat): Run {
  return {
    live,
    process: undefined,
    session: undefined,
    open: new Map(),
    options: [],
    waiting: [],
    pickRelaunch: false,
    reopened: undefined,
    held: undefined,
    earlyCancels: 0,
    earlierPicks: undefined,
    adapter: undefined,
    idle: undefined,
    background: undefined,
    limitWatch: undefined,
    limit: live.fold.limit,
    jobsEnded: 0,
    job: false,
    ownTurn: false,
    subagents: undefined,
    loggedSubagents: [],
    subagentWait: undefined,
    subagentStop: undefined,
    askedCalls: new Set(),
    outputs: 0,
    messages: 0,
    returnedStopReason: undefined,
    stopCheck: false,
    ownTurnStopped: false,
    settingOption: false,
    commandPrompt: false,
    unsent: [],
    built: [],
    prompted: false,
    steering: new Set(),
    steerSent: Promise.resolve(),
    sentTexts: [],
    cancelAsked: false,
    building: false,
    messageAfterCancel: false,
    queued: false,
    quiet: false,
    halted: false,
    turning: true,
    cancelReachesAgent: false,
    cancelledEarly: false,
    turnEnded: undefined,
  };
}

export function createChatRunner(options: {
  root?: string;
  chats: ChatRegistry;
  adapters: readonly AgentAdapter[];
  /** The environment of the daemon, which each launch starts from. */
  env: AgentEnv;
  spawn?: (launch: AgentLaunch, folder: string) => AgentProcess;
  /** Reads the environment of the login shell, for an agent binary that is not on the `PATH` of `env`. */
  shellEnv?: (signal: AbortSignal) => Promise<ShellEnv>;
  /** How long an agent of a task chat with no turn and no open request runs before it is ended. */
  idleLimit?: IdleLimit;
  /** How long an agent of a project chat with no turn and no open request runs before it is ended. */
  projectIdleMs?: number;
  /** Where a fault of a chat log is reported. */
  stderr?: { write(text: string): unknown };
  /** The config option defaults of each agent. */
  defaults: AgentDefaultsStore;
  /** The options that each agent sent at its last new session. */
  agentOptions: AgentOptionsStore;
  /** The last command list that each agent sent in a chat of each project. */
  agentCommands: AgentCommandsStore;
  /** Where a write of the options, of the defaults or of the commands of an agent is announced. */
  publish?: Publish;
  /** How long `end` waits for a cancelled turn to end. */
  endGraceMs?: number;
  /** How long after the last activity a running `job` command keeps the agent. */
  jobHoldMs?: number;
  /** How long the write of an empty subagent list waits for an own turn. */
  subagentWaitMs?: number;
  /** How long the end of an agent process waits for the close of its session. */
  closeLimitMs?: number;
  /** The folder that holds the work folder of each refresh of the options. */
  optionsWorkParent?: string;
  /** Where each limit of a chat and each output of its main agent goes. `unavailable` reads it. */
  agentLimits?: AgentLimits;
  /** The most bytes of the blocks of one prompt or steer. */
  promptBudget?: number;
  /** Reads the bytes of an image of a message for its prompt. */
  readAttachment?: typeof readAttachment;
}): ChatRunner {
  const { root, chats, adapters, env, defaults, agentOptions, agentCommands, publish, agentLimits } = options;
  const endGraceMs = options.endGraceMs ?? END_GRACE_MS;
  const jobHoldMs = options.jobHoldMs ?? JOB_HOLD_MS;
  const subagentWaitMs = options.subagentWaitMs ?? SUBAGENT_WAIT_MS;
  const closeLimitMs = options.closeLimitMs ?? CLOSE_LIMIT_MS;
  const spawn = options.spawn ?? spawnAgent;
  const shellEnv = options.shellEnv ?? ((signal) => readShellEnv(env, { signal }));
  const idleLimit = options.idleLimit ?? (() => Promise.resolve(AGENT_STEP_IDLE_MS));
  const projectIdleMs = options.projectIdleMs ?? PROJECT_CHAT_IDLE_MS;
  const stderr = options.stderr ?? process.stderr;
  const promptBudget = options.promptBudget ?? PROMPT_BUDGET;
  const readStored = options.readAttachment ?? readAttachment;
  const files = optionFiles({ root, defaults, agentOptions, agentCommands, stderr, publish });
  /** The writes of the options of a new session, of an effort and of the commands of a chat that have not ended. */
  const keeping = new Set<Promise<unknown>>();
  const runs = new Map<AnyLiveChat, Run>();
  /** Every agent process that has not exited, also of a chat that no longer runs, with its run. */
  const alive = new Map<AgentProcess, Run>();
  /** For the last agent process of each chat: its `ended`, and the handling of its exit. */
  const ends = new WeakMap<AnyLiveChat, Promise<unknown>>();
  /** The end of each agent process that closes its session before it ends. */
  const closings = new WeakMap<AgentProcess, Promise<void>>();
  /** The last run of each chat in this daemon. */
  const lastRuns = new WeakMap<AnyLiveChat, Run>();
  /** The end of the last pick of each chat that has not ended, which the next pick of the chat waits for. */
  const picks = new WeakMap<AnyLiveChat, Promise<void>>();
  /** The chats whose `end` has not settled. */
  const ending = new WeakSet<AnyLiveChat>();
  /** The text that the next prompt of each chat begins with, after an idle stop ended background commands. */
  const notes = new WeakMap<AnyLiveChat, string>();
  const stopping = new AbortController();
  /** The last shell environment in which an agent binary was found. */
  let kept: AgentEnv | undefined;
  /** The read of the shell in progress, which every start shares. */
  let reading: Promise<ShellEnv> | undefined;
  const refresh = createOptionRefresh({
    adapters,
    launch: launchOf,
    spawn,
    keep: (agent, configOptions) => files.keep(agent, configOptions),
    signal: stopping.signal,
    stderr,
    workParent: options.optionsWorkParent ?? cachesFolder(env),
  });

  async function readShell(): Promise<ShellEnv> {
    try {
      return await shellEnv(stopping.signal);
    } catch (error) {
      return { failed: causeOf(error) };
    }
  }

  /**
   * The launch of the adapter and the environment in which the search found
   * its binary. A kept environment with no binary, or a failed read, gives a
   * new read at the next search, so an install after a failed chat needs no
   * daemon restart.
   */
  async function search(
    adapter: AgentAdapter,
  ): Promise<{ launch: AgentLaunch | { failed: string }; found: AgentEnv } | { failed: string }> {
    const own = adapter.launch(env);
    if (!("missing" in own)) return { launch: own, found: env };
    if (kept !== undefined) {
      const again = adapter.launch(kept);
      if (!("missing" in again)) return { launch: again, found: kept };
    }
    reading ??= readShell().finally(() => (reading = undefined));
    const read = await reading;
    if ("failed" in read) return read;
    const launch = adapter.launch(read.env);
    if ("missing" in launch) return { failed: launch.missing };
    kept = read.env;
    return { launch, found: read.env };
  }

  async function launchOf(adapter: AgentAdapter): Promise<AgentLaunch | { failed: string }> {
    const searched = await search(adapter);
    return "launch" in searched ? searched.launch : searched;
  }

  function report(live: AnyLiveChat, error: unknown): void {
    if (error instanceof TaskStoreError && GONE.has(error.code)) return;
    stderr.write(chatFault(live, error));
  }

  async function appendOrReport(live: AnyLiveChat, event: ChatEvent): Promise<void> {
    try {
      await live.append(event);
    } catch (error) {
      report(live, error);
    }
  }

  function register(live: AnyLiveChat): Run {
    const run = newRun(live);
    runs.set(live, run);
    lastRuns.set(live, run);
    return run;
  }

  /** `error` refuses each pick that still waits for the session. */
  function forget(run: Run, error: DaemonError = notRunning(run.live)): void {
    if (runs.get(run.live) === run) runs.delete(run.live);
    run.open.clear();
    run.idle?.clear();
    clearTimeout(run.subagentWait);
    for (const pick of run.waiting.splice(0)) pick.reject(error);
  }

  function silence(run: Run, error?: DaemonError): void {
    run.quiet = true;
    forget(run, error);
  }

  /**
   * Sends `session/close`, and waits for its answer up to `closeLimitMs`. A
   * refusal and the end of the limit write one line on stderr, a closed
   * connection none. Never throws.
   */
  async function closeSession(run: Run, adapter: AgentAdapter, session: AgentSession): Promise<void> {
    const closed = session.close().then(
      () => undefined,
      (error: unknown) => (error instanceof AgentClosed ? undefined : `the session did not close: ${errorReason(adapter, error)}`),
    );
    const clearLimit = new AbortController();
    const limit = sleep(closeLimitMs, `the session did not close in ${closeLimitMs} ms`, {
      signal: clearLimit.signal,
    }).catch(() => undefined);
    const failure = await Promise.race([closed, limit]);
    clearLimit.abort();
    if (failure !== undefined) stderr.write(chatFault(run.live, failure));
  }

  /**
   * Ends the process of the run. An agent with `closeBeforeEnd` gets the close
   * of an open session first. A later call for the same process gets the same
   * end.
   */
  function endAgent(run: Run): Promise<void> {
    const { process: agentProcess, adapter, session } = run;
    if (agentProcess === undefined) return Promise.resolve();
    const known = closings.get(agentProcess);
    if (known !== undefined) return known;
    if (adapter?.closeBeforeEnd !== true || session === undefined) return agentProcess.end();
    const ended = closeSession(run, adapter, session).then(() => agentProcess.end());
    closings.set(agentProcess, ended);
    return ended;
  }

  /** Ends the process with no event. The chat keeps its state. */
  async function quit(run: Run): Promise<void> {
    silence(run);
    await endAgent(run);
  }

  /** After a refusal or a fault of the log: the run writes nothing more, and its process ends. */
  async function halt(run: Run, error: unknown): Promise<void> {
    if (!run.halted) report(run.live, error);
    run.halted = true;
    await quit(run);
  }

  /** A fault of the call halts the run, and then rejects the call. */
  async function haltOnFault<T>(run: Run, logCall: () => Promise<T>): Promise<T> {
    try {
      return await logCall();
    } catch (error) {
      await halt(run, error);
      throw error;
    }
  }

  async function record(run: Run, event: ChatEvent): Promise<void> {
    await haltOnFault(run, () => run.live.append(event));
  }

  async function append(run: Run, event: ChatEvent): Promise<void> {
    await record(run, event).catch(() => undefined);
  }

  function writeLimit(run: Run, limit: ChatLimit): void {
    run.limit = limit;
    void append(run, { kind: "limit", ...limit });
  }

  /**
   * Writes the change of the limit that one update gives. A limit with no time
   * never replaces a known time, and the notice of an option change clears nothing.
   * The state of the agents takes each limit, also one that the chat holds.
   */
  function noteLimit(run: Run, signal: LimitSignal): void {
    if (signal === undefined) return;
    const { agent } = run.live.chat;
    if (signal === "output") {
      if (run.settingOption) return;
      if (!run.commandPrompt) agentLimits?.noteOutput(agent);
      if (run.limit === undefined) return;
      run.limit = undefined;
      void append(run, { kind: "limit-cleared" });
      return;
    }
    agentLimits?.noteLimit(agent, signal);
    const known = run.limit;
    const newTime = signal.resetsAt !== undefined && signal.resetsAt !== known?.resetsAt;
    if (known === undefined || newTime) writeLimit(run, signal);
  }

  /**
   * `limit` is written before the failure when the run has no limit. `unsent`
   * is the field of the `failed` event.
   */
  async function fail(run: Run, reason: string, limit?: ChatLimit, unsent?: number): Promise<void> {
    if (run.quiet) return;
    silence(run, couldNotRun(run.live, reason));
    if (limit !== undefined) {
      agentLimits?.noteLimit(run.live.chat.agent, limit);
      if (run.limit === undefined) writeLimit(run, limit);
    }
    await append(run, { kind: "failed", reason, ...(unsent === undefined ? {} : { unsent }) });
    await endAgent(run);
  }

  /**
   * After `AgentClosed` the process can still run, for example when the SDK
   * closed the connection at a message over its size limit, so it is ended.
   * Its exit fails the run. Only a run with a process sends requests. A refused
   * command does not go to the agent again, and the messages that came after it
   * in its prompt go back to `unsent`.
   */
  function failWith(run: Run, error: unknown): Promise<void> {
    if (error instanceof AgentClosed) return run.process!.end();
    const refusedCommand = run.commandPrompt && run.adapter!.refusesCommands === true && isInvalidRequest(error);
    if (refusedCommand) {
      const [, ...others] = run.built;
      run.unsent = [...others.filter((one) => !run.unsent.includes(one)), ...run.unsent];
    }
    return fail(
      run,
      errorReason(run.adapter!, error),
      run.limitWatch?.failure(error),
      refusedCommand ? run.unsent.length : undefined,
    );
  }

  /** Sends one request to the agent. A failure of it fails the run, and gives undefined. */
  async function send<T>(run: Run, call: () => Promise<T>): Promise<T | undefined> {
    try {
      return await call();
    } catch (error) {
      await failWith(run, error);
      return undefined;
    }
  }

  /** Takes the request out of `open`, writes its resolution, and then sends the response to the agent. */
  function settle(run: Run, request: string, open: OpenRequest, result: AcpObject, client?: string): Promise<void> {
    run.open.delete(request);
    run.idle?.touch();
    const written = record(run, resolution(open.kind, request, result, client));
    open.answer(open.kind === "permission" ? { outcome: result } : result);
    return written;
  }

  function cancelOpen(run: Run, client?: string, kept: readonly string[] = []): Promise<void>[] {
    return [...run.open]
      .filter(([request]) => !kept.includes(request))
      .map(([request, open]) => settle(run, request, open, CANCELLED[open.kind], client));
  }

  /**
   * The agent still waits for an answer to each request that is open at the
   * end of the turn. A request of a subagent stays open, unless the turn was cancelled.
   */
  async function endTurn(run: Run, stopReason: string, jobs: string[] = []): Promise<void> {
    run.turning = false;
    if (run.quiet) return;
    const requests = stopReason === "cancelled"
      ? []
      : [...run.open].flatMap(([request, { subagent }]) => (subagent ? [request] : []));
    void Promise.allSettled(cancelOpen(run, undefined, requests));
    run.idle?.touch();
    const written = append(run, {
      kind: "turn-end",
      stopReason,
      ...(jobs.length > 0 ? { jobs } : {}),
      ...(requests.length > 0 ? { requests } : {}),
    });
    run.turnEnded?.();
    await written;
  }

  /** Resolves when no steer of the run waits for its answer, also a steer that starts during the wait. */
  async function steersAnswered(run: Run): Promise<void> {
    while (run.steering.size > 0) await Promise.all(run.steering);
  }

  /** Resolves when each message that joins the start has written, also a message that joins during the wait. */
  async function heldWritten(run: Run): Promise<void> {
    let held: Promise<void> | undefined;
    while (held !== run.held) {
      held = run.held;
      await held?.catch(() => undefined);
    }
  }

  /** The prompt of the first messages of `messages` that fit in the budget, in the current place of the chat. */
  function promptOf(run: Run, messages: readonly Unsent[], note?: string): Promise<Prompt> {
    const { live } = run;
    if (run.building) run.built = messages;
    return buildPrompt(messages, note, {
      options: { project: live.tag, root },
      task: isProjectChat(live) ? undefined : live.chat.task,
      chat: live.chat.chat,
      read: readStored,
    }, promptBudget);
  }

  function rememberPrompt(run: Run, prompt: Prompt): void {
    run.prompted = true;
    const [first] = prompt.blocks;
    if (isProjectChat(run.live) && first?.type === "text") run.sentTexts.push(normalTitleText(first.text));
  }

  /** Called only for a prompt that is sent or a steer that the agent takes, so a message writes its lines once. */
  function writeFaults(run: Run, { faults }: Prompt): void {
    for (const fault of faults) stderr.write(chatFault(run.live, fault));
  }

  /**
   * Gives the message to the turn that runs, after the steer before it is
   * sent, so the steers reach the agent in message order. A message that the
   * agent does not take stays in `unsent`.
   */
  function steer(run: Run, session: AgentSession, entry: Unsent): void {
    // In an object, so the promise of the answer is not awaited with it.
    const sent = run.steerSent.then(async () => {
      const prompt = await promptOf(run, [entry]);
      if (run.cancelAsked || run.quiet) return undefined;
      rememberPrompt(run, prompt);
      return { prompt, answer: session.steer(prompt.blocks) };
    });
    run.steerSent = sent.then(() => undefined);
    const answered = sent.then((steered) => steered?.answer.then(
      (outcome) => {
        if (outcome !== "injected") return;
        run.unsent = run.unsent.filter((one) => one !== entry);
        if (!isCommand(entry.text)) run.commandPrompt = false;
        writeFaults(run, steered.prompt);
      },
      (error: unknown) => {
        // The exit of the process reports a closed connection.
        if (error instanceof AgentClosed) return;
        stderr.write(chatFault(run.live, `the steer of a message failed: ${errorReason(run.adapter!, error)}`));
      },
    ));
    run.steering.add(answered);
    void answered.then(() => run.steering.delete(answered));
  }

  /**
   * Builds a prompt of the messages of `unsent` that fit in the budget, and
   * sends it. A message that waits when the prompt returns goes in the next
   * prompt of the same turn, so the turn ends only when no message waits.
   */
  async function runTurn(run: Run, session: AgentSession): Promise<void> {
    const messages = [...run.unsent];
    run.cancelAsked = false;
    run.queued = false;
    const note = notes.get(run.live);
    run.building = true;
    const prompt = await promptOf(run, messages, note);
    run.building = false;
    if (run.quiet) return;
    // The run stays in its turn, for `close()`.
    if (stopping.signal.aborted) return;
    if (run.cancelAsked) {
      if (run.messageAfterCancel) return runTurn(run, session);
      return endTurn(run, "cancelled");
    }
    const taken = new Set(messages.slice(0, prompt.count));
    run.unsent = run.unsent.filter((one) => !taken.has(one));
    run.queued = run.unsent.length > 0;
    if (note !== undefined) notes.delete(run.live);
    const [first] = prompt.blocks;
    run.commandPrompt = first?.type === "text" && isCommand(first.text);
    writeFaults(run, prompt);
    const result = await send(run, () => {
      rememberPrompt(run, prompt);
      return session.prompt(prompt.blocks);
    });
    if (result === undefined) {
      run.commandPrompt = false;
      return;
    }
    run.returnedStopReason = result.stopReason;
    // The turn ended before the cancel reached it, so its end does not log the stop.
    if (run.subagentStop === "logged" && result.stopReason !== "cancelled") run.subagentStop = "unlogged";
    let state: BackgroundState | undefined;
    do {
      // An injected message leaves `unsent` at the answer of its steer, which can come after the prompt result.
      await steersAnswered(run);
      // After the wait, because a stop during it can end commands.
      state = await backgroundState(run);
    } while (run.steering.size > 0);
    run.returnedStopReason = undefined;
    if (!run.commandPrompt && run.limitWatch?.turnEndFrees === true && result.stopReason !== "cancelled") {
      agentLimits?.noteOutput(run.live.chat.agent);
    }
    run.commandPrompt = false;
    if (run.unsent.length > 0 && !run.quiet) {
      // The run stays in its turn, for `close()`.
      if (stopping.signal.aborted) return;
      return runTurn(run, session);
    }
    // In the log before `turn-end`, so the state does not change to "Needs you" for a moment.
    if (jobRuns(state)) void setBackground(run, true, false);
    await endTurn(run, result.stopReason, jobCalls(state));
  }

  /** Writes a `background` event when a value changes. The write starts in this step, so the event keeps its place. */
  function setBackground(run: Run, job: boolean, ownTurn: boolean, stopReason?: string): Promise<void> {
    if (run.quiet || (run.job === job && run.ownTurn === ownTurn)) return Promise.resolve();
    run.job = job;
    run.ownTurn = ownTurn;
    return append(run, { kind: "background", job, ownTurn, ...(stopReason === undefined ? {} : { stopReason }) });
  }

  /** Ends the wait for the own turn, and writes the list when it changed. The write starts in this step. */
  function writeSubagents(run: Run, subagents: ChatSubagent[] = run.subagents!.working()): Promise<void> {
    clearTimeout(run.subagentWait);
    run.subagentWait = undefined;
    if (run.quiet || isDeepStrictEqual(subagents, run.loggedSubagents)) return Promise.resolve();
    run.loggedSubagents = subagents;
    const tellsStop = subagents.length === 0 && run.subagentStop === "unlogged";
    if (tellsStop) run.subagentStop = "logged";
    return append(run, { kind: "subagents", subagents, ...(tellsStop ? { stopReason: "cancelled" } : {}) });
  }

  /**
   * Writes the list after a change. Claude continues by itself a moment after
   * its last subagent, so the empty list waits for that own turn, and the
   * chat does not need the user between them.
   */
  function noteSubagents(run: Run, adapter: AgentAdapter): void {
    const waits = adapter.continuesAfterSubagents === true && !run.turning && !run.ownTurn
      && run.subagentStop === undefined && run.subagents!.working().length === 0;
    if (waits) run.subagentWait ??= setTimeout(() => void writeSubagents(run), subagentWaitMs);
    else void writeSubagents(run);
  }

  /**
   * Cancels the turn of the agent when `turn` is set, and each subagent that
   * works. `stop` is as in `Run`, and a stop that an event has stays logged.
   * The list stays until the agent reports the ends.
   */
  function stopWork(run: Run, stop: "logged" | "unlogged", turn: boolean): void {
    if (run.subagentStop !== "logged") run.subagentStop = stop;
    const working = run.subagents!.working();
    const together = run.adapter!.cancelStopsSubagents === true;
    if (turn || (together && working.length > 0)) {
      run.session!.cancel();
      // The commands end a moment after the cancel, and no update tells it.
      run.background?.dropSubagentCommands?.();
    }
    if (!together) for (const { id } of working) run.session!.cancelSubagent(id);
  }

  /** Whether a prompt is at the agent. A turn also has the build before its prompt and the check after it. */
  function promptRuns(run: Run): boolean {
    return run.turning && !run.building && run.returnedStopReason === undefined;
  }

  /** Reads an update that is about a subagent, or of one. Gives false for every other update. */
  function takeSubagentUpdate(run: Run, adapter: AgentAdapter, update: AcpObject, sessionId: string): boolean {
    const subagents = run.subagents!;
    if (update.sessionUpdate === "subagent_update") {
      const together = adapter.cancelStopsSubagents === true;
      // The stop is complete then. An own turn can start a subagent before its first output.
      if (together && subagents.working().length === 0 && !promptRuns(run) && !run.ownTurnStopped) {
        run.subagentStop = undefined;
      }
      if (subagents.note(update)) noteSubagents(run, adapter);
      const id = update.sessionId as string;
      // With `together`, a cancel would also end that own turn.
      if (!together && run.subagentStop !== undefined && subagents.working().some((one) => one.id === id)) {
        run.session!.cancelSubagent(id);
      }
      return true;
    }
    if (SESSION_MESSAGES.has(update.sessionUpdate)) return true;
    if (!subagents.isSubagent(sessionId)) return false;
    run.background?.note(update, true);
    if (run.askedCalls.has(update.toolCallId)) void append(run, { kind: "update", update: adapter.filterUpdate(update) });
    noteCommandEnd(run, update);
    return true;
  }

  function noteCommandEnd(run: Run, update: AcpObject): void {
    if (!run.turning && run.job && run.background?.commandEnded?.(update) === true) void settleJob(run);
  }

  /** Writes the state at the end of an own turn. A stop keeps its result after new output, and not after a message. */
  async function settleBackground(run: Run, stopReason?: string): Promise<void> {
    const { outputs, messages } = run;
    const stops = stopReason !== undefined;
    if (stops) run.stopCheck = true;
    const state = await backgroundState(run);
    if (stops) run.stopCheck = false;
    if (state === undefined || run.quiet || runs.get(run.live) !== run || run.messages !== messages) return;
    if (!stops && (run.outputs !== outputs || run.stopCheck)) return;
    await setBackground(run, jobRuns(state), false, stopReason);
  }

  /** Writes whether a job runs, after a command ended outside a turn. */
  async function settleJob(run: Run): Promise<void> {
    const { messages } = run;
    const state = await backgroundState(run);
    if (run.quiet || runs.get(run.live) !== run || run.messages !== messages) return;
    await setBackground(run, jobRuns(state), run.ownTurn);
  }

  /** Each handler appends before its first await, so the log keeps the order in which the handlers run. */
  function handlersOf(run: Run, adapter: AgentAdapter): AgentHandlers {
    function ask(kind: RequestKind) {
      return (params: AcpObject, answer: (result: AcpObject) => void): () => void => {
        const request = randomUUID();
        if (!run.quiet) {
          const subagent = run.subagents!.isSubagent(params.sessionId as string);
          if (subagent && kind === "permission") run.askedCalls.add((params as RequestPermissionRequest).toolCall.toolCallId);
          run.open.set(request, { kind, params, subagent, answer });
          run.idle?.touch();
          void append(run, kind === "permission" ? { kind, request, permission: params } : { kind, request, question: params });
        }
        return () => {
          if (!run.open.delete(request)) return;
          run.idle?.touch();
          void append(run, resolution(kind, request, CANCELLED[kind]));
        };
      };
    }

    return {
      update(update, sessionId) {
        if (run.quiet) return;
        run.idle?.touch();
        if (takeSubagentUpdate(run, adapter, update, sessionId)) return;
        run.background?.note(update);
        const signal = run.limitWatch?.update?.(update);
        const folded = foldOptions(run.options, update);
        if (folded !== run.options) learn(run.live.chat.agent, folded);
        run.options = folded;
        const ownTurnPossible = !run.turning && run.background?.ownTurnEnded !== undefined;
        if (ownTurnPossible && !run.settingOption && AGENT_OUTPUT.has(update.sessionUpdate)) {
          run.outputs += 1;
          if (!run.ownTurnStopped) {
            void setBackground(run, run.job, true);
            run.subagentStop = undefined;
            void writeSubagents(run);
          }
        }
        const opening = !run.prompted && AGENT_OUTPUT.has(update.sessionUpdate);
        void append(run, { kind: "update", update: adapter.filterUpdate(update), ...(opening ? { opening } : {}) });
        if (isProjectChat(run.live)) {
          const raw = agentTitle(update);
          if (raw !== undefined && !isFallbackTitle(raw, run.sentTexts)) {
            const title = titleOf(raw);
            if (title !== "") track(run.live.setTitle(title).catch((error: unknown) => report(run.live, error)));
          }
        }
        if (update.sessionUpdate === "available_commands_update") {
          // The ACP connection gives this update only with an array of command objects.
          keepCommands(run, update.availableCommands as Record<string, unknown>[]);
        }
        noteLimit(run, signal);
        if (ownTurnPossible && run.background?.ownTurnEnded?.(update) === true) {
          run.ownTurnStopped = false;
          // Two jobs that end together give a marker with no output before the turn that reports them.
          if (run.ownTurn) void settleBackground(run);
        }
        noteCommandEnd(run, update);
      },
      permission: ask("permission"),
      question: ask("question"),
    };
  }

  /**
   * The attachments folder of the chat, made when it is absent, as the one
   * extra folder of its session, or none when it cannot be made.
   */
  async function sessionFolders(live: AnyLiveChat): Promise<string[]> {
    try {
      // A rename of the project changes the tag and the task id, so both are read in the turns of the chat.
      const folder = await live.inTurns((tag) => {
        const task = isProjectChat(live) ? undefined : live.chat.task;
        return attachmentsDirectory({ project: tag, root }, task, live.chat.chat);
      });
      return [folder];
    } catch (error) {
      report(live, error);
      return [];
    }
  }

  /**
   * Resumes the stored session of the chat, or opens a new one, which gets
   * every message of the chat. An agent that never answered in a session may
   * have saved nothing of it, so its loss then fails nothing. A resumed
   * session comes with the logged values of the chat as the resume began.
   */
  async function openSession(
    run: Run,
    connection: AgentConnection,
  ): Promise<OpenedSession | undefined> {
    const { live } = run;
    const directories = await sessionFolders(live);
    const { folder, session: stored } = live.chat;
    const projectChat = isProjectChat(live);
    const meta = projectChat ? run.adapter!.projectSessionMeta?.(live.tag) : run.adapter!.sessionMeta;
    const systemPrompt = projectChat ? run.adapter!.projectSystemPrompt?.(live.tag) : run.adapter!.stepSystemPrompt;
    if (stored !== undefined) {
      // Read before the resume: a list that the agent sends during the resume is not a value at the stop.
      const logged = live.loggedValues;
      const resumed = await send(run, () => connection.resume(folder, directories, stored, meta, systemPrompt).catch(
        (error: unknown) => {
          if (error instanceof SessionNotFound) return "lost" as const;
          if (run.adapter!.sessionLost?.(errorReason(run.adapter!, error)) === true) return "lost" as const;
          throw error;
        },
      ));
      if (resumed === undefined) return undefined;
      if (resumed !== "lost") return { session: resumed, created: false, logged };
      if (live.answered) {
        await fail(run, projectChat ? run.adapter!.projectSessionGone : run.adapter!.sessionGone);
        return undefined;
      }
    }
    run.unsent = unsentOf(live.unanswered);
    const session = await send(run, () => connection.create(folder, directories, meta, systemPrompt));
    if (session === undefined) return undefined;
    try {
      await live.setSession(session.sessionId);
    } catch (error) {
      await halt(run, error);
      return undefined;
    }
    return { session, created: true, logged: {} };
  }

  /** Gives the reason of a refusal of the agent. `AgentClosed` passes on. */
  async function setOn(run: Run, session: AgentSession, configId: string, value: string): Promise<string | undefined> {
    run.settingOption = true;
    try {
      run.options = await session.setConfigOption(configId, value);
    } catch (error) {
      if (error instanceof AgentClosed) throw error;
      return errorReason(run.adapter!, error);
    } finally {
      run.settingOption = false;
    }
    if (run.quiet) return undefined;
    learn(run.live.chat.agent, run.options);
    await append(run, optionsEvent(run.options));
    return undefined;
  }

  /** Sets one pick on the session and saves it. Refused as `setOption` is, and with `chat-not-running` at a close. */
  async function pickOn(run: Run, session: AgentSession, configId: string, value: string): Promise<Diagnostic[]> {
    const { live } = run;
    if (offering(run.options, configId, value) === undefined) throw notOffered(live, configId, value);
    let reason;
    try {
      reason = await setOn(run, session, configId, value);
    } catch {
      throw notRunning(live);
    }
    if (reason !== undefined) throw refusedBy(live, configId, value, reason);
    return files.save(live, configId, value);
  }

  /**
   * Takes the pick out of `run.waiting` and gives its answer to `answers`.
   * Gives `closed` when the connection closed; the pick then has its answer
   * already. `pickOn` refuses only with a `DaemonError`.
   */
  async function applyPick(
    run: Run,
    session: AgentSession,
    pick: WaitingPick,
    answers: PickAnswer[],
  ): Promise<"taken" | "refused" | "closed"> {
    run.waiting = run.waiting.filter((one) => one !== pick);
    try {
      const diagnostics = await pickOn(run, session, pick.configId, pick.value);
      answers.push(() => pick.resolve(diagnostics));
      return "taken";
    } catch (error) {
      if ((error as DaemonError).code === "chat-not-running") {
        pick.reject(error);
        return "closed";
      }
      answers.push(() => pick.reject(error));
      return "refused";
    }
  }

  /** The chat does not wait for a title write or a write of the options or commands; `close()` does. */
  function track(write: Promise<unknown>): void {
    const tracked: Promise<unknown> = write.finally(() => keeping.delete(tracked));
    keeping.add(tracked);
  }

  /** Stores the options of a new session, and learns the effort of its model. */
  function keep(agent: ChatAgent, configOptions: SessionConfigOption[]): void {
    track(files.keep(agent, configOptions));
  }

  function learn(agent: ChatAgent, configOptions: SessionConfigOption[]): void {
    track(files.learn(agent, configOptions));
  }

  /** Stores the command list of the agent for the project of the chat, in the turns of the chat. */
  function keepCommands(run: Run, commands: Record<string, unknown>[]): void {
    const { live } = run;
    track(live.inTurns((tag) => files.keepCommands(tag, live.chat.agent, commands)).catch(() => undefined));
  }

  /**
   * Gives a session that just opened the values of `applyPlan`: the defaults
   * of the agent for a new session, the logged values for a resumed one, the
   * picks of the chat, and the waiting picks. An option whose waiting picks
   * the session all refused gets its values: the one that `valueToSend` gives,
   * and after a refusal of the agent, which fails nothing, the next one. Sets
   * `run.session` in the step that finds no waiting pick left, unless the run
   * ended. Gives the answers of the waiting picks that it applied; a waiting
   * pick that it did not reach stays in `run.waiting`, for the end of the run.
   * A pick of the chat that a new session does not offer gives a line on stderr.
   *
   * In a chat of a schedule, the `noAuto` values of the agent replace the
   * defaults and the logged values of the same options. The log can hold a mode
   * that no person picked, as it holds the options that a session opened with.
   */
  async function applyOptions(run: Run, { session, created, logged }: OpenedSession): Promise<PickAnswer[]> {
    if (run.quiet) return [];
    const { live } = run;
    const { agent } = live.chat;
    run.options = session.configOptions;
    if (created) {
      keep(agent, run.options);
    } else {
      learn(agent, run.options);
    }
    if (run.options.length > 0) await append(run, optionsEvent(run.options));
    const defaults = created && run.options.length > 0 ? await files.defaultsOf(agent, run.options) : {};
    const chosen = live.chat.options ?? {};
    const scheduled = isProjectChat(live) && live.chat.schedule !== undefined;
    const noAuto = scheduled ? AGENT_OPTION_RULES[agent].noAuto : {};
    const plan = applyPlan(agent, run.options, {
      defaults: { ...defaults, ...noAuto },
      logged: { ...resumedValues(agent, run.options, logged), ...noAuto },
      chosen,
      waiting: run.waiting,
    });

    const answers: PickAnswer[] = [];
    for (const { configId, picks, values } of plan) {
      let taken = false;
      for (const pick of picks) {
        // The end of the run answered the waiting picks.
        if (run.quiet) return answers;
        const answer = await applyPick(run, session, pick, answers);
        if (answer === "closed") return answers;
        taken ||= answer === "taken";
      }
      const own = chosen[configId];
      if (created && !taken && own !== undefined && offering(run.options, configId, own) === undefined) {
        stderr.write(chatFault(live, `the agent offers no value "${own}" for "${configId}", so it did not apply`));
      }
      let rest = taken ? [] : values;
      let value = valueToSend(agent, run.options, configId, rest);
      while (value !== undefined) {
        if (run.quiet) return answers;
        let reason;
        try {
          reason = await setOn(run, session, configId, value);
        } catch {
          return answers;
        }
        if (reason === undefined) break;
        stderr.write(chatFault(live, `the agent refused "${value}" for "${configId}": ${reason}`));
        rest = rest.filter((one) => one !== value);
        value = valueToSend(agent, run.options, configId, rest);
      }
    }
    for (let pick = run.waiting[0]; pick !== undefined; pick = run.waiting[0]) {
      if ((await applyPick(run, session, pick, answers)) === "closed") return answers;
    }
    if (!run.quiet) run.session = session;
    return answers;
  }

  async function begin(run: Run, connection: AgentConnection): Promise<void> {
    await send(run, () => connection.initialize());
    if (run.quiet) return;
    const opened = await openSession(run, connection);
    if (opened === undefined) return;
    const answers = await applyOptions(run, opened);
    const { session } = run;
    if (session === undefined) return answerAll(answers);
    if (run.pickRelaunch) {
      run.cancelReachesAgent = true;
      // A pick takes a failed chat out of its stop, as a message does.
      if (run.live.fold.stopped !== undefined) {
        run.limit = undefined;
        await append(run, { kind: "resumed" });
      }
    }
    // A message can join during the write of `resumed`.
    if (run.pickRelaunch) {
      run.pickRelaunch = false;
      run.turning = false;
      run.turnEnded?.();
      run.idle?.touch();
      return answerAll(answers);
    }
    answerAll(answers);
    if (run.held !== undefined) {
      // Only after `answerAll`: the earlier picks wait for the answer of the pick of the relaunch.
      await run.earlierPicks;
      await heldWritten(run);
      // Once the daemon stops, `pickNow` refuses the earlier picks. The run stays in a turn for `close()`.
      if (run.quiet || stopping.signal.aborted) return;
      // The `user` event of a message can come after `openSession` took the messages.
      if (opened.created) run.unsent = unsentOf(run.live.unanswered);
    }
    run.cancelReachesAgent = true;
    if (!run.cancelledEarly) return runTurn(run, session);
    // As `LiveChat.unanswered` does at a cancelled turn end.
    if (run.live.answered) run.unsent = [];
    await endTurn(run, "cancelled");
  }

  /**
   * Runs after the exit and the close of the connection, so after the handlers
   * of every message the agent sent, and before the rest of the group of the
   * process has ended.
   */
  function onExit(run: Run, end: AgentEnd): void {
    if (run.turning || !cleanExit(end)) void fail(run, endReason(end));
    else {
      void setBackground(run, false, false);
      void writeSubagents(run, []);
    }
    forget(run);
  }

  /**
   * The background commands of the run that still run, or undefined when its
   * adapter does not track background commands. Every call of `running()`
   * goes through here, so that no caller hides an ended job from the next
   * idle check. A failed check counts as no command running.
   */
  async function backgroundState(run: Run): Promise<BackgroundState | undefined> {
    if (run.background === undefined) return undefined;
    const state = await run.background.running().catch((error: unknown) => {
      report(run.live, error);
      return { running: [], jobsEnded: 0 };
    });
    run.jobsEnded += state.jobsEnded;
    return state;
  }

  /**
   * The idle stop. A running job, an own turn, a subagent in the logged list,
   * or a job that ended since the last check gives one more limit, until
   * `jobHoldMs` after the last activity. The write of `setBackground` is not
   * awaited: a message can start a turn during an await, and `quit` then ends
   * that turn with no event.
   */
  async function idleCheck(run: Run, idle: IdleTimer): Promise<void> {
    const touches = idle.touches();
    const state = (await backgroundState(run)) ?? { running: [], jobsEnded: 0 };
    if (run.quiet || runs.get(run.live) !== run || stopping.signal.aborted) return;
    if (run.turning || run.open.size > 0 || idle.touches() !== touches) return;
    const ended = run.jobsEnded;
    run.jobsEnded = 0;
    const jobs = state.running.filter((command) => command.mark === "job");
    const others = state.running.filter((command) => command.mark !== "job");
    if (jobs.length === 0) void setBackground(run, false, run.ownTurn);
    const subagents = run.loggedSubagents;
    const held = (jobs.length > 0 || run.ownTurn || subagents.length > 0) && idle.idleMs() < jobHoldMs;
    if (held || (jobs.length === 0 && ended > 0)) return idle.rearm();
    if (state.running.length > 0) {
      const kept = notes.get(run.live);
      const note = stopNote([...jobs, ...others]);
      notes.set(run.live, kept === undefined ? note : `${kept}\n\n${note}`);
    }
    if (jobs.length > 0) return fail(run, holdReason(jobs, others, jobHoldMs));
    if (run.ownTurn) return fail(run, ownTurnReason(jobHoldMs));
    if (subagents.length > 0) return fail(run, subagentsReason(subagents, jobHoldMs));
    await quit(run);
  }

  /** Registered in the same step as the spawn, so `close()` sees every process. */
  function spawnRun(
    run: Run,
    adapter: AgentAdapter,
    launch: AgentLaunch,
    folder: string,
    limitMs: number,
  ): AgentConnection {
    const agentProcess = spawn(launch, folder);
    run.process = agentProcess;
    run.adapter = adapter;
    run.background = adapter.backgroundCommands?.((cause) => stderr.write(chatFault(run.live, cause)));
    run.limitWatch = adapter.limits?.();
    run.subagents = subagentTracker({ roles: adapter.subagentRoles === true });
    const idle = idleTimer({
      limitMs,
      busy: () => run.turning || run.open.size > 0,
      expire: () => void idleCheck(run, idle),
    });
    run.idle = idle;
    alive.set(agentProcess, run);
    void agentProcess.ended.then(() => alive.delete(agentProcess));
    const connection = connectAgent(agentProcess.stream, handlersOf(run, adapter));
    // With its connection closed, the process can take no more requests.
    void connection.closed.then(() => agentProcess.end());
    const exit = Promise.all([agentProcess.exited, connection.closed]).then(([end]) => onExit(run, end));
    // So a restart writes after the failure of the exit.
    ends.set(run.live, Promise.all([agentProcess.ended, exit]));
    return connection;
  }

  /** The background part of a restart, after its `user` event is written. */
  async function relaunch(run: Run): Promise<void> {
    const { live } = run;
    const { agent, folder } = live.chat;
    const adapter = adapters.find((one) => one.agent === agent);
    if (adapter === undefined) return fail(run, cannotRun(agent));
    if (!(await isDirectory(folder))) {
      const next = isProjectChat(live) ? "Start a new chat." : "Start a new chat for this step.";
      return fail(run, `The folder of this chat no longer exists: ${folder}. ${next}`);
    }
    const launch = await launchOf(adapter);
    const limitMs = isProjectChat(live) ? projectIdleMs : await idleLimit(live.tag, live.chat.task, live.chat.step);
    // The run stays in a turn, so `close()` interrupts it.
    if (stopping.signal.aborted) {
      for (const pick of run.waiting.splice(0)) pick.reject(daemonStopping(live));
      return;
    }
    // An `end` stopped the run during the launch.
    if (run.quiet) return;
    if ("failed" in launch) return fail(run, launch.failed);
    await begin(run, spawnRun(run, adapter, launch, folder, limitMs));
  }

  function refuseIfStopping(run: Run): void {
    if (!stopping.signal.aborted) return;
    const error = daemonStopping(run.live);
    silence(run, error);
    throw error;
  }

  /** As `refuseIfStopping`, but a run with a turn in the log stays for `close()`, which interrupts it. */
  function refuseJoinIfStopping(run: Run): void {
    if (!stopping.signal.aborted) return;
    const error = daemonStopping(run.live);
    if (chatBusy(run.live.fold)) {
      for (const pick of run.waiting.splice(0)) pick.reject(error);
    } else {
      silence(run, error);
    }
    throw error;
  }

  /** A restart that the daemon stop or an `end` overtakes before its `user` event writes nothing more. */
  function refuseIfOvertaken(run: Run): void {
    refuseIfStopping(run);
    if (!run.quiet) return;
    const error = endingForRestart(run.live);
    silence(run, error);
    throw error;
  }

  /**
   * The start of each restart, after the run of the restart is registered:
   * the wait for the last process of the chat and the interrupt of its turn.
   */
  async function reopen(run: Run, last: Run | undefined): Promise<void> {
    const { live } = run;
    await ends.get(live);
    // The log cannot show which messages of a cancelled turn with no answer reached the agent; the last run knows.
    // A cancel during the wait drops them in a chat with an answer, as `LiveChat.unanswered` does.
    run.unsent = run.earlyCancels > 0 && live.answered ? [] : [...(last?.unsent ?? unsentOf(live.unanswered))];
    refuseIfOvertaken(run);
    await haltOnFault(run, () => live.interrupt());
    refuseIfOvertaken(run);
  }

  /**
   * Registered before the first await, so a second message joins the start
   * and `close()` sees the chat. Two processes never run on one session.
   */
  async function restart(live: AnyLiveChat, input: UserMessage): Promise<void> {
    const last = lastRuns.get(live);
    const run = register(live);
    run.reopened = reopen(run, last);
    await hold(run, input);
    void relaunch(run);
  }

  /**
   * As `restart`, with a pick in the place of the message: the run writes no
   * `user` event and sends no prompt, and stays in a turn until the session
   * has the pick. A message that joins it adds its `user` event and a turn, as
   * `restart` does.
   */
  async function relaunchForPick(live: AnyLiveChat, pick: WaitingPick): Promise<void> {
    const last = lastRuns.get(live);
    const run = register(live);
    run.pickRelaunch = true;
    run.waiting.push(pick);
    run.reopened = reopen(run, last);
    try {
      await run.reopened;
    } catch {
      // The end of the run refused the pick.
      return;
    }
    void relaunch(run);
  }

  /**
   * The part of a message that joins the start of the agent: after the writes
   * of the messages before it and the interrupt of the start, it writes its
   * `user` event and puts it in `unsent`. A cancel after the message drops it
   * in a chat with an answer, as `LiveChat.unanswered` does.
   */
  function hold(run: Run, input: UserMessage): Promise<void> {
    run.cancelledEarly = false;
    const cancels = run.earlyCancels;
    const before = run.held;
    const held = (async () => {
      await before?.catch(() => undefined);
      await run.reopened;
      refuseJoinIfStopping(run);
      // The run ended during the wait.
      if (run.quiet) return message(run.live, input);
      run.limit = undefined;
      await record(run, userEvent(input));
      if (run.earlyCancels === cancels || !run.live.answered) run.unsent.push(entryOf(input));
    })();
    run.held = held;
    return held;
  }

  async function message(live: AnyLiveChat, input: UserMessage): Promise<void> {
    if (ending.has(live)) throw endingForRestart(live);
    if (stopping.signal.aborted) throw daemonStopping(live);
    const run = runs.get(live);
    if (run === undefined) return restart(live, input);
    if (run.pickRelaunch) {
      run.pickRelaunch = false;
      run.cancelReachesAgent = false;
      run.earlierPicks = picks.get(live);
      return hold(run, input);
    }
    if (!run.turning) return startTurn(run, input);
    if (!run.cancelReachesAgent) return hold(run, input);
    return joinTurn(run, input);
  }

  /**
   * A message to a turn whose first prompt is sent or built. The agent gets it
   * by a steer, or else in the next prompt of the turn. While a prompt is
   * built or messages wait for the next prompt, it goes in a next prompt,
   * after them, so the agent gets the messages in their order.
   */
  async function joinTurn(run: Run, input: UserMessage): Promise<void> {
    const entry = entryOf(input);
    run.unsent.push(entry);
    run.messageAfterCancel = true;
    run.subagentStop = undefined;
    run.job = false;
    run.ownTurn = false;
    run.limit = undefined;
    run.idle?.touch();
    const written = record(run, userEvent(input));
    if (!run.cancelAsked && !run.building && !run.queued) steer(run, run.session!, entry);
    await written;
  }

  /** A message to a run whose session is open and in no turn. */
  async function startTurn(run: Run, input: UserMessage): Promise<void> {
    run.turning = true;
    run.job = false;
    run.ownTurn = false;
    run.ownTurnStopped = false;
    run.subagentStop = undefined;
    run.limit = undefined;
    run.messages += 1;
    run.idle?.touch();
    run.unsent.push(entryOf(input));
    const written = record(run, userEvent(input));
    void writeSubagents(run);
    void runTurn(run, run.session!);
    await written;
  }

  async function pickNow(live: AnyLiveChat, { configId, value }: ChatOptionChange): Promise<Diagnostic[]> {
    if (ending.has(live)) throw endingForRestart(live);
    if (stopping.signal.aborted) throw daemonStopping(live);
    const run = runs.get(live);
    const session = run?.session;
    if (run === undefined || session === undefined) {
      return new Promise((resolve, reject) => {
        const pick = { configId, value, resolve, reject };
        if (run === undefined) void relaunchForPick(live, pick);
        else run.waiting.push(pick);
      });
    }
    run.idle?.touch();
    return pickOn(run, session, configId, value);
  }

  /**
   * Marks a cancel of a turn whose first prompt is sent or built, and drops
   * the messages that the agent has not got. Gives whether the agent has a
   * prompt of the turn to cancel: during a build it has none, and a chat with
   * no answer keeps its messages, as `LiveChat.unanswered` does.
   */
  function askCancel(run: Run): boolean {
    run.cancelAsked = true;
    run.messageAfterCancel = false;
    if (run.building) {
      if (run.live.answered) run.unsent = [];
      return false;
    }
    run.unsent = [];
    return true;
  }

  /**
   * Ends at the end of the turn, at the end of the processes of the chat,
   * after `endGraceMs`, or at the daemon stop.
   */
  async function waitForTurnEnd(run: Run): Promise<void> {
    const turn = new Promise<void>((resolve) => (run.turnEnded = resolve));
    const clearLimit = new AbortController();
    const limit = sleep(endGraceMs, undefined, { signal: AbortSignal.any([stopping.signal, clearLimit.signal]) })
      .catch(() => undefined);
    await Promise.race([turn, ends.get(run.live), limit]);
    run.turnEnded = undefined;
    clearLimit.abort();
  }

  /**
   * Ends the agent of the run, and gives the writes that this end calls: the
   * interrupt of a turn that still runs, or for a run with no turn the
   * cancelled resolutions of the open requests, in the name of `client`, and
   * the events that clear its background values and its subagents. The end of
   * the process writes no event.
   */
  function endNow(run: Run, client: string): Promise<unknown>[] {
    const writes: Promise<unknown>[] = [];
    if (!run.turning) {
      writes.push(...cancelOpen(run, client), setBackground(run, false, false), writeSubagents(run, []));
    } else if (!run.quiet) {
      silence(run);
      writes.push(haltOnFault(run, () => run.live.interrupt()));
    }
    void quit(run);
    return writes;
  }

  /** The steps of `end`. The chat is in `ending` while they run. */
  async function endOf(live: LiveChat, client: string): Promise<void> {
    if (stopping.signal.aborted) throw daemonStopping(live);
    const run = runs.get(live);
    if (run?.turning && run.cancelReachesAgent) {
      const turnEnd = waitForTurnEnd(run);
      // ACP wants `session/cancel` before the cancelled responses.
      if (askCancel(run)) run.session!.cancel();
      await Promise.all([turnEnd, Promise.all(cancelOpen(run, client))]);
      // `close()` interrupts the run.
      if (stopping.signal.aborted) throw daemonStopping(live);
    }
    const writes = run === undefined ? [] : endNow(run, client);
    await Promise.all([...writes, ends.get(live)]);
    // Only after `ends`: the handling of an exit calls its write before `ends` resolves.
    await live.written();
    if (stopping.signal.aborted) throw daemonStopping(live);
  }

  /** The open request an answer takes. The caller takes it out of `open` in the same synchronous step. */
  function pending(live: AnyLiveChat, request: string, kind: RequestKind): { run: Run; open: OpenRequest } {
    const run = runs.get(live);
    const open = run?.open.get(request);
    if (run === undefined && live.fold.open.includes(request)) throw notRunning(live);
    if (run === undefined || open === undefined) {
      throw new DaemonError("already-answered", `request ${request} of ${chatName(live)} is not open`);
    }
    if (open.kind !== kind) {
      throw new DaemonError(
        "malformed-request",
        `request ${request} of ${chatName(live)} is a ${KIND_NAME[open.kind]}, not a ${KIND_NAME[kind]}`,
      );
    }
    return { run, open };
  }

  /** The adapter and the folder of a new chat, or the `ChatStartRefusal` of the start. */
  async function startSetup(tag: string, agent: ChatAgent): Promise<{ adapter: AgentAdapter; path: string }> {
    const adapter = adapters.find((one) => one.agent === agent);
    if (adapter === undefined) throw new ChatStartRefusal("agent-not-supported", cannotRun(agent));
    const path = await projectFolder(tag, root);
    if (path === undefined) {
      throw new ChatStartRefusal("project-has-no-folder", `project ${tag} has no folder for an agent to work in`);
    }
    return { adapter, path };
  }

  function startPick(live: AnyLiveChat, configId: string, value: string): WaitingPick {
    return {
      configId,
      value,
      resolve(diagnostics) {
        for (const { message } of diagnostics) stderr.write(chatFault(live, message));
      },
      reject(error) {
        stderr.write(chatFault(live, `the pick "${value}" of "${configId}" at the start did not apply: ${causeOf(error)}`));
      },
    };
  }

  /**
   * Starts the agent of a chat just created, unless the daemon stops or the
   * launch failed. `picks` wait for the session before it can open.
   */
  async function launchCreated(
    live: AnyLiveChat,
    adapter: AgentAdapter,
    launch: AgentLaunch | { failed: string },
    folder: string,
    limitMs: number,
    picks: Readonly<Record<string, string>> = {},
  ): Promise<void> {
    // After `stopStarts()`, the chat stays with no agent, as a daemon stop leaves every other chat.
    if (stopping.signal.aborted) return;
    if ("failed" in launch) {
      await appendOrReport(live, { kind: "failed", reason: launch.failed });
      return;
    }

    const run = register(live);
    for (const [configId, value] of Object.entries(picks)) run.waiting.push(startPick(live, configId, value));
    void begin(run, spawnRun(run, adapter, launch, folder, limitMs));
  }

  return {
    async start({ tag, task, step, agent, text, client, fallback, failure }) {
      const { adapter, path } = await startSetup(tag, agent);
      const launch = failure === undefined ? await launchOf(adapter) : { failed: failure };
      const limitMs = await idleLimit(tag, task, step);
      const live = await chats.create(tag, task, { step, agent, folder: path }, { text, client });
      if (fallback !== undefined) await appendOrReport(live, { kind: "agent-fallback", ...fallback });
      await launchCreated(live, adapter, launch, path, limitMs);
      return live;
    },

    async startProjectChat({ tag, title, agent, text, client, options: picks, files: attached, schedule }) {
      const options = schedule === undefined ? picks : { ...picks, ...AGENT_OPTION_RULES[agent].auto };
      const refusal = hiddenOption(agent, options ?? {});
      if (refusal !== undefined) throw new ChatStartRefusal("option-refused", refusal);
      const { adapter, path } = await startSetup(tag, agent);
      const launch = await launchOf(adapter);
      const live = await chats.createProjectChat(
        tag,
        { title, agent, folder: path, ...(schedule === undefined ? {} : { schedule, options }) },
        { text, client, files: attached },
      );
      await launchCreated(live, adapter, launch, path, projectIdleMs, schedule === undefined ? picks : undefined);
      return live;
    },

    running(live) {
      return runs.get(live);
    },

    async ready(agent) {
      const adapter = adapters.find((one) => one.agent === agent)!;
      const searched = await search(adapter);
      return "found" in searched && (await adapter.loggedIn(searched.found, stopping.signal)) === true;
    },

    async unavailable(agent) {
      const limit = agentLimits?.limitOf(agent);
      if (limit !== undefined) return limitReason(agent, limit);
      const adapter = adapters.find((one) => one.agent === agent)!;
      const searched = await search(adapter);
      if (!("found" in searched)) return searched.failed;
      if ("failed" in searched.launch) return searched.launch.failed;
      const login = await adapter.loggedIn(searched.found, stopping.signal);
      return login === false ? adapter.notLoggedIn : undefined;
    },

    message,

    async cancel(live, { client }) {
      const run = runs.get(live);
      if (run?.ownTurn && !run.turning) {
        run.ownTurnStopped = true;
        // ACP wants `session/cancel` before the cancelled responses.
        stopWork(run, "logged", true);
        await Promise.all([...cancelOpen(run, client), settleBackground(run, "cancelled")]);
        return;
      }
      if (run !== undefined && !run.turning && run.loggedSubagents.length > 0) {
        stopWork(run, "unlogged", false);
        const settled = run.adapter!.cancelStopsSubagents === true ? settleJob(run) : undefined;
        await Promise.all([...cancelOpen(run, client), writeSubagents(run), settled]);
        return;
      }
      // A pick relaunch that no message joined has no turn of a message to cancel.
      if (!run?.turning || run.pickRelaunch) return;
      if (run.cancelReachesAgent) {
        const returned = run.returnedStopReason;
        // After the prompt has returned, a `session/cancel` can lose the later report of a job.
        const turn = askCancel(run) && returned === undefined;
        // ACP wants `session/cancel` before the cancelled responses.
        // The end of the turn logs the stop only when it is `cancelled`.
        stopWork(run, returned === undefined || returned === "cancelled" ? "logged" : "unlogged", turn);
      } else {
        run.cancelledEarly = true;
        run.earlyCancels += 1;
        // As `LiveChat.unanswered` does at a cancelled turn end.
        if (run.live.answered) run.unsent = [];
      }
      await Promise.all(cancelOpen(run, client));
    },

    async answerPermission(live, request, { optionId, client }) {
      const { run, open } = pending(live, request, "permission");
      if (!offers(open.params, optionId)) {
        throw new DaemonError("malformed-request", `permission request ${request} of ${chatName(live)} offers no option "${optionId}"`);
      }
      await settle(run, request, open, { outcome: "selected", optionId }, client);
    },

    async answerQuestion(live, request, answer) {
      const { run, open } = pending(live, request, "question");
      const result = answer.action === "accept" ? { action: "accept", content: answer.content } : { action: "decline" };
      await settle(run, request, open, result, answer.client);
    },

    setOption(live, change) {
      const { configId, value } = change;
      if (isHidden(live.chat.agent, configId, value)) return Promise.reject(notOffered(live, configId, value));
      // With no pick before it, the pick takes the chat in this step, as a message does.
      const before = picks.get(live);
      const picked = before === undefined ? pickNow(live, change) : before.then(() => pickNow(live, change));
      const settled: Promise<void> = picked.then(
        () => undefined,
        () => undefined,
      ).then(() => {
        if (picks.get(live) === settled) picks.delete(live);
      });
      picks.set(live, settled);
      return picked;
    },

    async stop(live) {
      const run = runs.get(live);
      if (run?.turning) throw turnRunning(live);
      if (run !== undefined) {
        if (run.open.size > 0) throw new DaemonError("turn-running", `${chatName(live)} has a request open`);
        const cleared = Promise.all([setBackground(run, false, false), writeSubagents(run, [])]);
        void quit(run);
        await cleared;
      }
      await ends.get(live);
    },

    async end(live, { client }) {
      ending.add(live);
      try {
        await endOf(live, client);
      } finally {
        ending.delete(live);
      }
    },

    refreshOptions(agent, entry) {
      refresh.ask(agent, entry);
    },

    stopStarts() {
      stopping.abort();
      for (const run of runs.values()) run.idle?.clear();
    },

    async close() {
      stopping.abort();
      const writes = [...runs.values()].map((run) => {
        silence(run, daemonStopping(run.live));
        return run.live.interrupt().catch((error: unknown) => report(run.live, error));
      });
      await Promise.all([...writes, ...[...alive.values()].map(endAgent), refresh.settled()]);
      await Promise.all(keeping);
    },
  };
}
