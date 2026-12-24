// The start of a project chat at each due run of a schedule. A run is claimed in
// the state file before its start, so no daemon starts one run two times. The
// clock of the run state decides what is due: on macOS a timer does not count
// the time while the Mac sleeps.

import { setTimeout as sleep } from "node:timers/promises";
import { listProjectChats, readSchedules, TaskStoreError } from "@tasma/engine";
import type { ProjectChatRecord, Schedule } from "@tasma/engine";
import { chatBusy, DAEMON_NAME, printable } from "@tasma/protocol";
import { SCHEDULE_CLIENT } from "../chats/registry.js";
import type { ChatRegistry } from "../chats/registry.js";
import type { StepChats } from "../chats/start.js";
import type { Publish } from "../events/feed.js";
import { causeOf } from "../http/failure.js";
import type { ProjectHost } from "../projects/host.js";
import type { WriteQueue } from "../tasks/serialize.js";
import type { DueRun } from "./run-times.js";
import type { LastRun, ScheduleRuns, SyncedRun } from "./runs.js";

const TICK_MS = 60_000;

const CLAIM_LIMIT_MS = 10_000;

/** More than the 10 seconds that a start can wait for the login shell. */
const START_LIMIT_MS = 60_000;

const STOP_LIMIT_MS = 5000;

export type Scheduler = {
  /** Makes one check, and starts the checks. */
  start(): void;
  /**
   * Stops the checks. Resolves when the check that runs, all claims and all
   * starts have ended, or after the stop limit. After it, no claim and no start
   * writes the run state.
   */
  close(): Promise<void>;
};

/** A run whose time is in the state file and whose start follows. */
type Claim = { schedule: Schedule; run: DueRun };

/** Whether `work`, which never rejects, ends within `ms`. Only with `ref` does the limit keep the process alive. */
async function endsWithin(work: Promise<unknown>, ms: number, ref: boolean): Promise<boolean> {
  const cleared = new AbortController();
  const limit = sleep(ms, false, { ref, signal: cleared.signal }).catch(() => false);
  const ended = await Promise.race([work.then(() => true), limit]);
  cleared.abort();
  return ended;
}

function keyOf(tag: string, id: number): string {
  return `${tag}/${id}`;
}

