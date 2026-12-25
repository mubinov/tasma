import type { Stats } from "node:fs";
import { constants, cp, type FileHandle, lstat, mkdir, open, rename, rm, rmdir, unlink } from "node:fs/promises";
import { dirname } from "node:path";
import { errnoOf } from "./errors.js";
import { tempPath } from "./paths.js";

/**
 * The open flags every rule of this layer rests on. A flag a platform does not
 * define is `undefined`, and `flags | undefined` is `flags`, so a missing one
 * would drop its rule with no fault; the check runs at load, so a platform that
 * cannot hold the rules never reaches a read.
 */
export function checkOpenFlags(defined: Record<string, unknown>): void {
  for (const name of ["O_NOFOLLOW", "O_NONBLOCK", "O_DIRECTORY"]) {
    if (typeof defined[name] !== "number") {
      throw new Error(`this platform defines no ${name}, which @tasma/engine needs to read a file safely`);
    }
  }
}

checkOpenFlags(constants);

/**
 * The macOS flag that refuses a symbolic link at any component of a path, where
 * `O_NOFOLLOW` checks the last one alone. `fs.constants` does not name it.
 */
const O_NOFOLLOW_ANY = 0x20000000;

/** The mode of a file this layer creates: readable by the account that owns the tree alone. */
export const FILE_MODE = 0o600;

/** The same for a directory this layer creates on demand. */
const DIRECTORY_MODE = 0o700;

/** Removes a file the caller no longer wants. The write that led here already failed. */
export async function discard(path: string): Promise<void> {
  try {
    await unlink(path);
  } catch {
    // The file either never existed or cannot be removed here.
  }
}

