// A chat of a task or of a project as it crosses the wire: its events, its
// state, and the fold that derives the state from the events. No file stores
// the state: the daemon and every client derive it from the log with `foldChat`.

import type { AttachmentKind } from "./attachments.js";
import type { Frontmatter } from "./task.js";
import type { Workflow } from "./workflow.js";

/** As the engine declares it; `test/protocol-contract.test.ts` keeps the two equal. */
export type ChatAgent = "claude" | "codex";

export type ChatState = "working" | "needs-you" | "failed" | "continued-outside";

/** Where a chat continues after it leaves Tasma. */
export type ChatOutside = "vscode" | "terminal";

/** A usage limit stopped the chat. `resetsAt` is when the limit ends, when the agent gave it. */
export type ChatLimit = { resetsAt?: string };

export type ChatStatus
  = | { state: "working" }
    | { state: "needs-you" | "failed"; limit?: ChatLimit }
    | { state: "continued-outside"; where: ChatOutside };

/** An ACP object as the agent sent it. The protocol depends on nothing, so it does not type the ACP shapes. */
export type AcpObject = Readonly<Record<string, unknown>>;

/**
 * One stored file of a `user` event. `name` is the stored name: with `id`, it
 * builds the path of the file route. `size` is in bytes.
 */
export type ChatFile = AttachmentKind & { id: string; name: string; size: number };

/** A subagent that works now. `id` is its ACP session id, `startedAt` the time when its current work started. */
export type ChatSubagent = { id: string; name: string; role?: string; startedAt: string };

/**
 * One event of a chat log. `files` of `user` holds the stored files of the
 * message in the order of the message; it is absent when the message has none.
 * `opening` of `update` marks output that the agent sent before the first
 * prompt of its process, for example a notice, so it answers no message.
 * `request` is the id the daemon gives to a permission request or a question,
 * so that its resolution names it. `client` names the client that sent a
 * message or an answer; a resolution without it was made by the daemon.
 * `jobs` of `turn-end` holds the ACP `toolCallId` of
 * each open tool call that runs a `job` in the background when the turn ends;
 * it is absent when there is none. `requests` of `turn-end` holds the requests
 * of subagents that stay open after the turn; it is absent when there is none.
 * `subagents` holds the full list of the subagents that work, in the order of
 * `startedAt`; its `stopReason` is present only on the empty list after a stop
 * that no end of a turn or own turn holds. In `background`, `job` and `ownTurn` are as in
 * `ChatFold`, and `stopReason` is present only when the user stopped the own turn.
 * `unsent` of `failed` is present when the agent refused a command that a
 * message holds. It counts the messages of the chat after that message, which
 * the agent has still to get. The refused message does not go to the agent again.
 * `limit` means that a usage limit stopped the agent, and `resetsAt` is an ISO
 * 8601 time with a UTC offset. `limit-cleared` means that the main agent gave
 * other output after a limit. `agent-fallback` means that the chat runs in
 * another agent than `wanted`, the agent that its step prefers, because
 * `wanted` is not available for `reason`. It changes no state.
 */
export type ChatEvent
  = | { kind: "user"; text: string; client: string; files?: ChatFile[] }
    | { kind: "update"; update: AcpObject; opening?: true }
    | { kind: "permission"; request: string; permission: AcpObject }
    | { kind: "permission-resolved"; request: string; outcome: AcpObject; client?: string }
    | { kind: "question"; request: string; question: AcpObject }
    | { kind: "question-resolved"; request: string; answer: AcpObject; client?: string }
    | { kind: "turn-end"; stopReason: string; jobs?: string[]; requests?: string[] }
    | { kind: "background"; job: boolean; ownTurn: boolean; stopReason?: string }
    | { kind: "subagents"; subagents: ChatSubagent[]; stopReason?: string }
    | { kind: "failed"; reason: string; unsent?: number }
    | { kind: "interrupted" }
    | { kind: "resumed" }
    | { kind: "continued-outside"; where: ChatOutside }
    | { kind: "limit"; resetsAt?: string }
    | { kind: "limit-cleared" }
    | ({ kind: "agent-fallback" } & AgentFallback);

/**
 * A new step chat runs in the default agent, not in `wanted`, the agent of its
 * step, because `wanted` is not available for `reason`.
 */
export type AgentFallback = { wanted: string; reason: string };

export type ChatEntry = { seq: number; at: string; event: ChatEvent };

