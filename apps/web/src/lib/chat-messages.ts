import type { AppendMessage, ThreadMessageLike, ToolCallMessagePartStatus } from "@assistant-ui/react";
import {
  agentActive,
  isChatAgent,
  ProtocolError,
  turnRuns,
  type AnyChatListItem,
  type ChatAgent,
  type ChatLimit,
  type ChatOutside,
  type ChatState,
  type ChatStatus,
} from "@tasma/protocol";
import { diffLines } from "diff";
import { attachmentPath } from "../api/attachments";
import type { ChatPlace } from "../api/queries";
import type { ChatActivity } from "./chat-activity";
import type { ChatRequest } from "./chat-approval";
import { resetTime } from "./chat-time";
import type {
  ChatAgentMessage,
  ChatMessage,
  ChatNotice,
  ChatOption,
  ChatPart,
  ChatQuestion,
  ChatTool,
  ChatToolContent,
  ChatView,
} from "./chat-fold";
import { pathIn } from "./path-in";

/** What a tool part carries to the views of the panel. */
export type ChatToolArtifact = { tool: ChatTool; folder: string };

/** What a notice part carries to the views of the panel: the agent is the agent of the chat. */
export type ChatNoticeData = { notice: ChatNotice; agent: ChatAgent };

export type ChatDiffLine = { kind: "context" | "added" | "removed"; text: string };

export type ChatDiffSource = Omit<Extract<ChatToolContent, { type: "diff" }>, "type">;

export type ChatDiffLines = { lines: readonly ChatDiffLine[]; additions: number; deletions: number };

export type ChatDiff = { filename: string; lines: ChatDiffLine[]; additions: number; deletions: number };

/** A terminal as the kit `TerminalBlock` shows it, or the output of a tool that ended with no exit code. */
export type ChatTerminalView
  = | { kind: "block"; command: string; lines: string[]; done: boolean; exitCode?: number }
    | { kind: "result"; output: unknown };

type MessageStatus = NonNullable<ThreadMessageLike["status"]>;

type ThreadPart = Exclude<ThreadMessageLike["content"], string>[number];

/** The `metadata.custom` of an agent message in the thread. */
export type ThreadMessageCustom = {
  /** The agent text resolves a relative file link against it. */
  folder: string;
  /** The tag of the project of the chat. */
  tag: string;
  /** Only while the message runs. */
  activity?: ChatActivity;
};

/** A file of a user message in the thread. */
export type MessageFile = {
  name: string;
  kind: "image" | "text";
  /** The size in bytes. */
  size: number;
  /**
   * `path`: the route of the stored file, `undefined` when no route can name it.
   * `file`: a file that is not stored yet.
   */
  source: { path: string | undefined } | { file: File };
};

/** The `metadata.custom` of a user message with files in the thread. */
type UserMessageCustom = { files: readonly MessageFile[] };

/** The longest tool title or reason that an announcement keeps whole. */
const SPOKEN_LIMIT = 120;

/** jsdiff takes time quadratic in the edit distance: 500 lines keep one diff under about 40 ms. */
const DIFF_EDIT_LIMIT = 500;

/** The unchanged lines that a diff shows on each side of a change. */
const DIFF_CONTEXT = 3;

/** The lines that a diff shows of one run of removed or added lines. */
const DIFF_CHANGE_LIMIT = 100;

/** The rows of a diff, marks included. The kit draws each row, and fades it in after the row before it. */
const DIFF_ROW_LIMIT = 300;

/** The kit `TerminalBlock` draws every line of a running terminal, and parses each line on each render. */
const TERMINAL_LINE_LIMIT = 200;

const TERMINAL_LINE_WIDTH = 1_000;

/** The end of an output that holds every line a terminal shows, so a render reads no more of a long output. */
const TERMINAL_WINDOW = TERMINAL_LINE_LIMIT * (TERMINAL_LINE_WIDTH + 2);

