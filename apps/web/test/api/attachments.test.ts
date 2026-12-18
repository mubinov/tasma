import type { ChatFile } from "@tasma/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { attachmentPath, attachmentPresenceQuery, attachmentTextQuery } from "../../src/api/attachments";
import { createAppQueryClient } from "../../src/api/client";
import { daemonKeys } from "../../src/api/queries";
import { TEXT_FILE } from "../chat-fixtures";

const FILE: ChatFile = { ...TEXT_FILE, name: "checkout notes.log" };

const PATH = `/daemon/projects/SAGA/tasks/SAGA-3/chats/2/attachments/${FILE.id}/checkout%20notes.log`;

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Answers each request with the answer, and records each request. */
function answering(answer: Response | Error) {
  const fetch = vi.fn<(path: string, init?: RequestInit) => Promise<Response>>(() => (
    answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer.clone())
  ));
  vi.stubGlobal("fetch", fetch);
  return fetch;
}

describe("attachmentPath", () => {
  it("names the stored file of a task chat and of a project chat, under the daemon prefix", () => {
    expect(attachmentPath({ tag: "SAGA", task: "SAGA-3", chat: 2 }, FILE)).toBe(PATH);
    expect(attachmentPath({ tag: "SAGA", task: undefined, chat: 4 }, FILE))
      .toBe(`/daemon/projects/SAGA/chats/4/attachments/${FILE.id}/checkout%20notes.log`);
  });

  it("gives no path for a name that is not one path component", () => {
    expect(attachmentPath({ tag: "SAGA", task: "SAGA-3", chat: 2 }, { ...FILE, name: ".." })).toBeUndefined();
  });
});

describe("attachmentPresenceQuery", () => {
  it("asks with HEAD and answers true for 200, with one request", async () => {
    const fetch = answering(new Response(null, { status: 200 }));

    expect(await createAppQueryClient().query(attachmentPresenceQuery(PATH))).toBe(true);
    expect(fetch.mock.calls).toEqual([[PATH, { method: "HEAD" }]]);
  });

  it.each([
    ["404", new Response(null, { status: 404 })],
    ["422", new Response(null, { status: 422 })],
    ["a failed request", new TypeError("Failed to fetch")],
  ])("answers false for %s, with no second request", async (_case, answer) => {
    const fetch = answering(answer);

    expect(await createAppQueryClient().query(attachmentPresenceQuery(PATH))).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps its answer, under a key directly under the key of all daemon reads", () => {
    const options = attachmentPresenceQuery(PATH);

    expect(options.queryKey).toEqual([...daemonKeys.all, "attachment", "presence", PATH]);
    expect(options.staleTime).toBe(Infinity);
    expect(options.retry).toBe(false);
  });
});

describe("attachmentTextQuery", () => {
  it("gives the text for 200", async () => {
    const fetch = answering(new Response("Build failed.\n", { status: 200 }));

    expect(await createAppQueryClient().query(attachmentTextQuery(PATH))).toBe("Build failed.\n");
    expect(fetch.mock.calls).toEqual([[PATH]]);
  });

  it("fails for 404, with no second request", async () => {
    const fetch = answering(new Response(null, { status: 404 }));

    await expect(createAppQueryClient().query(attachmentTextQuery(PATH))).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("keeps its answer, under a key directly under the key of all daemon reads", () => {
    const options = attachmentTextQuery(PATH);

    expect(options.queryKey).toEqual([...daemonKeys.all, "attachment", "text", PATH]);
    expect(options.staleTime).toBe(Infinity);
    expect(options.retry).toBe(false);
  });
});
