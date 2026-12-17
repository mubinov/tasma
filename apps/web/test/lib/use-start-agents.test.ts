import type { AgentSetup, ChatAgent, SetupStatus, TransportReply } from "@tasma/protocol";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor, type RenderHookResult } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agentSetupQuery, setupQuery } from "../../src/api/queries";
import { useFullSetupRead } from "../../src/lib/use-full-setup-read";
import { useStartAgents, type StartAgents, type StartAgentsInput } from "../../src/lib/use-start-agents";
import type { RouterContext } from "../../src/routes";
import { useUiStore } from "../../src/store/ui";
import {
  agentEntry,
  FULL,
  FULL_SKIPPED,
  heldBack,
  NOT_INSTALLED,
  readsOf,
  refusalReply,
  routerWrapper,
  setupStatus,
  startOf,
  stubTransport,
  successReply,
  testContext,
} from "../helpers";

const CLAUDE = agentEntry("claude");

const CODEX = agentEntry("codex");

const CODEX_LOGGED_OUT = agentEntry("codex", { loggedIn: "fail" });

const CODEX_MISSING = agentEntry("codex", NOT_INSTALLED);

const REFUSED = refusalReply(500, { kind: "daemon", code: "internal", message: "The shell did not start." });

const NOW = new Date("2026-03-02T10:00:00Z").getTime();

type Stub = ReturnType<typeof stubTransport>;

type World = { stub: Stub; context: RouterContext };

type Hook = RenderHookResult<StartAgents, StartAgentsInput>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  useUiStore.setState({ skillCheckStopped: false });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function status(agents: AgentSetup[], defaultAgent?: ChatAgent): SetupStatus {
  return setupStatus({ agents, ...(defaultAgent === undefined ? {} : { defaultAgent }) });
}

/** A daemon whose full read answers `answer`, and a context whose cache holds the start read of the gate. */
function world(offered: AgentSetup[], answer?: SetupStatus | TransportReply): World {
  const reply = answer === undefined || "status" in answer ? answer : successReply(answer);
  const stub = stubTransport(reply === undefined ? {} : { [FULL_SKIPPED]: reply });
  const context = testContext(stub.transport);
  const { queryKey } = setupQuery(context.client, { mode: "start" });

  context.queryClient.setQueryData(queryKey, { data: startOf(status(offered)), diagnostics: [] });
  return { stub, context };
}

function reads({ stub }: World): number {
  return readsOf(stub, FULL_SKIPPED);
}

function render({ context }: World, initialProps: StartAgentsInput = { workflowStep: undefined, enabled: true }): Hook {
  return renderHook((props: StartAgentsInput) => useStartAgents(props), {
    initialProps,
    wrapper: routerWrapper(context),
  });
}

