// The live chats of the daemon: one handle for each chat, loaded on first use,
// which holds the one open log of the chat, the fold of that log, and the hold
// that a long-poll read of the log waits on. A chat is a chat of a task, or a
// chat of a project with no task and no step.
//
// Every write and every load of a chat of a task runs in the turns of its
// project tag and of its task in the daemon's one write queue. Every write and
// every load of a chat of a project runs in the turn of its tag alone. A rename
// or a delete of the project and a delete of the task take one of these turns
// too, so none of them runs in the middle of a chat write or a chat load, and
// each calls its hook here inside its own turn.

import type { SessionConfigOption } from "@agentclientprotocol/sdk";
import {
  chatFinding,
  chatPath,
  createChat,
  createProjectChat as createProjectChatRecord,
  isTimestamp,
  listChats,
  openChatLog,
  openProjectChatLog,
  readChat,
  readProjectChat,
  TaskStoreError,
  updateChat,
  updateProjectChat,
  writeAttachment,
} from "@tasma/engine";
import type {
  ChatChange,
  ChatInput,
  ChatLog,
  ChatLogEntry,
  ChatRecord,
  ProjectChatChange,
  ProjectChatInput,
  ProjectChatLog,
  ProjectChatRecord,
  ProjectOptions,
  TaskStoreErrorCode,
} from "@tasma/engine";
import { CHAT_START, chatBusy, chatInactive, DAEMON_NAME, foldChat, printable } from "@tasma/protocol";
import type {
  AcpObject,
  Chat,
  ChatEntry,
  ChatEvent,
  ChatFile,
  ChatFold,
  ChatLimit,
  ChatStatus,
  Diagnostic,
  FeedEvent,
  ProjectChat,
} from "@tasma/protocol";
import type { Publish } from "../events/feed.js";
import { createHold, HOLD_MS } from "../events/hold.js";
import type { Hold } from "../events/hold.js";
import { causeOf, DaemonError } from "../http/failure.js";
import type { ProjectHost } from "../projects/host.js";
import { taskKey } from "../tasks/serialize.js";
import type { WriteQueue } from "../tasks/serialize.js";
import type { IncomingFile, IncomingMessage } from "./files.js";
import { foldOptions, optionValues } from "./option-list.js";
import type { UnsentMessage } from "./prompt.js";

export type RequestKind = "permission" | "question";

/** The `client` of the prompt of a schedule run. */
export const SCHEDULE_CLIENT = "schedule";

/** The `client` of the message that continues a chat after a usage limit. */
export const CONTINUE_CLIENT = "tasma";

/** The outcome of a permission request and the answer to a question that nobody gives. */
export const CANCELLED = {
  permission: { outcome: "cancelled" },
  question: { action: "cancel" },
} as const satisfies Record<RequestKind, AcpObject>;

/** A resolution with no `client` is one of the daemon. */
export function resolution(kind: RequestKind, request: string, result: AcpObject, client?: string): ChatEvent {
  const by = client === undefined ? {} : { client };
  return kind === "permission"
    ? { kind: "permission-resolved", request, outcome: result, ...by }
    : { kind: "question-resolved", request, answer: result, ...by };
}

function faultText(name: string, error: unknown): string {
  return `${DAEMON_NAME}: ${printable(`${name}: ${causeOf(error)}`)}\n`;
}

/** The `user` event of a message. An event of a message with no files has no `files` key. */
export function userEvent(
  { text, client, files }: { text: string; client: string; files?: readonly ChatFile[] },
): ChatEvent {
  return { kind: "user", text, client, ...(files === undefined ? {} : { files: [...files] }) };
}

/** The line on the error output for a fault of a chat of a task. */
export function faultLine(chat: { task: string; chat: number }, error: unknown): string {
  return faultText(`chat ${chat.chat} of ${chat.task}`, error);
}

/**
 * One chat as the daemon holds it. The handle stays the same object through a
 * rename of its project, and refuses with `chat-not-found` after a delete of its
 * project or its task, and once a write finds its chat gone.
 */
