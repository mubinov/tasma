// The config options that each agent sent when it opened its last new session,
// by agent, in the shape of the agent, and the effort option that the agent
// sent with each model as the current model. Only the daemon writes the file; a
// hand edit applies to the next read.

import { isRecord } from "../format/values.js";
import { makeDirectory, replaceFile } from "./atomic.js";
import { readJsonObject } from "./json-object.js";
import { agentOptionsPath, expandRoot } from "./paths.js";
import type { StoreDiagnostic } from "./types.js";

/**
 * `updated` is the time of the write of `options`. `efforts` maps a model id
 * to its effort option, or to `null` for a model that sent none.
 */
export type AgentOptionsEntry = {
  options: Record<string, unknown>[];
  updated: string;
  efforts?: Record<string, Record<string, unknown> | null>;
};

/** A file that the read cannot use, and each entry of an agent that it cannot use, give one diagnostic. */
export type AgentOptionsRead = { lists: Record<string, AgentOptionsEntry>; diagnostics: StoreDiagnostic[] };

export type AgentOptionsStore = {
  readonly path: string;
  /** A missing file has no lists. */
  read(): Promise<AgentOptionsRead>;
  /**
   * Replaces the list of one agent, keeps its efforts and every other key of
   * the file. A file that `read` cannot use is replaced. The writes of the
   * store run one at a time.
   */
  save(agent: string, options: readonly Record<string, unknown>[]): Promise<void>;
  /**
   * Sets the effort of one model of the agent and keeps every other key of the
   * file. Gives false, and writes nothing, when the agent has no usable list.
   */
  saveEffort(agent: string, model: string, option: Record<string, unknown> | null): Promise<boolean>;
};

function listOf(value: Record<string, unknown>): AgentOptionsEntry | undefined {
  const { options, updated } = value;
  if (!Array.isArray(options) || !options.every(isRecord) || typeof updated !== "string") return undefined;
  return { options, updated };
}

/** The usable part of the entry of an agent, and the message of its fault. */
function entryOf(agent: string, value: unknown): { entry?: AgentOptionsEntry; fault?: string } {
  const list = isRecord(value) ? listOf(value) : undefined;
  if (!isRecord(value) || list === undefined) return { fault: `the options of ${agent} are not usable` };
  const { efforts } = value;
  if (efforts === undefined) return { entry: list };
  if (!isRecord(efforts)) return { entry: list, fault: `the efforts of ${agent} are not usable` };
  const entries = Object.entries(efforts);
  const usable = entries.filter((entry): entry is [string, Record<string, unknown> | null] =>
    entry[1] === null || isRecord(entry[1]));
  const entry = { ...list, efforts: Object.fromEntries(usable) };
  return usable.length === entries.length ? { entry } : { entry, fault: `some efforts of ${agent} are not usable` };
}

export function openAgentOptions(root?: string): AgentOptionsStore {
  const expanded = expandRoot(root);
  const path = agentOptionsPath(expanded);
  let writes: Promise<unknown> = Promise.resolve();

  function inTurn<T>(write: () => Promise<T>): Promise<T> {
    const run = writes.then(write);
    writes = run.catch(() => undefined);
    return run;
  }

  async function writeStored(stored: Record<string, unknown>): Promise<void> {
    await makeDirectory(expanded);
    await replaceFile(path, `${JSON.stringify(stored, null, 2)}\n`);
  }

  async function write(agent: string, options: readonly Record<string, unknown>[]): Promise<void> {
    const { stored } = await readJsonObject(path);
    const old = stored[agent];
    const efforts = isRecord(old) && isRecord(old.efforts) ? { efforts: old.efforts } : {};
    await writeStored({ ...stored, [agent]: { options, updated: new Date().toISOString(), ...efforts } });
  }

  async function writeEffort(agent: string, model: string, option: Record<string, unknown> | null): Promise<boolean> {
    const { stored } = await readJsonObject(path);
    const entry = stored[agent];
    if (!isRecord(entry) || listOf(entry) === undefined) return false;
    const efforts = isRecord(entry.efforts) ? entry.efforts : {};
    await writeStored({ ...stored, [agent]: { ...entry, efforts: { ...efforts, [model]: option } } });
    return true;
  }

  return {
    path,
    async read() {
      const { stored, fault } = await readJsonObject(path);
      if (fault !== undefined) return { lists: {}, diagnostics: [{ code: "config-unreadable", message: fault, path }] };
      const usable: [string, AgentOptionsEntry][] = [];
      const diagnostics: StoreDiagnostic[] = [];
      for (const [agent, value] of Object.entries(stored)) {
        const { entry, fault } = entryOf(agent, value);
        if (fault !== undefined) diagnostics.push({ code: "config-unreadable", message: fault, path });
        if (entry !== undefined) usable.push([agent, entry]);
      }
      return { lists: Object.fromEntries(usable), diagnostics };
    },
    save(agent, options) {
      return inTurn(() => write(agent, options));
    },
    saveEffort(agent, model, option) {
      return inTurn(() => writeEffort(agent, model, option));
    },
  };
}
