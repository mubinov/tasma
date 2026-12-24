import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import type { FeedEvent, Schedule, ScheduleInput, ScheduleReceipt } from "@tasma/protocol";
import type { Publish } from "../../src/events/feed.js";
import { createProjectHost } from "../../src/projects/host.js";
import { projectRoutes } from "../../src/projects/routes.js";
import { scheduleRoutes } from "../../src/schedules/routes.js";
import { createScheduleRuns } from "../../src/schedules/runs.js";
import { WriteQueue } from "../../src/tasks/serialize.js";
import { failure, get, plant, projectDir, projectsRoot, send, startTestServer, success, until } from "../helpers.js";
import type { TestServer } from "../helpers.js";

const WATCH: ScheduleInput = {
  name: "Watch",
  prompt: "check the sails",
  days: ["sun"],
  times: ["00:00"],
  enabled: true,
};

/** `VOYAGE` with no agent. */
const PLAIN: ScheduleInput = {
  name: "Voyage",
  prompt: "plan the voyage",
  days: ["fri", "mon"],
  times: ["20:00", "08:30"],
  enabled: true,
};

const VOYAGE: ScheduleInput = {
  ...PLAIN,
  agent: "claude",
  options: { model: "opus", effort: "high" },
};

/** An agent and an option that the start of a chat refuses for that agent. */
const REFUSED = { agent: "codex", options: { collaboration_mode: "plan" } } as const;
const REFUSED_MESSAGE = 'the agent codex offers no value "plan" for "collaboration_mode"';
const MODE_MESSAGE = 'a schedule cannot set "mode": its chats always start in the Auto mode of the agent';

/** An agent and a mode, as a hand edit of the file can hold them. */
const WITH_MODE = { agent: "claude", options: { mode: "acceptEdits" } } as const;

const BROKEN = "schedules: [\n";

/** The time of now in each test, a Thursday. The zone is UTC. */
const NOW = "2026-01-15T10:00:00.000Z";
/** The next run of `WATCH`. */
const WATCH_NEXT = "2026-01-18T00:00:00.000Z";
/** The next run of `VOYAGE` and of `PLAIN`. */
const VOYAGE_NEXT = "2026-01-16T08:30:00.000Z";

const OLD = "2026-01-10T08:00:00.000Z";
const WATCH_RULE = "on sun 00:00";
const LAST = { at: "2026-01-11T00:00:00.000Z", local: "2026-01-11T00:00", result: { kind: "started", chat: 4 } } as const;
/** `LAST` as the routes give it. */
const WIRE_LAST = { at: LAST.at, result: LAST.result };

function schedulesFile(root: string, tag = "SAGA"): string {
  return join(projectDir(root, tag), "schedules.yml");
}

/** A schedules file with one entry per input, numbered from 1. JSON is YAML. */
async function plantSchedules(root: string, tag: string, ...inputs: object[]): Promise<void> {
  const schedules = inputs.map((input, index) => ({ id: index + 1, ...input }));
  await plant(schedulesFile(root, tag), JSON.stringify({ next_schedule_id: inputs.length + 1, schedules }));
}

function runsFile(root: string, tag = "SAGA"): string {
  return join(projectDir(root, tag), "schedule-runs.json");
}

async function storedRuns(root: string): Promise<unknown> {
  return JSON.parse(await readFile(runsFile(root), "utf8"));
}

/** A daemon serving the schedule routes and the project routes over one queue. */
async function serving(
  root: string,
  writes = new WriteQueue(),
  publish: Publish = () => {},
  stderr?: { write(text: string): unknown },
): Promise<TestServer> {
  const host = createProjectHost({ root });
  onTestFinished(() => host.close());
  const runs = createScheduleRuns({ root, now: () => Date.parse(NOW), zone: () => "UTC" });
  return startTestServer([...projectRoutes(host, writes), ...scheduleRoutes({ root, writes, publish, runs, stderr })]);
}

/** A queue that records the key of each turn as a write asks for it. */
class RecordedQueue extends WriteQueue {
  readonly asked: string[] = [];

  override run<T>(key: string, write: () => Promise<T>): Promise<T> {
    this.asked.push(key);
    return super.run(key, write);
  }
}

