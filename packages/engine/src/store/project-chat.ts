import { join } from "node:path";
import { isTimestamp } from "../format/schema.js";
import { isRecord } from "../format/values.js";
import { entryAt } from "./atomic.js";
import {
  applyChange,
  type ChatAgent,
  type ChatChange,
  chatDirectory,
  checkChange,
  checkListedLog,
  type InputRule,
  isText,
  makeChatDirectories,
  readChats,
  readRecord,
  RECORD_FILE,
  type SharedFields,
  sharedFieldsOf,
  sharedInputFault,
  writeNewChat,
} from "./chat.js";
import { causeOf, fail } from "./errors.js";
import { type ProjectPaths, projectChatsPath, projectPaths } from "./paths.js";
import { checkChatDirectories, checkChatsDirectory, now, openProjectDirectory } from "./store.js";
import type { ProjectOptions, StoreDiagnostic } from "./types.js";

/** The schedule that started a chat of a project. */
export type ProjectChatSchedule = {
  id: number;
  /** The name of the schedule at the time of the run. */
  name: string;
  /** The run time of the schedule, not the time of the start of the chat. */
  at: string;
};

/**
 * One chat of a project that belongs to no task. `chat` comes from the path and
 * the record holds no tag, so a rename of the project rewrites nothing in the
 * chat files.
 */
export type ProjectChatRecord = {
  chat: number;
  title: string;
  /** Present when the user gave the title. */
  named?: true;
  /**
   * The reset time of the usage limit of the chat at the last move of `seen`.
   * Absent when the chat had no limit with a reset time then, or when that
   * reset time is not an ISO 8601 timestamp with a UTC offset.
   */
  limitResetsAt?: string;
  /** Absent when no schedule started the chat, or when the stored value is damaged. */
  schedule?: ProjectChatSchedule;
} & SharedFields;

/** `null` of `limitResetsAt` removes it. */
export type ProjectChatChange = ChatChange & { title?: string; named?: true; limitResetsAt?: string | null };

export type ProjectChatInput = {
  title: string;
  agent: ChatAgent;
  folder: string;
  options?: Readonly<Record<string, string>>;
  schedule?: ProjectChatSchedule;
};

export type ProjectChatList = { chats: ProjectChatRecord[]; diagnostics: StoreDiagnostic[] };

const SUBJECT = "the project chats directory of this project";

export const projectInputFault: InputRule = (value) => {
  if (!isText(value.title)) return '"title" must be a non-empty string';
  return sharedInputFault(value);
};

function scheduleOf(stored: unknown): ProjectChatSchedule | undefined {
  if (!isRecord(stored)) return undefined;
  const { id, name, at } = stored;
  if (!Number.isSafeInteger(id) || (id as number) < 1 || !isText(name) || !isTimestamp(at)) return undefined;
  return { id: id as number, name, at: at as string };
}

function recordOf(chat: number, stored: Record<string, unknown>): ProjectChatRecord {
  const record: ProjectChatRecord = { chat, title: stored.title as string, ...sharedFieldsOf(stored) };
  if (stored.named === true) record.named = true;
  if (isTimestamp(stored.limitResetsAt)) record.limitResetsAt = stored.limitResetsAt as string;
  const schedule = scheduleOf(stored.schedule);
  if (schedule !== undefined) record.schedule = schedule;
  return record;
}

/** The project and the directory of its project chats, after the checks every project chat call makes. */
export async function openProjectChats(
  options: ProjectOptions,
): Promise<{ paths: ProjectPaths; projectChats: string }> {
  const paths = projectPaths(options);
  await openProjectDirectory(paths);
  const projectChats = projectChatsPath(paths);
  await checkChatDirectories(paths, projectChats, SUBJECT);
  return { paths, projectChats };
}

/** The directory of one project chat, which a finding about that chat names. */
export function projectChatPath(options: ProjectOptions, chat: number): string {
  return chatDirectory(projectChatsPath(projectPaths(options)), chat);
}

/** The record file of one project chat, which a finding about its record names. */
export function projectChatRecordPath(options: ProjectOptions, chat: number): string {
  return join(projectChatPath(options, chat), RECORD_FILE);
}

/** Creates the next chat of a project. Its number counts apart from the chats of the tasks. */
export async function createProjectChat(options: ProjectOptions, input: ProjectChatInput): Promise<ProjectChatRecord> {
  const { paths, projectChats } = await openProjectChats(options);
  const fault = projectInputFault(input);
  if (fault !== undefined) fail("field-required", fault);
  await makeChatDirectories(paths, projectChats, SUBJECT);
  const { title, agent, folder, options: picks, schedule } = input;
  const stored = {
    title,
    agent,
    folder,
    created: now(),
    ...(picks === undefined ? {} : { options: picks }),
    ...(schedule === undefined ? {} : { schedule }),
  };
  return { chat: await writeNewChat(projectChats, stored), ...stored };
}

export async function readProjectChat(options: ProjectOptions, chat: number): Promise<ProjectChatRecord> {
  const { projectChats } = await openProjectChats(options);
  return recordOf(chat, await readRecord(chatDirectory(projectChats, chat), projectInputFault));
}

/** One chat as `listProjectChats` gives it. A chat the list leaves out is refused as its finding states. */
export async function readListedProjectChat(options: ProjectOptions, chat: number): Promise<ProjectChatRecord> {
  const { projectChats } = await openProjectChats(options);
  return readListed(chatDirectory(projectChats, chat), chat);
}

async function readListed(directory: string, chat: number): Promise<ProjectChatRecord> {
  const record = recordOf(chat, await readRecord(directory, projectInputFault));
  await checkListedLog(directory);
  return record;
}

/**
 * Every chat of a project that belongs to no task, in chat number order, under
 * the rules of `listChats`. A `chats/project` that is no directory or cannot be
 * read is left out and reported, as `listAllTaskChats` reports the chats of one
 * task, so a caller keeps the chats of the tasks.
 */
export async function listProjectChats(options: ProjectOptions): Promise<ProjectChatList> {
  const paths = projectPaths(options);
  await openProjectDirectory(paths);
  if (!(await checkChatsDirectory(paths))) return { chats: [], diagnostics: [] };
  const projectChats = projectChatsPath(paths);
  const entry = await entryAt(projectChats);
  if (entry === undefined) return { chats: [], diagnostics: [] };
  let message;
  if (entry.isDirectory()) {
    try {
      return await readChats(projectChats, readListed);
    } catch (error) {
      message = `the project chats of this project cannot be read: ${causeOf(error)}`;
    }
  } else {
    message = "the name of the project chats of this project holds no directory";
  }
  return { chats: [], diagnostics: [{ code: "chat-file-unreadable", message, path: projectChats }] };
}

export async function updateProjectChat(
  options: ProjectOptions,
  chat: number,
  change: ProjectChatChange,
): Promise<ProjectChatRecord> {
  const { projectChats } = await openProjectChats(options);
  const { title, named, limitResetsAt } = change;
  if (title !== undefined && !isText(title)) fail("field-required", '"title" must be a non-empty string');
  if (limitResetsAt !== undefined && limitResetsAt !== null && !isTimestamp(limitResetsAt)) {
    fail("field-required", '"limitResetsAt" must be an ISO 8601 timestamp with a UTC offset');
  }
  const checked = { ...checkChange(change), title, named, limitResetsAt };
  return recordOf(chat, await applyChange(chatDirectory(projectChats, chat), checked, projectInputFault));
}
