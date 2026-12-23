import { chmod, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { createSchedule, deleteSchedule, updateSchedule } from "@tasma/engine";
import type { Schedule, ScheduleInput, ScheduleRunState } from "@tasma/engine";
import type { FeedEvent, ProjectChat } from "@tasma/protocol";
import { createChatRegistry } from "../../src/chats/registry.js";
import type { ChatRegistry, LiveChat } from "../../src/chats/registry.js";
import type { ProjectStart } from "../../src/chats/start.js";
import { DaemonError } from "../../src/http/failure.js";
import { createProjectHost } from "../../src/projects/host.js";
import type { ProjectHost } from "../../src/projects/host.js";
import { createScheduleRuns } from "../../src/schedules/runs.js";
import type { ScheduleRuns } from "../../src/schedules/runs.js";
import { createScheduler } from "../../src/schedules/scheduler.js";
import type { Scheduler } from "../../src/schedules/scheduler.js";
import { WriteQueue } from "../../src/tasks/serialize.js";
import { plant, projectDir, projectsRoot, stillPending, until } from "../helpers.js";
import { gate } from "../chats/runner-world.js";

/** A Thursday, half an hour before the run of `INBOX`. */
const NOW = "2026-01-15T10:00:00.000Z";
const RUN = { at: "2026-01-15T10:30:00.000Z", local: "2026-01-15T10:30" };
const NEXT_RUN = { at: "2026-01-16T10:30:00.000Z", local: "2026-01-16T10:30" };
const RULE = "on mon,tue,wed,thu,fri,sat,sun 10:30";

const INBOX: ScheduleInput = {
  name: "Morning inbox",
  prompt: "Sort the new letters",
  days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
  times: ["10:30"],
  enabled: true,
};

const TURN_END = { kind: "turn-end", stopReason: "end_turn" } as const;

/** More than a claim or a start that does not hang takes on a loaded machine. */
const HANG_LIMIT_MS = 300;

type Entry = Record<string, unknown>;

type Started = { tag: string; input: ProjectStart };

type World = {
  root: string;
  chats: ChatRegistry;
  writes: WriteQueue;
  scheduler: Scheduler;
  /** Each call of `startProject`, in call order. */
  started: Started[];
  feed: FeedEvent[];
  errors: string[];
  clock: { set(time: string): void };
  /** How many checks began. A check begins with the read of the projects. */
  checks(): number;
};

type WorldOptions = {
  /** The entries of `schedules.yml` of each project. */
  schedules?: Record<string, Entry[]>;
  /** The run state of ALPHA. */
  state?: Record<string, ScheduleRunState>;
  now?: string;
  /** Runs in each start before it creates the chat. */
  starting?: (input: ProjectStart, tag: string) => Promise<void>;
  runs?: (real: ScheduleRuns) => Pick<ScheduleRuns, "sync" | "setLast">;
  tags?: (host: ProjectHost) => () => Promise<string[]>;
  /** The tree of an earlier world, for a restart over it. */
  over?: World;
  tickMs?: number;
  claimLimitMs?: number;
  startLimitMs?: number;
  stopLimitMs?: number;
};

function schedulesFile(root: string, tag = "ALPHA"): string {
  return join(projectDir(root, tag), "schedules.yml");
}

function runsFile(root: string, tag = "ALPHA"): string {
  return join(projectDir(root, tag), "schedule-runs.json");
}

/** A started scheduler over a real tree, on a clock that stands at `now` in UTC until a test moves it. */
async function world(options: WorldOptions = {}): Promise<World> {
  const schedules = options.schedules ?? { ALPHA: [{ id: 1, ...INBOX }] };
  const root = options.over?.root ?? await projectsRoot(...Object.keys(schedules));
  if (options.over === undefined) {
    for (const [tag, entries] of Object.entries(schedules)) {
      await plant(schedulesFile(root, tag), JSON.stringify({ schedules: entries }));
    }
    if (options.state !== undefined) await plant(runsFile(root), JSON.stringify(options.state));
  }
  const host = createProjectHost({ root });
  const writes = new WriteQueue();
  const chats = createChatRegistry({ root, host, writes });
  let now = Date.parse(options.now ?? NOW);
  let checks = 0;
  const started: Started[] = [];
  const feed: FeedEvent[] = [];
  const errors: string[] = [];
  const real = createScheduleRuns({ root, now: () => now, zone: () => "UTC" });
  const tags = options.tags?.(host) ?? (() => host.tags());
  const scheduler = createScheduler({
    root,
    host: {
      tags: () => {
        checks += 1;
        return tags();
      },
    },
    writes,
    runs: options.runs?.(real) ?? real,
    chats,
    starts: {
      async startProject(tag, input) {
        started.push({ tag, input });
        await options.starting?.(input, tag);
        const { text, client, agent = "claude", schedule } = input;
        return chats.createProjectChat(tag, { title: "Sort", agent, folder: "/srv/alpha", schedule }, { text, client });
      },
    },
    publish: (event) => feed.push(event),
    tickMs: options.tickMs ?? 5,
    claimLimitMs: options.claimLimitMs,
    startLimitMs: options.startLimitMs,
    stopLimitMs: options.stopLimitMs,
    stderr: { write: (text) => errors.push(text) },
  });
  onTestFinished(async () => {
    await scheduler.close();
    chats.close();
    await host.close();
  });
  scheduler.start();
  return {
    root,
    chats,
    writes,
    scheduler,
    started,
    feed,
    errors,
    clock: { set: (time) => (now = Date.parse(time)) },
    checks: () => checks,
  };
}

/** Waits until one check that began after this call has ended. Checks do not overlap. */
async function checked(at: World): Promise<void> {
  const from = at.checks();
  await until(() => at.checks() >= from + 2, "a full check");
}

async function moveTo(at: World, time: string): Promise<void> {
  at.clock.set(time);
  await checked(at);
}

/** A world after the first check, whose clock then moved to the run of `INBOX`. */
async function atRun(options: WorldOptions = {}): Promise<World> {
  const at = await world(options);
  await checked(at);
  at.clock.set(RUN.at);
  return at;
}

async function entriesOf(root: string, tag = "ALPHA"): Promise<Record<string, ScheduleRunState>> {
  return JSON.parse(await readFile(runsFile(root, tag), "utf8")) as Record<string, ScheduleRunState>;
}

async function lastOf(root: string, id = 1, tag = "ALPHA"): Promise<ScheduleRunState["last"]> {
  return (await entriesOf(root, tag))[id]?.last;
}

/** The state of a schedule with the rule of `INBOX`. */
function stateOf(last?: ScheduleRunState["last"], since = "2026-01-10T08:00:00.000Z"): ScheduleRunState {
  return { since, rule: RULE, ...(last === undefined ? {} : { last }) };
}

/** Creates a project chat of the schedule `id`, whose first turn runs. */
function chatOf(at: World, id: number | undefined, run = "2026-01-14T10:30:00.000Z"): Promise<LiveChat<ProjectChat>> {
  const schedule = id === undefined ? {} : { schedule: { id, name: "Morning inbox", at: run } };
  return at.chats.createProjectChat(
    "ALPHA",
    { title: "Planted", agent: "claude", folder: "/srv/alpha", ...schedule },
    { text: "Sort", client: "schedule" },
  );
}

/** Makes the calls of `setLast` that `fails` accepts reject. */
function failingSetLast(fails: (last: NonNullable<ScheduleRunState["last"]>) => boolean): NonNullable<WorldOptions["runs"]> {
  return (real) => ({
    sync: (tag, schedules) => real.sync(tag, schedules),
    setLast: (tag, id, last) =>
      fails(last) ? Promise.reject(new Error("the disk is full")) : real.setLast(tag, id, last),
  });
}

const FAULT_LINE = "tasma-daemon: the schedules of project ALPHA have a fault, so a later check tries again: the disk is full\n";

describe("a due run", () => {
  it("starts one chat at its time with the prompt and the schedule, and not before", async () => {
    const at = await world();
    await moveTo(at, "2026-01-15T10:29:59.999Z");
    expect(at.started).toEqual([]);

    await moveTo(at, RUN.at);

    expect(at.started).toEqual([{
      tag: "ALPHA",
      input: { text: INBOX.prompt, client: "schedule", schedule: { id: 1, name: INBOX.name, at: RUN.at } },
    }]);
    expect(await lastOf(at.root)).toEqual({ ...RUN, result: { kind: "started", chat: 1 } });
    expect(at.errors).toEqual([]);
  });

  it("gives the start the agent and the options of the schedule", async () => {
    const entry = { id: 1, ...INBOX, agent: "codex", options: { model: "large" } };
    const at = await atRun({ schedules: { ALPHA: [entry] } });
    await checked(at);

    expect(at.started.map(({ input }) => input)).toEqual([{
      text: INBOX.prompt,
      client: "schedule",
      agent: "codex",
      options: { model: "large" },
      schedule: { id: 1, name: INBOX.name, at: RUN.at },
    }]);
  });

  it("that was missed starts one time within 24 hours", async () => {
    const at = await world({ state: { 1: stateOf() }, now: "2026-01-16T10:29:00.000Z" });
    await checked(at);

    expect(at.started.map(({ input }) => input.schedule?.at)).toEqual([RUN.at]);
  });

  it("that was missed does not start after 24 hours", async () => {
    const at = await world({ schedules: { ALPHA: [{ id: 1, ...INBOX, days: ["thu"] }] }, now: "2026-01-16T10:30:00.000Z", state: {
      1: { since: "2026-01-10T08:00:00.000Z", rule: "on thu 10:30" },
    } });
    await checked(at);

    expect(at.started).toEqual([]);
  });

  it("is in the state with no result while the start runs", async () => {
    const { opened, open } = gate();
    const at = await atRun({ starting: () => opened });
    await until(() => at.started.length === 1, "the start");

    expect(await lastOf(at.root)).toEqual(RUN);

    open();
    await checked(at);
    expect(await lastOf(at.root)).toEqual({ ...RUN, result: { kind: "started", chat: 1 } });
  });

  it("does not start again after a restart", async () => {
    const before = await atRun();
    await checked(before);
    await before.scheduler.close();

    const after = await world({ over: before, now: RUN.at });
    await checked(after);

    expect(before.started).toHaveLength(1);
    expect(after.started).toEqual([]);
  });

  it("of two schedules in the same minute starts both, and keeps both results", async () => {
    const at = await atRun({ schedules: { ALPHA: [{ id: 1, ...INBOX }, { id: 2, ...INBOX, name: "Bills" }] } });
    await checked(at);

    expect(at.started.map(({ input }) => input.schedule?.name)).toEqual([INBOX.name, "Bills"]);
    const chats = [await lastOf(at.root, 1), await lastOf(at.root, 2)].map((last) => last?.result);
    expect(chats).toHaveLength(2);
    expect(chats).toEqual(expect.arrayContaining([{ kind: "started", chat: 1 }, { kind: "started", chat: 2 }]));
  });

  it("does not hold the start of the next project", async () => {
    const { opened, open } = gate();
    const at = await atRun({
      schedules: { ALPHA: [{ id: 1, ...INBOX }], BETA: [{ id: 1, ...INBOX }] },
      starting: (_input, tag) => (tag === "ALPHA" ? opened : Promise.resolve()),
    });

    await until(() => at.started.length === 2, "the start of the second project");
    // The clock can move in the middle of a check, and that check then claims the second project alone.
    expect(at.started.map(({ tag }) => tag).toSorted()).toEqual(["ALPHA", "BETA"]);
    open();
  });

  it("whose start is refused is failed with the reason, and makes no chat", async () => {
    const reason = "project ALPHA has no folder for an agent to work in";
    const at = await atRun({ starting: () => Promise.reject(new DaemonError("project-has-no-folder", reason)) });
    await checked(at);
    await checked(at);

    expect(at.started).toHaveLength(1);
    expect(await lastOf(at.root)).toEqual({ ...RUN, result: { kind: "failed", reason } });
    await expect(at.chats.getProjectChat("ALPHA", 1)).rejects.toMatchObject({ code: "chat-not-found" });
    expect(at.errors).toEqual([]);
  });
});

describe("the previous chat of the schedule", () => {
  const SKIPPED = { ...RUN, result: { kind: "skipped", reason: "chat 1 is still working" } };

  it("skips the run while its turn runs, and the skipped run does not start later", async () => {
    const at = await world();
    const live = await chatOf(at, 1);
    await moveTo(at, RUN.at);
    expect(await lastOf(at.root)).toEqual(SKIPPED);

    await live.append(TURN_END);
    await checked(at);

    expect(at.started).toEqual([]);
    expect(await lastOf(at.root)).toEqual(SKIPPED);
  });

  it("skips the run while it has an open request", async () => {
    const at = await world();
    const live = await chatOf(at, 1);
    await live.append({ kind: "permission", request: "r-1", permission: { toolCall: { toolCallId: "c-1" } } });
    await moveTo(at, RUN.at);

    expect(at.started).toEqual([]);
    expect(await lastOf(at.root)).toEqual(SKIPPED);
  });

  it("skips each next run while it still works", async () => {
    const at = await world();
    await chatOf(at, 1);
    await moveTo(at, RUN.at);
    await moveTo(at, NEXT_RUN.at);

    expect(at.started).toEqual([]);
    expect(await lastOf(at.root)).toEqual({ ...SKIPPED, ...NEXT_RUN });
  });

  it("does not skip the run while it waits only for a reply", async () => {
    const at = await world();
    await (await chatOf(at, 1)).append(TURN_END);
    await moveTo(at, RUN.at);

    expect(at.started).toHaveLength(1);
  });

  it.each([["another schedule", 2], ["no schedule", undefined]])("is not a busy chat of %s", async (_name, id) => {
    const at = await world();
    await chatOf(at, id);
    await moveTo(at, RUN.at);

    expect(at.started).toHaveLength(1);
  });

  it("is the one with the highest number", async () => {
    const at = await world();
    await chatOf(at, 1);
    await (await chatOf(at, 1)).append(TURN_END);
    await moveTo(at, RUN.at);

    expect(at.started).toHaveLength(1);
  });

  it("does not skip the run when it is not in memory", async () => {
    const before = await world();
    await chatOf(before, 1);
    await before.scheduler.close();

    const after = await world({ over: before });
    await moveTo(after, RUN.at);

    expect(after.started).toHaveLength(1);
  });
});

describe("a last run with no result", () => {
  /** A run of the day before `NOW`, so no run is due at `NOW`. */
  const OPEN = { at: "2026-01-14T10:30:00.000Z", local: "2026-01-14T10:30" };
  const STOPPED = { ...OPEN, result: { kind: "failed", reason: "Tasma stopped during the start" } };

  /** A world with chats of the schedule 1 that have the run times `chats`, over a state that a crash left. */
  async function afterCrash(chats: string[], now = NOW): Promise<World> {
    const before = await world();
    await checked(before);
    for (const run of chats) await (await chatOf(before, 1, run)).append(TURN_END);
    await before.scheduler.close();
    await plant(runsFile(before.root), JSON.stringify({ 1: stateOf(OPEN) }));
    return world({ over: before, now });
  }

  it("is completed from the chat of the run", async () => {
    const at = await afterCrash([OPEN.at, "2026-01-13T10:30:00.000Z"]);
    await checked(at);

    expect(await lastOf(at.root)).toEqual({ ...OPEN, result: { kind: "started", chat: 1 } });
    expect(at.started).toEqual([]);
    expect(at.feed).toEqual([{ kind: "schedule", tag: "ALPHA" }]);
  });

  it("is failed when no chat has the run, also with a chat of another run", async () => {
    for (const chats of [[], ["2026-01-13T10:30:00.000Z"]]) {
      const at = await afterCrash(chats);
      await checked(at);

      expect(await lastOf(at.root)).toEqual(STOPPED);
      expect(at.started).toEqual([]);
    }
  });

  it("is replaced by a due run", async () => {
    const at = await afterCrash([], RUN.at);
    await checked(at);

    expect(await lastOf(at.root)).toEqual({ ...RUN, result: { kind: "started", chat: 1 } });
  });
});

describe("a change of the schedule during its start", () => {
  /** A world whose start waits for `open`. */
  async function held(): Promise<{ at: World; open: () => void }> {
    const { opened, open } = gate();
    const at = await atRun({ starting: () => opened });
    await until(() => at.started.length === 1, "the start");
    return { at, open };
  }

  it("does not lose the last run after an edit", async () => {
    const { at, open } = await held();
    const input: ScheduleInput = { ...INBOX, times: ["18:00"] };
    await at.writes.run("ALPHA", () => updateSchedule({ project: "ALPHA", root: at.root }, 1, input));
    await at.writes.run("ALPHA", () => runsOf(at).sync("ALPHA", [{ ...input, tag: "ALPHA", id: 1 }]));

    open();
    await checked(at);

    const state = (await entriesOf(at.root))[1];
    expect(state).toMatchObject({ rule: "on mon,tue,wed,thu,fri,sat,sun 18:00", last: { ...RUN, result: { kind: "started", chat: 1 } } });
  });

  it("leaves no entry after a delete", async () => {
    const { at, open } = await held();
    await at.writes.run("ALPHA", async () => {
      await deleteSchedule({ project: "ALPHA", root: at.root }, 1);
      await runsOf(at).remove("ALPHA", 1);
    });

    open();
    await checked(at);

    expect(await entriesOf(at.root)).toEqual({});
  });

  function runsOf({ root }: World): ScheduleRuns {
    return createScheduleRuns({ root, now: () => Date.parse(RUN.at), zone: () => "UTC" });
  }
});

describe("a fault", () => {
  it("of the write of the run time starts nothing and gives one line, and the next good check starts the run", async () => {
    let broken = true;
    const at = await atRun({ runs: failingSetLast(() => broken) });
    await checked(at);
    await checked(at);
    expect(at.started).toEqual([]);
    expect(at.errors).toEqual([FAULT_LINE]);
    expect(at.feed).toEqual([]);

    broken = false;
    await checked(at);

    expect(at.started).toHaveLength(1);
    expect(await lastOf(at.root)).toEqual({ ...RUN, result: { kind: "started", chat: 1 } });
  });

  it("gives a new line after a check with no fault", async () => {
    let broken = true;
    const at = await atRun({ runs: failingSetLast(() => broken) });
    await checked(at);
    broken = false;
    await checked(at);
    await (await at.chats.getProjectChat("ALPHA", 1)).append(TURN_END);
    broken = true;
    await moveTo(at, NEXT_RUN.at);

    expect(at.errors).toEqual([FAULT_LINE, FAULT_LINE]);
  });

  it("of the write of a result is completed by the next check", async () => {
    let broken = true;
    const fails = failingSetLast((last) => {
      const fail = broken && last.result !== undefined;
      if (fail) broken = false;
      return fail;
    });
    const at = await atRun({ runs: fails });
    await checked(at);
    await checked(at);

    expect(at.started).toHaveLength(1);
    expect(at.errors).toEqual([FAULT_LINE]);
    expect(await lastOf(at.root)).toEqual({ ...RUN, result: { kind: "started", chat: 1 } });
  });

  it("of a claim still starts the runs that the turn claimed before it", async () => {
    let calls = 0;
    const at = await atRun({
      schedules: { ALPHA: [{ id: 1, ...INBOX }, { id: 2, ...INBOX, name: "Bills" }] },
      runs: failingSetLast((last) => last.result === undefined && ++calls === 2),
    });
    await checked(at);
    await checked(at);

    expect(at.started.map(({ input }) => input.schedule?.name)).toEqual([INBOX.name, "Bills"]);
    expect(at.errors).toEqual([FAULT_LINE]);
  });

  it("in one project does not stop another project", async () => {
    const at = await atRun({ schedules: { ALPHA: [{ id: 1, ...INBOX }], BETA: [{ id: 1, ...INBOX }] } });
    await chmod(runsFile(at.root), 0o000);
    await checked(at);

    expect(at.started.map(({ tag }) => tag)).toContain("BETA");
    expect(at.errors).toHaveLength(1);
    expect(at.errors[0]).toMatch(/^tasma-daemon: the schedules of project ALPHA have a fault, .*EACCES/);
    await chmod(runsFile(at.root), 0o600);
  });

  it("of an entry does not stop the other entries, and gives no line", async () => {
    const at = await atRun({ schedules: { ALPHA: [{ id: 1, ...INBOX, times: [] }, { id: 2, ...INBOX }] } });
    await checked(at);

    expect(at.started.map(({ input }) => input.schedule?.id)).toEqual([2]);
    expect(at.errors).toEqual([]);
  });

  it("of the list of projects gives one line until a list is read", async () => {
    let broken = true;
    const at = await atRun({
      tags: (host) => () => (broken ? Promise.reject(new Error("the folder is locked")) : host.tags()),
    });
    await checked(at);
    expect(at.errors).toEqual([
      "tasma-daemon: the projects of the schedules cannot be read, so no schedule runs: the folder is locked\n",
    ]);

    broken = false;
    await checked(at);
    broken = true;
    await checked(at);

    expect(at.errors).toHaveLength(2);
  });

  it("of a project that is gone gives no line", async () => {
    const at = await world({ tags: () => async () => ["GONE", "ALPHA"] });
    await moveTo(at, RUN.at);

    expect(at.started.map(({ tag }) => tag)).toEqual(["ALPHA"]);
    expect(at.errors).toEqual([]);
  });
});

describe("the events", () => {
  it("are one schedule event after each change of the last run, and none for a check with nothing to do", async () => {
    const at = await world();
    await checked(at);
    await checked(at);
    expect(at.feed).toEqual([]);

    await moveTo(at, RUN.at);
    await checked(at);

    expect(at.feed).toEqual([{ kind: "schedule", tag: "ALPHA" }, { kind: "schedule", tag: "ALPHA" }]);
  });
});

describe("the checks", () => {
  it("begin none while a check runs", async () => {
    const { opened, open } = gate();
    const at = await atRun({ starting: () => opened });
    await until(() => at.started.length === 1, "the start");
    const during = at.checks();
    // Many ticks of 5 ms.
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(at.checks()).toBe(during);
    open();
    await checked(at);
    expect(at.started).toHaveLength(1);
  });

  it("see a schedule that is added while the service runs", async () => {
    const at = await world({ schedules: { ALPHA: [] } });
    await checked(at);
    const { schedule }: { schedule: Schedule } = await at.writes.run("ALPHA", () =>
      createSchedule({ project: "ALPHA", root: at.root }, INBOX));
    await checked(at);
    await moveTo(at, RUN.at);

    expect(at.started.map(({ input }) => input.schedule?.id)).toEqual([schedule.id]);
  });
});

describe("a start that hangs", () => {
  const LATE_LINE = "tasma-daemon: the start of schedule 1 of project ALPHA did not end in time, so the schedule does not run until it ends\n";

  /** A world whose first start waits for `open`, after the check that began it gave up its wait. */
  async function hung(options: WorldOptions = {}): Promise<{ at: World; open: () => void }> {
    const { opened, open } = gate();
    let starts = 0;
    const at = await atRun({
      startLimitMs: HANG_LIMIT_MS,
      stopLimitMs: 50,
      starting: () => (++starts === 1 ? opened : Promise.resolve()),
      ...options,
    });
    await until(() => at.errors.length === 1, "the line of the late start");
    return { at, open };
  }

  it("does not stop the later runs of the other schedules, and gives one line", async () => {
    const { at } = await hung({ schedules: {
      ALPHA: [{ id: 1, ...INBOX }, { id: 2, ...INBOX, times: ["11:00"] }],
      BETA: [{ id: 1, ...INBOX, times: ["11:00"] }],
    } });
    await moveTo(at, "2026-01-15T11:00:00.000Z");
    await checked(at);

    expect(at.started.map(({ tag, input }) => [tag, input.schedule?.id])).toEqual([["ALPHA", 1], ["ALPHA", 2], ["BETA", 1]]);
    expect(at.errors).toEqual([LATE_LINE]);
  });

  it("keeps its last run open and holds the next run of its schedule until it ends", async () => {
    const { at, open } = await hung();
    await moveTo(at, NEXT_RUN.at);
    expect(at.started).toHaveLength(1);
    expect(await lastOf(at.root)).toEqual(RUN);

    open();
    await until(() => at.feed.length >= 3, "the result of the late start and of the next run");
    await checked(at);

    expect(at.started).toHaveLength(1);
    expect(await lastOf(at.root)).toEqual({ ...NEXT_RUN, result: { kind: "skipped", reason: "chat 1 is still working" } });
  });

  it("does not hold a close after the stop limit, and then writes no result", async () => {
    const { at, open } = await hung();
    await at.scheduler.close();
    expect(at.errors).toEqual([
      LATE_LINE,
      "tasma-daemon: the schedules did not stop in time, so their later results are not saved\n",
    ]);

    open();
    await until(() => at.chats.loadedProjectChat("ALPHA", 1) !== undefined, "the chat of the late start");
    // The turn after the one that a write of the result would take.
    await new Promise((resolve) => setTimeout(resolve, 20));
    await at.writes.run("ALPHA", async () => undefined);

    expect(await lastOf(at.root)).toEqual(RUN);
  });

  it("holds a close until it ends within the stop limit, and writes its result", async () => {
    const { at, open } = await hung({ stopLimitMs: 5000 });
    const closed = at.scheduler.close();
    expect(await stillPending(closed)).toBe(true);
    open();
    await closed;

    expect(await lastOf(at.root)).toEqual({ ...RUN, result: { kind: "started", chat: 1 } });
    expect(at.errors).toEqual([LATE_LINE]);
  });
});

describe("a write turn that hangs", () => {
  const LATE_LINE = "tasma-daemon: the check of the schedules of project ALPHA did not end in time, so they do not run until it ends\n";

  /** A world after the first check, at the run time of `INBOX`, where a write holds the turn of ALPHA until `open`. */
  async function blocked(options: WorldOptions = {}): Promise<{ at: World; open: () => void }> {
    const { opened, open } = gate();
    const at = await world({ claimLimitMs: HANG_LIMIT_MS, stopLimitMs: 50, ...options });
    await checked(at);
    // The clock moves in the held turn, so no claim finds the run before the turn is held.
    void at.writes.run("ALPHA", () => {
      at.clock.set(RUN.at);
      return opened;
    });
    await until(() => at.errors.includes(LATE_LINE), "the line of the late claim");
    return { at, open };
  }

  it("does not stop another project, gives one line, and its own run starts after the turn ends", async () => {
    const { at, open } = await blocked({ schedules: { ALPHA: [{ id: 1, ...INBOX }], BETA: [{ id: 1, ...INBOX }] } });
    await checked(at);
    await checked(at);
    expect(at.started.map(({ tag }) => tag)).toEqual(["BETA"]);
    expect(at.errors).toEqual([LATE_LINE]);

    open();
    // No check waits for this start. Each run gives one event for its claim and one for its result.
    await until(() => at.feed.length === 4, "the result of the start of the late claim");

    expect(at.started.map(({ tag }) => tag)).toEqual(["BETA", "ALPHA"]);
    expect(await lastOf(at.root)).toEqual({ ...RUN, result: { kind: "started", chat: 1 } });
    await (await at.chats.getProjectChat("ALPHA", 1)).append(TURN_END);
    await moveTo(at, NEXT_RUN.at);
    expect(at.started.filter(({ tag }) => tag === "ALPHA")).toHaveLength(2);
    expect(at.errors).toEqual([LATE_LINE]);
  });

  it("does not let a later check complete the run of a late claim while its start runs", async () => {
    const start = gate();
    const { at, open } = await blocked({ starting: () => start.opened });
    open();
    await until(() => at.started.length === 1, "the start of the late claim");
    await checked(at);
    expect(await lastOf(at.root)).toEqual(RUN);

    start.open();
    await until(() => at.feed.length === 2, "the result of the start");
    expect(await lastOf(at.root)).toEqual({ ...RUN, result: { kind: "started", chat: 1 } });
  });

  it("does not repeat the line of a fault that had its line before", async () => {
    const at = await atRun({ claimLimitMs: HANG_LIMIT_MS, stopLimitMs: 50, runs: failingSetLast(() => true) });
    await checked(at);
    const { opened, open } = gate();
    void at.writes.run("ALPHA", () => opened);
    await until(() => at.errors.length === 2, "the line of the late claim");
    await checked(at);

    open();
    await checked(at);
    await checked(at);

    expect(at.errors).toEqual([FAULT_LINE, LATE_LINE]);
  });

  it("does not hold a close after the stop limit, and a turn after the close writes nothing", async () => {
    const { at, open } = await blocked();
    // With this rule, a sync writes a new state.
    await plant(schedulesFile(at.root), JSON.stringify({ schedules: [{ id: 1, ...INBOX, times: ["10:15", "10:30"] }] }));
    const before = await readFile(runsFile(at.root), "utf8");
    await at.scheduler.close();
    expect(at.errors).toEqual([
      LATE_LINE,
      "tasma-daemon: the schedules did not stop in time, so their later results are not saved\n",
    ]);

    open();
    // The turn after the one of the late claim.
    await at.writes.run("ALPHA", async () => undefined);

    expect(await readFile(runsFile(at.root), "utf8")).toBe(before);
    expect(at.started).toEqual([]);
    expect(at.feed).toEqual([]);
  });
});

describe("close", () => {
  it("waits for the start that runs and writes its result, and no check begins after it", async () => {
    const { opened, open } = gate();
    const at = await atRun({ starting: () => opened });
    await until(() => at.started.length === 1, "the start");

    const closed = at.scheduler.close();
    expect(await stillPending(closed)).toBe(true);
    open();
    await closed;

    expect(await lastOf(at.root)).toEqual({ ...RUN, result: { kind: "started", chat: 1 } });
    const checks = at.checks();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(at.checks()).toBe(checks);
  });

  it("leaves a run with no result when its start fails after it", async () => {
    const { opened, open } = gate();
    const at = await atRun({
      starting: async () => {
        await opened;
        throw new Error("the daemon is stopping");
      },
    });
    await until(() => at.started.length === 1, "the start");

    const closed = at.scheduler.close();
    open();
    await closed;

    expect(await lastOf(at.root)).toEqual(RUN);
  });

  it("during a claim starts nothing, claims no other schedule and checks no other project", async () => {
    const { opened, open } = gate();
    let claims = 0;
    const at = await atRun({
      schedules: { ALPHA: [{ id: 1, ...INBOX }, { id: 2, ...INBOX }], BETA: [{ id: 1, ...INBOX }] },
      runs: (real) => ({
        sync: (tag, schedules) => real.sync(tag, schedules),
        async setLast(tag, id, last) {
          claims += 1;
          await opened;
          await real.setLast(tag, id, last);
        },
      }),
    });
    await until(() => claims === 1, "the claim");

    const closed = at.scheduler.close();
    open();
    await closed;

    expect(at.started).toEqual([]);
    expect(await lastOf(at.root, 1)).toEqual(RUN);
    expect(await lastOf(at.root, 2)).toBeUndefined();
    expect(await lastOf(at.root, 1, "BETA")).toBeUndefined();
  });

  it("resolves for a service that never started", async () => {
    const root = await projectsRoot();
    const host = createProjectHost({ root });
    onTestFinished(() => host.close());
    const writes = new WriteQueue();
    const scheduler = createScheduler({
      root,
      host,
      writes,
      runs: createScheduleRuns({ root }),
      chats: createChatRegistry({ root, host, writes }),
      starts: { startProject: () => Promise.reject(new Error("no start")) },
      publish: () => undefined,
    });

    await expect(scheduler.close()).resolves.toBeUndefined();
  });
});
