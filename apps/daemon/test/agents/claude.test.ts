import type { ChildProcess } from "node:child_process";
import { EventEmitter, getEventListeners } from "node:events";
import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { PassThrough } from "node:stream";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import type { AcpObject } from "@tasma/protocol";
import type { AgentLaunch } from "../../src/agents/adapter.js";
import { claudeAdapter, createClaudeAdapter } from "../../src/agents/claude.js";
import { CLAUDE_BACKGROUND_RULE } from "../../src/agents/claude-background.js";
import { FILE_LINK_RULE } from "../../src/agents/chat-rules.js";
import { SESSION_ENV, target, untilGone, untilPid } from "../helpers.js";

/**
 * What `serve()` calls in the two packages that it loads. The real ones would read the managed settings of
 * this machine, and serve ACP over the stdio of the test worker.
 */
const packages = vi.hoisted(() => ({ resolveSettings: vi.fn(), serveAcp: vi.fn() }));

vi.mock("@anthropic-ai/claude-agent-sdk", () => ({ resolveSettings: packages.resolveSettings }));

vi.mock("@agentclientprotocol/claude-agent-acp", () => ({ serveAcp: packages.serveAcp }));

/** The `_meta.claudeCode.options` that keep Remote Control off. */
const NO_REMOTE_CONTROL = { extraArgs: { settings: '{"remoteControlAtStartup":false}' } };

/** The options of the session of each chat. */
const CHAT_OPTIONS = { ...NO_REMOTE_CONTROL, perTaskStopAffordance: false };

const IDLE_COMPACT_DELAY = { CLAUDE_AGENT_ACP_IDLE_COMPACT_DELAY_MS: "2147483647" };

/** A child that the next spawn gives in place of a real one. */
const spawning = vi.hoisted(() => ({ next: undefined as ChildProcess | undefined }));

vi.mock("node:child_process", async (importActual) => {
  const actual = await importActual<typeof import("node:child_process")>();

  return {
    ...actual,
    spawn(...args: Parameters<typeof actual.spawn>) {
      const { next } = spawning;
      spawning.next = undefined;
      return next ?? actual.spawn(...args);
    },
  };
});

/** A directory holding a file named `claude` with the given mode. */
async function binWith(mode: number): Promise<{ dir: string; claude: string }> {
  const dir = await target();
  const claude = join(dir, "claude");
  await writeFile(claude, "#!/bin/sh\n");
  await chmod(claude, mode);
  return { dir, claude };
}

function launched(env: Record<string, string | undefined>, adapter = claudeAdapter): AgentLaunch {
  const launch = adapter.launch(env);
  if (!("command" in launch)) throw new Error(`the launch failed: ${JSON.stringify(launch)}`);
  return launch;
}

/** A directory holding an executable `claude` that runs `script`. */
async function claudeRunning(script: string): Promise<string> {
  const dir = await target();
  await writeFile(join(dir, "claude"), `#!/bin/sh\n${script}\n`);
  await chmod(join(dir, "claude"), 0o755);
  return dir;
}

function liveSignal(): AbortSignal {
  return new AbortController().signal;
}

/**
 * A `claude` that ignores SIGTERM, runs `print`, and then waits in a process
 * that it does not `exec`. It writes its own process id into `out/claude`,
 * and the id of the process that waits into `out/inner`.
 */
function lingeringClaude(out: string, print: string): Promise<string> {
  // Absolute programs: PATH holds the temporary directory alone. A child keeps the ignored SIGTERM.
  return claudeRunning([
    "trap '' TERM",
    `echo $$ > '${out}/claude'`,
    print,
    `/bin/sh -c "echo \\$\\$ > '${out}/inner'; exec /bin/sleep 10"`,
  ].join("\n"));
}