const EARLIER_OUTPUT = "⋯ The start of the output is not shown.";

const AGENT_NAMES: Record<ChatAgent, string> = { claude: "Claude", codex: "Codex" };

const OUTSIDE_NAMES: Record<ChatOutside, string> = { vscode: "VS Code", terminal: "terminal" };

/** The status of a part or a message that waits for an answer. */
export const REQUIRES_ACTION = { type: "requires-action", reason: "tool-calls" } as const;

const ENDING_NOTICES: readonly ChatNotice["kind"][] = ["stopped", "failed", "interrupted", "continued-outside"];

export function chatAgentName(agent: ChatAgent): string {
  return AGENT_NAMES[agent];
}

/** The line of a chat under its title. */
export function chatLine(item: AnyChatListItem): string {
  const agent = chatAgentName(item.agent);

  return "task" in item ? [agent, item.step, `Chat ${String(item.chat)}`].join(" · ") : agent;
}

/** The engine does not check the agent of a step, so a name that Tasma does not know shows as written. */
export function stepAgentName(name: string): string {
  return isChatAgent(name) ? chatAgentName(name) : name;
}

export function chatOutsideName(where: ChatOutside): string {
  return OUTSIDE_NAMES[where];
}

/** The limit of a status that a usage limit stopped. */
export function chatLimit(status: ChatStatus): ChatLimit | undefined {
  return status.state === "needs-you" || status.state === "failed" ? status.limit : undefined;
}

/** The state of a mark, or "limit" for a mark of a usage limit. A change of the key is a change of the mark. */
export type ChatChangeKey = ChatState | "limit";

export function chatChangeKey(status: ChatStatus): ChatChangeKey {
  return chatLimit(status) === undefined ? status.state : "limit";
}

export type ChatInState = { chat: number; state: ChatChangeKey };

export const CHAT_WORKING_TEXT = "Agent works";

/** `now` changes only the text of a limit. */
export function chatStateText(status: ChatStatus, now: number): string {
  const limit = chatLimit(status);
  if (limit !== undefined) {
    return limitText(limit, now);
  }
  switch (status.state) {
    case "working":
      return CHAT_WORKING_TEXT;
    case "needs-you":
      return "Needs you";
    case "failed":
      return "Failed";
    case "continued-outside":
      return `Continued in ${chatOutsideName(status.where)}`;
  }
}

function limitText({ resetsAt }: ChatLimit, now: number): string {
  if (resetsAt === undefined) {
    return "Limit reached";
  }
  return Date.parse(resetsAt) > now ? `Limit until ${resetTime(resetsAt, now)}` : "Limit ended";
}

const MISSING_CODES: ReadonlySet<string> = new Set(["chat-not-found", "task-not-found", "project-not-found"]);

/** A refusal that says the chat, its task or its project does not exist. */
export function isChatMissing(error: Error | null): boolean {
  return error instanceof ProtocolError && MISSING_CODES.has(error.failure.code);
}

export function chatToolName(tool: ChatTool): string {
  return tool.title === "" ? tool.kind : tool.title;
}

export function chatToolWaits(tool: ChatTool): boolean {
  return tool.permission?.state === "open" || tool.question?.state === "open";
}

/** The status of the tool itself, which a message that still runs does not give to a tool that ended. */
export function chatToolStatus(tool: ChatTool): ToolCallMessagePartStatus {
  if (chatToolWaits(tool)) {
    return REQUIRES_ACTION;
  }
  if (tool.stopped) {
    return { type: "incomplete", reason: "cancelled" };
  }
  switch (tool.status) {
    case "failed":
      return { type: "incomplete", reason: "error" };
    case "completed":
      return { type: "complete" };
    default:
      return { type: "running" };
  }
}

export function messageText(message: AppendMessage): string {
  return message.content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
}

/** Each attachment of a message from the composer carries its file. */
export function messageFiles(message: AppendMessage): File[] {
  return (message.attachments ?? []).map(({ file }) => file!);
}