export type Chat = {
  /** The id of the task, for example `ALPHA-3`. */
  task: string;
  chat: number;
  step: string;
  agent: ChatAgent;
  /** The folder the agent works in. */
  folder: string;
  created: string;
  /** The session id of the agent, once the agent gives one. */
  session?: string;
  /**
   * The last value picked in this chat for each config option of the agent,
   * by option id. The current values are in the log.
   */
  options?: Record<string, string>;
  /** The `seq` of the last log entry that the user saw in the app. Absent when nobody saw the chat yet. */
  seen?: number;
  /**
   * The `seq` of the last log entry when a client marked the chat as not
   * active, or when the daemon marked a scheduled chat whose agent finished.
   * Absent with no mark.
   */
  inactive?: number;
  /** The `seq` of the last entry of the log, 0 for an empty log. */
  seq: number;
  /**
   * The `seq` of the last log entry that changed the state or opened a
   * permission request or a question, 0 for an empty log.
   */
  stateSeq: number;
} & ChatStatus;

/** The schedule that started a chat of a project. */
export type ProjectChatSchedule = {
  id: number;
  /** The name of the schedule at the time of the run. */
  name: string;
  /** The run time of the schedule, not the time of the start of the chat. */
  at: string;
};

/** A chat of a project, with no task and no step. */
export type ProjectChat = {
  chat: number;
  title: string;
  /**
   * The reset time of the usage limit of the chat at the last move of `seen`.
   * Absent when the chat had no limit with a reset time then, or when that
   * reset time is not an ISO 8601 timestamp with a UTC offset.
   */
  limitResetsAt?: string;
  /** Absent when no schedule started the chat, or when the stored value is damaged. */
  schedule?: ProjectChatSchedule;
}
& Pick<Chat, "agent" | "folder" | "created" | "session" | "options" | "seen" | "inactive" | "seq" | "stateSeq">
& ChatStatus;

/** The chat that a chat command answers: a chat of a task with a task id, a chat of a project with none. */
export type ChatOf<Id extends string | undefined> = Id extends string ? Chat : ProjectChat;

/** One chat in the list of the chats of all projects. */
export type ChatListItem = {
  tag: string;
  /** The id of the task, for example `ALPHA-3`. */
  task: string;
  title: string;
  chat: number;
  step: string;
  agent: ChatAgent;
  created: string;
  /** Only on the latest chat of a task whose status is not final, and only when `chatMark` gives a mark. */
  status?: ChatStatus;
  /** Only with a `status`, and only while `chatBusy` is true of the chat. */
  busy?: true;
};

/** `needs-you` also stands for a failed chat, because a person must act on it. */
export type AgentState = "off" | "running" | "needs-you";

export type AgentStateReply = { state: AgentState };

/** One chat of a project in the list of the chats of all projects. */
export type ProjectChatListItem = {
  tag: string;
  title: string;
  chat: number;
  agent: ChatAgent;
  created: string;
  /** As `schedule` of `ProjectChat`. */
  schedule?: ProjectChatSchedule;
  /** Only when the chat has a mark. */
  status?: ChatStatus;
  /** Only with a `status`, and only while `chatBusy` is true of the chat. */
  busy?: true;
};

/** One item of the list of the chats of all projects: a chat of a task, or a chat of a project, which has no `task`. */
export type AnyChatListItem = ChatListItem | ProjectChatListItem;

/**
 * One page of the list of the chats of all projects: the active chats first,
 * then the others, each group newest first.
 */
export type ChatListPage = {
  items: AnyChatListItem[];
  /** The count of all chats that match `project` and `q`, on all pages. */
  total: number;
  /** The count of the active chats that match `project` and `q`, on all pages. */
  active: number;
  /** The `after` of the next page. Absent on the last page. */
  next?: string;
};

/**
 * The answer to a read of a chat log. `cursor` is the `seq` of the last entry
 * of the answer, or the `after` of the read for an answer with no entries, and
 * the next read passes it back as `after`. `reset` answers an `after` above the
 * last `seq` of the log, and the client then reads the log again from 0.
 */
export type ChatEventsReply
  = | { cursor: number; entries: ChatEntry[] }
    | { reset: true; cursor: 0 };

/**
 * The bodies of the commands on a chat. `client` names the client that sends
 * the command; the daemon writes it into the events the command causes and
 * does not interpret it.
 */
export type ChatMessageInput = {
  /**
   * One or more characters that are not whitespace, or any text when `files`
   * holds one or more files. An empty `files` is the same as none.
   */
  text: string;
  client: string;
  files?: ChatFileInput[];
};

/** One file of a message: its name, and its bytes in base64. */
export type ChatFileInput = { name: string; data: string };

