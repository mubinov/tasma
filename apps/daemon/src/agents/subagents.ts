// The subagents of one agent process, from the `subagent_update` updates of
// its sessions.

import type { AcpObject, ChatSubagent } from "@tasma/protocol";
import { shortName } from "./background-name.js";

const NO_TITLE = "Agent";

const WORKING_STATES: ReadonlySet<unknown> = new Set(["running", "requires_action"]);

/** `startedAt` is set only while the subagent works. */
type Subagent = { title?: string; description?: string; startedAt?: string };

export type SubagentTracker = {
  /** Reads a `subagent_update` of any session, and gives whether `working()` changed. */
  note(update: AcpObject): boolean;
  /** Whether a `subagent_update` named the session. */
  isSubagent(sessionId: string): boolean;
  /** The subagents that work, in the order of their starts. */
  working(): ChatSubagent[];
};

/** An omitted field keeps its value, and `null` clears it. */
function patched(value: unknown, before: string | undefined): string | undefined {
  if (value === undefined) return before;
  return typeof value === "string" ? value : undefined;
}

function worksAfter(state: unknown, before: boolean): boolean {
  if (state === undefined) return before;
  return state !== null && WORKING_STATES.has((state as AcpObject).state);
}

/** With `roles`, the description of a subagent is its role. */
export function subagentTracker({ roles }: { roles: boolean }): SubagentTracker {
  const subagents = new Map<string, Subagent>();

  function working(): ChatSubagent[] {
    return [...subagents].flatMap(([id, { title, description, startedAt }]) => {
      if (startedAt === undefined) return [];
      const role = roles ? shortName(description) : "";
      return [{ id, name: shortName(title) || NO_TITLE, ...(role === "" ? {} : { role }), startedAt }];
    });
  }

  return {
    note(update) {
      const before = JSON.stringify(working());
      // The ACP connection checks the update against its schema.
      const id = update.sessionId as string;
      const known = subagents.get(id);
      const works = worksAfter(update.state, known?.startedAt !== undefined);
      // A subagent that starts goes to the end of the map, which keeps the order of the starts.
      if (known?.startedAt === undefined && works) subagents.delete(id);
      subagents.set(id, {
        title: patched(update.title, known?.title),
        description: patched(update.description, known?.description),
        startedAt: works ? (known?.startedAt ?? new Date().toISOString()) : undefined,
      });
      return JSON.stringify(working()) !== before;
    },
    isSubagent: (sessionId) => subagents.has(sessionId),
    working,
  };
}
