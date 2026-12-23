import { describe, expect, it } from "vitest";
// Relative: this package declares no exports, so its own name does not resolve.
import { schedule } from "../../src/commands/schedule.js";
import type { Source } from "../../src/types.js";
import { CWD, HEALTH, HINT, ok, RESOLVED, runCommand, scratchDir, scratchFile } from "../helpers.js";
import type { Ran } from "../helpers.js";

const CREATED = "POST /projects/SHOP/schedules";
const UPDATED = "PATCH /projects/SHOP/schedules/1";
const DELETED = "DELETE /projects/SHOP/schedules/1";

const ISSUED = { [CREATED]: ok({ tag: "SHOP", id: 4 }) };
const CHANGED = { [UPDATED]: ok({ tag: "SHOP", id: 1 }) };

const WITHOUT_PROMPT = ["create", "-p", "SHOP", "--name", "Weekly report", "--days", "fri", "--times", "20:00"];
const CREATE = [...WITHOUT_PROMPT, "--prompt", "Write the report."];
const EDIT = ["edit", "SHOP", "1"];

const REQUIRED = { name: "Weekly report", prompt: "Write the report.", days: ["fri"], times: ["20:00"], enabled: true };

function runSchedule(
  args: string[],
  table: Record<string, unknown> = {},
  options: { stdin?: string | Source } = {},
): Promise<Ran> {
  return runCommand(schedule, args, table, options);
}

/** The body of the write, which is the last call of an invocation. */
async function sent(
  args: string[],
  table: Record<string, unknown>,
  options: { stdin?: string } = {},
): Promise<unknown> {
  const { code, bodies } = await runSchedule(args, table, options);

  expect(code).toBe(0);

  return bodies.at(-1);
}

async function refuses(args: string[], line: string): Promise<void> {
  const { code, out, err, seen } = await runSchedule(args);

  expect(code, args.join(" ")).toBe(2);
  expect(out, args.join(" ")).toBe("");
  expect(err, args.join(" ")).toBe(`tasma: ${line}\n${HINT}`);
  expect(seen, args.join(" ")).toEqual([]);
}

/** `CREATE` without one flag and its value. */
function createWithout(flag: string): string[] {
  const index = CREATE.indexOf(flag);

  return CREATE.filter((_, position) => position !== index && position !== index + 1);
}

/** A standard input that fails the test when it is read. */
const UNREAD: Source = {
  [Symbol.asyncIterator]: () => {
    throw new Error("standard input must not be read");
  },
};

