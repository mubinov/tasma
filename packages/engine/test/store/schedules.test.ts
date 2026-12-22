import { chmod, lstat, mkdir, stat, symlink } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import {
  createSchedule,
  deleteSchedule,
  readAllSchedules,
  readSchedule,
  readSchedules,
  type ScheduleInput,
  updateSchedule,
} from "@tasma/engine";
import {
  bareRoot,
  codes,
  plant,
  PROJECT,
  projectDir,
  projectsRoot,
  read,
  schedulesPath,
  storeError,
  tempRoot,
} from "./helpers.js";

const FULL = `# The schedules of the saga.
next_schedule_id: 5
owner: the crew
schedules:
  # The first of the week.
  - id: 1
    name: Plan the voyage # the short name
    prompt: plan the voyage
    days: [ fri, mon ]
    times: [ "20:00", "08:30" ]
    enabled: true
    agent: claude
    options:
      model: opus
  # Not a schedule yet.
  - id: 3
    name: Broken
    note: finish this one
  # The night watch.
  - id: 4
    name: Watch
    prompt: check the sails
    days: [ sun ]
    times: [ "00:00" ]
    enabled: false
    color: blue # for the calendar
`;

const VOYAGE: ScheduleInput = {
  name: "Plan the voyage",
  prompt: "plan the voyage",
  days: ["fri", "mon"],
  times: ["20:00", "08:30"],
  enabled: true,
  agent: "claude",
  options: { model: "opus" },
};

const WATCH: ScheduleInput = {
  name: "Watch",
  prompt: "check the sails",
  days: ["sun"],
  times: ["00:00"],
  enabled: false,
};

/** One valid entry as a file states it, with `change` over its keys; `undefined` takes a key away. */
function entryText(change: Record<string, string | undefined> = {}): string {
  const keys: Record<string, string | undefined> = {
    id: "1",
    name: "Watch",
    prompt: "check the sails",
    days: "[sun]",
    times: '["00:00"]',
    enabled: "false",
    ...change,
  };
  const lines = Object.entries(keys).filter(([, value]) => value !== undefined);
  return `  - ${lines.map(([key, value]) => `${key}: ${value}`).join("\n    ")}\n`;
}

type Planted = { root: string; options: { project: string; root: string }; path: string };

/** A tree with one project whose `schedules.yml` holds `text`, or has no such file. */
async function planted(text?: string): Promise<Planted> {
  const root = await tempRoot();
  const path = schedulesPath(root);
  if (text !== undefined) await plant(path, text);
  return { root, options: { project: PROJECT, root }, path };
}

/** Runs a write that must be refused as `code` and leave the file as it stands. Returns the message. */
async function refusedWrite(path: string, code: string, write: () => Promise<unknown>): Promise<string> {
  const before = await read(path);
  const { ino } = await stat(path);
  const error = await storeError(write());
  expect(error.code).toBe(code);
  await expect(read(path)).resolves.toBe(before);
  expect((await stat(path)).ino).toBe(ino);
  return error.message;
}

/** Each way a file can be broken, with a part of the message that names it. */
const BROKEN: [string, string, string][] = [
  ["is not valid YAML", "schedules: []\nname: [secret\n", "not valid YAML at line"],
  ["holds an alias that resolves to nothing", "schedules: *gone\n", "not valid YAML"],
  ["holds no mapping", "- one\n", "must hold a YAML mapping"],
  ["holds schedules that are no list", "schedules: soon\n", '"schedules" must be a list'],
];

