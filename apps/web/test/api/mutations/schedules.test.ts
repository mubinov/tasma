import { MutationObserver, QueryClientProvider, QueryObserver } from "@tanstack/react-query";
import { createClient, type TransportReply } from "@tasma/protocol";
import { renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { beforeEach, describe, expect, it } from "vitest";
import { createAppQueryClient } from "../../../src/api/client";
import {
  failureKind,
  scheduleDeleteOptions,
  scheduleSwitchOptions,
  usePendingScheduleDeletes,
  usePendingScheduleSwitches,
  type ScheduleDelete,
  type ScheduleSwitch,
} from "../../../src/api/mutations";
import { daemonKeys, schedulesQuery } from "../../../src/api/queries";
import { useNoticeStore } from "../../../src/store/notices";
import { heldBack, readsOf, refusalReply, stubTransport, successReply } from "../../helpers";

const LIST = "/schedules";
const PATH = "/projects/SHOP/schedules/4";
const PATCH = `PATCH ${PATH}`;
const DELETE = `DELETE ${PATH}`;

const OFF: ScheduleSwitch = {
  tag: "SHOP",
  id: 4,
  name: "Check the log",
  on: false,
  failure: { title: "Not turned off", line: (error) => `line of ${failureKind(error.cause)}` },
};

const REMOVE: ScheduleDelete = {
  tag: "SHOP",
  id: 4,
  name: "Check the log",
  failure: { title: "Not deleted", line: (error) => `line of ${failureKind(error.cause)}` },
};

const SWITCHED = successReply({ tag: "SHOP", id: 4 });
const DELETED = successReply({ id: 4 });
const UNREADABLE = refusalReply(500, { kind: "daemon", code: "internal", message: "no list" });
const GONE = refusalReply(404, { kind: "store", code: "schedule-not-found", message: "no scheduled task 4" });
const NO_PROJECT = refusalReply(404, { kind: "store", code: "project-not-found", message: "no project SHOP" });

function setup(replies: Record<string, TransportReply | Promise<TransportReply>> = {}) {
  const stub = stubTransport({ [PATCH]: SWITCHED, [DELETE]: DELETED, ...replies });
  const client = createClient(stub.transport);
  const queryClient = createAppQueryClient();
  const switches = new MutationObserver(queryClient, scheduleSwitchOptions(queryClient, client));
  const deletes = new MutationObserver(queryClient, scheduleDeleteOptions(queryClient, client));

  return {
    ...stub,
    client,
    queryClient,
    /** The two writes, each with the result of its last send. */
    writes: {
      switch: {
        send: (changes: Partial<ScheduleSwitch> = {}) => switches.mutate({ ...OFF, ...changes }),
        result: () => switches.getCurrentResult(),
      },
      delete: {
        send: (changes: Partial<ScheduleDelete> = {}) => deletes.mutate({ ...REMOVE, ...changes }),
        result: () => deletes.getCurrentResult(),
      },
    },
  };
}

/** Shows the list, as the screen does, and waits for its first read. */
async function watchList(stub: ReturnType<typeof setup>): Promise<() => void> {
  const unsubscribe = new QueryObserver(stub.queryClient, schedulesQuery(stub.client)).subscribe(() => {});
  await expect.poll(() => stub.queryClient.isFetching()).toBe(0);
  return unsubscribe;
}

function sent(stub: ReturnType<typeof setup>) {
  return stub.requests.filter(({ method }) => method !== "GET").map(({ method, path, body }) => ({ method, path, body }));
}

function notices() {
  return useNoticeStore.getState().notices;
}

function announced(): string[] {
  return useNoticeStore.getState().announced.map(({ words }) => words);
}

const KINDS = ["switch", "delete"] as const;

beforeEach(() => {
  useNoticeStore.setState({ notices: [], dismissed: new Map(), announced: [] });
});

describe("the requests", () => {
  it.each([true, false])("sends enabled %s for a switch change", async (on) => {
    const stub = setup();

    await stub.writes.switch.send({ on });

    expect(sent(stub)).toEqual([{ method: "PATCH", path: PATH, body: { enabled: on } }]);
  });

  it("sends the delete", async () => {
    const stub = setup();

    await stub.writes.delete.send();

    expect(sent(stub)).toEqual([{ method: "DELETE", path: PATH, body: undefined }]);
  });

  it("sends a delete only after the switch change before it has ended", async () => {
    const held = heldBack();
    const stub = setup({ [PATCH]: held.reply });

    const first = stub.writes.switch.send();
    const second = stub.writes.delete.send();
    await expect.poll(() => sent(stub).length).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(sent(stub).map(({ method }) => method)).toEqual(["PATCH"]);

    held.answer(SWITCHED);
    await Promise.all([first, second]);

    expect(sent(stub).map(({ method }) => method)).toEqual(["PATCH", "DELETE"]);
  });
});

describe.each(KINDS)("a %s that succeeds", (kind) => {
  it.each([
    ["an answer", successReply([])],
    ["a failure", UNREADABLE],
  ])("stays pending until the last of the reads that two events start ends with %s, and only then announces", async (_, end) => {
    const reads = [heldBack(), heldBack(), heldBack()];
    const stub = setup();
    const unsubscribe = await watchList(stub);
    stub.replies[LIST] = reads[0]!.reply;

    const write = stub.writes[kind].send();
    await expect.poll(() => readsOf(stub, LIST)).toBe(2);

    // Two replies of the change feed, each with a `schedule` event.
    for (const [index, read] of reads.slice(1).entries()) {
      stub.replies[LIST] = read.reply;
      void stub.queryClient.invalidateQueries({ queryKey: daemonKeys.schedules() });
      await expect.poll(() => readsOf(stub, LIST)).toBe(3 + index);
    }

    reads[0]!.answer(successReply([]));
    reads[1]!.answer(successReply([]));
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(stub.writes[kind].result().isPending).toBe(true);
    expect(announced()).toEqual([]);

    reads[2]!.answer(end);
    await write;

    expect(stub.writes[kind].result().isSuccess).toBe(true);
    await expect.poll(announced).toHaveLength(1);
    unsubscribe();
  });

  it("closes the notice of an earlier failure of the schedule, also of the other write", async () => {
    const stub = setup({ [PATCH]: NO_PROJECT });
    await expect(stub.writes.switch.send()).rejects.toThrow();
    expect(notices()).toHaveLength(1);

    stub.replies[PATCH] = SWITCHED;
    await stub.writes[kind].send();

    expect(notices()).toEqual([]);
  });
});

it.each([
  ["on", true, "“Check the log” was turned on."],
  ["off", false, "“Check the log” was turned off."],
])("announces a schedule that was turned %s", async (_, on, words) => {
  await setup().writes.switch.send({ on });

  await expect.poll(announced).toEqual([words]);
});

it("announces a schedule that was deleted", async () => {
  await setup().writes.delete.send();

  await expect.poll(announced).toEqual(["“Check the log” was deleted."]);
});

describe.each([
  { kind: "switch", request: PATCH, title: "Not turned off" },
  { kind: "delete", request: DELETE, title: "Not deleted" },
] as const)("a $kind that fails", ({ kind, request, title }) => {
  it("opens a notice with the words of the daemon, and sends no retry", async () => {
    const stub = setup({ [request]: NO_PROJECT });

    await expect(stub.writes[kind].send()).rejects.toThrow("no project SHOP");

    expect(sent(stub)).toHaveLength(1);
    expect(notices()).toHaveLength(1);
    expect(notices()[0]).toMatchObject({ form: "failure", title, line: "line of refused" });
    expect(notices()[0]!.words.join()).toContain("no project SHOP");
  });

  it("sends no retry when no answer came", async () => {
    const stub = setup();
    stub.replies[request] = { status: 502 };

    await expect(stub.writes[kind].send()).rejects.toThrow();

    expect(sent(stub)).toHaveLength(1);
    expect(notices()[0]).toMatchObject({ line: "line of address" });
  });

  it("reads the list again and does not wait for the read", async () => {
    const stub = setup({ [request]: NO_PROJECT });
    const unsubscribe = await watchList(stub);
    stub.replies[LIST] = heldBack().reply;

    await expect(stub.writes[kind].send()).rejects.toThrow();

    await expect.poll(() => readsOf(stub, LIST)).toBe(2);
    expect(stub.writes[kind].result().isError).toBe(true);
    unsubscribe();
  });

  it("keeps one notice for each schedule, and separates two projects with the same id", async () => {
    const stub = setup({
      [request]: NO_PROJECT,
      [request.replace("SHOP", "DOCS")]: NO_PROJECT,
    });

    await expect(stub.writes[kind].send()).rejects.toThrow();
    await expect(stub.writes[kind].send()).rejects.toThrow();
    expect(notices()).toHaveLength(1);

    await expect(stub.writes[kind].send({ tag: "DOCS" })).rejects.toThrow();
    expect(notices()).toHaveLength(2);
  });
});

describe("a schedule that is already gone", () => {
  it("is a success of a delete", async () => {
    const stub = setup({ [DELETE]: GONE });

    await stub.writes.delete.send();

    expect(notices()).toEqual([]);
    await expect.poll(announced).toEqual(["“Check the log” was deleted."]);
  });

  it("is a failure of a switch change", async () => {
    const stub = setup({ [PATCH]: GONE });

    await expect(stub.writes.switch.send()).rejects.toThrow("no scheduled task 4");

    expect(notices()).toHaveLength(1);
  });
});

it("gives the pending and the queued writes by project and id, and nothing after they end", async () => {
  const switched = heldBack();
  const deleted = heldBack();
  const stub = setup({ [PATCH]: switched.reply, "DELETE /projects/DOCS/schedules/4": deleted.reply });
  const { result } = renderHook(() => ({
    switches: usePendingScheduleSwitches(),
    deletes: usePendingScheduleDeletes(),
  }), {
    wrapper: ({ children }: { children: ReactNode }) => (
      createElement(QueryClientProvider, { client: stub.queryClient }, children)
    ),
  });
  expect(result.current).toEqual({ switches: new Map(), deletes: new Set() });

  const writes = [stub.writes.switch.send(), stub.writes.delete.send({ tag: "DOCS" })];
  await waitFor(() => {
    expect(result.current).toEqual({ switches: new Map([["SHOP/4", false]]), deletes: new Set(["DOCS/4"]) });
  });
  expect(sent(stub)).toHaveLength(1);

  switched.answer(SWITCHED);
  await waitFor(() => {
    expect(result.current).toEqual({ switches: new Map(), deletes: new Set(["DOCS/4"]) });
  });

  deleted.answer(DELETED);
  await Promise.all(writes);
  await waitFor(() => {
    expect(result.current).toEqual({ switches: new Map(), deletes: new Set() });
  });
});
