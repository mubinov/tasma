import { type Document, isAlias, isMap, parse, type YAMLMap, type YAMLSeq } from "yaml";
import { unaddressableKey } from "../format/anchors.js";
import { deepEqual, isPlainMapping } from "../format/values.js";
import { readRegularFile, replaceFile } from "./atomic.js";
import { agentFault, type ChatAgent, isText } from "./chat.js";
import { cleared, openDeclaration, replacement, storedValues } from "./declaration.js";
import { asStoreRefusal, causeOf, fail, pathOf, TaskStoreError, yamlFault } from "./errors.js";
import { type ProjectPaths, projectPaths } from "./paths.js";
import { checkedProjectsDirectory, discoverProjects } from "./projects.js";
import { openProjectDirectory } from "./store.js";
import type { ProjectOptions, StoreDiagnostic } from "./types.js";

export type ScheduleDay = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";

export type Schedule = {
  tag: string;
  id: number;
  name: string;
  prompt: string;
  days: ScheduleDay[];
  times: string[];
  enabled: boolean;
  agent?: ChatAgent;
  options?: Record<string, string>;
};

export type ScheduleInput = Omit<Schedule, "tag" | "id">;

export type SchedulesResult = { schedules: Schedule[]; diagnostics: StoreDiagnostic[] };

export type ScheduleResult = { schedule: Schedule; diagnostics: StoreDiagnostic[] };

const DAYS = {
  mon: true,
  tue: true,
  wed: true,
  thu: true,
  fri: true,
  sat: true,
  sun: true,
} satisfies Record<ScheduleDay, true>;

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

const MAX_OPTIONS = 16;

const FILE_KEYS = new Set(["next_schedule_id", "schedules"]);

/** A non-empty list of distinct entries that each pass `holds`. */
function isDistinctList(value: unknown, holds: (entry: unknown) => boolean): boolean {
  return Array.isArray(value) && value.length > 0 && new Set(value).size === value.length && value.every(holds);
}

function nameFault(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim() !== "" && !/[\n\r]/.test(value)) return undefined;
  return '"name" must be one line of text that is not blank';
}

function promptFault(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? undefined : '"prompt" must be text that is not blank';
}

function daysFault(value: unknown): string | undefined {
  if (isDistinctList(value, (day) => typeof day === "string" && Object.hasOwn(DAYS, day))) return undefined;
  return `"days" must be a list of one or more different values of ${Object.keys(DAYS).join(", ")}`;
}

function timesFault(value: unknown): string | undefined {
  if (isDistinctList(value, (time) => typeof time === "string" && TIME.test(time))) return undefined;
  return '"times" must be a list of one or more different times from "00:00" to "23:59"';
}

function enabledFault(value: unknown): string | undefined {
  return typeof value === "boolean" ? undefined : '"enabled" must be true or false';
}

function optionsFault(value: unknown): string | undefined {
  if (isPlainMapping(value)) {
    const entries = Object.entries(value);
    if (entries.length <= MAX_OPTIONS && entries.every(([key, option]) => key !== "" && isText(option))) return undefined;
  }
  return `"options" must be a mapping of at most ${MAX_OPTIONS} entries from text to text, none of it empty`;
}

type Field = { required: boolean; fault: (value: unknown) => string | undefined };

/** The rule of each field, in the order a new entry states them. */
const FIELDS: Record<keyof ScheduleInput, Field> = {
  name: { required: true, fault: nameFault },
  prompt: { required: true, fault: promptFault },
  days: { required: true, fault: daysFault },
  times: { required: true, fault: timesFault },
  enabled: { required: true, fault: enabledFault },
  agent: { required: false, fault: agentFault },
  options: { required: false, fault: optionsFault },
};

const FIELD_KEYS = Object.keys(FIELDS) as (keyof ScheduleInput)[];

/** The fields that `value` states, without a key that is `null` and without empty options. */
function statedFields(value: Record<string, unknown>): Record<string, unknown> {
  const stated = FIELD_KEYS.filter((key) => {
    const field = value[key];
    return !cleared(field) && !(key === "options" && isPlainMapping(field) && Object.keys(field).length === 0);
  });
  return Object.fromEntries(stated.map((key) => [key, value[key]]));
}

/**
 * The first rule the stated fields break, or `undefined` when they make a
 * schedule. An entry of the file and an input of a write are both held to it.
 */
