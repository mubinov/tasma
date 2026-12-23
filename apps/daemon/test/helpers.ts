import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, onTestFinished } from "vitest";
import { writeAttachment } from "@tasma/engine";
import type { IndexedProject } from "@tasma/engine";
import { attachmentKind, DAEMON_RECORD_FILE } from "@tasma/protocol";
import type { ChatEvent, ChatFile, DaemonRecord, Diagnostic, Failure } from "@tasma/protocol";
import type { AgentEnv } from "../src/agents/adapter.js";
import { REMOVED_VARIABLES } from "../src/agents/process.js";
import type { AnyLiveChat } from "../src/chats/registry.js";
import { DaemonError } from "../src/http/failure.js";
import { readHealth } from "../src/http/health.js";
import type { AnyRouteEntry, RouteEntry } from "../src/http/router.js";
import { createDaemonServer } from "../src/http/server.js";
import type { DaemonServerOptions } from "../src/http/server.js";
import { createProjectHost } from "../src/projects/host.js";
import type { ProjectHost } from "../src/projects/host.js";

export type TestServer = { url: string; token: string; close(): Promise<void> };

/** The stamp every planted file carries, so a test asserts against a known value. */
export const TIMESTAMP = "2026-01-01T00:00:00+03:00";

/** Each variable that `childEnv` removes, with a value. */
export const SESSION_ENV: Record<string, string> = Object.fromEntries(REMOVED_VARIABLES.map((name) => [name, "1"]));

/**
 * A daemon listening on a port the operating system issued, so parallel test
 * files never collide. It is closed when the test ends, whether or not the test
 * closes it itself.
 */
export async function startTestServer(
  entries: AnyRouteEntry[],
  options?: Omit<DaemonServerOptions, "token">,
): Promise<TestServer> {
  const token = randomBytes(32).toString("hex");
  const server = createDaemonServer(entries, { ...options, token });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");

  let closed = false;
  async function close(): Promise<void> {
    if (closed) return;
    closed = true;
    // An idle keep-alive socket would hold the run open past the test, and
    // `close` returns the server rather than a promise, so the wait is the event.
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  }
  onTestFinished(close);

  const { port } = server.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, token, close };
}

/** The header that carries a daemon token. */
export function bearer(token: string): { authorization: string } {
  return { authorization: `Bearer ${token}` };
}

/** A read from a test server, carrying its token. */
export async function get(server: TestServer, path: string): Promise<Response> {
  return fetch(`${server.url}${path}`, { headers: bearer(server.token) });
}

/** A `HEAD` request to a test server, carrying its token. */
export async function head(server: TestServer, path: string): Promise<Response> {
  return fetch(`${server.url}${path}`, { method: "HEAD", headers: bearer(server.token) });
}

/**
 * A daemon serving the routes one module declares over a tree, with the host
 * they were built over. Both are closed when the test ends.
 */
export async function serving(root: string, routesOf: (host: ProjectHost) => RouteEntry[]): Promise<TestServer> {
  const host = createProjectHost({ root });
  onTestFinished(() => host.close());
  return startTestServer(routesOf(host));
}

