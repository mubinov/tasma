// The three write verbs of the `schedule` noun.
//
// Whether a day, a time, an agent or an option is acceptable is the daemon's to
// say, so each value is sent as it was typed.

import { parseArgs } from "node:util";
import type { ScheduleChange, ScheduleInput } from "@tasma/protocol";
import { attempt, refuseAnswer } from "../failure.js";
import { fieldsOf } from "../output.js";
import { reportUsage, wireText } from "../shell.js";
import type { Command, Io, Options, Target } from "../types.js";
import { readText, refuseText } from "./body.js";
import type { TextFlags } from "./body.js";
import { applyClears, flagsGiven, readSwitch, refuseClears, refuseEmpty, refuseNoChange } from "./change.js";
import type { Fields } from "./change.js";
import { actingProject } from "./project-tag.js";
import { readScheduleAddress } from "./task-id.js";
import { HELP_OPTION, readVerb, usageBlock } from "./verb.js";

const FIELD_OPTIONS = {
  "name": { type: "string" },
  "prompt": { type: "string" },
  "prompt-file": { type: "string" },
  "days": { type: "string", multiple: true },
  "times": { type: "string", multiple: true },
  "enabled": { type: "string" },
  "agent": { type: "string" },
  "option": { type: "string", multiple: true },
} as const satisfies Options;

const CREATE_OPTIONS = {
  project: { type: "string", short: "p" },
  ...FIELD_OPTIONS,
  ...HELP_OPTION,
} as const satisfies Options;

const EDIT_OPTIONS = {
  ...FIELD_OPTIONS,
  clear: { type: "string", multiple: true },
  ...HELP_OPTION,
} as const satisfies Options;

const DELETE_OPTIONS = { ...HELP_OPTION } as const satisfies Options;

/** The help rows that a create and an edit share. */
const FIELD_HELP = [
  "      --name <name>          The name, one line",
  "      --prompt <text>        The message each run sends to the agent, inline",
  "      --prompt-file <path>   The same message, read from a file; - reads standard input",
  "      --days <days>          The days of the week, for example mon,wed,fri",
  "      --times <times>        The times of each day, for example 09:00,18:00",
];

const CREATE_HELP = [
  "Usage: tasma schedule create --name <name> (--prompt <text> | --prompt-file <path>) --days <days> --times <times> [options]",
  "",
  "  -p, --project <tag>        Which project the schedule joins; the project holding the working directory otherwise",
  ...FIELD_HELP,
  "      --enabled <on|off>     Whether the schedule runs; on otherwise",
  "      --agent <agent>        The agent of each run: claude or codex",
  "      --option <id>=<value>  An option of the agent; repeat it for every option",
  "  -h, --help                 Print this help",
];

const EDIT_HELP = [
  "Usage: tasma schedule edit <tag> <n> [options]",
  "",
  ...FIELD_HELP,
  "      --enabled <on|off>     Whether the schedule runs",
  "      --agent <agent>        The agent of each run: claude or codex; a new agent removes the stored options",
  "      --option <id>=<value>  An option of the agent; repeat it for every option; the options replace the stored ones",
  "      --clear <field>        Remove a field: agent, which removes the options too, or options",
  "  -h, --help                 Print this help",
];

const DELETE_HELP = usageBlock("schedule delete <tag> <n>");

/** The prompt is not among the flags: `refuseText` holds its rules. */
const FIELDS: Fields = {
  flags: ["name", "days", "times", "enabled", "agent", "option"],
  keys: { option: "options" },
  clearable: ["agent", "options"],
};

/** What the field flags parsed to, which both writes read the same way. */
type FieldValues = {
  "name"?: string;
  "prompt"?: string;
  "prompt-file"?: string;
  "days"?: string[];
  "times"?: string[];
  "enabled"?: string;
  "agent"?: string;
  "option"?: string[];
};

function promptFlags(values: FieldValues): TextFlags {
  return { inline: values.prompt, path: values["prompt-file"] };
}

/** The first flag a create needs and was not given, as its usage names it. */
function missingFlag(values: FieldValues): string | undefined {
  if (values.name === undefined) return "--name <name>";
  if (values.prompt === undefined && values["prompt-file"] === undefined) return "--prompt <text> or --prompt-file <path>";
  if (values.days === undefined) return "--days <days>";

  return values.times === undefined ? "--times <times>" : undefined;
}

/** The values of a repeated flag as one list. */
function commaValues(values: string[]): string[] {
  return values.flatMap((value) => value.split(","));
}

/** The options the `--option` flags state, or the code the fault in one reported with. */
function readOptions(io: Io, stated: string[]): Record<string, string> | number {
  const options = new Map<string, string>();

  for (const text of stated) {
    const split = text.indexOf("=");

    if (split <= 0) return reportUsage(io, `--option needs <id>=<value>: ${text}`);

    const id = text.slice(0, split);

    if (options.has(id)) return reportUsage(io, `--option states ${id} more than one time`);

    options.set(id, text.slice(split + 1));
  }

  return Object.fromEntries(options);
}

