// A chat with the user's real `claude`, through the real adapter. It runs only
// with TASMA_REAL_CLAUDE=1, and needs CLAUDE_CODE_OAUTH_TOKEN: the HOME of each
// test file is a new temporary directory, which holds no login. The case of
// the compiled agent mode also needs TASMA_COMPILED_DAEMON, the path of a
// daemon that `scripts/app-binaries.sh` compiled.

import { execFile } from "node:child_process";
import { writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { delimiter, dirname, join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, onTestFinished } from "vitest";
import type { AnyMessage } from "@agentclientprotocol/sdk";
import { openAgentCommands, openAgentDefaults, openAgentOptions } from "@tasma/engine";
import type { ChatEvent } from "@tasma/protocol";
import { spawnAgent } from "../../src/agents/acp.js";
import type { AgentProcess } from "../../src/agents/acp.js";
import type { AgentAdapter, AgentEnv, AgentLaunch, LaunchResult } from "../../src/agents/adapter.js";
import { claudeAdapter } from "../../src/agents/claude.js";
import type { IdleLimit } from "../../src/chats/idle.js";
import { createChatRegistry } from "../../src/chats/registry.js";
import type { LiveChat } from "../../src/chats/registry.js";
import { createChatRunner } from "../../src/chats/runner.js";
import type { ChatRunner } from "../../src/chats/runner.js";
import { createProjectHost } from "../../src/projects/host.js";
import { WriteQueue } from "../../src/tasks/serialize.js";
import { freePort, logOf, plant, projectConfig, projectsRoot, target, taskFile, taskText } from "../helpers.js";
import {
  answerText,
  CODE_WORD,
  filesMessage,
  lastNonUpdate,
  runs,
  subagentCounts,
  subagentsPrompt,
  TURN_MS,
  turnsEnded,
  within,
} from "./real-chat.js";

const PING = "Reply with the single word: pong";

/** The output and the exit of a terminal in the `_meta` of a tool call update. */
type TerminalMeta = { terminal_output?: { data?: string }; terminal_exit?: { exit_code?: number | null } };

function token(): string {
  const value = process.env.CLAUDE_CODE_OAUTH_TOKEN;
  if (!value) throw new Error("set CLAUDE_CODE_OAUTH_TOKEN to a token from `claude setup-token`");
  return value;
}

function launched(launch: LaunchResult): AgentLaunch {
  if (!("command" in launch)) throw new Error(JSON.stringify(launch));
  return launch;
}

/** A runner over project ALPHA with the task ALPHA-1, and the folder of the project. */
async function world(
  adapter: AgentAdapter,
  env: AgentEnv,
  { idleLimit, spawn }: { idleLimit?: IdleLimit; spawn?: (launch: AgentLaunch, folder: string) => AgentProcess } = {},
): Promise<{ runner: ChatRunner; folder: string; root: string }> {
  const root = await projectsRoot("ALPHA");
  const folder = await target();
  await plant(projectConfig(root, "ALPHA"), `path: ${folder}\n`);
  await plant(taskFile(root, "ALPHA", "ALPHA-1"), taskText("ALPHA-1"));
  const host = createProjectHost({ root });
  onTestFinished(() => host.close());
  const chats = createChatRegistry({ root, host, writes: new WriteQueue() });
  const defaults = openAgentDefaults(root);
  const agentOptions = openAgentOptions(root);
  const agentCommands = openAgentCommands(root);
  const runner = createChatRunner({
    root,
    chats,
    adapters: [adapter],
    env,
    idleLimit,
    defaults,
    agentOptions,
    agentCommands,
    spawn,
  });
  onTestFinished(() => runner.close());
  return { runner, folder, root };
}

/** A spawn of the real agent that also gives each message of the agent to `seen`. */
function tapped(seen: AnyMessage[]): (launch: AgentLaunch, folder: string) => AgentProcess {
  return (launch, folder) => {
    const agentProcess = spawnAgent(launch, folder);
    const tap = new TransformStream<AnyMessage, AnyMessage>({
      transform(message, controller) {
        seen.push(message);
        controller.enqueue(message);
      },
    });
    const { readable, writable } = agentProcess.stream;
    return { ...agentProcess, stream: { readable: readable.pipeThrough(tap), writable } };
  };
}

function start(runner: ChatRunner): Promise<LiveChat> {
  return runner.start({ tag: "ALPHA", task: "ALPHA-1", step: "dev:build", agent: "claude", text: PING, client: "test" });
}

/** Allows each open permission request of the chat with its first option of an allow kind, and gives the log. */
async function allowOpen(runner: ChatRunner, live: LiveChat): Promise<ChatEvent[]> {
  const log = await logOf(live);
  for (const request of live.fold.open) {
    const asked = log.find((event) => event.kind === "permission" && event.request === request);
    if (asked?.kind !== "permission") continue;
    const options = asked.permission.options as { optionId: string; kind: string }[];
    const allow = options.find((option) => option.kind.startsWith("allow"));
    if (allow !== undefined) await runner.answerPermission(live, request, { optionId: allow.optionId, client: "test" });
  }
  return log;
}

/** As `turnsEnded`, and allows each permission request as `allowOpen` does. */
async function turnsEndedAllowing(runner: ChatRunner, live: LiveChat, turns: number): Promise<ChatEvent[]> {
  let log: ChatEvent[] = [];
  const ended = () => log.filter((event) => event.kind === "turn-end").length >= turns;
  const deadline = Date.now() + TURN_MS;
  while (!ended() && log.at(-1)?.kind !== "failed" && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    log = await allowOpen(runner, live);
  }
  return log;
}

/** Whether a server listens on the port of this machine. */
function listens(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1");
    socket.once("connect", () => {
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => resolve(false));
  });
}