/** The content and the files of a user message. */
function userMessageBody(text: string, files: readonly MessageFile[]): Pick<ThreadMessageLike, "content" | "metadata"> {
  return {
    // An empty content leaves the bubble empty, and the kit hides an empty bubble.
    content: text === "" ? [] : [{ type: "text", text }],
    ...(files.length === 0 ? {} : { metadata: { custom: { files } satisfies UserMessageCustom } }),
  };
}

export function chatThreadMessage(
  message: ChatMessage,
  folder: string,
  agent: ChatAgent,
  place: ChatPlace,
): ThreadMessageLike {
  const createdAt = new Date(message.at);

  if (message.role === "user") {
    const files = (message.files ?? []).map((file): MessageFile => (
      { name: file.name, kind: file.kind, size: file.size, source: { path: attachmentPath(place, file) } }
    ));
    return { role: "user", id: message.id, createdAt, ...userMessageBody(message.text, files) };
  }

  return {
    role: "assistant",
    id: message.id,
    createdAt,
    content: message.parts.map((part) => threadPart(part, folder, agent)),
    status: messageStatus(message),
    metadata: {
      custom: {
        folder,
        tag: place.tag,
        ...(message.running ? { activity: chatActivity(message) } : {}),
      } satisfies ThreadMessageCustom,
    },
  };
}

/** A user message that is not in the log yet, with files that are not stored yet. */
export function pendingUserMessage(id: string, text: string, files: readonly File[]): ThreadMessageLike {
  const threadFiles = files.map((file): MessageFile => ({
    name: file.name,
    kind: file.type.startsWith("image/") ? "image" : "text",
    size: file.size,
    source: { file },
  }));
  return { id, role: "user", ...userMessageBody(text, threadFiles) };
}

/** The files that `chatThreadMessage` gives a user message, from its `metadata.custom`. */
export function messageFilesOf(custom: Readonly<Record<string, unknown>>): readonly MessageFile[] {
  return (custom as Partial<UserMessageCustom>).files ?? [];
}

/** The activity that `chatThreadMessage` gives a running agent message, from its `metadata.custom`. */
export function chatMessageActivity(custom: Readonly<Record<string, unknown>>): ChatActivity | undefined {
  return (custom as Partial<ThreadMessageCustom>).activity;
}

export function chatActivity({ parts, lastAt }: ChatAgentMessage): ChatActivity {
  const running = parts.flatMap((part) => (
    part.type === "tool" && chatToolStatus(part.tool).type === "running" ? [part.tool] : []
  ));
  const newest = running.at(-1);
  const tools = newest && { count: running.length, title: chatToolName(newest), startedAt: newest.startedAt };

  return {
    tools,
    lastAt,
    reasoning: parts.at(-1)?.type === "reasoning",
  };
}

function threadPart(part: ChatPart, folder: string, agent: ChatAgent): ThreadPart {
  switch (part.type) {
    case "text":
    case "reasoning":
      return { type: part.type, text: part.text };
    case "plan":
      return { type: "data-plan", data: part.entries };
    case "notice":
      return { type: "data-notice", data: { notice: part.notice, agent } satisfies ChatNoticeData };
    case "question":
      return { type: "data-question", data: part.question };
    case "tool":
      return toolPart(part.tool, folder);
  }
}

function toolPart(tool: ChatTool, folder: string): ThreadPart {
  const { input } = tool;
  const result = chatToolResult(tool);
  const artifact: ChatToolArtifact = { tool, folder };

  return {
    type: "tool-call",
    toolCallId: tool.id,
    toolName: chatToolName(tool),
    args: isObject(input) ? (input as Extract<ThreadPart, { type: "tool-call" }>["args"]) : {},
    argsText: chatToolArgsText(tool),
    ...(result === undefined ? {} : { result }),
    isError: tool.status === "failed",
    artifact,
  };
}

