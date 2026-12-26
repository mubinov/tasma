// One file that a user opens from a link, at any path of the disk: its text, or
// the bytes of its picture. Another process, for example an agent, can change
// the file during the read.

import type { Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import { resolve } from "node:path";
import { errnoOf, openRegularEntry, readUpTo } from "@tasma/engine";
import { ATTACHMENT_LIMITS, attachmentKind } from "@tasma/protocol";
import type { DaemonErrorCode, ProjectFile, ProjectFileQuery } from "@tasma/protocol";
import { DaemonError } from "../http/failure.js";
import { HEAD_BYTES, pictureType } from "./picture.js";

const TEXT_LIMIT = ATTACHMENT_LIMITS.text;

export const PICTURE_LIMIT = 50_000_000;

const ABSENT: readonly (string | undefined)[] = ["ENOTDIR", "ENAMETOOLONG"];

const REFUSALS = {
  "file-not-found": "there is no file at this path",
  "file-not-text": "this path holds neither a UTF-8 text file nor a picture",
  "file-unreadable": "the system refuses to open this path",
} satisfies Partial<Record<DaemonErrorCode, string>>;

function refusal(code: keyof typeof REFUSALS, path: string, reason: string = REFUSALS[code]): DaemonError {
  return new DaemonError(code, `${path}: ${reason}`);
}

function assertSize({ size }: Stats, limit: number, path: string): void {
  if (size > limit) throw new DaemonError("file-too-large", `${path}: this file is over the limit of ${limit} bytes`);
}

function versionOf({ dev, ino, size, mtimeMs, ctimeMs }: Stats): string {
  return [dev, ino, size, mtimeMs, ctimeMs].join("-");
}

/** What `read` gives for the open file, which is closed after it. */
async function withFile<T>(path: string, read: (handle: FileHandle, entry: Stats) => Promise<T>): Promise<T> {
  let opened;
  try {
    // The board removes `..` by the text of the path, so the open may not follow a link before a `..`.
    opened = await openRegularEntry(resolve(path), true);
  } catch (error) {
    throw refusal(ABSENT.includes(errnoOf(error)) ? "file-not-found" : "file-unreadable", path);
  }
  if (opened === "absent") throw refusal("file-not-found", path);
  if (opened === "irregular") throw refusal("file-not-text", path);

  try {
    return await read(opened.handle, opened.entry);
  } finally {
    await opened.handle.close();
  }
}

export function readProjectFile({ path, version }: ProjectFileQuery): Promise<ProjectFile> {
  return withFile(path, async (handle, entry) => {
    // From the stat before the read: a change during the read gives the next read a new version.
    const current = versionOf(entry);
    if (current === version) return { changed: false, version: current };

    if (pictureType(await readUpTo(handle, HEAD_BYTES)) !== undefined) {
      assertSize(entry, PICTURE_LIMIT, path);
      return { changed: true, version: current, kind: "image" };
    }

    assertSize(entry, TEXT_LIMIT, path);
    const bytes = await readUpTo(handle, entry.size);
    if (attachmentKind(bytes)?.kind !== "text") throw refusal("file-not-text", path);
    return { changed: true, version: current, kind: "text", text: new TextDecoder().decode(bytes) };
  });
}

/** All bytes of a picture, with the type that these bytes have. */
export function readPicture(path: string): Promise<{ bytes: Uint8Array; mediaType: string }> {
  return withFile(path, async (handle, entry) => {
    assertSize(entry, PICTURE_LIMIT, path);
    const bytes = await readUpTo(handle, entry.size);
    const mediaType = pictureType(bytes.subarray(0, HEAD_BYTES));
    if (mediaType === undefined) throw refusal("file-unreadable", path, "this file is not a picture");
    return { bytes, mediaType };
  });
}