/** The description of each tool call of `log`, as the agent last gave it. */
function descriptions(log: ChatEvent[]): string[] {
  const byCall = new Map<string, string>();
  for (const event of log) {
    if (event.kind !== "update") continue;
    const { toolCallId, rawInput } = event.update as { toolCallId?: string; rawInput?: { description?: unknown } };
    if (toolCallId !== undefined && typeof rawInput?.description === "string") byCall.set(toolCallId, rawInput.description);
  }
  return [...byCall.values()];
}

/** Checks that the first turn ended with an answer of the agent. */
async function answered(live: LiveChat): Promise<ChatEvent[]> {
  const log = await turnsEnded(live, 1);
  expect(lastNonUpdate(log)).toMatchObject({ kind: "turn-end" });
  expect(log.some((event) => event.kind === "update" && event.update.sessionUpdate === "agent_message_chunk"))
    .toBe(true);
  return log;
}

/** Stops the chat, and checks that its subagents end and that no own turn starts in the 10 seconds after them. */
async function stopsQuietly(runner: ChatRunner, live: LiveChat, command: string): Promise<void> {
  const { length } = await logOf(live);

  await runner.cancel(live, { client: "test" });

  expect(await within(15_000, async () => live.fold.subagents.length === 0 && !(await runs(command)))).toBe(true);
  const ownTurn = async () => (await logOf(live)).slice(length).some((event) => event.kind === "background" && event.ownTurn);
  expect(await within(10_000, ownTurn)).toBe(false);
}

