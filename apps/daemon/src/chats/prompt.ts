// The content blocks that take the messages of a chat to the agent: one text
// block, each image as an image, and each text file as a link to its stored
// copy, which the agent reads with its own tools.

import { Buffer } from "node:buffer";
import { pathToFileURL } from "node:url";
import type { ContentBlock } from "@agentclientprotocol/sdk";
import { attachmentPath } from "@tasma/engine";
import type { ProjectOptions, readAttachment } from "@tasma/engine";
import { ATTACHMENT_LIMITS, attachmentKind } from "@tasma/protocol";
import type { ChatFile } from "@tasma/protocol";
import { causeOf } from "../http/failure.js";

/** A message that the agent has not got: its text, and the stored files that its `user` event names. */
export type UnsentMessage = { readonly text: string; readonly files?: readonly ChatFile[] };

/**
 * The most UTF-8 bytes of the JSON of the `prompt` array of one prompt or
 * steer. The ACP SDK of the agent closes the connection at a line over 32 MiB.
 */
export const PROMPT_BUDGET = 32 * 1024 * 1024 - 64 * 1024;

/** The chat whose stored files the blocks name. */
export type PromptPlace = {
  options: ProjectOptions;
  /** `undefined` for a project chat. */
  task: string | undefined;
  chat: number;
  read: typeof readAttachment;
};

/**
 * The blocks of a prompt, the number of messages from the start of the list
 * that they hold, and a line for each file of these messages that does not go
 * as it is.
 */
export type Prompt = { blocks: ContentBlock[]; count: number; faults: string[] };

/** A file of a message with the link to its stored copy, which replaces an image in a message over the budget. */
type Linked = { file: ChatFile; link: ContentBlock };

const SEPARATOR = "\n\n";

/** The UTF-8 bytes of the JSON of `blocks`. */
export function blocksSize(blocks: readonly ContentBlock[]): number {
  return Buffer.byteLength(JSON.stringify(blocks));
}

/** The UTF-8 bytes of `text` inside a JSON string, with no quotes. */
function jsonBytes(text: string): number {
  return Buffer.byteLength(JSON.stringify(text)) - 2;
}

/** The UTF-8 bytes of the JSON of `blocks` in an array, each with the comma or the bracket after it. */
function itemsBytes(blocks: readonly ContentBlock[]): number {
  return blocks.reduce((sum, block) => sum + Buffer.byteLength(JSON.stringify(block)) + 1, 0);
}

const EMPTY_TEXT_BYTES = itemsBytes([{ type: "text", text: "" }]);

const SEPARATOR_BYTES = jsonBytes(SEPARATOR);

/** As `itemsBytes`, for a text block of `count` texts that are not empty, whose JSON strings hold `bytes`. */
function textBytes(count: number, bytes: number): number {
  return count === 0 ? 0 : EMPTY_TEXT_BYTES + bytes + (count - 1) * SEPARATOR_BYTES;
}

/** As `itemsBytes`, for an image block of `file` whose bytes are the size of the stored file. */
function storedImageBytes(file: ChatFile): number {
  return itemsBytes([{ type: "image", data: "", mimeType: file.mediaType }]) + 4 * Math.ceil(file.size / 3);
}

/** The files of a message that have a stored form, each with its link. A file with none gets a line in `faults`. */
function linked(place: PromptPlace, files: readonly ChatFile[] | undefined, faults: string[]): Linked[] {
  const { options, task, chat } = place;
  return (files ?? []).flatMap((file) => {
    let uri;
    try {
      uri = pathToFileURL(attachmentPath(options, task, chat, file.id, file.name)).href;
    } catch (error) {
      faults.push(`the file ${file.name} of a message does not go to the agent: ${causeOf(error)}`);
      return [];
    }
    const mimeType = file.kind === "text" ? "text/plain" : file.mediaType;
    return [{ file, link: { type: "resource_link", uri, name: file.name, mimeType, size: file.size } }];
  });
}

/**
 * The image block of the bytes of the file, or its link and a line in
 * `faults` when they are not an image. Never throws.
 */
async function imageBlock(place: PromptPlace, { file, link }: Linked, faults: string[]): Promise<ContentBlock> {
  const asLink = (cause: string): ContentBlock => {
    faults.push(`the image ${file.name} goes to the agent as a link: ${cause}`);
    return link;
  };
  let bytes;
  try {
    // The agent can write to the folder of the file, so the kind comes from the bytes.
    bytes = await place.read(place.options, place.task, place.chat, file.id, file.name, ATTACHMENT_LIMITS.image);
  } catch (error) {
    return asLink(causeOf(error));
  }
  const found = attachmentKind(bytes);
  if (found?.kind !== "image") return asLink("its bytes are not an image of an accepted type");
  return { type: "image", data: Buffer.from(bytes).toString("base64"), mimeType: found.mediaType };
}

/**
 * The block of each file, or `undefined` when they do not fit in `room`
 * bytes. An image that its stored size does not fit is not read.
 */
async function fileBlocks(
  place: PromptPlace,
  files: readonly Linked[],
  room: number,
  faults: string[],
): Promise<ContentBlock[] | undefined> {
  const blocks: ContentBlock[] = [];
  let left = room;
  for (const one of files) {
    if (one.file.kind === "image" && storedImageBytes(one.file) > left) return undefined;
    const block = one.file.kind === "image" ? await imageBlock(place, one, faults) : one.link;
    blocks.push(block);
    left -= itemsBytes([block]);
  }
  return left < 0 ? undefined : blocks;
}

/**
 * The prompt of the first messages of the list that fit in `budget` together,
 * and at least of the first one: a text block with `note` and the texts that
 * are not empty, when there is one, and then the files of each message in
 * order. When the first message alone is over the budget, its images go as
 * links. Never throws.
 */
export async function buildPrompt(
  messages: readonly UnsentMessage[],
  note: string | undefined,
  place: PromptPlace,
  budget: number,
): Promise<Prompt> {
  const parts = note === undefined ? [] : [note];
  let partBytes = note === undefined ? 0 : jsonBytes(note);
  const taken: ContentBlock[] = [];
  let takenBytes = 0;
  let count = 0;
  const takenFaults: string[] = [];
  for (const { text, files } of messages) {
    const faults: string[] = [];
    const links = linked(place, files, faults);
    const ownBytes = jsonBytes(text);
    const textCount = text === "" ? parts.length : parts.length + 1;
    // The opening bracket, and each block with the comma or the closing bracket after it.
    const room = budget - 1 - textBytes(textCount, partBytes + ownBytes) - takenBytes;
    let blocks = await fileBlocks(place, links, room, faults);
    if (blocks === undefined) {
      if (count > 0) break;
      blocks = links.map(({ link }) => link);
    }
    takenFaults.push(...faults);
    if (text !== "") parts.push(text);
    partBytes += ownBytes;
    taken.push(...blocks);
    takenBytes += itemsBytes(blocks);
    count += 1;
  }
  const joined = parts.join(SEPARATOR);
  return {
    blocks: [...(joined === "" ? [] : [{ type: "text", text: joined } as const]), ...taken],
    count,
    faults: takenFaults,
  };
}
