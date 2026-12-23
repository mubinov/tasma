// The daemon as a process: what it takes to start one, what it takes to stop
// one, and the wiring that turns a signal into an exit code.
//
// The two are split because the sequence and the process are separable: the
// sequence takes its port, its tree, its environment and its error stream as
// arguments and installs no handler, and the wiring around it owns the
// arguments, the streams and the exit code.

import { randomBytes } from "node:crypto";
import { once } from "node:events";
import type { Server, ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { parseArgs } from "node:util";
import {
  openAgentCommands,
  openAgentDefaults,
  openAgentLimits,
  openAgentOptions,
  readContinueAfterLimit,
  readDefaultAgent,
  type TreeWatch,
  watchTree,
} from "@tasma/engine";
import { DAEMON_NAME, DEFAULT_DAEMON_HOST, printable } from "@tasma/protocol";
import type { DaemonRecord } from "@tasma/protocol";
import manifest from "../../../../package.json" with { type: "json" };
import type { AgentAdapter, AgentEnv } from "../agents/adapter.js";
import { claudeAdapter } from "../agents/claude.js";
import { codexAdapter } from "../agents/codex.js";
import { effectiveAgent } from "../agents/default-agent.js";
import { openAgentLimitState } from "../chats/agent-limits.js";
import { agentRoutes } from "../chats/agent-routes.js";
import { attachmentRoutes } from "../chats/attachment-routes.js";
import { idleLimit } from "../chats/idle.js";
import { createLimitContinue } from "../chats/limit-continue.js";
import { chatListRoutes, chatScan } from "../chats/list-routes.js";
import { createChatRegistry } from "../chats/registry.js";
import { chatRoutes } from "../chats/routes.js";
import { createChatRunner } from "../chats/runner.js";
import { createStepChats } from "../chats/start.js";
import { configRoutes } from "../config/routes.js";
import { createFeed, type Publish } from "../events/feed.js";
import { type Rescans, startRescans } from "../events/rescan.js";
import { eventRoutes } from "../events/routes.js";
import { createFileLister } from "../files/lister.js";
import { fileRoutes } from "../files/routes.js";
import { causeOf } from "../http/failure.js";
import { createDaemonServer } from "../http/server.js";
import { createProjectHost } from "../projects/host.js";
import type { ProjectHost } from "../projects/host.js";
import { projectRoutes } from "../projects/routes.js";
import { scheduleRoutes } from "../schedules/routes.js";
import { createScheduleRuns } from "../schedules/runs.js";
import { createScheduler } from "../schedules/scheduler.js";
import { createSetupChecks } from "../setup/checks.js";
import { setupRoutes } from "../setup/routes.js";
import { createSkillInstaller } from "../setup/skill-install.js";
import { taskRoutes } from "../tasks/routes.js";
import { WriteQueue } from "../tasks/serialize.js";
import { workflowRoutes } from "../workflows/routes.js";
import { resolveDaemonPort } from "./port.js";
import { daemonUrl, PROBE_BUDGET_TEXT, type Probed, probeDaemon } from "./probe.js";
import { claimRecord, readRecord, recordPath, removeRecord } from "./record.js";

/** How long a shutdown waits for requests already running before it closes their connections. */
const DRAIN_MS = 5000;

const TOKEN_BYTES = 32;

/** The signals a shutdown answers. A closed terminal sends `SIGHUP`, whose default ends the process outright. */
const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"] as const;

/** The agents that a chat can run. The agent mode of `main.ts` serves the ones with `serve`. */
export const AGENT_ADAPTERS: readonly AgentAdapter[] = [claudeAdapter, codexAdapter];

/**
 * What a start came to. The started arm carries the host as well as the stop
 * handle, so a caller can prove the shutdown closed it; nothing in this module
 * reads it.
 *
 * The daemon has two exit codes and no more. Zero means a Tasma daemon is
 * serving, whether this process started it or stood down to one already there;
 * one means none is. A daemon found through the record or the claim serves this
 * tree; one found holding the requested port answers for that port alone, since
 * `Health` states a name, a version and a user id, and no tree.
 */
export type Start
  = | { started: true; url: string; host: ProjectHost; stop: () => Promise<void> }
    | { started: false; code: number; message: string };

/** Anything a byte can be written to. Structural, so a test collects what a stream would print. */
export type Sink = { write(text: string): unknown };

export type DaemonIo = { stdout: Sink; stderr: Sink };

/** One line under the daemon's name, carrying nothing a reader of it acts on. */
function line(text: string): string {
  return `${DAEMON_NAME}: ${printable(text)}\n`;
}

/**
 * Binds the port, resolving on the event and rejecting on the fault. The fault
 * listener is attached whichever way it goes, which is also what stops a bind
 * failure reaching the process-level hooks as an uncaught exception.
 */
async function bind(server: Server, port: number): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.once("listening", () => {
      server.removeListener("error", reject);
      resolve();
    });
    server.listen(port, DEFAULT_DAEMON_HOST);
  });
}

