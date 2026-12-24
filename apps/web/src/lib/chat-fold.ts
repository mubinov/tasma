import {
  CHAT_START,
  foldChat,
  turnRuns,
  type AcpObject,
  type AgentFallback,
  type ChatEntry,
  type ChatFile,
  type ChatFold,
  type ChatOutside,
  type ChatSubagent,
} from "@tasma/protocol";

export type ChatView = {
  /** The `seq` of the last folded entry, 0 for none. */
  seq: number;
  /** `foldChat` of `@tasma/protocol` over the same events. `fold.status` is the chat state. */
  fold: ChatFold;
  messages: readonly ChatMessage[];
  /** The `select` config options of the agent, from the last `config_option_update`. */
  options: readonly ChatOption[];
  /** The commands and the skills of the agent, from the last `available_commands_update`. */
  commands: readonly ChatCommand[];
  /** The context window, from the last valid `usage_update`. Null before the first one. */
  usage: ChatUsage | null;
};

/** Token counts: `used` of the context window of `size`. */
export type ChatUsage = { used: number; size: number };

/** A Claude name has no `/`, and a Codex skill has the name `$<skill>`. */
export type ChatCommand = { name: string; description: string; hint?: string };

export type ChatOption = {
  id: string;
  name: string;
  description?: string;
  category?: string;
  /** The current value, by its id. */
  current: string;
  values: readonly ChatOptionValue[];
};

export type ChatOptionValue = { value: string; name: string; description?: string };

export type ChatMessage = ChatUserMessage | ChatAgentMessage;

export type ChatUserMessage = {
  role: "user";
  id: string;
  seq: number;
  at: string;
  text: string;
  /** The stored files of the message, in the order of the event. Absent when the event has none. */
  files?: readonly ChatFile[];
  /**
   * The requests of the main agent that were open when the message came into a
   * turn that ran, when there are any. The agent reads the message after their
   * answers. A request of a subagent does not hold the message.
   */
  openRequests?: readonly string[];
};

export type ChatAgentMessage = {
  role: "assistant";
  id: string;
  /** The `seq` of the entry that started the message. */
  seq: number;
  at: string;
  /**
   * The `at` of the last entry that changed the parts. The stop of the tools
   * and the requests at the end of a turn does not set it.
   */
  lastAt: string;
  parts: readonly ChatPart[];
  /** The message takes new parts: until its turn ends, the chat stops, or a user message comes. */
  open: boolean;
  /** The turn of the message runs: the message was added while a turn ran, and it is still open. */
  running: boolean;
};

export type ChatPart
  = | { type: "text"; text: string; messageId?: string }
    | { type: "reasoning"; text: string; messageId?: string }
    | { type: "plan"; entries: readonly ChatPlanEntry[] }
    | { type: "tool"; tool: ChatTool }
    | { type: "question"; question: ChatQuestion }
    | { type: "notice"; notice: ChatNotice };

export type ChatPlanEntry = { content: string; status: "pending" | "in_progress" | "completed" };

export type ChatTool = {
  /** The ACP `toolCallId`. */
  id: string;
  /** "" until the agent gives a title. */
  title: string;
  /** The ACP `ToolKind`, "other" when the agent gives none. */
  kind: string;
  status: "pending" | "in_progress" | "completed" | "failed";
  /**
   * A turn ended while the tool was pending or in progress. A tool that the
   * turn end lists in `jobs` runs a job in the background: it gets the flag
   * only when the job wait ends, the agent stops, or a later turn end does not
   * list it. A tool of a subagent gets it only once that subagent has ended.
   */
  stopped: boolean;
  /** The id of the subagent that asked for permission to run the tool. */
  subagent?: string;
  /** The `at` of the entry that added the tool, or of the last answer to its permission or its question. */
  startedAt: string;
  /** The ACP `rawInput`. */
  input?: unknown;
  /** The ACP `rawOutput`. */
  output?: unknown;
  content: readonly ChatToolContent[];
  /** The ACP `locations`. Absent until the agent sends a list. */
  locations?: readonly ChatToolLocation[];
  /** The output and the exit code of each terminal of the tool, by terminal id. */
  terminals: Readonly<Record<string, ChatTerminal>>;
  permission?: ChatPermission;
  question?: ChatQuestion;
};

export type ChatToolContent
  = | { type: "text"; text: string }
    | { type: "diff"; path: string; oldText: string | null; newText: string }
    | { type: "terminal"; terminal: string };

