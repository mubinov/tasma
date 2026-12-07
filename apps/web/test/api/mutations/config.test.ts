import { MutationObserver, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { createClient, type TransportReply } from "@tasma/protocol";
import { renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { createAppQueryClient } from "../../../src/api/client";
import {
  continueAfterLimitOptions,
  defaultAgentOptions,
  failureKind,
  usePendingContinueAfterLimit,
  usePendingDefaultAgent,
  type ContinueAfterLimitWrite,
  type DefaultAgentWrite,
} from "../../../src/api/mutations";
import { daemonKeys, setupQuery, userConfigQuery } from "../../../src/api/queries";
import { useNoticeStore } from "../../../src/store/notices";
import { FULL, heldBack, readsOf, refusalReply, setupStatus, stubTransport, successReply, userConfig } from "../../helpers";

const PATCH = "PATCH /config";

const WRITE: DefaultAgentWrite = {
  agent: "codex",
  failure: { title: "No new default", line: (error) => `line of ${failureKind(error.cause)}` },
};

const CONFIG = userConfig({ default_agent: { value: "codex", set: true } });

const REFUSED = refusalReply(422, { kind: "store", code: "config-change-invalid", message: "codex is not offered" });

function setup(replies: Record<string, TransportReply | Promise<TransportReply>> = {}) {
  const stub = stubTransport({ [PATCH]: successReply(CONFIG), [FULL]: successReply(setupStatus()), ...replies });
  const client = createClient(stub.transport);
  const queryClient = createAppQueryClient();
  const observer = new MutationObserver(queryClient, defaultAgentOptions(queryClient, client));

  return { ...stub, client, queryClient, observer };
}

function notices() {
  return useNoticeStore.getState().notices;
}

beforeEach(() => {
  useNoticeStore.setState({ notices: [], dismissed: new Map() });
});

describe("defaultAgentOptions", () => {
  it("sends the agent as the default agent of the configuration file", async () => {
    const stub = setup();

    await stub.observer.mutate(WRITE);

    expect(stub.requests.filter(({ path }) => path === "/config").map(({ method, body }) => ({ method, body })))
      .toEqual([{ method: "PATCH", body: { default_agent: "codex" } }]);
  });

  it("stays pending until the setup read after the change has ended", async () => {
    const held = heldBack();
    const stub = setup();
    const unsubscribe = new QueryObserver(stub.queryClient, setupQuery(stub.client, { mode: "full" })).subscribe(() => {});

    await expect.poll(() => stub.paths.filter((path) => path === FULL).length).toBe(1);
    stub.replies[FULL] = held.reply;

    const write = stub.observer.mutate(WRITE);

    await expect.poll(() => stub.paths.filter((path) => path === FULL).length).toBe(2);
    expect(stub.observer.getCurrentResult().isPending).toBe(true);

    held.answer(successReply(setupStatus()));
    await write;

    expect(stub.observer.getCurrentResult().isSuccess).toBe(true);
    unsubscribe();
  });

  it.each([
    ["an answer", successReply(setupStatus())],
    ["a failure", refusalReply(500, { kind: "daemon", code: "internal", message: "no status" })],
  ])("stays pending until the last of the reads that replace its read ends with %s", async (_, end) => {
    const reads = [heldBack(), heldBack(), heldBack()];
    const stub = setup();
    const unsubscribe = new QueryObserver(stub.queryClient, setupQuery(stub.client, { mode: "full" })).subscribe(() => {});
    const fullReads = () => stub.paths.filter((path) => path === FULL).length;

    await expect.poll(fullReads).toBe(1);
    stub.replies[FULL] = reads[0]!.reply;
    const write = stub.observer.mutate(WRITE);
    await expect.poll(fullReads).toBe(2);

    // Two replies of the change feed, each with an event that marks every daemon query old.
    for (const [index, read] of reads.slice(1).entries()) {
      stub.replies[FULL] = read.reply;
      void stub.queryClient.invalidateQueries({ queryKey: daemonKeys.all });
      await expect.poll(fullReads).toBe(3 + index);
    }

    reads[0]!.answer(successReply(setupStatus()));
    reads[1]!.answer(successReply(setupStatus()));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(stub.observer.getCurrentResult().isPending).toBe(true);

    reads[2]!.answer(end);
    await write;

    expect(stub.observer.getCurrentResult().isSuccess).toBe(true);
    unsubscribe();
  });

  it("opens the notice of the failure with the words of the daemon, and sends no retry", async () => {
    const stub = setup({ [PATCH]: REFUSED });

    await expect(stub.observer.mutate(WRITE)).rejects.toThrow("codex is not offered");

    expect(stub.paths.filter((path) => path === "/config")).toHaveLength(1);
    expect(notices()).toHaveLength(1);
    expect(notices()[0]).toMatchObject({ key: "default-agent-failure", form: "failure", title: "No new default", line: "line of refused" });
    expect(notices()[0]!.words.join()).toContain("codex is not offered");
  });

  it("keeps one notice after two failures", async () => {
    const stub = setup({ [PATCH]: REFUSED });

    await expect(stub.observer.mutate(WRITE)).rejects.toThrow();
    await expect(stub.observer.mutate(WRITE)).rejects.toThrow();

    expect(notices()).toHaveLength(1);
  });

  it("closes the notice of an earlier failure when a change succeeds", async () => {
    const stub = setup({ [PATCH]: REFUSED });

    await expect(stub.observer.mutate(WRITE)).rejects.toThrow();
    expect(notices()).toHaveLength(1);

    stub.replies[PATCH] = successReply(CONFIG);
    await stub.observer.mutate(WRITE);

    expect(notices()).toEqual([]);
  });
});

describe("usePendingDefaultAgent", () => {
  it("gives the agent of the change while it runs, and nothing after it", async () => {
    const held = heldBack();
    const stub = setup({ [PATCH]: held.reply });
    const { result } = renderHook(() => usePendingDefaultAgent(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        createElement(QueryClientProvider, { client: stub.queryClient }, children)
      ),
    });

    expect(result.current).toBeUndefined();

    const write = stub.observer.mutate(WRITE);

    await waitFor(() => {
      expect(result.current).toBe("codex");
    });

    held.answer(successReply(CONFIG));
    await write;

    await waitFor(() => {
      expect(result.current).toBeUndefined();
    });
  });
});

const LIMIT_WRITE: ContinueAfterLimitWrite = {
  on: true,
  failure: { title: "No auto-continue", line: (error) => `line of ${failureKind(error.cause)}` },
};

function setupLimit(replies: Record<string, TransportReply | Promise<TransportReply>> = {}) {
  const stub = stubTransport({ [PATCH]: successReply(CONFIG), ...replies });
  const client = createClient(stub.transport);
  const queryClient = createAppQueryClient();
  const observer = new MutationObserver(queryClient, continueAfterLimitOptions(queryClient, client));

  return { ...stub, client, queryClient, observer };
}

describe("continueAfterLimitOptions", () => {
  it("sends the value as continue_after_limit of the configuration file", async () => {
    const stub = setupLimit();

    await stub.observer.mutate(LIMIT_WRITE);

    expect(stub.requests.filter(({ method }) => method === "PATCH").map(({ path, body }) => ({ path, body })))
      .toEqual([{ path: "/config", body: { continue_after_limit: true } }]);
  });

  it("stays pending until the config read after the change has ended", async () => {
    const held = heldBack();
    const stub = setupLimit();
    const unsubscribe = new QueryObserver(stub.queryClient, userConfigQuery(stub.client)).subscribe(() => {});

    await expect.poll(() => readsOf(stub, "/config")).toBe(1);
    stub.replies["/config"] = held.reply;

    const write = stub.observer.mutate(LIMIT_WRITE);

    await expect.poll(() => readsOf(stub, "/config")).toBe(2);
    expect(stub.observer.getCurrentResult().isPending).toBe(true);

    held.answer(successReply(CONFIG));
    await write;

    expect(stub.observer.getCurrentResult().isSuccess).toBe(true);
    unsubscribe();
  });

  it.each([
    ["an answer", successReply(CONFIG)],
    ["a failure", refusalReply(500, { kind: "daemon", code: "internal", message: "no config" })],
  ])("stays pending until the last of the reads that two config events start ends with %s", async (_, end) => {
    const reads = [heldBack(), heldBack(), heldBack()];
    const stub = setupLimit();
    const unsubscribe = new QueryObserver(stub.queryClient, userConfigQuery(stub.client)).subscribe(() => {});

    await expect.poll(() => readsOf(stub, "/config")).toBe(1);
    stub.replies["/config"] = reads[0]!.reply;
    const write = stub.observer.mutate(LIMIT_WRITE);
    await expect.poll(() => readsOf(stub, "/config")).toBe(2);

    // Two replies of the change feed, each with a `config` event, which marks every daemon query old.
    for (const [index, read] of reads.slice(1).entries()) {
      stub.replies["/config"] = read.reply;
      void stub.queryClient.invalidateQueries({ queryKey: daemonKeys.all });
      await expect.poll(() => readsOf(stub, "/config")).toBe(3 + index);
    }

    reads[0]!.answer(successReply(CONFIG));
    reads[1]!.answer(successReply(CONFIG));
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(stub.observer.getCurrentResult().isPending).toBe(true);

    reads[2]!.answer(end);
    await write;

    expect(stub.observer.getCurrentResult().isSuccess).toBe(true);
    unsubscribe();
  });

  it("opens the notice of the failure with the words of the daemon, and sends no retry", async () => {
    const stub = setupLimit({ [PATCH]: REFUSED });

    await expect(stub.observer.mutate(LIMIT_WRITE)).rejects.toThrow("codex is not offered");

    expect(stub.requests.filter(({ method }) => method === "PATCH")).toHaveLength(1);
    expect(notices()).toHaveLength(1);
    expect(notices()[0]).toMatchObject({
      key: "continue-after-limit-failure",
      form: "failure",
      title: "No auto-continue",
      line: "line of refused",
    });
    expect(notices()[0]!.words.join()).toContain("codex is not offered");
  });

  it("closes the notice of an earlier failure when a change succeeds", async () => {
    const stub = setupLimit({ [PATCH]: REFUSED });

    await expect(stub.observer.mutate(LIMIT_WRITE)).rejects.toThrow();
    await expect(stub.observer.mutate(LIMIT_WRITE)).rejects.toThrow();
    expect(notices()).toHaveLength(1);

    stub.replies[PATCH] = successReply(CONFIG);
    await stub.observer.mutate(LIMIT_WRITE);

    expect(notices()).toEqual([]);
  });
});

describe("usePendingContinueAfterLimit", () => {
  it("gives the value of the change while it runs, and nothing after it, and not the agent of a default agent write", async () => {
    const held = heldBack();
    const agentHeld = heldBack();
    const stub = setupLimit({ [PATCH]: agentHeld.reply });
    const agentWrite = new MutationObserver(stub.queryClient, defaultAgentOptions(stub.queryClient, stub.client));
    const { result } = renderHook(() => usePendingContinueAfterLimit(), {
      wrapper: ({ children }: { children: ReactNode }) => (
        createElement(QueryClientProvider, { client: stub.queryClient }, children)
      ),
    });

    const pendingAgent = agentWrite.mutate(WRITE);
    await expect.poll(() => agentWrite.getCurrentResult().isPending).toBe(true);

    expect(result.current).toBeUndefined();

    stub.replies[PATCH] = held.reply;
    const write = stub.observer.mutate({ ...LIMIT_WRITE, on: false });

    await waitFor(() => {
      expect(result.current).toBe(false);
    });

    held.answer(successReply(CONFIG));
    agentHeld.answer(successReply(CONFIG));
    await Promise.all([write, pendingAgent]);

    await waitFor(() => {
      expect(result.current).toBeUndefined();
    });
  });
});