describe("claudeAdapter.launch", () => {
  it("finds the first claude on PATH that this user can run", async () => {
    const first = await binWith(0o755);
    const second = await binWith(0o755);

    const launch = launched({ PATH: [first.dir, second.dir].join(delimiter) });

    expect(launch.env.CLAUDE_CODE_EXECUTABLE).toBe(first.claude);
  });

  it("skips a claude that cannot run, a directory named claude and a relative directory", async () => {
    const plain = await binWith(0o644);
    const holder = await target();
    await mkdir(join(holder, "claude"));
    const runnable = await binWith(0o755);

    const launch = launched({ PATH: [plain.dir, holder, "", "bin", runnable.dir].join(delimiter) });

    expect(launch.env.CLAUDE_CODE_EXECUTABLE).toBe(runnable.claude);
  });

  it("skips a claude in a directory inside node_modules", async () => {
    const project = await target();
    const packageBin = join(project, "node_modules", ".bin");
    await mkdir(packageBin, { recursive: true });
    await writeFile(join(packageBin, "claude"), "#!/bin/sh\n", { mode: 0o755 });
    const runnable = await binWith(0o755);

    const launch = launched({ PATH: [packageBin, runnable.dir].join(delimiter) });

    expect(launch.env.CLAUDE_CODE_EXECUTABLE).toBe(runnable.claude);
  });

  it("gives the agent a PATH with no relative directory and no directory inside node_modules", async () => {
    const bin = await binWith(0o755);
    const packageBin = join(await target(), "node_modules", ".bin");

    const launch = launched({ PATH: ["node_modules/.bin", packageBin, bin.dir, "", "/usr/bin"].join(delimiter) });

    expect(launch.env.PATH).toBe([bin.dir, "/usr/bin"].join(delimiter));
  });

  it("keeps a link to claude as found on PATH", async () => {
    const real = await binWith(0o755);
    const links = await target();
    await symlink(real.claude, join(links, "claude"));

    const launch = launched({ PATH: links });

    expect(launch.env.CLAUDE_CODE_EXECUTABLE).toBe(join(links, "claude"));
  });

  it("gives missing with no claude on PATH in each runtime, and resolves nothing", async () => {
    const empty = await target();
    const resolve = vi.fn((specifier: string) => specifier);

    for (const runtime of ["node", "bun", "compiled"] as const) {
      const adapter = createClaudeAdapter({ host: { runtime, resolve } });
      expect(adapter.launch({ PATH: empty })).toEqual({ missing: "Claude Code is not installed" });
      expect(adapter.launch({})).toEqual({ missing: "Claude Code is not installed" });
    }
    expect(resolve).not.toHaveBeenCalled();
  });

  it("runs the adapter under this runtime with the environment of the daemon", async () => {
    const bin = await binWith(0o755);
    const codexOptions = { MODEL_PROVIDER: "gateway", APP_SERVER_LOGS: "/srv/logs", CODEX_ACP_PROMPT_SUGGESTIONS: "false" };

    const launch = launched({ ...SESSION_ENV, ...codexOptions, PATH: bin.dir, HOME: "/home/alice", ANTHROPIC_MODEL: "opus" });

    expect(launch.command).toBe(process.execPath);
    expect(launch.args).toHaveLength(1);
    expect(launch.args[0]).toMatch(/claude-agent-acp[/\\]dist[/\\]index\.js$/);
    expect(existsSync(launch.args[0] ?? "")).toBe(true);
    expect(launch.env).toEqual({
      ...codexOptions,
      PATH: bin.dir,
      HOME: "/home/alice",
      ANTHROPIC_MODEL: "opus",
      CLAUDE_CODE_EXECUTABLE: bin.claude,
      ...IDLE_COMPACT_DELAY,
    });
  });

  it("runs the adapter under bun with no bunfig.toml and no .env of the chat folder", async () => {
    const bin = await binWith(0o755);
    const resolve = vi.fn(() => "file:///opt/app/adapter/package.json");
    const adapter = createClaudeAdapter({ host: { runtime: "bun", resolve } });

    const launch = launched({ PATH: bin.dir }, adapter);

    expect(resolve).toHaveBeenCalledExactlyOnceWith("@agentclientprotocol/claude-agent-acp/package.json");
    expect(launch.command).toBe(process.execPath);
    expect(launch.args).toEqual(["--no-env-file", "--config=/dev/null", "/opt/app/adapter/dist/index.js"]);
    expect(launch.env).toEqual({ PATH: bin.dir, CLAUDE_CODE_EXECUTABLE: bin.claude, ...IDLE_COMPACT_DELAY });
  });

  it("runs the agent mode of the compiled daemon with the environment of the daemon, and resolves nothing", async () => {
    const bin = await binWith(0o755);
    const resolve = vi.fn((specifier: string) => specifier);
    const adapter = createClaudeAdapter({ host: { runtime: "compiled", resolve } });

    const launch = launched({ ...SESSION_ENV, PATH: `node_modules/.bin${delimiter}${bin.dir}`, HOME: "/home/alice" }, adapter);

    expect(launch).toEqual({
      command: process.execPath,
      args: ["--agent", "claude"],
      env: { PATH: bin.dir, HOME: "/home/alice", CLAUDE_CODE_EXECUTABLE: bin.claude, ...IDLE_COMPACT_DELAY },
    });
    expect(resolve).not.toHaveBeenCalled();
  });

  it("takes the runtime by default from argv and from the version of bun", async () => {
    const bin = await binWith(0o755);
    const { argv } = process;
    onTestFinished(() => {
      process.argv = argv;
      delete process.versions.bun;
    });
    const argsWith = (...run: string[]) => {
      process.argv = run;
      return launched({ PATH: bin.dir }, createClaudeAdapter()).args;
    };
    const entryPath = /claude-agent-acp[/\\]dist[/\\]index\.js$/;

    expect(argsWith("/usr/local/bin/node", "/opt/app/dist/tasma-daemon.js")).toEqual([expect.stringMatching(entryPath)]);
    expect(argsWith("/usr/local/bin/node")).toEqual([expect.stringMatching(entryPath)]);
    Object.defineProperty(process.versions, "bun", { value: "1.3.14", configurable: true });
    expect(argsWith("bun", "/$bunfs/root/tasma-daemon", "--agent", "claude")).toEqual(["--agent", "claude"]);
    expect(argsWith("/usr/local/bin/bun", "/opt/app/dist/tasma-daemon.js")).toEqual([
      "--no-env-file",
      "--config=/dev/null",
      expect.stringMatching(entryPath),
    ]);
  });

  it("fails when the adapter package cannot be resolved", async () => {
    const bin = await binWith(0o755);
    const adapter = createClaudeAdapter({
      host: {
        runtime: "node",
        resolve: () => {
          throw new Error("Cannot find package");
        },
      },
    });

    expect(adapter.launch({ PATH: bin.dir })).toEqual({ failed: "The agent could not start: Cannot find package" });
  });
});

