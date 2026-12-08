// The write verbs of the `workflow` noun. Create, edit and delete print the name
// of the workflow they wrote, one line. Install prints what it did, one line.
//
// Whether a step name, an owner or a path is valid is the daemon's to say: a
// second copy of any of those rules here could disagree with it.

import { parseArgs } from "node:util";
import type { StepAgent, StepInput, StepOwner, WorkflowChange, WorkflowInput } from "@tasma/protocol";
import { isMap, isScalar, parseDocument } from "yaml";
import { attempt, refuseAnswer } from "../failure.js";
import { fieldsOf } from "../output.js";
import { isPathComponent, reportUsage, wireText } from "../shell.js";
import type { Command, Io, Options, Target } from "../types.js";
import { absolutePath, absolutePaths, applyClears, flagsGiven, refuseClears, refuseEmpty, refuseNoChange } from "./change.js";
import type { Fields } from "./change.js";
import { HELP_OPTION, readVerb, usageBlock } from "./verb.js";

const CREATE_OPTIONS = {
  step: { type: "string", multiple: true },
  title: { type: "string" },
  instruction: { type: "string", multiple: true },
  ...HELP_OPTION,
} as const satisfies Options;

const EDIT_OPTIONS = {
  title: { type: "string" },
  instruction: { type: "string", multiple: true },
  step: { type: "string", multiple: true },
  clear: { type: "string", multiple: true },
  ...HELP_OPTION,
} as const satisfies Options;

const DELETE_OPTIONS = { ...HELP_OPTION } as const satisfies Options;

const INSTALL_OPTIONS = { ...HELP_OPTION } as const satisfies Options;

const STEP_FLAG = "      --step <step>";

const STEP_FORMAT = [
  "                             <step> is <name>,<owner>,<file>, or a YAML flow mapping:",
  "                             '{name: <name>, owner: <owner>, file: <file>, agent: <agent>, agent_required: true}'.",
  "                             One command can mix the two forms. A step name never contains \",\"; the owner is",
  "                             agent or human; the file is relative to the working directory.",
  "                             In the mapping, agent and agent_required are optional; agent_required needs agent.",
  "                             Quote a value that holds , { } [ ] # or \": \", or that starts with ! & or *, and a",
  "                             value that YAML reads as a number or a boolean.",
];

const CREATE_HELP = [
  "Usage: tasma workflow create <name> --step <step> [options]",
  "",
  STEP_FLAG,
  "                             A step; repeat it for every step, in order.",
  ...STEP_FORMAT,
  "      --title <title>        The display name",
  "      --instruction <path>   A document for every step; repeat it for every one; relative to the working directory",
  "  -h, --help                 Print this help",
];

const EDIT_HELP = [
  "Usage: tasma workflow edit <name> [options]",
  "",
  STEP_FLAG,
  "                             A step; repeat it for every step, in order; the list replaces the stored one.",
  ...STEP_FORMAT,
  "                             A step that states no agent keeps its stored agent; agent: null removes it.",
  "      --title <title>        The display name",
  "      --instruction <path>   A document for every step; repeat it for every one; the list replaces the stored one",
  "      --clear <field>        Remove a field: title, instructions",
  "  -h, --help                 Print this help",
];

const DELETE_HELP = usageBlock("workflow delete <name>");

const INSTALL_HELP = usageBlock("workflow install <name>");

/** The flags that state a field, and the fields a clear removes. `steps` is never removed. */
const FIELDS: Fields = {
  flags: ["title", "instruction", "step"],
  keys: { instruction: "instructions", step: "steps" },
  clearable: ["title", "instructions"],
};

/**
 * The workflow one argument names, or the code the fault in it reported with.
 * One path component is the whole rule here; the name rule is the daemon's.
 */
function readName(io: Io, command: string, text: string | undefined): string | number {
  if (text === undefined || text === "") return reportUsage(io, `${command} needs a workflow name`);

  return isPathComponent(text) ? text : reportUsage(io, `not a workflow name: ${text}`);
}

/** One step a `--step` value states, and its agent: `null` removes the agent, and no `agent` keeps it. */
type StatedStep = { step: StepInput; agent?: StepAgent | null };

/** The steps of every `--step` value, and the agents they state. */
type StatedSteps = { steps: StepInput[]; agents?: Record<string, StepAgent | null> };

/** The keys every step of the YAML form states. */
const STEP_KEYS = ["name", "owner", "file"];

const MAPPING_KEYS = new Set([...STEP_KEYS, "agent", "agent_required"]);

/** The text of a scalar node that is a string and not empty, else `undefined`. */
function stringOf(node: unknown): string | undefined {
  return isScalar(node) && typeof node.value === "string" && node.value !== "" ? node.value : undefined;
}

/**
 * The comma form, split at its first two commas, so the file may hold a comma
 * and the name and the owner never do.
 */