/** A daemon over the project SAGA, whose file holds `inputs`. */
async function saga(...inputs: object[]): Promise<{ root: string; server: TestServer }> {
  const root = await projectsRoot("SAGA");
  if (inputs.length > 0) await plantSchedules(root, "SAGA", ...inputs);
  return { root, server: await serving(root) };
}

async function stored(server: TestServer, id = 1): Promise<Schedule> {
  return (await success<Schedule>(await get(server, `/projects/SAGA/schedules/${id}`))).data;
}

describe("GET /schedules", () => {
  it("gives the schedules of every project, in tag order and then in file order", async () => {
    const root = await projectsRoot("SAGA", "ACME");
    await plantSchedules(root, "SAGA", VOYAGE, WATCH);
    await plantSchedules(root, "ACME", WATCH);

    const response = await get(await serving(root), "/schedules");

    expect(response.status).toBe(200);
    await expect(success(response)).resolves.toEqual({
      data: [
        { tag: "ACME", id: 1, ...WATCH, next: WATCH_NEXT },
        { tag: "SAGA", id: 1, ...VOYAGE, next: VOYAGE_NEXT },
        { tag: "SAGA", id: 2, ...WATCH, next: WATCH_NEXT },
      ],
      diagnostics: [],
    });
  });

  it("gives the schedules of the other projects and a diagnostic where one file is broken", async () => {
    const root = await projectsRoot("SAGA", "ACME");
    await plantSchedules(root, "SAGA", WATCH);
    await plant(schedulesFile(root, "ACME"), BROKEN);

    const response = await get(await serving(root), "/schedules");

    expect(response.status).toBe(200);
    await expect(success(response)).resolves.toMatchObject({
      data: [{ tag: "SAGA", id: 1 }],
      diagnostics: [{ code: "schedules-unreadable", path: schedulesFile(root, "ACME") }],
    });
  });
});

describe("GET /projects/{project}/schedules", () => {
  it("gives the schedules of the project in file order, with the diagnostics of the file", async () => {
    const { root, server } = await saga(WATCH, { name: "Unfinished" }, VOYAGE);

    const response = await get(server, "/projects/SAGA/schedules");

    expect(response.status).toBe(200);
    await expect(success(response)).resolves.toMatchObject({
      data: [{ tag: "SAGA", id: 1, name: "Watch" }, { tag: "SAGA", id: 3, name: "Voyage" }],
      diagnostics: [{ code: "schedule-invalid", path: schedulesFile(root) }],
    });
  });

  it("gives an empty list and a diagnostic for a broken file", async () => {
    const { root, server } = await saga();
    await plant(schedulesFile(root), BROKEN);

    const response = await get(server, "/projects/SAGA/schedules");

    expect(response.status).toBe(200);
    await expect(success(response)).resolves.toMatchObject({ data: [], diagnostics: [{ code: "schedules-unreadable" }] });
  });
});

describe("GET /projects/{project}/schedules/{schedule}", () => {
  it("gives the schedule, with a diagnostic for a key it does not know", async () => {
    const { server } = await saga(WATCH, { ...VOYAGE, color: "blue" });

    const response = await get(server, "/projects/SAGA/schedules/2");

    expect(response.status).toBe(200);
    await expect(success(response)).resolves.toMatchObject({
      data: { tag: "SAGA", id: 2, ...VOYAGE },
      diagnostics: [{ code: "schedule-key-unknown" }],
    });
  });
});