/**
 * The change the field flags state, one key for each field typed, or the code
 * the fault in one reported with. The prompt is not in it: its file is read
 * later.
 */
function fieldsFrom(io: Io, values: FieldValues): ScheduleChange | number {
  const change: Record<string, unknown> = {};

  if (values.name !== undefined) change.name = values.name;
  if (values.days !== undefined) change.days = commaValues(values.days);
  if (values.times !== undefined) change.times = commaValues(values.times);

  if (values.enabled !== undefined) {
    const enabled = readSwitch(io, "enabled", values.enabled);

    if (typeof enabled === "number") return enabled;

    change.enabled = enabled;
  }

  if (values.agent !== undefined) change.agent = values.agent;

  if (values.option !== undefined) {
    const options = readOptions(io, values.option);

    if (typeof options === "number") return options;

    change.options = options;
  }

  return change;
}

/** How every write reports what it did: the number of the schedule, and nothing else on stdout. */
function receiptPrinter(io: Io): (data: unknown, url: string) => number {
  return (data, url) => {
    const { id } = fieldsOf(data);

    if (typeof id !== "number") return refuseAnswer(io, url, "a schedule");

    io.stdout.write(`${wireText(id)}\n`);
    return 0;
  };
}

async function create(args: string[], io: Io, target: Target, cwd: string): Promise<number> {
  const parsed = readVerb(io, args, { command: "schedule create", help: CREATE_HELP, takes: 0 }, () =>
    parseArgs({ args, strict: true, allowPositionals: true, options: CREATE_OPTIONS }));

  if (typeof parsed === "number") return parsed;

  const { values } = parsed;
  const missing = missingFlag(values);

  if (missing !== undefined) return reportUsage(io, `schedule create needs ${missing}`);

  const refused = refuseEmpty(io, FIELDS, values, false) ?? refuseText(io, "prompt", promptFlags(values));

  if (refused !== undefined) return refused;

  const fields = fieldsFrom(io, values);

  if (typeof fields === "number") return fields;

  // Before the prompt, so `--prompt-file -` in a directory no project holds does
  // not wait for input.
  const tag = await actingProject(io, target, { command: "schedule create", stated: values.project, cwd, prove: true });

  if (typeof tag === "number") return tag;

  const prompt = await readText(io, "prompt", promptFlags(values));

  if (typeof prompt === "number") return prompt;

  const input = { enabled: true, ...fields, prompt } as ScheduleInput;

  return attempt(io, target, (client) => client.createSchedule(tag, input), receiptPrinter(io), { prove: true });
}

async function edit(args: string[], io: Io, target: Target): Promise<number> {
  const parsed = readVerb(io, args, { command: "schedule edit", help: EDIT_HELP, takes: 2 }, () =>
    parseArgs({ args, strict: true, allowPositionals: true, options: EDIT_OPTIONS }));

  if (typeof parsed === "number") return parsed;

  const address = readScheduleAddress(io, "schedule edit", parsed.positionals);

  if (typeof address === "number") return address;

  const { values } = parsed;
  const clears = values.clear ?? [];
  const refused = refuseEmpty(io, FIELDS, values, true) ?? refuseClears(io, FIELDS, clears, flagsGiven(values));

  if (refused !== undefined) return refused;

  const change = fieldsFrom(io, values);

  if (typeof change === "number") return change;

  const prompt = await readText(io, "prompt", promptFlags(values));

  if (typeof prompt === "number") return prompt;
  if (prompt !== undefined) change.prompt = prompt;

  applyClears(change, clears);

  const changeFault = refuseNoChange(io, "schedule edit", change, undefined);

  if (changeFault !== undefined) return changeFault;

  return attempt(
    io,
    target,
    (client) => client.updateSchedule(address.tag, address.id, change),
    receiptPrinter(io),
    { prove: true },
  );
}

async function remove(args: string[], io: Io, target: Target): Promise<number> {
  const parsed = readVerb(io, args, { command: "schedule delete", help: DELETE_HELP, takes: 2 }, () =>
    parseArgs({ args, strict: true, allowPositionals: true, options: DELETE_OPTIONS }));

  if (typeof parsed === "number") return parsed;

  const address = readScheduleAddress(io, "schedule delete", parsed.positionals);

  if (typeof address === "number") return address;

  return attempt(io, target, (client) => client.deleteSchedule(address.tag, address.id), receiptPrinter(io), {
    prove: true,
  });
}

export const WRITE_VERBS: Command[] = [
  {
    name: "create",
    summary: "Create a schedule in a project",
    usage: { help: CREATE_HELP, options: CREATE_OPTIONS },
    run: create,
  },
  {
    name: "edit",
    summary: "Change the fields of a schedule",
    usage: { help: EDIT_HELP, options: EDIT_OPTIONS },
    run: edit,
  },
  {
    name: "delete",
    summary: "Remove a schedule from its project",
    usage: { help: DELETE_HELP, options: DELETE_OPTIONS },
    run: remove,
  },
];
