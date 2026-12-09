// The check of the files of a message, as the body of a request gives them:
// the shape, the length of each name, the base64, the kind from the bytes and
// the limits of `ATTACHMENT_LIMITS`. It runs before any write.

import { Buffer } from "node:buffer";
import { ATTACHMENT_LIMITS, attachmentKind, printable } from "@tasma/protocol";
import type { AttachmentKind, ChatFileInput } from "@tasma/protocol";
import { DaemonError } from "../http/failure.js";

/** A file of a request after its check: the name as given, the bytes, and the kind from the bytes. */
export type IncomingFile = { name: string; bytes: Uint8Array; kind: AttachmentKind };

/** A message after the check of its body. `files` is absent when the body has none or an empty list. */
export type IncomingMessage = { text: string; client: string; files?: readonly IncomingFile[] };

/**
 * The longest name of a file in a request, in UTF-16 code units. It is above the
 * longest file name of macOS; the engine cuts the stored name to 255 bytes.
 */
export const FILE_NAME_LIMIT = 1024;

const FILE_KEYS = Object.keys({ name: true, data: true } satisfies Record<keyof ChatFileInput, true>);

const KIND_NAME = { image: "an image", text: "a text file" } as const;

function malformed(message: string): DaemonError {
  return new DaemonError("malformed-request", message);
}

function refused(message: string): DaemonError {
  return new DaemonError("attachment-refused", message);
}

function shapeError(): DaemonError {
  return malformed('"files" takes a list of files, each an object with the keys "name" and "data"');
}

function isFileObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const keys = Object.keys(value);
  return keys.length === FILE_KEYS.length && FILE_KEYS.every((key) => Object.hasOwn(value, key));
}

/** The bytes of canonical base64 alone: the decoder skips whitespace, takes the URL-safe alphabet and fills padding. */
function decoded(data: unknown): Uint8Array | undefined {
  if (typeof data !== "string") return undefined;
  const bytes = Buffer.from(data, "base64");
  return bytes.toString("base64") === data ? bytes : undefined;
}

function fileOf(value: unknown, n: number): IncomingFile {
  if (!isFileObject(value)) throw shapeError();
  const { name, data } = value;
  if (typeof name === "string" && name.length > FILE_NAME_LIMIT) {
    throw malformed(`file ${n}: "name" is over the limit of ${FILE_NAME_LIMIT} UTF-16 code units`);
  }
  if (typeof name !== "string" || !/\S/.test(name)) {
    throw malformed(`file ${n}: "name" takes a string with at least one character that is not whitespace`);
  }
  const bytes = decoded(data);
  if (bytes === undefined) throw malformed(`file ${n}: "data" takes the bytes of the file in base64`);
  const shown = `file ${n} (${printable(name)})`;
  const kind = attachmentKind(bytes);
  if (kind === undefined) throw refused(`${shown} is not an image (PNG, JPEG, GIF or WebP) or a UTF-8 text file`);
  const limit = ATTACHMENT_LIMITS[kind.kind];
  if (bytes.length > limit) {
    throw refused(`${shown} is ${KIND_NAME[kind.kind]} of ${bytes.length} bytes, over the limit of ${limit} bytes`);
  }
  return { name, bytes, kind };
}

/** The files of `value`, the `files` of a body, in order. Throws `DaemonError` at the first file that fails. */
export function readFiles(value: unknown): IncomingFile[] {
  if (!Array.isArray(value)) throw shapeError();
  if (value.length > ATTACHMENT_LIMITS.count) {
    throw refused(`the message has ${value.length} files, over the limit of ${ATTACHMENT_LIMITS.count} files`);
  }
  const files = value.map((file: unknown, index) => fileOf(file, index + 1));
  const sum = files.reduce((total, file) => total + file.bytes.length, 0);
  if (sum > ATTACHMENT_LIMITS.message) {
    throw refused(`the files of the message are ${sum} bytes together, over the limit of ${ATTACHMENT_LIMITS.message} bytes`);
  }
  return files;
}