describe("POST /projects/{project}/schedules", () => {
  it("writes the schedule to the file and answers with its id", async () => {
    const { root, server } = await saga(WATCH);

    const response = await send(server, "POST", "/projects/SAGA/schedules", VOYAGE);

    expect(response.status).toBe(200);
    await expect(success(response)).resolves.toEqual({ data: { tag: "SAGA", id: 2, ...VOYAGE, next: VOYAGE_NEXT }, diagnostics: [] });
    await expect(stored(server, 2)).resolves.toEqual({ tag: "SAGA", id: 2, ...VOYAGE, next: VOYAGE_NEXT });
    await expect(readFile(schedulesFile(root), "utf8")).resolves.toContain("plan the voyage");
  });

  it("reads a key that is null as an absent key", async () => {
    const { server } = await saga();

    const response = await send(server, "POST", "/projects/SAGA/schedules", { ...WATCH, agent: null, options: null });

    expect((await success<Schedule>(response)).data).toEqual({ tag: "SAGA", id: 1, ...WATCH, next: WATCH_NEXT });
  });

  it.each([
    ["an invalid field", { ...WATCH, times: ["24:00"] }],
    ["an unknown key", { ...WATCH, color: "blue" }],
    ["an id", { ...WATCH, id: 7 }],
    ["a next run", { ...WATCH, next: WATCH_NEXT }],
    ["a last run", { ...WATCH, last: WIRE_LAST }],
    ["options with no agent", { ...WATCH, options: { mode: "plan" } }],
    ["an unknown agent", { ...WATCH, agent: "robot", options: { mode: "plan" } }],
    ["an agent that is no text", { ...WATCH, agent: 3, options: { mode: "plan" } }],
    ["options that are no mapping of texts", { ...WATCH, agent: "claude", options: { mode: "plan", depth: 3 } }],
    ["options that are a number", { ...WATCH, agent: "claude", options: 3 }],
    ["options that are a text", { ...WATCH, agent: "claude", options: "plan" }],
    ["options that are a text near the body limit", { ...WATCH, agent: "claude", options: "x".repeat(31 * 1024 * 1024) }],
    ["options that are a list of texts", { ...WATCH, agent: "claude", options: ["mode", "plan"] }],
    ["no body", undefined],
  ])("refuses %s, and writes no file", async (_description, body) => {
    const { root, server } = await saga();

    const response = await send(server, "POST", "/projects/SAGA/schedules", body);

    expect(response.status).toBe(400);
    await expect(failure(response)).resolves.toMatchObject({ kind: "store", code: "schedule-change-invalid" });
    expect(existsSync(schedulesFile(root))).toBe(false);
  });

  it("refuses an option that the start of a chat refuses, and writes no file", async () => {
    const { root, server } = await saga();

    const response = await send(server, "POST", "/projects/SAGA/schedules", { ...WATCH, ...REFUSED });

    expect(response.status).toBe(422);
    await expect(failure(response)).resolves.toMatchObject({
      kind: "daemon",
      code: "option-refused",
      message: REFUSED_MESSAGE,
    });
    expect(existsSync(schedulesFile(root))).toBe(false);
  });

  it.each([
    ["claude", { mode: "default" }],
    ["claude", { mode: "auto", model: "opus" }],
    ["claude", { mode: "plan" }],
    ["codex", { mode: "agent" }],
    ["codex", { collaboration_mode: "plan", mode: "read-only" }],
  ])("refuses a mode for %s: %j, and writes no file", async (agent, options) => {
    const { root, server } = await saga();

    const response = await send(server, "POST", "/projects/SAGA/schedules", { ...WATCH, agent, options });

    expect(response.status).toBe(422);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "option-refused", message: MODE_MESSAGE });
    expect(existsSync(schedulesFile(root))).toBe(false);
  });
});

