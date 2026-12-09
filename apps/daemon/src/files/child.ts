// `tasma-daemon --list-files`: the walk of list.ts in a process of its own,
// for the request on its stdin. The import names the .ts file, the file that
// Node runs in the tests.

import type { Readable, Writable } from "node:stream";
import { text } from "node:stream/consumers";
import { listFiles, type WalkLimits } from "./list.ts";

export const FILES_MODE = "--list-files";

export type FileListRequest = { folder: string; limits: WalkLimits };

/** Writes the walk of the folder that the request on `stdin` names to `stdout`, as JSON. */
export async function serveFileList(stdin: Readable, stdout: Writable): Promise<void> {
  const { folder, limits } = JSON.parse(await text(stdin)) as FileListRequest;
  stdout.write(JSON.stringify(await listFiles(folder, limits)));
}