/** Lets the query cache tell its observers, which it does on a later task. */
async function settled(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

async function focusWindow(): Promise<void> {
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  await settled();
}

async function firstAnswer(target: World, hook: Hook): Promise<void> {
  await waitFor(() => {
    expect(hook.result.current.choices.length).toBeGreaterThan(0);
  });
  expect(reads(target)).toBe(1);
}

describe("the choices", () => {
  it("are empty and nothing reads when one agent is offered", async () => {
    const target = world([CLAUDE], status([CLAUDE], "claude"));

    const { result } = render(target);
    await settled();

    expect(result.current).toEqual({ choices: [], main: undefined });
    expect(reads(target)).toBe(0);
  });

  it("are empty when one of the two offered agents is ready", async () => {
    const target = world([CLAUDE, CODEX], status([CLAUDE, CODEX_LOGGED_OUT], "claude"));

    const { result } = render(target);
    await waitFor(() => {
      expect(reads(target)).toBe(1);
    });
    await settled();

    expect(result.current).toEqual({ choices: [], main: undefined });
  });

  it("are the ready agents in the order of the setup status", async () => {
    const target = world([CLAUDE, CODEX], status([CODEX, CLAUDE], "claude"));

    const { result } = render(target);

    await waitFor(() => {
      expect(result.current.choices).toEqual(["codex", "claude"]);
    });
  });

  it("are empty when the first read fails", async () => {
    const target = world([CLAUDE, CODEX], REFUSED);

    const { result } = render(target);
    await waitFor(() => {
      expect(reads(target)).toBe(1);
    });
    await settled();

    expect(result.current).toEqual({ choices: [], main: undefined });
  });

  it("keep the last answer when a later read fails", async () => {
    const target = world([CLAUDE, CODEX], status([CLAUDE, CODEX], "claude"));
    const hook = render(target);
    await firstAnswer(target, hook);
    target.stub.replies[FULL_SKIPPED] = REFUSED;

    await act(async () => {
      await target.context.queryClient.refetchQueries({ queryKey: agentSetupQuery(target.context.client).queryKey });
    });
    await settled();

    expect(reads(target)).toBe(2);
    expect(hook.result.current.choices).toEqual(["claude", "codex"]);
  });

  it("come from the cache with enabled false, which reads nothing", async () => {
    const target = world([CLAUDE, CODEX], status([CLAUDE, CODEX], "claude"));

    const empty = render(target, { workflowStep: undefined, enabled: false });
    await settled();

    expect(empty.result.current.choices).toEqual([]);
    expect(reads(target)).toBe(0);

    act(() => {
      target.context.queryClient.setQueryData(agentSetupQuery(target.context.client).queryKey, {
        data: status([CLAUDE, CODEX], "claude"),
        diagnostics: [],
      });
    });
    await settled();

    expect(empty.result.current.choices).toEqual(["claude", "codex"]);
    expect(reads(target)).toBe(0);
  });
});

describe("the reads at a mount", () => {
  it("read only when the entry has no answer or was invalidated", async () => {
    const target = world([CLAUDE, CODEX], status([CLAUDE, CODEX], "claude"));
    const first = render(target);
    await firstAnswer(target, first);
    first.unmount();

    const second = render(target);
    await settled();
    second.rerender({ workflowStep: undefined, enabled: false });
    second.rerender({ workflowStep: undefined, enabled: true });
    await settled();

    expect(reads(target)).toBe(1);
    second.unmount();

    await act(async () => {
      await target.context.queryClient.invalidateQueries({ queryKey: agentSetupQuery(target.context.client).queryKey });
    });
    render(target);

    await waitFor(() => {
      expect(reads(target)).toBe(2);
    });
  });

  it("read at each mount after a failed read, until a read succeeds", async () => {
    const target = world([CLAUDE, CODEX], REFUSED);
    const first = render(target);
    await waitFor(() => {
      expect(reads(target)).toBe(1);
    });
    await settled();
    first.unmount();

    const second = render(target);
    await waitFor(() => {
      expect(reads(target)).toBe(2);
    });
    await settled();
    second.unmount();
    target.stub.replies[FULL_SKIPPED] = successReply(status([CLAUDE, CODEX], "claude"));

    const third = render(target);
    await waitFor(() => {
      expect(third.result.current.choices).toEqual(["claude", "codex"]);
    });
    third.unmount();

    render(target);
    await settled();

    expect(reads(target)).toBe(3);
  });
});

describe("the login check", () => {
  it("reads on a window focus when an agent is logged out and the last read is more than 60 s old", async () => {
    const target = world([CLAUDE, CODEX], status([CLAUDE, CODEX_LOGGED_OUT], "claude"));
    render(target);
    await waitFor(() => {
      expect(reads(target)).toBe(1);
    });
    await settled();

    vi.setSystemTime(NOW + 60_000);
    await focusWindow();

    expect(reads(target)).toBe(1);

    vi.setSystemTime(NOW + 60_001);
    await focusWindow();
    await focusWindow();

    expect(reads(target)).toBe(2);
  });

  it("reads at a mount when an agent is logged out and the last read is more than 60 s old", async () => {
    const target = world([CLAUDE, CODEX], status([CLAUDE, CODEX_LOGGED_OUT], "claude"));
    const first = render(target);
    await waitFor(() => {
      expect(reads(target)).toBe(1);
    });
    await settled();
    first.unmount();

    const second = render(target);
    await settled();
    second.unmount();

    expect(reads(target)).toBe(1);

    vi.setSystemTime(NOW + 61_000);
    render(target);

    await waitFor(() => {
      expect(reads(target)).toBe(2);
    });
  });

  it("counts a failed read as the last read", async () => {
    const target = world([CLAUDE, CODEX], status([CLAUDE, CODEX_LOGGED_OUT], "claude"));
    render(target);
    await waitFor(() => {
      expect(reads(target)).toBe(1);
    });
    await settled();
    target.stub.replies[FULL_SKIPPED] = REFUSED;

    vi.setSystemTime(NOW + 61_000);
    await focusWindow();
    expect(reads(target)).toBe(2);

    vi.setSystemTime(NOW + 91_000);
    await focusWindow();
    expect(reads(target)).toBe(2);

    vi.setSystemTime(NOW + 122_000);
    await focusWindow();
    expect(reads(target)).toBe(3);
  });

  it.each([
    ["both agents are ready", status([CLAUDE, CODEX], "claude")],
    ["the other agent is not installed", status([CLAUDE, CODEX_MISSING], "claude")],
  ])("does not read when %s", async (_case, answer) => {
    const target = world([CLAUDE, CODEX], answer);
    render(target);
    await waitFor(() => {
      expect(reads(target)).toBe(1);
    });
    await settled();

    vi.setSystemTime(NOW + 61_000);
    await focusWindow();

    expect(reads(target)).toBe(1);
  });

  it("does not run with enabled false", async () => {
    const target = world([CLAUDE, CODEX], status([CLAUDE, CODEX_LOGGED_OUT], "claude"));
    target.context.queryClient.setQueryData(agentSetupQuery(target.context.client).queryKey, {
      data: status([CLAUDE, CODEX_LOGGED_OUT], "claude"),
      diagnostics: [],
    });
    vi.setSystemTime(NOW + 61_000);

    render(target, { workflowStep: undefined, enabled: false });
    await focusWindow();

    expect(reads(target)).toBe(0);
  });
});

describe("the agent of the main action", () => {
  type MainCase = { workflowStep: StartAgentsInput["workflowStep"]; answer: SetupStatus; main: StartAgents["main"] };

  it.each<[string, MainCase]>([
    ["the step agent when the step names a ready agent", {
      workflowStep: { agent: "codex" },
      answer: status([CLAUDE, CODEX], "claude"),
      main: { agent: "codex", from: "step" },
    }],
    ["the default when the step names no agent", {
      workflowStep: {},
      answer: status([CLAUDE, CODEX], "codex"),
      main: { agent: "codex", from: "default" },
    }],
    ["the default when the step prefers an agent that is not a choice", {
      workflowStep: { agent: "gemini" },
      answer: status([CLAUDE, CODEX], "claude"),
      main: { agent: "claude", from: "default" },
    }],
    ["none when the step requires an agent that is not a choice", {
      workflowStep: { agent: "gemini", agent_required: true },
      answer: status([CLAUDE, CODEX], "claude"),
      main: undefined,
    }],
    ["none when the answer has no default agent", { workflowStep: undefined, answer: status([CLAUDE, CODEX]), main: undefined }],
  ])("is %s", async (_case, { workflowStep, answer, main }) => {
    const target = world([CLAUDE, CODEX], answer);

    const { result } = render(target, { workflowStep, enabled: true });

    await waitFor(() => {
      expect(result.current.choices).toEqual(["claude", "codex"]);
    });
    expect(result.current.main).toEqual(main);
  });
});

describe("the agent of the main action with a usage limit", () => {
  const LATER = new Date(NOW + 30 * 60_000).toISOString();

  const EARLIER = new Date(NOW - 60_000).toISOString();

  type LimitCase = { workflowStep: StartAgentsInput["workflowStep"]; answer: SetupStatus; main: StartAgents["main"] };

  it.each<[string, LimitCase]>([
    ["the default when the preferred step agent is at its limit until a later time", {
      workflowStep: { agent: "codex" },
      answer: status([CLAUDE, agentEntry("codex", { limit: { resetsAt: LATER } })], "claude"),
      main: { agent: "claude", from: "default" },
    }],
    ["the default when the preferred step agent is at a limit with no reset time", {
      workflowStep: { agent: "codex" },
      answer: status([CLAUDE, agentEntry("codex", { limit: {} })], "claude"),
      main: { agent: "claude", from: "default" },
    }],
    ["the step agent when the reset time of its limit is earlier than the clock", {
      workflowStep: { agent: "codex" },
      answer: status([CLAUDE, agentEntry("codex", { limit: { resetsAt: EARLIER } })], "claude"),
      main: { agent: "codex", from: "step" },
    }],
    ["none when the required step agent is at its limit", {
      workflowStep: { agent: "codex", agent_required: true },
      answer: status([CLAUDE, agentEntry("codex", { limit: { resetsAt: LATER } })], "claude"),
      main: undefined,
    }],
    ["none when the preferred step agent at its limit is also the default agent", {
      workflowStep: { agent: "codex" },
      answer: status([CLAUDE, agentEntry("codex", { limit: { resetsAt: LATER } })], "codex"),
      main: undefined,
    }],
    ["the default when the step names no agent and the default agent is at its limit", {
      workflowStep: {},
      answer: status([CLAUDE, agentEntry("codex", { limit: { resetsAt: LATER } })], "codex"),
      main: { agent: "codex", from: "default" },
    }],
  ])("is %s, and the choices keep both agents", async (_case, { workflowStep, answer, main }) => {
    const target = world([CLAUDE, CODEX], answer);

    const { result } = render(target, { workflowStep, enabled: true });

    await waitFor(() => {
      expect(result.current.choices).toEqual(["claude", "codex"]);
    });
    expect(result.current.main).toEqual(main);
  });

  it("goes back to the step agent when the clock passes the reset time", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(NOW);
    const target = world([CLAUDE, CODEX], status([CLAUDE, agentEntry("codex", { limit: { resetsAt: LATER } })], "claude"));
    const { result } = render(target, { workflowStep: { agent: "codex" }, enabled: true });
    // The `waitFor` of the library polls with the faked `setInterval`.
    await vi.waitFor(async () => {
      await settled();
      expect(result.current.main).toEqual({ agent: "claude", from: "default" });
    });

    act(() => {
      vi.advanceTimersByTime(31 * 60_000);
    });

    expect(result.current.main).toEqual({ agent: "codex", from: "step" });
  });
});