describe("PATCH /projects/{project}/schedules/{schedule}", () => {
  it.each<[string, object, ScheduleInput]>([
    ["keeps the fields that the change does not state", { name: "Trip", enabled: false }, { ...VOYAGE, name: "Trip", enabled: false }],
    ["changes nothing for an empty change", {}, VOYAGE],
    ["removes the agent and the options for a null agent", { agent: null }, PLAIN],
    ["removes the options for another agent with no options", { agent: "codex" }, { ...PLAIN, agent: "codex" }],
    ["keeps the options for the same agent", { agent: "claude" }, VOYAGE],
    [
      "stores the new options of another agent",
      { agent: "codex", options: { model: "large" } },
      { ...PLAIN, agent: "codex", options: { model: "large" } },
    ],
    ["replaces the whole map of the options", { options: { model: "sonnet" } }, { ...VOYAGE, options: { model: "sonnet" } }],
    ["removes the options for null", { options: null }, { ...PLAIN, agent: "claude" }],
    ["removes the options for an empty map", { options: {} }, { ...PLAIN, agent: "claude" }],
  ])("%s", async (_description, change, expected) => {
    const { server } = await saga(VOYAGE);

    const response = await send(server, "PATCH", "/projects/SAGA/schedules/1", change);

    expect(response.status).toBe(200);
    const data = { tag: "SAGA", id: 1, ...expected, ...(expected.enabled && { next: VOYAGE_NEXT }) };
    await expect(success(response)).resolves.toEqual({ data, diagnostics: [] });
    await expect(stored(server)).resolves.toEqual(data);
  });

  it("gives each diagnostic one time", async () => {
    const { server } = await saga({ ...WATCH, color: "blue" });

    const { diagnostics } = await success(await send(server, "PATCH", "/projects/SAGA/schedules/1", { name: "Trip" }));

    expect(diagnostics.map(({ code }) => code)).toEqual(["schedule-key-unknown"]);
  });

  it.each<[string, object, object]>([
    ["null for a required field", VOYAGE, { name: null }],
    ["an invalid field", VOYAGE, { days: ["someday"] }],
    ["an unknown key", VOYAGE, { color: "blue" }],
    ["a tag", VOYAGE, { tag: "ACME" }],
    ["an id", VOYAGE, { id: 7 }],
    ["a next run", VOYAGE, { next: VOYAGE_NEXT }],
    ["a last run", VOYAGE, { last: WIRE_LAST }],
    ["options on a schedule with no agent", WATCH, { options: { model: "opus" } }],
    ["a null agent together with options", VOYAGE, { agent: null, options: { model: "opus" } }],
  ])("refuses %s, and leaves the file unchanged", async (_description, input, change) => {
    const { root, server } = await saga(input);
    const before = await readFile(schedulesFile(root), "utf8");

    const response = await send(server, "PATCH", "/projects/SAGA/schedules/1", change);

    expect(response.status).toBe(400);
    await expect(failure(response)).resolves.toMatchObject({ kind: "store", code: "schedule-change-invalid" });
    await expect(readFile(schedulesFile(root), "utf8")).resolves.toBe(before);
  });

  it.each<[string, object, object, string]>([
    ["for the stored agent", { ...WATCH, agent: "codex" }, { options: REFUSED.options }, REFUSED_MESSAGE],
    ["for the agent after the edit", VOYAGE, REFUSED, REFUSED_MESSAGE],
    ["that the file holds and the change states again", { ...WATCH, ...REFUSED }, { options: REFUSED.options }, REFUSED_MESSAGE],
    ["that the file holds and a change of the agent keeps", { ...WATCH, ...REFUSED }, { agent: "codex" }, REFUSED_MESSAGE],
    ["as a mode for claude", VOYAGE, { options: { mode: "auto" } }, MODE_MESSAGE],
    ["as a mode for codex", VOYAGE, { agent: "codex", options: { mode: "agent" } }, MODE_MESSAGE],
    ["as a mode that the file holds and the agent keeps", { ...WATCH, ...WITH_MODE }, { agent: "claude" }, MODE_MESSAGE],
  ])("refuses an option %s, and leaves the file unchanged", async (_description, input, change, message) => {
    const { root, server } = await saga(input);
    const before = await readFile(schedulesFile(root), "utf8");

    const response = await send(server, "PATCH", "/projects/SAGA/schedules/1", change);

    expect(response.status).toBe(422);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "option-refused", message });
    await expect(readFile(schedulesFile(root), "utf8")).resolves.toBe(before);
  });

  it.each<[string, object]>([
    ["an option that the start refuses", REFUSED],
    ["a mode", WITH_MODE],
  ])("renames and turns off a schedule whose file holds %s", async (_description, held) => {
    const { server } = await saga({ ...WATCH, ...held });

    const response = await send(server, "PATCH", "/projects/SAGA/schedules/1", { name: "Trip", enabled: false });

    expect(response.status).toBe(200);
    await expect(stored(server)).resolves.toEqual({ tag: "SAGA", id: 1, ...WATCH, ...held, name: "Trip", enabled: false });
  });
});

describe("DELETE /projects/{project}/schedules/{schedule}", () => {
  it.each<[string, object]>([
    ["a schedule", VOYAGE],
    ["an invalid entry that has the id", { name: "Unfinished" }],
  ])("removes %s and answers with its tag and id", async (_description, input) => {
    const { server } = await saga(input, WATCH);

    const response = await send(server, "DELETE", "/projects/SAGA/schedules/1");

    expect(response.status).toBe(200);
    await expect(success<ScheduleReceipt>(response)).resolves.toEqual({ data: { tag: "SAGA", id: 1 }, diagnostics: [] });
    await expect(success(await get(server, "/projects/SAGA/schedules"))).resolves.toEqual({
      data: [{ tag: "SAGA", id: 2, ...WATCH, next: WATCH_NEXT }],
      diagnostics: [],
    });
  });
});