export function createScheduler(options: {
  root?: string;
  /** Gives the projects of the tree. */
  host: Pick<ProjectHost, "tags">;
  writes: WriteQueue;
  runs: Pick<ScheduleRuns, "sync" | "setLast">;
  chats: Pick<ChatRegistry, "loadedProjectChat">;
  starts: Pick<StepChats, "startProject">;
  publish: Publish;
  tickMs?: number;
  /** How long a check waits for the claim of a project. */
  claimLimitMs?: number;
  /** How long a check waits for a start. */
  startLimitMs?: number;
  /** How long `close` waits. */
  stopLimitMs?: number;
  stderr?: { write(text: string): unknown };
}): Scheduler {
  const { root, host, writes, runs, chats, starts, publish } = options;
  const { tickMs = TICK_MS, claimLimitMs = CLAIM_LIMIT_MS } = options;
  const { startLimitMs = START_LIMIT_MS, stopLimitMs = STOP_LIMIT_MS } = options;
  const stderr = options.stderr ?? process.stderr;
  let timer: ReturnType<typeof setInterval> | undefined;
  let checking: Promise<void> | undefined;
  let closed = false;
  /** Set when `close` stopped its wait. The next daemon can then write the run state. */
  let abandoned = false;
  /** The claims that have not ended, by project. One that hangs stays here after its check has ended. */
  const claiming = new Map<string, Promise<void>>();
  /** The starts with no written result, by `keyOf`. One that hangs stays here after its check has ended. */
  const starting = new Map<string, Promise<void>>();
  let listFailed = false;
  /** The projects whose fault has its line. */
  const reported = new Set<string>();
  /** The projects with a fault in the check that runs. */
  const failing = new Set<string>();

  function write(text: string): void {
    stderr.write(`${DAEMON_NAME}: ${printable(text)}\n`);
  }

  function reportFault(tag: string, error: unknown): void {
    // The project was deleted or renamed.
    if (error instanceof TaskStoreError && error.code === "project-not-found") return;
    failing.add(tag);
    if (reported.has(tag)) return;
    reported.add(tag);
    write(`the schedules of project ${tag} have a fault, so a later check tries again: ${causeOf(error)}`);
  }

  /** The caller holds the write turn of the project. */
  async function setLast(tag: string, id: number, last: LastRun): Promise<void> {
    await runs.setLast(tag, id, last);
    publish({ kind: "schedule", tag });
  }

  /** The number of the last chat of the schedule while it works. A chat that is not in memory has no agent. */
  function workingChat(tag: string, id: number, listed: readonly ProjectChatRecord[]): number | undefined {
    const previous = listed.findLast(({ schedule }) => schedule?.id === id);
    if (previous === undefined) return undefined;
    const live = chats.loadedProjectChat(tag, previous.chat);
    return live !== undefined && chatBusy(live.fold) ? previous.chat : undefined;
  }

  /** The result of a run that a crash, a stop of the daemon or a failed write left with none. */
  function lostResult(id: number, { at }: LastRun, listed: readonly ProjectChatRecord[]): LastRun["result"] {
    const started = listed.find(({ schedule }) => schedule?.id === id && schedule.at === at);
    if (started !== undefined) return { kind: "started", chat: started.chat };
    return { kind: "failed", reason: "Tasma stopped during the start" };
  }

  /**
   * Writes the new last run of a schedule that has a due run or a last run with
   * no result. Gives whether a start follows.
   */
  async function settle(tag: string, synced: SyncedRun, listed: readonly ProjectChatRecord[]): Promise<boolean> {
    const { id, state, due } = synced;
    if (due === undefined) {
      const last = state.last!;
      await setLast(tag, id, { ...last, result: lostResult(id, last, listed) });
      return false;
    }
    const working = workingChat(tag, id, listed);
    if (working !== undefined) {
      await setLast(tag, id, { ...due, result: { kind: "skipped", reason: `chat ${working} is still working` } });
      return false;
    }
    await setLast(tag, id, due);
    return true;
  }

  /** Claims the due runs of a project in one write turn. After a fault, it gives the runs claimed before it. */
  async function claim(tag: string): Promise<Claim[]> {
    const claims: Claim[] = [];
    try {
      await writes.run(tag, async () => {
        const { schedules } = await readSchedules({ project: tag, root });
        if (closed) return;
        const synced = await runs.sync(tag, schedules);
        const open = synced.runs.filter(({ id, state: { last }, due }) =>
          !starting.has(keyOf(tag, id))
          && (due !== undefined || (last !== undefined && last.result === undefined)));
        if (open.length === 0) return;
        const { chats: listed } = await listProjectChats({ project: tag, root });
        for (const one of open) {
          if (closed) return;
          if (await settle(tag, one, listed)) {
            claims.push({ schedule: schedules.find(({ id }) => id === one.id)!, run: one.due! });
          }
        }
      });
    } catch (error) {
      reportFault(tag, error);
    }
    return claims;
  }

  /** Not in the write turn: a start can wait seconds for the login shell, and the create of the chat takes the turn. */
  async function startRun(tag: string, { schedule, run }: Claim): Promise<void> {
    if (closed) return;
    const { id, name, prompt, agent, options: picks } = schedule;
    let result: LastRun["result"];
    try {
      const live = await starts.startProject(tag, {
        text: prompt,
        client: SCHEDULE_CLIENT,
        ...(agent === undefined ? {} : { agent }),
        ...(picks === undefined ? {} : { options: picks }),
        schedule: { id, name, at: run.at },
      });
      result = { kind: "started", chat: live.chat.chat };
    } catch (error) {
      // The stop of the daemon is the cause, and the next daemon completes the run.
      if (closed) return;
      result = { kind: "failed", reason: causeOf(error) };
    }
    try {
      await writes.run(tag, async () => {
        if (!abandoned) await setLast(tag, id, { ...run, result });
      });
    } catch (error) {
      reportFault(tag, error);
    }
  }

  /** Begins the start of a claim, and waits for its end up to the limit. */
  async function startWithin(tag: string, one: Claim): Promise<void> {
    const key = keyOf(tag, one.schedule.id);
    const start = startRun(tag, one).finally(() => starting.delete(key));
    starting.set(key, start);
    if (await endsWithin(start, startLimitMs, false)) return;
    write(`the start of schedule ${one.schedule.id} of project ${tag} did not end in time, so the schedule does not run until it ends`);
  }

  /**
   * Claims the due runs of a project and begins their starts, which it adds to
   * `running`. It waits up to the limit. A claim that ends later still begins
   * its starts, and the checks leave the project out until then.
   */
  async function claimWithin(tag: string, running: Promise<void>[]): Promise<void> {
    // The starts are in `starting` before the project leaves `claiming`, so no
    // check takes their open runs for lost ones.
    const work = claim(tag)
      .then((claims) => void running.push(...claims.map((one) => startWithin(tag, one))))
      .finally(() => claiming.delete(tag));
    claiming.set(tag, work);
    if (await endsWithin(work, claimLimitMs, false)) return;
    write(`the check of the schedules of project ${tag} did not end in time, so they do not run until it ends`);
  }

  async function check(): Promise<void> {
    let tags: string[];
    try {
      tags = await host.tags();
    } catch (error) {
      if (!listFailed) write(`the projects of the schedules cannot be read, so no schedule runs: ${causeOf(error)}`);
      listFailed = true;
      return;
    }
    listFailed = false;
    failing.clear();
    const running: Promise<void>[] = [];
    for (const tag of tags) {
      if (closed) break;
      if (!claiming.has(tag)) await claimWithin(tag, running);
    }
    await Promise.all(running);
    for (const tag of reported) {
      if (!failing.has(tag) && !claiming.has(tag)) reported.delete(tag);
    }
  }

  function tick(): void {
    checking ??= check().finally(() => {
      checking = undefined;
    });
  }

  return {
    start() {
      timer = setInterval(tick, tickMs);
      timer.unref();
      tick();
    },
    async close() {
      closed = true;
      clearInterval(timer);
      const work = Promise.all([checking, ...claiming.values(), ...starting.values()]);
      if (await endsWithin(work, stopLimitMs, true)) return;
      abandoned = true;
      write("the schedules did not stop in time, so their later results are not saved");
    },
  };
}
