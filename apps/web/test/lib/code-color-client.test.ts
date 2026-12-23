import { afterEach, expect, it, vi } from "vitest";
import { createCodeColorClient } from "../../src/lib/shiki-client";
import type { CodeToken, PartReply, PartRequest, TextRequest } from "../../src/lib/shiki-tokenize";

class FakeWorker {
  onmessage: ((event: MessageEvent<PartReply>) => void) | null = null;
  onerror: ((event: Event) => void) | null = null;
  readonly requests: (TextRequest | PartRequest)[] = [];
  terminated = false;

  postMessage(request: TextRequest | PartRequest): void {
    this.requests.push(request);
  }

  /** The text of each request, or "next" for a request of the next part. */
  get texts(): string[] {
    return this.requests.map((request) => ("text" in request ? request.text : "next"));
  }

  terminate(): void {
    this.terminated = true;
  }

  reply(text: string, done = false, id = this.requests.at(-1)!.id): void {
    this.onmessage?.(new MessageEvent("message", { data: { id, lines: part(text), done } }));
  }
}

const DEADLINE = 1000;

function part(text: string): CodeToken[][] {
  return [[{ text }]];
}

function setUp() {
  const workers: FakeWorker[] = [];
  const client = createCodeColorClient(() => {
    const worker = new FakeWorker();
    workers.push(worker);
    return worker as unknown as Worker;
  }, DEADLINE);
  return { client, workers };
}

afterEach(() => {
  vi.useRealTimers();
});

it("starts the worker at the first text, and asks for the next part after each reply", () => {
  const { client, workers } = setUp();
  expect(workers).toEqual([]);
  const onPart = vi.fn();

  client.color("a", "ts", onPart);
  const worker = workers[0]!;
  expect(worker.requests).toEqual([{ id: 1, text: "a", language: "ts" }]);

  worker.reply("a1");
  worker.reply("a2");
  expect(worker.texts).toEqual(["a", "next", "next"]);
  worker.reply("a3", true);

  expect(worker.texts).toEqual(["a", "next", "next"]);
  expect(onPart.mock.calls).toEqual([[part("a1")], [part("a2")], [part("a3")]]);
});

it("finishes one text before the next, in the order of the requests", () => {
  const { client, workers } = setUp();
  const onSecond = vi.fn();
  client.color("a", "ts", vi.fn());
  client.color("b", "ts", onSecond);
  const worker = workers[0]!;

  worker.reply("a1");
  expect(worker.texts).toEqual(["a", "next"]);
  worker.reply("a2", true);
  expect(worker.texts).toEqual(["a", "next", "b"]);
  worker.reply("b1", true);

  expect(onSecond.mock.calls).toEqual([[part("b1")]]);
  expect(workers).toHaveLength(1);
});

it("takes one reply for each request", () => {
  const { client, workers } = setUp();
  const onPart = vi.fn();
  client.color("a", "ts", onPart);
  const worker = workers[0]!;

  worker.reply("a1", false, 1);
  worker.reply("a1", false, 1);

  expect(onPart).toHaveBeenCalledOnce();
  expect(worker.texts).toEqual(["a", "next"]);
});

it("removes a cancelled text that waits", () => {
  const { client, workers } = setUp();
  client.color("a", "ts", vi.fn());
  const cancel = client.color("b", "ts", vi.fn());
  client.color("c", "ts", vi.fn());

  cancel();
  workers[0]!.reply("a1", true);

  expect(workers[0]!.texts).toEqual(["a", "c"]);
});

it("drops the reply to a cancelled text that runs, sends no more of its parts, and then sends the next text", () => {
  const { client, workers } = setUp();
  const onPart = vi.fn();
  const cancel = client.color("a", "ts", onPart);
  client.color("b", "ts", vi.fn());

  cancel();
  expect(workers[0]!.texts).toEqual(["a"]);
  workers[0]!.reply("a1");

  expect(onPart).not.toHaveBeenCalled();
  expect(workers[0]!.texts).toEqual(["a", "b"]);
});

it("changes nothing when a text that is complete is cancelled", () => {
  const { client, workers } = setUp();
  const cancel = client.color("a", "ts", vi.fn());
  workers[0]!.reply("a1", true);
  client.color("b", "ts", vi.fn());

  cancel();
  workers[0]!.reply("b1");

  expect(workers[0]!.texts).toEqual(["a", "b", "next"]);
});

it("gives each part its own deadline, and stops the worker at it, with a new worker for the next text", () => {
  vi.useFakeTimers();
  const { client, workers } = setUp();
  const onPart = vi.fn();
  client.color("a", "ts", onPart);
  client.color("b", "ts", vi.fn());
  const first = workers[0]!;

  vi.advanceTimersByTime(DEADLINE - 1);
  first.reply("a1");
  vi.advanceTimersByTime(DEADLINE - 1);
  expect(first.terminated).toBe(false);
  vi.advanceTimersByTime(1);

  expect(first.terminated).toBe(true);
  expect(onPart).toHaveBeenCalledOnce();
  expect(workers[1]!.texts).toEqual(["b"]);
});

it("colors no more texts when the worker fails", () => {
  const { client, workers } = setUp();
  const onPart = vi.fn();
  client.color("a", "ts", onPart);
  client.color("b", "ts", onPart);

  workers[0]!.onerror?.(new Event("error"));
  client.color("c", "ts", onPart)();

  expect(workers).toHaveLength(1);
  expect(workers[0]!.terminated).toBe(true);
  expect(workers[0]!.texts).toEqual(["a"]);
  expect(onPart).not.toHaveBeenCalled();
});

it("tries only one time to start a worker that cannot start", () => {
  const createWorker = vi.fn((): Worker => {
    throw new DOMException("blocked", "SecurityError");
  });
  const client = createCodeColorClient(createWorker, DEADLINE);

  client.color("a", "ts", vi.fn());
  client.color("b", "ts", vi.fn());

  expect(createWorker).toHaveBeenCalledOnce();
});