describe("the run state behind the schedule routes", () => {
  const LIST = "/projects/SAGA/schedules";
  const ONE = "/projects/SAGA/schedules/1";
  const ENTRY = { since: OLD, rule: WATCH_RULE, last: LAST };

  type Running = { root: string; server: TestServer; lines: string[] };

  /** A daemon over `WATCH` as schedule 1 of SAGA, whose run state file holds `text`, and what it writes to stderr. */
  async function running(text = JSON.stringify({ 1: ENTRY })): Promise<Running> {
    const root = await projectsRoot("SAGA");
    await plantSchedules(root, "SAGA", WATCH);
    await plant(runsFile(root), text);
    const lines: string[] = [];
    const server = await serving(root, new WriteQueue(), () => {}, { write: (line: string) => lines.push(line) });
    return { root, server, lines };
  }

  it("gives the last run in the lists, the view and the answer of an edit", async () => {
    const { server } = await running();
    const expected = { tag: "SAGA", id: 1, ...WATCH, next: WATCH_NEXT, last: WIRE_LAST };

    for (const path of ["/schedules", LIST]) {
      await expect(success(await get(server, path))).resolves.toEqual({ data: [expected], diagnostics: [] });
    }
    await expect(success(await get(server, ONE))).resolves.toEqual({ data: expected, diagnostics: [] });
    await expect(success(await send(server, "PATCH", ONE, {}))).resolves.toEqual({ data: expected, diagnostics: [] });
  });

  it("starts at the create, also over an old entry with the same id", async () => {
    const { root, server } = await running(JSON.stringify({ 1: ENTRY, 2: ENTRY }));

    const response = await send(server, "POST", LIST, WATCH);

    await expect(success(response)).resolves.toEqual({
      data: { tag: "SAGA", id: 2, ...WATCH, next: WATCH_NEXT },
      diagnostics: [],
    });
    await expect(storedRuns(root)).resolves.toEqual({ 1: ENTRY, 2: { since: NOW, rule: WATCH_RULE } });
  });

  it.each<[string, object, object]>([
    ["starts again at an edit of the times, and keeps the last run", { times: ["09:00"] }, { since: NOW, rule: "on sun 09:00", last: LAST }],
    ["does not change at an edit of the name", { name: "Trip" }, ENTRY],
  ])("%s", async (_description, change, expected) => {
    const { root, server } = await running();

    expect((await send(server, "PATCH", ONE, change)).status).toBe(200);

    await expect(storedRuns(root)).resolves.toEqual({ 1: expected });
  });

  it("starts again at a turn on, and a schedule that is off has no next run", async () => {
    const { root, server } = await running(JSON.stringify({ 1: { ...ENTRY, rule: "off sun 00:00" } }));
    await plantSchedules(root, "SAGA", { ...WATCH, enabled: false });
    await expect(stored(server)).resolves.toEqual({ tag: "SAGA", id: 1, ...WATCH, enabled: false, last: WIRE_LAST });

    const response = await send(server, "PATCH", ONE, { enabled: true });

    expect((await success<Schedule>(response)).data.next).toBe(WATCH_NEXT);
    await expect(storedRuns(root)).resolves.toEqual({ 1: { since: NOW, rule: WATCH_RULE, last: LAST } });
  });

  it("loses the entry of a schedule that is deleted", async () => {
    const { root, server } = await running(JSON.stringify({ 1: ENTRY, 2: ENTRY }));

    expect((await send(server, "DELETE", ONE)).status).toBe(200);

    await expect(storedRuns(root)).resolves.toEqual({ 2: ENTRY });
  });

  it.each<[string, string, string, object | undefined, string[]]>([
    ["the list of all projects", "GET", "/schedules", undefined, ["schedules-unreadable"]],
    ["the list of the project", "GET", LIST, undefined, ["schedules-unreadable"]],
    ["the view", "GET", ONE, undefined, ["schedules-unreadable"]],
    ["the edit", "PATCH", ONE, { name: "Trip" }, ["schedules-unreadable"]],
    ["the create", "POST", LIST, WATCH, []],
    ["the delete", "DELETE", ONE, undefined, []],
  ])("that is damaged gives %s these diagnostics", async (_description, method, path, body, codes) => {
    const { server } = await running("{ 1");

    const { diagnostics } = await success(await send(server, method, path, body));

    expect(diagnostics.map(({ code }) => code)).toEqual(codes);
  });

  it.each<[string, string, string, object | undefined, string[]]>([
    ["a create", "POST", LIST, WATCH, []],
    ["an edit", "PATCH", ONE, { name: "Trip" }, ["schedules-unreadable"]],
  ])("that cannot be written does not refuse %s, and gives one line on stderr", async (_description, method, path, body, codes) => {
    const { root, server, lines } = await running();
    await rm(runsFile(root));
    await mkdir(runsFile(root));

    const response = await send(server, method, path, body);

    expect(response.status).toBe(200);
    const { data, diagnostics } = await success<Schedule>(response);
    expect(data.next).toBe(WATCH_NEXT);
    expect(diagnostics.map(({ code }) => code)).toEqual(codes);
    expect(lines).toEqual([
      expect.stringMatching(/^tasma-daemon: the run state of the schedules of project SAGA is not saved: EISDIR.*\n$/),
    ]);
  });
});