/** What one name holds, without following a symbolic link, or `undefined` when it does not exist. */
export async function entryAt(path: string): Promise<Stats | undefined> {
  try {
    return await lstat(path);
  } catch (error) {
    if (errnoOf(error) === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * An open handle on one file with the stat of that handle, taken before anything
 * is read from it: `absent` when the name does not exist, `irregular` when it
 * holds a directory, a device or a pipe — and, unless `follow` is set, a symbolic
 * link. The type comes from the open handle rather than from a stat of the name,
 * so a name replaced between the two decides nothing, and `O_NONBLOCK` keeps the
 * open of a pipe from waiting for a writer while holding a thread.
 *
 * `follow` is set for the files the user places: the two configuration files, a
 * `schedules.yml`, a `workflow.yml`, the file of a step and an instruction
 * document. The user chose where each of those stands, so a link on one leads
 * where the user pointed it. It is also set for the file that the user opens from
 * a link in the app, which can stand anywhere on the disk. Every other name this
 * layer reads is one it wrote itself, so a symbolic link there points outside the
 * tree the caller named and holds nothing this layer will read.
 *
 * A handle it returns belongs to the caller, which closes it. This is the one
 * place the rules above are stated, so every read of this engine holds them.
 */
export async function openRegularEntry(path: string, follow = false): Promise<OpenedEntry> {
  let flags = constants.O_RDONLY | constants.O_NONBLOCK;
  if (!follow) flags |= constants.O_NOFOLLOW;
  return openEntry(path, flags);
}

/**
 * `openRegularEntry` that also gives `irregular` for a symbolic link at any
 * folder of `path`, in the one open, so a folder swapped for a link after a check
 * cannot take the read outside. The caller resolves the folders above the part
 * of the path that another writer can change.
 */
export async function openConfinedEntry(path: string): Promise<OpenedEntry> {
  return openEntry(path, constants.O_RDONLY | constants.O_NONBLOCK | O_NOFOLLOW_ANY);
}

type OpenedEntry = { handle: FileHandle; entry: Stats } | "absent" | "irregular";

async function openEntry(path: string, flags: number): Promise<OpenedEntry> {
  let handle;
  try {
    handle = await open(path, flags);
  } catch (error) {
    const code = errnoOf(error);
    if (code === "ENOENT") return "absent";
    // What `O_NOFOLLOW` and `O_NOFOLLOW_ANY` report for a symbolic link.
    if (code === "ELOOP") return "irregular";
    throw error;
  }
  let kept = false;
  try {
    const entry = await handle.stat();
    if (!entry.isFile()) return "irregular";
    kept = true;
    return { handle, entry };
  } finally {
    if (!kept) await handle.close();
  }
}

/** At most `size` bytes from the start of the file, never more than it holds. */
export async function readUpTo(handle: FileHandle, size: number): Promise<Uint8Array> {
  const bytes = new Uint8Array(size);
  let filled = 0;
  while (filled < size) {
    const { bytesRead } = await handle.read(bytes, filled, size - filled, filled);
    if (bytesRead === 0) break;
    filled += bytesRead;
  }
  return bytes.subarray(0, filled);
}

/** `openRegularEntry` without the stat. */
export async function openRegularFile(path: string, follow = false): Promise<FileHandle | "absent" | "irregular"> {
  const opened = await openRegularEntry(path, follow);
  return typeof opened === "string" ? opened : opened.handle;
}

/** The whole text of one file, under the rules `openRegularEntry` opens it by. */
export async function readRegularFile(
  path: string,
  follow = false,
): Promise<{ text: string } | "absent" | "irregular"> {
  const handle = await openRegularFile(path, follow);
  if (typeof handle === "string") return handle;
  try {
    return { text: await handle.readFile("utf8") };
  } finally {
    await handle.close();
  }
}

/**
 * What identifies the bytes one read returned, so a later read of the same name
 * says whether another writer replaced them. `mtimeMs` alone would miss a write
 * inside one clock tick, and `ino` alone would miss an in-place write.
 */
export type FileIdentity = { ino: number; size: number; mtimeMs: number };

export function identityOf(entry: Stats): FileIdentity {
  return { ino: entry.ino, size: entry.size, mtimeMs: entry.mtimeMs };
}

export function sameIdentity(a: FileIdentity, b: FileIdentity): boolean {
  return a.ino === b.ino && a.size === b.size && a.mtimeMs === b.mtimeMs;
}

/**
 * What names one file whatever it holds, so a caller that keeps a file across
 * calls can tell when its name came to stand for another file. A rename on one
 * filesystem keeps it.
 */
export type FileNode = { dev: number; ino: number };

export function nodeOf(entry: Stats): FileNode {
  return { dev: entry.dev, ino: entry.ino };
}

export function sameNode(a: FileNode, b: FileNode): boolean {
  return a.dev === b.dev && a.ino === b.ino;
}

/**
 * The whole text of one file with the identity of the bytes it returned, under
 * the rules `openRegularEntry` opens it by.
 *
 * Both come off the one open handle. An `lstat` by name after the read would
 * name whatever stands there by then: a `replaceFile` landing between the two
 * installs a new inode, and a caller comparing that identity later would read
 * the file as unchanged and drop the write.
 */
export async function readWithIdentity(
  path: string,
): Promise<{ text: string; identity: FileIdentity } | "absent" | "irregular"> {
  const opened = await openRegularEntry(path);
  if (typeof opened === "string") return opened;
  try {
    return { text: await opened.handle.readFile("utf8"), identity: identityOf(opened.entry) };
  } finally {
    await opened.handle.close();
  }
}

/**
 * Installs one entry under another name in a single step, then flushes the
 * directory entry the way `replaceFile` finishes. Both names must stand on one
 * filesystem, which is what makes the move atomic. An errno reaches the caller
 * unchanged: only the caller knows what a name already taken means for the
 * operation it is part of.
 */
export async function moveEntry(from: string, to: string): Promise<void> {
  await rename(from, to);
  await syncDirectory(dirname(to));
}

/**
 * Copies one entry, and everything under it where it is a directory. A symbolic
 * link is copied as the link it is, so nothing outside the source is read, and a
 * name already taken is refused rather than written over.
 *
 * Nothing it writes is flushed: a caller that needs the copy to survive a crash
 * writes the file itself through `createExclusive` or `replaceFile`.
 */
export async function copyEntry(from: string, to: string): Promise<void> {
  await cp(from, to, { recursive: true, verbatimSymlinks: true, force: false, errorOnExist: true });
}

/**
 * Creates a directory that may already exist. `recursive` is not set, because it
 * also accepts a symbolic link under the name; an existing name therefore
 * reports `EEXIST`, and the caller checks what holds it.
 */
export async function makeDirectory(path: string): Promise<void> {
  try {
    await mkdir(path, { mode: DIRECTORY_MODE });
  } catch (error) {
    if (errnoOf(error) !== "EEXIST") throw error;
  }
}

/**
 * Creates a directory that must not exist yet, the rule `createExclusive` states
 * for a file. `EEXIST` reaches the caller unchanged, which is what makes this
 * create the collision guard on a name two writers can reach for at once.
 */
export async function createExclusiveDirectory(path: string): Promise<void> {
  await mkdir(path, { mode: DIRECTORY_MODE });
}

/**
 * Removes a directory and everything under it. A symbolic link inside is removed
 * as the entry it is, so nothing outside the directory is followed.
 */
export async function removeTree(path: string): Promise<void> {
  await rm(path, { recursive: true });
}

/**
 * Gives up a directory the caller created and no longer wants, the way `discard`
 * gives up a file. It goes only where it is still empty, so a name another
 * writer has since put something under stays that writer's.
 */
export async function discardDirectory(path: string): Promise<void> {
  try {
    await rmdir(path);
  } catch {
    // The name either never existed, cannot be removed here, or holds what
    // another writer put there.
  }
}

/**
 * Flushes the directory entry a create or a rename installed: a flush of a file
 * makes its content durable but not the entry that names it. The open is
 * confined to a directory and never waits, and a fault is passed over: the
 * content is already durable, and a platform that does not open a directory for
 * reading cannot order the two entries at all.
 */
export async function syncDirectory(path: string): Promise<void> {
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_DIRECTORY);
    await handle.sync();
  } catch {
    // The filesystem then chooses the order of the two entries.
  } finally {
    await handle?.close();
  }
}

/**
 * The mode this layer installs for a file that stands at `path` already, whether
 * it is writing that file again or writing it out somewhere else. A permission
 * bit is carried over only where it is narrower than `FILE_MODE`, so a mode a
 * user restricted by hand survives while a widened mode, the setuid bit and the
 * setgid bit are never installed by this layer.
 */
export async function carriedMode(path: string): Promise<number> {
  const entry = await entryAt(path);
  return entry?.isFile() === true ? entry.mode & FILE_MODE : FILE_MODE;
}

/**
 * Writes a file that must not exist yet. The exclusive open is itself the guard
 * against a task counter lower than the highest file name, so `EEXIST` is passed
 * to the caller unchanged. A write that fails once the file exists leaves
 * nothing behind: a partial file there never became a task, and it would feed
 * the id rebuild as an unreadable file forever.
 *
 * `mode` is stated by a caller writing out a file that stands elsewhere: only a
 * chmod sets the mode exactly, because the umask narrows the mode an open
 * declares.
 */
export async function createExclusive(path: string, text: string, mode?: number): Promise<void> {
  const handle = await open(path, "wx", FILE_MODE);
  let written = false;
  try {
    await handle.writeFile(text, "utf8");
    if (mode !== undefined) await handle.chmod(mode);
    // The content is durable before the counter that issued the id is written.
    await handle.sync();
    written = true;
  } finally {
    await handle.close();
    if (!written) await discard(path);
  }
  await syncDirectory(dirname(path));
}

/**
 * Writes a file that must not exist yet, refused for a symbolic link at any
 * folder of `path` by the rule of `openConfinedEntry`. A write that fails
 * empties the file through its handle and leaves it: an unlink by path follows
 * a link that another writer puts at a folder of the path after the open.
 */
export async function createConfined(path: string, content: Uint8Array): Promise<void> {
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | O_NOFOLLOW_ANY;
  const handle = await open(path, flags, FILE_MODE);
  try {
    await handle.writeFile(content);
    await handle.sync();
  } catch (error) {
    await handle.truncate(0);
    throw error;
  } finally {
    await handle.close();
  }
  await syncDirectory(dirname(path));
}

/**
 * Replaces a file that already exists. The new text goes into a temp file in the
 * same directory — the same filesystem, which is what makes the rename atomic —
 * and the rename installs it in one step, so a reader gets either the whole old
 * file or the whole new one. An in-place write interrupted by a crash would
 * instead destroy a task file, which holds its whole history.
 */
export async function replaceFile(path: string, text: string): Promise<void> {
  const mode = await carriedMode(path);
  const temp = tempPath(path);
  let renamed = false;
  try {
    const handle = await open(temp, "wx", FILE_MODE);
    try {
      await handle.writeFile(text, "utf8");
      // The target takes the mode of the temp file, and only a chmod sets it
      // exactly: the umask narrows the mode an open declares.
      await handle.chmod(mode);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, path);
    renamed = true;
  } finally {
    if (!renamed) await discard(temp);
  }
  await syncDirectory(dirname(path));
}

/**
 * Adds `text` after the end of the file `node` names, flushes it, and answers
 * the size of the file after the write. `absent` and `irregular` mean that
 * nothing was written, under the rules `openRegularEntry` reads by, and
 * `replaced` that nothing was written because the name holds another file.
 * `O_NOFOLLOW` checks the last component alone, so the node check is what
 * keeps a link put in the place of a directory above from taking the write.
 *
 * A file with a second name is `irregular` too. `link(2)` asks the owner of the
 * file for nothing, so the other name can stand outside the tree, and this is
 * the one write of the layer that changes a file in place.
 *
 * The write states no position: on macOS a positioned write ignores
 * `O_APPEND`, in Node and in Bun.
 */
export async function appendLine(
  path: string,
  text: string,
  node: FileNode,
): Promise<{ end: number } | "absent" | "irregular" | "replaced"> {
  const flags = constants.O_WRONLY | constants.O_APPEND | constants.O_NOFOLLOW | constants.O_NONBLOCK;
  let handle;
  try {
    handle = await open(path, flags);
  } catch (error) {
    const code = errnoOf(error);
    if (code === "ENOENT") return "absent";
    if (code === "ELOOP" || code === "EISDIR") return "irregular";
    throw error;
  }
  try {
    const entry = await handle.stat();
    if (!entry.isFile() || entry.nlink !== 1) return "irregular";
    if (!sameNode(nodeOf(entry), node)) return "replaced";
    await handle.writeFile(text, "utf8");
    await handle.sync();
    return { end: (await handle.stat()).size };
  } finally {
    await handle.close();
  }
}

export async function removeFile(path: string): Promise<void> {
  await unlink(path);
}