type LiveChatBase<C extends Chat | ProjectChat> = {
  /** The tag of the project of the chat; a rename of the project changes it. */
  readonly tag: string;
  readonly chat: C;
  readonly fold: ChatFold;
  /** What the open of the log found; an append adds nothing to it. */
  readonly diagnostics: Diagnostic[];
  /** Whether the log holds an answer of the agent. */
  readonly answered: boolean;
  /**
   * The text and the files of each `user` event after the last answer of the
   * agent, in log order. Once the chat has an answer, a cancelled turn end
   * clears them too. A command that the agent refused is not in it.
   */
  readonly unanswered: readonly UnsentMessage[];
  /** The current value of each select option of the last option list of the log, by option id. */
  readonly loggedValues: Readonly<Record<string, string>>;
  /** Calls on one handle write in call order. */
  append(event: ChatEvent): Promise<ChatEntry>;
  /**
   * When `chatBusy` is true of the fold, writes a cancelled resolution of the
   * daemon for each open request, and then `interrupted`. It reads the fold in
   * its turn of the write order, so it sees every write called before it.
   */
  interrupt(): Promise<void>;
  setSession(session: string): Promise<void>;
  /** Replaces the picks of the chat. Writes in call order with `setSession`, and each keeps the field of the other. */
  setOptions(options: Record<string, string>): Promise<void>;
  /**
   * Moves `seen` forward to `seq`, at most to the last `seq` of the log, and
   * publishes the feed event of the chat when it moves. Writes in call order
   * with the other writes of the chat.
   */
  setSeen(seq: number): Promise<void>;
  /**
   * Stores the last `seq` of the log as `inactive`, and publishes the feed
   * event of the chat when the value moves. Refused with `turn-running` while
   * `chatBusy` is true of the fold. Writes in call order with the other writes
   * of the chat.
   */
  setInactive(): Promise<void>;
  /**
   * Stores the files in the folder of the chat, in order, and gives them as the
   * `user` event names them. Writes in call order with the other writes of the
   * chat. The files stored before a failed write stay.
   */
  storeFiles(files: readonly IncomingFile[]): Promise<ChatFile[]>;
  /**
   * Runs `work` in the turns of the chat, after every write called on the
   * handle before it, with the tag of the turn: work that waited behind a
   * rename gets the new tag. A chat that is gone refuses with `chat-not-found`
   * and does not run `work`. A refusal of `work` that means the chat is gone
   * (`GONE`) makes the handle forget the chat. `work` must not call a write of
   * this handle: that write waits for `work`, so neither ends.
   */
  inTurns<T>(work: (tag: string) => Promise<T>): Promise<T>;
  /** Resolves when every write called on the handle before it has ended, whether it failed or not. */
  written(): Promise<void>;
  /** Takes no turn, so a read never waits for a write. */
  read(after: number, maxBytes?: number): Promise<ChatEntry[]>;
  /**
   * Resolves after the next entry, at a rename of the project, or at the end of
   * the hold; at once for a chat that is gone and after the registry closes.
   */
  wait(): Promise<void>;
};

export type LiveChat<C extends Chat | ProjectChat = Chat> = LiveChatBase<C> & (C extends ProjectChat ? {
  /**
   * Stores a title of the agent, and does nothing after a `rename`. Writes in
   * call order with other chat writes and publishes a project-chat event when
   * the title changes.
   */
  setTitle(title: string): Promise<void>;
  /**
   * Stores a title of the user, which no title of the agent replaces. Writes in
   * call order with other chat writes and publishes a project-chat event when
   * the title changes.
   */
  rename(title: string): Promise<void>;
} : unknown);

/** The handle of a chat of either kind. `isProjectChat` narrows it in both branches. */
export type AnyLiveChat = LiveChat | LiveChat<ProjectChat>;

/** Whether the handle is of a project chat. */
export function isProjectChat(live: LiveChat<Chat | ProjectChat>): live is LiveChat<ProjectChat> {
  return !("task" in live.chat);
}

/** `chat N of TASK` for a task chat, `chat N of project TAG` for a project chat, with the current tag. */
export function chatName(live: LiveChat<Chat | ProjectChat>): string {
  const { chat } = live;
  return "task" in chat ? `chat ${chat.chat} of ${chat.task}` : `chat ${chat.chat} of project ${live.tag}`;
}

/** The line on the error output for a fault of the chat of the handle, with the name of `chatName`. */
export function chatFault(live: LiveChat<Chat | ProjectChat>, error: unknown): string {
  return faultText(chatName(live), error);
}

type Message = { text: string; client: string };

/**
 * The hooks run inside the turn of the route that calls them, after the engine
 * call, and take no turn themselves. No method that takes turns may be called
 * from inside a turn of the same keys: it would wait for a turn its caller holds.
 */
export type ChatRegistry = {
  /** Creates a chat together with its first message, so a new chat is `working` from its first `chat` event. */
  create(tag: string, task: string, input: ChatInput, message: Message): Promise<LiveChat>;
  get(tag: string, task: string, chat: number): Promise<LiveChat>;
  /** The chats of a task in number order. A chat that cannot be loaded is left out and reported. */
  list(tag: string, task: string): Promise<{ chats: LiveChat[]; diagnostics: Diagnostic[] }>;
  /**
   * Creates a project chat with its first message, so the chat is `working`
   * from its first `project-chat` event. The files of the message are stored
   * before its `user` event; when a store fails, the chat stays with an empty log.
   */
  createProjectChat(tag: string, input: ProjectChatInput, message: IncomingMessage): Promise<LiveChat<ProjectChat>>;
  getProjectChat(tag: string, chat: number): Promise<LiveChat<ProjectChat>>;
  /** The handle of a project chat that is already in memory. It takes no turn and does not read the disk. */
  loadedProjectChat(tag: string, chat: number): LiveChat<ProjectChat> | undefined;
  projectRenamed(from: string, to: string): void;
  projectRemoved(tag: string): void;
  taskRemoved(tag: string, task: string): void;
  /** Releases every wait, and makes each later wait resolve at once. */
  close(): void;
};