describe("schedule create", () => {
  it("sends the required fields, turned on", async () => {
    expect(await sent(CREATE, ISSUED)).toEqual(REQUIRED);
  });

  it("sends every flag as its field", async () => {
    const args = [...CREATE, "--enabled", "off", "--agent", "claude", "--option", "model=opus", "--option", "effort=high"];

    expect(await sent(args, ISSUED)).toEqual({
      ...REQUIRED,
      enabled: false,
      agent: "claude",
      options: { model: "opus", effort: "high" },
    });
  });

  it("makes one list of repeated --days and --times, split only at the commas", async () => {
    const args = [...CREATE, "--days", "mon, wed,", "--times", "09:00,18:00"];

    expect(await sent(args, ISSUED)).toMatchObject({
      days: ["fri", "mon", " wed", ""],
      times: ["20:00", "09:00", "18:00"],
    });
  });

  it("splits an option at its first =, and keeps any id", async () => {
    const body = await sent([...CREATE, "--option", "note=a=b", "--option", "__proto__=x", "--option", "empty="], ISSUED);

    expect(Object.entries((body as { options: object }).options)).toEqual([["note", "a=b"], ["__proto__", "x"], ["empty", ""]]);
  });

  it("reads the prompt from a file and from standard input", async () => {
    expect(await sent([...WITHOUT_PROMPT, "--prompt-file", scratchFile("From a file\n")], ISSUED))
      .toEqual({ ...REQUIRED, prompt: "From a file\n" });
    expect(await sent([...WITHOUT_PROMPT, "--prompt-file", "-"], ISSUED, { stdin: "From a pipe\n" }))
      .toEqual({ ...REQUIRED, prompt: "From a pipe\n" });
  });

  it("prints only the number on stdout", async () => {
    const { code, out, err, seen } = await runSchedule(CREATE, ISSUED);

    expect(code).toBe(0);
    expect(out).toBe("4\n");
    expect(err).toBe("");
    expect(seen).toEqual([HEALTH, CREATED]);
  });

  it("acts on the project that holds the working directory, with the address proven first", async () => {
    const args = CREATE.filter((token) => token !== "-p" && token !== "SHOP");
    const { code, err, seen } = await runSchedule(args, { [RESOLVED]: ok({ tag: "SHOP" }), ...ISSUED });

    expect(code).toBe(0);
    expect(err).toBe(`tasma: project SHOP, from ${CWD}\n`);
    expect(seen).toEqual([HEALTH, RESOLVED, HEALTH, CREATED]);
  });

  it("refuses with no project before it reads standard input", async () => {
    const args = [...WITHOUT_PROMPT.filter((token) => token !== "-p" && token !== "SHOP"), "--prompt-file", "-"];
    const { code, err, seen } = await runSchedule(args, { [RESOLVED]: ok(null) }, { stdin: UNREAD });

    expect(code).toBe(2);
    expect(err).toBe(`tasma: no project holds ${CWD}; state one with --project <tag>\n${HINT}`);
    expect(seen).toEqual([HEALTH, RESOLVED]);
  });

  it("refuses a missing required flag", async () => {
    await refuses(createWithout("--name"), "schedule create needs --name <name>");
    await refuses(createWithout("--prompt"), "schedule create needs --prompt <text> or --prompt-file <path>");
    await refuses(createWithout("--days"), "schedule create needs --days <days>");
    await refuses(createWithout("--times"), "schedule create needs --times <times>");
  });

  it("refuses an empty value of each flag", async () => {
    for (const flag of ["--name", "--days", "--times", "--enabled", "--agent", "--option", "--prompt"]) {
      await refuses([...CREATE, flag, ""], `${flag} needs a value`);
    }

    await refuses([...WITHOUT_PROMPT, "--prompt-file", ""], "--prompt-file needs a path");
  });

  it("refuses two prompts and a prompt file that cannot be read", async () => {
    const missing = `${scratchDir()}/missing.md`;

    await refuses([...CREATE, "--prompt-file", "-"], "--prompt and --prompt-file exclude each other");
    await refuses([...WITHOUT_PROMPT, "--prompt-file", missing], `cannot read ${missing}: ENOENT`);
  });

  it("refuses --enabled with another word", async () => {
    await refuses([...CREATE, "--enabled", "yes"], "--enabled needs on or off: yes");
  });

  it("refuses an option with no id or no =, and the same id two times", async () => {
    await refuses([...CREATE, "--option", "model"], "--option needs <id>=<value>: model");
    await refuses([...CREATE, "--option", "=opus"], "--option needs <id>=<value>: =opus");
    await refuses([...CREATE, "--option", "model=a", "--option", "model=b"], "--option states model more than one time");
  });

  it("refuses an invalid tag, an argument and --clear", async () => {
    await refuses([...CREATE, "--project", "a/b"], "not a project tag: a/b");
    await refuses([...CREATE, "SHOP"], "schedule create takes no arguments: SHOP");
    expect((await runSchedule([...CREATE, "--clear", "agent"])).code).toBe(2);
  });

  it("reports a refusal of the daemon", async () => {
    const { code, out, err } = await runSchedule(CREATE, {
      [CREATED]: { ok: false, error: { kind: "store", code: "schedule-change-invalid", message: "\"days\" is not valid" } },
    });

    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toBe("tasma: store/schedule-change-invalid: \"days\" is not valid\n");
  });

  it("refuses an answer with no number", async () => {
    const { code, out, err } = await runSchedule(CREATE, { [CREATED]: ok({ id: "4" }) });

    expect(code).toBe(3);
    expect(out).toBe("");
    expect(err).toContain("answered, but not with a schedule");
  });
});

