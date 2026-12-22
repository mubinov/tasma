// The run state of the schedules of a project, by schedule id. Only the daemon
// writes the file.

import { isTimestamp } from "../format/schema.js";
import { isRecord } from "../format/values.js";
import { replaceFile } from "./atomic.js";
import { isText } from "./chat.js";
import { readJsonObject } from "./json-object.js";
import { projectPaths } from "./paths.js";
import type { ProjectOptions, StoreDiagnostic } from "./types.js";

export type ScheduleRunResult
  = | { kind: "started"; chat: number }
    | { kind: "skipped"; reason: string }
    | { kind: "failed"; reason: string };

export type ScheduleRunState = {
  /** A run before this time does not count as missed. */
  since: string;
  /** The text of what sets the run times of the schedule. */
  rule: string;
  /**
   * The last run: its instant, and the `YYYY-MM-DDTHH:MM` that the clock of the
   * zone showed then. A run with no `result` has not finished its start.
   */
  last?: { at: string; local: string; result?: ScheduleRunResult };
};

export type ScheduleRunsRead = {
  /** The usable entries. */
  runs: Record<string, ScheduleRunState>;
  /** Every entry as the file holds it. A change of one entry writes the others back from here. */
  stored: Record<string, unknown>;
  diagnostics: StoreDiagnostic[];
  /** The error of a read that failed. The file can be intact, so a writer must not replace it. */
  unread?: Error;
};

const LOCAL_PATTERN = /^\d{4}-\d\d-\d\dT\d\d:\d\d$/;

/** More than the UTC offset of any zone. */
const MAX_OFFSET_MS = 86_400_000;

/** Whether `value` is a time that the clock of a zone can show at the instant `at`. */
function isLocalOf(at: string, value: unknown): value is string {
  if (typeof value !== "string" || !LOCAL_PATTERN.test(value) || !isTimestamp(`${value}:00Z`)) return false;
  return Math.abs(Date.parse(`${value}:00Z`) - Date.parse(at)) < MAX_OFFSET_MS;
}

function resultOf(value: unknown): ScheduleRunResult | undefined {
  if (!isRecord(value)) return undefined;
  const { kind, chat, reason } = value;
  if (kind === "started") {
    return Number.isSafeInteger(chat) && (chat as number) >= 1 ? { kind, chat: chat as number } : undefined;
  }
  return (kind === "skipped" || kind === "failed") && isText(reason) ? { kind, reason } : undefined;
}

function lastOf(value: unknown): ScheduleRunState["last"] {
  if (!isRecord(value)) return undefined;
  const { at, local } = value;
  if (!isTimestamp(at) || !isLocalOf(at as string, local)) return undefined;
  const last = { at: at as string, local };
  if (value.result === undefined) return last;
  const result = resultOf(value.result);
  return result && { ...last, result };
}

function stateOf(value: unknown): ScheduleRunState | undefined {
  if (!isRecord(value)) return undefined;
  const { since, rule } = value;
  if (!isTimestamp(since) || !isText(rule)) return undefined;
  const state = { since: since as string, rule };
  if (value.last === undefined) return state;
  const last = lastOf(value.last);
  return last && { ...state, last };
}

/** A missing file has no entries. A file or an entry that cannot be used is left out with one diagnostic. */
export async function readScheduleRuns(options: ProjectOptions): Promise<ScheduleRunsRead> {
  const { project, scheduleRuns: path } = projectPaths(options);
  const finding = (subject: string, fault: string): StoreDiagnostic => ({
    code: "schedules-unreadable",
    message: `the run state of ${subject} of project ${project} is left out: ${fault}`,
    path,
  });

  const { stored, fault, unread } = await readJsonObject(path);
  if (fault !== undefined) {
    const diagnostics = [finding("the schedules", fault)];
    return unread === undefined ? { runs: {}, stored, diagnostics } : { runs: {}, stored, diagnostics, unread };
  }
  const runs: Record<string, ScheduleRunState> = {};
  const diagnostics: StoreDiagnostic[] = [];
  for (const [id, value] of Object.entries(stored)) {
    const state = stateOf(value);
    if (state === undefined) diagnostics.push(finding(`the schedule ${id}`, "the entry is not usable"));
    else runs[id] = state;
  }
  return { runs, stored, diagnostics };
}

/** Replaces the file with `runs`. Concurrent writes of one project are the caller's to order. */
export async function writeScheduleRuns(
  options: ProjectOptions,
  runs: Readonly<Record<string, unknown>>,
): Promise<void> {
  await replaceFile(projectPaths(options).scheduleRuns, `${JSON.stringify(runs, null, 2)}\n`);
}
