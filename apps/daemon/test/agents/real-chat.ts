// The log reads and the waits of a chat with a real agent, and a message with
// an image and a text file for it.

import { Buffer } from "node:buffer";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { crc32, deflateSync } from "node:zlib";
import type { ChatEvent } from "@tasma/protocol";
import type { AnyLiveChat } from "../../src/chats/registry.js";
import type { UserMessage } from "../../src/chats/runner.js";
import { logOf, storeFile } from "../helpers.js";

export const TURN_MS = 120_000;

/** The word in the text file of `filesMessage`. */
export const CODE_WORD = "marigold";

function pngChunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, "latin1"), data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** A PNG file of 64 × 64 red pixels. */
function redPng(): Buffer {
  const size = 64;
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  // A bit depth of 8, and the colour type RGB.
  header.writeUInt8(8, 8);
  header.writeUInt8(2, 9);
  const row = Buffer.concat([Buffer.from([0]), Buffer.alloc(size * 3, Buffer.from([0xff, 0, 0]))]);
  const pixels = deflateSync(Buffer.concat(Array.from({ length: size }, () => row)));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", header),
    pngChunk("IDAT", pixels),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * Stores a red image and a text file that holds `CODE_WORD` in chat 1 of
 * ALPHA-1, and gives the message that names them.
 */
export async function filesMessage(root: string): Promise<UserMessage> {
  return {
    text: "Reply with the colour of the image and the word in the file.",
    client: "test",
    files: [
      await storeFile(root, "square.png", redPng()),
      await storeFile(root, "code word.txt", Buffer.from(`The code word is ${CODE_WORD}.\n`)),
    ],
  };
}

/** Whether a process whose command line holds `text` runs. */
export async function runs(text: string): Promise<boolean> {
  try {
    await promisify(execFile)("pgrep", ["-f", text]);
    return true;
  } catch {
    return false;
  }
}

/** Waits until the log holds `turns` turn ends, or a failure, and gives the log. */
export async function turnsEnded(live: AnyLiveChat, turns: number): Promise<ChatEvent[]> {
  let log: ChatEvent[] = [];
  const ended = () => log.filter((event) => event.kind === "turn-end").length >= turns;
  const deadline = Date.now() + TURN_MS;
  while (!ended() && log.at(-1)?.kind !== "failed" && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    log = await logOf(live);
  }
  return log;
}

/** Waits until `holds` gives true, for up to `ms`, and gives its last result. */
export async function within(ms: number, holds: () => boolean | Promise<boolean>): Promise<boolean> {
  const deadline = Date.now() + ms;
  let result = await holds();
  while (!result && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    result = await holds();
  }
  return result;
}

/**
 * The last event of `log` that is not an update. After the first turn the
 * adapter can send the title of the session, so an update can follow `turn-end`.
 */
export function lastNonUpdate(log: ChatEvent[]): ChatEvent | undefined {
  return log.findLast((event) => event.kind !== "update");
}

/** The message that starts two background subagents, each of which runs `command`. */
export function subagentsPrompt(command: string): string {
  return [
    "Start 2 subagents in the background, and end your turn without waiting for them.",
    `Each subagent runs the shell command \`${command}\` in the foreground, waits until it ends, and then replies with the single word: finished`,
  ].join(" ");
}

/** The number of subagents in each `subagents` event of `log`. */
export function subagentCounts(log: ChatEvent[]): number[] {
  return log.flatMap((event) => (event.kind === "subagents" ? [event.subagents.length] : []));
}

/** The text of the answers of the agent in `log`. */
export function answerText(log: ChatEvent[]): string {
  return log.flatMap((event) => {
    if (event.kind !== "update" || event.update.sessionUpdate !== "agent_message_chunk") return [];
    const content = event.update.content as { type?: string; text?: string };
    return content.type === "text" ? [content.text ?? ""] : [];
  }).join("");
}