export function chatToolArgsText(tool: ChatTool): string {
  return tool.input === undefined ? "" : JSON.stringify(tool.input, null, 2);
}

/** The text of a tool that ended, or nothing while it runs. */
export function chatToolResult(tool: ChatTool): string | undefined {
  return tool.status === "completed" || tool.status === "failed" ? endedToolText(tool) : undefined;
}

/**
 * Codex gives an MCP tool its result or its error in the output, and a
 * command with no output only its exit code.
 */
function endedToolText(tool: ChatTool): string {
  const texts = tool.content.flatMap((item) => (item.type === "text" ? [item.text] : []));
  if (texts.length > 0) {
    return texts.join("\n\n");
  }
  const { output } = tool;
  if (output === undefined) {
    return "";
  }
  if (typeof output === "string") {
    return output;
  }
  if (isObject(output)) {
    const { error, result } = output;
    if (isObject(error) && typeof error.message === "string") {
      return error.message;
    }
    const content = isObject(result) && Array.isArray(result.content) ? (result.content as unknown[]) : [];
    const mcpTexts = content.flatMap((item) => (isObject(item) && item.type === "text" && typeof item.text === "string" ? [item.text] : []));
    if (mcpTexts.length > 0) {
      return mcpTexts.join("\n\n");
    }
    if (Object.keys(output).length === 1 && "exit_code" in output) {
      return "";
    }
  }
  return JSON.stringify(output, null, 2);
}

function partWaits(part: ChatPart): boolean {
  if (part.type === "question") {
    return part.question.state === "open";
  }
  return part.type === "tool" && chatToolWaits(part.tool);
}

function messageStatus(message: ChatAgentMessage): MessageStatus {
  if (message.running) {
    return message.parts.some(partWaits) ? REQUIRES_ACTION : { type: "running" };
  }

  const notice = endingNotice(message.parts);
  switch (notice?.kind) {
    case "stopped":
      return { type: "incomplete", reason: stopReason(notice.stopReason) };
    case "failed":
    case "interrupted":
    case "continued-outside":
      return { type: "incomplete", reason: "cancelled" };
    default:
      return { type: "complete", reason: "stop" };
  }
}

function stopReason(reason: string): Extract<MessageStatus, { type: "incomplete" }>["reason"] {
  switch (reason) {
    case "cancelled":
      return "cancelled";
    case "max_tokens":
      return "length";
    case "refusal":
      return "content-filter";
    default:
      return "other";
  }
}

function endingNotice(parts: readonly ChatPart[]): ChatNotice | undefined {
  return findNotice(parts, (notice) => ENDING_NOTICES.includes(notice.kind));
}

function findNotice(parts: readonly ChatPart[], select: (notice: ChatNotice) => boolean): ChatNotice | undefined {
  const found = parts.findLast((part) => part.type === "notice" && select(part.notice));
  return found?.type === "notice" ? found.notice : undefined;
}

/** `agent` is the agent of the chat. */
export function chatNoticeText(notice: ChatNotice, agent: ChatAgent): string {
  return noticeText(notice, agent, (text) => text);
}

function noticeText(notice: ChatNotice, agent: ChatAgent, shorten: (text: string) => string): string {
  switch (notice.kind) {
    case "failed":
      return `The chat failed: ${shorten(notice.reason)}`;
    case "stopped":
      return stoppedText(notice.stopReason, shorten);
    case "interrupted":
      return "The turn was interrupted.";
    case "resumed":
      return "Continued in Tasma.";
    case "continued-outside":
      return `Continued in ${chatOutsideName(notice.where)}.`;
    case "agent-fallback":
      // Some reasons end with a period and some do not, so the reason goes last, as written.
      return `This chat runs in ${chatAgentName(agent)}, not in ${stepAgentName(notice.wanted)}, the agent of its step: ${shorten(notice.reason)}`;
  }
}

