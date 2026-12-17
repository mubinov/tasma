import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { openAgentLimits } from "@tasma/engine";
import type { AgentLimitEntry, AgentLimitsStore } from "@tasma/engine";
import { limitReason, openAgentLimitState } from "../../src/chats/agent-limits.js";

const HOUR_MS = 3_600_000;

const AT = Date.parse("2026-01-15T14:00:00.000Z");
const AT_ISO = "2026-01-15T14:00:00.000Z";
const RESETS_AT = "2026-01-15T19:00:00.000Z";
const LATER_RESET = "2026-01-15T21:00:00.000Z";

/** A store of a new root that keeps each of its writes, so a test can wait for them. */
async function storeOf(): Promise<{ store: AgentLimitsStore; root: string; written: () => Promise<unknown> }> {
  const root = await mkdtemp(join(tmpdir(), "tasma-limits-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const real = openAgentLimits(root);
  const pending: Promise<void>[] = [];
  const store: AgentLimitsStore = {
    path: real.path,
    read: () => real.read(),
    write(entries: Readonly<Record<string, AgentLimitEntry>>) {
      const run = real.write(entries);
      pending.push(run);
      return run;
    },
  };
  return { store, root, written: () => Promise.allSettled(pending) };
}

async function fileOf(root: string): Promise<unknown> {
  return JSON.parse(await readFile(join(root, "agent-limits.json"), "utf8"));
}

function clock(start = AT): { now: () => number; set: (time: number) => void } {
  let time = start;
  return { now: () => time, set: (next) => (time = next) };
}

describe("openAgentLimitState", () => {
  it("gives undefined for an agent with no limit", async () => {
    const { store } = await storeOf();

    const limits = await openAgentLimitState({ store, now: clock().now });

    expect(limits.limitOf("claude")).toBeUndefined();
  });

  it("gives the reset time of a limit until the time passes, and writes the file", async () => {
    const { store, root, written } = await storeOf();
    const time = clock();
    const limits = await openAgentLimitState({ store, now: time.now });

    limits.noteLimit("claude", { resetsAt: RESETS_AT });

    expect(limits.limitOf("claude")).toEqual({ resetsAt: RESETS_AT });
    expect(limits.limitOf("codex")).toBeUndefined();
    await written();
    expect(await fileOf(root)).toEqual({ claude: { at: AT_ISO, resetsAt: RESETS_AT } });
    time.set(Date.parse(RESETS_AT) - 1);
    expect(limits.limitOf("claude")).toEqual({ resetsAt: RESETS_AT });
    time.set(Date.parse(RESETS_AT));
    expect(limits.limitOf("claude")).toBeUndefined();
  });

  it("gives a limit with no time for 5 hours after the limit, then undefined", async () => {
    const { store, root, written } = await storeOf();
    const time = clock();
    const limits = await openAgentLimitState({ store, now: time.now });

    limits.noteLimit("codex", {});

    expect(limits.limitOf("codex")).toEqual({});
    await written();
    expect(await fileOf(root)).toEqual({ codex: { at: AT_ISO } });
    time.set(AT + 5 * HOUR_MS - 1);
    expect(limits.limitOf("codex")).toEqual({});
    time.set(AT + 5 * HOUR_MS);
    expect(limits.limitOf("codex")).toBeUndefined();
  });

  it("keeps a future reset time at a limit with no time", async () => {
    const { store, written } = await storeOf();
    const time = clock();
    const limits = await openAgentLimitState({ store, now: time.now });
    limits.noteLimit("claude", { resetsAt: RESETS_AT });
    time.set(AT + HOUR_MS);

    limits.noteLimit("claude", {});

    expect(limits.limitOf("claude")).toEqual({ resetsAt: RESETS_AT });
    await written();
  });

  it("takes a limit with no time after a reset time that passed", async () => {
    const { store, written } = await storeOf();
    const time = clock();
    const limits = await openAgentLimitState({ store, now: time.now });
    limits.noteLimit("claude", { resetsAt: RESETS_AT });
    time.set(Date.parse(RESETS_AT) + HOUR_MS);

    limits.noteLimit("claude", {});

    expect(limits.limitOf("claude")).toEqual({});
    await written();
  });

  it("takes the latest limit with a time", async () => {
    const { store, written } = await storeOf();
    const limits = await openAgentLimitState({ store, now: clock().now });
    limits.noteLimit("claude", { resetsAt: LATER_RESET });

    limits.noteLimit("claude", { resetsAt: RESETS_AT });

    expect(limits.limitOf("claude")).toEqual({ resetsAt: RESETS_AT });
    await written();
  });

  it("frees the agent at its output, and writes the file", async () => {
    const { store, root, written } = await storeOf();
    const limits = await openAgentLimitState({ store, now: clock().now });
    limits.noteLimit("claude", { resetsAt: RESETS_AT });
    limits.noteLimit("codex", {});

    limits.noteOutput("claude");

    expect(limits.limitOf("claude")).toBeUndefined();
    expect(limits.limitOf("codex")).toEqual({});
    await written();
    expect(await fileOf(root)).toEqual({ codex: { at: AT_ISO } });
  });

  it("writes no file at the output of an agent with no limit", async () => {
    const { store, root, written } = await storeOf();
    const limits = await openAgentLimitState({ store, now: clock().now });

    limits.noteOutput("claude");

    await written();
    await expect(readFile(join(root, "agent-limits.json"))).rejects.toThrow(/ENOENT/);
  });

  it("gives the same state after a new open of the same file", async () => {
    const { store, written } = await storeOf();
    const time = clock();
    const first = await openAgentLimitState({ store, now: time.now });
    first.noteLimit("claude", { resetsAt: RESETS_AT });
    first.noteLimit("codex", {});
    await written();

    const second = await openAgentLimitState({ store, now: time.now });

    expect(second.limitOf("claude")).toEqual({ resetsAt: RESETS_AT });
    expect(second.limitOf("codex")).toEqual({});
  });

  it("runs the writes in order, so the file holds the last state", async () => {
    const { store, root, written } = await storeOf();
    const limits = await openAgentLimitState({ store, now: clock().now });

    limits.noteLimit("claude", { resetsAt: RESETS_AT });
    limits.noteLimit("codex", {});
    limits.noteOutput("claude");

    await written();
    expect(await fileOf(root)).toEqual({ codex: { at: AT_ISO } });
  });

  it("keeps the state in memory at a failed write, and writes one line on stderr", async () => {
    const { store, root, written } = await storeOf();
    await mkdir(join(root, "agent-limits.json"));
    await writeFile(join(root, "agent-limits.json", "inside"), "");
    const errors: string[] = [];
    const stderr = { write: (line: string) => errors.push(line) };
    const limits = await openAgentLimitState({ store, now: clock().now, stderr });
    errors.length = 0;

    limits.noteLimit("claude", { resetsAt: RESETS_AT });
    await written();

    expect(limits.limitOf("claude")).toEqual({ resetsAt: RESETS_AT });
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(/^tasma-daemon: .*agent-limits\.json: the limits of the agents are not saved: /);
  });

  it("writes one line on stderr for each diagnostic of the read", async () => {
    const { store, root } = await storeOf();
    await writeFile(join(root, "agent-limits.json"), JSON.stringify({ claude: { at: "yesterday" }, codex: "x" }));
    const errors: string[] = [];

    const stderr = { write: (line: string) => errors.push(line) };
    const limits = await openAgentLimitState({ store, now: clock().now, stderr });

    expect(limits.limitOf("claude")).toBeUndefined();
    expect(errors).toEqual([
      `tasma-daemon: ${store.path}: the limit of claude is not usable\n`,
      `tasma-daemon: ${store.path}: the limit of codex is not usable\n`,
    ]);
  });

  it("reads the file one time", async () => {
    const { store, written } = await storeOf();
    let reads = 0;
    const counted = {
      ...store,
      read() {
        reads += 1;
        return store.read();
      },
    };

    const limits = await openAgentLimitState({ store: counted, now: clock().now });
    limits.limitOf("claude");
    limits.noteLimit("claude", {});
    limits.limitOf("claude");
    await written();

    expect(reads).toBe(1);
  });
});

describe("limitReason", () => {
  const zone = "Asia/Tokyo";

  it("gives the day and the clock time of the zone", () => {
    expect(limitReason("codex", { resetsAt: "2026-01-15T09:20:00.000Z" }, zone))
      .toBe("Codex is at its usage limit until 15 Jan 18:20");
  });

  it.each([
    ["a later day in the zone than in UTC", "2026-01-15T16:30:00.000Z", "Asia/Tokyo", "16 Jan 01:30"],
    ["an earlier day in the zone than in UTC", "2026-01-15T02:00:00.000Z", "America/New_York", "14 Jan 21:00"],
  ])("takes the day from the zone, not from UTC, for %s", (_case, resetsAt, other, time) => {
    expect(limitReason("claude", { resetsAt }, other)).toBe(`Claude is at its usage limit until ${time}`);
  });

  it("puts a zero in front of a one-digit hour and minute, and not of a one-digit day", () => {
    expect(limitReason("claude", { resetsAt: "2026-02-02T22:05:00.000Z" }, zone))
      .toBe("Claude is at its usage limit until 3 Feb 07:05");
  });

  it("gives 00 as the hour after midnight", () => {
    expect(limitReason("claude", { resetsAt: "2026-01-15T15:05:00.000Z" }, zone))
      .toBe("Claude is at its usage limit until 16 Jan 00:05");
  });

  it("gives no time for a limit with no reset time", () => {
    expect(limitReason("codex", {}, zone)).toBe("Codex is at its usage limit");
  });
});
