// The routes over the chats of one task and the project chats of one project:
// the list of the chats of a task, the start of the chat of the current step,
// the start and the rename of a project chat, one chat, a long-poll read of the
// log of one chat after a cursor, and the commands of a client on a chat: a
// message, a cancel, an answer, a pick of a config option, a move of `seen` and
// a mark as not active.

import { isChatAgent, routes } from "@tasma/protocol";
import type {
  Chat,
  ChatAgent,
  ChatCancelInput,
  ChatEventsReply,
  ChatMessageInput,
  ChatOptionChange,
  ChatSeenInput,
  ChatStart,
  ChatStartInput,
  Diagnostic,
  PermissionAnswer,
  ProjectChat,
  ProjectChatRenameInput,
  ProjectChatStart,
  ProjectChatStartInput,
  QuestionAnswer,
  QuestionValue,
  Route,
  Success,
} from "@tasma/protocol";
import { DaemonError } from "../http/failure.js";
import type { HandlerRequest, RouteEntry } from "../http/router.js";
import { assertNoQuery, readChatEventsQuery } from "../tasks/filter.js";
import { readFiles } from "./files.js";
import type { IncomingMessage } from "./files.js";
import type { AnyLiveChat, ChatRegistry } from "./registry.js";
import type { ChatRunner } from "./runner.js";
import type { ProjectStart, StepChats } from "./start.js";
import { TITLE_LENGTH } from "./title.js";

/** The most bytes of entries in one reply. A reply always holds at least one entry, however large. */
const CHAT_REPLY_BYTES = 1024 * 1024;

const CHAT_NUMBER = /^[1-9]\d*$/;

const CLIENT_MAX_LENGTH = 100;

const START_OPTIONS_MAX = 16;

type Accept = Extract<QuestionAnswer, { action: "accept" }>;

type Decline = Extract<QuestionAnswer, { action: "decline" }>;

const MESSAGE_KEYS = Object.keys(
  { text: true, client: true, files: true } satisfies Record<keyof ChatMessageInput, true>,
);

const PROJECT_START_KEYS = Object.keys(
  {
    text: true,
    client: true,
    options: true,
    agent: true,
    files: true,
  } satisfies Record<keyof ProjectChatStartInput, true>,
);

const CANCEL_KEYS = Object.keys({ client: true } satisfies Record<keyof ChatCancelInput, true>);

const START_KEYS = Object.keys(
  { client: true, restart: true, agent: true } satisfies Record<keyof ChatStartInput, true>,
);

const PERMISSION_KEYS = Object.keys({ optionId: true, client: true } satisfies Record<keyof PermissionAnswer, true>);

const ACCEPT_KEYS = Object.keys({ action: true, content: true, client: true } satisfies Record<keyof Accept, true>);

const DECLINE_KEYS = Object.keys({ action: true, client: true } satisfies Record<keyof Decline, true>);

const OPTION_KEYS = Object.keys(
  { configId: true, value: true, client: true } satisfies Record<keyof ChatOptionChange, true>,
);

const SEEN_KEYS = Object.keys({ seq: true, client: true } satisfies Record<keyof ChatSeenInput, true>);

const RENAME_KEYS = Object.keys({ title: true, client: true } satisfies Record<keyof ProjectChatRenameInput, true>);

type FindChat = (request: HandlerRequest) => Promise<AnyLiveChat>;

type PerChatRoutes = Record<
  "read" | "events" | "message" | "cancel" | "permission" | "question" | "option" | "seen" | "inactive",
  Route
>;

/** The chat a path names. Any other text is 0, which `assertChatNumber` refuses as no chat. */
export function chatOf(segment: string): number {
  const chat = Number(segment);
  return CHAT_NUMBER.test(segment) && Number.isSafeInteger(chat) ? chat : 0;
}