function fieldsFault(fields: Record<string, unknown>): string | undefined {
  for (const key of FIELD_KEYS) {
    const { required, fault } = FIELDS[key];
    if (Object.hasOwn(fields, key)) {
      const found = fault(fields[key]);
      if (found !== undefined) return found;
    } else if (required) return `"${key}" is required`;
  }
  if (Object.hasOwn(fields, "options") && !Object.hasOwn(fields, "agent")) return '"options" needs an "agent"';
  return undefined;
}

function isScheduleId(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 1;
}

/** One entry of the file, valid when it has no `fault`. */
type Entry = {
  /** The usable id of the entry, also when an earlier entry has it. */
  id: number | undefined;
  /** How a message names the entry. */
  subject: string;
  value: unknown;
  fields: Record<string, unknown>;
  fault: string | undefined;
};

function entriesOf(tag: string, list: unknown[]): Entry[] {
  const seen = new Set<number>();
  return list.map((value, index) => {
    const mapping = isPlainMapping(value) ? value : {};
    const id = isScheduleId(mapping.id) ? mapping.id : undefined;
    const fields = statedFields(mapping);
    let fault: string | undefined;
    if (mapping !== value) fault = "the entry is not a mapping";
    else if (id === undefined) fault = '"id" must be a whole number of 1 or more';
    else if (seen.has(id)) fault = "an earlier entry has this id";
    else fault = fieldsFault(fields);
    if (id !== undefined) seen.add(id);
    const subject = `the schedule ${id ?? `at position ${index + 1}`} of project ${tag}`;
    return { id, subject, value, fields, fault };
  });
}

/** The schedule a valid entry holds. */
function scheduleOf(tag: string, entry: Entry): Schedule {
  return { tag, id: entry.id!, ...(entry.fields as ScheduleInput) };
}

/** A finding for each key of a valid entry that this layer does not know. */
function unknownKeys(entry: Entry, path: string): StoreDiagnostic[] {
  return Object.keys(entry.value as Record<string, unknown>)
    .filter((key) => key !== "id" && !Object.hasOwn(FIELDS, key))
    .map((key) => ({
      code: "schedule-key-unknown",
      message: `"${key}" is not a key of a schedule, so its value is not read from ${entry.subject}`,
      path,
    }));
}

/** The first entry that states `id`, refused when there is none. */
function entryIndex(entries: Entry[], id: number, paths: ProjectPaths): number {
  const index = entries.findIndex((entry) => entry.id === id);
  if (index === -1) fail("schedule-not-found", `project ${paths.project} has no schedule ${id}`, paths.schedules);
  return index;
}

function checkValid(entry: Entry, path: string): void {
  if (entry.fault !== undefined) fail("schedule-invalid", `${entry.subject} is not valid: ${entry.fault}`, path);
}

async function openSchedules(options: ProjectOptions): Promise<ProjectPaths> {
  const paths = projectPaths(options);
  await checkedProjectsDirectory(options.root);
  await openProjectDirectory(paths);
  return paths;
}

/** Runs one open of the file, and refuses a filesystem fault of it as a broken file. */
async function opened<T>(path: string, open: () => Promise<T>): Promise<T> {
  try {
    return await open();
  } catch (error) {
    if (error instanceof TaskStoreError) throw error;
    fail("schedule-invalid", `the file cannot be read: ${causeOf(error)}`, path, error);
  }
}

/** The list a file holds under `schedules`, empty when it holds none. */
function listOf(content: Record<string, unknown>, path: string): unknown[] {
  const list = content.schedules;
  if (cleared(list)) return [];
  if (!Array.isArray(list)) fail("schedule-invalid", '"schedules" must be a list', path);
  return list as unknown[];
}

/** The mapping the file holds, for a read. A symbolic link is followed: the user places the file. */
async function readContent(path: string): Promise<Record<string, unknown>> {
  const read = await opened(path, () => readRegularFile(path, true));
  if (read === "absent") return {};
  if (read === "irregular") fail("schedule-invalid", "this name holds no regular file", path);
  let content: unknown;
  try {
    content = parse(read.text, { logLevel: "error" });
  } catch (error) {
    fail("schedule-invalid", yamlFault(error), path);
  }
  if (cleared(content)) return {};
  if (!isPlainMapping(content)) fail("schedule-invalid", "the file must hold a YAML mapping", path);
  return content;
}

