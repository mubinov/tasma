// How a task, a project, a comment and a schedule are named on the command line.
// Its own module because the reads and the writes of the `task`, `project` and
// `schedule` nouns sit in separate files and all name the same things the same
// way.

import { isPathComponent, reportUsage } from "../shell.js";
import type { Io } from "../types.js";

/** A task id, and the project tag it carries. */
export type TaskId = { tag: string; id: string };

/**
 * The task id one argument states, or nothing where it states none.
 *
 * The tag is what stands before the first `-`, which the engine's own name rule
 * makes unambiguous: a tag holds letters and digits alone, so the first `-` of
 * an id ends it. Whether that tag names a project, and whether the rest names a
 * task, is the daemon's to say.
 */
export function taskIdOf(text: string): TaskId | undefined {
  const dash = text.indexOf("-");

  if (dash <= 0 || dash === text.length - 1) return undefined;

  const tag = text.slice(0, dash);

  return isPathComponent(tag) && isPathComponent(text) ? { tag, id: text } : undefined;
}

/** The task the verb acts on, or the code the fault in its id reported with. */
export function readTaskId(io: Io, command: string, text: string | undefined): TaskId | number {
  if (text === undefined) return reportUsage(io, `${command} needs a task id`);

  return taskIdOf(text) ?? reportUsage(io, `not a task id: ${text}`);
}

/**
 * The tag a value states, or the code the fault in it reported with.
 *
 * An empty value is no value: an unset shell variable states no project rather
 * than one named "". The tag stands as one path component of the tree, which is
 * what keeps `buildPath` from ever being handed a value a URL would resolve away.
 */
function readTag(io: Io, text: string | undefined, missing: string): string | number {
  if (text === undefined || text === "") return reportUsage(io, missing);

  return isPathComponent(text) ? text : reportUsage(io, `not a project tag: ${text}`);
}

/** The project a verb acts on, from `--project`, or the code the fault in its tag reported with. */
export function readProjectTag(io: Io, command: string, text: string | undefined): string | number {
  return readTag(io, text, `${command} needs --project <tag>`);
}

/** The project a verb acts on, from a positional argument, or the code the fault in its tag reported with. */
export function readProjectTagArgument(io: Io, command: string, text: string | undefined): string | number {
  return readTag(io, text, `${command} needs a project tag`);
}

/** A number as it may be typed in an address: a decimal run, and nothing else. */
const DECIMAL = /^\d+$/;

/**
 * The number one argument states, or the code the fault in it reported with.
 * `what` is how a fault names the number.
 *
 * The number is wrapped, because an exit code is a number too and the caller has
 * to tell one from the other.
 */
export function readNumber(
  io: Io,
  command: string,
  what: string,
  text: string | undefined,
): { id: number } | number {
  if (text === undefined) return reportUsage(io, `${command} needs a ${what}`);

  const id = Number(text);

  return DECIMAL.test(text) && Number.isSafeInteger(id) ? { id } : reportUsage(io, `not a ${what}: ${text}`);
}

/** A schedule: the tag of its project, and its number in that project. */
export type ScheduleAddress = { tag: string; id: number };

/** The schedule a verb acts on, from its two arguments, or the code the fault in them reported with. */
export function readScheduleAddress(io: Io, command: string, positionals: string[]): ScheduleAddress | number {
  const tag = readProjectTagArgument(io, command, positionals[0]);

  if (typeof tag === "number") return tag;

  const number = readNumber(io, command, "schedule number", positionals[1]);

  return typeof number === "number" ? number : { tag, id: number.id };
}
