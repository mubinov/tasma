// The folder of a project: where its chats run and whose files the daemon
// lists and reads.

import { stat } from "node:fs/promises";
import { readProjectDeclaration } from "@tasma/engine";

export async function isDirectory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/**
 * The `path` of the project when it names a directory, or nothing. A chat stores
 * this path as its `folder`, and the file list answers it, so the two match.
 */
export async function projectFolder(tag: string, root: string | undefined): Promise<string | undefined> {
  const { path } = await readProjectDeclaration({ project: tag, root });
  return path !== undefined && (await isDirectory(path)) ? path : undefined;
}