/** Each rule of an entry, broken, with a part of the message that names it. */
const BROKEN_RULES: [string, Record<string, string | undefined>, string][] = [
  ["no name", { name: undefined }, '"name" is required'],
  ["a null name", { name: "null" }, '"name" is required'],
  ["a name that is no string", { name: "7" }, '"name"'],
  ["a blank name", { name: '"  "' }, '"name"'],
  ["a name with a line feed", { name: '"a\\nb"' }, '"name"'],
  ["a name with a carriage return", { name: '"a\\rb"' }, '"name"'],
  ["no prompt", { prompt: undefined }, '"prompt" is required'],
  ["a prompt that is no string", { prompt: "true" }, '"prompt"'],
  ["a blank prompt", { prompt: '" \\n "' }, '"prompt"'],
  ["no days", { days: undefined }, '"days" is required'],
  ["days that are no list", { days: "sun" }, '"days"'],
  ["an empty list of days", { days: "[]" }, '"days"'],
  ["an unknown day", { days: "[sunday]" }, '"days"'],
  ["a repeated day", { days: "[sun, sun]" }, '"days"'],
  ["no times", { times: undefined }, '"times" is required'],
  ["times that are no list", { times: '"00:00"' }, '"times"'],
  ["an empty list of times", { times: "[]" }, '"times"'],
  ["a time that is no string", { times: "[8]" }, '"times"'],
  ["a time with one digit", { times: '["8:00"]' }, '"times"'],
  ["an hour past the day", { times: '["24:00"]' }, '"times"'],
  ["a minute past the hour", { times: '["23:60"]' }, '"times"'],
  ["a repeated time", { times: '["08:00", "08:00"]' }, '"times"'],
  ["no enabled", { enabled: undefined }, '"enabled" is required'],
  ["an enabled that is no boolean", { enabled: "yes" }, '"enabled"'],
  ["an unknown agent", { agent: "parrot" }, '"agent"'],
  ["options that are no mapping", { agent: "codex", options: "[a]" }, '"options"'],
  ["an option with no name", { agent: "codex", options: '{ "": a }' }, '"options"'],
  ["an option with an empty value", { agent: "codex", options: '{ model: "" }' }, '"options"'],
  ["an option that is no string", { agent: "codex", options: "{ effort: 3 }" }, '"options"'],
  [
    "too many options",
    { agent: "codex", options: `{ ${Array.from({ length: 17 }, (_, index) => `o${index}: a`).join(", ")} }` },
    '"options"',
  ],
  ["options with no agent", { options: "{ model: opus }" }, '"options"'],
];