type Refusal = Extract<Start, { started: false }>;

/**
 * What a listen fault comes to: a daemon of this user already on the port,
 * another process on it, or a port that is unusable. With `fallback`, a holder
 * that replies and is not a daemon of this user gives the port up for a free
 * one, and the answer names the holder.
 */
async function bindFailure(error: unknown, port: number, fallback: boolean): Promise<Refusal | { holder: string }> {
  if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") {
    return { started: false, code: 1, message: `port ${port} cannot be bound: ${causeOf(error)}` };
  }

  // Something took the port between the probe and the bind. Which process it is
  // decides the answer, so the port is probed once.
  switch (await probeDaemon(port)) {
    case "mine":
      return { started: false, code: 0, message: `a daemon is already serving at ${daemonUrl(port)}` };
    case "late":
      return {
        started: false,
        code: 1,
        message: `port ${port} is held by a process that did not answer within ${PROBE_BUDGET_TEXT}`,
      };
    case "foreign":
      return fallback
        ? { holder: "the daemon of another OS user" }
        : { started: false, code: 1, message: `the daemon of another OS user holds port ${port}` };
    case "none":
      return fallback ? { holder: "another process" } : { started: false, code: 1, message: `another process holds port ${port}` };
  }
}

/**
 * Whether the claim counts the port of a record as a daemon that holds the
 * tree. A late reply counts, so a daemon of this user that replies slowly keeps
 * its record.
 */
export function holdsTree(found: Probed): boolean {
  return found === "mine" || found === "late";
}

/**
 * Stops the server answering, waiting `drainMs` for the requests already running
 * and then closing what is left.
 *
 * An idle keep-alive socket carries no request, so it is closed at once and the
 * wait is only ever on work that is actually running. The timer is cleared on
 * the other outcome, so it never holds the loop open.
 */