describe("the refusals the schedule routes share", () => {
  const LIST = "/projects/SAGA/schedules";
  const ONE = "/projects/SAGA/schedules/1";
  type Call = [method: string, path: string, body?: object];
  const project: Call[] = [["GET", LIST], ["POST", LIST, WATCH], ["GET", ONE], ["PATCH", ONE, { name: "Trip" }], ["DELETE", ONE]];
  const one = project.filter(([, path]) => path === ONE);

  it.each(project)("%s %s refuses a project that the tree does not hold, and an invalid tag", async (method, path, body) => {
    const { server } = await saga(WATCH);

    const missing = await send(server, method, path.replace("SAGA", "ACME"), body);
    expect(missing.status).toBe(404);
    await expect(failure(missing)).resolves.toMatchObject({ kind: "store", code: "project-not-found" });

    const invalid = await send(server, method, path.replace("SAGA", "no-tag"), body);
    expect(invalid.status).toBe(422);
    await expect(failure(invalid)).resolves.toMatchObject({ kind: "store", code: "project-invalid" });
  });

  it.each([["GET", "/schedules"] as Call, ...project])("%s %s refuses a query", async (method, path, body) => {
    const { root, server } = await saga(WATCH);
    const before = await readFile(schedulesFile(root), "utf8");

    const response = await send(server, method, `${path}?name=x`, body);

    expect(response.status).toBe(400);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "malformed-request" });
    await expect(readFile(schedulesFile(root), "utf8")).resolves.toBe(before);
  });

  it.each(one)("%s %s refuses an id that no schedule has, and a segment that is no integer", async (method, _path, body) => {
    const { server } = await saga(WATCH);

    for (const id of ["2", "0", "-1"]) {
      const response = await send(server, method, `${LIST}/${id}`, body);
      expect(response.status).toBe(404);
      await expect(failure(response)).resolves.toMatchObject({ kind: "store", code: "schedule-not-found" });
    }

    const response = await send(server, method, `${LIST}/first`, body);
    expect(response.status).toBe(400);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "malformed-request" });
  });

  it.each(project.slice(1))("%s %s refuses a broken file, and leaves it unchanged", async (method, path, body) => {
    const { root, server } = await saga();
    await plant(schedulesFile(root), BROKEN);

    const response = await send(server, method, path, body);

    expect(response.status).toBe(422);
    await expect(failure(response)).resolves.toMatchObject({
      kind: "store",
      code: "schedule-invalid",
      path: schedulesFile(root),
    });
    await expect(readFile(schedulesFile(root), "utf8")).resolves.toBe(BROKEN);
  });

  it.each(one.slice(0, 2))("%s %s refuses an invalid entry", async (method, path, body) => {
    const { server } = await saga({ name: "Unfinished" });

    const response = await send(server, method, path, body);

    expect(response.status).toBe(422);
    await expect(failure(response)).resolves.toMatchObject({ kind: "store", code: "schedule-invalid" });
  });

  it.each<Call>([["POST", LIST], ["PATCH", ONE]])("%s %s refuses a body that is no object", async (method, path) => {
    const { server } = await saga(WATCH);

    const response = await send(server, method, path, []);

    expect(response.status).toBe(400);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "malformed-request" });
  });
});