function stoppedText(reason: string, shorten: (text: string) => string): string {
  switch (reason) {
    case "cancelled":
      return "The turn was cancelled.";
    case "max_tokens":
      return "The agent stopped: the answer was too long.";
    case "max_turn_requests":
      return "The agent stopped: the turn made too many requests.";
    case "refusal":
      return "The agent refused to continue.";
    default:
      return `The turn stopped: ${shorten(reason)}.`;
  }
}

/** The text cut to `limit` characters, the last of them an ellipsis. */
export function spoken(text: string, limit = SPOKEN_LIMIT): string {
  const characters = [...text];
  return characters.length > limit ? `${characters.slice(0, limit - 1).join("")}…` : text;
}

/**
 * A picker of the composer: its name, the word that follows the value on its
 * trigger, and the letter of its shortcut with Command and Shift.
 */
export type Picker = { name: string; word?: string; key?: string };

const PICKERS = {
  mode: { name: "Mode", word: "mode", key: "M" },
  model: { name: "Model", key: "I" },
  thought_level: { name: "Effort", word: "effort", key: "E" },
} as const satisfies Readonly<Record<string, Picker>>;

export type PickerCategory = keyof typeof PICKERS;

/** An option of the picker line. */
export type PickerOption = ChatOption & { category: PickerCategory };

export const PROJECT_PICKER: Picker = { name: "Project" };

export const AGENT_PICKER: Picker = { name: "Agent" };

export const SELECT_PROJECT = "Select a project";

const PICKER_CATEGORIES: readonly PickerCategory[] = ["mode", "model", "thought_level"];

/** The options of the picker line: the first of each category, in the order mode, model, effort. */
export function chatPickerOptions(view: Pick<ChatView, "options">): PickerOption[] {
  return PICKER_CATEGORIES.flatMap((category) =>
    view.options.find((option): option is PickerOption => option.category === category) ?? []);
}

export function chatPicker(category: PickerCategory): Picker {
  return PICKERS[category];
}

/** The value, then the word of the picker, unless the value already ends with that word. */
export function pickerText({ word }: Picker, value: string): string {
  return word === undefined || value.toLowerCase().endsWith(word) ? value : `${value} ${word}`;
}

/** The accessible name of a trigger that shows `text`: a text with the word of the picker names it alone. */
export function pickerLabel({ name, word }: Picker, text: string): string {
  return word === undefined ? `${name}: ${text}` : text;
}

/** The text of the project trigger of New chat: the name and the tag, or the tag of a project with no name. */
function projectPickerText({ name, tag }: { name?: string | undefined; tag: string }): string {
  return name === undefined ? tag : `${name} ${tag}`;
}

export function projectPickerLabel(project: { name?: string | undefined; tag: string } | undefined): string {
  return project === undefined ? SELECT_PROJECT : pickerLabel(PROJECT_PICKER, projectPickerText(project));
}

/** The name of a value of the option, or its id when the option does not offer it. */
export function chatOptionValueName(option: ChatOption, value: string): string {
  return option.values.find((one) => one.value === value)?.name ?? value;
}

export function chatOptionWords(option: PickerOption, value: string): string {
  return `${chatPicker(option.category).name}: ${chatOptionValueName(option, value)}`;
}

/** What a screen reader hears about a picker that left the line. */
export function pickerGoneWords(name: string): string {
  return `${name} is not offered anymore.`;
}

/**
 * What a screen reader hears about the change from `before` to `after`, in the
 * order it hears it. `announceOptions` false leaves out a change of the
 * options of the picker line, which a pick period of this window announces at
 * its end.
 */