/** The schedules of one project in file order. A broken file gives none, and one diagnostic. */
export async function readSchedules(options: ProjectOptions): Promise<SchedulesResult> {
  const { project: tag, schedules: path } = await openSchedules(options);
  let content;
  let entries;
  try {
    content = await readContent(path);
    entries = entriesOf(tag, listOf(content, path));
  } catch (error) {
    const message = `the schedules of project ${tag} are left out: ${asStoreRefusal(error).description}`;
    return { schedules: [], diagnostics: [{ code: "schedules-unreadable", message, path }] };
  }

  const schedules: Schedule[] = [];
  const diagnostics: StoreDiagnostic[] = Object.keys(content)
    .filter((key) => !FILE_KEYS.has(key))
    .map((key) => ({
      code: "schedule-key-unknown",
      message: `"${key}" is not a key of the schedules file of project ${tag}, so its value is not read`,
      path,
    }));
  for (const entry of entries) {
    if (entry.fault === undefined) {
      schedules.push(scheduleOf(tag, entry));
      diagnostics.push(...unknownKeys(entry, path));
    } else {
      diagnostics.push({ code: "schedule-invalid", message: `${entry.subject} is left out: ${entry.fault}`, path });
    }
  }
  return { schedules, diagnostics };
}

/** The schedules of every project of a tree, in tag order. A project that cannot be read hides no other one. */
export async function readAllSchedules(root?: string): Promise<SchedulesResult> {
  const schedules: Schedule[] = [];
  const diagnostics: StoreDiagnostic[] = [];
  for (const project of await discoverProjects(root)) {
    try {
      const read = await readSchedules({ project, root });
      schedules.push(...read.schedules);
      diagnostics.push(...read.diagnostics);
    } catch (error) {
      // The project went away after the discovery.
      if (error instanceof TaskStoreError && error.code === "project-not-found") continue;
      const message = `the schedules of project ${project} are left out: ${causeOf(error)}`;
      diagnostics.push({ code: "schedules-unreadable", message, path: pathOf(error) });
    }
  }
  return { schedules, diagnostics };
}

export async function readSchedule(options: ProjectOptions, id: number): Promise<ScheduleResult> {
  const paths = await openSchedules(options);
  const path = paths.schedules;
  const entries = entriesOf(paths.project, listOf(await readContent(path), path));
  const entry = entries[entryIndex(entries, id, paths)]!;
  checkValid(entry, path);
  return { schedule: scheduleOf(paths.project, entry), diagnostics: unknownKeys(entry, path) };
}

function checkedInput(input: unknown): ScheduleInput {
  if (!isPlainMapping(input)) fail("schedule-change-invalid", "a schedule must be a mapping");
  const unknown = Object.keys(input).find((key) => !Object.hasOwn(FIELDS, key));
  if (unknown !== undefined) fail("schedule-change-invalid", `"${unknown}" is not a field of a schedule a write sets`);
  const fields = statedFields(input);
  const fault = fieldsFault(fields);
  if (fault !== undefined) fail("schedule-change-invalid", fault);
  return fields as ScheduleInput;
}

/** The file opened for a write: the document to edit, and the values it held before the edit. */
type OpenFile = { doc: Document; stored: Record<string, unknown>; list: unknown[]; entries: Entry[] };

async function openForWrite(paths: ProjectPaths): Promise<OpenFile> {
  const path = paths.schedules;
  const doc = await opened(path, () => openDeclaration(path, { code: "schedule-invalid" }));
  const stored = storedValues(doc);
  const list = listOf(stored, path);
  return { doc, stored, list, entries: entriesOf(paths.project, list) };
}

/** Refuses a `schedules` that is an alias: an edit of it would change the value the alias reads. */
function checkListNode(doc: Document, path: string): void {
  if (isAlias(doc.get("schedules", true))) {
    fail("schedule-invalid", 'the key "schedules" is an alias, so the schedules cannot be changed', path);
  }
}

/**
 * The id after every id the file has given out or holds, also in an invalid
 * entry. `counter` is the stored `next_schedule_id`.
 */
function nextId(counter: unknown, entries: Entry[]): number {
  return entries.reduce((next, { id }) => Math.max(next, (id ?? 0) + 1), isScheduleId(counter) ? counter : 1);
}