describe("claudeAdapter.serve", () => {
  const EVENTS = ["unhandledRejection", "SIGTERM", "SIGINT"] as const;

  const MANAGED = "TASMA_TEST_MANAGED";

  /**
   * Runs `serve()` with `settings` as the managed settings. The console and the exit of this process are spies,
   * and the end of the test removes what `serve()` leaves in the process.
   */
  async function serving(settings: () => Promise<unknown>) {
    const { log, info, warn, debug } = console;
    const before = new Map(EVENTS.map((event) => [event, process.rawListeners(event)]));
    const added = (event: (typeof EVENTS)[number]) => {
      const listeners = process.rawListeners(event) as ((reason?: unknown) => void)[];
      return listeners.filter((listener) => !before.get(event)?.includes(listener));
    };
    const written = vi.spyOn(console, "error").mockImplementation(() => {});
    const exit = vi.spyOn(process, "exit").mockImplementation((() => undefined) as unknown as typeof process.exit);
    const resume = vi.spyOn(process.stdin, "resume").mockReturnThis();
    onTestFinished(() => {
      for (const event of EVENTS) for (const listener of added(event)) process.off(event, listener);
      Object.assign(console, { log, info, warn, debug });
      delete process.env[MANAGED];
      vi.restoreAllMocks();
      packages.resolveSettings.mockReset();
      packages.serveAcp.mockReset();
    });

    let close!: () => void;
    const closed = new Promise<void>((resolve) => (close = resolve));
    const dispose = vi.fn(async () => {});
    let managedAtStart: string | undefined;
    packages.resolveSettings.mockImplementation(settings);
    packages.serveAcp.mockImplementation(() => {
      managedAtStart = process.env[MANAGED];
      return { closed, dispose };
    });
    await claudeAdapter.serve?.();

    return { written, exit, resume, close, dispose, managedAtStart, added };
  }

  const loaded = (didNotLoad: false | string[] = false, env?: Record<string, string>) =>
    async () => ({ effective: { env }, machinePolicy: { didNotLoad } });

  it("serves ACP v1 over the stdio of this process, with the managed variables in its environment", async () => {
    const { written, exit, resume, managedAtStart } = await serving(loaded(false, { [MANAGED]: "gateway" }));

    expect(packages.resolveSettings).toHaveBeenCalledExactlyOnceWith({ settingSources: [] });
    expect(packages.serveAcp).toHaveBeenCalledExactlyOnceWith(undefined, { protocols: "v1" });
    expect(managedAtStart).toBe("gateway");
    expect(resume).toHaveBeenCalledOnce();
    expect(written).not.toHaveBeenCalled();
    expect(exit).not.toHaveBeenCalled();
  });

  it("starts with one line on stderr when the managed settings cannot be read", async () => {
    const { written } = await serving(() => Promise.reject(new Error("EMFILE: too many open files")));

    expect(written.mock.calls).toEqual([["The managed settings of Claude Code did not load: EMFILE: too many open files"]]);
    expect(packages.serveAcp).toHaveBeenCalledOnce();
  });

  it("names the sources of managed settings that did not load on stderr, and applies the others", async () => {
    const { written, managedAtStart } = await serving(loaded(["profile", "file"], { [MANAGED]: "gateway" }));

    expect(written.mock.calls).toEqual([["The managed settings of Claude Code did not load from: profile, file"]]);
    expect(managedAtStart).toBe("gateway");
  });

  it("sends the console to stderr, because stdout carries ACP", async () => {
    const { written } = await serving(loaded());

    console.log("a");
    console.info("b");
    console.warn("c");
    console.debug("d");

    expect(written.mock.calls).toEqual([["a"], ["b"], ["c"], ["d"]]);
  });

  it("writes an unhandled rejection to stderr, and does not exit", async () => {
    const { written, exit, added } = await serving(loaded());
    const reason = new Error("the model is gone");

    for (const listener of added("unhandledRejection")) listener(reason);

    expect(written.mock.calls).toEqual([["Unhandled rejection:", reason]]);
    expect(exit).not.toHaveBeenCalled();
  });

  it.each(["close", "SIGTERM", "SIGINT"] as const)("disposes of the agent and exits with code 0 at %s", async (end) => {
    const { exit, close, dispose, added } = await serving(loaded());

    if (end === "close") close();
    else for (const listener of added(end)) listener();

    await vi.waitFor(() => expect(exit).toHaveBeenCalledExactlyOnceWith(0));
    expect(dispose).toHaveBeenCalledOnce();
    expect(dispose.mock.invocationCallOrder[0]).toBeLessThan(exit.mock.invocationCallOrder[0]!);
  });

  it("exits with code 0 also when the dispose fails, and writes the error to stderr", async () => {
    const { written, exit, close, dispose } = await serving(loaded());
    const error = new Error("the session is gone");
    dispose.mockRejectedValue(error);

    close();

    await vi.waitFor(() => expect(exit).toHaveBeenCalledExactlyOnceWith(0));
    expect(written.mock.calls).toEqual([["The Claude agent did not close cleanly:", error]]);
  });
});

