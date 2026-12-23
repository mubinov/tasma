// The `schedule` noun: the listing, the view of one schedule, and the three
// write verbs the file beside this one holds.
//
// The daemon calculates every run time. The CLI only prints it in the local
// zone.

import { parseArgs } from "node:util";
import { attempt, refuseAnswer } from "../failure.js";
import { cell, fieldsOf, keyRows, table, withLineBreak } from "../output.js";
import { noun, reportUsage, wireText } from "../shell.js";
import type { Io, Options, Target } from "../types.js";
import { actingProject } from "./project-tag.js";
import { WRITE_VERBS } from "./schedule-write.js";
import { readScheduleAddress } from "./task-id.js";
import { HELP_OPTION, readVerb, usageBlock } from "./verb.js";

const LIST_OPTIONS = {
  project: { type: "string", short: "p" },
  all: { type: "boolean" },
  ...HELP_OPTION,
} as const satisfies Options;

const LIST_HELP = [
  "Usage: tasma schedule list [options]",
  "",
  "  -p, --project <tag>  Which project to list; the project holding the working directory otherwise",
  "      --all            List the schedules of every project",
  "  -h, --help           Print this help",
];

const VIEW_OPTIONS = { ...HELP_OPTION } as const satisfies Options;

const VIEW_HELP = usageBlock("schedule view <tag> <n>");

function twoDigits(value: number): string {
  return String(value).padStart(2, "0");
}

/** A time of the daemon in the local zone, with its offset, or the value as it came where it is not a time. */
function localTime(value: unknown): string {
  const time = new Date(typeof value === "string" ? value : NaN);

  if (Number.isNaN(time.getTime())) return cell(value);

  const offset = -time.getTimezoneOffset();
  const minutes = Math.abs(offset);
  const date = [time.getFullYear(), twoDigits(time.getMonth() + 1), twoDigits(time.getDate())].join("-");
  const clock = [time.getHours(), time.getMinutes(), time.getSeconds()].map(twoDigits).join(":");
  const zone = `${twoDigits(Math.floor(minutes / 60))}:${twoDigits(minutes % 60)}`;

  return `${date}T${clock}${offset < 0 ? "-" : "+"}${zone}`;
}

/** The time and the result of the last run as two cells; `reasons` adds why a run was skipped or failed. */
function lastRun(last: unknown, reasons: boolean): [string, string] {
  if (last === undefined) return [cell(undefined), cell(undefined)];

  const { at, result } = fieldsOf(last);
  const time = localTime(at);

  // The daemon stores the run before the start of its chat ends.
  if (result === undefined) return [time, "starting"];

  const { kind, chat, reason } = fieldsOf(result);

  if (kind === "started") return [time, `started chat ${cell(chat)}`];
  if (reasons && (kind === "skipped" || kind === "failed")) return [time, `${kind}: ${cell(reason)}`];

  return [time, cell(kind)];
}

function commaList(value: unknown): string {
  return cell(Array.isArray(value) ? value.map(wireText).join(",") : value);
}

function switchWord(value: unknown): string {
  if (typeof value !== "boolean") return cell(value);

  return value ? "on" : "off";
}

/** One schedule as a row, its name last because it is a column of unbounded width. */
function scheduleRow(schedule: unknown): string[] {
  const { tag, id, enabled, days, times, next, last, name } = fieldsOf(schedule);

  return [
    cell(tag),
    cell(id),
    switchWord(enabled),
    commaList(days),
    commaList(times),
    localTime(next),
    ...lastRun(last, false),
    cell(name),
  ];
}

/** The key and value rows of one schedule: every field except the prompt. */
function scheduleRows(schedule: Record<string, unknown>): string[][] {
  const { tag, id, name, enabled, days, times, agent, options, next, last } = schedule;

  return [
    ["project", cell(tag)],
    ["id", cell(id)],
    ["name", cell(name)],
    ["enabled", switchWord(enabled)],
    ["days", commaList(days)],
    ["times", commaList(times)],
    ["agent", cell(agent)],
    ...keyRows("options", Object.entries(fieldsOf(options)).map(([option, value]) => `${option}=${wireText(value)}`)),
    ["next", localTime(next)],
    last === undefined ? ["last", cell(last)] : ["last", ...lastRun(last, true)],
  ];
}

function isSchedule(answer: unknown): answer is Record<string, unknown> & { prompt: string } {
  const { id, prompt } = fieldsOf(answer);

  return typeof id === "number" && typeof prompt === "string";
}

async function list(args: string[], io: Io, target: Target, cwd: string): Promise<number> {
  const parsed = readVerb(io, args, { command: "schedule list", help: LIST_HELP, takes: 0 }, () =>
    parseArgs({ args, strict: true, allowPositionals: true, options: LIST_OPTIONS }));

  if (typeof parsed === "number") return parsed;

  const { project, all } = parsed.values;

  if (all === true && project !== undefined) return reportUsage(io, "--all and --project exclude each other");

  const tag = all === true
    ? undefined
    : await actingProject(io, target, { command: "schedule list", stated: project, cwd });

  if (typeof tag === "number") return tag;

  return attempt(
    io,
    target,
    (client) => (tag === undefined ? client.listSchedules() : client.listProjectSchedules(tag)),
    (data, url) => {
      const answer: unknown = data;

      if (!Array.isArray(answer)) return refuseAnswer(io, url, "a schedule listing");

      io.stdout.write(table(answer.map(scheduleRow)));
      return 0;
    },
  );
}

async function view(args: string[], io: Io, target: Target): Promise<number> {
  const parsed = readVerb(io, args, { command: "schedule view", help: VIEW_HELP, takes: 2 }, () =>
    parseArgs({ args, strict: true, allowPositionals: true, options: VIEW_OPTIONS }));

  if (typeof parsed === "number") return parsed;

  const address = readScheduleAddress(io, "schedule view", parsed.positionals);

  if (typeof address === "number") return address;

  return attempt(io, target, (client) => client.readSchedule(address.tag, address.id), (data, url) => {
    const answer: unknown = data;

    if (!isSchedule(answer)) return refuseAnswer(io, url, "a schedule");

    io.stdout.write(`${table(scheduleRows(answer))}\n${withLineBreak(answer.prompt)}`);
    return 0;
  });
}

export const schedule = noun("schedule", "Work with the schedules of projects", [
  {
    name: "list",
    summary: "List the schedules of a project, or of every project",
    usage: { help: LIST_HELP, options: LIST_OPTIONS },
    run: list,
  },
  {
    name: "view",
    summary: "Print one schedule and its prompt",
    usage: { help: VIEW_HELP, options: VIEW_OPTIONS },
    run: view,
  },
  ...WRITE_VERBS,
]);