export type ChatToolLocation = { path: string; line?: number };

export type ChatTerminal = { output?: string; exitCode?: number | null };

export type ChatPermissionOption = { id: string; name: string; kind: string };

export type ChatPermission = {
  request: string;
  options: readonly ChatPermissionOption[];
  /** `ended`: the turn ended while the request was open, with no resolution. */
  state: "open" | "selected" | "cancelled" | "ended";
  /** The chosen option, when `state` is `selected`. */
  option?: string;
};

export type ChatQuestion = {
  request: string;
  /** The id of the subagent that asks. */
  subagent?: string;
  message: string;
  /** The `title` of the schema. */
  title?: string;
  /** The `description` of the schema. */
  description?: string;
  fields: readonly ChatQuestionField[];
  state: "open" | "accepted" | "declined" | "cancelled" | "ended";
  /** The answer values, when `state` is `accepted`. */
  answer?: Readonly<Record<string, unknown>>;
};

/** One property of the schema of a question. The limits are those of ACP, with the same names. */
export type ChatQuestionField = {
  name: string;
  /** The type of the value: `string`, `number`, `integer`, `boolean`, `array`, or a custom type of the agent. */
  type?: string;
  /** The short header of the field: the schema `title`, or the schema `description` of a Codex property. */
  title?: string;
  /** The question text of the field: the schema `description`, or the schema `title` of a Codex property. */
  description?: string;
  /** The name of the field whose free text this field holds: a Codex note field. */
  noteOf?: string;
  /** The value of the choice that stands for a typed answer, which `choices` leaves out. */
  otherChoice?: string;
  /** The `required` list of the schema names the field. */
  required: boolean;
  /** The value is a list (`type: "array"`): more than one choice. */
  multiple: boolean;
  choices: readonly ChatQuestionChoice[];
  /** The `default` of the property, when it fits the `type`. */
  default?: string | number | boolean | readonly string[];
  minLength?: number;
  maxLength?: number;
  pattern?: string;
  format?: string;
  minimum?: number;
  maximum?: number;
  minItems?: number;
  maxItems?: number;
};

/** `value` is what an answer holds, `label` is what the user reads. */
export type ChatQuestionChoice = { value: string; label: string; description?: string };

/** `stopped` is a turn that ended with a stop reason other than `end_turn`. */
export type ChatNotice
  = | { kind: "failed"; reason: string }
    | { kind: "stopped"; stopReason: string }
    | { kind: "interrupted" }
    | { kind: "resumed" }
    | { kind: "continued-outside"; where: ChatOutside }
    | ({ kind: "agent-fallback" } & AgentFallback);

export const CHAT_VIEW_START: ChatView = {
  seq: 0,
  fold: CHAT_START,
  messages: [],
  options: [],
  commands: [],
  usage: null,
};

/**
 * One entry as the fold applies it: the list it changes, and the fold of the
 * protocol before the entry.
 */
type Step = {
  messages: ChatMessage[];
  entry: ChatEntry;
  fold: ChatFold;
};

/** A part that a search found, with the value that the search took from it. */
type Found<T> = { index: number; message: ChatAgentMessage; position: number; part: ChatPart; value: T };

const TOOL_STATUSES: readonly ChatTool["status"][] = ["pending", "in_progress", "completed", "failed"];

const PLAN_STATUSES: readonly ChatPlanEntry["status"][] = ["pending", "in_progress", "completed"];

const FIELD_TEXTS = ["title", "description", "pattern", "format"] as const;

const FIELD_NUMBERS = ["minLength", "maxLength", "minimum", "maximum", "minItems", "maxItems"] as const;

/** The Other choice that `codex-acp` adds to a question with a note field. A new adapter version can change it. */
const CODEX_OTHER_CHOICE = "None of the above";

/**
 * The view after the entries. An entry at or below `view.seq` is skipped. A
 * message or a part that the entries do not change keeps its identity, and a
 * list with no new entry gives the same view.
 *
 * The ACP objects inside the events are read with no schema: a field with an
 * unexpected type counts as absent, and an unknown kind of event or update is
 * skipped.
 */
