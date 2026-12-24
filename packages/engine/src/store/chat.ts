import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { isTimestamp } from "../format/schema.js";
import { isRecord, stringRecord } from "../format/values.js";
import {
  createExclusive,
  createExclusiveDirectory,
  entryAt,
  makeDirectory,
  readRegularFile,
  replaceFile,
} from "./atomic.js";
import { causeOf, errnoOf, fail, pathOf, TaskStoreError } from "./errors.js";
import { type ProjectPaths, projectPaths, taskChatsPath, taskNumber } from "./paths.js";
import { checkChatDirectories, checkChatsDirectory, checkTaskFile, now, openProjectDirectory } from "./store.js";
import type { ProjectOptions, StoreDiagnostic } from "./types.js";

export type ChatAgent = "claude" | "codex";

const AGENTS = {
  claude: true,
  codex: true,
} satisfies Record<ChatAgent, true>;

/**
 * One chat of a task. `task` and `chat` come from the path, so a rename of the
 * project rewrites nothing in the chat files.
 */
export type ChatRecord = {
  task: string;
  chat: number;
  step: string;
  agent: ChatAgent;
  /** The folder the agent works in. */
  folder: string;
  created: string;
  /** The session id of the agent, once the agent gives one. */
  session?: string;
  /** The last value picked in this chat for each config option of the agent, by option id. */
  options?: Record<string, string>;
  /** The `seq` of the last log entry that the user saw in the app. Absent when nobody saw the chat yet. */
  seen?: number;
  /**
   * The `seq` of the last log entry when a client marked the chat as not
   * active, or when the daemon marked a scheduled chat whose agent finished.
   * Absent with no mark.
   */
  inactive?: number;
};

export type ChatInput = { step: string; agent: ChatAgent; folder: string };

/** A change of one field keeps the others. */
export type ChatChange = { session?: string; options?: Record<string, string>; seen?: number; inactive?: number };

export type ChatList = { chats: ChatRecord[]; diagnostics: StoreDiagnostic[] };

export const RECORD_FILE = "chat.json";

export const LOG_FILE = "events.jsonl";

/** A chat number as a directory name: decimal with no leading zero. */
const CHAT_NAME = /^[1-9]\d*$/;

function chatNumber(name: string): number | undefined {
  if (!CHAT_NAME.test(name)) return undefined;
  const number = Number(name);
  return Number.isSafeInteger(number) ? number : undefined;
}

