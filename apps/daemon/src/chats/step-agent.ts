// The agent of a new step chat: the agent of the start, else the agent of the
// step, else the default agent.

import type { AgentFallback, ChatAgent } from "@tasma/protocol";
import { cannotRun } from "../agents/adapter.js";
import { DaemonError } from "../http/failure.js";

/**
 * The agent of a new step chat. `fallback`: the step prefers an agent that is
 * not available, and the chat runs in the default agent. `failure`: the chat
 * fails with this reason and starts no agent.
 */
export type StepAgentChoice = { agent: ChatAgent; fallback?: AgentFallback; failure?: string };

/**
 * Refuses with `agent-not-supported` a step that requires an agent that the
 * daemon does not offer. The default agent is always offered, so a fallback
 * never runs in `wanted`.
 */
export async function chooseStepAgent(options: {
  given: ChatAgent | undefined;
  step: { name: string; agent?: string; agent_required?: boolean };
  offered: readonly ChatAgent[];
  unavailable: (agent: ChatAgent) => Promise<string | undefined>;
  defaultAgent: () => Promise<ChatAgent>;
}): Promise<StepAgentChoice> {
  const { given, step, offered, unavailable, defaultAgent } = options;
  if (given !== undefined) return { agent: given };
  const { name, agent: wanted, agent_required: required = false } = step;
  if (wanted === undefined) return { agent: await defaultAgent() };

  const agent = offered.find((one) => one === wanted);
  if (agent === undefined) {
    if (required) {
      throw new DaemonError("agent-not-supported", `the step "${name}" requires the agent "${wanted}", which Tasma cannot run`);
    }
    return { agent: await defaultAgent(), fallback: { wanted, reason: cannotRun(wanted) } };
  }

  const reason = await unavailable(agent);
  if (reason === undefined) return { agent };
  if (required) return { agent, failure: reason };
  const byDefault = await defaultAgent();
  return byDefault === agent ? { agent, failure: reason } : { agent: byDefault, fallback: { wanted, reason } };
}