export type ChatCancelInput = { client: string };

export type ChatInactiveInput = { client: string };

/**
 * With `restart`, the daemon stops the agent of the latest chat of the task
 * when that chat is of the step, and starts a new chat for the step. Without
 * it, the daemon gives back the chat that the step already has, or starts one.
 *
 * `agent` is the agent of the new chat of the start. The daemon refuses an agent
 * that it does not offer. With no `agent`, the new chat runs in the agent of its
 * step, or in the default agent when the step names none or names a preferred
 * agent that is not available. A required step agent that is not available
 * gives a chat in that agent that fails with the reason, and so does a
 * preferred one when the default agent is that agent. The daemon refuses a
 * start with no `agent` that would start a new chat for a step that requires an
 * agent that it does not offer. A restart with no `agent` does not use the
 * agent of the old chat.
 */
export type ChatStartInput = { client: string; restart?: boolean; agent?: ChatAgent };

/**
 * `text` and `files` are the first message of the chat, as in
 * `ChatMessageInput`. A chat with no text takes the name of its first file as
 * its title. `options` holds the picks of the user by option id; the session
 * gets them before the first prompt. `agent` is the agent of the chat; with
 * none, the daemon uses the default agent. The daemon refuses an agent that it
 * does not offer.
 */
export type ProjectChatStartInput = {
  text: string;
  client: string;
  options?: Readonly<Record<string, string>>;
  agent?: ChatAgent;
  files?: ChatFileInput[];
};

/**
 * The daemon trims `title`, and refuses with `malformed-request` a title that
 * is then empty, has a line break or has more than 200 code points.
 */
export type ProjectChatRenameInput = { title: string; client: string };

/** A value for one config option of the agent of a chat, as ACP's `session/set_config_option` takes it. */
export type ChatOptionChange = { configId: string; value: string; client: string };

/** `seq` is the `seq` of the last log entry that the user saw. */
export type ChatSeenInput = { seq: number; client: string };

type OptionValues = Readonly<Record<string, readonly string[]>>;

type AgentOptionRules = {
  hidden: OptionValues;
  unsaved: OptionValues;
  auto: Readonly<Record<string, string>>;
  noAuto: Readonly<Record<string, string>>;
};

/**
 * The config option values of each agent that a pick treats apart, by option
 * id. A `hidden` value is not offered, and a pick of it is refused. An
 * `unsaved` value applies to its chat but never becomes the default of the
 * agent for new chats.
 *
 * `auto` holds the values that make the agent decide about permissions without
 * a person. `noAuto` holds the values for a session that takes no `auto`
 * value, for the same option ids: with them the agent asks.
 */
export const AGENT_OPTION_RULES: Readonly<Record<ChatAgent, AgentOptionRules>> = {
  claude: {
    hidden: { mode: ["plan"] },
    unsaved: { mode: ["plan", "bypassPermissions"] },
    auto: { mode: "auto" },
    noAuto: { mode: "default" },
  },
  codex: {
    hidden: { collaboration_mode: ["plan"] },
    unsaved: { mode: ["agent-full-access"], collaboration_mode: ["plan"] },
    auto: { mode: "agent" },
    noAuto: { mode: "read-only" },
  },
};

export function isChatAgent(name: string): name is ChatAgent {
  return Object.hasOwn(AGENT_OPTION_RULES, name);
}

/**
 * The config options that the agent sent when it opened its last new session,
 * with each current value replaced by the value that a new chat starts with,
 * and the effort option of the model that a new chat starts with, or none when
 * that model is not known. `updated` is the time of the write, absent with no
 * stored list.
 */
export type AgentOptions = {
  agent: ChatAgent;
  options: AcpObject[];
  updated?: string;
  /**
   * The effort option that the agent sent with each model as the current
   * model. The current value of an option is the default effort of the agent
   * when the option offers it, else the value of the last session with that
   * model. Absent when no model is known.
   */
  efforts?: AgentEffort[];
};

/**
 * The effort option of one model, or `null` for a model that sent none. A
 * list, not an object by model id: a model id is data of the agent, and a
 * client that copies or compares objects deeply can lose a key such as
 * `__proto__` or fail on `constructor`.
 */
export type AgentEffort = { model: string; option: AcpObject | null };

/**
 * The `availableCommands` items of the last `available_commands_update` that a
 * chat of the project got from the agent, as the agent sent them. Empty when no
 * chat of the project sent a list.
 */
export type AgentCommands = { agent: ChatAgent; commands: AcpObject[] };

