// The text of one file that a user opens from a link, at any path of the disk.
// Another process, for example an agent, can change the file during the read.

import type { Stats } from "node:fs";
import { resolve } from "node:path";
import { errnoOf, openRegularEntry, readUpTo } from "@tasma/engine";
import { ATTACHMENT_LIMITS, attachmentKind } from "@tasma/protocol";
import type { DaemonErrorCode, ProjectFile, ProjectFileQuery } from "@tasma/protocol";
import { DaemonError } from "../http/failure.js";

const LIMIT = ATTACHMENT_LIMITS.text;

const ABSENT: readonly (string | undefined)[] = ["ENOTDIR", "ENAMETOOLONG"];

const REFUSALS = {
  "file-not-found": "there is no file at this path",
  "file-too-large": `this file is over the limit of ${LIMIT} bytes`,
  "file-not-text": "this path holds no UTF-8 text file",
  "file-unreadable": "the system refuses to open this path",
} satisfies Partial<Record<DaemonErrorCode, string>>;

function refusal(code: keyof typeof REFUSALS, path: string): DaemonError {
  return new DaemonError(code, `${path}: ${REFUSALS[code]}`);
}

function versionOf({ dev, ino, size, mtimeMs, ctimeMs }: Stats): string {
  return [dev, ino, size, mtimeMs, ctimeMs].join("-");
}

export async function readProjectFile({ path, version }: ProjectFileQuery): Promise<ProjectFile> {
  let opened;
  try {
    // The board removes `..` by the text of the path, so the open may not follow a link before a `..`.
    opened = await openRegularEntry(resolve(path), true);
  } catch (error) {
    throw refusal(ABSENT.includes(errnoOf(error)) ? "file-not-found" : "file-unreadable", path);
  }
  if (opened === "absent") throw refusal("file-not-found", path);
  if (opened === "irregular") throw refusal("file-not-text", path);

  const { handle, entry } = opened;
  try {
    // From the stat before the read: a change during the read gives the next read a new version.
    const current = versionOf(entry);
    if (current === version) return { changed: false, version: current };
    if (entry.size > LIMIT) throw refusal("file-too-large", path);
    const bytes = await readUpTo(handle, entry.size);
    if (attachmentKind(bytes)?.kind !== "text") throw refusal("file-not-text", path);
    return { changed: true, version: current, text: new TextDecoder().decode(bytes) };
  } finally {
    await handle.close();
  }
}
