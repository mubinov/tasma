import { describe, expect, it, vi } from "vitest";
// Relative: this package declares no exports, so its own name does not resolve.
import { schedule } from "../../src/commands/schedule.js";
import { CWD, HINT, ok, RESOLVED, runCommand } from "../helpers.js";
import type { Ran } from "../helpers.js";

const LISTED = "GET /projects/SHOP/schedules";
const LISTED_ALL = "GET /schedules";
const READ = "GET /projects/SHOP/schedules/1";

const NEXT = "2026-12-23T07:00:00.000Z";
const LAST = "2026-12-21T16:00:00.000Z";

/** The form of a printed time: local, with its offset. */
const LOCAL_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/;

const REQUIRED = {
  tag: "SHOP",
  id: 1,
  name: "Sort new issues",
  prompt: "Read the new issues and add labels.",
  days: ["mon", "wed", "fri"],
  times: ["09:00", "18:00"],
  enabled: true,
};

const FULL = {
  ...REQUIRED,
  agent: "claude",
  options: { model: "opus", effort: "high" },
  next: NEXT,
  last: { at: LAST, result: { kind: "started", chat: 31 } },
};

const OFF = { ...REQUIRED, id: 2, name: "Clean old branches", days: ["sat"], times: ["10:00"], enabled: false };

function runSchedule(args: string[], table: Record<string, unknown> = {}): Promise<Ran> {
  return runCommand(schedule, args, table);
}

/** The columns of each printed row. */
function columns(out: string): string[][] {
  return out.trimEnd().split("\n").map((line) => line.split(/ {2,}/));
}

/** The view of a schedule: its rows by key, and the prompt after them. */
async function viewed(answer: unknown): Promise<{ rows: Record<string, string[] | undefined>; prompt: string }> {
  const { code, out } = await runSchedule(["view", "SHOP", "1"], { [READ]: ok(answer) });
  const end = out.indexOf("\n\n");

  expect(code).toBe(0);

  return {
    rows: Object.fromEntries(columns(out.slice(0, end)).map(([key = "", ...cells]) => [key, cells])),
    prompt: out.slice(end + 2),
  };
}

async function refuses(args: string[], line: string): Promise<void> {
  const { code, out, err, seen } = await runSchedule(args);

  expect(code, args.join(" ")).toBe(2);
  expect(out, args.join(" ")).toBe("");
  expect(err, args.join(" ")).toBe(`tasma: ${line}\n${HINT}`);
  expect(seen, args.join(" ")).toEqual([]);
}

/** The result column of a schedule whose last run is `last`. */
async function listedResult(last: unknown): Promise<string | undefined> {
  const { out } = await runSchedule(["list", "-p", "SHOP"], { [LISTED]: ok([{ ...FULL, last }]) });

  return columns(out)[0]?.[7];
}