export function foldChatEntries(view: ChatView, entries: readonly ChatEntry[]): ChatView {
  let { seq, fold, options, commands, usage } = view;
  let messages: ChatMessage[] | undefined;

  for (const entry of entries) {
    if (entry.seq <= seq) {
      continue;
    }
    messages ??= [...view.messages];
    applyEvent({ messages, entry, fold });
    options = foldOptions(options, entry.event);
    commands = foldCommands(commands, entry.event);
    usage = foldUsage(usage, entry.event);
    fold = foldChat(fold, entry.event);
    seq = entry.seq;
  }

  return messages === undefined ? view : { seq, fold, messages, options, commands, usage };
}

function foldUsage(usage: ChatUsage | null, event: ChatEntry["event"]): ChatUsage | null {
  if (event.kind !== "update" || !isRecord(event.update)) {
    return usage;
  }

  const { sessionUpdate, used, size } = event.update;
  if (sessionUpdate !== "usage_update" || !isCount(used) || !isCount(size) || size === 0) {
    return usage;
  }

  return { used, size };
}

function foldCommands(commands: readonly ChatCommand[], event: ChatEntry["event"]): readonly ChatCommand[] {
  if (event.kind !== "update" || !isRecord(event.update)) {
    return commands;
  }

  const { sessionUpdate, availableCommands } = event.update;
  if (sessionUpdate !== "available_commands_update" || !Array.isArray(availableCommands)) {
    return commands;
  }

  return chatCommands(availableCommands);
}

/** The commands of the `availableCommands` items of an agent, as the chat log and New chat show them. */
export function chatCommands(items: readonly unknown[]): ChatCommand[] {
  // The name of a command is its identity in the menu.
  const names = new Set<string>();
  return items.flatMap(chatCommand).filter(({ name }) => {
    if (names.has(name)) {
      return false;
    }
    names.add(name);
    return true;
  });
}

function chatCommand(item: unknown): ChatCommand[] {
  const { name, description, input } = recordOf(item);
  if (!isFilledString(name) || typeof description !== "string") {
    return [];
  }

  const { hint } = recordOf(input);
  return [{ name, description, ...(isFilledString(hint) ? { hint } : {}) }];
}

function foldOptions(options: readonly ChatOption[], event: ChatEntry["event"]): readonly ChatOption[] {
  if (event.kind !== "update" || !isRecord(event.update)) {
    return options;
  }

  const { sessionUpdate, configOptions, currentModeId } = event.update;
  if (sessionUpdate === "config_option_update" && Array.isArray(configOptions)) {
    return chatOptions(configOptions);
  }
  if (sessionUpdate !== "current_mode_update" || typeof currentModeId !== "string") {
    return options;
  }

  const index = options.findIndex((option) => option.category === "mode");
  const mode = options[index];
  return mode === undefined || mode.current === currentModeId
    ? options
    : options.with(index, { ...mode, current: currentModeId });
}

/** The `select` options of an ACP list of config options. An item of another shape gives nothing. */
export function chatOptions(configOptions: readonly unknown[]): ChatOption[] {
  return configOptions.flatMap(chatOption);
}

function chatOption(item: unknown): ChatOption[] {
  const { type, id, name, currentValue, description, category, options } = recordOf(item);
  if (type !== "select" || typeof id !== "string" || !isFilledString(name) || typeof currentValue !== "string") {
    return [];
  }

  const entries: readonly unknown[] = Array.isArray(options) ? options : [];
  const values = entries.flatMap((entry): readonly unknown[] => {
    const group = recordOf(entry);
    if (!("group" in group)) {
      return [entry];
    }
    return Array.isArray(group.options) ? group.options : [];
  });
  return [{
    id,
    name,
    ...(typeof description === "string" ? { description } : {}),
    ...(typeof category === "string" ? { category } : {}),
    current: currentValue,
    values: values.flatMap(optionValue),
  }];
}

function optionValue(item: unknown): ChatOptionValue[] {
  const { value, name, description } = recordOf(item);
  if (typeof value !== "string" || !isFilledString(name)) {
    return [];
  }
  return [{ value, name, ...(typeof description === "string" ? { description } : {}) }];
}