/**
 * `started` is false when the answer is a chat that the task already had.
 * `fallback` is present only when this start started a new chat in the default
 * agent in place of the agent of the step.
 */
export type ChatStart = { chat: Chat; started: boolean; fallback?: AgentFallback };

export type ProjectChatStart = { chat: ProjectChat };

/** `optionId` is one of the options of the permission request. */
export type PermissionAnswer = { optionId: string; client: string };

/** As ACP's `ElicitationContentValue`. */
export type QuestionValue = string | number | boolean | string[];

export type QuestionAnswer
  = | { action: "accept"; content: Readonly<Record<string, QuestionValue>>; client: string }
    | { action: "decline"; client: string };

/**
 * What a fold of a chat log keeps: the requests that wait for an answer, the
 * stop that holds the chat until a message or `resumed`, and what the agent runs.
 */
export type ChatFold = {
  /** A turn that a message of the user started. */
  turn: boolean;
  /** A command with the mark `[job]` still runs. */
  job: boolean;
  /** An own turn runs: a turn that the agent started by itself, with no prompt of Tasma. */
  ownTurn: boolean;
  /** The subagents that work, in the order of `startedAt`. */
  subagents: readonly ChatSubagent[];
  open: readonly string[];
  stopped?: ChatStatus;
  /** Kept until a message, `resumed` or `limit-cleared`. Only a `needs-you` or `failed` status shows it. */
  limit?: ChatLimit;
  status: ChatStatus;
};

const NEEDS_YOU: ChatStatus = { state: "needs-you" };

const WORKING: ChatStatus = { state: "working" };

const NOTHING_RUNS = { turn: false, job: false, ownTurn: false, subagents: [], open: [] };

/** The fold of an empty log. */
export const CHAT_START: ChatFold = { ...NOTHING_RUNS, status: NEEDS_YOU };

/** A turn of a message or an own turn runs. */
export function turnRuns({ turn, ownTurn }: Pick<ChatFold, "turn" | "ownTurn">): boolean {
  return turn || ownTurn;
}

/** A turn runs, or the agent waits for its own `[job]` or for a subagent. */
export function agentActive(fold: Pick<ChatFold, "turn" | "job" | "ownTurn" | "subagents">): boolean {
  return turnRuns(fold) || fold.job || fold.subagents.length > 0;
}

/** The agent is active or a request is open. The runner can open a request outside a turn. */
export function chatBusy(fold: Pick<ChatFold, "turn" | "job" | "ownTurn" | "subagents" | "open">): boolean {
  return agentActive(fold) || fold.open.length > 0;
}

function settle(parts: Omit<ChatFold, "status">): ChatFold {
  const status = parts.stopped ?? (agentActive(parts) && parts.open.length === 0 ? WORKING : NEEDS_YOU);
  if (parts.limit === undefined || status.state === "working" || status.state === "continued-outside") {
    return { ...parts, status };
  }
  return { ...parts, status: { state: status.state, limit: parts.limit } };
}

/**
 * The fold after one more event. It accepts every event in every state, and an
 * event of a kind it does not know changes nothing. The end of a turn clears
 * the open requests that it does not name, because a request of an ended turn
 * cannot be answered.
 */
export function foldChat(fold: ChatFold, event: ChatEvent): ChatFold {
  const { open, stopped, limit } = fold;
  switch (event.kind) {
    case "user":
      return settle({ turn: true, job: false, ownTurn: false, subagents: fold.subagents, open });
    case "permission":
    case "question":
      return settle({ ...fold, open: [...open.filter((id) => id !== event.request), event.request] });
    case "permission-resolved":
    case "question-resolved":
      return settle({ ...fold, open: open.filter((id) => id !== event.request) });
    case "background":
      return settle({ ...fold, job: event.job, ownTurn: event.ownTurn });
    case "subagents":
      return settle({ ...fold, subagents: event.subagents });
    case "turn-end":
      return settle({ ...fold, turn: false, open: open.filter((id) => event.requests?.includes(id)) });
    case "interrupted":
      return settle({ ...NOTHING_RUNS, stopped, limit });
    case "failed":
      return settle({ ...NOTHING_RUNS, stopped: { state: "failed" }, limit });
    case "continued-outside":
      return settle({ ...NOTHING_RUNS, stopped: { state: "continued-outside", where: event.where }, limit });
    case "resumed":
      return settle({ turn: fold.turn, job: fold.job, ownTurn: fold.ownTurn, subagents: fold.subagents, open });
    case "limit":
      return settle({ ...fold, limit: event.resetsAt === undefined ? {} : { resetsAt: event.resetsAt } });
    case "limit-cleared":
      return settle({ ...fold, limit: undefined });
    default:
      return fold;
  }
}