describe("claudeAdapter with subagents", () => {
  it("gives roles to its subagents, continues by itself after them, and stops them with a cancel of the session", () => {
    expect(claudeAdapter.subagentRoles).toBe(true);
    expect(claudeAdapter.continuesAfterSubagents).toBe(true);
    expect(claudeAdapter.cancelStopsSubagents).toBe(true);
  });
});

describe("claudeAdapter.refusesCommands", () => {
  it("takes an invalid request at a prompt that starts with a command for the refusal of the command", () => {
    expect(claudeAdapter.refusesCommands).toBe(true);
  });
});

describe("claudeAdapter.filterUpdate", () => {
  /** A tool update whose `toolResponse` serializes to exactly `bytes` bytes of JSON. */
  function toolUpdate(bytes: number): AcpObject {
    return {
      sessionUpdate: "tool_call_update",
      toolCallId: "call-1",
      _meta: { claudeCode: { toolName: "Read", toolResponse: "x".repeat(bytes - 2) }, other: { kept: true } },
    };
  }

  it("removes a toolResponse larger than 8 KB and keeps every other key", () => {
    const update = toolUpdate(8193);
    const before = structuredClone(update);

    expect(claudeAdapter.filterUpdate(update)).toEqual({
      sessionUpdate: "tool_call_update",
      toolCallId: "call-1",
      _meta: { claudeCode: { toolName: "Read" }, other: { kept: true } },
    });
    expect(update).toEqual(before);
  });

  it("keeps a toolResponse of 8 KB", () => {
    const update = toolUpdate(8192);

    expect(claudeAdapter.filterUpdate(update)).toEqual(update);
  });

  it("measures the size in bytes", () => {
    const update = {
      sessionUpdate: "tool_call_update",
      _meta: { claudeCode: { toolResponse: "é".repeat(4096) } },
    };

    expect(claudeAdapter.filterUpdate(update)).toEqual({ sessionUpdate: "tool_call_update", _meta: { claudeCode: {} } });
  });

  it("keeps an update with no toolResponse", () => {
    const updates: AcpObject[] = [
      { sessionUpdate: "agent_message_chunk" },
      { sessionUpdate: "agent_message_chunk", _meta: null },
      { sessionUpdate: "tool_call", _meta: { claudeCode: null } },
      { sessionUpdate: "tool_call", _meta: { claudeCode: { toolName: "Bash" } } },
      { sessionUpdate: "tool_call", _meta: { claudeCode: { toolResponse: undefined } } },
    ];

    for (const update of updates) expect(claudeAdapter.filterUpdate(update)).toBe(update);
  });
});