type ChatKind = TaskKind | ProjectKind;

type TaskKind = { change: ChatChange; record: ChatRecord; chat: Chat; log: ChatLog };

type ProjectKind = { change: ProjectChatChange; record: ProjectChatRecord; chat: ProjectChat; log: ProjectChatLog };

/** The parts of a handle that depend on the kind of its chat. */
type Place<K extends ChatKind> = {
  open(options: ProjectOptions, record: K["record"], onEntry: (entry: ChatLogEntry) => void): Promise<K["log"]>;
  write(options: ProjectOptions, record: K["record"], change: K["change"]): Promise<K["record"]>;
  /** The task of the chat, `undefined` for a project chat. */
  task(record: K["record"]): string | undefined;
  view(record: K["record"], seq: number, stateSeq: number, status: ChatStatus): K["chat"];
  /** The key of the handle in the map of the loaded handles of its kind. */
  key(tag: string, record: K["record"]): string;
  turns(tag: string, record: K["record"]): string[];
  /** Whether a schedule started the chat. */
  scheduled(record: K["record"]): boolean;
  event(tag: string, record: K["record"], status: ChatStatus): FeedEvent;
  /** The change that moves `seen` of a chat with `status`. */
  seenChange(seen: number, status: ChatStatus): K["change"];
  /** The record after `log` moved to a new tag. */
  relocated(record: K["record"], log: K["log"]): K["record"];
};

type Context<K extends ChatKind> = {
  root: string | undefined;
  holdMs: number;
  writes: WriteQueue;
  publish: Publish | undefined;
  stderr: { write(text: string): unknown };
  place: Place<K>;
  /** Takes a handle out of the registry for good. */
  forget: (live: Live<K>) => void;
};

/**
 * The loaded handles of one kind, by the place each one stands for now. Only
 * `keep` adds one, always inside the turn of its tag. A load looks here first,
 * so two requests for one chat load it one time and a load that waited behind
 * a rename gives the moved handle.
 */
type Loaded<K extends ChatKind> = { context: Context<K>; handles: Map<string, Live<K>> };

/** The kind of each open request of a fold, in open order. */
type Asked = Map<string, RequestKind>;

type Answers = { answered: boolean; unanswered: UnsentMessage[] };

/**
 * What decides, with the fold, whether the agent of a scheduled chat finishes
 * the work. `messaged`: a person sent a message. `stopped`: the user stopped
 * the agent, and no message and no own turn came after it. The end of the
 * subagents comes after the stopped turn, in an event with no `stopReason`.
 */
type Course = { messaged: boolean; stopped: boolean };

type Opened<L> = {
  log: L;
  fold: ChatFold;
  stateSeq: number;
  course: Course;
  asked: Asked;
  answers: Answers;
  /** The last option list of the log, with each mode change after it. */
  options: SessionConfigOption[];
};

/** What a row of the chat list shows from the log. Each change of the status moves `stateSeq`. */
type Shown = { stateSeq: number; busy: boolean };