describe("the entry of the agent list", () => {
  function entry({ context }: World): unknown {
    return context.queryClient.getQueryData(agentSetupQuery(context.client).queryKey)?.data;
  }

  function renderFullRead({ context }: World): void {
    renderHook(() => useFullSetupRead(context.client, false), {
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(QueryClientProvider, { client: context.queryClient }, children),
    });
  }

  it("takes each answer of the full read of Setup and Settings", async () => {
    const answer = status([CLAUDE, CODEX], "codex");
    const target = world([CLAUDE, CODEX]);
    target.stub.replies[FULL] = successReply(answer);

    renderFullRead(target);

    await waitFor(() => {
      expect(entry(target)).toEqual(answer);
    });
    expect(reads(target)).toBe(0);
  });

  it("takes no start read and no placeholder of the full read", async () => {
    const target = world([CLAUDE, CODEX]);
    const { client, queryClient } = target.context;
    target.stub.replies[FULL] = successReply(status([CLAUDE, CODEX], "claude"));
    await queryClient.query({ ...setupQuery(client, { mode: "start" }), staleTime: 0 });

    expect(entry(target)).toBeUndefined();

    renderFullRead(target);
    await waitFor(() => {
      expect(entry(target)).toEqual(status([CLAUDE, CODEX], "claude"));
    });
    const later = status([CLAUDE, CODEX_LOGGED_OUT], "claude");
    queryClient.setQueryData(agentSetupQuery(client).queryKey, { data: later, diagnostics: [] });
    const held = heldBack();
    target.stub.replies[FULL_SKIPPED] = held.reply;

    act(() => {
      useUiStore.getState().setSkillCheckStopped(true);
    });
    await waitFor(() => {
      expect(reads(target)).toBe(1);
    });
    await settled();

    expect(entry(target)).toEqual(later);

    await act(async () => {
      held.answer(successReply(status([CLAUDE, CODEX], "codex")));
    });

    await waitFor(() => {
      expect(entry(target)).toEqual(status([CLAUDE, CODEX], "codex"));
    });
  });
});
