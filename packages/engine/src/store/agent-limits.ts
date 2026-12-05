// The usage limit of each agent that a chat met last, by agent. Only the
// daemon writes the file; a hand edit applies to the next read.

import { isTimestamp } from "../format/schema.js";
import { isRecord } from "../format/values.js";
import { makeDirectory, replaceFile } from "./atomic.js";
import { readJsonObject } from "./json-object.js";
import { agentLimitsPath, expandRoot } from "./paths.js";
import type { StoreDiagnostic } from "./types.js";

/** ISO 8601 times: `at` of the limit that a chat met, and `resetsAt` of its end when it is known. */
export type AgentLimitEntry = { at: string; resetsAt?: string };

/** A file that the read cannot use, and each entry of an agent that it cannot use, give one diagnostic. */
export type AgentLimitsRead = { entries: Record<string, AgentLimitEntry>; diagnostics: StoreDiagnostic[] };

export type AgentLimitsStore = {
  readonly path: string;
  /** A missing file has no entries. */
  read(): Promise<AgentLimitsRead>;
  /** Replaces the file with `entries`. The writes run one at a time. */
  write(entries: Readonly<Record<string, AgentLimitEntry>>): Promise<void>;
};

function entryOf(value: unknown): AgentLimitEntry | undefined {
  if (!isRecord(value)) return undefined;
  const { at, resetsAt } = value;
  if (typeof at !== "string" || !isTimestamp(at)) return undefined;
  if (resetsAt === undefined) return { at };
  return typeof resetsAt === "string" && isTimestamp(resetsAt) ? { at, resetsAt } : undefined;
}

export function openAgentLimits(root?: string): AgentLimitsStore {
  const expanded = expandRoot(root);
  const path = agentLimitsPath(expanded);
  let writes: Promise<unknown> = Promise.resolve();

  async function replace(entries: Readonly<Record<string, AgentLimitEntry>>): Promise<void> {
    await makeDirectory(expanded);
    await replaceFile(path, `${JSON.stringify(entries, null, 2)}\n`);
  }

  return {
    path,
    async read() {
      const { stored, fault } = await readJsonObject(path);
      if (fault !== undefined) return { entries: {}, diagnostics: [{ code: "config-unreadable", message: fault, path }] };
      const usable: [string, AgentLimitEntry][] = [];
      const diagnostics: StoreDiagnostic[] = [];
      for (const [agent, value] of Object.entries(stored)) {
        const entry = entryOf(value);
        if (entry === undefined) {
          diagnostics.push({ code: "config-unreadable", message: `the limit of ${agent} is not usable`, path });
        } else {
          usable.push([agent, entry]);
        }
      }
      return { entries: Object.fromEntries(usable), diagnostics };
    },
    write(entries) {
      const run = writes.then(() => replace(entries));
      writes = run.catch(() => undefined);
      return run;
    },
  };
}