describe("schedule edit", () => {
  it("sends only the stated fields", async () => {
    expect(await sent([...EDIT, "--name", "Report"], CHANGED)).toEqual({ name: "Report" });
    expect(await sent([...EDIT, "--enabled", "off"], CHANGED)).toEqual({ enabled: false });
    expect(await sent([...EDIT, "--days", "mon,tue"], CHANGED)).toEqual({ days: ["mon", "tue"] });
    expect(await sent([...EDIT, "--times", "10:00"], CHANGED)).toEqual({ times: ["10:00"] });
    expect(await sent([...EDIT, "--agent", "codex"], CHANGED)).toEqual({ agent: "codex" });
    expect(await sent([...EDIT, "--option", "model=opus"], CHANGED)).toEqual({ options: { model: "opus" } });
    expect(await sent([...EDIT, "--prompt", "New work."], CHANGED)).toEqual({ prompt: "New work." });
    expect(await sent([...EDIT, "--prompt-file", "-"], CHANGED, { stdin: "Piped" })).toEqual({ prompt: "Piped" });
  });

  it("sends a cleared field as null", async () => {
    expect(await sent([...EDIT, "--clear", "agent"], CHANGED)).toEqual({ agent: null });
    expect(await sent([...EDIT, "--clear", "options"], CHANGED)).toEqual({ options: null });
  });

  it("prints only the number on stdout, after it proves the address", async () => {
    const { out, err, seen } = await runSchedule([...EDIT, "--enabled", "on"], CHANGED);

    expect(out).toBe("1\n");
    expect(err).toBe("");
    expect(seen).toEqual([HEALTH, UPDATED]);
  });

  it("refuses a clear of an unknown field, or with a flag of the field", async () => {
    await refuses([...EDIT, "--clear", "name"], "not a clearable field: name");
    await refuses([...EDIT, "--clear", "agent", "--agent", "codex"], "--clear agent and --agent exclude each other");
    await refuses([...EDIT, "--clear", "options", "--option", "a=b"], "--clear options and --option exclude each other");
  });

  it("names the clear where an empty value states a field that it removes", async () => {
    await refuses([...EDIT, "--agent", ""], "--agent needs a value; --clear agent removes the field");
    await refuses([...EDIT, "--option", ""], "--option needs a value; --clear options removes the field");
  });

  it("refuses a value that a create refuses", async () => {
    await refuses([...EDIT, "--enabled", "1"], "--enabled needs on or off: 1");
    await refuses([...EDIT, "--option", "model"], "--option needs <id>=<value>: model");
    await refuses([...EDIT, "--prompt", ""], "--prompt needs a value");
    await refuses([...EDIT, "--prompt", "a", "--prompt-file", "-"], "--prompt and --prompt-file exclude each other");
    await refuses(EDIT, "schedule edit needs a change");
  });

  it("refuses a missing or invalid address", async () => {
    await refuses(["edit", "--name", "Report"], "schedule edit needs a project tag");
    await refuses(["edit", "SHOP", "--name", "Report"], "schedule edit needs a schedule number");
    await refuses(["edit", "SHOP", "one", "--name", "Report"], "not a schedule number: one");
    await refuses([...EDIT, "2", "--name", "Report"], "schedule edit takes two arguments: 2");
  });
});

describe("schedule delete", () => {
  it("removes the schedule and prints its number", async () => {
    const { code, out, err, seen } = await runSchedule(["delete", "SHOP", "1"], { [DELETED]: ok({ tag: "SHOP", id: 1 }) });

    expect(code).toBe(0);
    expect(out).toBe("1\n");
    expect(err).toBe("");
    expect(seen).toEqual([HEALTH, DELETED]);
  });

  it("refuses a missing or invalid address", async () => {
    await refuses(["delete"], "schedule delete needs a project tag");
    await refuses(["delete", "SHOP", "1", "x"], "schedule delete takes two arguments: x");
    await refuses(["delete", "SHOP", "one"], "not a schedule number: one");
  });
});