describe.skipIf(process.env.TASMA_REAL_CLAUDE !== "1")("a chat with the real Claude", () => {
  it("answers two messages in one conversation, and claude --resume continues it", async () => {
    const env = { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: token() };
    const { runner, folder } = await world(claudeAdapter, env);

    const live = await start(runner);
    const log = await answered(live);
    const session = live.chat.session;
    expect(session).toBeDefined();

    await runner.message(live, { text: "Which word did you reply with?", client: "test" });
    const second = (await turnsEnded(live, 2)).slice(log.length);
    expect(lastNonUpdate(second)).toMatchObject({ kind: "turn-end" });
    expect(answerText(second).toLowerCase()).toContain("pong");

    const launch = launched(claudeAdapter.launch(env));
    const { stdout } = await promisify(execFile)(
      launch.env.CLAUDE_CODE_EXECUTABLE ?? "claude",
      ["-p", "--resume", session ?? "", "Which word did you reply with?"],
      { cwd: folder, env: launch.env, timeout: TURN_MS },
    );
    expect(stdout.toLowerCase()).toContain("pong");
  }, 3 * TURN_MS);

  it("sees the image of a message and reads its text file, with no permission request", async () => {
    const env = { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: token() };
    const { runner, root } = await world(claudeAdapter, env);
    const live = await start(runner);
    const first = await answered(live);

    await runner.message(live, await filesMessage(root));
    const second = (await turnsEnded(live, 2)).slice(first.length);

    expect(lastNonUpdate(second)).toMatchObject({ kind: "turn-end" });
    expect(second.some((event) => event.kind === "permission")).toBe(false);
    expect(answerText(second).toLowerCase()).toContain("red");
    expect(answerText(second).toLowerCase()).toContain(CODE_WORD);
  }, 2 * TURN_MS);

  it("steers a running turn with a message, which the agent answers in the same turn", async () => {
    const seen: AnyMessage[] = [];
    const env = { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: token() };
    const { runner } = await world(claudeAdapter, env, { spawn: tapped(seen) });
    const live = await runner.start({
      tag: "ALPHA",
      task: "ALPHA-1",
      step: "dev:build",
      agent: "claude",
      text: "Write the numbers from 1 to 300, one number on each line, with no other text.",
      client: "test",
    });
    const working = async () => answerText(await logOf(live)).length > 0;
    expect(await within(TURN_MS, working)).toBe(true);

    await runner.message(live, { text: "Stop the list now, and reply with the single word: lantern", client: "test" });
    const log = await turnsEnded(live, 1);

    const user = log.findIndex((event) => event.kind === "user" && event.client === "test" && event.text.startsWith("Stop"));
    const ends = log.flatMap((event, index) => (event.kind === "turn-end" ? [index] : []));
    expect(ends).toHaveLength(1);
    expect(user).toBeGreaterThan(0);
    expect(user).toBeLessThan(ends[0]!);
    expect(answerText(log.slice(user)).toLowerCase()).toContain("lantern");
    expect(seen.some((message) => "result" in message && (message.result as { outcome?: unknown }).outcome === "injected"))
      .toBe(true);
  }, 2 * TURN_MS);

  it("reads a message after the foreground command that runs, which ends with its whole output", async () => {
    // The wait of -W, longer than any answer of this machine, makes the command line one of its own.
    const foreground = `ping -c 12 -W ${String(1000 + Math.floor(Math.random() * 9000))} 127.0.0.1`;
    const { runner } = await world(claudeAdapter, { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: token() });
    const live = await runner.start({
      tag: "ALPHA",
      task: "ALPHA-1",
      step: "dev:build",
      agent: "claude",
      text: `Run \`${foreground}\` with the Bash tool in the foreground, and then tell me the packet loss.`,
      client: "test",
    });
    expect(await within(TURN_MS, async () => {
      await allowOpen(runner, live);
      return runs(foreground);
    })).toBe(true);

    await runner.message(live, { text: "Also end your answer with the word lantern.", client: "test" });
    const log = await turnsEndedAllowing(runner, live, 1);

    const metas = log.map((event) => (event.kind === "update" ? (event.update._meta ?? {}) as TerminalMeta : {}));
    const exit = metas.findIndex((meta) => meta.terminal_exit !== undefined);
    const sent = log.findLastIndex((event) => event.kind === "user");
    expect(metas[exit]?.terminal_exit?.exit_code).toBe(0);
    expect(metas.map((meta) => meta.terminal_output?.data ?? "").join("")).toContain("12 packets transmitted, 12 packets received");
    expect(exit).toBeGreaterThan(sent);
    expect(answerText(log.slice(0, exit)).toLowerCase()).not.toContain("lantern");
    expect(answerText(log.slice(exit)).toLowerCase()).toContain("lantern");
    expect(log.filter((event) => event.kind === "turn-end")).toHaveLength(1);
    expect(lastNonUpdate(log)).toMatchObject({ kind: "turn-end", stopReason: "end_turn" });
  }, 2 * TURN_MS);

  it("stops a background command with the agent, and keeps the conversation at the next message", async () => {
    const { runner } = await world(claudeAdapter, { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: token() });
    const background = `sleep ${String(4000 + Math.floor(Math.random() * 5000))}`;
    const live = await runner.start({
      tag: "ALPHA",
      task: "ALPHA-1",
      step: "dev:build",
      agent: "claude",
      text: `Remember the word "lantern". Then run \`sh -c '${background}; echo done'\` with the Bash tool in the background, and end your turn without waiting for it.`,
      client: "test",
    });

    const first = await turnsEndedAllowing(runner, live, 1);
    expect(lastNonUpdate(first)).toMatchObject({ kind: "turn-end" });
    expect(await runs(background)).toBe(true);

    await runner.stop(live);
    let left = await runs(background);
    for (let tries = 0; left && tries < 10; tries += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      left = await runs(background);
    }
    expect(left).toBe(false);

    await runner.message(live, { text: "Which word did I ask you to remember?", client: "test" });
    const second = (await turnsEndedAllowing(runner, live, 2)).slice(first.length);
    expect(lastNonUpdate(second)).toMatchObject({ kind: "turn-end" });
    expect(answerText(second).toLowerCase()).toContain("lantern");
  }, 3 * TURN_MS);

  it("keeps the agent while a job runs in the background, and stops it with its service after the job", async () => {
    const port = await freePort();
    const word = `finished-${String(Math.floor(Math.random() * 1_000_000))}`;
    const env = { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: token() };
    const limitMs = 15_000;
    const { runner } = await world(claudeAdapter, env, { idleLimit: async () => limitMs });
    const live = await runner.start({
      tag: "ALPHA",
      task: "ALPHA-1",
      step: "dev:build",
      agent: "claude",
      text: [
        "Start two commands in the background with the Bash tool, and end your turn without waiting for them:",
        `\`sleep 60; echo ${word}\`, and a dev server: \`node -e "require('http').createServer((q, s) => s.end('ok')).listen(${String(port)})"\`.`,
        "When the first command ends, report its output.",
      ].join(" "),
      client: "test",
    });

    const first = await turnsEndedAllowing(runner, live, 1);
    expect(lastNonUpdate(first)).toMatchObject({ kind: "turn-end" });
    const marks = descriptions(first).map((description) => /^\[(job|service)\]/.exec(description)?.[1]);
    expect(marks).toEqual(expect.arrayContaining(["job", "service"]));

    await new Promise((resolve) => setTimeout(resolve, limitMs + 5000));
    expect(runner.running(live)).toBeDefined();
    const reported = async () => answerText((await allowOpen(runner, live)).slice(first.length)).includes(word);
    expect(await within(TURN_MS, reported)).toBe(true);

    expect(await within(TURN_MS, async () => {
      await allowOpen(runner, live);
      return runner.running(live) === undefined;
    })).toBe(true);
    expect(await within(5000, async () => !(await listens(port)))).toBe(true);
  }, 5 * TURN_MS);

  it("writes the wait for a job, the own turn and its end, in that order", async () => {
    const word = `finished-${String(Math.floor(Math.random() * 1_000_000))}`;
    const { runner } = await world(claudeAdapter, { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: token() });
    const live = await runner.start({
      tag: "ALPHA",
      task: "ALPHA-1",
      step: "dev:build",
      agent: "claude",
      text: `Start \`sleep 60; echo ${word}\` with the Bash tool in the background, and end your turn without waiting for it. When the command ends, report its output.`,
      client: "test",
    });

    let log: ChatEvent[] = [];
    expect(await within(3 * TURN_MS, async () => {
      log = await allowOpen(runner, live);
      return log.some((event) => event.kind === "background" && !event.job && !event.ownTurn);
    })).toBe(true);

    const waits = log.findIndex((event) => event.kind === "background" && event.job && !event.ownTurn);
    const own = log.findIndex((event) => event.kind === "background" && event.ownTurn);
    const background = claudeAdapter.backgroundCommands?.(() => {});
    const marker = log.findIndex((event, index) => index > own && event.kind === "update" && background?.ownTurnEnded?.(event.update) === true);
    const clear = log.findIndex((event) => event.kind === "background" && !event.job && !event.ownTurn);
    expect(waits).toBeGreaterThanOrEqual(0);
    expect(log[waits + 1]).toMatchObject({ kind: "turn-end" });
    expect(own).toBeGreaterThan(waits);
    expect(marker).toBeGreaterThan(own);
    expect(clear).toBeGreaterThan(marker);
    expect(answerText(log)).toContain(word);
  }, 4 * TURN_MS);

  it("stops an own turn, and a next message gets an answer", async () => {
    const foreground = `ping -c 120 -W ${String(1000 + Math.floor(Math.random() * 9000))} 127.0.0.1`;
    const { runner } = await world(claudeAdapter, { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: token() });
    const live = await runner.start({
      tag: "ALPHA",
      task: "ALPHA-1",
      step: "dev:build",
      agent: "claude",
      text: `Start \`sleep 30; echo ready\` with the Bash tool in the background, and end your turn without waiting for it. When the command ends, report its output, and then run \`${foreground}\` with the Bash tool in the foreground.`,
      client: "test",
    });

    expect(await within(3 * TURN_MS, async () => {
      await allowOpen(runner, live);
      return live.fold.ownTurn && await runs(foreground);
    })).toBe(true);

    await runner.cancel(live, { client: "test" });

    expect(await within(5000, async () => !(await runs(foreground)))).toBe(true);
    const stopped = await logOf(live);
    expect(stopped.findLast((event) => event.kind === "background")).toMatchObject({ ownTurn: false, stopReason: "cancelled" });

    await runner.message(live, { text: "Reply with the word pong.", client: "test" });
    const second = (await turnsEndedAllowing(runner, live, 2)).slice(stopped.length);
    expect(lastNonUpdate(second)).toMatchObject({ kind: "turn-end" });
    expect(answerText(second).toLowerCase()).toContain("pong");
  }, 5 * TURN_MS);

  it("lists two background subagents, and then an empty list", async () => {
    const { runner } = await world(claudeAdapter, { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: token() });
    const live = await runner.start({
      tag: "ALPHA", task: "ALPHA-1", step: "dev:build", agent: "claude", text: subagentsPrompt("sleep 40"), client: "test",
    });

    expect(await within(3 * TURN_MS, async () => {
      const counts = subagentCounts(await allowOpen(runner, live));
      return counts.includes(2) && counts.at(-1) === 0;
    })).toBe(true);
  }, 4 * TURN_MS);

  it("ends two background subagents at a stop with no turn, and Claude does not continue", async () => {
    const command = `ping -c 120 -W ${String(1000 + Math.floor(Math.random() * 9000))} 127.0.0.1`;
    const { runner } = await world(claudeAdapter, { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: token() });
    const live = await runner.start({
      tag: "ALPHA", task: "ALPHA-1", step: "dev:build", agent: "claude", text: subagentsPrompt(command), client: "test",
    });
    expect(await within(2 * TURN_MS, async () => {
      const log = await allowOpen(runner, live);
      return log.some((event) => event.kind === "turn-end") && live.fold.subagents.length === 2 && await runs(command);
    })).toBe(true);

    await stopsQuietly(runner, live, command);
  }, 3 * TURN_MS);

  it("ends a turn and its two background subagents at one stop, and Claude does not continue", async () => {
    const wait = String(1000 + Math.floor(Math.random() * 9000));
    const command = `ping -c 120 -W ${wait} 127.0.0.1`;
    const foreground = `ping -c 121 -W ${wait} 127.0.0.1`;
    const { runner } = await world(claudeAdapter, { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: token() });
    const live = await runner.start({
      tag: "ALPHA",
      task: "ALPHA-1",
      step: "dev:build",
      agent: "claude",
      text: `Start 2 subagents in the background. Each subagent runs the shell command \`${command}\` in the foreground, waits until it ends, and then replies with the single word: finished. Right after you start them, run \`${foreground}\` yourself with the Bash tool in the foreground, and wait until it ends.`,
      client: "test",
    });
    expect(await within(2 * TURN_MS, async () => {
      await allowOpen(runner, live);
      return live.fold.subagents.length === 2 && await runs(command) && await runs(foreground);
    })).toBe(true);

    await stopsQuietly(runner, live, command);

    expect(await runs(foreground)).toBe(false);
    expect((await logOf(live)).filter((event) => event.kind === "turn-end")).toEqual([{ kind: "turn-end", stopReason: "cancelled" }]);
  }, 3 * TURN_MS);

  it("ends the job of a subagent that ended its turn at a stop with no turn, and the chat needs the user", async () => {
    const wait = String(1000 + Math.floor(Math.random() * 9000));
    const job = `ping -c 600 -W ${wait} 127.0.0.1`;
    const foreground = `ping -c 601 -W ${wait} 127.0.0.1`;
    const { runner } = await world(claudeAdapter, { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: token() });
    const live = await runner.start({
      tag: "ALPHA",
      task: "ALPHA-1",
      step: "dev:build",
      agent: "claude",
      text: `Start 2 subagents in the background. Subagent 1 runs the shell command \`${job}\` with the Bash tool with run_in_background true and a description that begins with [job], and then replies at once with the single word: started. It does not wait for the command. Subagent 2 runs the shell command \`${foreground}\` in the foreground with a timeout of 600000 ms, waits until it ends, and then replies with the single word: finished. Right after you start them, reply with the single word: started, and end your turn. Do not wait for them.`,
      client: "test",
    });
    expect(await within(2 * TURN_MS, async () => {
      await allowOpen(runner, live);
      const { job: jobRuns, ownTurn, subagents } = live.fold;
      return jobRuns && !ownTurn && subagents.length === 1 && await runs(job) && await runs(foreground);
    })).toBe(true);

    await stopsQuietly(runner, live, job);

    expect(await runs(foreground)).toBe(false);
    expect(live.chat.state).toBe("needs-you");
  }, 3 * TURN_MS);

  it("starts a new chat in the mode that the defaults of the agent hold", async () => {
    const { runner, root } = await world(claudeAdapter, { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: token() });
    await writeFile(join(root, "agent-defaults.json"), JSON.stringify({ claude: { mode: "acceptEdits" } }));

    const log = await answered(await start(runner));

    const lists = log.flatMap((event) =>
      event.kind === "update" && event.update.sessionUpdate === "config_option_update"
        ? [event.update.configOptions as { id: string; currentValue: unknown }[]]
        : []);
    expect(lists.at(-1)?.find((option) => option.id === "mode")?.currentValue).toBe("acceptEdits");
  }, 2 * TURN_MS);

  it.skipIf(!process.env.TASMA_COMPILED_DAEMON)("answers through the agent mode of the compiled daemon", async () => {
    const compiled = process.env.TASMA_COMPILED_DAEMON ?? "";
    const adapter: AgentAdapter = {
      ...claudeAdapter,
      launch: (env) => ({ ...launched(claudeAdapter.launch(env)), command: compiled, args: ["--agent", "claude"] }),
    };
    const { runner } = await world(adapter, { ...process.env, CLAUDE_CODE_OAUTH_TOKEN: token() });

    await answered(await start(runner));
  }, 2 * TURN_MS);

  it("answers when the daemon has the PATH of launchd, through the environment of the login shell", async () => {
    // pnpm puts node_modules/.bin folders on the PATH of vitest, so node is taken from this process.
    const claudeDir = dirname(launched(claudeAdapter.launch(process.env)).env.CLAUDE_CODE_EXECUTABLE ?? "");
    const nodeDir = dirname(process.execPath);
    // Real init files build PATH from $HOME, which is a temporary folder here.
    const zdotdir = await target();
    await writeFile(join(zdotdir, ".zshrc"), `export PATH='${claudeDir}${delimiter}${nodeDir}'${delimiter}"$PATH"\n`);
    const launches: LaunchResult[] = [];
    const adapter: AgentAdapter = {
      ...claudeAdapter,
      launch(env) {
        const launch = claudeAdapter.launch(env);
        launches.push(launch);
        return launch;
      },
    };
    const { runner } = await world(adapter, {
      HOME: await target(),
      SHELL: "/bin/zsh",
      PATH: "/usr/bin:/bin:/usr/sbin:/sbin",
      ZDOTDIR: zdotdir,
      CLAUDE_CODE_OAUTH_TOKEN: token(),
    });

    await answered(await start(runner));

    expect(launches[0]).toEqual({ missing: "Claude Code is not installed" });
    expect(launched(launches[1]!).env.PATH?.split(delimiter)).toContain(claudeDir);
  }, 2 * TURN_MS);
});