function readCommaStep(io: Io, value: string, cwd: string): StatedStep | number {
  const first = value.indexOf(",");
  const second = first === -1 ? -1 : value.indexOf(",", first + 1);

  if (second === -1) return reportUsage(io, `--step needs <name>,<owner>,<file>: ${value}`);

  const name = value.slice(0, first);
  const owner = value.slice(first + 1, second);
  const file = value.slice(second + 1);

  if (name === "" || owner === "" || file === "") return reportUsage(io, `--step needs <name>,<owner>,<file>: ${value}`);

  const path = absolutePath(io, "--step", file, cwd);

  if (typeof path === "number") return path;

  return { step: { name, owner: owner as StepOwner, file: path } };
}

/**
 * The YAML form. Only an agent written as `null` or `~` removes the agent: an
 * unset shell variable leaves `agent:` with no value, which YAML also reads as null.
 */
function readMappingStep(io: Io, value: string, cwd: string): StatedStep | number {
  const doc = parseDocument(value, { logLevel: "error" });
  const fault = doc.errors[0] ?? doc.warnings[0];

  if (fault !== undefined) {
    const line = fault.message.split("\n")[0]!.replace(/:$/, "");

    return reportUsage(io, `--step cannot be read as YAML: ${line}: ${value}`);
  }

  const mapping = doc.contents;

  if (!isMap(mapping) || mapping.flow !== true) return reportUsage(io, `--step needs one YAML flow mapping: ${value}`);

  const nodes = new Map<string, unknown>();

  for (const { key, value: node } of mapping.items) {
    if (!isScalar(key) || typeof key.value !== "string" || !MAPPING_KEYS.has(key.value)) {
      // In a flow mapping, `file:/x.md` with no space after the colon is one key.
      const shown = isScalar(key) && typeof key.value === "string" ? key.value : value.slice(key.range[0], key.range[1]);

      return reportUsage(io, `--step takes only the keys name, owner, file, agent and agent_required, not "${shown}": ${value}`);
    }

    nodes.set(key.value, node);
  }

  const missing = STEP_KEYS.find((key) => stringOf(nodes.get(key)) === undefined);

  if (missing !== undefined) return reportUsage(io, `--step needs ${missing} as a string that is not empty: ${value}`);

  const [name, owner, file] = STEP_KEYS.map((key) => stringOf(nodes.get(key)));
  let agent: StepAgent | null | undefined;

  if (nodes.has("agent")) {
    const node = nodes.get("agent");
    const text = stringOf(node);
    const removes = isScalar(node) && node.value === null && (node.source === "null" || node.source === "~");

    if (text === undefined && !removes) return reportUsage(io, `--step needs agent as a string that is not empty, or as null: ${value}`);

    agent = text === undefined ? null : { agent: text };
  }

  if (nodes.has("agent_required")) {
    const node = nodes.get("agent_required");

    if (!isScalar(node) || typeof node.value !== "boolean") return reportUsage(io, `--step needs agent_required as true or false: ${value}`);
    if (agent === undefined || agent === null) return reportUsage(io, `--step states agent_required without an agent: ${value}`);
    if (node.value) agent.agent_required = true;
  }

  const path = absolutePath(io, "--step", file!, cwd);

  if (typeof path === "number") return path;

  const step = { name: name!, owner: owner! as StepOwner, file: path };

  return agent === undefined ? { step } : { step, agent };
}

/** One `--step` value: a value that opens with `{` is the YAML form, which no step name can open. */
function readStep(io: Io, value: string, cwd: string): StatedStep | number {
  return value.startsWith("{") ? readMappingStep(io, value, cwd) : readCommaStep(io, value, cwd);
}

/**
 * Every `--step` value, in order, or the code the first fault reported with.
 * `agents` is present only where a value states an agent.
 */
function readSteps(io: Io, values: readonly string[], cwd: string): StatedSteps | number {
  const steps: StepInput[] = [];
  const agents: [string, StepAgent | null][] = [];

  for (const value of values) {
    const stated = readStep(io, value, cwd);

    if (typeof stated === "number") return stated;

    steps.push(stated.step);

    if (stated.agent !== undefined) agents.push([stated.step.name, stated.agent]);
  }

  // `fromEntries` defines each key as an own property, so a step named `__proto__` is sent too.
  return agents.length === 0 ? { steps } : { steps, agents: Object.fromEntries(agents) };
}

/** How create, edit and delete report what they did: the workflow's name, one line, and nothing else on stdout. */
function receiptPrinter(io: Io): (data: unknown, url: string) => number {
  return (data, url) => {
    const { name } = fieldsOf(data);

    if (typeof name !== "string") return refuseAnswer(io, url, "a write receipt");

    io.stdout.write(`${wireText(name)}\n`);
    return 0;
  };
}

