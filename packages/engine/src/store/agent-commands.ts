// The `availableCommands` that each agent last sent in a chat of a project, by
// agent, as the agent sent them. The file stands in `chats/`, so a rename of the
// project moves it with the chats. Only the daemon writes it; a hand edit
// applies to the next read.

import { isRecord } from "../format/values.js";
import { replaceFile } from "./atomic.js";
import { readJsonObject } from "./json-object.js";
import { agentCommandsPath, projectPaths } from "./paths.js";
import { checkChatsDirectory, openProjectDirectory } from "./store.js";
import type { StoreDiagnostic } from "./types.js";

/** A file that the read cannot use, and each entry of an agent that it cannot use, give one diagnostic. */
export type AgentCommandsRead = { lists: Record<string, Record<string, unknown>[]>; diagnostics: StoreDiagnostic[] };

export type AgentCommandsStore = {
  /** The lists of one project. A missing file has no lists. */
  read(tag: string): Promise<AgentCommandsRead>;
  /**
   * Replaces the list of one agent in one project and keeps every other key of
   * the file. Gives false, and writes nothing, when the stored list is equal.
   * A file that `read` cannot use is replaced. The saves run one at a time, and
   * a save creates no directory.
   */
  save(tag: string, agent: string, commands: readonly Record<string, unknown>[]): Promise<boolean>;
  /** The file of one project, which a line about a failed save names. */
  path(tag: string): string;
};

function listOf(value: unknown): Record<string, unknown>[] | undefined {
  return Array.isArray(value) && value.every(isRecord) ? value : undefined;
}

export function openAgentCommands(root?: string): AgentCommandsStore {
  let saves: Promise<unknown> = Promise.resolve();

  /** A symbolic link at `chats/` is refused, so neither a read nor a write leaves the tree. */
  async function fileOf(tag: string): Promise<string> {
    const paths = projectPaths({ project: tag, root });
    await openProjectDirectory(paths);
    await checkChatsDirectory(paths);
    return agentCommandsPath(paths);
  }

  async function write(tag: string, agent: string, commands: readonly Record<string, unknown>[]): Promise<boolean> {
    const path = await fileOf(tag);
    const { stored } = await readJsonObject(path);
    if (JSON.stringify(stored[agent]) === JSON.stringify(commands)) return false;
    await replaceFile(path, `${JSON.stringify({ ...stored, [agent]: commands }, null, 2)}\n`);
    return true;
  }

  return {
    async read(tag) {
      const path = await fileOf(tag);
      const { stored, fault } = await readJsonObject(path);
      if (fault !== undefined) return { lists: {}, diagnostics: [{ code: "config-unreadable", message: fault, path }] };
      const usable: [string, Record<string, unknown>[]][] = [];
      const diagnostics: StoreDiagnostic[] = [];
      for (const [agent, value] of Object.entries(stored)) {
        const list = listOf(value);
        if (list === undefined) {
          diagnostics.push({ code: "config-unreadable", message: `the commands of ${agent} are not usable`, path });
        } else {
          usable.push([agent, list]);
        }
      }
      return { lists: Object.fromEntries(usable), diagnostics };
    },
    save(tag, agent, commands) {
      const run = saves.then(() => write(tag, agent, commands));
      saves = run.catch(() => undefined);
      return run;
    },
    path(tag) {
      return agentCommandsPath(projectPaths({ project: tag, root }));
    },
  };
}