function applyEvent(step: Step): void {
  const { messages, entry } = step;
  const { event } = entry;

  switch (event.kind) {
    case "user": {
      const files: unknown = event.files;
      const openRequests = turnRuns(step.fold)
        ? step.fold.open.filter((request) => !askedBySubagent(messages, request))
        : [];
      closeOpen(messages);
      messages.push({
        role: "user",
        id: `u${entry.seq}`,
        seq: entry.seq,
        at: entry.at,
        text: event.text,
        ...(Array.isArray(files) ? { files: files.flatMap(storedFile) } : {}),
        ...(openRequests.length > 0 ? { openRequests } : {}),
      });
      break;
    }
    case "update":
      if (isRecord(event.update)) {
        applyUpdate(step, event.update);
      }
      break;
    case "permission":
      openPermission(step, event.request, recordOf(event.permission));
      break;
    case "permission-resolved":
      resolvePermission(step, event.request, recordOf(event.outcome));
      break;
    case "question":
      openQuestion(step, event.request, recordOf(event.question));
      break;
    case "question-resolved":
      resolveQuestion(step, event.request, recordOf(event.answer));
      break;
    case "turn-end":
      if (event.stopReason !== "end_turn") {
        addNotice(step, { kind: "stopped", stopReason: event.stopReason });
      }
      endTurn(messages, { jobs: event.jobs, requests: event.requests, subagents: step.fold.subagents });
      break;
    case "subagents":
      if (event.stopReason !== undefined) {
        addNotice(step, { kind: "stopped", stopReason: event.stopReason });
      }
      // The end of a turn or of a job stops the tools that still run then.
      if (!turnRuns(step.fold) && !step.fold.job) {
        changeParts(messages, (part) => (
          part.type === "tool" && part.tool.subagent !== undefined && !worksFor(part.tool, event.subagents) ? stopPart(part) : part
        ));
      }
      break;
    case "background":
      if (event.stopReason !== undefined) {
        addNotice(step, { kind: "stopped", stopReason: event.stopReason });
      }
      // The event before the turn end of a turn of a message leaves the message for the notice of that turn end.
      if (!turnRuns(step.fold) && event.ownTurn) {
        // A request of a subagent with no turn opens a message, which is not of the own turn.
        closeOpen(messages);
      } else if (step.fold.ownTurn && !event.ownTurn) {
        // A background subagent outlives the own turn, and still waits for the answer to its request.
        if (step.fold.open.length > 0) {
          closeOpen(messages);
        } else {
          endTurn(messages, { subagents: step.fold.subagents });
        }
      } else if (step.fold.job && !event.job && !turnRuns(step.fold)) {
        changeParts(messages, (part) => (part.type === "tool" && worksFor(part.tool, step.fold.subagents) ? part : stopPart(part)));
      }
      break;
    case "failed":
      addNotice(step, { kind: "failed", reason: event.reason });
      endTurn(messages);
      break;
    case "interrupted":
      addNotice(step, { kind: "interrupted" });
      endTurn(messages);
      break;
    case "continued-outside":
      addNotice(step, { kind: "continued-outside", where: event.where });
      endTurn(messages);
      break;
    case "resumed":
      addNotice(step, { kind: "resumed" });
      break;
    case "agent-fallback": {
      const notice: ChatNotice = { kind: "agent-fallback", wanted: event.wanted, reason: event.reason };
      // An open message keeps the working mark of the kit until the first output of the agent.
      changeOpen(step, (parts) => [...parts, { type: "notice", notice }]);
      break;
    }
  }
}

function applyUpdate(step: Step, update: AcpObject): void {
  switch (update.sessionUpdate) {
    case "agent_message_chunk":
      addChunk(step, "text", update);
      break;
    case "agent_thought_chunk":
      addChunk(step, "reasoning", update);
      break;
    case "plan":
      setPlan(step, update);
      break;
    case "tool_call":
    case "tool_call_update": {
      const id = stringOf(update.toolCallId);
      if (id !== undefined) {
        changeTool(step, id, (tool) => mergeTool(tool, update));
      }
      break;
    }
  }
}

/**
 * Changes the parts of the open message. With no open message, the parts go
 * into a new assistant message, which is open unless `open` is false.
 */
function changeOpen(step: Step, change: (parts: readonly ChatPart[]) => readonly ChatPart[], open = true): void {
  const { messages, entry } = step;
  const last = messages.at(-1);

  if (last?.role === "assistant" && last.open) {
    messages[messages.length - 1] = { ...last, lastAt: entry.at, parts: change(last.parts) };
    return;
  }

  messages.push({
    role: "assistant",
    id: `a${entry.seq}`,
    seq: entry.seq,
    at: entry.at,
    lastAt: entry.at,
    parts: change([]),
    open,
    running: open && turnRuns(step.fold),
  });
}

function closeOpen(messages: ChatMessage[]): void {
  const last = messages.at(-1);
  if (last?.role === "assistant" && last.open) {
    messages[messages.length - 1] = { ...last, open: false, running: false };
  }
}

