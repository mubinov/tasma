// Whether each agent is at its usage limit now, and until when: the last limit
// that a chat of the agent met, until its reset time or the next output of the
// agent. The file of the engine keeps the state across a restart of the daemon.

import type { AgentLimitEntry, AgentLimitsStore } from "@tasma/engine";
import { DAEMON_NAME, printable } from "@tasma/protocol";
import type { ChatAgent, ChatLimit } from "@tasma/protocol";
import { MONTHS, wallTime, zoneFormat } from "../agents/reset-time.js";
import { causeOf } from "../http/failure.js";

/** How long a limit with no reset time keeps the agent at its limit. */
const NO_TIME_HOLD_MS = 5 * 60 * 60 * 1000;

const AGENT_NAMES: Record<ChatAgent, string> = { claude: "Claude", codex: "Codex" };

/**
 * Why `agent` is not available while it is at `limit`. `<time>` is the day and
 * the clock of `zone`, "10 Nov 05:00", also for a reset later today: the chat
 * log keeps the text, and it is read on later days.
 */
export function limitReason(
  agent: ChatAgent,
  limit: ChatLimit,
  zone = Intl.DateTimeFormat().resolvedOptions().timeZone,
): string {
  const reason = `${AGENT_NAMES[agent]} is at its usage limit`;
  if (limit.resetsAt === undefined) return reason;
  const reset = new Date(wallTime(zoneFormat(zone)!, Date.parse(limit.resetsAt)));
  const clock = [reset.getUTCHours(), reset.getUTCMinutes()].map((part) => String(part).padStart(2, "0")).join(":");
  return `${reason} until ${String(reset.getUTCDate())} ${MONTHS[reset.getUTCMonth()]!} ${clock}`;
}

export type AgentLimits = {
  /** `undefined` for an agent that is free now. */
  limitOf(agent: ChatAgent): ChatLimit | undefined;
  /** Takes each limit that a chat of the agent meets. */
  noteLimit(agent: ChatAgent, limit: ChatLimit): void;
  /** Takes each output of the main agent of a chat that shows that the agent works. It ends the limit of the agent. */
  noteOutput(agent: ChatAgent): void;
};

export async function openAgentLimitState(options: {
  store: AgentLimitsStore;
  now?: () => number;
  stderr?: { write(text: string): unknown };
}): Promise<AgentLimits> {
  const { store, now = Date.now, stderr = process.stderr } = options;

  function fileLine(message: string): void {
    stderr.write(`${DAEMON_NAME}: ${printable(`${store.path}: ${message}`)}\n`);
  }

  const read = await store.read();
  for (const diagnostic of read.diagnostics) fileLine(diagnostic.message);
  const entries = new Map<string, AgentLimitEntry>(Object.entries(read.entries));

  function save(): void {
    store.write(Object.fromEntries(entries)).catch((error: unknown) => {
      fileLine(`the limits of the agents are not saved: ${causeOf(error)}`);
    });
  }

  return {
    limitOf(agent) {
      const entry = entries.get(agent);
      if (entry === undefined) return undefined;
      const time = now();
      const { at, resetsAt } = entry;
      if (resetsAt !== undefined) return Date.parse(resetsAt) > time ? { resetsAt } : undefined;
      return time - Date.parse(at) < NO_TIME_HOLD_MS ? {} : undefined;
    },
    noteLimit(agent, limit) {
      const time = now();
      const kept = entries.get(agent)?.resetsAt;
      if (limit.resetsAt === undefined && kept !== undefined && Date.parse(kept) > time) return;
      const at = new Date(time).toISOString();
      entries.set(agent, limit.resetsAt === undefined ? { at } : { at, resetsAt: limit.resetsAt });
      save();
    },
    noteOutput(agent) {
      if (entries.delete(agent)) save();
    },
  };
}
