import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AcpObject } from "@tasma/protocol";
import { subagentTracker } from "../../src/agents/subagents.js";

const FIRST = "2026-01-02T10:00:00.000Z";

const LATER = "2026-01-02T10:00:05.000Z";

const RUNNING = { state: "running" };

function update(sessionId: string, fields: AcpObject = {}): AcpObject {
  return { sessionUpdate: "subagent_update", sessionId, ...fields };
}

function tracker(roles = true) {
  return subagentTracker({ roles });
}

describe("subagentTracker", () => {
  beforeEach(() => void vi.useFakeTimers({ now: new Date(FIRST) }));
  afterEach(() => void vi.useRealTimers());

  it("lists no subagent before an update", () => {
    const subagents = tracker();

    expect(subagents.working()).toEqual([]);
    expect(subagents.isSubagent("child-1")).toBe(false);
  });

  it("lists a running subagent with its name, its role and the time when it started", () => {
    const subagents = tracker();

    expect(subagents.note(update("child-1", { title: "Read the parser", description: "Explore", state: RUNNING }))).toBe(true);

    expect(subagents.working()).toEqual([{ id: "child-1", name: "Read the parser", role: "Explore", startedAt: FIRST }]);
    expect(subagents.isSubagent("child-1")).toBe(true);
  });

  it.each([
    ["running", RUNNING, true],
    ["requires_action", { state: "requires_action" }, true],
    ["idle", { state: "idle" }, false],
    ["unknown", { state: "unknown" }, false],
    ["null", null, false],
    ["no state", undefined, false],
  ])("for a first update with the state %s, lists the subagent: %s", (_case, state, listed) => {
    const subagents = tracker();

    expect(subagents.note(update("child-1", { title: "Read", state }))).toBe(listed);
    expect(subagents.working().map(({ id }) => id)).toEqual(listed ? ["child-1"] : []);
    expect(subagents.isSubagent("child-1")).toBe(true);
  });

  it.each([
    ["idle", { state: "idle" }],
    ["unknown", { state: "unknown" }],
    ["null", null],
  ])("takes a subagent out of the list at %s", (_case, state) => {
    const subagents = tracker();
    subagents.note(update("child-1", { state: RUNNING }));

    expect(subagents.note(update("child-1", { state }))).toBe(true);
    expect(subagents.working()).toEqual([]);
    expect(subagents.isSubagent("child-1")).toBe(true);
  });

  it("puts an idle subagent that runs again at the end of the list, with a new time and its old name", () => {
    const subagents = tracker();
    subagents.note(update("child-1", { title: "First", state: RUNNING }));
    subagents.note(update("child-2", { title: "Second", state: RUNNING }));
    subagents.note(update("child-1", { state: { state: "idle" } }));
    vi.setSystemTime(new Date(LATER));

    expect(subagents.note(update("child-1", { state: RUNNING }))).toBe(true);

    expect(subagents.working()).toEqual([
      { id: "child-2", name: "Second", startedAt: FIRST },
      { id: "child-1", name: "First", startedAt: LATER },
    ]);
  });

  it("keeps the time and tells no change between running and requires_action", () => {
    const subagents = tracker();
    subagents.note(update("child-1", { title: "Read", state: RUNNING }));
    vi.setSystemTime(new Date(LATER));

    expect(subagents.note(update("child-1", { state: { state: "requires_action" } }))).toBe(false);
    expect(subagents.note(update("child-1", { state: RUNNING }))).toBe(false);
    expect(subagents.working()).toEqual([{ id: "child-1", name: "Read", startedAt: FIRST }]);
  });

  it("keeps each field that an update omits, and clears each one that is null", () => {
    const subagents = tracker();
    subagents.note(update("child-1", { title: "Read", description: "Explore", state: RUNNING }));

    expect(subagents.note(update("child-1", { capabilities: { cancel: {} } }))).toBe(false);
    expect(subagents.working()).toEqual([{ id: "child-1", name: "Read", role: "Explore", startedAt: FIRST }]);
    expect(subagents.note(update("child-1", { title: null }))).toBe(true);
    expect(subagents.working()).toEqual([{ id: "child-1", name: "Agent", role: "Explore", startedAt: FIRST }]);
    expect(subagents.note(update("child-1", { description: null }))).toBe(true);
    expect(subagents.working()).toEqual([{ id: "child-1", name: "Agent", startedAt: FIRST }]);
  });

  it("tells no change for a new name of a subagent that does not work", () => {
    const subagents = tracker();

    expect(subagents.note(update("child-1", { title: "Read" }))).toBe(false);
    subagents.note(update("child-1", { state: RUNNING }));
    expect(subagents.working()).toEqual([{ id: "child-1", name: "Read", startedAt: FIRST }]);
  });

  it("gives a name and a role of one line with 80 characters at most, and the name Agent for an empty title", () => {
    const subagents = tracker();
    subagents.note(update("child-1", { title: "Read\n  the parser", description: "x".repeat(90), state: RUNNING }));
    subagents.note(update("child-2", { title: " \n", description: "\n", state: RUNNING }));

    expect(subagents.working()).toEqual([
      { id: "child-1", name: "Read the parser", role: "x".repeat(80), startedAt: FIRST },
      { id: "child-2", name: "Agent", startedAt: FIRST },
    ]);
  });

  it("gives no role for an agent whose description is not a role", () => {
    const subagents = tracker(false);

    subagents.note(update("child-1", { title: "Read", description: "Read the whole parser and report", state: RUNNING }));

    expect(subagents.working()).toEqual([{ id: "child-1", name: "Read", startedAt: FIRST }]);
  });
});
