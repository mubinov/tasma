// The files of chat messages, stored in the folder of their chat at
// `attachments/<id>/<name>`. The agent of the chat can write to this folder, so
// a read takes nothing on disk on trust: no symbolic link, no second name of a
// file, no file over the limit of the caller.

import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { type FileHandle, realpath } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  createConfined,
  createExclusiveDirectory,
  discardDirectory,
  entryAt,
  makeDirectory,
  openConfinedEntry,
} from "./atomic.js";
import { assertChatDirectory, chatDirectory, chatPath, openTaskChats } from "./chat.js";
import { causeOf, fail } from "./errors.js";
import { openProjectChats, projectChatPath } from "./project-chat.js";
import type { ProjectOptions } from "./types.js";

export type StoredAttachment = { id: string; name: string; path: string };

const ATTACHMENTS = "attachments";

/** A lowercase UUID of version 4, the form of `randomUUID`. */
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** The longest file name on APFS. */
const NAME_BYTES = 255;

/**
 * A character a stored name does not hold. A lone surrogate is written to disk
 * as U+FFFD, so the name on disk would not be the name given back.
 */
function unsafe(character: string): boolean {
  const code = character.codePointAt(0)!;
  return character === "/" || character === "\\" || code < 0x20 || code === 0x7f || (code >= 0xd800 && code <= 0xdfff);
}

/** The longest start of `text` that fits in `budget` UTF-8 bytes, cut between characters. */
function cutTo(text: string, budget: number): string {
  let kept = "";
  let used = 0;
  for (const character of text) {
    used += Buffer.byteLength(character);
    if (used > budget) break;
    kept += character;
  }
  return kept;
}

function cutName(name: string): string {
  if (Buffer.byteLength(name) <= NAME_BYTES) return name;
  const dot = name.lastIndexOf(".");
  const [stem, extension] = dot < 0 ? [name, ""] : [name.slice(0, dot), name.slice(dot)];
  const cut = cutTo(stem, NAME_BYTES - Buffer.byteLength(extension));
  return cut === "" ? cutTo(name, NAME_BYTES) : `${cut}${extension}`;
}

function storedName(name: string): string {
  const cut = cutName([...name].map((character) => (unsafe(character) ? "_" : character)).join(""));
  return cut === "" || cut === "." || cut === ".." ? "file" : cut;
}

/** Refuses an id or a name that no write gives, before any path is built from it. */
function assertForm(id: string, name: string): void {
  if (!ID.test(id) || storedName(name) !== name) fail("attachment-not-found", "there is no attachment with this id and name");
}

/** The folder of one chat, after the checks of a chat read. */
async function openChat(options: ProjectOptions, task: string | undefined, chat: number): Promise<string> {
  const chats = task === undefined
    ? (await openProjectChats(options)).projectChats
    : (await openTaskChats(options, task)).taskChats;
  const directory = chatDirectory(chats, chat);
  await assertChatDirectory(directory);
  return directory;
}

/**
 * A path under the attachments folder, for a confined open: the folders above it
 * are resolved, because the tree can stand behind a symbolic link.
 */
async function confinedPath(attachments: string, id: string, name: string): Promise<string> {
  return join(await realpath(dirname(attachments)), ATTACHMENTS, id, name);
}

/** At most `size` bytes from the start of the file, never more than it holds. */
async function readUpTo(handle: FileHandle, size: number): Promise<Uint8Array> {
  const bytes = new Uint8Array(size);
  let filled = 0;
  while (filled < size) {
    const { bytesRead } = await handle.read(bytes, filled, size - filled, filled);
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  return bytes.subarray(0, filled);
}

/** Stores one file of a chat under a new id. `task` is `undefined` for a project chat. */
export async function writeAttachment(
  options: ProjectOptions,
  task: string | undefined,
  chat: number,
  input: { name: string; bytes: Uint8Array },
): Promise<StoredAttachment> {
  const attachments = await attachmentsDirectory(options, task, chat);
  const id = randomUUID();
  const name = storedName(input.name);
  const folder = join(attachments, id);
  await createExclusiveDirectory(folder);
  try {
    await createConfined(await confinedPath(attachments, id, name), input.bytes);
  } catch (error) {
    await discardDirectory(folder);
    throw error;
  }
  return { id, name, path: join(folder, name) };
}

/** The absolute path of a stored file, built with no read of the disk. */
export function attachmentPath(
  options: ProjectOptions,
  task: string | undefined,
  chat: number,
  id: string,
  name: string,
): string {
  assertForm(id, name);
  const chatFolder = task === undefined ? projectChatPath(options, chat) : chatPath(options, task, chat);
  return join(chatFolder, ATTACHMENTS, id, name);
}

/** The bytes of a stored file of at most `limit` bytes. */
export async function readAttachment(
  options: ProjectOptions,
  task: string | undefined,
  chat: number,
  id: string,
  name: string,
  limit: number,
): Promise<Uint8Array> {
  assertForm(id, name);
  const path = await confinedPath(join(await openChat(options, task, chat), ATTACHMENTS), id, name);
  let opened;
  try {
    opened = await openConfinedEntry(path);
  } catch (error) {
    // A file at a folder of the path, a socket at the file, a mode that refuses the read.
    fail("attachment-unreadable", `this attachment cannot be opened: ${causeOf(error)}`, path, error);
  }
  if (opened === "absent") fail("attachment-not-found", "there is no attachment here", path);
  if (opened === "irregular") {
    fail("attachment-unreadable", "this attachment is no regular file, or a symbolic link stands on its path", path);
  }
  const { handle, entry } = opened;
  try {
    if (entry.nlink !== 1) fail("attachment-unreadable", "this attachment has more than one name", path);
    if (entry.size > limit) fail("attachment-unreadable", `this attachment is over the limit of ${limit} bytes`, path);
    return await readUpTo(handle, entry.size);
  } finally {
    await handle.close();
  }
}

/** The attachments folder of a chat, made when it is absent. */
export async function attachmentsDirectory(
  options: ProjectOptions,
  task: string | undefined,
  chat: number,
): Promise<string> {
  const directory = join(await openChat(options, task, chat), ATTACHMENTS);
  await makeDirectory(directory);
  if ((await entryAt(directory))?.isDirectory() !== true) {
    fail("attachment-unreadable", "the name of the attachments of this chat holds no directory", directory);
  }
  return directory;
}