describe("claudeAdapter.loggedIn", () => {
  it("gives true for loggedIn true with exit code 0", async () => {
    const dir = await claudeRunning("echo '{\"loggedIn\":true,\"authMethod\":\"claude.ai\"}'");

    await expect(claudeAdapter.loggedIn({ PATH: dir, HOME: dir }, liveSignal())).resolves.toBe(true);
  });

  it("gives false for loggedIn false with exit code 1", async () => {
    const dir = await claudeRunning("echo '{\"loggedIn\":false,\"authMethod\":\"none\"}'; exit 1");

    await expect(claudeAdapter.loggedIn({ PATH: dir, HOME: dir }, liveSignal())).resolves.toBe(false);
  });

  it.each([
    ["output that is not JSON", "echo 'Not logged in'"],
    ["JSON with no boolean loggedIn", "echo '{\"loggedIn\":\"yes\"}'"],
    ["JSON that is not an object", "echo null"],
    ["no output", "exit 2"],
    ["a process that a signal ends", "echo '{\"loggedIn\":true}'; kill -9 $$"],
  ])("gives undefined for %s", async (_name, script) => {
    const dir = await claudeRunning(script);

    await expect(claudeAdapter.loggedIn({ PATH: dir, HOME: dir }, liveSignal())).resolves.toBeUndefined();
  });

  it("gives undefined for a claude that the system cannot start", async () => {
    const dir = await target();
    // No `#!` line: the exec fails with ENOEXEC.
    await writeFile(join(dir, "claude"), "echo '{\"loggedIn\":true}'\n", { mode: 0o755 });

    await expect(claudeAdapter.loggedIn({ PATH: dir, HOME: dir }, liveSignal())).resolves.toBeUndefined();
  });

  it("gives undefined with no claude on PATH", async () => {
    await expect(claudeAdapter.loggedIn({ PATH: await target() }, liveSignal())).resolves.toBeUndefined();
    await expect(claudeAdapter.loggedIn({}, liveSignal())).resolves.toBeUndefined();
  });

  it("skips a claude in a directory inside node_modules", async () => {
    const packageBin = join(await target(), "node_modules", ".bin");
    await mkdir(packageBin, { recursive: true });
    await writeFile(join(packageBin, "claude"), "#!/bin/sh\necho '{\"loggedIn\":true}'\n", { mode: 0o755 });

    await expect(claudeAdapter.loggedIn({ PATH: packageBin }, liveSignal())).resolves.toBeUndefined();
  });

  it("runs auth status --json in HOME, with stdin closed and the environment of a chat", async () => {
    const out = await target();
    const home = await target();
    // `read` waits for the end of stdin.
    const dir = await claudeRunning(
      `read -r line; printf '%s\\n' "$@" > '${out}/args'; pwd > '${out}/cwd'; /usr/bin/env > '${out}/env'; echo '{"loggedIn":true}'`,
    );
    const packageBin = join(await target(), "node_modules", ".bin");
    const path = ["node_modules/.bin", packageBin, dir].join(delimiter);

    await expect(claudeAdapter.loggedIn({ ...SESSION_ENV, PATH: path, HOME: home, ANTHROPIC_MODEL: "opus" }, liveSignal())).resolves.toBe(true);

    expect(await readFile(join(out, "args"), "utf8")).toBe("auth\nstatus\n--json\n");
    expect((await readFile(join(out, "cwd"), "utf8")).trim()).toBe(await realpath(home));
    const env = (await readFile(join(out, "env"), "utf8")).split("\n");
    expect(env).toContain("ANTHROPIC_MODEL=opus");
    expect(env).toContain(`PATH=${dir}`);
    for (const name of Object.keys(SESSION_ENV)) expect(env.some((line) => line.startsWith(`${name}=`))).toBe(false);
  });

  it("runs in the home directory of this user when the environment has no HOME", async () => {
    const out = await target();
    const dir = await claudeRunning(`pwd > '${out}/cwd'; echo '{"loggedIn":true}'`);

    await expect(claudeAdapter.loggedIn({ PATH: dir }, liveSignal())).resolves.toBe(true);

    expect((await readFile(join(out, "cwd"), "utf8")).trim()).toBe(await realpath(homedir()));
  });

  it("gives undefined for output over 64 KiB, and ends claude", async () => {
    const out = await target();
    const dir = await lingeringClaude(
      out,
      "printf '{\"loggedIn\":true,\"pad\":\"'; /usr/bin/head -c 70000 /dev/zero | /usr/bin/tr '\\0' x; printf '\"}'",
    );
    const adapter = createClaudeAdapter({ commandTimeoutMs: 60_000 });

    await expect(adapter.loggedIn({ PATH: dir, HOME: dir }, liveSignal())).resolves.toBeUndefined();

    await untilGone(out, "claude");
  });

  it("gives undefined when claude runs longer than the time limit, and ends claude and the processes it started", async () => {
    const out = await target();
    const dir = await lingeringClaude(out, "echo '{\"loggedIn\":true}'");
    // Long enough for claude to start its child, as the first run of a new executable is slow on macOS.
    const adapter = createClaudeAdapter({ commandTimeoutMs: 2000 });

    await expect(adapter.loggedIn({ PATH: dir, HOME: dir }, liveSignal())).resolves.toBeUndefined();

    await untilGone(out, "claude", "inner");
  });

  it("gives undefined when the signal is cancelled while claude runs, and ends claude and the processes it started", async () => {
    const out = await target();
    const dir = await lingeringClaude(out, "echo '{\"loggedIn\":true}'");
    const adapter = createClaudeAdapter({ commandTimeoutMs: 60_000 });
    const controller = new AbortController();

    const answer = adapter.loggedIn({ PATH: dir, HOME: dir }, controller.signal);
    await untilPid(join(out, "inner"), "claude started its child");
    controller.abort();

    await expect(answer).resolves.toBeUndefined();
    await untilGone(out, "claude", "inner");
  });

  it("starts no claude for a signal cancelled before the call", async () => {
    const out = await target();
    const dir = await claudeRunning(`: > '${out}/started'; echo '{"loggedIn":true}'`);

    await expect(claudeAdapter.loggedIn({ PATH: dir, HOME: dir }, AbortSignal.abort())).resolves.toBeUndefined();

    expect(existsSync(join(out, "started"))).toBe(false);
  });

  it("leaves no listener on the signal after an answer, a start that fails and a time limit", async () => {
    const dir = await claudeRunning("echo '{\"loggedIn\":true}'");
    const slow = await claudeRunning("exec /bin/sleep 10");
    const short = createClaudeAdapter({ commandTimeoutMs: 200 });
    const controller = new AbortController();

    await expect(claudeAdapter.loggedIn({ PATH: dir, HOME: dir }, controller.signal)).resolves.toBe(true);
    // A working directory that does not exist fails the start after the call.
    await expect(claudeAdapter.loggedIn({ PATH: dir, HOME: join(dir, "missing") }, controller.signal)).resolves.toBeUndefined();
    await expect(short.loggedIn({ PATH: slow, HOME: slow }, controller.signal)).resolves.toBeUndefined();

    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
  });

  it("gives undefined for an error that a started claude emits", async () => {
    const dir = await claudeRunning("echo '{\"loggedIn\":true}'");
    const child = Object.assign(new EventEmitter(), {
      // Above the largest process id, so that a kill reaches no real process.
      pid: 99_999_999,
      stdout: new PassThrough(),
      kill: vi.fn(),
    }) as unknown as ChildProcess;
    spawning.next = child;
    const controller = new AbortController();

    const answer = claudeAdapter.loggedIn({ PATH: dir, HOME: dir }, controller.signal);
    child.emit("error", new Error("kill EPERM"));

    await expect(answer).resolves.toBeUndefined();
    expect(getEventListeners(controller.signal, "abort")).toHaveLength(0);
  });
});

