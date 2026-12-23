import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { listProjectChats } from "@tasma/engine";
import type { ProjectChatRecord, ScheduleRunState } from "@tasma/engine";
import { startDaemon } from "../../src/lifecycle/run.js";
import type { Start } from "../../src/lifecycle/run.js";
import { noAgentEnv, plant, projectConfig, projectDir, projectsRoot, target, until } from "../helpers.js";

const DAY_MS = 24 * 60 * 60 * 1000;

const SCHEDULE = {
  id: 1,
  name: "Morning inbox",
  prompt: "Sort the new letters",
  days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
  times: ["00:00"],
  enabled: true,
};

function runsFile(root: string): string {
  return join(projectDir(root, "ONE"), "schedule-runs.json");
}

/** A tree whose project ONE has a schedule with a missed run at 00:00 of today. */
async function missedRun(): Promise<string> {
  const root = await projectsRoot("ONE");
  await plant(projectConfig(root, "ONE"), `path: ${await target()}\n`);
  await plant(join(projectDir(root, "ONE"), "schedules.yml"), JSON.stringify({ schedules: [SCHEDULE] }));
  const since = new Date(Date.now() - 2 * DAY_MS).toISOString();
  await plant(runsFile(root), JSON.stringify({ 1: { since, rule: "on mon,tue,wed,thu,fri,sat,sun 00:00" } }));
  return root;
}

async function start(root: string): Promise<Start> {
  const started = await startDaemon({ port: 0, root, env: await noAgentEnv() });
  if (started.started) onTestFinished(() => started.stop());
  return started;
}

async function lastOf(root: string): Promise<ScheduleRunState["last"]> {
  const entries = JSON.parse(await readFile(runsFile(root), "utf8")) as Record<string, ScheduleRunState>;
  return entries[1]?.last;
}

/** Waits until the last run has its result. */
async function untilResult(root: string): Promise<ScheduleRunState["last"]> {
  let last: ScheduleRunState["last"];
  await until(() => last?.result !== undefined, "the result of the run", async () => {
    last = await lastOf(root);
  }, 5);
  return last;
}

async function chatsOf(root: string): Promise<ProjectChatRecord[]> {
  return (await listProjectChats({ project: "ONE", root })).chats;
}

describe("a daemon over a schedule with a missed run", () => {
  it("starts one chat of the schedule", async () => {
    const root = await missedRun();
    await start(root);

    const last = await untilResult(root);

    expect(last?.result).toEqual({ kind: "started", chat: 1 });
    expect(await chatsOf(root)).toMatchObject([
      { chat: 1, title: SCHEDULE.prompt, schedule: { id: 1, name: SCHEDULE.name, at: last?.at } },
    ]);
  });

  it("makes one chat when two daemons start at the same time", async () => {
    const root = await missedRun();
    const starts = await Promise.all([start(root), start(root)]);
    expect(starts.filter(({ started }) => started)).toHaveLength(1);

    await untilResult(root);
    for (const one of starts) if (one.started) await one.stop();

    expect(await chatsOf(root)).toHaveLength(1);
  });

  it("makes no second chat after a restart", async () => {
    const root = await missedRun();
    const first = await start(root);
    const last = await untilResult(root);
    if (first.started) await first.stop();

    const second = await start(root);
    // The stop waits for the check that the start began.
    if (second.started) await second.stop();

    expect(second.started).toBe(true);
    expect(await chatsOf(root)).toHaveLength(1);
    expect(await lastOf(root)).toEqual(last);
  });
});