export function chatAnnouncements(
  before: ChatView,
  after: ChatView,
  agent: ChatAgent,
  announceOptions = true,
): string[] {
  if (before === after) {
    return [];
  }

  const name = chatAgentName(agent);
  const words = after.fold.open
    .filter((request) => !before.fold.open.includes(request))
    .flatMap((request) => requestWords(after.messages, request, name));
  // The agent gets a message only after the answer to a request that was open when the message came.
  const waiting = after.messages
    .flatMap((message) => (message.role === "user" && message.seq > before.seq ? (message.openRequests ?? []) : []))
    .find((request) => after.fold.open.includes(request));
  if (waiting !== undefined) {
    words.push(`${name} reads the message after you answer the ${isQuestion(after.messages, waiting) ? "question" : "request"}`);
  }
  const was = before.fold.status.state;
  const status = after.fold.status;
  const limited = chatLimit(status) !== undefined && chatLimit(before.fold.status) === undefined;
  const failed = status.state === "failed" && was !== "failed" && !limited
    ? findNotice(agentParts(after.messages), (notice) => notice.kind === "failed")
    : undefined;

  if (limited) {
    words.push(`${name} stopped on a usage limit`);
  }
  if (failed !== undefined) {
    words.push(noticeText(failed, agent, spoken));
  }
  if (status.state === "continued-outside" && was !== "continued-outside") {
    words.push(`The chat continued in ${chatOutsideName(status.where)}`);
  }
  const notices = addedTurnNotices(before, after);
  words.push(...notices.map((notice) => noticeText(notice, agent, spoken)));
  if (!before.fold.ownTurn && after.fold.ownTurn) {
    words.push(`${name} continues by itself`);
  }
  if (turnRuns(before.fold) && !turnRuns(after.fold) && after.fold.open.length === 0) {
    if (after.fold.subagents.length > 0 && !notices.some(isStop)) {
      words.push(`${name} waits for its agents`);
    } else if (after.fold.job) {
      words.push(`${name} waits for a background job`);
    }
  }
  // The stop of a turn was announced at its end, and its subagents end later.
  const stoppedBefore = before.fold.subagents.length > 0 && endsWithStop(before.messages);
  const finished = agentActive(before.fold) && !agentActive(after.fold) && status.state === "needs-you";
  if (finished && notices.length === 0 && !limited && !stoppedBefore) {
    words.push(`${name} finished the turn`);
  }
  if (announceOptions) {
    const optionsBefore = chatPickerOptions(before);
    for (const option of chatPickerOptions(after)) {
      const old = optionsBefore.find((one) => one.category === option.category);
      if (old !== undefined && old.current !== option.current) {
        words.push(chatOptionWords(option, option.current));
      }
    }
  }

  return words;
}

function isStop(notice: ChatNotice): boolean {
  return notice.kind === "stopped" && notice.stopReason === "cancelled";
}

/** Whether the notice of a stop is the last thing in the chat. */
function endsWithStop(messages: readonly ChatMessage[]): boolean {
  const last = messages.at(-1);
  const part = last?.role === "assistant" ? last.parts.at(-1) : undefined;
  return part?.type === "notice" && isStop(part.notice);
}

function agentParts(messages: readonly ChatMessage[]): ChatPart[] {
  return messages.flatMap((message) => (message.role === "assistant" ? message.parts : []));
}

function requestWords(messages: readonly ChatMessage[], request: string, name: string): string[] {
  for (const part of agentParts(messages)) {
    if (part.type === "tool" && part.tool.permission?.request === request) {
      return [`${name} asks for permission: ${spoken(chatToolName(part.tool))}`];
    }
    if (partQuestion(part)?.request === request) {
      return [`${name} asks a question`];
    }
  }
  return [];
}

function partQuestion(part: ChatPart): { request: string } | undefined {
  return part.type === "question" ? part.question : part.type === "tool" ? part.tool.question : undefined;
}

function isQuestion(messages: readonly ChatMessage[], request: string): boolean {
  return agentParts(messages).some((part) => partQuestion(part)?.request === request);
}

function noticesOf(messages: readonly ChatMessage[]): ChatNotice[] {
  return agentParts(messages).flatMap((part) => (part.type === "notice" ? [part.notice] : []));
}

/**
 * The stopped and interrupted notices that the change added. Compared by
 * identity, because two `cancelled` notices have the same text. A change that
 * keeps the fold adds no notice, so an update reads no parts.
 */