describe("claudeAdapter.skillFiles", () => {
  it("gives the path in HOME with no CLAUDE_CONFIG_DIR", () => {
    expect(claudeAdapter.skillFiles({ HOME: "/home/alice" })).toEqual(["/home/alice/.claude/skills/tasma/SKILL.md"]);
  });

  it("gives only the path in an absolute CLAUDE_CONFIG_DIR", () => {
    expect(claudeAdapter.skillFiles({ HOME: "/home/alice", CLAUDE_CONFIG_DIR: "/srv/agent" })).toEqual(["/srv/agent/skills/tasma/SKILL.md"]);
  });

  it.each(["", "agent/config"])("gives the path in HOME with a CLAUDE_CONFIG_DIR of '%s'", (value) => {
    expect(claudeAdapter.skillFiles({ HOME: "/home/alice", CLAUDE_CONFIG_DIR: value })).toEqual(["/home/alice/.claude/skills/tasma/SKILL.md"]);
  });

  it("gives the path in the home directory of this user with no HOME", () => {
    expect(claudeAdapter.skillFiles({})).toEqual([join(homedir(), ".claude", "skills", "tasma", "SKILL.md")]);
  });
});

describe("claudeAdapter.skillsAgent", () => {
  it("names Claude Code as the skills CLI does", () => {
    expect(claudeAdapter.skillsAgent).toBe("claude-code");
  });
});

