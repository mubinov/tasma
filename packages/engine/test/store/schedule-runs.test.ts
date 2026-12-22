import { chmod, mkdir, writeFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { readScheduleRuns, type ScheduleRunResult, type ScheduleRunState, writeScheduleRuns } from "@tasma/engine";
import { bareRoot, PROJECT, read, scheduleRunsPath, tempRoot } from "./helpers.js";

const LAST = { at: "2026-01-16T18:00:00.000Z", local: "2026-01-16T20:00" };
const STATE: ScheduleRunState = { since: "2026-01-15T08:00:00.000Z", rule: "on fri 20:00" };

describe("the run state of the schedules of a project", () => {
  it("is empty for a missing file, with no diagnostic", async () => {
    const root = await tempRoot();

    await expect(readScheduleRuns({ project: PROJECT, root }))
      .resolves.toEqual({ runs: {}, stored: {}, diagnostics: [] });
  });

  it.each<[string, ScheduleRunState]>([
    ["no last run", STATE],
    ["a last run that has not finished its start", { ...STATE, last: LAST }],
    ...([
      { kind: "started", chat: 12 },
      { kind: "skipped", reason: "still-running" },
      { kind: "failed", reason: "agent-missing" },
    ] satisfies ScheduleRunResult[]).map((result): [string, ScheduleRunState] => [
      `the result ${result.kind}`,
      { ...STATE, last: { ...LAST, result } },
    ]),
  ])("is read back as written, with %s", async (_name, state) => {
    const root = await tempRoot();
    const runs = { 3: state };

    await writeScheduleRuns({ project: PROJECT, root }, runs);

    await expect(readScheduleRuns({ project: PROJECT, root }))
      .resolves.toEqual({ runs, stored: runs, diagnostics: [] });
    await expect(read(scheduleRunsPath(root))).resolves.toBe(`${JSON.stringify({ 3: state }, null, 2)}\n`);
  });

  it("is empty for a file that is not JSON, with one diagnostic", async () => {
    const root = await tempRoot();
    await writeFile(scheduleRunsPath(root), "{ 1");

    const { runs, diagnostics, unread } = await readScheduleRuns({ project: PROJECT, root });

    expect(runs).toEqual({});
    expect(unread).toBeUndefined();
    expect(diagnostics).toMatchObject([{ code: "schedules-unreadable", path: scheduleRunsPath(root) }]);
    expect(diagnostics[0]!.message).toMatch(/^the run state of the schedules of project SAGA is left out: this file is not JSON: /);
  });

  it("is empty for a file that cannot be read, with one diagnostic and the error", async () => {
    const root = await tempRoot();
    await writeScheduleRuns({ project: PROJECT, root }, { 1: STATE });
    await chmod(scheduleRunsPath(root), 0o000);

    await expect(readScheduleRuns({ project: PROJECT, root })).resolves.toMatchObject({
      runs: {},
      diagnostics: [{ code: "schedules-unreadable", path: scheduleRunsPath(root) }],
      unread: { code: "EACCES" },
    });
  });

  it.each<[string, unknown]>([
    ["that is no object", "x"],
    ["with no since", { rule: STATE.rule }],
    ["with a since that is no time", { ...STATE, since: "yesterday" }],
    ["with no rule", { since: STATE.since }],
    ["with a last that is no object", { ...STATE, last: null }],
    ["with an at that is no time", { ...STATE, last: { ...LAST, at: 7 } }],
    ["with no local", { ...STATE, last: { at: LAST.at } }],
    ["with a local that has seconds", { ...STATE, last: { ...LAST, local: "2026-01-16T20:00:00" } }],
    ["with a local on a date that does not exist", { ...STATE, last: { ...LAST, local: "2026-02-30T20:00" } }],
    ["with a local that no zone shows at that time", { ...STATE, last: { ...LAST, local: "9999-12-31T23:59" } }],
    ["with a result that is no object", { ...STATE, last: { ...LAST, result: null } }],
    ["with a result of an unknown kind", { ...STATE, last: { ...LAST, result: { kind: "lost", reason: "x" } } }],
    ["with a chat of 0", { ...STATE, last: { ...LAST, result: { kind: "started", chat: 0 } } }],
    ["with a chat that is no whole number", { ...STATE, last: { ...LAST, result: { kind: "started", chat: 1.5 } } }],
    ["with an empty reason", { ...STATE, last: { ...LAST, result: { kind: "skipped", reason: "" } } }],
    ["with no reason", { ...STATE, last: { ...LAST, result: { kind: "failed" } } }],
  ])("leaves out an entry %s, with one diagnostic, and keeps the other entry", async (_name, entry) => {
    const root = await tempRoot();
    await writeFile(scheduleRunsPath(root), JSON.stringify({ 1: entry, 2: STATE }));

    await expect(readScheduleRuns({ project: PROJECT, root })).resolves.toEqual({
      runs: { 2: STATE },
      stored: { 1: entry, 2: STATE },
      diagnostics: [{
        code: "schedules-unreadable",
        message: "the run state of the schedule 1 of project SAGA is left out: the entry is not usable",
        path: scheduleRunsPath(root),
      }],
    });
  });

  it("is not written for a project that is removed", async () => {
    const root = await bareRoot();
    await mkdir(`${root}/projects`);

    await expect(writeScheduleRuns({ project: PROJECT, root }, { 1: STATE })).rejects.toMatchObject({ code: "ENOENT" });
  });
});