async function drain(server: Server, drainMs: number): Promise<void> {
  const closed = once(server, "close");
  server.close();
  server.closeIdleConnections();
  const timer = setTimeout(() => server.closeAllConnections(), drainMs);

  try {
    await closed;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The connections of the server. After `closeAfterEachReply`, every reply
 * whose head is not written yet closes its connection, the replies of the
 * released held reads among them.
 *
 * A released held read writes its reply after `drain` has closed the idle
 * connections, and a kept-alive connection takes new requests after
 * `server.close()`; under Bun, `drain` finds no connection to close at all. A
 * reply that closes its own connection ends it in both runtimes.
 *
 * The header goes on as the head is written, so nothing keeps a reference to a
 * reply: Bun emits no `close` for a reply whose client left before the answer.
 * The listener runs before the server's own, so it also sees the replies the
 * server writes before a handler runs.
 */
function connectionsOf(server: Server): { closeAfterEachReply(): void } {
  let closing = false;

  server.prependListener("request", (_request, response: ServerResponse) => {
    const writeHead = response.writeHead.bind(response) as (...args: unknown[]) => ServerResponse;
    response.writeHead = (...args: unknown[]) => {
      if (closing) response.setHeader("connection", "close");
      return writeHead(...args);
    };
  });

  return {
    closeAfterEachReply() {
      closing = true;
    },
  };
}

/**
 * One daemon over one tree.
 *
 * The order is the design. The probe precedes the bind, so a daemon holding
 * another port is still found; the bind precedes the claim, so the record only
 * ever describes a daemon that holds a port.
 *
 * The requested port does not enter the probe. A daemon answering on the
 * recorded port ends the start whether or not another port was asked for,
 * because the rule is one daemon per tree and not one daemon per port: the write
 * queue that orders overlapping writes is per process, so two processes over one
 * tree would order nothing.
 */
export async function startDaemon(options: {
  port: number;
  /** Whether a free port replaces `port` when a process other than a daemon of this user holds it. */
  fallback?: boolean;
  root?: string;
  /** How long the shutdown waits for requests already running, in milliseconds. */
  drainMs?: number;
  /** The environment of the daemon, which the agent of each chat inherits. */
  env?: AgentEnv;
  /** Where a fault of a chat log is reported. */
  stderr?: Sink;
  /** How often the chats to continue after a usage limit are checked, in milliseconds. */
  continueTickMs?: number;
}): Promise<Start> {
  const { port, fallback = false, root, env = {}, stderr, continueTickMs } = options;
  const drainMs = options.drainMs ?? DRAIN_MS;
  const pid = process.pid;

  const record = await readRecord(root);

  // The recorded process id is never consulted, which is what makes process-id
  // reuse unable to mislead the answer.
  // A daemon of another user, or nothing, at the port of the record makes it stale.
  if (record !== undefined) {
    const found = await probeDaemon(record.port);
    const url = daemonUrl(record.port);

    if (found === "mine") {
      return { started: false, code: 0, message: `a daemon is already serving this tree at ${url}` };
    }
    if (found === "late") {
      const message = `the daemon at ${url} that ${recordPath(root)} names did not answer within ${PROBE_BUDGET_TEXT}`;

      return { started: false, code: 1, message };
    }
  }

  // New at each start: a listener that took a free port and was sent the token
  // of a run holds nothing once the next run starts.
  const token = randomBytes(TOKEN_BYTES).toString("hex");
  const feed = createFeed();
  const { publish } = feed;
  const host = createProjectHost({ root, publish });
  const writes = new WriteQueue();
  // Bound once the module that continues chats after a usage limit exists, which needs the registry.
  const continues: { note?: Publish } = {};
  const publishChat: Publish = (event) => {
    publish(event);
    continues.note?.(event);
  };
  const chats = createChatRegistry({ root, host, writes, publish: publishChat, stderr });
  const defaults = openAgentDefaults(root);
  const agentOptions = openAgentOptions(root);
  const agentCommands = openAgentCommands(root);
  const agentLimits = await openAgentLimitState({ store: openAgentLimits(root), stderr });
  const adapters = AGENT_ADAPTERS;
  const runner = createChatRunner({
    root,
    chats,
    adapters,
    env,
    idleLimit: idleLimit({ root, host }),
    stderr,
    defaults,
    agentOptions,
    agentCommands,
    publish,
    agentLimits,
  });
  const offered = adapters.map((adapter) => adapter.agent);
  const agent = () => effectiveAgent({
    offered,
    stored: () => readDefaultAgent(root),
    ready: (one) => runner.ready(one),
  });
  const { scan } = chatScan({ root, host, chats });
  const limitContinue = createLimitContinue({
    chats,
    runner,
    scan: () => scan(),
    enabled: () => readContinueAfterLimit(root),
    tickMs: continueTickMs,
    stderr,
  });
  continues.note = (event) => limitContinue.note(event);
  const starts = createStepChats({
    root,
    host,
    chats,
    runner,
    agent,
    offered,
    unavailable: (one) => runner.unavailable(one),
  });
  const setup = createSetupChecks({ root, host, adapters, env, limitOf: (one) => agentLimits.limitOf(one) });
  const installer = createSkillInstaller({ adapters, env });
  const lister = createFileLister();
  const scheduleRuns = createScheduleRuns({ root });
  const scheduler = createScheduler({ root, host, writes, runs: scheduleRuns, chats, starts, publish, stderr });
  const entries = [
    ...projectRoutes(host, writes, chats),
    ...scheduleRoutes({ root, writes, publish, runs: scheduleRuns, stderr }),
    ...fileRoutes({ root, host, lister }),
    ...taskRoutes(host, { writes, chats }),
    ...chatRoutes(chats, runner, starts),
    ...attachmentRoutes({ root }),
    ...chatListRoutes({ root, host, chats }),
    ...agentRoutes({
      options: agentOptions,
      commands: agentCommands,
      defaults,
      refresh: (agent, entry) => runner.refreshOptions(agent, entry),
    }),
    ...workflowRoutes({ root, writes, publish, agents: offered }),
    ...configRoutes({ root, writes, publish, agents: offered }),
    ...setupRoutes(setup, installer),
    ...eventRoutes(feed),
  ];
  let server = createDaemonServer(entries, { token });
  let connections = connectionsOf(server);
  // Taken only by a daemon whose claim worked; one that stands down to another watches nothing.
  const watching: { tree?: TreeWatch; rescans?: Rescans } = {};

  async function closeServing(): Promise<void> {
    limitContinue.close();
    const schedulerClosed = scheduler.close();
    // Before the holds close, so the reply of each released held read closes its connection.
    connections.closeAfterEachReply();
    feed.close();
    chats.close();
    // Before the drain, so that a start, a setup read that waits for the login shell,
    // a skill install or the walk of a file list does not hold it.
    runner.stopStarts();
    setup.stop();
    installer.stop();
    lister.stop();
    await drain(server, drainMs);
    // Before the record goes: the next daemon can write the same run state.
    await schedulerClosed;
    // The daemon never calls process.exit, so an agent process or an index left
    // open would hold its pipes or its watch handle and the process would never
    // end.
    await runner.close();
    // Before the host, because a tick repairs through it.
    await watching.rescans?.close();
    await watching.tree?.close();
    await host.close();
  }

  const boundPort = () => (server.address() as AddressInfo).port;

  /** Binds `at`, or a free port where `bindFailure` allows it, and answers the refusal that ends the start. */
  async function listen(at: number, mayFallBack: boolean): Promise<Refusal | undefined> {
    try {
      await bind(server, at);

      return undefined;
    } catch (error) {
      const failure = await bindFailure(error, at, mayFallBack);
      if ("message" in failure) return failure;

      // A new server: the shipped daemon runs under Bun, where a second `listen`
      // on a server whose bind failed is not reliable.
      server = createDaemonServer(entries, { token });
      connections = connectionsOf(server);
      const refused = await listen(0, false);
      if (refused === undefined) {
        stderr?.write(line(`port ${at} is held by ${failure.holder}, so this daemon listens on port ${boundPort()}`));
      }

      return refused;
    }
  }

  const refused = await listen(port, fallback);

  if (refused !== undefined) {
    await host.close();

    return refused;
  }

  // The port the server reports rather than the one that was asked for, so a
  // start on port zero records the number the operating system chose.
  const mine: DaemonRecord = { port: boundPort(), pid, token };

  // A record naming the port this process holds describes no other daemon: the
  // probe would be answered by this process itself, and a record an ungraceful
  // death left behind would then stop the daemon starting for good.
  const elsewhere = async (candidate: number) => candidate !== mine.port && holdsTree(await probeDaemon(candidate));

  let held: DaemonRecord | undefined;

  try {
    held = await claimRecord(root, mine, elsewhere);
  } catch (error) {
    // Not passed over: a daemon nothing can find is worse than no daemon.
    await closeServing();

    return { started: false, code: 1, message: `${recordPath(root)} cannot be written: ${causeOf(error)}` };
  }

  if (held !== undefined) {
    // Another start took the tree between the probe and the claim. Its record
    // stands, so this one closes without touching it.
    await closeServing();

    return { started: false, code: 0, message: `a daemon is already serving this tree at ${daemonUrl(held.port)}` };
  }

  watching.tree = await watchTree({ root, onChange: publish });
  watching.rescans = startRescans({ feed, tree: watching.tree, host });
  limitContinue.start();
  scheduler.start();

  let stopping: Promise<void> | undefined;

  async function shutDown(): Promise<void> {
    await closeServing();
    await removeRecord(root, pid);
  }

  return {
    started: true,
    url: daemonUrl(mine.port),
    host,
    // A second call joins the first rather than starting another shutdown.
    stop: () => (stopping ??= shutDown()),
  };
}

/**
 * Holds until a signal or a fault ends the daemon, and answers the code that end
 * carries.
 *
 * The handlers stand until the shutdown has run, and a second end reaches the
 * guard instead: removing the last listener of a signal restores Node's own
 * disposition for it, so a terminal's second Ctrl-C during the drain would
 * otherwise end the process outright, leaving the indexes open and the record
 * behind. A shutdown that itself throws resolves here rather than escaping as a
 * rejection nothing is left to catch.
 */
function holdUntilStopped(stop: () => Promise<void>, io: DaemonIo): Promise<number> {
  return new Promise<number>((resolve) => {
    let ending = false;

    function remove(): void {
      for (const signal of SIGNALS) process.off(signal, onSignal);
      process.off("uncaughtException", onFault);
      process.off("unhandledRejection", onFault);
    }

    function ended(code: number): void {
      remove();
      resolve(code);
    }

    function end(code: number, fault?: string): void {
      if (ending) return;

      ending = true;
      if (fault !== undefined) io.stderr.write(fault);

      stop().then(
        () => ended(code),
        (error: unknown) => {
          io.stderr.write(line(causeOf(error)));
          ended(1);
        },
      );
    }

    function onSignal(): void {
      end(0);
    }

    function onFault(error: unknown): void {
      end(1, line(causeOf(error)));
    }

    for (const signal of SIGNALS) process.on(signal, onSignal);
    process.on("uncaughtException", onFault);
    process.on("unhandledRejection", onFault);
  });
}

/**
 * The whole daemon: arguments in, exit code out, every byte through `io` and
 * every variable through `env`.
 *
 * `root` is the tree, defaulting to the one the engine expands. It is a
 * parameter rather than an option because no user names another tree.
 */
export async function runDaemon(
  argv: string[],
  io: DaemonIo,
  env: Record<string, string | undefined>,
  root?: string,
): Promise<number> {
  let resolved: { port: number; isDefault: boolean };

  try {
    const { values } = parseArgs({ args: argv, strict: true, options: { port: { type: "string" } } });
    resolved = resolveDaemonPort(values.port, env);
  } catch (error) {
    io.stderr.write(line(causeOf(error)));

    return 1;
  }

  const start = await startDaemon({ port: resolved.port, fallback: resolved.isDefault, root, env, stderr: io.stderr });

  if (!start.started) {
    io.stderr.write(line(start.message));

    return start.code;
  }

  // The handlers are installed in the same tick this line is written, so a
  // caller that reads the address and signals at once reaches a daemon that
  // answers.
  io.stdout.write(`${DAEMON_NAME} ${manifest.version} at ${start.url}\n`);

  return holdUntilStopped(start.stop, io);
}