function addNotice(step: Step, notice: ChatNotice): void {
  changeOpen(step, (parts) => [...parts, { type: "notice", notice }], false);
}

function addChunk(step: Step, type: "text" | "reasoning", update: AcpObject): void {
  const content = recordOf(update.content);
  const text = content.type === "text" ? stringOf(content.text) : undefined;
  if (text === undefined) {
    return;
  }

  const messageId = stringOf(update.messageId);
  const continued = (parts: readonly ChatPart[]): readonly ChatPart[] | undefined => {
    const last = parts.at(-1);
    return (last?.type === "text" || last?.type === "reasoning") && last.type === type && last.messageId === messageId
      ? parts.with(-1, { ...last, text: last.text + text })
      : undefined;
  };

  // The agent ends the text that it writes before it reads a new message, so the text continues above that message.
  const { messages, entry } = step;
  if (messageId !== undefined && messages.at(-1)?.role === "user") {
    const above = messages.findLast((message) => message.role === "assistant");
    const parts = above && continued(above.parts);
    if (above && parts) {
      messages[messages.indexOf(above)] = { ...above, lastAt: entry.at, parts };
      return;
    }
  }

  changeOpen(step, (parts) =>
    continued(parts) ?? [...parts, { type, text, ...(messageId === undefined ? {} : { messageId }) }]);
}

function setPlan(step: Step, update: AcpObject): void {
  const entries = Array.isArray(update.entries) ? update.entries.flatMap(planEntry) : [];
  const plan: ChatPart = { type: "plan", entries };

  changeOpen(step, (parts) => {
    const position = parts.findIndex((part) => part.type === "plan");
    return position === -1 ? [...parts, plan] : parts.with(position, plan);
  });
}

function planEntry(entry: unknown): ChatPlanEntry[] {
  const { content, status } = recordOf(entry);
  if (typeof content !== "string") {
    return [];
  }
  return [{ content, status: isOneOf(PLAN_STATUSES, status) ? status : "pending" }];
}

/** Finds the tool by its id in all messages, newest first, or adds it to the open message, and changes it. */
function changeTool(step: Step, id: string, change: (tool: ChatTool) => ChatTool): void {
  const found = findTool(step.messages, id);

  if (found === undefined) {
    const tool = change({
      id,
      title: "",
      kind: "other",
      status: "pending",
      stopped: false,
      startedAt: step.entry.at,
      content: [],
      terminals: {},
    });
    changeOpen(step, (parts) => [...parts, { type: "tool", tool }]);
    return;
  }

  const tool = change(found.value);
  if (tool !== found.value) {
    setPart(step, found, { type: "tool", tool });
  }
}

/** The tool with the fields of an ACP `ToolCall` or `ToolCallUpdate`: each field that is present and not null. */
function mergeTool(tool: ChatTool, update: AcpObject): ChatTool {
  const change: Partial<ChatTool> = {};
  const { title, kind, status, rawInput, rawOutput, content, locations } = update;

  if (typeof title === "string") {
    change.title = title;
  }
  if (typeof kind === "string") {
    change.kind = kind;
  }
  if (isOneOf(TOOL_STATUSES, status)) {
    change.status = status;
  }
  if (rawInput !== undefined && rawInput !== null) {
    change.input = rawInput;
  }
  if (rawOutput !== undefined && rawOutput !== null) {
    change.output = rawOutput;
  }
  if (Array.isArray(content)) {
    change.content = content.flatMap(toolContent);
  }
  if (Array.isArray(locations)) {
    change.locations = locations.flatMap(toolLocation);
  }
  const terminals = mergeTerminals(tool.terminals, update._meta);
  if (terminals !== tool.terminals) {
    change.terminals = terminals;
  }

  return Object.keys(change).length === 0 ? tool : { ...tool, ...change };
}

function toolContent(item: unknown): ChatToolContent[] {
  const fields = recordOf(item);

  switch (fields.type) {
    case "content": {
      const block = recordOf(fields.content);
      const text = block.type === "text" ? stringOf(block.text) : undefined;
      return text === undefined ? [] : [{ type: "text", text }];
    }
    case "diff": {
      const { path, oldText = null, newText } = fields;
      if (typeof path !== "string" || typeof newText !== "string" || (oldText !== null && typeof oldText !== "string")) {
        return [];
      }
      return [{ type: "diff", path, oldText, newText }];
    }
    case "terminal": {
      const terminal = stringOf(fields.terminalId);
      return terminal === undefined ? [] : [{ type: "terminal", terminal }];
    }
    default:
      return [];
  }
}