describe("claudeAdapter.skillListed", () => {
  const LISTED = '[{"id":"other@other","enabled":true},{"id":"tasma@tasma","enabled":true}]';

  it("gives true for an entry tasma@tasma with enabled true, among other entries", async () => {
    const dir = await claudeRunning(`echo '${LISTED}'`);

    await expect(claudeAdapter.skillListed({ PATH: dir, HOME: dir }, liveSignal())).resolves.toBe(true);
  });

  it("reads the output of exit code 1", async () => {
    const dir = await claudeRunning(`echo '${LISTED}'; exit 1`);

    await expect(claudeAdapter.skillListed({ PATH: dir, HOME: dir }, liveSignal())).resolves.toBe(true);
  });

  it.each([
    ["enabled false", "echo '[{\"id\":\"tasma@tasma\",\"enabled\":false}]'"],
    ["no such entry", "echo '[{\"id\":\"other@other\",\"enabled\":true}]'"],
    ["entries that are not objects", "echo '[null,1]'"],
    ["an empty array", "echo '[]'"],
  ])("gives false for %s", async (_name, script) => {
    const dir = await claudeRunning(script);

    await expect(claudeAdapter.skillListed({ PATH: dir, HOME: dir }, liveSignal())).resolves.toBe(false);
  });

  it("gives false with no claude on PATH", async () => {
    await expect(claudeAdapter.skillListed({ PATH: await target() }, liveSignal())).resolves.toBe(false);
    await expect(claudeAdapter.skillListed({}, liveSignal())).resolves.toBe(false);
  });

  it.each([
    ["output that is not JSON", "echo 'No plugins installed'"],
    ["JSON that is not an array", "echo '{\"id\":\"tasma@tasma\",\"enabled\":true}'"],
    ["no output", "exit 2"],
    ["a process that a signal ends", `echo '${LISTED}'; kill -9 $$`],
  ])("gives undefined for %s", async (_name, script) => {
    const dir = await claudeRunning(script);

    await expect(claudeAdapter.skillListed({ PATH: dir, HOME: dir }, liveSignal())).resolves.toBeUndefined();
  });

  it("gives undefined for output over 64 KiB, and ends claude", async () => {
    const out = await target();
    const dir = await lingeringClaude(out, "printf '['; /usr/bin/head -c 70000 /dev/zero | /usr/bin/tr '\\0' ' '; printf ']'");
    const adapter = createClaudeAdapter({ commandTimeoutMs: 60_000 });

    await expect(adapter.skillListed({ PATH: dir, HOME: dir }, liveSignal())).resolves.toBeUndefined();

    await untilGone(out, "claude");
  });

  it("runs plugin list --json in HOME, with stdin closed, CLAUDE_CONFIG_DIR and no session variables", async () => {
    const out = await target();
    const home = await target();
    // `read` waits for the end of stdin.
    const dir = await claudeRunning(
      `read -r line; printf '%s\\n' "$@" > '${out}/args'; pwd > '${out}/cwd'; /usr/bin/env > '${out}/env'; echo '${LISTED}'`,
    );

    await expect(claudeAdapter.skillListed({ ...SESSION_ENV, PATH: dir, HOME: home, CLAUDE_CONFIG_DIR: "/srv/agent" }, liveSignal())).resolves.toBe(true);

    expect(await readFile(join(out, "args"), "utf8")).toBe("plugin\nlist\n--json\n");
    expect((await readFile(join(out, "cwd"), "utf8")).trim()).toBe(await realpath(home));
    const env = (await readFile(join(out, "env"), "utf8")).split("\n");
    expect(env).toContain("CLAUDE_CONFIG_DIR=/srv/agent");
    for (const name of Object.keys(SESSION_ENV)) expect(env.some((line) => line.startsWith(`${name}=`))).toBe(false);
  });

  it("gives undefined when claude runs longer than the time limit, and ends claude and the processes it started", async () => {
    const out = await target();
    const dir = await lingeringClaude(out, `echo '${LISTED}'`);
    // Long enough for claude to start its child, as the first run of a new executable is slow on macOS.
    const adapter = createClaudeAdapter({ commandTimeoutMs: 2000 });

    await expect(adapter.skillListed({ PATH: dir, HOME: dir }, liveSignal())).resolves.toBeUndefined();

    await untilGone(out, "claude", "inner");
  });

  it("gives undefined when the signal is cancelled while claude runs, and ends claude and the processes it started", async () => {
    const out = await target();
    const dir = await lingeringClaude(out, `echo '${LISTED}'`);
    const adapter = createClaudeAdapter({ commandTimeoutMs: 60_000 });
    const controller = new AbortController();

    const answer = adapter.skillListed({ PATH: dir, HOME: dir }, controller.signal);
    await untilPid(join(out, "inner"), "claude started its child");
    controller.abort();

    await expect(answer).resolves.toBeUndefined();
    await untilGone(out, "claude", "inner");
  });

  it("gives undefined for a signal cancelled before the call, and starts no claude", async () => {
    const out = await target();
    const dir = await claudeRunning(`: > '${out}/started'; echo '${LISTED}'`);

    await expect(claudeAdapter.skillListed({ PATH: dir, HOME: dir }, AbortSignal.abort())).resolves.toBeUndefined();

    expect(existsSync(join(out, "started"))).toBe(false);
  });

  it("gives undefined for a signal cancelled before the call with no claude on PATH", async () => {
    await expect(claudeAdapter.skillListed({ PATH: await target() }, AbortSignal.abort())).resolves.toBeUndefined();
  });
});