/** One request to a test server, with its token and the media type every write route requires. */
export async function send(server: TestServer, method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(`${server.url}${path}`, {
    method,
    headers: { "content-type": "application/json", ...bearer(server.token) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

/** The two fields a success carries, without the flag every one of them repeats. */
export async function success<T>(response: Response): Promise<{ data: T; diagnostics: Diagnostic[] }> {
  const { data, diagnostics } = (await response.json()) as { data: T; diagnostics: Diagnostic[] };
  return { data, diagnostics };
}

/**
 * The refusal one response carries, having read the flag that states there is
 * one, so a test asserts the kind and the code rather than the text.
 */
export async function failure(response: Response): Promise<Failure> {
  const body = (await response.json()) as { ok: boolean; error: Failure };
  expect(body.ok).toBe(false);
  return body.error;
}

/** The refusal a call raised, so a test asserts on the code rather than on the text. */
export function refused(run: () => unknown): DaemonError {
  try {
    run();
  } catch (error) {
    if (error instanceof DaemonError) return error;
    throw error;
  }
  throw new Error("the call was not refused");
}

/**
 * A temp `<root>` holding one project directory per tag, removed when the test
 * ends. The engine's own test helpers are test code of another vitest project
 * and are not exported, so the tree a daemon test needs is built here.
 */
export async function projectsRoot(...tags: string[]): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "tasma-daemon-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  for (const tag of tags) await mkdir(projectDir(root, tag), { recursive: true });
  return root;
}

/** A directory a project can stand for, outside the tree that registers it. */
export async function target(): Promise<string> {
  const path = join(await projectsRoot(), "saga");
  await mkdir(path);
  return path;
}

/**
 * The environment of a daemon on which no agent is ready: no agent is on PATH
 * and the login shell fails.
 */
export async function noAgentEnv(): Promise<AgentEnv> {
  const home = await target();
  const shell = join(home, "shell");
  await writeFile(shell, "#!/bin/sh\nexit 1\n");
  await chmod(shell, 0o755);
  return { SHELL: shell, HOME: home, PATH: "" };
}

/** A record standing under the name a claim takes, as a daemon that is gone left one. */
export async function seedRecord(root: string, record: DaemonRecord): Promise<void> {
  await writeFile(join(root, DAEMON_RECORD_FILE), JSON.stringify(record), "utf8");
}

export function projectDir(root: string, tag: string): string {
  return join(root, "projects", tag);
}

export function projectConfig(root: string, tag: string): string {
  return join(projectDir(root, tag), "config.yml");
}

export function userConfig(root: string): string {
  return join(root, "config.yml");
}

export function tasksDir(root: string, tag: string): string {
  return join(projectDir(root, tag), "tasks");
}

export function taskFile(root: string, tag: string, id: string): string {
  return join(tasksDir(root, tag), `${id}.md`);
}

export function chatFolder(root: string, tag: string, digits: string, chat: number): string {
  return join(projectDir(root, tag), "chats", digits, String(chat));
}

export function logFile(root: string, tag: string, digits: string, chat: number): string {
  return join(chatFolder(root, tag, digits, chat), "events.jsonl");
}

export function projectChatFolder(root: string, tag: string, chat: number): string {
  return join(projectDir(root, tag), "chats", "project", String(chat));
}

export function projectLogFile(root: string, tag: string, chat: number): string {
  return join(projectChatFolder(root, tag, chat), "events.jsonl");
}

/** The files of a `user` event. */
export function filesOf(event: ChatEvent | undefined): ChatFile[] {
  if (event?.kind !== "user" || event.files === undefined) throw new Error("the event is no user event with files");
  return event.files;
}

/** The bytes of each file in the `attachments` folder of the chat in `folder`, in order. */
export function storedBytes(folder: string, files: readonly ChatFile[]): Promise<Buffer[]> {
  return Promise.all(files.map((file) => readFile(join(folder, "attachments", file.id, file.name))));
}

/** Writes a file, creating the directories above it. */
export async function plant(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, "utf8");
}

/** A chat as the engine writes one: its record, and a log of the events in order. */
export async function plantChat(
  root: string,
  place: { tag: string; digits: string; chat: number },
  record: { step?: string; created?: string; agent?: string; folder?: string; session?: string } = {},
  events: ChatEvent[] = [],
): Promise<void> {
  const { tag, digits, chat } = place;
  const stored = { step: "dev:build", agent: "claude", folder: "/srv/alpha", created: TIMESTAMP, ...record };
  await plant(join(chatFolder(root, tag, digits, chat), "chat.json"), JSON.stringify(stored));
  await plant(logFile(root, tag, digits, chat), logLines(events));
}

/**
 * A project chat as the engine writes one: its record, and a log of the events
 * in order. `at` is the time of every entry.
 */
export async function plantProjectChat(
  root: string,
  place: { tag: string; chat: number },
  events: ChatEvent[] = [],
  fields: {
    title?: string;
    created?: string;
    seen?: number;
    inactive?: number;
    at?: string;
    agent?: string;
    folder?: string;
    session?: string;
    limitResetsAt?: string;
  } = {},
): Promise<void> {
  const { tag, chat } = place;
  const { at, ...record } = fields;
  const stored = { title: "Planted", agent: "claude", folder: "/srv/alpha", created: TIMESTAMP, ...record };
  await plant(join(projectChatFolder(root, tag, chat), "chat.json"), JSON.stringify(stored));
  await plant(projectLogFile(root, tag, chat), logLines(events, at));
}

function logLines(events: ChatEvent[], at = TIMESTAMP): string {
  return events.map((event, index) => `${JSON.stringify({ seq: index + 1, at, event })}\n`).join("");
}

// The workflow planters below carry the names the engine's own test helpers
// use, so one thing is not named twice across the two suites.

/** The built-in tree the workflows of one test stand in. */
function workflowsDir(root: string): string {
  return join(root, "workflows");
}

export function workflowDir(root: string, name: string): string {
  return join(workflowsDir(root), name);
}

export function workflowFile(root: string, name: string): string {
  return join(workflowDir(root, name), "workflow.yml");
}

/** Writes `workflow.yml` of one workflow, creating the directories above it. */
export async function plantWorkflow(root: string, name: string, text: string): Promise<void> {
  await plant(workflowFile(root, name), text);
}

/**
 * A workflow file declaring one step per name, each owned by an agent and with a
 * file beside it under `steps/`.
 */
export function stepsOnly(...names: string[]): string {
  const lines = names.map((name) => `  - {name: "${name}", file: steps/${name.replace(":", "-")}.md, owner: agent}`);
  return `steps:\n${lines.join("\n")}\n`;
}

/** The path the file of one step of `stepsOnly` stands under. */
export function stepFile(root: string, workflow: string, step: string): string {
  return join(workflowDir(root, workflow), "steps", `${step.replace(":", "-")}.md`);
}

/** A workflow whose steps each have a file on disk. */
export async function plantSteps(root: string, name: string, ...steps: string[]): Promise<void> {
  await plantWorkflow(root, name, stepsOnly(...steps));
  for (const step of steps) await plant(stepFile(root, name, step), `Do ${step}.\n`);
}

/** A task file as a hand edit or an earlier write leaves it. */
export function taskText(id: string, title = "Planted", status = "To Do"): string {
  return `---
id: ${id}
title: ${title}
status: ${status}
created: "${TIMESTAMP}"
updated: "${TIMESTAMP}"
next_comment_id: 1
---

Body.
`;
}

/** The task file of `taskText` that follows `workflow`, at `step` when one is given. */
export function onWorkflow(id: string, workflow: string, step?: string): string {
  const fields = step === undefined ? `workflow: ${workflow}\n` : `workflow: ${workflow}\nstep: ${step}\n`;
  return taskText(id).replace("status: To Do\n", `status: To Do\n${fields}`);
}

/**
 * A task file carrying two comments: one written inline with an author, one
 * written as a block with every optional marker field. The first body holds
 * multi-byte characters, so a size measured in bytes differs from one measured
 * in characters.
 */
export function taskWithComments(id: string): string {
  return `---
id: ${id}
title: Planted
status: To Do
created: "${TIMESTAMP}"
updated: "${TIMESTAMP}"
next_comment_id: 3
---

Body.

<!-- task:comment {id: 1, title: "First", created: "${TIMESTAMP}", author: alice} -->

Ünïcödé.

<!-- task:comment
id: 2
title: "Second"
created: "${TIMESTAMP}"
updated: "${TIMESTAMP}"
collapsed: true
custom: {round: 2}
-->

Second body.
`;
}

/**
 * Waits until the index of one project has dropped the tasks directory it was
 * holding, which is the loss a host reports as the flag going down.
 *
 * The report that clears the flag is the one that empties the index, so what the
 * index holds is what a test can watch the flag by. Reading it through the host
 * would run a repair instead.
 *
 * The tasks directory is removed once and never comes back, because its return
 * starts a repair. A scratch file in the project folder repeats the change: the
 * project watch reads the tasks name again at each event.
 */
export async function loseTasks(root: string, tag: string, index: IndexedProject): Promise<void> {
  await rm(tasksDir(root, tag), { recursive: true, force: true });
  await until(() => index.query().entries.length === 0, "the index dropped what it held", nudge(projectDir(root, tag)));
}

/**
 * A change of one folder that a test makes again at each call, as the change an
 * `until` repeats: a scratch file whose content differs each time.
 */
export function nudge(directory: string): () => Promise<void> {
  let round = 0;
  return () => writeFile(join(directory, "scratch"), String(++round));
}

/**
 * Waits until the expectation holds, so a test never waits a fixed interval.
 *
 * `change` is the change the expectation waits on, and it is made again every so
 * often while the wait runs: a watch of the operating system can drop the first
 * changes that follow it, and under load it drops them for seconds. Repeating
 * the change keeps the test about the event that arrives rather than about the
 * moment the watch became live.
 *
 * `every` is the time in ms between two calls of `change`. A `change` that
 * writes to the disk needs the default: faster writes keep the debounce of a
 * watcher from ending.
 */
export async function until(
  holds: () => boolean,
  what: string,
  change?: () => Promise<unknown>,
  every = 250,
): Promise<void> {
  const timeout = 5000;
  const deadline = Date.now() + timeout;
  let again = 0;
  while (!holds()) {
    if (Date.now() > deadline) throw new Error(`${what} did not happen within ${timeout} ms`);
    if (change !== undefined && Date.now() >= again) {
      again = Date.now() + every;
      await change();
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Waits until the file holds a process id, and gives the id. A shell creates the file before it writes to it. */
export async function untilPid(path: string, what: string): Promise<number> {
  let pid = 0;
  await until(() => {
    pid = existsSync(path) ? Number(readFileSync(path, "utf8")) : 0;
    return Number.isInteger(pid) && pid > 0;
  }, what);
  return pid;
}

export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Waits until each process whose id is in a file of `out` is gone. */
export async function untilGone(out: string, ...names: string[]): Promise<void> {
  const pids = await Promise.all(names.map((name) => untilPid(join(out, name), `${name} wrote its process id`)));
  await until(() => !pids.some(alive), `processes ${pids.join(", ")} are gone`);
}

export async function logOf(live: AnyLiveChat): Promise<ChatEvent[]> {
  return (await live.read(0)).map((entry) => entry.event);
}

/** Stores a file in chat 1 of ALPHA-1, and gives it as the `user` event names it. */
export async function storeFile(root: string, name: string, bytes: Uint8Array): Promise<ChatFile> {
  const stored = await writeAttachment({ project: "ALPHA", root }, "ALPHA-1", 1, { name, bytes });
  return { ...attachmentKind(bytes)!, id: stored.id, name: stored.name, size: bytes.length };
}

/** Waits until the log of the chat ends with an event of `kind`, and gives the events. */
export async function logUntil(live: AnyLiveChat, kind: ChatEvent["kind"]): Promise<ChatEvent[]> {
  let seen: ChatEvent[] = [];
  await until(() => seen.at(-1)?.kind === kind, `the log ends with ${kind}`, async () => {
    seen = await logOf(live);
  }, 5);
  return seen;
}

/** The `request` of each permission request and question of the log, in log order. */
export function requestsOf(log: ChatEvent[]): string[] {
  return log.flatMap((event) => (event.kind === "permission" || event.kind === "question" ? [event.request] : []));
}

/** Whether a promise is still pending after a short wait. */
export async function stillPending(promise: Promise<unknown>): Promise<boolean> {
  const marker = Symbol("pending");
  const winner = await Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(marker), 50))]);
  return winner === marker;
}

/**
 * A port held by a process that is not a Tasma daemon, answering one body to
 * every call. `startTestServer` cannot stand in for one: it goes through
 * `createDaemonServer`, which prepends the real health route unconditionally.
 *
 * Node drops the body for a status that carries none, such as 204.
 */
export async function foreignPort(body: string, status = 200): Promise<number> {
  return listening(createServer((_request, response) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(body);
  }));
}

/** A user id that is not the one of this process. */
export const OTHER_UID = process.getuid!() + 1;

/** A port where a fake daemon answers health with the answer of this daemon, `fields` replacing its own. */
export async function fakeDaemonPort(fields: Record<string, unknown>): Promise<number> {
  const { data } = await readHealth();

  return foreignPort(JSON.stringify({ ok: true, data: { ...data, ...fields }, diagnostics: [] }));
}

/** A port held by a process that accepts each call and never replies. */
export async function stalledPort(): Promise<number> {
  return listening(createServer(() => undefined));
}

/** The port of a server on a free port, closed when the test ends. */
export async function listening(server: Server): Promise<number> {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  onTestFinished(async () => {
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  });

  return (server.address() as AddressInfo).port;
}

/** A port nothing listens on: taken by a server, then given back. */
export async function freePort(): Promise<number> {
  const server = createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");

  return port;
}
