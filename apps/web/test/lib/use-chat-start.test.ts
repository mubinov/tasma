import type { AgentSetup, ChatAgent, TransportReply } from "@tasma/protocol";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CHAT_CLIENT } from "../../src/api/mutations";
import { agentSetupQuery, setupQuery } from "../../src/api/queries";
import { useChatStart } from "../../src/lib/use-chat-start";
import type { RouterContext } from "../../src/routes";
import { useNoticeStore } from "../../src/store/notices";
import { chatRecord } from "../chat-daemon";
import {
  agentEntry,
  FULL_SKIPPED,
  heldBack,
  readsOf,
  refusalReply,
  routerWrapper,
  setupStatus,
  startOf,
  stubTransport,
  successReply,
  testContext,
} from "../helpers";
import { frame } from "../setup/notice-store";

const CHATS = "/projects/SAGA/tasks/SAGA-3/chats";

const START = `POST ${CHATS}`;

const TWO = [agentEntry("claude"), agentEntry("codex")];

const STARTED = successReply({ chat: chatRecord({ chat: 1, step: "research", seq: 3, state: "working" }), started: true });

type Stub = ReturnType<typeof stubTransport>;

type World = { stub: Stub; context: RouterContext };

beforeEach(() => {
  useNoticeStore.setState({ notices: [], dismissed: new Map() });
});

afterEach(() => {
  cleanup();
});

type WorldOptions = { offered?: AgentSetup[]; answer?: TransportReply; listed?: boolean };

/** A daemon that answers a start with `answer`, the gate read of `offered`, and with `listed` the agent list. */
function world({ offered = TWO, answer = STARTED, listed = true }: WorldOptions = {}): World {
  const stub = stubTransport({
    [START]: answer,
    [CHATS]: successReply([]),
    [FULL_SKIPPED]: successReply(setupStatus({ agents: TWO, defaultAgent: "claude" })),
  });
  const context = testContext(stub.transport);
  const status = setupStatus({ agents: offered, defaultAgent: "claude" });

  context.queryClient.setQueryData(setupQuery(context.client, { mode: "start" }).queryKey, {
    data: startOf(status),
    diagnostics: [],
  });
  if (listed) {
    context.queryClient.setQueryData(agentSetupQuery(context.client).queryKey, { data: status, diagnostics: [] });
  }
  return { stub, context };
}

/** Starts the chat of `research` from the card, as a menu does, and waits for the start to end. */
async function start({ stub, context }: World, restart?: number, agent?: ChatAgent): Promise<void> {
  const { result } = renderHook(() => useChatStart("SAGA", "SAGA-3"), { wrapper: routerWrapper(context) });

  act(() => {
    result.current("research", "card", restart, agent);
  });
  await waitFor(() => {
    expect(stub.requests.some(({ method, path }) => method === "POST" && path === CHATS)).toBe(true);
  });
  await waitFor(() => {
    expect(context.queryClient.isMutating()).toBe(0);
  });
}

function startBody({ stub }: World): unknown {
  return stub.requests.find(({ method, path }) => method === "POST" && path === CHATS)?.body;
}

function spoken(): string[] {
  return useNoticeStore.getState().announced.map(({ words }) => words);
}

describe("the request", () => {
  it.each<[string, number | undefined, ChatAgent | undefined, unknown]>([
    ["no agent for a start with none", undefined, undefined, { client: CHAT_CLIENT }],
    ["the picked agent", undefined, "codex", { client: CHAT_CLIENT, agent: "codex" }],
    ["a restart and its agent", 2, "codex", { client: CHAT_CLIENT, restart: true, agent: "codex" }],
  ])("holds %s", async (_case, restart, agent, body) => {
    const target = world();

    await start(target, restart, agent);

    expect(startBody(target)).toEqual(body);
  });
});

describe("the announcement", () => {
  it.each<[string, number | undefined, ChatAgent | undefined, string]>([
    ["a start with no agent", undefined, undefined, "Starting the research chat of SAGA-3"],
    ["a start in a picked agent", undefined, "codex", "Starting the research chat of SAGA-3 in Codex"],
    ["a restart in a picked agent", 2, "claude", "Restarting the research chat of SAGA-3 in Claude"],
  ])("names the agent of %s only when it was picked", async (_case, restart, agent, words) => {
    await start(world(), restart, agent);
    await frame();

    expect(spoken()[0]).toBe(words);
  });
});

describe("the read of the agent list after a start", () => {
  it("runs when the answer arrives, with no observer of the list, and not before", async () => {
    const target = world();
    const { reply, answer } = heldBack();
    target.stub.replies[START] = reply;
    const { result } = renderHook(() => useChatStart("SAGA", "SAGA-3"), { wrapper: routerWrapper(target.context) });

    act(() => {
      result.current("research", "card");
    });
    await waitFor(() => {
      expect(startBody(target)).toBeDefined();
    });
    await frame();

    expect(readsOf(target.stub, FULL_SKIPPED)).toBe(0);

    await act(async () => {
      answer(STARTED);
    });

    await waitFor(() => {
      expect(readsOf(target.stub, FULL_SKIPPED)).toBe(1);
    });
  });

  it.each<[string, number | undefined, TransportReply]>([
    ["a restart", 2, STARTED],
    ["a start whose chat failed", undefined, successReply({ chat: chatRecord({ chat: 1, state: "failed" }), started: true })],
  ])("runs after %s", async (_case, restart, answer) => {
    const target = world({ answer });

    await start(target, restart);

    expect(readsOf(target.stub, FULL_SKIPPED)).toBe(1);
  });

  it("keeps the last answer when it fails", async () => {
    const target = world();
    target.stub.replies[FULL_SKIPPED] = refusalReply(500, { kind: "daemon", code: "internal", message: "The shell did not start." });

    await start(target);
    await waitFor(() => {
      expect(readsOf(target.stub, FULL_SKIPPED)).toBe(1);
    });
    await frame();

    const { queryClient, client } = target.context;
    expect(queryClient.getQueryData(agentSetupQuery(client).queryKey)?.data.agents).toEqual(TWO);
  });

  it.each<[string, Parameters<typeof world>[0]]>([
    ["a refused start", { answer: refusalReply(409, { kind: "daemon", code: "chat-agent-differs", message: "another agent" }) }],
    ["a list that is not in the cache", { listed: false }],
    ["one offered agent", { offered: [agentEntry("claude")] }],
  ])("does not run for %s", async (_case, options) => {
    const target = world(options);

    await start(target, undefined, "codex");
    await frame();

    expect(readsOf(target.stub, FULL_SKIPPED)).toBe(0);
  });
});
