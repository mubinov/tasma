// Whether the setup of Tasma on this machine is complete. Start mode reads the
// tree and looks for the skill of each agent, where one agent with the skill
// is enough: while one agent has it in a fixed path, the read runs no process,
// and else the first agent that passes ends the checks of the others. Each
// agent with no pass then gives `not-run`. Full mode also reads the login
// shell and asks each agent.

import { stat } from "node:fs/promises";
import { delimiter, isAbsolute, join } from "node:path";
import { openProject, readDefaultAgent } from "@tasma/engine";
import {
  isAgentReady,
  type AgentSetup,
  type ChatAgent,
  type ChatLimit,
  type SetupCheck,
  type SetupStatus,
} from "@tasma/protocol";
import type { AgentAdapter, AgentEnv } from "../agents/adapter.js";
import { effectiveAgent } from "../agents/default-agent.js";
import { isExecutableFile } from "../agents/process.js";
import { readShellEnv } from "../agents/shell-env.js";
import type { ShellEnv } from "../agents/shell-env.js";
import { causeOf } from "../http/failure.js";
import type { ProjectHost } from "../projects/host.js";

export type SetupOptions = { full: boolean; skipSkill: boolean };

export type SetupChecks = {
  /** Never rejects: a check that fails gives `fail` or `unknown`. */
  status(options: SetupOptions): Promise<SetupStatus>;
  /** Ends the shell reads and the agent checks that run, so a request does not hold the daemon stop. */
  stop(): void;
};

type Installed = { check: "pass"; env: AgentEnv } | { check: "fail" | "unknown" | "not-run" };

type SkillFile = "found" | "missing" | "unread";

/** The tags of the tree, or `undefined` when the tree cannot be read. */
async function readTags(host: ProjectHost): Promise<string[] | undefined> {
  try {
    return await host.tags();
  } catch {
    return undefined;
  }
}

function projectCheck(tags: string[] | undefined): SetupCheck {
  if (tags === undefined) return "unknown";
  return tags.length > 0 ? "pass" : "fail";
}

/** Reads one project at a time, and stops at the first that lists a workflow. */
async function workflowCheck(root: string | undefined, tags: string[] | undefined): Promise<SetupCheck> {
  if (tags === undefined) return "unknown";
  let unread = false;
  for (const tag of tags) {
    try {
      const { config } = await openProject({ project: tag, root }).config();
      if (config.workflows.length > 0) return "pass";
    } catch {
      unread = true;
    }
  }
  return unread ? "unknown" : "fail";
}

/** Does not confirm that the `tasma` found is the Tasma CLI. */
function cliCheck(shell: ShellEnv): SetupCheck {
  if ("failed" in shell) return "unknown";
  const dirs = (shell.env.PATH ?? "").split(delimiter).filter((dir) => isAbsolute(dir));
  return dirs.some((dir) => isExecutableFile(join(dir, "tasma"))) ? "pass" : "fail";
}

/**
 * The search of a chat start: the environment of the daemon, then the login
 * shell. A `failed` launch passes, because the binary is there.
 */
async function installedCheck(
  adapter: AgentAdapter,
  env: AgentEnv,
  shell: () => Promise<ShellEnv>,
): Promise<Installed> {
  try {
    if (!("missing" in adapter.launch(env))) return { check: "pass", env };
    const read = await shell();
    if ("failed" in read) return { check: "unknown" };
    if (!("missing" in adapter.launch(read.env))) return { check: "pass", env: read.env };
    return { check: "fail" };
  } catch {
    return { check: "unknown" };
  }
}

async function loggedInCheck(adapter: AgentAdapter, installed: Installed, signal: AbortSignal): Promise<SetupCheck> {
  if (installed.check !== "pass") return "not-run";
  try {
    const answer = await adapter.loggedIn(installed.env, signal);
    if (answer === undefined) return "unknown";
    return answer ? "pass" : "fail";
  } catch {
    return "unknown";
  }
}

export async function skillFileIn(paths: string[]): Promise<SkillFile> {
  let unread = false;
  for (const path of paths) {
    try {
      if ((await stat(path)).isFile()) return "found";
    } catch (error) {
      const { code } = error as NodeJS.ErrnoException;
      if (code !== "ENOENT" && code !== "ENOTDIR") unread = true;
    }
  }
  return unread ? "unread" : "missing";
}

/** The skill file in the paths of `env`, or `undefined` when the adapter cannot give the paths. */
async function skillFileOf(adapter: AgentAdapter, env: AgentEnv): Promise<SkillFile | undefined> {
  try {
    return await skillFileIn(adapter.skillFiles(env));
  } catch {
    return undefined;
  }
}

/**
 * The skill check after the file check in the environment of the daemon. A
 * path that could not be read makes a miss `unknown`, not `fail`.
 */
async function skillCheckAfter(
  adapter: AgentAdapter,
  inDaemon: SkillFile | undefined,
  shell: () => Promise<ShellEnv>,
  signal: AbortSignal,
): Promise<SetupCheck> {
  if (inDaemon === undefined) return "unknown";
  if (inDaemon === "found") return "pass";
  try {
    const read = await shell();
    if ("failed" in read) return "unknown";
    const inShell = await skillFileIn(adapter.skillFiles(read.env));
    if (inShell === "found") return "pass";
    const listed = await adapter.skillListed(read.env, signal);
    if (listed === undefined) return "unknown";
    if (listed) return "pass";
    return inDaemon === "unread" || inShell === "unread" ? "unknown" : "fail";
  } catch {
    return "unknown";
  }
}