describe("readSchedules", () => {
  it("gives the valid schedules in file order, and reports the rest", async () => {
    const { options, path } = await planted(FULL);

    const { schedules, diagnostics } = await readSchedules(options);

    expect(schedules).toEqual([
      { tag: PROJECT, id: 1, ...VOYAGE },
      { tag: PROJECT, id: 4, ...WATCH },
    ]);
    expect(diagnostics).toEqual([
      { code: "schedule-key-unknown", message: expect.stringContaining('"owner"') as string, path },
      { code: "schedule-invalid", message: expect.stringMatching(/schedule 3 of project SAGA.*"prompt" is required/) as string, path },
      { code: "schedule-key-unknown", message: expect.stringMatching(/"color".*schedule 4 of project SAGA/) as string, path },
    ]);
  });

  it.each([
    ["an absent file", undefined],
    ["an empty file", ""],
    ["a file of comments", "# Nothing yet.\n"],
    ["a file with no schedules", "next_schedule_id: 4\n"],
    ["null schedules", "schedules:\n"],
    ["an empty list", "schedules: []\n"],
  ])("reads %s as no schedules", async (_, text) => {
    const { options } = await planted(text);

    await expect(readSchedules(options)).resolves.toEqual({ schedules: [], diagnostics: [] });
  });

  it("reads a null key and empty options as absent", async () => {
    const { options } = await planted(`schedules:\n${entryText({ agent: "null", options: "{}" })}`);

    await expect(readSchedules(options)).resolves.toEqual({
      schedules: [{ tag: PROJECT, id: 1, ...WATCH }],
      diagnostics: [],
    });
  });

  it("accepts every day, sixteen options and a prompt of more than one line", async () => {
    const many = Array.from({ length: 16 }, (_, index) => `o${index}: a`).join(", ");
    const { options } = await planted(`schedules:\n${entryText({
      days: "[mon, tue, wed, thu, fri, sat, sun]",
      agent: "codex",
      options: `{ ${many} }`,
      prompt: '"one\\ntwo"',
    })}`);

    const { schedules, diagnostics } = await readSchedules(options);

    expect(diagnostics).toEqual([]);
    expect(schedules[0]?.prompt).toBe("one\ntwo");
    expect(schedules[0]?.days).toHaveLength(7);
  });

  it.each(BROKEN_RULES)("leaves out an entry with %s", async (_, change, rule) => {
    const { options, path } = await planted(`schedules:\n${entryText(change)}${entryText({ id: "2" })}`);

    const { schedules, diagnostics } = await readSchedules(options);

    expect(schedules.map((schedule) => schedule.id)).toEqual([2]);
    expect(diagnostics).toEqual([
      { code: "schedule-invalid", message: expect.stringContaining(rule) as string, path },
    ]);
    expect(diagnostics[0]?.message).toContain("schedule 1 of project SAGA");
  });

  it.each([
    ["no id", entryText({ id: undefined })],
    ["an id of zero", entryText({ id: "0" })],
    ["an id that is no whole number", entryText({ id: "1.5" })],
    ["an id that is text", entryText({ id: '"1"' })],
    ["an id past the safe integers", entryText({ id: "9007199254740992" })],
    ["no mapping", "  - soon\n"],
  ])("names an entry with %s by its position", async (_, text) => {
    const { options } = await planted(`schedules:\n${entryText()}${text}`);

    const { schedules, diagnostics } = await readSchedules(options);

    expect(schedules).toHaveLength(1);
    expect(codes(diagnostics)).toEqual(["schedule-invalid"]);
    expect(diagnostics[0]?.message).toContain("schedule at position 2 of project SAGA");
  });

  it("leaves out an entry that repeats an id, also the id of an invalid entry", async () => {
    const { options } = await planted(
      `schedules:\n${entryText()}${entryText({ name: "Twin" })}${entryText({ id: "2", days: "[]" })}${entryText({ id: "2" })}`,
    );

    const { schedules, diagnostics } = await readSchedules(options);

    expect(schedules).toEqual([{ tag: PROJECT, id: 1, ...WATCH }]);
    expect(diagnostics.map((diagnostic) => diagnostic.message)).toEqual([
      expect.stringContaining("an earlier entry has this id"),
      expect.stringContaining('"days"'),
      expect.stringContaining("an earlier entry has this id"),
    ]);
  });

  it.each(BROKEN)("leaves out every schedule of a file that %s", async (_, text, part) => {
    const { options, path } = await planted(text);

    const { schedules, diagnostics } = await readSchedules(options);

    expect(schedules).toEqual([]);
    expect(diagnostics).toEqual([
      { code: "schedules-unreadable", message: expect.stringContaining(part) as string, path },
    ]);
    expect(diagnostics[0]?.message).not.toContain("secret");
  });

  it("reports a file that cannot be opened, and a name that holds no file", async () => {
    const { options, path } = await planted(FULL);
    await chmod(path, 0o000);
    const unopened = await readSchedules(options);
    expect(unopened.schedules).toEqual([]);
    expect(unopened.diagnostics).toEqual([
      { code: "schedules-unreadable", message: expect.stringContaining("EACCES") as string, path },
    ]);

    const other = await planted();
    await mkdir(other.path);
    expect(codes((await readSchedules(other.options)).diagnostics)).toEqual(["schedules-unreadable"]);
  });

  it("follows a symbolic link at the file", async () => {
    const { root, options, path } = await planted();
    await plant(join(root, "elsewhere.yml"), `schedules:\n${entryText()}`);
    await symlink(join(root, "elsewhere.yml"), path);

    expect((await readSchedules(options)).schedules).toHaveLength(1);
  });

  it("refuses an unknown project", async () => {
    const root = await bareRoot();

    expect((await storeError(readSchedules({ project: PROJECT, root }))).code).toBe("project-not-found");
  });
});

describe("readAllSchedules", () => {
  it("reads every project in tag order, past the ones it cannot read", async () => {
    const root = await projectsRoot("CREW", "BOAT", "DOCK", "ANCHOR");
    await plant(schedulesPath(root, "CREW"), `schedules:\n${entryText()}`);
    await plant(schedulesPath(root, "BOAT"), "schedules: soon\n");
    await symlink(root, join(projectDir(root, "DOCK"), "tasks"));
    await plant(schedulesPath(root, "ANCHOR"), `schedules:\n${entryText()}`);

    const { schedules, diagnostics } = await readAllSchedules(root);

    expect(schedules.map((schedule) => schedule.tag)).toEqual(["ANCHOR", "CREW"]);
    expect(diagnostics).toEqual([
      { code: "schedules-unreadable", message: expect.stringContaining("BOAT") as string, path: schedulesPath(root, "BOAT") },
      {
        code: "schedules-unreadable",
        message: expect.stringContaining("DOCK") as string,
        path: join(projectDir(root, "DOCK"), "tasks"),
      },
    ]);
  });

  it("reports a project directory it cannot look into", async () => {
    const root = await projectsRoot("BOAT", "CREW");
    await plant(schedulesPath(root, "CREW"), `schedules:\n${entryText()}`);
    await chmod(projectDir(root, "BOAT"), 0o000);
    onTestFinished(() => chmod(projectDir(root, "BOAT"), 0o700));

    const { schedules, diagnostics } = await readAllSchedules(root);

    expect(schedules).toHaveLength(1);
    expect(codes(diagnostics)).toEqual(["schedules-unreadable"]);
  });

  it("reads a tree with no projects as no schedules", async () => {
    await expect(readAllSchedules(await bareRoot())).resolves.toEqual({ schedules: [], diagnostics: [] });
  });
});

