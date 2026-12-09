// The files of a project folder, for the `@` menu of the composer: a walk with
// the rules of `.gitignore`, breadth first, that stops at a cap of files and of bytes.

import { constants, type Dirent } from "node:fs";
import { type FileHandle, lstat, open, readdir, realpath, stat } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import ignore, { type Ignore } from "ignore";

export type WalkLimits = {
  /** The most files that the list holds. */
  cap: number;
  /** The most bytes of the JSON of the walk. */
  bytes: number;
  /** The home folder, whose protected folders the walk does not enter. */
  home: string;
  /** The user of the daemon. The search for rules above the project folder goes only through folders of this user. */
  uid: number;
};

/** The patterns of one file, and the folder that its patterns are relative to. */
type RuleSet = { base: string; rules: Ignore };

/** `identity` is that of the folder when its parent was read. */
type Folder = { path: string; relativePath: string; above: readonly RuleSet[]; identity: string | undefined };

/**
 * The folders of the home folder that macOS guards with a privacy dialog, and
 * the mount points of other volumes. A walk from the home folder that entered
 * them would ask the user for access to folders that the agent may never read.
 */
const PROTECTED_IN_HOME = ["Desktop", "Documents", "Downloads", "Library", "Movies", "Music", "Pictures"];
const VOLUMES = "/Volumes";

const RULE_FILE_LIMIT = 1024 * 1024;

/** macOS: `open` refuses a link at any component of the path. Node does not export the constant. */
const O_NOFOLLOW_ANY = 0x20000000;

const EMPTY_WALK_BYTES = JSON.stringify({ files: [], truncated: false }).length;

function byCodeUnit(a: Dirent, b: Dirent): number {
  return Number(a.name > b.name) - Number(a.name < b.name);
}

/**
 * The patterns of the text of a rule file. `ignore` compiles a pattern at its
 * first test and throws there when the result is not a valid regular
 * expression, so each pattern is tested alone first and dropped when it throws.
 */
function rulesOf(text: string): Ignore {
  const valid = text.split(/\r?\n/).filter((line) => {
    try {
      ignore().add(line).test("x");
      return true;
    } catch {
      return false;
    }
  });
  return ignore().add(valid);
}

/**
 * The patterns of a regular file, or nothing when it is not one, is above the
 * limit or cannot be read. A process that writes the folder can put a link or a
 * pipe in place of the file, or of a folder of its path, at any time. So the
 * open refuses a link at any component and does not wait for a writer of a
 * pipe, and the checks and the read use one handle. The walk gives real paths:
 * only such a replaced folder, or a `.git` link, puts a link in the path, and
 * the `info/exclude` behind a `.git` link adds no set.
 */
async function ruleSet(file: string, base: string): Promise<RuleSet | undefined> {
  let handle: FileHandle;
  try {
    handle = await open(file, constants.O_RDONLY | O_NOFOLLOW_ANY | constants.O_NONBLOCK);
  } catch {
    return undefined;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > RULE_FILE_LIMIT) return undefined;
    // No more than the size of the stat: the file can grow after it.
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(info.size), 0, info.size, 0);
    return { base, rules: rulesOf(buffer.toString("utf8", 0, bytesRead)) };
  } catch {
    return undefined;
  } finally {
    await handle.close();
  }
}

/**
 * Whether the sets ignore a path. The last set whose patterns match decides, as
 * in git, so a deeper `.gitignore` overrides one above it.
 */
function ignored(sets: readonly RuleSet[], path: string, folder: boolean): boolean {
  let result = false;
  for (const { base, rules } of sets) {
    const { ignored: hit, unignored } = rules.test(folder ? `${relative(base, path)}/` : relative(base, path));
    if (hit || unignored) result = hit;
  }
  return result;
}

/** The owner of a path, or nothing when the path does not exist. */
async function ownerOf(path: string): Promise<number | undefined> {
  try {
    return (await lstat(path)).uid;
  } catch {
    return undefined;
  }
}

/**
 * The device and the inode of a folder, which stay the same through a firmlink
 * or another case of its path. Nothing for a link, so a link that replaces a
 * folder never has its identity.
 */