describe("the event of a schedule write", () => {
  const LIST = "/projects/SAGA/schedules";
  const ONE = "/projects/SAGA/schedules/1";

  /** A daemon over a project with one schedule, and the events its routes published. */
  async function published(): Promise<{ server: TestServer; events: FeedEvent[] }> {
    const root = await projectsRoot("SAGA");
    await plantSchedules(root, "SAGA", WATCH);
    const events: FeedEvent[] = [];
    return { server: await serving(root, new WriteQueue(), (event) => void events.push(event)), events };
  }

  it.each<[string, string, string, object | undefined]>([
    ["a create", "POST", LIST, VOYAGE],
    ["an edit", "PATCH", ONE, { name: "Trip" }],
    ["an edit that changes nothing", "PATCH", ONE, {}],
    ["a delete", "DELETE", ONE, undefined],
  ])("is sent one time for %s", async (_description, method, path, body) => {
    const { server, events } = await published();

    const response = await send(server, method, path, body);

    expect(response.status).toBe(200);
    expect(events).toEqual([{ kind: "schedule", tag: "SAGA" }]);
  });

  it.each<[string, string, string, object | undefined, number]>([
    ["a create", "POST", LIST, { ...WATCH, days: ["someday"] }, 400],
    ["an edit", "PATCH", ONE, { days: ["someday"] }, 400],
    ["a delete", "DELETE", `${LIST}/2`, undefined, 404],
  ])("is not sent for %s that is refused", async (_description, method, path, body, status) => {
    const { server, events } = await published();

    const response = await send(server, method, path, body);

    expect(response.status).toBe(status);
    expect(events).toEqual([]);
  });
});

describe("the turn of a schedule write", () => {
  it("keeps both of two edits of different fields that arrive together", async () => {
    const { server } = await saga(WATCH);

    const answers = await Promise.all([
      send(server, "PATCH", "/projects/SAGA/schedules/1", { name: "Trip" }),
      send(server, "PATCH", "/projects/SAGA/schedules/1", { enabled: false }),
    ]);

    expect(answers.map(({ status }) => status)).toEqual([200, 200]);
    await expect(stored(server)).resolves.toMatchObject({ name: "Trip", enabled: false });
  });

  it("gives two creates that arrive together different ids", async () => {
    const { server } = await saga();

    const answers = await Promise.all([VOYAGE, WATCH].map((input) => send(server, "POST", "/projects/SAGA/schedules", input)));

    const ids = await Promise.all(answers.map(async (answer) => (await success<Schedule>(answer)).data.id));
    expect(ids.sort()).toEqual([1, 2]);
    expect((await success<Schedule[]>(await get(server, "/projects/SAGA/schedules"))).data).toHaveLength(2);
  });

  it.each<[string, string, object | undefined]>([
    ["POST", "/projects/SAGA/schedules", WATCH],
    ["PATCH", "/projects/SAGA/schedules/1", { name: "Trip" }],
    ["DELETE", "/projects/SAGA/schedules/1", undefined],
  ])("makes a %s that waits behind a rename answer project-not-found, with no file in the old folder", async (method, path, body) => {
    const root = await projectsRoot("SAGA");
    await plantSchedules(root, "SAGA", WATCH);
    const writes = new RecordedQueue();
    const server = await serving(root, writes);
    const waiting = (count: number) =>
      until(() => writes.asked.filter((key) => key === "SAGA").length === count, `${count} writes asked for the turn`);

    // The rename and the write both wait behind this turn, in the order they arrive.
    let release!: () => void;
    const turn = writes.run("SAGA", () => new Promise<void>((resolve) => (release = resolve)));
    const renamed = send(server, "POST", "/projects/SAGA/rename", { tag: "NEW" });
    await waiting(2);
    const written = send(server, method, path, body);
    await waiting(3);
    release();
    await turn;

    expect((await renamed).status).toBe(200);
    const response = await written;
    expect(response.status).toBe(404);
    await expect(failure(response)).resolves.toMatchObject({ kind: "store", code: "project-not-found" });
    expect(existsSync(projectDir(root, "SAGA"))).toBe(false);
    expect((await success<Schedule[]>(await get(server, "/projects/NEW/schedules"))).data).toEqual([
      { tag: "NEW", id: 1, ...WATCH, next: WATCH_NEXT },
    ]);
  });
});