async function skillCheck(
  adapter: AgentAdapter,
  env: AgentEnv,
  shell: () => Promise<ShellEnv>,
  signal: AbortSignal,
): Promise<SetupCheck> {
  return skillCheckAfter(adapter, await skillFileOf(adapter, env), shell, signal);
}

/** When one or more agents pass, each other agent gives `not-run`. */
function notRunBesidePass(checks: SetupCheck[]): SetupCheck[] {
  return checks.includes("pass") ? checks.map((check) => (check === "pass" ? "pass" : "not-run")) : checks;
}

/** The agent of a new chat, from the checks of one request. */
function defaultAgentOf(agents: AgentSetup[], stored: string | undefined): Promise<ChatAgent> {
  return effectiveAgent({
    offered: agents.map((entry) => entry.agent),
    stored: () => Promise.resolve(stored),
    ready: (agent) => Promise.resolve(agents.some((entry) => entry.agent === agent && isAgentReady(entry))),
  });
}

export function createSetupChecks(options: {
  root?: string;
  host: ProjectHost;
  adapters: readonly AgentAdapter[];
  /** The environment of the daemon, the one each chat launch starts from. */
  env: AgentEnv;
  shellEnv?: (signal: AbortSignal) => Promise<ShellEnv>;
  /** The usage limit of each agent that a full read gives. */
  limitOf?: (agent: ChatAgent) => ChatLimit | undefined;
}): SetupChecks {
  const { root, host, adapters, env, limitOf } = options;
  const shellEnv = options.shellEnv ?? ((signal) => readShellEnv(env, { signal }));
  const stopping = new AbortController();
  /** The shell read that the requests of this moment share. Nothing is kept after it ends. */
  let reading: Promise<ShellEnv> | undefined;

  async function readShell(): Promise<ShellEnv> {
    try {
      return await shellEnv(stopping.signal);
    } catch (error) {
      return { failed: causeOf(error) };
    }
  }

  function shell(): Promise<ShellEnv> {
    reading ??= readShell().finally(() => (reading = undefined));
    return reading;
  }

  async function startChecks(): Promise<Pick<SetupStatus, "project" | "workflow">> {
    const tags = await readTags(host);
    return { project: projectCheck(tags), workflow: await workflowCheck(root, tags) };
  }

  async function installAndLoginChecks(
    adapter: AgentAdapter,
    full: boolean,
    requestShell: () => Promise<ShellEnv>,
  ): Promise<Pick<AgentSetup, "installed" | "loggedIn">> {
    const installed: Installed = full ? await installedCheck(adapter, env, requestShell) : { check: "not-run" };
    return { installed: installed.check, loggedIn: await loggedInCheck(adapter, installed, stopping.signal) };
  }

  async function agentCheck(
    adapter: AgentAdapter,
    asked: SetupOptions,
    requestShell: () => Promise<ShellEnv>,
  ): Promise<AgentSetup> {
    const [installAndLogin, skill] = await Promise.all([
      installAndLoginChecks(adapter, asked.full, requestShell),
      asked.skipSkill ? ("not-run" as const) : skillCheck(adapter, env, requestShell, stopping.signal),
    ]);
    const entry: AgentSetup = { agent: adapter.agent, ...installAndLogin, skill };
    const limit = asked.full ? limitOf?.(adapter.agent) : undefined;
    return limit === undefined ? entry : { ...entry, limit };
  }

  async function startSkills(requestShell: () => Promise<ShellEnv>): Promise<SetupCheck[]> {
    const inDaemon = await Promise.all(adapters.map((adapter) => skillFileOf(adapter, env)));
    if (inDaemon.includes("found")) return inDaemon.map((file) => (file === "found" ? "pass" : "not-run"));
    // Only `skillListed` gets this signal: another request can share the shell read.
    const read = new AbortController();
    const signal = AbortSignal.any([stopping.signal, read.signal]);
    const checks = await Promise.all(adapters.map(async (adapter, index) => {
      const check = await skillCheckAfter(adapter, inDaemon[index], requestShell, signal);
      if (check === "pass") read.abort();
      return check;
    }));
    return notRunBesidePass(checks);
  }

  async function startAgents(requestShell: () => Promise<ShellEnv>): Promise<AgentSetup[]> {
    const skills = await startSkills(requestShell);
    return adapters.map((adapter, index) => ({
      agent: adapter.agent,
      installed: "not-run",
      loggedIn: "not-run",
      skill: skills[index]!,
    }));
  }

  return {
    async status(asked) {
      // `undefined` in start mode or when the read fails. Settled where it
      // starts: a rejection with no handler while the checks run ends the daemon.
      const storedRead = asked.full
        ? readDefaultAgent(root).then((value) => ({ value }), () => undefined)
        : Promise.resolve(undefined);
      // A slow `stat` can ask for the shell after the read of `cli` ended: one request reads it once.
      let requestRead: Promise<ShellEnv> | undefined;
      const requestShell = () => (requestRead ??= shell());
      const [start, cli, agents] = await Promise.all([
        startChecks(),
        asked.full ? requestShell().then(cliCheck) : ("not-run" as const),
        asked.full || asked.skipSkill
          ? Promise.all(adapters.map((adapter) => agentCheck(adapter, asked, requestShell)))
          : startAgents(requestShell),
      ]);
      const status = { ...start, cli, agents };
      const stored = await storedRead;
      if (stored === undefined) return status;
      return { ...status, defaultAgent: await defaultAgentOf(agents, stored.value) };
    },

    stop() {
      stopping.abort();
    },
  };
}