function toolLocation(item: unknown): ChatToolLocation[] {
  const { path, line } = recordOf(item);
  if (typeof path !== "string") {
    return [];
  }
  return [{ path, ...(typeof line === "number" && Number.isInteger(line) && line >= 0 ? { line } : {}) }];
}

/** The terminals with `_meta.terminal_output` and `_meta.terminal_exit` of a tool call update. */
function mergeTerminals(terminals: ChatTool["terminals"], meta: unknown): ChatTool["terminals"] {
  const { terminal_output: output, terminal_exit: exit } = recordOf(meta);
  let next = terminals;

  const { terminal_id: outputId, data } = recordOf(output);
  // `data` is one part of the output, which follows the parts before it.
  if (typeof outputId === "string" && typeof data === "string") {
    next = { ...next, [outputId]: { ...next[outputId], output: (next[outputId]?.output ?? "") + data } };
  }

  const { terminal_id: exitId, exit_code: exitCode } = recordOf(exit);
  if (typeof exitId === "string") {
    next = { ...next, [exitId]: { ...next[exitId], exitCode: typeof exitCode === "number" ? exitCode : null } };
  }

  return next;
}

/** The id of the listed subagent whose session sent the request. */
function subagentOf(step: Step, acp: AcpObject): string | undefined {
  return step.fold.subagents.find(({ id }) => id === acp.sessionId)?.id;
}

function openPermission(step: Step, request: string, permission: AcpObject): void {
  const toolCall = recordOf(permission.toolCall);
  const id = stringOf(toolCall.toolCallId) ?? request;
  const options = Array.isArray(permission.options) ? permission.options.flatMap(permissionOption) : [];
  const subagent = subagentOf(step, permission);

  changeTool(step, id, (tool) => ({
    ...mergeTool(tool, toolCall),
    ...(subagent === undefined ? {} : { subagent }),
    permission: { request, options, state: "open" },
  }));
}

function permissionOption(option: unknown): ChatPermissionOption[] {
  const { optionId, name, kind } = recordOf(option);
  if (typeof optionId !== "string") {
    return [];
  }
  return [{ id: optionId, name: typeof name === "string" ? name : optionId, kind: typeof kind === "string" ? kind : "" }];
}

function resolvePermission(step: Step, request: string, outcome: AcpObject): void {
  const found = findPart(step.messages, (part) => {
    if (part.type === "tool" && part.tool.permission?.request === request) {
      return { tool: part.tool, permission: part.tool.permission };
    }
    return undefined;
  });
  if (found === undefined) {
    return;
  }

  const { tool, permission } = found.value;
  const { options } = permission;
  const option = stringOf(outcome.optionId);
  const resolved: ChatPermission = outcome.outcome === "selected"
    ? { request, options, state: "selected", ...(option === undefined ? {} : { option }) }
    : { request, options, state: "cancelled" };

  setPart(step, found, { type: "tool", tool: { ...tool, permission: resolved, startedAt: step.entry.at } });
}

function openQuestion(step: Step, request: string, acp: AcpObject): void {
  const schema = recordOf(acp.requestedSchema);
  const required = Array.isArray(schema.required) ? schema.required.filter((name) => typeof name === "string") : [];
  const { title, description } = schema;
  const subagent = subagentOf(step, acp);
  const fields = Object.entries(recordOf(schema.properties)).map(([name, property]) =>
    questionField(name, recordOf(property), required.includes(name)),
  );
  const question: ChatQuestion = {
    request,
    ...(subagent === undefined ? {} : { subagent }),
    message: stringOf(acp.message) ?? "",
    ...(typeof title === "string" ? { title } : {}),
    ...(typeof description === "string" ? { description } : {}),
    fields: withOtherChoices(fields),
    state: "open",
  };

  // Codex names a tool for which it sends no tool call.
  const toolId = stringOf(acp.toolCallId);
  const found = toolId === undefined ? undefined : findTool(step.messages, toolId);
  if (found === undefined) {
    changeOpen(step, (parts) => [...parts, { type: "question", question }]);
  } else {
    setPart(step, found, { type: "tool", tool: { ...found.value, question } });
  }
}