async function create(args: string[], io: Io, target: Target, cwd: string): Promise<number> {
  const parsed = readVerb(io, args, { command: "workflow create", help: CREATE_HELP, takes: 1 }, () =>
    parseArgs({ args, strict: true, allowPositionals: true, options: CREATE_OPTIONS }));

  if (typeof parsed === "number") return parsed;

  const name = readName(io, "workflow create", parsed.positionals[0]);

  if (typeof name === "number") return name;

  const { values } = parsed;
  const refused = refuseEmpty(io, FIELDS, values, false);

  if (refused !== undefined) return refused;

  if (values.step === undefined) return reportUsage(io, "workflow create needs --step <name>,<owner>,<file>");

  const stated = readSteps(io, values.step, cwd);

  if (typeof stated === "number") return stated;

  const input: WorkflowInput = { name, steps: stated.steps };

  if (stated.agents !== undefined) input.step_agents = stated.agents;

  if (values.title !== undefined) input.title = values.title;

  if (values.instruction !== undefined) {
    const instructions = absolutePaths(io, "--instruction", values.instruction, cwd);

    if (typeof instructions === "number") return instructions;

    input.instructions = instructions;
  }

  return attempt(io, target, (client) => client.createWorkflow(input), receiptPrinter(io), { prove: true });
}

async function edit(args: string[], io: Io, target: Target, cwd: string): Promise<number> {
  const parsed = readVerb(io, args, { command: "workflow edit", help: EDIT_HELP, takes: 1 }, () =>
    parseArgs({ args, strict: true, allowPositionals: true, options: EDIT_OPTIONS }));

  if (typeof parsed === "number") return parsed;

  const name = readName(io, "workflow edit", parsed.positionals[0]);

  if (typeof name === "number") return name;

  const { values } = parsed;
  const clears = values.clear ?? [];
  const refused = refuseEmpty(io, FIELDS, values, true) ?? refuseClears(io, FIELDS, clears, flagsGiven(values));

  if (refused !== undefined) return refused;

  const change: WorkflowChange = {};

  if (values.title !== undefined) change.title = values.title;

  if (values.instruction !== undefined) {
    const instructions = absolutePaths(io, "--instruction", values.instruction, cwd);

    if (typeof instructions === "number") return instructions;

    change.instructions = instructions;
  }

  if (values.step !== undefined) {
    const stated = readSteps(io, values.step, cwd);

    if (typeof stated === "number") return stated;

    change.steps = stated.steps;

    if (stated.agents !== undefined) change.step_agents = stated.agents;
  }

  applyClears(change, clears);

  const changeFault = refuseNoChange(io, "workflow edit", change, undefined);

  if (changeFault !== undefined) return changeFault;

  return attempt(io, target, (client) => client.updateWorkflow(name, change), receiptPrinter(io), { prove: true });
}

async function remove(args: string[], io: Io, target: Target): Promise<number> {
  const parsed = readVerb(io, args, { command: "workflow delete", help: DELETE_HELP, takes: 1 }, () =>
    parseArgs({ args, strict: true, allowPositionals: true, options: DELETE_OPTIONS }));

  if (typeof parsed === "number") return parsed;

  const name = readName(io, "workflow delete", parsed.positionals[0]);

  if (typeof name === "number") return name;

  return attempt(io, target, (client) => client.deleteWorkflow(name), receiptPrinter(io), { prove: true });
}

/** How an install reports what it did: `installed  <folder>` or `exists`, one line. */
function installPrinter(io: Io): (data: unknown, url: string) => number {
  return (data, url) => {
    const { result, folder } = fieldsOf(data);

    if (result === "exists") {
      io.stdout.write("exists\n");
      return 0;
    }

    if (result !== "installed" || typeof folder !== "string") return refuseAnswer(io, url, "an install result");

    io.stdout.write(`installed  ${wireText(folder)}\n`);
    return 0;
  };
}

async function install(args: string[], io: Io, target: Target): Promise<number> {
  const parsed = readVerb(io, args, { command: "workflow install", help: INSTALL_HELP, takes: 1 }, () =>
    parseArgs({ args, strict: true, allowPositionals: true, options: INSTALL_OPTIONS }));

  if (typeof parsed === "number") return parsed;

  const name = readName(io, "workflow install", parsed.positionals[0]);

  if (typeof name === "number") return name;

  return attempt(io, target, (client) => client.installWorkflow(name), installPrinter(io), { prove: true });
}

export const WRITE_VERBS: Command[] = [
  {
    name: "create",
    summary: "Create a workflow",
    usage: { help: CREATE_HELP, options: CREATE_OPTIONS },
    run: create,
  },
  {
    name: "install",
    summary: "Install a base workflow that ships with Tasma",
    usage: { help: INSTALL_HELP, options: INSTALL_OPTIONS },
    run: install,
  },
  {
    name: "edit",
    summary: "Change the title, the instructions or the steps of a workflow",
    usage: { help: EDIT_HELP, options: EDIT_OPTIONS },
    run: edit,
  },
  {
    name: "delete",
    summary: "Remove a workflow that no project lists",
    usage: { help: DELETE_HELP, options: DELETE_OPTIONS },
    run: remove,
  },
];
