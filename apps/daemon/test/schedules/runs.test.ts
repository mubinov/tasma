import { existsSync } from "node:fs";
import { chmod, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { Schedule, ScheduleRunState } from "@tasma/engine";
import { createScheduleRuns } from "../../src/schedules/runs.js";
import type { ScheduleRuns } from "../../src/schedules/runs.js";
import { plant, projectDir, projectsRoot } from "../helpers.js";

/** A Thursday. */
const NOW = "2026-01-15T10:00:00.000Z";
const OLD = "2026-01-10T08:00:00.000Z";
const RULE = "on mon,fri 08:30,20:00";
const LAST = { at: "2026-01-12T20:00:00.000Z", local: "2026-01-12T20:00", result: { kind: "started", chat: 4 } } as const;

const VOYAGE: Schedule = {
  tag: "SAGA",
  id: 1,
  name: "Voyage",
  prompt: "plan the voyage",
  days: ["fri", "mon"],
  times: ["20:00", "08:30"],
  enabled: true,
};
const NEXT = "2026-01-16T08:30:00.000Z";

const STORED: ScheduleRunState = { since: OLD, rule: RULE, last: LAST };

/** An entry that this version cannot use. */
const UNUSABLE = { ...STORED, last: { ...LAST, result: { kind: "postponed" } } };

type Entries = Record<string, unknown>;

function runsFile(root: string): string {
  return join(projectDir(root, "SAGA"), "schedule-runs.json");
}

type Saga = { root: string; runs: ScheduleRuns; entries: () => Promise<Entries> };

/** The runs of the project SAGA at `now` in UTC, whose file holds `entries`. */
async function saga(entries?: Entries, now = NOW): Promise<Saga> {
  const root = await projectsRoot("SAGA");
  if (entries !== undefined) await plant(runsFile(root), JSON.stringify(entries));
  return {
    root,
    runs: createScheduleRuns({ root, now: () => Date.parse(now), zone: () => "UTC" }),
    entries: async () => JSON.parse(await readFile(runsFile(root), "utf8")) as Entries,
  };
}

describe("sync", () => {
  it.each<[string, Record<string, ScheduleRunState>, Schedule, ScheduleRunState]>([
    ["a schedule with no entry", {}, VOYAGE, { since: NOW, rule: RULE }],
    ["a since that is more than 24 hours ahead", { 1: { ...STORED, since: "2026-01-16T10:00:00.001Z" } }, VOYAGE, { since: NOW, rule: RULE }],
    [
      "a last run that is more than 24 hours ahead",
      { 1: { ...STORED, last: { ...LAST, at: "2026-01-16T10:00:00.001Z", local: "2026-01-16T10:00" } } },
      VOYAGE,
      { since: NOW, rule: RULE },
    ],
    ["a change of the days", { 1: STORED }, { ...VOYAGE, days: ["sun"] }, { since: NOW, rule: "on sun 08:30,20:00", last: LAST }],
    ["a change of the times", { 1: STORED }, { ...VOYAGE, times: ["09:00"] }, { since: NOW, rule: "on mon,fri 09:00", last: LAST }],
    ["a turn off", { 1: STORED }, { ...VOYAGE, enabled: false }, { since: NOW, rule: "off mon,fri 08:30,20:00", last: LAST }],
    ["a turn on with no last run", { 1: { since: OLD, rule: "off mon,fri 08:30,20:00" } }, VOYAGE, { since: NOW, rule: RULE }],
  ])("stores the new state for %s", async (_name, stored, schedule, expected) => {
    const { runs, entries } = await saga(stored);

    await expect(runs.sync("SAGA", [schedule])).resolves.toEqual({ runs: [{ id: 1, state: expected }], diagnostics: [] });
    await expect(entries()).resolves.toEqual({ 1: expected });
  });

  it.each<[string, ScheduleRunState, Schedule]>([
    ["nothing changed", STORED, VOYAGE],
    ["the days and the times have a new order", STORED, { ...VOYAGE, days: ["mon", "fri"], times: ["08:30", "20:00"] }],
    ["the name and the prompt changed", STORED, { ...VOYAGE, name: "Trip", prompt: "plan the trip" }],
    ["since and the last run are 24 hours ahead", { ...STORED, since: "2026-01-16T10:00:00.000Z", last: { ...LAST, at: "2026-01-16T10:00:00.000Z", local: "2026-01-16T10:00" } }, VOYAGE],
  ])("writes nothing when %s", async (_name, stored, schedule) => {
    const { root, runs } = await saga({ 1: stored });
    const before = await stat(runsFile(root));

    await expect(runs.sync("SAGA", [schedule])).resolves.toMatchObject({ runs: [{ id: 1, state: stored }] });

    expect((await stat(runsFile(root))).ino).toBe(before.ino);
  });

  it("gives the due run of each schedule that has one", async () => {
    const { runs } = await saga({ 1: STORED, 2: STORED }, "2026-01-16T08:31:00.000Z");

    const synced = await runs.sync("SAGA", [VOYAGE, { ...VOYAGE, id: 2, times: ["09:00"] }]);

    expect(synced.runs).toEqual([
      { id: 1, state: STORED, due: { at: NEXT, local: "2026-01-16T08:30" } },
      { id: 2, state: { since: "2026-01-16T08:31:00.000Z", rule: "on mon,fri 09:00", last: LAST } },
    ]);
  });

  it("keeps an entry with no given schedule", async () => {
    const { runs, entries } = await saga({ 7: STORED });

    await runs.sync("SAGA", [VOYAGE]);

    await expect(entries()).resolves.toEqual({ 1: { since: NOW, rule: RULE }, 7: STORED });
  });

  it("starts a new state over a damaged file, and gives its diagnostic", async () => {
    const { root, runs, entries } = await saga();
    await plant(runsFile(root), "{ 1");

    await expect(runs.sync("SAGA", [VOYAGE])).resolves.toMatchObject({ diagnostics: [{ code: "schedules-unreadable" }] });

    await expect(entries()).resolves.toEqual({ 1: { since: NOW, rule: RULE } });
  });
});

describe("describe", () => {
  it("adds the next run, and the last run without its local time", async () => {
    const { runs } = await saga({ 1: STORED });

    await expect(runs.describe("SAGA", [VOYAGE, { ...VOYAGE, id: 2, enabled: false }])).resolves.toEqual({
      schedules: [
        { ...VOYAGE, next: NEXT, last: { at: LAST.at, result: LAST.result } },
        { ...VOYAGE, id: 2, enabled: false },
      ],
      diagnostics: [],
    });
  });

  it("gives a last run that has not finished its start no result", async () => {
    const { runs } = await saga({ 1: { ...STORED, last: { at: LAST.at, local: LAST.local } } });

    const { schedules } = await runs.describe("SAGA", [VOYAGE]);

    expect(schedules[0]!.last).toStrictEqual({ at: LAST.at });
  });

  it("uses the current state for an entry with an old rule or a wrong clock, and writes nothing", async () => {
    const ahead = { ...STORED, last: { ...LAST, at: "2026-03-01T20:00:00.000Z", local: "2026-03-01T20:00" } };
    const { runs, entries } = await saga({ 1: STORED, 2: ahead });

    const { schedules } = await runs.describe("SAGA", [{ ...VOYAGE, times: ["09:00"] }, { ...VOYAGE, id: 2 }]);

    expect(schedules).toMatchObject([{ next: "2026-01-16T09:00:00.000Z", last: { at: LAST.at } }, { next: NEXT }]);
    expect(schedules[1]).not.toHaveProperty("last");
    await expect(entries()).resolves.toEqual({ 1: STORED, 2: ahead });
  });

  it("gives the schedules and a diagnostic for a damaged file", async () => {
    const { root, runs } = await saga();
    await plant(runsFile(root), "[]");

    await expect(runs.describe("SAGA", [VOYAGE])).resolves.toMatchObject({
      schedules: [{ ...VOYAGE, next: NEXT }],
      diagnostics: [{ code: "schedules-unreadable", path: runsFile(root) }],
    });
  });
});

describe("reset", () => {
  it("replaces an old entry with a new state, and keeps the other entries", async () => {
    const { runs, entries } = await saga({ 1: STORED, 2: STORED });

    await runs.reset("SAGA", VOYAGE);

    await expect(entries()).resolves.toEqual({ 1: { since: NOW, rule: RULE }, 2: STORED });
  });
});

describe("setLast", () => {
  it("replaces the last run of the schedule", async () => {
    const { runs, entries } = await saga({ 1: STORED, 2: STORED });
    const last = { at: NEXT, local: "2026-01-16T08:30" };

    await runs.setLast("SAGA", 1, last);

    await expect(entries()).resolves.toEqual({ 1: { ...STORED, last }, 2: STORED });
  });

  it("does nothing for a schedule with no entry", async () => {
    const { root, runs } = await saga();

    await runs.setLast("SAGA", 1, LAST);

    expect(existsSync(runsFile(root))).toBe(false);
  });
});

describe("remove", () => {
  it("removes the entry of the schedule, and keeps the other entries", async () => {
    const { runs, entries } = await saga({ 1: STORED, 2: STORED });

    await runs.remove("SAGA", 1);

    await expect(entries()).resolves.toEqual({ 2: STORED });
  });

  it("writes nothing for a schedule with no entry", async () => {
    const { root, runs } = await saga();

    await runs.remove("SAGA", 1);

    expect(existsSync(runsFile(root))).toBe(false);
  });
});

const CHANGES: [string, (runs: ScheduleRuns) => Promise<unknown>][] = [
  ["sync", (runs) => runs.sync("SAGA", [{ ...VOYAGE, enabled: false }])],
  ["reset", (runs) => runs.reset("SAGA", VOYAGE)],
  ["setLast", (runs) => runs.setLast("SAGA", 1, LAST)],
  ["remove", (runs) => runs.remove("SAGA", 1)],
];

describe("an unusable entry", () => {
  it.each(CHANGES)("of a different schedule is kept by %s", async (_name, call) => {
    const { runs, entries } = await saga({ 1: STORED, 2: UNUSABLE });

    await call(runs);

    await expect(entries()).resolves.toMatchObject({ 2: UNUSABLE });
  });

  it("of the schedule is removed by remove", async () => {
    const { runs, entries } = await saga({ 1: UNUSABLE, 2: STORED });

    await runs.remove("SAGA", 1);

    await expect(entries()).resolves.toEqual({ 2: STORED });
  });
});

describe("a file that cannot be read", () => {
  it.each(CHANGES)("rejects %s, and stays as it is", async (_name, call) => {
    const { root, runs, entries } = await saga({ 1: STORED, 2: STORED });
    await chmod(runsFile(root), 0o000);

    await expect(call(runs)).rejects.toMatchObject({ code: "EACCES" });

    await chmod(runsFile(root), 0o600);
    await expect(entries()).resolves.toEqual({ 1: STORED, 2: STORED });
  });

  it("gives describe the schedules and a diagnostic", async () => {
    const { root, runs } = await saga({ 1: STORED });
    await chmod(runsFile(root), 0o000);

    await expect(runs.describe("SAGA", [VOYAGE])).resolves.toMatchObject({
      schedules: [{ ...VOYAGE, next: NEXT }],
      diagnostics: [{ code: "schedules-unreadable" }],
    });
  });
});

describe("a write that fails", () => {
  it.each(CHANGES)("rejects %s", async (_name, call) => {
    const { root, runs } = await saga({ 1: STORED });
    await chmod(projectDir(root, "SAGA"), 0o500);

    try {
      await expect(call(runs)).rejects.toMatchObject({ code: "EACCES" });
    } finally {
      await chmod(projectDir(root, "SAGA"), 0o700);
    }
  });
});

describe("the default clock and zone", () => {
  it("are those of the machine", async () => {
    const root = await projectsRoot("SAGA");
    const before = Date.now();

    const { runs } = await createScheduleRuns({ root }).sync("SAGA", [VOYAGE]);

    const since = Date.parse(runs[0]!.state.since);
    expect(since).toBeGreaterThanOrEqual(before);
    expect(since).toBeLessThanOrEqual(Date.now());
  });
});