function questionField(name: string, property: AcpObject, required: boolean): ChatQuestionField {
  const type = stringOf(property.type);
  const field: ChatQuestionField = { name, required, multiple: type === "array", choices: choicesOf(property) };
  const { codex } = recordOf(property._meta);
  // A Codex property has the question text as its `title` and the header as its `description`.
  const texts = isRecord(codex) ? { ...property, title: property.description, description: property.title } : property;

  if (type !== undefined) {
    field.type = type;
  }
  for (const key of FIELD_TEXTS) {
    const value = texts[key];
    if (typeof value === "string") {
      field[key] = value;
    }
  }
  if (isRecord(codex) && codex.role === "user_note" && typeof codex.questionId === "string") {
    field.noteOf = codex.questionId;
  }
  for (const key of FIELD_NUMBERS) {
    const value = property[key];
    if (typeof value === "number") {
      field[key] = value;
    }
  }
  const value = defaultOf(type, property.default);
  if (value !== undefined) {
    field.default = value;
  }

  return field;
}

/** The fields, with the Other choice of each field that a note field names moved out of its choices. */
function withOtherChoices(fields: readonly ChatQuestionField[]): ChatQuestionField[] {
  const noted = new Set(fields.flatMap((field) => field.noteOf ?? []));

  return fields.map((field) => {
    const choices = field.choices.filter((choice) => choice.value !== CODEX_OTHER_CHOICE);
    if (!noted.has(field.name) || choices.length === field.choices.length) {
      return field;
    }
    return { ...field, choices, otherChoice: CODEX_OTHER_CHOICE };
  });
}

function defaultOf(type: string | undefined, value: unknown): ChatQuestionField["default"] {
  switch (type) {
    case "string":
      return stringOf(value);
    case "number":
    case "integer":
      return typeof value === "number" ? value : undefined;
    case "boolean":
      return typeof value === "boolean" ? value : undefined;
    case "array":
      return isStringList(value) ? value : undefined;
    default:
      return undefined;
  }
}

/**
 * The choices of a property: the items of `oneOf` or `anyOf`, of the property
 * or of its `items`, else the strings of `enum`.
 */
function choicesOf(property: AcpObject): ChatQuestionChoice[] {
  const items = recordOf(property.items);

  const options = [property.oneOf, property.anyOf, items.oneOf, items.anyOf].find(isFilledList);
  if (options !== undefined) {
    return options.flatMap(enumChoice);
  }

  const values = [property.enum, items.enum].find(isFilledList);
  return values === undefined ? [] : values.flatMap((value) => (typeof value === "string" ? [{ value, label: value }] : []));
}

function enumChoice(option: unknown): ChatQuestionChoice[] {
  const { const: value, title, description } = recordOf(option);
  if (typeof value !== "string") {
    return [];
  }
  return [{ value, label: stringOf(title) ?? value, ...(typeof description === "string" ? { description } : {}) }];
}

function resolveQuestion(step: Step, request: string, answer: AcpObject): void {
  const found = findPart(step.messages, (part) => {
    const question = questionOf(part);
    return question?.request === request ? question : undefined;
  });
  if (found === undefined) {
    return;
  }

  const resolved: ChatQuestion = { ...found.value, state: answeredState(answer.action) };
  delete resolved.answer;
  if (resolved.state === "accepted" && isRecord(answer.content)) {
    resolved.answer = answer.content;
  }

  setPart(step, found, withQuestion(found.part, resolved, step.entry.at));
}

function answeredState(action: unknown): ChatQuestion["state"] {
  switch (action) {
    case "accept":
      return "accepted";
    case "decline":
      return "declined";
    default:
      return "cancelled";
  }
}

function questionOf(part: ChatPart): ChatQuestion | undefined {
  if (part.type === "question") {
    return part.question;
  }
  return part.type === "tool" ? part.tool.question : undefined;
}

/** A tool of the question starts again at `at`. */
function withQuestion(part: ChatPart, question: ChatQuestion, at: string): ChatPart {
  return part.type === "tool" ? { type: "tool", tool: { ...part.tool, question, startedAt: at } } : { type: "question", question };
}

/** What outlives a turn: the tools that run `jobs`, the open `requests`, and the tools of `subagents`. */
type Kept = { jobs?: readonly string[]; requests?: readonly string[]; subagents?: readonly ChatSubagent[] };