function addedTurnNotices(before: ChatView, after: ChatView): ChatNotice[] {
  if (before.fold === after.fold) {
    return [];
  }
  const known = new Set(noticesOf(before.messages));
  return noticesOf(after.messages).filter((notice) => (notice.kind === "stopped" || notice.kind === "interrupted") && !known.has(notice));
}

/** The fold keeps the identity of a diff that did not change, so a new chat event compares only new diffs. */
const DIFF_LINES = new WeakMap<ChatDiffSource, ChatDiffLines>();

/**
 * Every line of a diff, with no marks. A change above `DIFF_EDIT_LIMIT` lines
 * gives the whole old text as removed and the whole new text as added.
 */
export function chatDiffLines(diff: ChatDiffSource): ChatDiffLines {
  const known = DIFF_LINES.get(diff);
  if (known !== undefined) {
    return known;
  }

  const oldText = diff.oldText ?? "";
  const changes = diffLines(oldText, diff.newText, { maxEditLength: DIFF_EDIT_LIMIT }) ?? [
    { removed: true, added: false, value: oldText },
    { removed: false, added: true, value: diff.newText },
  ];
  const lines = changes.flatMap((change) => {
    const kind = change.added ? "added" : change.removed ? "removed" : "context";
    return lineTexts(change.value).map((text): ChatDiffLine => ({ kind, text }));
  });

  const result: ChatDiffLines = {
    lines,
    additions: lines.filter((line) => line.kind === "added").length,
    deletions: lines.filter((line) => line.kind === "removed").length,
  };
  DIFF_LINES.set(diff, result);
  return result;
}

/**
 * The rows of a diff, with the path inside the chat folder as the file name
 * when the file is in the folder. A mark row stands for the lines that the
 * diff leaves out: the unchanged lines away from a change, the end of a long
 * run of changes, and the lines after the last row.
 */
export function chatDiff(diff: ChatDiffSource, folder: string): ChatDiff {
  const { lines, additions, deletions } = chatDiffLines(diff);

  return { filename: pathIn(diff.path, folder), lines: diffRows(lines), additions, deletions };
}

/** A row of a diff, and the count of the lines of the diff that it stands for. */
type DiffRow = { line: ChatDiffLine; count: number };

function diffRows(lines: readonly ChatDiffLine[]): ChatDiffLine[] {
  const rows: DiffRow[] = [];
  for (let start = 0; start < lines.length;) {
    const { kind } = lines[start]!;
    let end = start + 1;
    while (end < lines.length && lines[end]!.kind === kind) {
      end += 1;
    }
    const run = lines.slice(start, end);
    rows.push(...(kind === "context"
      ? foldRun(run, start === 0 ? 0 : DIFF_CONTEXT, end === lines.length ? 0 : DIFF_CONTEXT, "unchanged lines")
      : foldRun(run, DIFF_CHANGE_LIMIT, 0, `more ${kind} lines`)));
    start = end;
  }

  if (rows.length <= DIFF_ROW_LIMIT) {
    return rows.map(({ line }) => line);
  }
  const shown = rows.slice(0, DIFF_ROW_LIMIT - 1);
  const rest = lines.length - shown.reduce((sum, { count }) => sum + count, 0);
  return [...shown.map(({ line }) => line), { kind: "context", text: `⋯ ${String(rest)} more lines` }];
}

/** The first `head` and the last `tail` lines of a run, and a mark for 2 or more lines between them. */
function foldRun(run: readonly ChatDiffLine[], head: number, tail: number, words: string): DiffRow[] {
  const hidden = run.length - head - tail;
  const rows = (part: readonly ChatDiffLine[]): DiffRow[] => part.map((line) => ({ line, count: 1 }));

  if (hidden < 2) {
    return rows(run);
  }
  return [
    ...rows(run.slice(0, head)),
    { line: { kind: run[0]!.kind, text: `⋯ ${String(hidden)} ${words}` }, count: hidden },
    ...rows(run.slice(run.length - tail)),
  ];
}