describe("schedule list", () => {
  it("prints a row for each schedule, in the order of the daemon", async () => {
    const { code, out, err } = await runSchedule(["list", "-p", "SHOP"], { [LISTED]: ok([FULL, OFF]) });
    const [first, second] = columns(out);

    expect(code).toBe(0);
    expect(err).toBe("");
    expect(first).toEqual([
      "SHOP", "1", "on", "mon,wed,fri", "09:00,18:00",
      expect.stringMatching(LOCAL_TIME), expect.stringMatching(LOCAL_TIME), "started chat 31", "Sort new issues",
    ]);
    expect(second).toEqual(["SHOP", "2", "off", "sat", "10:00", "-", "-", "-", "Clean old branches"]);
  });

  it("prints a time as the same instant in the local zone", async () => {
    const { out } = await runSchedule(["list", "-p", "SHOP"], { [LISTED]: ok([FULL]) });
    const [next = "", last = ""] = columns(out)[0]?.slice(5, 7) ?? [];

    expect(new Date(next).toISOString()).toBe(NEXT);
    expect(new Date(last).toISOString()).toBe(LAST);
    expect(Number(next.slice(11, 13))).toBe(new Date(NEXT).getHours());
  });

  it("writes the offset of the zone on either side of UTC", async () => {
    const offset = vi.spyOn(Date.prototype, "getTimezoneOffset");

    try {
      for (const [minutes, text] of [[210, "-03:30"], [0, "+00:00"], [-345, "+05:45"]] as const) {
        offset.mockReturnValue(minutes);

        const { out } = await runSchedule(["list", "-p", "SHOP"], { [LISTED]: ok([FULL]) });

        expect(columns(out)[0]?.[5]?.slice(19)).toBe(text);
      }
    } finally {
      offset.mockRestore();
    }
  });

  it("prints a value that is not a time as it came", async () => {
    const { out } = await runSchedule(["list", "-p", "SHOP"], {
      [LISTED]: ok([{ ...FULL, next: "soon", last: { at: 7 } }]),
    });

    expect(columns(out)[0]?.slice(5, 8)).toEqual(["soon", "7", "starting"]);
  });

  it("acts on the project that holds the working directory", async () => {
    const { code, err, seen } = await runSchedule(["list"], { [RESOLVED]: ok({ tag: "SHOP" }), [LISTED]: ok([]) });

    expect(code).toBe(0);
    expect(err).toBe(`tasma: project SHOP, from ${CWD}\n`);
    expect(seen).toEqual([RESOLVED, LISTED]);
  });

  it("refuses a directory that no project holds", async () => {
    const { code, seen } = await runSchedule(["list"], { [RESOLVED]: ok(null) });

    expect(code).toBe(2);
    expect(seen).toEqual([RESOLVED]);
  });

  it("lists every project with --all, and searches for no project", async () => {
    const other = { ...OFF, tag: "BLOG", id: 1 };
    const { code, out, err, seen } = await runSchedule(["list", "--all"], { [LISTED_ALL]: ok([other, FULL]) });

    expect(code).toBe(0);
    expect(err).toBe("");
    expect(seen).toEqual([LISTED_ALL]);
    expect(columns(out).map(([tag]) => tag)).toEqual(["BLOG", "SHOP"]);
  });

  it("refuses --all with --project, an empty one included", async () => {
    await refuses(["list", "--all", "--project", "SHOP"], "--all and --project exclude each other");
    await refuses(["list", "--all", "--project", ""], "--all and --project exclude each other");
  });

  it("refuses an invalid tag, an argument and an unknown flag", async () => {
    await refuses(["list", "-p", "a/b"], "not a project tag: a/b");
    await refuses(["list", "SHOP"], "schedule list takes no arguments: SHOP");
    expect((await runSchedule(["list", "--unknown"])).code).toBe(2);
  });

  it("prints nothing where there is no schedule", async () => {
    const { code, out } = await runSchedule(["list", "-p", "SHOP"], { [LISTED]: ok([]) });

    expect(code).toBe(0);
    expect(out).toBe("");
  });

  it("names each result of the last run, without its reason", async () => {
    expect(await listedResult({ at: LAST })).toBe("starting");
    expect(await listedResult({ at: LAST, result: { kind: "started", chat: 31 } })).toBe("started chat 31");
    expect(await listedResult({ at: LAST, result: { kind: "skipped", reason: "busy" } })).toBe("skipped");
    expect(await listedResult({ at: LAST, result: { kind: "failed", reason: "no agent" } })).toBe("failed");
    expect(await listedResult({ at: LAST, result: { kind: "postponed", reason: "later" } })).toBe("postponed");
  });

  it("prints values of another shape through a cell", async () => {
    const { code, out } = await runSchedule(["list", "-p", "SHOP"], {
      [LISTED]: ok([null, { ...OFF, days: "sat", times: [], enabled: "maybe", name: "a\nb" }]),
    });

    expect(code).toBe(0);
    expect(columns(out)).toEqual([
      ["-", "-", "-", "-", "-", "-", "-", "-", "-"],
      ["SHOP", "2", "maybe", "sat", "-", "-", "-", "-", "a\\u000ab"],
    ]);
  });

  it("prints a diagnostic on stderr", async () => {
    const note = { code: "schedules-unreadable", message: "the file cannot be read", path: "/srv/schedules.yml" };
    const { code, out, err } = await runSchedule(["list", "--all"], { [LISTED_ALL]: ok([], [note]) });

    expect(code).toBe(0);
    expect(out).toBe("");
    expect(err).toBe("tasma: note: schedules-unreadable: the file cannot be read (/srv/schedules.yml)\n");
  });

  it("refuses an answer that is not an array", async () => {
    const { code, out, err } = await runSchedule(["list", "-p", "SHOP"], { [LISTED]: ok({ schedules: [] }) });

    expect(code).toBe(3);
    expect(out).toBe("");
    expect(err).toContain("answered, but not with a schedule listing");
  });

  it("prints its usage", async () => {
    const { code, out } = await runSchedule(["list", "--help"]);

    expect(code).toBe(0);
    expect(out).toContain("Usage: tasma schedule list");
  });
});