/** Ends the open requests of all messages, stops their running tools, and closes the open message. */
function endTurn(messages: ChatMessage[], { jobs = [], requests = [], subagents = [] }: Kept = {}): void {
  changeParts(messages, (part) => {
    if (requests.some((request) => holdsRequest(part, request))) {
      return part;
    }
    return endPart(part, (tool) => jobs.includes(tool.id) || worksFor(tool, subagents));
  });
  closeOpen(messages);
}

/** Whether the tool is of one of the subagents. */
function worksFor(tool: ChatTool, subagents: readonly ChatSubagent[]): boolean {
  return subagents.some(({ id }) => id === tool.subagent);
}

/** Changes each part of each agent message. A message with no changed part keeps its identity. */
function changeParts(messages: ChatMessage[], change: (part: ChatPart) => ChatPart): void {
  for (const [index, message] of messages.entries()) {
    if (message.role !== "assistant") {
      continue;
    }
    let changed = false;
    const parts = message.parts.map((part) => {
      const next = change(part);
      changed ||= next !== part;
      return next;
    });
    if (changed) {
      messages[index] = { ...message, parts };
    }
  }
}

function stopTool(tool: ChatTool): ChatTool {
  return !tool.stopped && (tool.status === "pending" || tool.status === "in_progress") ? { ...tool, stopped: true } : tool;
}

function stopPart(part: ChatPart): ChatPart {
  if (part.type !== "tool") {
    return part;
  }
  const tool = stopTool(part.tool);
  return tool === part.tool ? part : { type: "tool", tool };
}

/** Whether a subagent sent the request. */
function askedBySubagent(messages: readonly ChatMessage[], request: string): boolean {
  return findPart(messages, (part) => {
    const subagent = part.type === "tool" ? part.tool.subagent : questionOf(part)?.subagent;
    return holdsRequest(part, request) ? subagent : undefined;
  }) !== undefined;
}

function holdsRequest(part: ChatPart, request: string): boolean {
  if (part.type === "question") {
    return part.question.request === request;
  }
  return part.type === "tool" && (part.tool.permission?.request === request || part.tool.question?.request === request);
}

function endPart(part: ChatPart, goesOn: (tool: ChatTool) => boolean): ChatPart {
  if (part.type === "question" && part.question.state === "open") {
    return { type: "question", question: { ...part.question, state: "ended" } };
  }
  if (part.type !== "tool") {
    return part;
  }

  let tool = goesOn(part.tool) ? part.tool : stopTool(part.tool);
  if (tool.permission?.state === "open") {
    tool = { ...tool, permission: { ...tool.permission, state: "ended" } };
  }
  if (tool.question?.state === "open") {
    tool = { ...tool, question: { ...tool.question, state: "ended" } };
  }
  return tool === part.tool ? part : { type: "tool", tool };
}

/** The first part, newest message first, from which `select` takes a value. */
function findPart<T>(
  messages: readonly ChatMessage[],
  select: (part: ChatPart) => T | undefined,
): Found<T> | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "assistant") {
      continue;
    }
    for (const [position, part] of message.parts.entries()) {
      const value = select(part);
      if (value !== undefined) {
        return { index, message, position, part, value };
      }
    }
  }
  return undefined;
}

function findTool(messages: readonly ChatMessage[], id: string): Found<ChatTool> | undefined {
  return findPart(messages, (part) => (part.type === "tool" && part.tool.id === id ? part.tool : undefined));
}

function setPart({ messages, entry }: Step, found: Found<unknown>, part: ChatPart): void {
  const { index, message, position } = found;
  messages[index] = { ...message, lastAt: entry.at, parts: message.parts.with(position, part) };
}

function isRecord(value: unknown): value is AcpObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function recordOf(value: unknown): AcpObject {
  return isRecord(value) ? value : {};
}

/** A file of a `user` event with the shape of a stored file: the engine checks no field of an event. */
function storedFile(value: unknown): ChatFile[] {
  const { kind, mediaType, id, name, size } = recordOf(value);
  if ((kind !== "image" && kind !== "text") || typeof mediaType !== "string" || typeof id !== "string" || typeof name !== "string") {
    return [];
  }
  return Number.isSafeInteger(size) && (size as number) >= 0 ? [{ kind, mediaType, id, name, size } as ChatFile] : [];
}

function stringOf(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function isFilledString(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

function isOneOf<T extends string>(values: readonly T[], value: unknown): value is T {
  return (values as readonly unknown[]).includes(value);
}

function isFilledList(value: unknown): value is readonly unknown[] {
  return Array.isArray(value) && value.length > 0;
}

function isStringList(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}
