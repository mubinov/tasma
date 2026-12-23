// The text of one file in the folder of a project. Another process, for example
// an agent, can change the folder during the read.

import type { Stats } from "node:fs";
import { realpath } from "node:fs/promises";
import { resolve, sep } from "node:path";
import { errnoOf, openConfinedEntry, readUpTo } from "@tasma/engine";
import { ATTACHMENT_LIMITS, attachmentKind } from "@tasma/protocol";
import type { DaemonErrorCode, ProjectFile, ProjectFileQuery } from "@tasma/protocol";
import { DaemonError } from "../http/failure.js";

const LIMIT = ATTACHMENT_LIMITS.text;

const ABSENT: readonly (string | undefined)[] = ["ENOENT", "ENOTDIR", "ENAMETOOLONG"];

const REFUSALS = {
  "file-outside-project": "this path is outside the folder of the project",
  "file-not-found": "there is no file at this path",
  "file-too-large": `this file is over the limit of ${LIMIT} bytes`,
  "file-not-text": "this path holds no UTF-8 text file",
  "file-unreadable": "the system refuses to open this path",
} satisfies Partial<Record<DaemonErrorCode, string>>;

function refusal(code: keyof typeof REFUSALS, path: string): DaemonError {
  return new DaemonError(code, `${path}: ${REFUSALS[code]}`);
}

function isInside(folder: string, path: string): boolean {
  return path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`);
}

function versionOf({ dev, ino, size, mtimeMs, ctimeMs }: Stats): string {
  return [dev, ino, size, mtimeMs, ctimeMs].join("-");
}

/** The real path of `path`, refused when it is not inside `folder`. */
async function confined(folder: string, path: string): Promise<string> {
  let realFolder, real;
  try {
    realFolder = await realpath(folder);
    // Node and Bun resolve a `..` after a link differently, so none may reach `realpath`.
    real = await realpath(resolve(path));
  } catch (error) {
    throw refusal(ABSENT.includes(errnoOf(error)) ? "file-not-found" : "file-unreadable", path);
  }
  if (!isInside(realFolder, real)) throw refusal("file-outside-project", path);
  return real;
}

export async function readProjectFile(folder: string, { path, version }: ProjectFileQuery): Promise<ProjectFile> {
  const real = await confined(folder, path);
  let opened;
  try {
    opened = await openConfinedEntry(real);
  } catch {
    throw refusal("file-unreadable", path);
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