/**
 * The current step of a task, which `chatMark` compares with the step of a
 * chat: the step of the task, or else the first step of its workflow.
 * Undefined for a task with no step whose workflow is absent or not read.
 */
export function currentStep(
  task: Pick<Frontmatter, "workflow" | "step">,
  workflow: Pick<Workflow, "steps"> | null | undefined,
): string | undefined {
  if (task.step !== undefined || task.workflow === undefined) return task.step;
  return workflow?.steps[0]?.name;
}

/**
 * Whether a chat has a mark as not active at or after `upTo`. A client marks a
 * chat, and the daemon marks a scheduled chat whose agent finished. A chat with
 * an empty log has a `stateSeq` of 0, so an absent mark is not 0.
 */
export function chatInactive(inactive: number | undefined, upTo: number): boolean {
  return inactive !== undefined && inactive >= upTo;
}

/**
 * The state that a list shows for the latest chat of a task that is not
 * final, or undefined for no mark. `step` is from `currentStep`. A chat on a
 * past step loses its mark once the user saw the entry that set its state, and
 * a chat that is not working loses it once it is marked as not active.
 */
export function chatMark(
  chat: Pick<Chat, "step" | "stateSeq" | "seen" | "inactive"> & ChatStatus,
  step: string | undefined,
): ChatStatus | undefined {
  const seenOnPastStep = chat.step !== step && (chat.seen ?? 0) >= chat.stateSeq;
  if (chat.state !== "working" && (chatInactive(chat.inactive, chat.stateSeq) || seenOnPastStep)) return undefined;
  return statusOf(chat);
}

/**
 * How long a project chat that needs nothing keeps its mark after its last
 * event, or after the reset time of its usage limit when that is later.
 */
export const PROJECT_CHAT_ACTIVE_MS = 2 * 24 * 60 * 60 * 1000;

/**
 * Whether a project chat that is not busy has no mark: a client, or the daemon
 * for a scheduled chat, marked it as not active at or after `upTo`, or the user
 * saw it up to `upTo` and `PROJECT_CHAT_ACTIVE_MS` passed since `lastEvent` and
 * since `resetsAt`. A `lastEvent` that cannot be read is not old, and a
 * `resetsAt` that cannot be read counts as no reset time.
 */
export function projectChatSettled(
  chat: Pick<ProjectChat, "seen" | "inactive">,
  upTo: number,
  lastEvent: string,
  now: number,
  resetsAt?: string,
): boolean {
  if (chatInactive(chat.inactive, upTo)) return true;
  const last = Date.parse(lastEvent);
  const reset = resetsAt === undefined ? Number.NaN : Date.parse(resetsAt);
  const from = Number.isNaN(reset) ? last : Math.max(last, reset);
  return (chat.seen ?? 0) >= upTo && now - from >= PROJECT_CHAT_ACTIVE_MS;
}

/**
 * The state that a list shows for a project chat, or undefined for no mark.
 * `busy` is `chatBusy` of its fold. The 2 days count from the reset time of
 * the limit of the status when it is later than `lastEvent`.
 */
export function projectChatMark(
  chat: Pick<ProjectChat, "stateSeq" | "seen" | "inactive"> & ChatStatus,
  busy: boolean,
  lastEvent: string,
  now: number,
): ChatStatus | undefined {
  const resetsAt = "limit" in chat ? chat.limit?.resetsAt : undefined;
  if (!busy && projectChatSettled(chat, chat.stateSeq, lastEvent, now, resetsAt)) return undefined;
  return statusOf(chat);
}

function statusOf(chat: ChatStatus): ChatStatus {
  switch (chat.state) {
    case "continued-outside":
      return { state: chat.state, where: chat.where };
    case "working":
      return { state: chat.state };
    default:
      return chat.limit === undefined ? { state: chat.state } : { state: chat.state, limit: chat.limit };
  }
}

/** Whether a row of the chat list with this mark is in the Active group. */
export function isActiveChat(status: ChatStatus | undefined): boolean {
  return status?.state === "working" || status?.state === "needs-you" || status?.state === "failed";
}

/** The state of the agents of all projects, from the marks of the rows of the chat list. */
export function agentState(statuses: Iterable<ChatStatus | undefined>): AgentState {
  let state: AgentState = "off";
  for (const status of statuses) {
    if (!isActiveChat(status)) continue;
    if (status?.state !== "working") return "needs-you";
    state = "running";
  }
  return state;
}