/** The lines of a text, with no empty line after a final line end. */
function lineTexts(text: string): string[] {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") {
    lines.pop();
  }
  return lines;
}

/**
 * The kit `TerminalBlock` shows a missing exit code as "exit 0", so a tool that
 * ended with no exit code shows its output as a result.
 */
export function chatTerminalView(tool: ChatTool, terminal: string): ChatTerminalView {
  const { output, exitCode } = tool.terminals[terminal] ?? {};
  const runs = (tool.status === "pending" || tool.status === "in_progress") && !tool.stopped;
  const exited = typeof exitCode === "number";
  const lines = output === undefined ? undefined : terminalLines(output);

  if (!runs && !exited) {
    return { kind: "result", output: lines === undefined ? tool.output : lines.join("\n") };
  }

  const command = isObject(tool.input) && typeof tool.input.command === "string" ? tool.input.command : chatToolName(tool);
  return {
    kind: "block",
    command,
    lines: lines ?? [],
    done: !runs || exited,
    ...(exited ? { exitCode } : {}),
  };
}

/**
 * The last `TERMINAL_LINE_LIMIT` lines of an output, each cut to
 * `TERMINAL_LINE_WIDTH` characters, after a line that says so when the start
 * of the output is left out.
 */
function terminalLines(output: string): string[] {
  const long = output.length > TERMINAL_WINDOW;
  const lines = lineTexts(long ? output.slice(-TERMINAL_WINDOW) : output);
  // The window can start inside a line.
  if (long && lines.length > 1) {
    lines.shift();
  }
  const shown = lines.slice(-TERMINAL_LINE_LIMIT).map(cutLine);
  return long || lines.length > TERMINAL_LINE_LIMIT ? [EARLIER_OUTPUT, ...shown] : shown;
}

function cutLine(line: string): string {
  if (line.length <= TERMINAL_LINE_WIDTH) {
    return line;
  }
  const end = TERMINAL_LINE_WIDTH - 1;
  const code = line.charCodeAt(end - 1);
  // A cut after the first half of a surrogate pair leaves half a character.
  return `${line.slice(0, code >= 0xd8_00 && code <= 0xdb_ff ? end - 1 : end)}…`;
}

/** What became of a request, or nothing while it is open. */
export function chatRequestEnd(request: ChatRequest): string | undefined {
  if (request.kind === "permission") {
    const { permission } = request;
    switch (permission.state) {
      case "open":
        return undefined;
      case "selected": {
        const chosen = permission.options.find((option) => option.id === permission.option)?.name ?? permission.option;
        return chosen === undefined ? "Answered." : `Answered: ${chosen}.`;
      }
      case "cancelled":
        return "The request was cancelled.";
      case "ended":
        return "The request ended with no answer.";
    }
  }
  const { question } = request;
  switch (question.state) {
    case "open":
      return undefined;
    case "accepted": {
      const answer = chatAnswerText(question);
      return answer === "" ? "Answered." : `Answered: ${answer}.`;
    }
    case "declined":
      return "Declined.";
    case "cancelled":
      return "The question was cancelled.";
    case "ended":
      return "The question ended with no answer.";
  }
}

/**
 * The values of the answer of a question, the items of a list each on its
 * own, joined with commas. A value that is the Other choice of its field
 * stands for the typed text, which another value holds, so it is left out.
 */
export function chatAnswerText(question: ChatQuestion): string {
  return Object.entries(question.answer ?? {})
    .flatMap(([name, value]) => {
      const other = question.fields.find((field) => field.name === name)?.otherChoice;
      const values = Array.isArray(value) ? (value as unknown[]) : [value];
      return values.filter((item) => item !== other);
    })
    .map((value) => (typeof value === "object" && value !== null ? JSON.stringify(value) : String(value)))
    .join(", ");
}

function isObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