/** The kinds of update that an agent sends only while it works on a prompt. */
const WORK_UPDATES: ReadonlySet<unknown> = new Set([
  "agent_message_chunk",
  "agent_thought_chunk",
  "tool_call",
  "tool_call_update",
  "plan",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/**
 * An agent sends some updates when a session opens, before any prompt, and a
 * cancel before the first prompt writes a `cancelled` turn end, so neither is
 * an answer. The engine checks only that an event is an object.
 */
function isAnswer(event: ChatEvent): boolean {
  switch (event.kind) {
    case "turn-end":
      return event.stopReason !== "cancelled";
    case "permission":
    case "question":
      return true;
    case "update": {
      const update: unknown = event.update;
      return event.opening !== true && isRecord(update) && WORK_UPDATES.has(update.sessionUpdate);
    }
    default:
      return false;
  }
}

/** A file of a `user` event of the log with the shape of a stored file, as a new object; the engine checks no field. */
function storedFile(value: unknown): ChatFile | undefined {
  if (!isRecord(value)) return undefined;
  const { kind, mediaType, id, name, size } = value;
  if (kind !== "image" && kind !== "text") return undefined;
  if (typeof mediaType !== "string" || typeof id !== "string" || typeof name !== "string") return undefined;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) return undefined;
  return { kind, mediaType, id, name, size } as ChatFile;
}

function messageOf(event: Extract<ChatEvent, { kind: "user" }>): UnsentMessage | undefined {
  const text: unknown = event.text;
  if (typeof text !== "string") return undefined;
  const files: unknown = event.files;
  if (!Array.isArray(files)) return { text };
  return { text, files: files.flatMap((file: unknown) => storedFile(file) ?? []) };
}

function trackAnswers(answers: Answers, event: ChatEvent): void {
  if (event.kind === "user") {
    const message = messageOf(event);
    if (message !== undefined) answers.unanswered.push(message);
  } else if (isAnswer(event)) {
    answers.answered = true;
    answers.unanswered = [];
  } else if (event.kind === "turn-end" && answers.answered) {
    // A cancel takes the messages of its turn back. A chat with no answer keeps
    // them: only such a chat gets a new session, which needs every message.
    answers.unanswered = [];
  } else if (event.kind === "failed" && typeof event.unsent === "number") {
    // The refused command in a later prompt would make the agent refuse that prompt too.
    const command = answers.unanswered.length - 1 - event.unsent;
    answers.unanswered = answers.unanswered.filter((_message, index) => index !== command);
  }
}

const COURSE_START: Course = { messaged: false, stopped: false };

/** The course after `event`, which folds `before` into `after`. */
function courseAfter(course: Course, before: ChatFold, after: ChatFold, event: ChatEvent): Course {
  if (event.kind === "user") {
    const byPerson = event.client !== SCHEDULE_CLIENT && event.client !== CONTINUE_CLIENT;
    return { messaged: course.messaged || byPerson, stopped: false };
  }
  if ("stopReason" in event && event.stopReason === "cancelled") return { ...course, stopped: true };
  return !before.ownTurn && after.ownTurn ? { ...course, stopped: false } : course;
}

/**
 * Whether the agent finishes the work at `event`, which folds `before` into
 * `after`. `stopped` is the value of the course after the event. A job or a
 * subagent that ends outside a turn that nobody stopped is no finish: the
 * agent did not see its result.
 */
function finishesWork(before: ChatFold, after: ChatFold, event: ChatEvent, stopped: boolean): boolean {
  if (!chatBusy(before) || chatBusy(after)) return false;
  if (after.status.state !== "needs-you" || after.status.limit !== undefined) return false;
  switch (event.kind) {
    case "turn-end":
      return stopped || event.stopReason === "end_turn";
    case "background":
      return stopped || before.ownTurn;
    case "subagents":
      return stopped;
    default:
      return false;
  }
}

/** The refusals that mean, inside the turns of a chat, that the chat is gone: no rename or delete runs then. */
export const GONE: ReadonlySet<TaskStoreErrorCode> = new Set(["chat-not-found", "task-not-found", "project-not-found"]);

export function assertChatNumber(chat: number): void {
  if (!Number.isSafeInteger(chat) || chat < 1) throw new TaskStoreError("chat-not-found", "this is not a chat number");
}

function chatKey(tag: string, task: string, chat: number): string {
  return `${tag}\u0000${task}\u0000${chat}`;
}

function projectChatKey(tag: string, chat: number): string {
  return `${tag}\u0000${chat}`;
}

function turnsOf(tag: string, task: string): string[] {
  return [tag, taskKey(tag, task)];
}

const TASK_PLACE: Place<TaskKind> = {
  open: (options, record, onEntry) => openChatLog(options, record.task, record.chat, onEntry),
  write: (options, record, change) => updateChat(options, record.task, record.chat, change),
  task: (record) => record.task,
  view: (record, seq, stateSeq, status) => ({ ...record, seq, stateSeq, ...status }),
  key: (tag, record) => chatKey(tag, record.task, record.chat),
  turns: (tag, record) => turnsOf(tag, record.task),
  scheduled: () => false,
  event: (tag, { task, chat, step }, status) => ({ kind: "chat", tag, task, chat, step, ...status }),
  seenChange: (seen) => ({ seen }),
  relocated: (record, log) => ({ ...record, task: log.task }),
};

const PROJECT_PLACE: Place<ProjectKind> = {
  open: (options, record, onEntry) => openProjectChatLog(options, record.chat, onEntry),
  write: (options, record, change) => updateProjectChat(options, record.chat, change),
  task: () => undefined,
  view: (record, seq, stateSeq, status) => {
    const shown = { ...record };
    delete shown.named;
    return { ...shown, seq, stateSeq, ...status };
  },
  key: (tag, record) => projectChatKey(tag, record.chat),
  turns: (tag) => [tag],
  scheduled: (record) => record.schedule !== undefined,
  event: (tag, { chat }, status) => ({ kind: "project-chat", tag, chat, ...status }),
  // A reset time that the engine refuses would make every `seen` write of the chat fail.
  seenChange: (seen, status) => {
    const resetsAt = limitOf(status)?.resetsAt;
    return { seen, limitResetsAt: resetsAt !== undefined && isTimestamp(resetsAt) ? resetsAt : null };
  },
  // The record of a project chat holds no tag.
  relocated: (record) => record,
};

function whereOf(status: ChatStatus): string | undefined {
  return status.state === "continued-outside" ? status.where : undefined;
}

function limitOf(status: ChatStatus): ChatLimit | undefined {
  return "limit" in status ? status.limit : undefined;
}

function sameLimit(one: ChatLimit | undefined, other: ChatLimit | undefined): boolean {
  return one === undefined || other === undefined ? one === other : one.resetsAt === other.resetsAt;
}

function sameStatus(one: ChatStatus, other: ChatStatus): boolean {
  return one.state === other.state && whereOf(one) === whereOf(other) && sameLimit(limitOf(one), limitOf(other));
}

/** Whether the entry of `event`, which folds `before` into `after`, moves the `stateSeq` of its chat. */
function movesStateSeq(before: ChatFold, after: ChatFold, event: ChatEvent): boolean {
  return event.kind === "permission" || event.kind === "question" || !sameStatus(before.status, after.status);
}

/**
 * `seen` and `inactive` lowered to `last` where they are above it, or undefined
 * when neither is. A log that lost lines, by a hand edit or a crash, gives its
 * next entries the seq of entries that the user saw or marked. `status` is the
 * status of the log up to `last`.
 */
function loweredTo<K extends ChatKind>(
  place: Place<K>,
  record: K["record"],
  last: number,
  status: ChatStatus,
): K["change"] | undefined {
  const inactive = (record.inactive ?? 0) > last ? last : undefined;
  if ((record.seen ?? 0) > last) return { ...place.seenChange(last, status), inactive };
  return inactive === undefined ? undefined : { inactive };
}

/**
 * The option list after one event of the log. The engine checks only that an
 * event is an object, so an update or an entry of another shape is left out.
 */
function foldLogged(options: SessionConfigOption[], event: ChatEvent): SessionConfigOption[] {
  if (event.kind !== "update") return options;
  const update: unknown = event.update;
  if (!isRecord(update)) return options;
  if (update.sessionUpdate !== "config_option_update") return foldOptions(options, update);
  const list: unknown = update.configOptions;
  return Array.isArray(list) ? foldOptions(options, { ...update, configOptions: list.filter(isRecord) }) : options;
}

/** Keeps `asked` to the open requests of `fold`, the fold after `event`. */
function trackAsked(asked: Asked, fold: ChatFold, event: ChatEvent): void {
  if (event.kind === "permission" || event.kind === "question") asked.set(event.request, event.kind);
  for (const request of asked.keys()) {
    if (!fold.open.includes(request)) asked.delete(request);
  }
}

/** Opens the log of a chat and folds it in the same read. */
async function openFolded<K extends ChatKind>(
  context: Context<K>,
  tag: string,
  record: K["record"],
): Promise<Opened<K["log"]>> {
  let fold = CHAT_START;
  let stateSeq = 0;
  let course = COURSE_START;
  const asked: Asked = new Map();
  const answers: Answers = { answered: false, unanswered: [] };
  let options: SessionConfigOption[] = [];
  const log = await context.place.open({ project: tag, root: context.root }, record, (entry) => {
    const event = entry.event as ChatEvent;
    const next = foldChat(fold, event);
    if (movesStateSeq(fold, next, event)) stateSeq = entry.seq;
    course = courseAfter(course, fold, next, event);
    fold = next;
    trackAsked(asked, fold, event);
    trackAnswers(answers, event);
    options = foldLogged(options, event);
  });
  return { log, fold, stateSeq, course, asked, answers, options };
}

class Live<K extends ChatKind> implements LiveChatBase<K["chat"]> {
  removed = false;
  readonly hold: Hold;
  readonly #context: Context<K>;
  #tag: string;
  #record: K["record"];
  #log: K["log"];
  #fold: ChatFold;
  #stateSeq: number;
  #course: Course;
  #asked: Asked;
  #answers: Answers;
  #options: SessionConfigOption[];
  /** Set by a failed append that the engine did not refuse: its line can be on disk, which only a new open reads. */
  #stale = false;
  #writes: Promise<unknown> = Promise.resolve();

  constructor(context: Context<K>, tag: string, record: K["record"], opened: Opened<K["log"]>) {
    this.#context = context;
    this.#tag = tag;
    this.#record = record;
    this.#log = opened.log;
    this.#fold = opened.fold;
    this.#stateSeq = opened.stateSeq;
    this.#course = opened.course;
    this.#asked = opened.asked;
    this.#answers = opened.answers;
    this.#options = opened.options;
    this.hold = createHold({ holdMs: context.holdMs });
  }

  get tag(): string {
    return this.#tag;
  }

  get key(): string {
    return this.#context.place.key(this.#tag, this.#record);
  }

  get chat(): K["chat"] {
    return this.#context.place.view(this.#record, this.#log.last, this.#stateSeq, this.#fold.status);
  }

  get fold(): ChatFold {
    return this.#fold;
  }

  get diagnostics(): Diagnostic[] {
    return this.#log.diagnostics;
  }

  get answered(): boolean {
    return this.#answers.answered;
  }

  get unanswered(): readonly UnsentMessage[] {
    return this.#answers.unanswered;
  }

  get loggedValues(): Readonly<Record<string, string>> {
    return optionValues(this.#options);
  }

  append(event: ChatEvent): Promise<ChatEntry> {
    return this.#queued(() => this.appendInHeldTurns(event));
  }

  interrupt(): Promise<void> {
    return this.#queued(() => this.interruptInHeldTurns());
  }

  setSession(session: string): Promise<void> {
    return this.#update({ session });
  }

  setOptions(options: Record<string, string>): Promise<void> {
    return this.#update({ options });
  }

  setTitle(this: Live<ProjectKind>, title: string): Promise<void> {
    return this.#queued(async () => {
      this.#assertPresent();
      if (this.#record.named === true || title === this.#record.title) return;
      await this.#writeRecord({ title });
      this.#publish();
    });
  }

  rename(this: Live<ProjectKind>, title: string): Promise<void> {
    return this.#queued(async () => {
      this.#assertPresent();
      const changed = title !== this.#record.title;
      if (!changed && this.#record.named === true) return;
      await this.#writeRecord({ title, named: true });
      if (changed) this.#publish();
    });
  }

  setSeen(seq: number): Promise<void> {
    return this.#queued(async () => {
      this.#assertPresent();
      // The clamp needs the true last seq, which only a new open of a stale log reads.
      if (this.#stale) await this.#reopen();
      const seen = Math.min(seq, this.#log.last);
      if (seen <= (this.#record.seen ?? 0)) return;
      await this.#writeRecord(this.#context.place.seenChange(seen, this.#fold.status));
      this.#publish();
    });
  }

  setInactive(): Promise<void> {
    return this.#queued(async () => {
      this.#assertPresent();
      if (this.#stale) await this.#reopen();
      if (chatBusy(this.#fold)) {
        throw new DaemonError("turn-running", `${chatName(this)} has a working agent or a waiting request`);
      }
      const inactive = this.#log.last;
      if (chatInactive(this.#record.inactive, inactive)) return;
      await this.#writeRecord({ inactive });
      this.#publish();
    });
  }

  storeFiles(files: readonly IncomingFile[]): Promise<ChatFile[]> {
    return this.#queued(() => this.storeInHeldTurns(files));
  }

  inTurns<T>(work: (tag: string) => Promise<T>): Promise<T> {
    return this.#queued(() => {
      this.#assertPresent();
      return work(this.#tag);
    });
  }

  async written(): Promise<void> {
    await this.#writes;
  }

  async read(after: number, maxBytes?: number): Promise<ChatEntry[]> {
    this.#assertPresent();
    return (await this.#log.read(after, { maxBytes })) as ChatEntry[];
  }

  wait(): Promise<void> {
    return this.hold.wait();
  }

  /**
   * Writes one event; the caller holds the turns of the handle. The line is on
   * disk before the fold changes, so a failed write changes nothing. The mark
   * of a scheduled chat whose agent finishes is also on disk before the fold
   * changes, so no read finds "needs-you" without the mark.
   */
  async appendInHeldTurns(event: ChatEvent): Promise<ChatEntry> {
    this.#assertPresent();
    if (this.#stale) await this.#reopen();
    const lowered = loweredTo(this.#context.place, this.#record, this.#log.last, this.#fold.status);
    if (lowered !== undefined) await this.#writeRecord(lowered);
    const before = this.#shown();
    const next = foldChat(this.#fold, event);
    let entry;
    try {
      entry = await this.#log.append(event);
    } catch (error) {
      // A refusal of the engine leaves its log as it was.
      if (!(error instanceof TaskStoreError)) this.#stale = true;
      throw error;
    }
    const course = courseAfter(this.#course, this.#fold, next, event);
    if (
      this.#context.place.scheduled(this.#record)
      && !course.messaged
      && finishesWork(this.#fold, next, event, course.stopped)
    ) {
      await this.#markFinished(entry.seq);
    }
    this.#course = course;
    if (movesStateSeq(this.#fold, next, event)) this.#stateSeq = entry.seq;
    this.#fold = next;
    trackAsked(this.#asked, next, event);
    trackAnswers(this.#answers, event);
    this.#options = foldLogged(this.#options, event);
    this.#announce(before);
    this.hold.notify();
    return entry as ChatEntry;
  }

  /** A failed write gives only a line on the error output: the entry of `seq` is already in the log. */
  async #markFinished(seq: number): Promise<void> {
    try {
      await this.#writeRecord({ inactive: seq });
    } catch (error) {
      this.#context.stderr.write(chatFault(this, error));
    }
  }

  /** As `storeFiles`; the caller holds the turns of the handle. */
  async storeInHeldTurns(files: readonly IncomingFile[]): Promise<ChatFile[]> {
    this.#assertPresent();
    const options = { project: this.#tag, root: this.#context.root };
    const task = this.#context.place.task(this.#record);
    const stored: ChatFile[] = [];
    for (const { name, bytes, kind } of files) {
      const written = await writeAttachment(options, task, this.#record.chat, { name, bytes });
      stored.push({ ...kind, id: written.id, name: written.name, size: bytes.length });
    }
    return stored;
  }

  /** As `interrupt`; the caller holds the turns of the handle. */
  async interruptInHeldTurns(): Promise<void> {
    if (this.#stale) await this.#reopen();
    if (!chatBusy(this.#fold)) return;
    for (const [request, kind] of [...this.#asked]) {
      await this.appendInHeldTurns(resolution(kind, request, CANCELLED[kind]));
    }
    await this.appendInHeldTurns({ kind: "interrupted" });
  }

  /**
   * After a failed first append, in the same turns: opens the log again, which
   * publishes the status it finds, and gives whether the line reached the log.
   */
  async reopenAfterFailedAppend(): Promise<boolean> {
    if (!this.#stale) return false;
    try {
      await this.#reopen();
    } catch {
      return false;
    }
    return this.#log.last > 0;
  }

  /** Points the handle at the same chat under a new tag of its project. */
  relocate(tag: string): void {
    this.#log.relocate(tag);
    this.#tag = tag;
    this.#record = this.#context.place.relocated(this.#record, this.#log);
  }

  #update(change: ChatChange): Promise<void> {
    return this.#queued(async () => {
      this.#assertPresent();
      await this.#writeRecord(change);
    });
  }

  async #writeRecord(change: K["change"]): Promise<void> {
    const { place, root } = this.#context;
    this.#record = await place.write({ project: this.#tag, root }, this.#record, change);
  }

  /**
   * Chained, so a write asks for its turns only after the write before it ended.
   * The queue alone does not keep call order once a rename makes a waiting write
   * ask for its turns again.
   */
  #queued<T>(work: () => Promise<T>): Promise<T> {
    const run = this.#writes.then(() => this.#inPlaceTurns(work));
    this.#writes = run.catch(() => undefined);
    return run;
  }

  /**
   * Runs `work` in the turns of the place the handle stands for. A wait behind
   * a rename ends with the turns of the old tag, so the turns are then taken
   * again for the new one.
   */
  async #inPlaceTurns<T>(work: () => Promise<T>): Promise<T> {
    for (;;) {
      const tag = this.#tag;
      const done = await this.#context.writes.runAll(this.#context.place.turns(tag, this.#record), async () =>
        tag === this.#tag ? { value: await this.#forgetIfGone(work) } : undefined);
      if (done !== undefined) return done.value;
    }
  }

  async #forgetIfGone<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof TaskStoreError && GONE.has(error.code)) this.#context.forget(this);
      throw error;
    }
  }

  /**
   * A new open reads what a failed append left on disk, and publishes the feed
   * event of the chat when it finds `stateSeq` or `chatBusy` changed.
   */
  async #reopen(): Promise<void> {
    const before = this.#shown();
    const last = this.#log.last;
    const opened = await openFolded(this.#context, this.#tag, this.#record);
    this.#log = opened.log;
    this.#fold = opened.fold;
    this.#stateSeq = opened.stateSeq;
    this.#course = opened.course;
    this.#asked = opened.asked;
    this.#answers = opened.answers;
    this.#options = opened.options;
    this.#stale = false;
    this.#announce(before);
    if (this.#log.last !== last) this.hold.notify();
  }

  #shown(): Shown {
    return { stateSeq: this.#stateSeq, busy: chatBusy(this.#fold) };
  }

  /**
   * Publishes the feed event of the chat when `stateSeq` or `chatBusy` is not
   * as in `before`. A log can become shorter, so a lower `stateSeq` counts.
   * `chatBusy` can change while the state stays, for example at the end of a
   * turn with an open request.
   */
  #announce(before: Shown): void {
    const now = this.#shown();
    if (now.stateSeq !== before.stateSeq || now.busy !== before.busy) this.#publish();
  }

  #publish(): void {
    this.#context.publish?.(this.#context.place.event(this.#tag, this.#record, this.#fold.status));
  }

  #assertPresent(): void {
    if (this.removed) throw new TaskStoreError("chat-not-found", "this chat is no longer here");
  }
}

export function createChatRegistry(options: {
  root?: string;
  host: ProjectHost;
  writes: WriteQueue;
  /**
   * Receives the `chat` event of a task chat or the `project-chat` event of a
   * project chat at its create, at each change of its status, at each new
   * permission request or question, at each change of `chatBusy` of its fold,
   * when its `seen` moves forward, or when its `inactive` or project chat title changes.
   */
  publish?: Publish;
  holdMs?: number;
  /** Where a fault of the recovery of a chat, or of the mark of a finished scheduled chat, is reported. */
  stderr?: { write(text: string): unknown };
}): ChatRegistry {
  const { root, host, writes, publish } = options;
  const holdMs = options.holdMs ?? HOLD_MS;
  const stderr = options.stderr ?? process.stderr;
  let closed = false;

  function loadedOf<K extends ChatKind>(place: Place<K>): Loaded<K> {
    const handles = new Map<string, Live<K>>();
    const forget = (live: Live<K>): void => {
      live.removed = true;
      live.hold.close();
      if (handles.get(live.key) === live) handles.delete(live.key);
    };
    return { context: { root, holdMs, writes, publish, stderr, place, forget }, handles };
  }

  const tasks = loadedOf(TASK_PLACE);
  const projects = loadedOf(PROJECT_PLACE);

  /** Puts a handle in its map. A handle it takes the place of stands for a chat that is gone. */
  function keep<K extends ChatKind>({ context, handles }: Loaded<K>, live: Live<K>): void {
    const replaced = handles.get(live.key);
    if (replaced !== undefined) context.forget(replaced);
    if (closed) live.hold.close();
    handles.set(live.key, live);
  }

  async function load<K extends ChatKind>(loaded: Loaded<K>, tag: string, record: K["record"]): Promise<Live<K>> {
    const { context, handles } = loaded;
    const present = handles.get(context.place.key(tag, record));
    if (present !== undefined) return present;
    const live = new Live(context, tag, record, await openFolded(context, tag, record));
    await recover(live);
    keep(loaded, live);
    return live;
  }

  /** The handle of a chat just created, with its first message; the caller holds the turns of the chat. */
  async function created<K extends ChatKind>(
    loaded: Loaded<K>,
    tag: string,
    record: K["record"],
    { text, client, files }: IncomingMessage,
  ): Promise<Live<K>> {
    const live = new Live(loaded.context, tag, record, await openFolded(loaded.context, tag, record));
    const stored = files === undefined ? undefined : await live.storeInHeldTurns(files);
    try {
      await live.appendInHeldTurns(userEvent({ text, client, files: stored }));
    } catch (error) {
      if (!await live.reopenAfterFailedAppend()) throw error;
    }
    keep(loaded, live);
    return live;
  }

  /**
   * A chat loaded from disk has no agent process in this daemon: the runner
   * runs only the chats it created or got from here. So a turn, a job or a
   * request that its log leaves open ended with an earlier daemon.
   */
  async function recover<K extends ChatKind>(live: Live<K>): Promise<void> {
    try {
      await live.interruptInHeldTurns();
    } catch (error) {
      stderr.write(chatFault(live, error));
    }
  }

  function relocateAll<K extends ChatKind>(loaded: Loaded<K>, from: string, to: string): void {
    for (const [key, live] of [...loaded.handles]) {
      if (live.tag !== from) continue;
      loaded.handles.delete(key);
      live.relocate(to);
      keep(loaded, live);
      // A wait under the old tag reads again, and finds no project of that tag.
      live.hold.notify();
    }
  }

  function forgetWhere<K extends ChatKind>({ context, handles }: Loaded<K>, test: (live: Live<K>) => boolean): void {
    for (const live of [...handles.values()]) {
      if (test(live)) context.forget(live);
    }
  }

  return {
    async create(tag, task, input, message) {
      await host.open(tag);
      return writes.runAll(turnsOf(tag, task), async () =>
        created(tasks, tag, await createChat({ project: tag, root }, task, input), message));
    },

    async get(tag, task, chat) {
      await host.open(tag);
      // A malformed chat number gives chat-not-found also for a missing task; the engine checks the task first.
      assertChatNumber(chat);
      const key = chatKey(tag, task, chat);
      return tasks.handles.get(key)
        ?? writes.runAll(turnsOf(tag, task), async () =>
          tasks.handles.get(key) ?? load(tasks, tag, await readChat({ project: tag, root }, task, chat)));
    },

    async list(tag, task) {
      await host.open(tag);
      return writes.runAll(turnsOf(tag, task), async () => {
        const listed = await listChats({ project: tag, root }, task);
        const chats: LiveChat[] = [];
        const diagnostics = [...listed.diagnostics];
        for (const record of listed.chats) {
          try {
            const live = await load(tasks, tag, record);
            chats.push(live);
            diagnostics.push(...live.diagnostics);
          } catch (error) {
            diagnostics.push(chatFinding(error, chatPath({ project: tag, root }, record.task, record.chat)));
          }
        }
        return { chats, diagnostics };
      });
    },

    async createProjectChat(tag, input, message) {
      await host.open(tag);
      return writes.runAll([tag], async () =>
        created(projects, tag, await createProjectChatRecord({ project: tag, root }, input), message));
    },

    async getProjectChat(tag, chat) {
      await host.open(tag);
      assertChatNumber(chat);
      const key = projectChatKey(tag, chat);
      return projects.handles.get(key)
        ?? writes.runAll([tag], async () =>
          projects.handles.get(key) ?? load(projects, tag, await readProjectChat({ project: tag, root }, chat)));
    },

    loadedProjectChat(tag, chat) {
      return projects.handles.get(projectChatKey(tag, chat));
    },

    projectRenamed(from, to) {
      relocateAll(tasks, from, to);
      relocateAll(projects, from, to);
    },

    projectRemoved(tag) {
      forgetWhere(tasks, (live) => live.tag === tag);
      forgetWhere(projects, (live) => live.tag === tag);
    },

    taskRemoved(tag, task) {
      forgetWhere(tasks, (live) => live.tag === tag && live.chat.task === task);
    },

    close() {
      closed = true;
      for (const live of [...tasks.handles.values(), ...projects.handles.values()]) live.hold.close();
    },
  };
}