/** Sets the counter of the document, unless it states `next` already. */
function setCounter({ doc, stored }: OpenFile, next: number, path: string): void {
  if (!Number.isSafeInteger(next)) fail("schedule-invalid", "the file leaves no id for the next schedule", path);
  if (stored.next_schedule_id === next) return;
  doc.set("next_schedule_id", replacement(doc, doc.get("next_schedule_id", true), next));
}

/**
 * Writes the edited document, after a check that its text reads as `expected`.
 * The check refuses an edit that an anchor, an alias or a merge key of the file
 * makes change another value.
 */
async function install(doc: Document, expected: Record<string, unknown>, path: string): Promise<void> {
  const refusal = "a YAML construct of the file prevents this change";
  let text;
  let same;
  try {
    text = doc.toString({ lineWidth: 0 });
    same = deepEqual(parse(text, { logLevel: "error" }), expected);
  } catch (error) {
    fail("schedule-invalid", refusal, path, error);
  }
  if (!same) fail("schedule-invalid", refusal, path);
  await replaceFile(path, text);
}

/** Adds a schedule at the end of the file. Concurrent writes of one project are the caller's to order. */
export async function createSchedule(options: ProjectOptions, input: ScheduleInput): Promise<ScheduleResult> {
  const paths = await openSchedules(options);
  const path = paths.schedules;
  const fields = checkedInput(input);
  const file = await openForWrite(paths);
  const { doc, stored, list, entries } = file;
  checkListNode(doc, path);

  const id = nextId(stored.next_schedule_id, entries);
  setCounter(file, id + 1, path);
  if (list.length === 0) {
    const node = replacement(doc, doc.get("schedules", true), []) as YAMLSeq;
    // Everything inside a flow collection is written in flow style.
    node.flow = false;
    doc.set("schedules", node);
    (doc.contents as unknown as YAMLMap).flow = false;
  }
  (doc.get("schedules", true) as YAMLSeq).add(doc.createNode({ id, ...fields }));

  await install(doc, { ...stored, next_schedule_id: id + 1, schedules: [...list, { id, ...fields }] }, path);
  return { schedule: { tag: paths.project, id, ...fields }, diagnostics: [] };
}

/**
 * Replaces the fields of a schedule with `input`, and removes an agent and
 * options that `input` does not state. Writes only the keys whose value differs.
 */
export async function updateSchedule(
  options: ProjectOptions,
  id: number,
  input: ScheduleInput,
): Promise<ScheduleResult> {
  const paths = await openSchedules(options);
  const path = paths.schedules;
  const fields = checkedInput(input);
  const { doc, stored, list, entries } = await openForWrite(paths);
  const index = entryIndex(entries, id, paths);
  const entry = entries[index]!;
  checkValid(entry, path);
  checkListNode(doc, path);
  const node = (doc.get("schedules", true) as YAMLSeq).items[index];
  if (!isMap(node) || unaddressableKey(node) !== undefined) {
    const description = `${entry.subject} is an alias, or has a merge key or a key written as an alias, so it cannot be changed`;
    fail("schedule-invalid", description, path);
  }

  const changed = FIELD_KEYS.filter((key) => !deepEqual(entry.fields[key], fields[key]));
  const value = { ...(entry.value as Record<string, unknown>) };
  for (const key of changed) {
    // The comparison of `install` reads a key that holds `undefined` as absent.
    value[key] = fields[key];
    if (fields[key] === undefined) node.delete(key);
    else node.set(key, replacement(doc, node.get(key, true), fields[key]));
  }
  if (changed.length > 0) await install(doc, { ...stored, schedules: list.with(index, value) }, path);
  return { schedule: { tag: paths.project, id, ...fields }, diagnostics: unknownKeys(entry, path) };
}

/** Removes a schedule, also an invalid entry that has the id. The id is not given out again. */
export async function deleteSchedule(options: ProjectOptions, id: number): Promise<void> {
  const paths = await openSchedules(options);
  const path = paths.schedules;
  const file = await openForWrite(paths);
  const { doc, stored, list, entries } = file;
  const index = entryIndex(entries, id, paths);
  checkListNode(doc, path);

  const next = nextId(stored.next_schedule_id, entries);
  setCounter(file, next, path);
  (doc.get("schedules", true) as YAMLSeq).items.splice(index, 1);

  await install(doc, { ...stored, next_schedule_id: next, schedules: list.toSpliced(index, 1) }, path);
}