describe("readSchedule", () => {
  it("gives one schedule with the findings of its own entry alone", async () => {
    const { options, path } = await planted(FULL);

    await expect(readSchedule(options, 1)).resolves.toEqual({
      schedule: { tag: PROJECT, id: 1, ...VOYAGE },
      diagnostics: [],
    });
    await expect(readSchedule(options, 4)).resolves.toEqual({
      schedule: { tag: PROJECT, id: 4, ...WATCH },
      diagnostics: [{ code: "schedule-key-unknown", message: expect.stringContaining('"color"') as string, path }],
    });
  });

  it("refuses an id no entry has, and an invalid entry with its broken rule", async () => {
    const { options, path } = await planted(FULL);

    const unknown = await storeError(readSchedule(options, 2));
    expect(unknown).toMatchObject({ code: "schedule-not-found", path });
    const invalid = await storeError(readSchedule(options, 3));
    expect(invalid).toMatchObject({ code: "schedule-invalid", path });
    expect(invalid.message).toContain('"prompt" is required');
  });

  it.each(BROKEN)("refuses a file that %s", async (_, text, part) => {
    const { options } = await planted(text);

    const error = await storeError(readSchedule(options, 1));

    expect(error.code).toBe("schedule-invalid");
    expect(error.message).toContain(part);
  });
});

