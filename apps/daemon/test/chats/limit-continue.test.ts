import { chmod, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { readContinueAfterLimit } from "@tasma/engine";
import type { ChatEvent, ChatLimit, FeedEvent } from "@tasma/protocol";
import { CONTINUE_TEXT, createLimitContinue } from "../../src/chats/limit-continue.js";
import type { LimitContinue } from "../../src/chats/limit-continue.js";
import { chatScan } from "../../src/chats/list-routes.js";
import type { StatedChats } from "../../src/chats/list-routes.js";
import { chatName, createChatRegistry } from "../../src/chats/registry.js";
import type { AnyLiveChat, ChatRegistry } from "../../src/chats/registry.js";
import type { UserMessage } from "../../src/chats/runner.js";
import { createProjectHost } from "../../src/projects/host.js";
import { WriteQueue } from "../../src/tasks/serialize.js";
import {
  chatFolder,
  plant,
  plantChat,
  plantProjectChat,
  projectsRoot,
  taskFile,
  taskText,
  until,
  userConfig,
} from "../helpers.js";

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const AT = Date.parse("2026-03-10T12:00:00.000Z");

function iso(time: number): string {
  return new Date(time).toISOString();
}

/** Two minutes before the start of the clock, so a chat with this reset is due at once. */
const RESET = iso(AT - 2 * MINUTE);

const USER: ChatEvent = { kind: "user", text: "Build the parser", client: "app" };
const TURN_END: ChatEvent = { kind: "turn-end", stopReason: "end_turn" };
const PERMISSION: ChatEvent = { kind: "permission", request: "r-1", permission: { toolCall: { toolCallId: "c-1" } } };

function limit(resetsAt?: string): ChatEvent {
  return resetsAt === undefined ? { kind: "limit" } : { kind: "limit", resetsAt };
}

/** The events of a chat that a usage limit stopped at the end of its turn. */
function limited(resetsAt = RESET): ChatEvent[] {
  return [USER, limit(resetsAt), TURN_END];
}

type Sent = { chat: string; input: UserMessage };

type World = {
  root: string;
  chats: ChatRegistry;
  continues: LimitContinue;
  sent: Sent[];
  errors: string[];
  clock: { set(time: number): void; reads(): number };
  /** How many times the module read the setting. */
  settingReads(): number;
  /** How many scans of the chats ended, with a result or with a failure. */
  scans(): number;
};

type WorldOptions = {
  /**
   * The chats to plant before the start: `<task>/<chat>` or `<tag>/<chat>` for
   * a project chat. `fields` are of the record of a project chat.
   */
  planted?: Record<string, { events: ChatEvent[]; status?: string; fields?: Parameters<typeof plantProjectChat>[3] }>;
  enabled?: (root: string) => () => Promise<boolean>;
  scan?: (real: () => Promise<StatedChats>, world: Omit<World, "continues">) => () => Promise<StatedChats>;
  chats?: (real: ChatRegistry) => Pick<ChatRegistry, "get" | "getProjectChat">;
  message?: (live: AnyLiveChat, input: UserMessage) => Promise<void>;
  tickMs?: number;
  start?: boolean;
};

/**
 * A tree with project ALPHA and the module over it, on a clock that stands at
 * `AT` until a test moves it. The runner writes the `user` event of a message,
 * as the real one does.
 */
async function world(options: WorldOptions = {}): Promise<World> {
  const root = await projectsRoot("ALPHA");
  for (const [place, { events, status, fields }] of Object.entries(options.planted ?? {})) {
    const [name, number] = place.split("/") as [string, string];
    const chat = Number(number);
    if (!name.includes("-")) {
      await plantProjectChat(root, { tag: name, chat }, events, { title: "Plan the release", ...fields });
      continue;
    }
    const [tag, digits] = name.split("-") as [string, string];
    await plant(taskFile(root, tag, name), taskText(name, "Planted", status));
    await plantChat(root, { tag, digits, chat }, {}, events);
  }
  let note: (event: FeedEvent) => void = () => {};
  const host = createProjectHost({ root });
  const chats = createChatRegistry({ root, host, writes: new WriteQueue(), publish: (event) => note(event) });
  let time = AT;
  let reads = 0;
  let settings = 0;
  let scans = 0;
  const sent: Sent[] = [];
  const errors: string[] = [];
  const parts = {
    root,
    chats,
    sent,
    errors,
    clock: { set: (next: number) => (time = next), reads: () => reads },
    settingReads: () => settings,
    scans: () => scans,
  };
  const real = chatScan({ root, host, chats }).scan;
  const scan = options.scan?.(() => real(), parts) ?? (() => real());
  const enabled = options.enabled?.(root) ?? (async () => true);
  const continues = createLimitContinue({
    chats: options.chats?.(chats) ?? chats,
    runner: {
      message: async (live, input) => {
        sent.push({ chat: chatName(live), input });
        if (options.message !== undefined) return options.message(live, input);
        await live.append({ kind: "user", text: input.text, client: input.client });
      },
    },
    scan: () =>
      scan().finally(() => {
        scans += 1;
      }),
    enabled: () => {
      settings += 1;
      return enabled();
    },
    now: () => {
      reads += 1;
      return time;
    },
    tickMs: options.tickMs ?? 5,
    stderr: { write: (text) => errors.push(text) },
  });
  note = (event) => continues.note(event);
  onTestFinished(async () => {
    continues.close();
    chats.close();
    await host.close();
  });
  if (options.start !== false) continues.start();
  return { ...parts, continues };
}

/**
 * Waits until the start scan has ended and the module has begun `count` more
 * checks, so the check before the last one has ended. A check that begins
 * during the start scan has no due time from that scan.
 */
async function checks(world: World, count = 2): Promise<void> {
  await until(() => world.scans() > 0, "the start scan");
  const from = world.clock.reads();
  await until(() => world.clock.reads() >= from + count, `${count} checks`);
}

function chatsSent(world: World): string[] {
  return world.sent.map((one) => one.chat);
}

async function append(world: World, events: ChatEvent[]): Promise<void> {
  const live = await world.chats.get("ALPHA", "ALPHA-1", 1);
  for (const event of events) await live.append(event);
}

describe("the continue of a chat after its usage limit resets", () => {
  it("sends one message to a chat whose reset passed 1 minute ago", async () => {
    const one = await world({ planted: { "ALPHA-1/1": { events: limited(iso(AT - MINUTE)) } } });

    await until(() => one.sent.length === 1, "the message");
    await checks(one);

    expect(one.sent).toEqual([{ chat: "chat 1 of ALPHA-1", input: { text: CONTINUE_TEXT, client: "tasma" } }]);
    expect(CONTINUE_TEXT).toBe("The usage limit has reset. Continue the work.");
    expect(one.errors).toEqual([]);
  });

  it("sends the message to a project chat", async () => {
    const one = await world({ planted: { "ALPHA/1": { events: limited() } } });

    await until(() => one.sent.length === 1, "the message");

    expect(chatsSent(one)).toEqual(["chat 1 of project ALPHA"]);
  });

  it("waits until 1 minute after the reset", async () => {
    const one = await world({ planted: { "ALPHA-1/1": { events: limited(iso(AT - MINUTE + 1000)) } } });

    await checks(one);
    expect(one.sent).toEqual([]);

    one.clock.set(AT + 1000);
    await until(() => one.sent.length === 1, "the message");
  });

  it.each([
    [0, "24 hours", 24 * HOUR],
    [1, "a little less than 24 hours", 24 * HOUR - 1000],
  ])("sends %i messages %s after the reset", async (count, _case, ago) => {
    const one = await world({
      planted: { "ALPHA-1/1": { events: limited(iso(AT - ago)) }, "ALPHA-2/1": { events: limited() } },
    });

    await until(() => one.sent.length >= 1, "the message of the control chat");
    await checks(one);

    expect(chatsSent(one).filter((chat) => chat === "chat 1 of ALPHA-1")).toHaveLength(count);
  });

  it("sends no message while the setting is off, and sends it once the setting is on", async () => {
    const setting = { on: false };
    const one = await world({
      planted: { "ALPHA-1/1": { events: limited() } },
      enabled: () => async () => setting.on,
    });

    await checks(one, 3);
    expect(one.sent).toEqual([]);

    setting.on = true;
    await until(() => one.sent.length === 1, "the message");
  });

  describe("a project chat seen to its end, 3 days after its last entry, with a reset 4 days after it", () => {
    const LAST = AT - 3 * DAY;
    const RESETS_AT = iso(LAST + 4 * DAY);

    /** Makes `Date.now`, which the scan reads, stand at the clock of the module, and gives the set of both. */
    function oneClock(one: World): (time: number) => void {
      const real = Date.now.bind(Date);
      let offset = AT - real();
      const moved = vi.spyOn(Date, "now").mockImplementation(() => real() + offset);
      onTestFinished(() => moved.mockRestore());
      return (time) => {
        offset = time - real();
        one.clock.set(time);
      };
    }

    it.each([
      ["in memory", true, {}],
      ["not in memory, with the reset time in its record", false, { limitResetsAt: RESETS_AT }],
    ])("gets one message 1 minute after the reset: a chat %s", async (_case, loaded, record) => {
      const fields = { seen: 3, at: iso(LAST), ...record };
      const one = await world({ planted: { "ALPHA/1": { events: limited(RESETS_AT), fields } }, start: false });
      const set = oneClock(one);
      if (loaded) await one.chats.getProjectChat("ALPHA", 1);
      one.continues.start();
      await checks(one);
      expect(one.sent).toEqual([]);

      set(Date.parse(RESETS_AT) + MINUTE);

      await until(() => one.sent.length === 1, "the message");
      await checks(one);
      expect(chatsSent(one)).toEqual(["chat 1 of project ALPHA"]);
      expect(one.errors).toEqual([]);
    });
  });

  it("reads the setting from the user's file", async () => {
    const enabled = (root: string) => () => readContinueAfterLimit(root);
    const off = await world({ planted: { "ALPHA-1/1": { events: limited() } }, enabled });

    await checks(off, 3);
    expect(off.sent).toEqual([]);

    await writeFile(userConfig(off.root), "continue_after_limit: true\n");
    await until(() => off.sent.length === 1, "the message");
  });
});

describe("the chats that do not continue", () => {
  /** ALPHA-9 is a chat that continues, so a check that skips ALPHA-1 is seen to run. */
  async function skips(planted: NonNullable<WorldOptions["planted"]>, before?: (one: World) => Promise<void>): Promise<void> {
    const one = await world({ planted: { ...planted, "ALPHA-9/1": { events: limited() } }, start: false });
    await before?.(one);
    one.continues.start();
    await until(() => one.sent.length >= 1, "the message of ALPHA-9");
    await checks(one);
    expect(chatsSent(one)).toEqual(["chat 1 of ALPHA-9"]);
  }

  it("skips a chat marked as not active", async () => {
    await skips({ "ALPHA-1/1": { events: limited() } }, async (one) => {
      await (await one.chats.get("ALPHA", "ALPHA-1", 1)).setInactive();
    });
  });

  it("skips a project chat marked as not active", async () => {
    await skips({ "ALPHA/1": { events: limited() } }, async (one) => {
      await (await one.chats.getProjectChat("ALPHA", 1)).setInactive();
    });
  });

  it("skips an old chat of a restarted step", async () => {
    await skips({ "ALPHA-1/1": { events: limited() }, "ALPHA-1/2": { events: [USER, TURN_END] } });
  });

  it("skips a chat of a closed task", async () => {
    await skips({ "ALPHA-1/1": { events: limited(), status: "Done" } });
  });

  it("skips a chat that waits for a permission", async () => {
    await skips({ "ALPHA-1/1": { events: limited() } }, async (one) => {
      await (await one.chats.get("ALPHA", "ALPHA-1", 1)).append(PERMISSION);
    });
  });

  it("skips a chat whose limit has no reset time", async () => {
    await skips({ "ALPHA-1/1": { events: [USER, limit(), TURN_END] } });
  });

  it("skips a chat whose limit a message of the user cleared", async () => {
    await skips({ "ALPHA-1/1": { events: [...limited(), USER, TURN_END] } });
  });

  it.each([
    ["opens a permission request", PERMISSION],
    ["changes the reset time", limit(iso(AT + HOUR))],
  ])("skips a chat that %s between the scan and the load", async (_case, event) => {
    const one = await world({
      planted: { "ALPHA-1/1": { events: limited() }, "ALPHA-9/1": { events: limited() } },
      chats: (real) => ({
        get: async (tag, task, chat) => {
          const live = await real.get(tag, task, chat);
          if (task === "ALPHA-1") await live.append(event);
          return live;
        },
        getProjectChat: (tag, chat) => real.getProjectChat(tag, chat),
      }),
    });

    await until(() => one.sent.length >= 1, "the message of ALPHA-9");
    await checks(one);

    expect(chatsSent(one)).toEqual(["chat 1 of ALPHA-9"]);
  });
});

describe("a chat that meets a limit again", () => {
  it("does not continue again for the same or an earlier reset, and continues for a later one at its time", async () => {
    const one = await world({ planted: { "ALPHA-1/1": { events: limited() } } });
    await until(() => one.sent.length === 1, "the first message");

    await append(one, [limit(RESET), TURN_END]);
    await checks(one, 3);
    await append(one, [limit(iso(AT - HOUR)), TURN_END]);
    await checks(one, 3);
    await append(one, [limit(iso(AT + HOUR)), TURN_END]);
    await checks(one, 3);
    expect(one.sent).toHaveLength(1);

    one.clock.set(AT + HOUR + MINUTE);
    await until(() => one.sent.length === 2, "the second message");
  });
});

describe("the due times", () => {
  it("come from the feed for a limit after the start scan", async () => {
    const one = await world({ planted: { "ALPHA-1/1": { events: [USER, TURN_END] } } });
    await checks(one);

    await append(one, [USER, limit(iso(AT + 10 * MINUTE)), TURN_END]);
    await checks(one);
    expect(one.sent).toEqual([]);

    one.clock.set(AT + 11 * MINUTE);
    await until(() => one.sent.length === 1, "the message");
  });

  it("are checked right after the start scan, not one tick later", async () => {
    const one = await world({ planted: { "ALPHA-1/1": { events: limited() } }, tickMs: 60 * MINUTE });

    await until(() => one.sent.length === 1, "the message");
  });

  it("are taken at the one time that a check reads, so a time due during its scan stays", async () => {
    let scans = 0;
    const one = await world({
      planted: { "ALPHA-1/1": { events: limited() }, "ALPHA-2/1": { events: limited(iso(AT + 30 * 1000)) } },
      scan: (real, parts) => async () => {
        const stated = await real();
        scans += 1;
        if (scans === 2) parts.clock.set(AT + 2 * MINUTE);
        return stated;
      },
    });

    await until(() => one.sent.length === 2, "both messages");

    expect(chatsSent(one)).toEqual(["chat 1 of ALPHA-1", "chat 1 of ALPHA-2"]);
  });

  it("keep a time that the feed gives during a check", async () => {
    let scans = 0;
    const one = await world({
      planted: { "ALPHA-1/1": { events: [USER, TURN_END] }, "ALPHA-2/1": { events: limited() } },
      scan: (real, parts) => async () => {
        const stated = await real();
        scans += 1;
        if (scans === 2) {
          const live = await parts.chats.get("ALPHA", "ALPHA-1", 1);
          await live.append(limit(RESET));
        }
        return stated;
      },
    });

    await until(() => one.sent.length === 2, "both messages");

    expect(chatsSent(one)).toEqual(["chat 1 of ALPHA-2", "chat 1 of ALPHA-1"]);
  });

  it("drop a time more than 24 hours and 1 minute old, also while the setting is off", async () => {
    const one = await world({ planted: { "ALPHA-1/1": { events: limited() } }, enabled: () => async () => false });
    await checks(one);
    expect(one.settingReads()).toBeGreaterThan(0);

    one.clock.set(Date.parse(RESET) + 24 * HOUR + MINUTE + 1);
    await checks(one);
    const reads = one.settingReads();
    await checks(one, 3);

    expect(one.settingReads()).toBe(reads);
  });

  it("ignore a reset that is not a time", async () => {
    const one = await world();
    const event = (limit: ChatLimit): FeedEvent =>
      ({ kind: "chat", tag: "ALPHA", task: "ALPHA-1", chat: 1, step: "dev:build", state: "needs-you", limit });

    expect(() => one.continues.note(event({ resetsAt: "not a time" }))).not.toThrow();
    one.continues.note(event({}));
    one.continues.note({ kind: "config" });
    await checks(one, 3);
    expect(one.settingReads()).toBe(0);

    one.continues.note(event({ resetsAt: RESET }));
    await until(() => one.settingReads() > 0, "a read of the setting");
  });
});

describe("the failures of a check", () => {
  it("give one line for a setting that cannot be read, until a read works again", async () => {
    const enabled = (root: string) => () => readContinueAfterLimit(root);
    const one = await world({ planted: { "ALPHA-1/1": { events: limited() } }, enabled, start: false });
    await writeFile(userConfig(one.root), "continue_after_limit: on\n");
    one.continues.start();

    await checks(one, 4);
    expect(one.errors).toHaveLength(1);
    expect(one.errors[0]).toMatch(/^tasma-daemon: continue_after_limit cannot be read, so no chat continues after its usage limit: /);
    expect(one.sent).toEqual([]);

    await writeFile(userConfig(one.root), "continue_after_limit: true\n");
    await until(() => one.sent.length === 1, "the message");
    await writeFile(userConfig(one.root), "continue_after_limit: on\n");
    await append(one, [limit(iso(AT - HOUR)), TURN_END]);
    await checks(one, 4);

    expect(one.errors).toHaveLength(2);
  });

  it("give one line for a scan that fails, also the start scan, and take due times from the feed", async () => {
    const fails = { now: true };
    const one = await world({
      planted: { "ALPHA-1/1": { events: [USER, TURN_END] } },
      scan: (real) => async () => {
        if (fails.now) throw new Error("the disk is gone");
        return real();
      },
    });
    await append(one, [USER, limit(RESET), TURN_END]);

    await checks(one, 4);
    expect(one.errors).toEqual(["tasma-daemon: the chats to continue after a usage limit cannot be read: the disk is gone\n"]);

    fails.now = false;
    await until(() => one.sent.length === 1, "the message");
  });

  it.each([
    ["record", "chat.json", (path: string) => writeFile(path, "not JSON")],
    ["log", "events.jsonl", (path: string) => chmod(path, 0o000)],
  ])("keep the due times while the %s of a chat cannot be read, with one line", async (_case, file, breakFile) => {
    const one = await world({
      planted: { "ALPHA-1/1": { events: limited() }, "ALPHA-2/1": { events: limited() } },
      start: false,
    });
    const folder = chatFolder(one.root, "ALPHA", "1", 1);
    const path = join(folder, file);
    const text = await readFile(path, "utf8");
    await breakFile(path);
    one.continues.start();

    await until(() => one.sent.length === 1, "the message of ALPHA-2");
    await checks(one, 3);
    expect(chatsSent(one)).toEqual(["chat 1 of ALPHA-2"]);
    expect(one.errors).toHaveLength(1);
    expect(one.errors[0]).toMatch(
      /^tasma-daemon: the chats to continue after a usage limit cannot all be read, so the next check reads them again: /,
    );
    expect(one.errors[0]).toContain(folder);

    await chmod(path, 0o644);
    await writeFile(path, text);
    await until(() => one.sent.length === 2, "the message of ALPHA-1");
    expect(one.errors).toHaveLength(1);
  });

  it("give no line for a chat that the start scan cannot read while the setting is off", async () => {
    const setting = { on: false };
    const one = await world({
      planted: { "ALPHA-1/1": { events: limited() }, "ALPHA-2/1": { events: limited() } },
      enabled: () => async () => setting.on,
      start: false,
    });
    await writeFile(join(chatFolder(one.root, "ALPHA", "1", 1), "chat.json"), "not JSON");
    one.continues.start();

    await checks(one, 3);
    expect(one.errors).toEqual([]);

    setting.on = true;
    await until(() => one.sent.length === 1, "the message of ALPHA-2");
    expect(one.errors).toHaveLength(1);
  });

  it("give a line for a chat that cannot be loaded, and continue the others", async () => {
    const one = await world({
      planted: {
        "ALPHA-1/1": { events: limited() },
        "ALPHA/1": { events: limited() },
        "ALPHA-2/1": { events: limited() },
      },
      chats: (real) => ({
        get: async (tag, task, chat) => {
          if (task === "ALPHA-1") throw new Error("the log is locked");
          return real.get(tag, task, chat);
        },
        getProjectChat: async () => {
          throw new Error("the log is locked");
        },
      }),
    });

    await until(() => one.sent.length === 1 && one.errors.length === 2, "the message and the lines");

    expect(chatsSent(one)).toEqual(["chat 1 of ALPHA-2"]);
    expect(one.errors.toSorted()).toEqual([
      "tasma-daemon: chat 1 of ALPHA-1 does not continue after its usage limit: the log is locked\n",
      "tasma-daemon: chat 1 of project ALPHA does not continue after its usage limit: the log is locked\n",
    ]);
  });

  it("give one line for a message that fails, which is not sent again", async () => {
    const one = await world({
      planted: { "ALPHA-1/1": { events: limited() } },
      message: async () => {
        throw new Error("the daemon stops");
      },
    });

    await until(() => one.sent.length === 1, "the message");
    await checks(one, 4);

    expect(one.sent).toHaveLength(1);
    expect(one.errors).toEqual(["tasma-daemon: chat 1 of ALPHA-1 does not continue after its usage limit: the daemon stops\n"]);
  });
});

describe("close", () => {
  it("stops the checks", async () => {
    const one = await world({ planted: { "ALPHA-1/1": { events: limited(iso(AT + HOUR)) } } });
    await checks(one);

    one.continues.close();
    const reads = one.clock.reads();
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(one.clock.reads()).toBe(reads);
  });

  it.each([
    ["the scan of a check", 2, 2],
    ["the start scan", 1, 0],
  ])("during %s stops the check before it sends a message", async (_case, closingScan, reads) => {
    let scans = 0;
    const closing: { continues?: LimitContinue } = {};
    const one = await world({
      planted: { "ALPHA-1/1": { events: limited() } },
      tickMs: 60 * MINUTE,
      start: false,
      scan: (real) => async () => {
        scans += 1;
        if (scans === closingScan) closing.continues?.close();
        return real();
      },
    });
    closing.continues = one.continues;
    one.continues.start();

    await until(() => scans === closingScan, "the scan that closes");
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(one.sent).toEqual([]);
    expect(one.clock.reads()).toBe(reads);
  });

  /** The answer of a daemon that closes: the call closes the module, then fails. */
  type Closing = { close(): void; fail(): never };

  /** A scan that reads the chats at the start scan, and calls `second` at the scan of the check. */
  function atCheck(real: () => Promise<StatedChats>, second: () => Promise<StatedChats>): () => Promise<StatedChats> {
    let scans = 0;
    return async () => {
      scans += 1;
      return scans === 1 ? real() : second();
    };
  }

  it.each<[string, (closing: Closing) => WorldOptions]>([
    ["the start scan fails", (closing) => ({ scan: () => async () => closing.fail() })],
    ["the scan of a check fails", (closing) => ({ scan: (real) => atCheck(real, async () => closing.fail()) })],
    [
      "the scan of a check leaves out a project",
      (closing) => ({
        scan: (real, parts) =>
          atCheck(real, async () => {
            closing.close();
            const finding = { code: "project-unreadable", message: "this daemon is closing", path: parts.root } as const;
            return { ...(await real()), listings: [{ found: [], diagnostics: [finding] }] };
          }),
      }),
    ],
    [
      "the load of a chat fails",
      (closing) => ({ chats: () => ({ get: async () => closing.fail(), getProjectChat: async () => closing.fail() }) }),
    ],
    ["a message fails", (closing) => ({ message: async () => closing.fail() })],
  ])("writes no line when %s after close", async (_case, failing) => {
    const holder: { continues?: LimitContinue; closed: boolean } = { closed: false };
    const close = () => {
      holder.continues?.close();
      holder.closed = true;
    };
    const one = await world({
      planted: { "ALPHA-1/1": { events: limited() } },
      start: false,
      ...failing({
        close,
        fail: () => {
          close();
          throw new Error("this daemon is closing");
        },
      }),
    });
    holder.continues = one.continues;
    one.continues.start();

    await until(() => holder.closed, "the close");
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(one.errors).toEqual([]);
  });
});