export function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function isSeq(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** What keeps the fields a create states from making a record, or `undefined` when they make one. */
export type InputRule = (value: Record<string, unknown>) => string | undefined;

/** The rule for the name of an agent. */
export function agentFault(value: unknown): string | undefined {
  if (typeof value === "string" && Object.hasOwn(AGENTS, value)) return undefined;
  return `"agent" must be one of ${Object.keys(AGENTS).join(", ")}`;
}

/** The rule for the two fields a chat of a task and a chat of a project both state. */
export function sharedInputFault(value: Record<string, unknown>): string | undefined {
  const fault = agentFault(value.agent);
  if (fault !== undefined) return fault;
  if (!isText(value.folder)) return '"folder" must be a non-empty string';
  return undefined;
}

const taskInputFault: InputRule = (value) => {
  if (!isText(value.step)) return '"step" must be a non-empty string';
  return sharedInputFault(value);
};

function recordFault(value: unknown, inputFault: InputRule): string | undefined {
  if (!isRecord(value)) return "the record of this chat is not a JSON object";
  const fault = inputFault(value);
  if (fault !== undefined) return fault;
  if (!isTimestamp(value.created)) return '"created" must be an ISO 8601 timestamp with a UTC offset';
  if (value.session !== undefined && !isText(value.session)) return '"session" must be a non-empty string';
  return undefined;
}

/** The fields of a record that a chat of a task and a chat of a project share. */
export type SharedFields = Pick<ChatRecord, "agent" | "folder" | "created" | "session" | "options" | "seen" | "inactive">;

export function sharedFieldsOf(stored: Record<string, unknown>): SharedFields {
  const fields: SharedFields = {
    agent: stored.agent as ChatAgent,
    folder: stored.folder as string,
    created: stored.created as string,
  };
  if (stored.session !== undefined) fields.session = stored.session as string;
  const options = stringRecord(stored.options);
  if (options !== undefined) fields.options = options;
  if (isSeq(stored.seen)) fields.seen = stored.seen;
  if (isSeq(stored.inactive)) fields.inactive = stored.inactive;
  return fields;
}

function recordOf(task: string, chat: number, stored: Record<string, unknown>): ChatRecord {
  return { task, chat, step: stored.step as string, ...sharedFieldsOf(stored) };
}

function recordText(stored: Record<string, unknown>): string {
  return `${JSON.stringify(stored, null, 2)}\n`;
}

/** The project and the chats directory of one of its tasks, after the checks every chat call makes. */
export async function openTaskChats(
  options: ProjectOptions,
  task: string,
): Promise<{ paths: ProjectPaths; taskChats: string; exists: boolean }> {
  const paths = projectPaths(options);
  await openProjectDirectory(paths);
  const taskChats = taskChatsPath(paths, task);
  await checkTaskFile(paths, task);
  return { paths, taskChats, exists: await checkChatDirectories(paths, taskChats) };
}

/** The directory of one chat. A number that no chat directory can carry names no chat. */
export function chatDirectory(chats: string, chat: number): string {
  if (!Number.isSafeInteger(chat) || chat < 1) fail("chat-not-found", `${chat} is not a chat number`, chats);
  return join(chats, String(chat));
}

/** The directory of one chat of a task, which a finding about that chat names. */
export function chatPath(options: ProjectOptions, task: string, chat: number): string {
  return chatDirectory(taskChatsPath(projectPaths(options), task), chat);
}

/** The record file of one chat, which a finding about its record names. */
export function chatRecordPath(options: ProjectOptions, task: string, chat: number): string {
  return join(chatPath(options, task, chat), RECORD_FILE);
}

/** Refuses a chat name that holds no directory, a symbolic link included. */
export async function assertChatDirectory(directory: string): Promise<void> {
  const entry = await entryAt(directory);
  if (entry === undefined) fail("chat-not-found", "there is no chat here", directory);
  if (!entry.isDirectory()) fail("chat-unreadable", "the name of this chat holds no directory", directory);
}

/**
 * The record of one chat as the file holds it, unknown keys included. A
 * directory with no record is what an interrupted create leaves, so it is no
 * chat.
 */
export async function readRecord(directory: string, inputFault = taskInputFault): Promise<Record<string, unknown>> {
  await assertChatDirectory(directory);
  const path = join(directory, RECORD_FILE);
  const read = await readRegularFile(path);
  if (read === "absent") fail("chat-not-found", "this chat has no record", path);
  if (read === "irregular") fail("chat-unreadable", "the record of this chat is not a regular file", path);
  let stored: unknown;
  try {
    stored = JSON.parse(read.text);
  } catch (error) {
    fail("chat-unreadable", `the record of this chat is not JSON: ${causeOf(error)}`, path, error);
  }
  const fault = recordFault(stored, inputFault);
  if (fault !== undefined) fail("chat-unreadable", fault, path);
  return stored as Record<string, unknown>;
}

/** The highest chat number one directory holds, 0 for none. Every name counts, a broken chat's too. */
async function highestChat(chats: string): Promise<number> {
  let highest = 0;
  for (const name of await readdir(chats)) highest = Math.max(highest, chatNumber(name) ?? 0);
  return highest;
}

/**
 * Claims the directory of the next chat in one directory of chats. A name taken
 * between the read and the create means another writer claimed it, so the read
 * runs again once, and a second collision reaches the caller.
 */
export async function claimChat(chats: string, readHighest = highestChat): Promise<number> {
  for (let attempt = 0; ; attempt += 1) {
    const chat = (await readHighest(chats)) + 1;
    try {
      await createExclusiveDirectory(join(chats, String(chat)));
      return chat;
    } catch (error) {
      if (errnoOf(error) !== "EEXIST" || attempt > 0) throw error;
    }
  }
}

/**
 * Makes `chats/` and one directory of chats under it. Each directory is checked
 * before the next one is made under it, so a link put in its place never takes
 * the create out of the tree.
 */
export async function makeChatDirectories(paths: ProjectPaths, chats: string, subject?: string): Promise<void> {
  await makeDirectory(paths.chats);
  await checkChatDirectories(paths, chats, subject);
  await makeDirectory(chats);
  await checkChatDirectories(paths, chats, subject);
}

/**
 * Claims the next chat in one directory of chats and writes it. The empty log is
 * written before the record, so every record has a log.
 */
export async function writeNewChat(chats: string, stored: Record<string, unknown>): Promise<number> {
  const chat = await claimChat(chats);
  const directory = join(chats, String(chat));
  await createExclusive(join(directory, LOG_FILE), "");
  await createExclusive(join(directory, RECORD_FILE), recordText(stored));
  return chat;
}

/** Creates the next chat of a task. */
export async function createChat(options: ProjectOptions, task: string, input: ChatInput): Promise<ChatRecord> {
  const { paths, taskChats } = await openTaskChats(options, task);
  const fault = taskInputFault(input);
  if (fault !== undefined) fail("field-required", fault);
  await makeChatDirectories(paths, taskChats);
  const stored = { step: input.step, agent: input.agent, folder: input.folder, created: now() };
  return { task, chat: await writeNewChat(taskChats, stored), ...stored };
}

export async function readChat(options: ProjectOptions, task: string, chat: number): Promise<ChatRecord> {
  const { taskChats } = await openTaskChats(options, task);
  return recordOf(task, chat, await readRecord(chatDirectory(taskChats, chat)));
}

/** One chat as `listChats` gives it. A chat the list leaves out is refused as its finding states. */
export async function readListedChat(options: ProjectOptions, task: string, chat: number): Promise<ChatRecord> {
  const { taskChats } = await openTaskChats(options, task);
  return readListed(chatDirectory(taskChats, chat), task, chat);
}

async function readListed(directory: string, task: string, chat: number): Promise<ChatRecord> {
  const record = recordOf(task, chat, await readRecord(directory));
  await checkListedLog(directory);
  return record;
}

/** Refuses a chat whose event log no open would take, so a list leaves it out. */
export async function checkListedLog(directory: string): Promise<void> {
  const log = join(directory, LOG_FILE);
  const entry = await entryAt(log);
  if (entry?.isFile() !== true || entry.nlink !== 1) {
    fail("chat-unreadable", "the event log of this chat is missing, or is not a regular file with one name", log);
  }
}

/** The finding that leaves one chat out of a list, for a refusal and for a fault of the filesystem alike. */
export function chatFinding(error: unknown, directory: string): StoreDiagnostic {
  const message = error instanceof TaskStoreError ? error.description : `this chat cannot be read: ${causeOf(error)}`;
  return { code: "chat-file-unreadable", message, path: pathOf(error) ?? directory };
}

/**
 * Every chat of a task, in chat number order. A chat that `readChat` or
 * `openChatLog` would refuse is left out and reported, so one broken chat never
 * fails the list of its task.
 */
export async function listChats(options: ProjectOptions, task: string): Promise<ChatList> {
  const { taskChats, exists } = await openTaskChats(options, task);
  return exists ? readTaskChats(taskChats, task) : { chats: [], diagnostics: [] };
}

/**
 * Every chat of every task of a project, under the rules of `listChats`, the
 * tasks in no fixed order. No task file is read, so a chat whose task is gone
 * is listed too. A directory of the chats of one task that cannot be read is
 * left out and reported, as one broken chat is.
 */
export async function listAllTaskChats(options: ProjectOptions): Promise<ChatList> {
  const paths = projectPaths(options);
  await openProjectDirectory(paths);
  const list: ChatList = { chats: [], diagnostics: [] };
  if (!(await checkChatsDirectory(paths))) return list;
  for (const name of await readdir(paths.chats)) {
    const task = `${paths.project}-${name}`;
    if (taskNumber(paths.project, `${task}.md`) === undefined) continue;
    const found = await readOrReportTaskChats(join(paths.chats, name), task);
    list.chats.push(...found.chats);
    list.diagnostics.push(...found.diagnostics);
  }
  return list;
}

async function readOrReportTaskChats(taskChats: string, task: string): Promise<ChatList> {
  let message;
  try {
    if ((await entryAt(taskChats))?.isDirectory() === true) return await readTaskChats(taskChats, task);
    message = "the name of the chats of this task holds no directory";
  } catch (error) {
    message = `the chats of this task cannot be read: ${causeOf(error)}`;
  }
  return { chats: [], diagnostics: [{ code: "chat-file-unreadable", message, path: taskChats }] };
}

function readTaskChats(taskChats: string, task: string): Promise<ChatList> {
  return readChats(taskChats, (directory, chat) => readListed(directory, task, chat));
}

/**
 * Every chat of one directory of chats that `read` gives, in chat number order.
 * A chat that `read` refuses is left out and reported.
 */
export async function readChats<T>(
  chats: string,
  read: (directory: string, chat: number) => Promise<T>,
): Promise<{ chats: T[]; diagnostics: StoreDiagnostic[] }> {
  const list: { chats: T[]; diagnostics: StoreDiagnostic[] } = { chats: [], diagnostics: [] };
  const numbers = (await readdir(chats)).map(chatNumber).filter((chat) => chat !== undefined);
  for (const chat of numbers.sort((a, b) => a - b)) {
    const directory = join(chats, String(chat));
    try {
      list.chats.push(await read(directory, chat));
    } catch (error) {
      list.diagnostics.push(chatFinding(error, directory));
    }
  }
  return list;
}

/** A change with each field checked, its options holding their string values alone. */
export function checkChange(change: ChatChange): ChatChange {
  if (change.session !== undefined && !isText(change.session)) {
    fail("field-required", '"session" must be a non-empty string');
  }
  const options = change.options === undefined ? undefined : stringRecord(change.options);
  if (change.options !== undefined && options === undefined) fail("field-required", '"options" must be an object');
  if (change.seen !== undefined && !isSeq(change.seen)) fail("field-required", '"seen" must be a whole number of 0 or more');
  if (change.inactive !== undefined && !isSeq(change.inactive)) {
    fail("field-required", '"inactive" must be a whole number of 0 or more');
  }
  return { session: change.session, options, seen: change.seen, inactive: change.inactive };
}

/** Writes a checked change onto the record of one chat, which keeps every field and key the change does not name. */
export async function applyChange(
  directory: string,
  change: ChatChange & { title?: string; named?: true; limitResetsAt?: string | null },
  inputFault?: InputRule,
): Promise<Record<string, unknown>> {
  const stored = await readRecord(directory, inputFault);
  if (change.title !== undefined) stored.title = change.title;
  if (change.named !== undefined) stored.named = change.named;
  if (change.session !== undefined) stored.session = change.session;
  if (change.options !== undefined) stored.options = change.options;
  if (change.seen !== undefined) stored.seen = change.seen;
  if (change.inactive !== undefined) stored.inactive = change.inactive;
  if (change.limitResetsAt === null) delete stored.limitResetsAt;
  else if (change.limitResetsAt !== undefined) stored.limitResetsAt = change.limitResetsAt;
  await replaceFile(join(directory, RECORD_FILE), recordText(stored));
  return stored;
}

export async function updateChat(
  options: ProjectOptions,
  task: string,
  chat: number,
  change: ChatChange,
): Promise<ChatRecord> {
  const { taskChats } = await openTaskChats(options, task);
  const checked = checkChange(change);
  return recordOf(task, chat, await applyChange(chatDirectory(taskChats, chat), checked));
}
