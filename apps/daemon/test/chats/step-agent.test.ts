import { describe, expect, it } from "vitest";
import type { ChatAgent } from "@tasma/protocol";
import { chooseStepAgent } from "../../src/chats/step-agent.js";
import type { StepAgentChoice } from "../../src/chats/step-agent.js";
import { DaemonError } from "../../src/http/failure.js";

type Step = { name: string; agent?: string; agent_required?: boolean };

/**
 * The choice of a daemon that offers Claude and Codex, with the default agent
 * `defaultAgent` and the reason in `reasons` for each agent that is not
 * available. `calls` counts the checks.
 */
function chooser(options: { defaultAgent?: ChatAgent; reasons?: Partial<Record<ChatAgent, string>> } = {}) {
  const calls = { checked: [] as ChatAgent[], defaults: 0 };
  const choose = (step: Step, given?: ChatAgent): Promise<StepAgentChoice> => chooseStepAgent({
    given,
    step,
    offered: ["claude", "codex"],
    unavailable: async (agent) => {
      calls.checked.push(agent);
      return options.reasons?.[agent];
    },
    defaultAgent: async () => {
      calls.defaults += 1;
      return options.defaultAgent ?? "claude";
    },
  });
  return { choose, calls };
}

const NOT_INSTALLED = { codex: "Codex is not installed" };

describe("chooseStepAgent", () => {
  it("gives the agent of the start, and runs no check", async () => {
    const { choose, calls } = chooser();

    expect(await choose({ name: "build", agent: "codex" }, "claude")).toEqual({ agent: "claude" });
    expect(calls).toEqual({ checked: [], defaults: 0 });
  });

  it("gives the default agent for a step with no agent, and checks no step agent", async () => {
    const { choose, calls } = chooser({ defaultAgent: "codex" });

    expect(await choose({ name: "build" })).toEqual({ agent: "codex" });
    expect(calls).toEqual({ checked: [], defaults: 1 });
  });

  it("gives the step agent when it is available, and asks for no default agent", async () => {
    const { choose, calls } = chooser();

    expect(await choose({ name: "build", agent: "codex" })).toEqual({ agent: "codex" });
    expect(calls).toEqual({ checked: ["codex"], defaults: 0 });
  });

  it("refuses a required step agent that the daemon does not offer, and runs no check", async () => {
    const { choose, calls } = chooser();

    const error: unknown = await choose({ name: "review", agent: "gemini", agent_required: true }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(DaemonError);
    expect(error).toMatchObject({
      code: "agent-not-supported",
      message: 'the step "review" requires the agent "gemini", which Tasma cannot run',
    });
    expect(calls).toEqual({ checked: [], defaults: 0 });
  });

  it("falls back to the default agent for a preferred step agent that the daemon does not offer, and checks no step agent", async () => {
    const { choose, calls } = chooser();

    expect(await choose({ name: "review", agent: "gemini" })).toEqual({
      agent: "claude",
      fallback: { wanted: "gemini", reason: "Tasma cannot run gemini yet" },
    });
    expect(calls).toEqual({ checked: [], defaults: 1 });
  });

  it("fails a required step agent that is not available with the reason, and asks for no default agent", async () => {
    const { choose, calls } = chooser({ reasons: NOT_INSTALLED });

    expect(await choose({ name: "build", agent: "codex", agent_required: true })).toEqual({
      agent: "codex",
      failure: "Codex is not installed",
    });
    expect(calls).toEqual({ checked: ["codex"], defaults: 0 });
  });

  it("fails a preferred step agent that is not available when the default agent is that agent, with no fallback", async () => {
    const { choose, calls } = chooser({ defaultAgent: "codex", reasons: NOT_INSTALLED });

    expect(await choose({ name: "build", agent: "codex" })).toEqual({ agent: "codex", failure: "Codex is not installed" });
    expect(calls).toEqual({ checked: ["codex"], defaults: 1 });
  });

  it("falls back to the default agent for a preferred step agent that is not available", async () => {
    const { choose, calls } = chooser({ reasons: NOT_INSTALLED });

    expect(await choose({ name: "build", agent: "codex", agent_required: false })).toEqual({
      agent: "claude",
      fallback: { wanted: "codex", reason: "Codex is not installed" },
    });
    expect(calls).toEqual({ checked: ["codex"], defaults: 1 });
  });
});