describe("createSchedule", () => {
  it("writes the first schedule of a project", async () => {
    const { options, path } = await planted();

    await expect(createSchedule(options, VOYAGE)).resolves.toEqual({
      schedule: { tag: PROJECT, id: 1, ...VOYAGE },
      diagnostics: [],
    });

    await expect(read(path)).resolves.toBe(`next_schedule_id: 2
schedules:
  - id: 1
    name: Plan the voyage
    prompt: plan the voyage
    days:
      - fri
      - mon
    times:
      - 20:00
      - 08:30
    enabled: true
    agent: claude
    options:
      model: opus
`);
    expect((await stat(path)).mode & 0o777).toBe(0o600);
  });

  it.each([
    ["an empty file", ""],
    ["a file of comments", "# Nothing yet.\n"],
    ["null schedules", "# Nothing yet.\nschedules:\n"],
    ["an empty flow list", "# Nothing yet.\nschedules: []\n"],
    ["an empty flow mapping", "{}\n"],
    ["a flow mapping", "{ owner: the crew, schedules: [] }\n"],
  ])("writes the list in block style into %s", async (_, text) => {
    const { options, path } = await planted(text);

    await createSchedule(options, WATCH);

    const stored = await read(path);
    expect(stored).toContain("schedules:\n  - id: 1\n    name: Watch\n");
    if (text.startsWith("#")) expect(stored).toContain("# Nothing yet.");
    expect((await readSchedules(options)).schedules).toEqual([{ tag: PROJECT, id: 1, ...WATCH }]);
  });

  it("adds an entry at the end and leaves everything else as it stands", async () => {
    const { options, path } = await planted(FULL);

    const { schedule } = await createSchedule(options, WATCH);

    expect(schedule.id).toBe(5);
    await expect(read(path)).resolves.toBe(`${FULL.replace("next_schedule_id: 5", "next_schedule_id: 6")}  - id: 5
    name: Watch
    prompt: check the sails
    days:
      - sun
    times:
      - 00:00
    enabled: false
`);
  });

  it.each([
    ["the counter", `next_schedule_id: 9\nschedules:\n${entryText()}`, 9],
    ["the highest entry when the counter is lower", `next_schedule_id: 2\nschedules:\n${entryText({ id: "6" })}`, 7],
    ["the highest entry when there is no counter", `schedules:\n${entryText({ id: "6" })}${entryText()}`, 7],
    ["an invalid entry", `schedules:\n${entryText({ id: "8", days: "[]" })}`, 9],
    ["the highest entry past one with no id", `schedules:\n${entryText({ id: "3" })}${entryText({ id: undefined })}`, 4],
    ["one, when the counter is no id", "next_schedule_id: soon\n", 1],
  ])("takes the id from %s", async (_, text, id) => {
    const { options, path } = await planted(text);

    expect((await createSchedule(options, WATCH)).schedule.id).toBe(id);
    await expect(read(path)).resolves.toContain(`next_schedule_id: ${id + 1}\n`);
  });

  it.each([
    ["the counter", "next_schedule_id: 9007199254740991\n"],
    ["an entry", `schedules:\n${entryText({ id: "9007199254740991" })}`],
  ])("refuses an id past the safe integers, from %s", async (_, text) => {
    const { options, path } = await planted(text);

    await refusedWrite(path, "schedule-invalid", () => createSchedule(options, WATCH));
  });

  it.each([
    ["no name", { ...WATCH, name: undefined }, '"name" is required'],
    ["a repeated day", { ...WATCH, days: ["sun", "sun"] }, '"days"'],
    ["options with no agent", { ...WATCH, options: { model: "opus" } }, '"options"'],
    ["an unknown key", { ...WATCH, color: "blue" }, '"color"'],
    ["an id", { ...WATCH, id: 4 }, '"id"'],
    ["no mapping", ["Watch"], "mapping"],
  ])("refuses an input with %s, before it opens the file", async (_, input, part) => {
    const { options, path } = await planted("schedules: soon\n");

    const create = () => createSchedule(options, input as unknown as ScheduleInput);
    expect(await refusedWrite(path, "schedule-change-invalid", create)).toContain(part);
    const update = () => updateSchedule(options, 1, input as unknown as ScheduleInput);
    expect(await refusedWrite(path, "schedule-change-invalid", update)).toContain(part);
  });

  it("stores no key for a null agent and empty options", async () => {
    const { options, path } = await planted();

    const input = { ...WATCH, agent: null, options: {} } as unknown as ScheduleInput;
    expect((await createSchedule(options, input)).schedule).toEqual({ tag: PROJECT, id: 1, ...WATCH });
    await expect(read(path)).resolves.not.toMatch(/agent|options/);
  });

  it.each([
    "first line\n\n  second line\n",
    "ends with spaces  \n\n",
    "a\r\nb\tc",
    "true",
    "null",
    "0x1f",
    "2026-01-01",
    "# no comment",
    "- no list",
    "*alias",
    "key: value",
    "'\"",
    "~",
    `long ${"word ".repeat(60)}end`,
  ])("stores the text %j unchanged", async (text) => {
    const { options } = await planted();

    await createSchedule(options, { ...WATCH, prompt: text, agent: "codex", options: { model: text } });
    await createSchedule(options, WATCH);
    await updateSchedule(options, 2, { ...WATCH, prompt: text });

    expect((await readSchedule(options, 1)).schedule).toMatchObject({ prompt: text, options: { model: text } });
    expect((await readSchedule(options, 2)).schedule.prompt).toBe(text);
  });
});

describe("updateSchedule", () => {
  it("writes only the keys that change", async () => {
    const { options, path } = await planted(FULL);

    await expect(updateSchedule(options, 1, { ...VOYAGE, name: "Plan the trip", times: ["21:00"] })).resolves.toEqual({
      schedule: { tag: PROJECT, id: 1, ...VOYAGE, name: "Plan the trip", times: ["21:00"] },
      diagnostics: [],
    });

    await expect(read(path)).resolves.toBe(
      FULL.replace("name: Plan the voyage #", "name: Plan the trip #").replace('[ "20:00", "08:30" ]', "[ 21:00 ]"),
    );
  });

  it("removes the agent and the options, and adds them", async () => {
    const { options, path } = await planted(FULL);
    const bare: ScheduleInput = { ...VOYAGE, agent: undefined, options: undefined };

    await updateSchedule(options, 1, bare);
    await expect(read(path)).resolves.toBe(FULL.replace("    agent: claude\n    options:\n      model: opus\n", ""));

    await updateSchedule(options, 1, VOYAGE);
    expect((await readSchedule(options, 1)).schedule).toEqual({ tag: PROJECT, id: 1, ...VOYAGE });
  });

  it("keeps the unknown keys of the entry and reports them", async () => {
    const { options, path } = await planted(FULL);

    const { diagnostics } = await updateSchedule(options, 4, { ...WATCH, enabled: true });

    expect(codes(diagnostics)).toEqual(["schedule-key-unknown"]);
    await expect(read(path)).resolves.toBe(FULL.replace("enabled: false", "enabled: true"));
  });

  it("writes nothing when nothing changes", async () => {
    const { options, path } = await planted(FULL);
    const { ino } = await lstat(path);

    expect((await updateSchedule(options, 1, VOYAGE)).schedule).toEqual({ tag: PROJECT, id: 1, ...VOYAGE });

    expect((await lstat(path)).ino).toBe(ino);
    await expect(read(path)).resolves.toBe(FULL);
  });

  it("refuses an unknown id and an invalid entry", async () => {
    const { options, path } = await planted(FULL);

    await refusedWrite(path, "schedule-not-found", () => updateSchedule(options, 2, WATCH));
    const message = await refusedWrite(path, "schedule-invalid", () => updateSchedule(options, 3, WATCH));
    expect(message).toContain('"prompt" is required');
  });
});