function malformed(message: string): DaemonError {
  return new DaemonError("malformed-request", message);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function objectBody(body: unknown): Record<string, unknown> {
  if (!isObject(body)) throw malformed("the request body must be a JSON object");
  return body;
}

/** Refuses a body whose keys are not exactly `keys`. */
function assertKeys(body: Record<string, unknown>, keys: readonly string[]): void {
  const given = Object.keys(body);
  if (given.length !== keys.length || !keys.every((key) => Object.hasOwn(body, key))) {
    throw malformed(`the request body takes exactly the keys ${keys.map((key) => `"${key}"`).join(", ")}`);
  }
}

function clientOf(body: Record<string, unknown>): string {
  const { client } = body;
  if (typeof client !== "string" || client.length < 1 || client.length > CLIENT_MAX_LENGTH) {
    throw malformed(`"client" takes a string of 1 to ${CLIENT_MAX_LENGTH} characters`);
  }
  return client;
}

function isQuestionValue(value: unknown): value is QuestionValue {
  if (Array.isArray(value)) return value.every((item) => typeof item === "string");
  return typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}

function messageOf(body: Record<string, unknown>): IncomingMessage {
  const files = Object.hasOwn(body, "files") ? readFiles(body.files) : [];
  const { text } = body;
  if (files.length > 0 && typeof text !== "string") throw malformed('"text" takes a string');
  if (typeof text !== "string" || (files.length === 0 && !/\S/.test(text))) {
    throw malformed('"text" takes a string with at least one character that is not whitespace');
  }
  return { text, client: clientOf(body), ...(files.length === 0 ? {} : { files }) };
}

function readMessage(raw: unknown): IncomingMessage {
  const body = objectBody(raw);
  if (!Object.keys(body).every((key) => MESSAGE_KEYS.includes(key))) {
    throw malformed('the request body takes the keys "text", "client", and optionally "files"');
  }
  return messageOf(body);
}

function isFilled(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function startOptionsOf(options: unknown): Record<string, string> {
  const entries = isObject(options) ? Object.entries(options) : undefined;
  if (entries === undefined || entries.length > START_OPTIONS_MAX || !entries.every(([key, value]) => key !== "" && isFilled(value))) {
    throw malformed(`"options" takes an object of at most ${START_OPTIONS_MAX} entries, each a non-empty string by a non-empty key`);
  }
  return Object.fromEntries(entries) as Record<string, string>;
}

function agentOf(agent: unknown): ChatAgent {
  if (typeof agent !== "string" || !isChatAgent(agent)) {
    throw malformed('"agent" takes the name of an agent that Tasma knows');
  }
  return agent;
}

/** Empty `options` are the same as none. */
function readProjectStart(raw: unknown): ProjectStart {
  const body = objectBody(raw);
  if (!Object.keys(body).every((key) => PROJECT_START_KEYS.includes(key))) {
    throw malformed('the request body takes the keys "text", "client", and optionally "options", "agent" and "files"');
  }
  const message = messageOf(body);
  const options = Object.hasOwn(body, "options") ? startOptionsOf(body.options) : {};
  return {
    ...message,
    ...(Object.keys(options).length === 0 ? {} : { options }),
    ...(Object.hasOwn(body, "agent") ? { agent: agentOf(body.agent) } : {}),
  };
}

function readCancel(raw: unknown): ChatCancelInput {
  const body = objectBody(raw);
  assertKeys(body, CANCEL_KEYS);
  return { client: clientOf(body) };
}

function restartOf(restart: unknown): boolean {
  if (typeof restart !== "boolean") throw malformed('"restart" takes true or false');
  return restart;
}

function readStart(raw: unknown): ChatStartInput {
  const body = objectBody(raw);
  if (!Object.keys(body).every((key) => START_KEYS.includes(key))) {
    throw malformed('the request body takes the key "client", and optionally "restart" and "agent"');
  }
  return {
    client: clientOf(body),
    ...(Object.hasOwn(body, "restart") ? { restart: restartOf(body.restart) } : {}),
    ...(Object.hasOwn(body, "agent") ? { agent: agentOf(body.agent) } : {}),
  };
}

function readPermissionAnswer(raw: unknown): PermissionAnswer {
  const body = objectBody(raw);
  assertKeys(body, PERMISSION_KEYS);
  const { optionId } = body;
  if (typeof optionId !== "string" || optionId === "") throw malformed('"optionId" takes a non-empty string');
  return { optionId, client: clientOf(body) };
}

function readQuestionAnswer(raw: unknown): QuestionAnswer {
  const body = objectBody(raw);
  const { action } = body;
  if (action === "decline") {
    assertKeys(body, DECLINE_KEYS);
    return { action, client: clientOf(body) };
  }
  if (action !== "accept") throw malformed('"action" takes "accept" or "decline"');
  assertKeys(body, ACCEPT_KEYS);
  const { content } = body;
  if (!isObject(content) || !Object.values(content).every(isQuestionValue)) {
    throw malformed('"content" takes an object whose values are strings, numbers, booleans or arrays of strings');
  }
  return { action, content: content as Accept["content"], client: clientOf(body) };
}

function readOptionChange(raw: unknown): ChatOptionChange {
  const body = objectBody(raw);
  assertKeys(body, OPTION_KEYS);
  const { configId, value } = body;
  if (typeof configId !== "string" || configId === "") throw malformed('"configId" takes a non-empty string');
  if (typeof value !== "string" || value === "") throw malformed('"value" takes a non-empty string');
  return { configId, value, client: clientOf(body) };
}

function readSeenInput(raw: unknown): ChatSeenInput {
  const body = objectBody(raw);
  assertKeys(body, SEEN_KEYS);
  const { seq } = body;
  if (typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) throw malformed('"seq" takes a non-negative integer');
  return { seq, client: clientOf(body) };
}

function readRename(raw: unknown): ProjectChatRenameInput {
  const body = objectBody(raw);
  assertKeys(body, RENAME_KEYS);
  if (typeof body.title !== "string") throw malformed('"title" takes a string');
  const title = body.title.trim();
  if (title === "") throw malformed('"title" takes at least one character that is not whitespace');
  if (/[\r\n]/.test(title)) throw malformed('"title" takes no line break');
  if (Array.from(title).length > TITLE_LENGTH) throw malformed(`"title" takes at most ${TITLE_LENGTH} characters`);
  return { title, client: clientOf(body) };
}

/**
 * The entries after `after`, or a hold until the next one. The check of the
 * `seq` and the start of the wait run in one synchronous step, so an append
 * between them is never lost.
 */
async function readAfter(find: () => Promise<AnyLiveChat>, after: number): Promise<ChatEventsReply> {
  let live = await find();
  if (after === live.chat.seq) {
    await live.wait();
    live = await find();
  }
  const { seq } = live.chat;
  if (after > seq) return { reset: true, cursor: 0 };
  if (after === seq) return { cursor: after, entries: [] };
  // Never empty: the log gives at least one entry where one exists.
  const entries = await live.read(after, CHAT_REPLY_BYTES);
  return { cursor: entries.at(-1)!.seq, entries };
}

export function chatRoutes(chats: ChatRegistry, runner: ChatRunner, starts: StepChats): RouteEntry[] {
  function perChatRoutes(find: FindChat, names: PerChatRoutes): RouteEntry[] {
    /**
     * Checks the query and the body before it gets the chat, and answers the
     * chat after the command, with the diagnostics that the command gives.
     */
    function command<T>(
      read: (body: unknown) => T,
      run: (live: AnyLiveChat, input: T, request: HandlerRequest) => Promise<Diagnostic[] | void>,
    ) {
      return async (request: HandlerRequest): Promise<Success<Chat | ProjectChat>> => {
        assertNoQuery(request.query);
        const input = read(request.body);
        const live = await find(request);
        const diagnostics = (await run(live, input, request)) ?? [];
        return { data: live.chat, diagnostics };
      };
    }

    return [
      {
        route: names.read,
        handler: async (request): Promise<Success<Chat | ProjectChat>> => {
          assertNoQuery(request.query);
          const live = await find(request);
          return { data: live.chat, diagnostics: live.diagnostics };
        },
      },
      {
        route: names.events,
        // No diagnostics, so a long-poll loop does not get the same finding at each reply.
        handler: async (request): Promise<Success<ChatEventsReply>> => {
          const { after } = readChatEventsQuery(request.query);
          return { data: await readAfter(() => find(request), after), diagnostics: [] };
        },
      },
      {
        route: names.message,
        handler: command(readMessage, async (live, { files, ...message }) => {
          // The files are on disk before the runner writes the `user` event and sends the prompt or the steer.
          const stored = files === undefined ? {} : { files: await live.storeFiles(files) };
          return runner.message(live, { ...message, ...stored });
        }),
      },
      {
        route: names.cancel,
        handler: command(readCancel, (live, input) => runner.cancel(live, input)),
      },
      {
        route: names.permission,
        handler: command(readPermissionAnswer, (live, answer, request) =>
          runner.answerPermission(live, request.params.request!, answer)),
      },
      {
        route: names.question,
        handler: command(readQuestionAnswer, (live, answer, request) =>
          runner.answerQuestion(live, request.params.request!, answer)),
      },
      {
        route: names.option,
        handler: command(readOptionChange, (live, change) => runner.setOption(live, change)),
      },
      {
        route: names.seen,
        handler: command(readSeenInput, (live, input) => live.setSeen(input.seq)),
      },
      {
        route: names.inactive,
        handler: command(readCancel, (live) => live.setInactive()),
      },
    ];
  }

  return [
    {
      route: routes.listChats,
      handler: async (request): Promise<Success<Chat[]>> => {
        assertNoQuery(request.query);
        const listed = await chats.list(request.params.project!, request.params.id!);
        return { data: listed.chats.map((live) => live.chat), diagnostics: listed.diagnostics };
      },
    },
    {
      route: routes.startChat,
      handler: async (request): Promise<Success<ChatStart>> => {
        assertNoQuery(request.query);
        const { client, restart, agent } = readStart(request.body);
        const { project, id } = request.params;
        const start = await starts.start(project!, id!, client, restart === true, agent);
        const { live, started, diagnostics, fallback } = start;
        return { data: { chat: live.chat, started, fallback }, diagnostics };
      },
    },
    {
      route: routes.startProjectChat,
      handler: async (request): Promise<Success<ProjectChatStart>> => {
        assertNoQuery(request.query);
        const input = readProjectStart(request.body);
        const live = await starts.startProject(request.params.project!, input);
        return { data: { chat: live.chat }, diagnostics: live.diagnostics };
      },
    },
    {
      route: routes.renameProjectChat,
      handler: async (request): Promise<Success<ProjectChat>> => {
        assertNoQuery(request.query);
        const { title } = readRename(request.body);
        const live = await chats.getProjectChat(request.params.project!, chatOf(request.params.chat!));
        await live.rename(title);
        return { data: live.chat, diagnostics: [] };
      },
    },
    ...perChatRoutes(
      (request) => chats.get(request.params.project!, request.params.id!, chatOf(request.params.chat!)),
      {
        read: routes.readChat,
        events: routes.readChatEvents,
        message: routes.sendChatMessage,
        cancel: routes.cancelChatTurn,
        permission: routes.answerChatPermission,
        question: routes.answerChatQuestion,
        option: routes.setChatOption,
        seen: routes.markChatSeen,
        inactive: routes.markChatInactive,
      },
    ),
    ...perChatRoutes(
      (request) => chats.getProjectChat(request.params.project!, chatOf(request.params.chat!)),
      {
        read: routes.readProjectChat,
        events: routes.readProjectChatEvents,
        message: routes.sendProjectChatMessage,
        cancel: routes.cancelProjectChatTurn,
        permission: routes.answerProjectChatPermission,
        question: routes.answerProjectChatQuestion,
        option: routes.setProjectChatOption,
        seen: routes.markProjectChatSeen,
        inactive: routes.markProjectChatInactive,
      },
    ),
  ];
}