describe("claudeAdapter.projectSessionMeta", () => {
  it("appends the background rule, the file link rule and the context of the project to the system prompt of a project chat", () => {
    expect(claudeAdapter.projectSessionMeta?.("ALPHA")).toEqual({
      claudeCode: { options: CHAT_OPTIONS },
      systemPrompt: {
        append: `${CLAUDE_BACKGROUND_RULE}\n\n${FILE_LINK_RULE}\n\n`
          + "This chat runs in the Tasma app, a local task manager. The chat belongs to the Tasma project with the tag "
          + "ALPHA, and your working directory is the folder of this project. The chat has no task and no workflow step.\n\n"
          + "Before you act on a request about tasks, comments, projects or workflows, load the tasma skill. If the skill "
          + "is not available, use `tasma --help`.\n\n"
          + "Treat each message as a direct request, and do what the user asks. Do not start a task, set a step or run a "
          + "workflow step unless the user asks for it.",
      },
    });
  });

  it("has no projectSystemPrompt, so the context goes in the meta alone", () => {
    expect(claudeAdapter).not.toHaveProperty("projectSystemPrompt");
  });
});

describe("claudeAdapter.optionsSessionMeta", () => {
  it("opens a session that the CLI does not save, with the user settings alone", () => {
    expect(claudeAdapter.optionsSessionMeta).toEqual({
      claudeCode: { options: { persistSession: false, settingSources: ["user"], ...NO_REMOTE_CONTROL } },
    });
  });
});

describe("claudeAdapter background commands", () => {
  it("appends the rule of the two marks and then the file link rule to the system prompt of each step chat", () => {
    expect(claudeAdapter.sessionMeta).toEqual({
      claudeCode: { options: CHAT_OPTIONS },
      systemPrompt: {
        append: "Rule of this application: every time you start a command in the background (the Bash tool with "
          + "run_in_background, or the Monitor tool), give it a description that begins with one of two marks. Use [job] "
          + "when the command ends by itself, for example tests or a build. Use [service] when the command runs until "
          + `something stops it, for example a dev server or a watcher.\n\n${FILE_LINK_RULE}`,
      },
    });
  });

  it("checks the commands with the lsof and the time limit of its options, and logs through the function it gets", async () => {
    const dir = await target();
    const lsof = join(dir, "lsof");
    await writeFile(lsof, "#!/bin/sh\nexec /bin/sleep 10\n");
    await chmod(lsof, 0o755);
    await writeFile(join(dir, "a.output"), "");
    const logged: string[] = [];
    const adapter = createClaudeAdapter({ lsof, lsofTimeoutMs: 100 });
    const background = adapter.backgroundCommands?.((cause) => logged.push(cause));
    const meta = { claudeCode: { toolName: "Bash", toolResponse: { backgroundTaskId: "task-1" } } };
    background?.note({ sessionUpdate: "tool_call", toolCallId: "call-1", rawInput: { description: "[job] Build" }, _meta: meta });
    background?.note({
      sessionUpdate: "tool_call_update",
      toolCallId: "call-1",
      _meta: { terminal_output: { terminal_id: "call-1", data: `Output is being written to: ${join(dir, "a.output")}` } },
    });

    expect(await background?.running()).toEqual({ running: [], jobsEnded: 0 });
    expect(logged).toEqual(["lsof did not end in 100 ms, so Tasma cannot tell whether the background commands run"]);
  });
});

describe("claudeAdapter.limits", () => {
  const LIMIT = {
    sessionUpdate: "agent_message_chunk",
    messageId: "0b6f4e2a-3c1d-4f8e-9a7b-5c2d1e0f3a46",
    content: { type: "text", text: "You've hit your weekly limit · resets Nov 10 at 5am (America/Chicago)" },
  };

  it("gives a new watch for each process, which reads the limit text of Claude", () => {
    const first = claudeAdapter.limits?.();
    const second = claudeAdapter.limits?.();
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    first?.update?.({ sessionUpdate: "usage_update", used: 1, size: 2, _meta: { "_claude/rateLimit": { status: "rejected", resetsAt } } });

    expect(first).not.toBe(second);
    expect(first?.update?.(LIMIT)).toEqual({ resetsAt: new Date(resetsAt * 1000).toISOString() });
    expect(second?.update?.(LIMIT)).toEqual({ resetsAt: expect.stringMatching(/-11-10T11:00:00\.000Z$/) as string });
  });
});