describe("deleteSchedule", () => {
  it("removes a valid entry and keeps the comment above the first one", async () => {
    const { options, path } = await planted(FULL);

    await expect(deleteSchedule(options, 1)).resolves.toBeUndefined();

    const start = FULL.indexOf("  - id: 1\n");
    const end = FULL.indexOf("  # Not a schedule yet.");
    await expect(read(path)).resolves.toBe(FULL.slice(0, start) + FULL.slice(end));
  });

  it("removes an invalid entry that has an id", async () => {
    const { options, path } = await planted(FULL);

    await deleteSchedule(options, 3);

    const start = FULL.indexOf("  # Not a schedule yet.");
    const end = FULL.indexOf("  # The night watch.");
    await expect(read(path)).resolves.toBe(FULL.slice(0, start) + FULL.slice(end));
  });

  it("removes the first of two entries with one id", async () => {
    const { options } = await planted(`schedules:\n${entryText()}${entryText({ name: "Twin" })}`);

    await deleteSchedule(options, 1);

    expect((await readSchedule(options, 1)).schedule.name).toBe("Twin");
  });

  it("refuses an unknown id", async () => {
    const { options, path } = await planted(FULL);

    await refusedWrite(path, "schedule-not-found", () => deleteSchedule(options, 2));
    const absent = await planted();
    expect((await storeError(deleteSchedule(absent.options, 1))).code).toBe("schedule-not-found");
  });

  it("does not let an id come back, also one added by hand", async () => {
    const { options, path } = await planted();
    await createSchedule(options, WATCH);
    await deleteSchedule(options, 1);
    expect((await createSchedule(options, WATCH)).schedule.id).toBe(2);

    await plant(path, `schedules:\n${entryText({ id: "7" })}`);
    await deleteSchedule(options, 7);
    await expect(read(path)).resolves.toContain("next_schedule_id: 8\n");
    expect((await createSchedule(options, WATCH)).schedule.id).toBe(8);
  });

  it("refuses the delete whose next id is past the safe integers", async () => {
    const { options, path } = await planted(`schedules:\n${entryText({ id: "9007199254740991" })}`);

    await refusedWrite(path, "schedule-invalid", () => deleteSchedule(options, 9007199254740991));
  });
});