describe("schedule view", () => {
  it("prints every field, an empty line and the prompt", async () => {
    const { code, out } = await runSchedule(["view", "SHOP", "1"], { [READ]: ok(FULL) });

    expect(code).toBe(0);
    expect(out.replaceAll(/\d{4}-\d{2}-\d{2}T\S+/g, "<time>")).toBe([
      "project  SHOP",
      "id       1",
      "name     Sort new issues",
      "enabled  on",
      "days     mon,wed,fri",
      "times    09:00,18:00",
      "agent    claude",
      "options  model=opus",
      "         effort=high",
      "next     <time>",
      "last     <time>  started chat 31",
      "",
      "Read the new issues and add labels.",
      "",
    ].join("\n"));
  });

  it("marks each field that has no value", async () => {
    const { rows } = await viewed({ ...REQUIRED, enabled: false });

    expect(rows).toMatchObject({ enabled: ["off"], agent: ["-"], options: ["-"], next: ["-"], last: ["-"] });
  });

  it("prints the reason of a skip and of a failure", async () => {
    const lastOf = async (result: unknown) => (await viewed({ ...FULL, last: { at: LAST, result } })).rows.last?.[1];

    expect(await lastOf({ kind: "skipped", reason: "chat 31 was still working" }))
      .toBe("skipped: chat 31 was still working");
    expect(await lastOf({ kind: "failed", reason: "no agent" })).toBe("failed: no agent");
    expect(await lastOf({ kind: "postponed", reason: "later" })).toBe("postponed");
    expect(await lastOf(undefined)).toBe("starting");
  });

  it("prints a prompt with more than one line as it is stored", async () => {
    expect((await viewed({ ...FULL, prompt: "First.\n\nSecond.\n" })).prompt).toBe("First.\n\nSecond.\n");
  });

  it("refuses a missing or invalid address", async () => {
    await refuses(["view"], "schedule view needs a project tag");
    await refuses(["view", "a/b", "1"], "not a project tag: a/b");
    await refuses(["view", "SHOP"], "schedule view needs a schedule number");
    await refuses(["view", "SHOP", "1.5"], "not a schedule number: 1.5");
    await refuses(["view", "SHOP", "99999999999999999999"], "not a schedule number: 99999999999999999999");
    await refuses(["view", "SHOP", "1", "2"], "schedule view takes two arguments: 2");
  });

  it("reports a schedule that does not exist", async () => {
    const { code, out, err } = await runSchedule(["view", "SHOP", "1"], {
      [READ]: { ok: false, error: { kind: "store", code: "schedule-not-found", message: "project SHOP has no schedule 1" } },
    });

    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toBe("tasma: store/schedule-not-found: project SHOP has no schedule 1\n");
  });

  it("refuses an answer with no number or no prompt", async () => {
    for (const answer of [null, { ...FULL, id: "1" }, { ...FULL, prompt: undefined }]) {
      const { code, out, err } = await runSchedule(["view", "SHOP", "1"], { [READ]: ok(answer) });

      expect(code).toBe(3);
      expect(out).toBe("");
      expect(err).toContain("answered, but not with a schedule");
    }
  });
});
