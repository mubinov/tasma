import { randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { errnoOf, fail } from "./errors.js";
import type { ProjectOptions, StoreDiagnostic } from "./types.js";

/**
 * The form of a project tag this layer accepts. The tag becomes a directory
 * name, so this is a safety rule: it keeps a tag inside its directory, and
 * forbidding the dash keeps a task id unambiguous to split. The registry states
 * the narrower rule a project is created under.
 */
export const TAG_PATTERN = /^[A-Z0-9]+$/;

/** A leftover temp file of an interrupted write: `.<name>.<random>.tmp`. */
const TEMP_PATTERN = /^\..+\.tmp$/;

export type ProjectPaths = {
  project: string;
  root: string;
  userConfig: string;
  directory: string;
  projectConfig: string;
  state: string;
  schedules: string;
  scheduleRuns: string;
  tasks: string;
  chats: string;
};

/** A leading `~/` is the home directory; every other path is left as it stands. */
export function expandHome(path: string): string {
  if (path === "~") return homedir();
  return path.startsWith("~/") ? join(homedir(), path.slice("~/".length)) : path;
}

/** The faults a stat reports about the name it was given rather than the machine. */
const NAMES_NOTHING = new Set(["ENOENT", "ENOTDIR", "ELOOP", "ENAMETOOLONG"]);

/**
 * True when a name a caller stated resolves to an entry of the kind `holds`
 * accepts. The link is followed: the entry is the caller's own, so a link to it
 * is the caller's choice. A fault about the name is an answer here — it names
 * nothing the caller can be told about in any other way — while every other
 * fault reaches the caller, which stated the name and is the only one who can
 * put it right.
 */
async function namesEntry(path: string, holds: (stats: Stats) => boolean): Promise<boolean> {
  try {
    return holds(await stat(path));
  } catch (error) {
    const code = errnoOf(error);
    if (code !== undefined && NAMES_NOTHING.has(code)) return false;
    throw error;
  }
}

/**
 * The absolute path of an entry a caller stated, which must be there. The
 * caller states an absolute path or a `~/` path, the two forms that stand for
 * themselves: a relative one would resolve against the working directory of
 * whichever process is calling, which is nowhere the caller meant.
 *
 * `subject` opens each refusal, so one rule serves every entry a caller names,
 * and each is refused in its own words.
 */
async function checkedEntryPath(
  stated: string,
  subject: string,
  holds: (stats: Stats) => boolean,
  kind: string,
): Promise<string> {
  // No name on a filesystem holds a NUL byte, and `stat` answers one as a fault
  // of its argument rather than as an answer about the path.
  if (stated.includes("\0")) fail("path-invalid", `${subject} holds no NUL byte`);
  if (!isAbsolute(stated) && !stated.startsWith("~/")) {
    fail("path-invalid", `${subject} must be absolute or start with "~/"`, stated);
  }
  const resolved = resolve(expandHome(stated));
  if (!(await namesEntry(resolved, holds))) fail("path-invalid", `this path names no ${kind}`, resolved);
  return resolved;
}

/** The same, for a directory. */
export async function checkedDirectoryPath(stated: string, subject: string): Promise<string> {
  return checkedEntryPath(stated, subject, (stats) => stats.isDirectory(), "directory");
}

/** The same, for a regular file. */
export async function checkedFilePath(stated: string, subject: string): Promise<string> {
  return checkedEntryPath(stated, subject, (stats) => stats.isFile(), "regular file");
}

/**
 * The tree the engine stores everything under, defaulting to `~/.tasma`. Every
 * path of this engine is built on it, so a caller that has no project tag —
 * and therefore cannot call `projectPaths` — expands the root through this.
 */
export function expandRoot(root?: string): string {
  return root === undefined ? join(homedir(), ".tasma") : resolve(expandHome(root));
}

/**
 * The directory every project of a tree stands under, from a root already
 * expanded. The one segment the layout is built on is written here alone.
 */
function projectsIn(root: string): string {
  return join(root, "projects");
}

/**
 * The same, for a caller that has no project tag and so no expanded root of its
 * own. It is how such a caller reads the tree.
 */
export function projectsDir(root?: string): string {
  return projectsIn(expandRoot(root));
}

/**
 * The user's configuration file of a tree, from a root already expanded. The one
 * name that file stands under is written here alone, so a caller with no project
 * tag reaches it the way `projectsIn` reaches the projects directory.
 */
export function userConfigPath(root: string): string {
  return join(root, "config.yml");
}

/** The file of the config option defaults of each agent, from a root already expanded. */
export function agentDefaultsPath(root: string): string {
  return join(root, "agent-defaults.json");
}

/** The file of the config options that each agent sent at its last new session, from a root already expanded. */
export function agentOptionsPath(root: string): string {
  return join(root, "agent-options.json");
}

/** The file of the usage limit of each agent, from a root already expanded. */
export function agentLimitsPath(root: string): string {
  return join(root, "agent-limits.json");
}

/**
 * One path a file the user places states, against the directory holding that
 * file. An absolute path and a `~/` path each stand for themselves, which is
 * what lets an instruction document live in a repository outside the root.
 */
export function resolveAgainst(base: string, path: string): string {
  return resolve(base, expandHome(path));
}

/**
 * Every path of a project directory stated on its own, from a root already
 * expanded. The tag decides the names the task files carry and the directory
 * decides where they stand, so a rename builds the new project under a hidden
 * name while its files already carry the new tag.
 *
 * The three are named rather than positional: all three are text, and a pair
 * given the wrong way round would build a whole set of paths that reads as
 * valid. The tag is not checked here — the caller either came through
 * `projectPaths`, which checks it, or holds a directory whose name is no tag at
 * all.
 */
export function pathsUnder(stated: { project: string; root: string; directory: string }): ProjectPaths {
  const { project, root, directory } = stated;
  return {
    project,
    root,
    userConfig: userConfigPath(root),
    directory,
    projectConfig: join(directory, "config.yml"),
    state: join(directory, "state.yml"),
    schedules: join(directory, "schedules.yml"),
    scheduleRuns: join(directory, "schedule-runs.json"),
    tasks: join(directory, "tasks"),
    chats: join(directory, "chats"),
  };
}

/** Every path of one project. The root is expanded here and nowhere below this point. */
export function projectPaths(options: ProjectOptions): ProjectPaths {
  const project = options.project;
  if (!TAG_PATTERN.test(project)) {
    fail("project-invalid", `the project tag "${project}" must be uppercase ASCII letters or digits`);
  }
  const root = expandRoot(options.root);
  return pathsUnder({ project, root, directory: join(projectsIn(root), project) });
}

const DIGITS = /^\d+$/;

/**
 * The number a task file name carries, or `undefined` for a name that is not
 * one. A digit run past the safe integer range names no task file: `Number`
 * reads 240 nines as `1e+240`, and the name rebuilt from that is
 * `<PROJ>-1e+240`. Excluding it keeps the counter and the name rule agreeing on
 * which names a task file can carry.
 */
export function taskNumber(project: string, name: string): number | undefined {
  const prefix = `${project}-`;
  if (!name.startsWith(prefix) || !name.endsWith(".md")) return undefined;
  const digits = name.slice(prefix.length, -".md".length);
  if (!DIGITS.test(digits)) return undefined;
  const number = Number(digits);
  return Number.isSafeInteger(number) ? number : undefined;
}

/** The file of one task. An id that is no task id of this project names no file. */
export function taskPath(paths: ProjectPaths, id: string): string {
  if (taskNumber(paths.project, `${id}.md`) === undefined) {
    fail("task-not-found", `"${id}" is not a task id of project ${paths.project}`);
  }
  return join(paths.tasks, `${id}.md`);
}

/**
 * The directory of one task's chats, named by the digits of the id as written:
 * the rule of the task file name, so `SAGA-007` and `SAGA-7` never share one.
 * An id that is no task id of this project names no directory.
 */
export function taskChatsPath(paths: ProjectPaths, id: string): string {
  taskPath(paths, id);
  return join(paths.chats, id.slice(`${paths.project}-`.length));
}

/**
 * The directory of the chats of a project that belong to no task. Its name holds
 * no digit, so it is never the directory of the chats of a task.
 */
export function projectChatsPath(paths: ProjectPaths): string {
  return join(paths.chats, "project");
}

/** The file of the last command list that each agent sent in a chat of the project. */
export function agentCommandsPath(paths: ProjectPaths): string {
  return join(paths.chats, "agent-commands.json");
}

/**
 * The temp file one write renames over `target`. It sits in the directory of the
 * target, so the rename stays on one filesystem, and its random component gives
 * each writer a file of its own: under a fixed name two concurrent writers would
 * interleave their writes and then rename a corrupted file into place.
 */
export function tempPath(target: string): string {
  return join(dirname(target), `.${basename(target)}.${randomUUID()}.tmp`);
}

export type TaskEntry = { id: string; number: number; path: string };

/**
 * The task file one name stands for, or `undefined` for a name that is no task
 * file of this project. Every reader of a name goes through this — the scan, the
 * watcher and the wrapper that reads back what it wrote — so how an id and a
 * path are derived from a name is stated in this module alone.
 */
export function taskEntryOf(paths: ProjectPaths, name: string): TaskEntry | undefined {
  const number = taskNumber(paths.project, name);
  if (number === undefined) return undefined;
  return { id: name.slice(0, -".md".length), number, path: join(paths.tasks, name) };
}

/** A finding of the scan, which always names the directory entry it found. */
export type ScanDiagnostic = StoreDiagnostic & { path: string };

export type Scan = { entries: TaskEntry[]; diagnostics: ScanDiagnostic[] };

/**
 * The task files of a project, by name alone. The name rule is the contract
 * between this scan and the watcher that later filters filesystem events with
 * it, not a private detail of either. A missing directory is an empty project:
 * `tasks/` is engine storage the store creates before the first write.
 */
export async function scanTasks(paths: ProjectPaths): Promise<Scan> {
  const entries: TaskEntry[] = [];
  const diagnostics: ScanDiagnostic[] = [];
  let names;
  try {
    names = await readdir(paths.tasks, { withFileTypes: true });
  } catch (error) {
    if (errnoOf(error) === "ENOENT") return { entries, diagnostics };
    throw error;
  }
  for (const entry of names) {
    if (!entry.isFile()) continue;
    const name = entry.name;
    const file = taskEntryOf(paths, name);
    if (file !== undefined) {
      entries.push(file);
      continue;
    }
    const path = join(paths.tasks, name);
    if (TEMP_PATTERN.test(name)) {
      // Never deleted: removing a file that was never verified is a worse
      // failure than naming it.
      diagnostics.push({ code: "temp-file-left", message: "a write did not remove this temp file", path });
    } else if (name.endsWith(".md")) {
      diagnostics.push({
        code: "task-file-unexpected",
        message: `the name of this file is not "${paths.project}-<number>.md", so it is not a task file`,
        path,
      });
    }
    // A name of any other form is not a task file and is passed over.
  }
  entries.sort((a, b) => a.number - b.number);
  return { entries, diagnostics };
}