describe("a file no write can use", () => {
  it.each([
    ...BROKEN.map(([name, text]): [string, string] => [name, text]),
    ["holds schedules that are an alias", `held: &held\n${entryText()}schedules: *held\n`],
    ["holds an alias to null as its schedules", "held: &held null\nschedules: *held\n"],
  ])("refuses a create, an update and a delete when it %s", async (_, text) => {
    const { options, path } = await planted(text);

    await refusedWrite(path, "schedule-invalid", () => createSchedule(options, WATCH));
    if (text.includes("null")) return;
    await refusedWrite(path, "schedule-invalid", () => updateSchedule(options, 1, { ...WATCH, enabled: true }));
    await refusedWrite(path, "schedule-invalid", () => deleteSchedule(options, 1));
  });

  it("refuses to change or remove a value an alias reads", async () => {
    const { options, path } = await planted(
      `schedules:\n${entryText({ days: "&days [sun]" })}${entryText({ id: "2", days: "*days" })}`,
    );

    await refusedWrite(path, "schedule-invalid", () => updateSchedule(options, 1, { ...WATCH, days: ["mon"] }));
    await refusedWrite(path, "schedule-invalid", () => deleteSchedule(options, 1));

    await updateSchedule(options, 2, { ...WATCH, days: ["mon"] });
    expect((await readSchedules(options)).schedules.map((schedule) => schedule.days)).toEqual([["sun"], ["mon"]]);
  });

  it.each([
    ["is an alias", `held: &held\n    ${entryText().slice(4)}schedules:\n  - *held\n`],
    ["has a merge key", `%YAML 1.1\n---\nheld: &held { color: blue }\nschedules:\n${entryText({ "<<": "*held" })}`],
    ["has a key written as an alias", `held: &held color\nschedules:\n${entryText({ "*held ": "blue" })}`],
  ])("refuses to change an entry that %s", async (_, text) => {
    const { options, path } = await planted(text);
    expect((await readSchedules(options)).schedules).toHaveLength(1);

    await refusedWrite(path, "schedule-invalid", () => updateSchedule(options, 1, { ...WATCH, enabled: true }));
  });

  it("refuses a file it has no permission to read", async () => {
    const { options, path } = await planted(FULL);
    await chmod(path, 0o000);

    for (const call of [
      () => readSchedule(options, 1),
      () => createSchedule(options, WATCH),
      () => updateSchedule(options, 1, WATCH),
      () => deleteSchedule(options, 1),
    ]) {
      expect(await storeError(call())).toMatchObject({ code: "schedule-invalid", path });
    }

    await chmod(path, 0o600);
    await expect(read(path)).resolves.toBe(FULL);
  });

  it("refuses a symbolic link at the file, and leaves the link and its target", async () => {
    const { root, options, path } = await planted();
    const target = join(root, "elsewhere.yml");
    await plant(target, FULL);
    await symlink(target, path);

    expect((await storeError(createSchedule(options, WATCH))).code).toBe("schedule-invalid");
    expect((await storeError(updateSchedule(options, 1, WATCH))).code).toBe("schedule-invalid");
    expect((await storeError(deleteSchedule(options, 1))).code).toBe("schedule-invalid");

    expect((await lstat(path)).isSymbolicLink()).toBe(true);
    await expect(read(target)).resolves.toBe(FULL);
  });

  it("refuses an unknown project", async () => {
    const options = { project: PROJECT, root: await bareRoot() };

    expect((await storeError(createSchedule(options, WATCH))).code).toBe("project-not-found");
    expect((await storeError(updateSchedule(options, 1, WATCH))).code).toBe("project-not-found");
    expect((await storeError(deleteSchedule(options, 1))).code).toBe("project-not-found");
  });
});

describe("a file the YAML parser warns about", () => {
  it.each([
    ["an unknown tag", "note: !crew secret\n"],
    ["a list as a key", "? [secret]\n: note\n"],
  ])("sends no text of a file with %s to the process warnings", async (_, extra) => {
    const { options } = await planted(`${extra}schedules:\n${entryText()}`);
    const warned = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    onTestFinished(() => warned.mockRestore());

    expect((await readSchedules(options)).schedules).toHaveLength(1);
    expect(warned).not.toHaveBeenCalled();
    await createSchedule(options, WATCH);
    await updateSchedule(options, 1, { ...WATCH, enabled: true });
    await deleteSchedule(options, 2);
    expect(warned).not.toHaveBeenCalled();
  });
});

describe("a file whose aliases multiply", () => {
  it("is changed in the time its text takes, not the time its expanded values take", async () => {
    const levels = Array.from({ length: 15 }, (_, level) => {
      const aliases = Array.from({ length: 10 }, () => `*a${level}`).join(", ");
      return `a${level + 1}: &a${level + 1} [ ${aliases} ]\n`;
    });
    const nested = `a0: &a0 []\n${levels.join("")}`;
    const { options, path } = await planted(`${nested}schedules:\n${entryText()}`);

    await createSchedule(options, WATCH);
    await updateSchedule(options, 1, { ...WATCH, enabled: true });
    await deleteSchedule(options, 2);

    expect((await readSchedules(options)).schedules).toEqual([{ tag: PROJECT, id: 1, ...WATCH, enabled: true }]);
    expect(await read(path)).toContain(nested);
  });
});