async function identityOf(path: string): Promise<string | undefined> {
  try {
    const info = await lstat(path);
    return info.isDirectory() ? `${info.dev}:${info.ino}` : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The sets of the repository that holds the project folder, outer first, for a
 * project that is one folder of a larger repository. The search goes up only
 * through folders of the user, so that another user cannot add rules through a
 * shared folder such as `/tmp`. A set that ignores the project folder itself is
 * dropped: the user chose that folder.
 */
async function outerSets(folder: string, uid: number): Promise<RuleSet[]> {
  const above: string[] = [];
  let root: string | undefined;
  for (let current = dirname(folder); root === undefined; current = dirname(current)) {
    if ((await ownerOf(current)) !== uid) return [];
    above.unshift(current);
    if ((await ownerOf(join(current, ".git"))) !== undefined) root = current;
    else if (current === dirname(current)) return [];
  }
  const sets = [await ruleSet(join(root, ".git", "info", "exclude"), root)];
  for (const one of above) sets.push(await ruleSet(join(one, ".gitignore"), one));
  return sets.filter((set) => set !== undefined).filter((set) => !ignored([set], folder, true));
}

/** Whether the target of a link is a file. */
async function targetIsFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * The files of `folder` relative to it, with `/` between names: breadth first,
 * by code unit in each folder, and within `cap` and `bytes`. A folder that
 * holds `.git` starts the rules again, as git does for a repository inside
 * another.
 */
export async function listFiles(folder: string, limits: WalkLimits): Promise<{ files: string[]; truncated: boolean }> {
  let start: string;
  try {
    start = await realpath(folder);
  } catch {
    return { files: [], truncated: false };
  }
  const guarded = new Set(
    await Promise.all([...PROTECTED_IN_HOME.map((name) => join(limits.home, name)), VOLUMES].map(identityOf)),
  );
  const files: string[] = [];
  let bytes = EMPTY_WALK_BYTES;
  const queue: Folder[] = [
    { path: start, relativePath: "", above: await outerSets(start, limits.uid), identity: await identityOf(start) },
  ];

  // The iterator of an array also reaches the folders that the loop pushes.
  for (const { path, relativePath, above, identity } of queue) {
    // A process that writes the project folder can put a link in place of a
    // folder at any time. A link has no identity, so the walk does not queue
    // it, does not read it, and does not list what it read before the swap.
    if ((await identityOf(path)) !== identity) continue;
    let entries: Dirent[];
    try {
      entries = await readdir(path, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort(byCodeUnit);

    const repository = entries.some((entry) => entry.name === ".git");
    const sets = [
      ...(repository ? [] : above),
      repository ? await ruleSet(join(path, ".git", "info", "exclude"), path) : undefined,
      entries.some((entry) => entry.name === ".gitignore") ? await ruleSet(join(path, ".gitignore"), path) : undefined,
    ].filter((set) => set !== undefined);

    const listed = files.length;
    const listedBytes = bytes;
    const queued = queue.length;
    let full = false;
    for (const entry of entries) {
      if (entry.name === ".git") continue;
      const child = join(path, entry.name);
      const childRelative = relativePath === "" ? entry.name : `${relativePath}/${entry.name}`;
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || ignored(sets, child, true)) continue;
        const childIdentity = await identityOf(child);
        if (childIdentity === undefined || guarded.has(childIdentity)) continue;
        queue.push({ path: child, relativePath: childRelative, above: sets, identity: childIdentity });
      } else if (entry.isFile() || entry.isSymbolicLink()) {
        if (entry.name === ".DS_Store" || ignored(sets, child, false)) continue;
        // A link to a folder is neither listed nor entered, so the walk never leaves the folder or runs in a loop.
        if (entry.isSymbolicLink() && !(await targetIsFile(child))) continue;
        // The bytes in the JSON of the walk, where a control character takes 6.
        const size = Buffer.byteLength(JSON.stringify(childRelative)) + Number(files.length > 0);
        if (files.length === limits.cap || bytes + size > limits.bytes) {
          full = true;
          break;
        }
        files.push(childRelative);
        bytes += size;
      }
    }

    if ((await identityOf(path)) !== identity) {
      files.length = listed;
      bytes = listedBytes;
      queue.length = queued;
      continue;
    }
    if (full) return { files, truncated: true };
  }

  return { files, truncated: false };
}
