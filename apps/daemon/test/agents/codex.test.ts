import { existsSync } from "node:fs";
import { chmod, mkdir, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RequestError } from "@agentclientprotocol/sdk";
import type { AcpObject } from "@tasma/protocol";
import type { AgentLaunch } from "../../src/agents/adapter.js";
import { codexAdapter, codexLimits, createCodexAdapter } from "../../src/agents/codex.js";
import { CODEX_BACKGROUND_RULE } from "../../src/agents/codex-background.js";
import { FILE_LINK_RULE } from "../../src/agents/chat-rules.js";
import { SESSION_ENV, target, untilGone } from "../helpers.js";

/** Counts the evaluations of the adapter entry. The real entry would serve ACP over the stdio of the test worker. */
const entry = vi.hoisted(() => ({ evaluated: 0 }));

vi.mock("@agentclientprotocol/codex-acp/dist/index.js", () => {
  entry.evaluated += 1;
  return {};
});

/** Options of `codex-acp` that an ACP client sets for the adapter, and the header value it gives `codex app-server`. */
const CODEX_ACP_OPTIONS = {
  INITIAL_AGENT_MODE: "agent-full-access",
  CODEX_CONFIG: "{}",
  DEFAULT_AUTH_REQUEST: "chatgpt",
  MODEL_PROVIDER: "gateway",
  APP_SERVER_LOGS: "/srv/logs",
  DISABLE_MCP_CONFIG_FILTERING: "true",
  CODEX_ACP_PROMPT_SUGGESTIONS: "false",
  CODEX_ACP_PROVIDER_HEADER_0: "secret",
};

/** The Codex config of the threads of a Tasma chat. */
const TASMA_CODEX_CONFIG = '{"features":{"default_mode_request_user_input":true},"suppress_unstable_features_warning":true}';

/** A directory holding an executable `codex` that runs `script`. */
async function codexRunning(script: string): Promise<{ dir: string; codex: string }> {
  const dir = await target();
  const codex = join(dir, "codex");
  await writeFile(codex, `#!/bin/sh\n${script}\n`);
  await chmod(codex, 0o755);
  return { dir, codex };
}

function launched(env: Record<string, string | undefined>, adapter = codexAdapter): AgentLaunch {
  const launch = adapter.launch(env);
  if (!("command" in launch)) throw new Error(`the launch failed: ${JSON.stringify(launch)}`);
  return launch;
}

function liveSignal(): AbortSignal {
  return new AbortController().signal;
}

/** Each line of the environment that the stand-in `codex` wrote, and its arguments. */
async function seenBy(out: string): Promise<{ args: string; env: string[] }> {
  return {
    args: await readFile(join(out, "args"), "utf8"),
    env: (await readFile(join(out, "env"), "utf8")).split("\n"),
  };
}

function recording(out: string, then: string): string {
  return `printf '%s\\n' "$@" > '${out}/args'; /usr/bin/env > '${out}/env'; ${then}`;
}

describe("codexAdapter", () => {
  it("names the agent, the skills agent and the texts of its failures", () => {
    expect(codexAdapter.agent).toBe("codex");
    expect(codexAdapter.skillsAgent).toBe("codex");
    expect(codexAdapter.notLoggedIn).toBe('Codex is not logged in. Run "codex login" in a terminal.');
    expect(codexAdapter.sessionGone).toBe("Codex no longer has the conversation of this chat. Start a new chat for this step.");
    expect(codexAdapter.projectSessionGone).toBe("Codex no longer has the conversation of this chat. Start a new chat.");
  });

  it("has no session meta", () => {
    expect(codexAdapter).not.toHaveProperty("sessionMeta");
    expect(codexAdapter).not.toHaveProperty("projectSessionMeta");
  });

  it("appends the background rule and then the file link rule to the system prompt of a step chat", () => {
    expect(codexAdapter.stepSystemPrompt).toBe(`${CODEX_BACKGROUND_RULE}\n\n${FILE_LINK_RULE}`);
  });

  it("has a rule that asks for both marks at the end of the command line", () => {
    expect(CODEX_BACKGROUND_RULE).toContain("`npm test # [job]`");
    expect(CODEX_BACKGROUND_RULE).toContain("`npm run dev # [service]`");
  });

  it("has a file link rule that shows an absolute link and asks to encode a space, #, ? and % in the path", () => {
    expect(FILE_LINK_RULE).toContain("](/Users/me/projects/shop/src/cart.ts#L12)");
    expect(FILE_LINK_RULE).toContain("Write each space, `#`, `?` and `%` in the path as `%20`, `%23`, `%3F` and `%25`.");
  });

  it("gives a new tracker of background commands for each process", async () => {
    const first = codexAdapter.backgroundCommands?.(() => {});
    first?.note({ sessionUpdate: "tool_call", toolCallId: "call-1", kind: "execute", status: "in_progress", title: "pnpm test # [job]" });

    expect(await first?.running()).toEqual({ running: [{ mark: "job", name: "pnpm test", toolCallId: "call-1" }], jobsEnded: 0 });
    expect(await codexAdapter.backgroundCommands?.(() => {}).running()).toEqual({ running: [], jobsEnded: 0 });
  });

  it("appends the background rule, the file link rule and the context of the project to the system prompt of a project chat", () => {
    expect(codexAdapter.projectSystemPrompt?.("ALPHA")).toBe(
      `${CODEX_BACKGROUND_RULE}\n\n${FILE_LINK_RULE}\n\n`
      + "This chat runs in the Tasma app, a local task manager. The chat belongs to the Tasma project with the tag "
      + "ALPHA, and your working directory is the folder of this project. The chat has no task and no workflow step.\n\n"
      + "Before you act on a request about tasks, comments, projects or workflows, load the tasma skill. If the skill "
      + "is not available, use `tasma --help`.\n\n"
      + "Treat each message as a direct request, and do what the user asks. Do not start a task, set a step or run a "
      + "workflow step unless the user asks for it.",
    );
  });

  it("refreshes its options with an empty meta, and closes its session before each end of its process", () => {
    expect(codexAdapter.optionsSessionMeta).toEqual({});
    expect(codexAdapter.closeBeforeEnd).toBe(true);
  });

  it("gives no role to its subagents, does not continue by itself after them, and needs a cancel of each one", () => {
    expect(codexAdapter.subagentRoles).toBeUndefined();
    expect(codexAdapter.continuesAfterSubagents).toBeUndefined();
    expect(codexAdapter.cancelStopsSubagents).toBeUndefined();
  });

  it("does not take an invalid request at a prompt for the refusal of a command", () => {
    expect(codexAdapter.refusesCommands).toBeUndefined();
  });

  it("reads each error of Codex for a thread it does not have as a lost session", () => {
    expect(codexAdapter.sessionLost?.("no rollout found for thread id 0199a4f2-7c1e-7d40-9b6a-3f2e8c5d1a70")).toBe(true);
    expect(codexAdapter.sessionLost?.("thread not loaded: 0199a4f2-7c1e-7d40-9b6a-3f2e8c5d1a70")).toBe(true);
    expect(codexAdapter.sessionLost?.("Codex process has exited with code 1: unknown flag")).toBe(false);
  });

  it("keeps each update as the agent sends it", () => {
    const update: AcpObject = { sessionUpdate: "tool_call_update", _meta: { other: { kept: true } } };

    expect(codexAdapter.filterUpdate(update)).toBe(update);
  });
});

describe("codexAdapter.launch", () => {
  it("gives missing with no codex on PATH in each runtime, and resolves nothing", async () => {
    const empty = await target();
    const resolve = vi.fn((specifier: string) => specifier);

    for (const runtime of ["node", "bun", "compiled"] as const) {
      const adapter = createCodexAdapter({ host: { runtime, resolve } });
      expect(adapter.launch({ PATH: empty })).toEqual({ missing: "Codex is not installed" });
      expect(adapter.launch({})).toEqual({ missing: "Codex is not installed" });
    }
    expect(resolve).not.toHaveBeenCalled();
  });

  it("skips a codex that cannot run and a codex in a directory inside node_modules", async () => {
    const plain = await target();
    await writeFile(join(plain, "codex"), "#!/bin/sh\n", { mode: 0o644 });
    const packageBin = join(await target(), "node_modules", ".bin");
    await mkdir(packageBin, { recursive: true });
    await writeFile(join(packageBin, "codex"), "#!/bin/sh\n", { mode: 0o755 });
    const runnable = await codexRunning("");

    const launch = launched({ PATH: [plain, packageBin, runnable.dir].join(delimiter) });

    expect(launch.env.CODEX_PATH).toBe(runnable.codex);
  });

  it("keeps a link to codex as found on PATH", async () => {
    const real = await codexRunning("");
    const links = await target();
    await symlink(real.codex, join(links, "codex"));

    expect(launched({ PATH: links }).env.CODEX_PATH).toBe(join(links, "codex"));
  });

  it("runs the adapter under this runtime with the environment of the daemon, no variable of a session and no option of the adapter but the Codex config of Tasma", async () => {
    const bin = await codexRunning("");
    const packageBin = join(await target(), "node_modules", ".bin");

    const launch = launched({
      ...SESSION_ENV,
      ...CODEX_ACP_OPTIONS,
      PATH: ["node_modules/.bin", packageBin, bin.dir, "/usr/bin"].join(delimiter),
      HOME: "/home/alice",
      CODEX_HOME: "/srv/codex",
    });

    expect(launch.command).toBe(process.execPath);
    expect(launch.args).toHaveLength(1);
    expect(launch.args[0]).toMatch(/codex-acp[/\\]dist[/\\]index\.js$/);
    expect(existsSync(launch.args[0] ?? "")).toBe(true);
    expect(launch.env).toEqual({
      PATH: [bin.dir, "/usr/bin"].join(delimiter),
      HOME: "/home/alice",
      CODEX_HOME: "/srv/codex",
      CODEX_PATH: bin.codex,
      CODEX_CONFIG: TASMA_CODEX_CONFIG,
    });
  });

  it("gives the adapter the Codex config of Tasma alone, also when the environment holds another CODEX_CONFIG", async () => {
    const bin = await codexRunning("");
    const own = '{"features":{"default_mode_request_user_input":false},"model":"other"}';

    expect(launched({ PATH: bin.dir, CODEX_CONFIG: own }).env.CODEX_CONFIG).toBe(TASMA_CODEX_CONFIG);
    expect(launched({ PATH: bin.dir }).env.CODEX_CONFIG).toBe(TASMA_CODEX_CONFIG);
  });

  it("runs the adapter under bun with no bunfig.toml and no .env of the chat folder", async () => {
    const bin = await codexRunning("");
    const adapter = createCodexAdapter({ host: { runtime: "bun", resolve: () => "file:///opt/app/adapter/dist/index.js" } });

    const launch = launched({ PATH: bin.dir }, adapter);

    expect(launch.command).toBe(process.execPath);
    expect(launch.args).toEqual(["--no-env-file", "--config=/dev/null", "/opt/app/adapter/dist/index.js"]);
  });

  it("runs the agent mode of the compiled daemon, and resolves nothing", async () => {
    const bin = await codexRunning("");
    const resolve = vi.fn((specifier: string) => specifier);
    const adapter = createCodexAdapter({ host: { runtime: "compiled", resolve } });

    const launch = launched({ ...SESSION_ENV, ...CODEX_ACP_OPTIONS, PATH: bin.dir, HOME: "/home/alice" }, adapter);

    expect(launch).toEqual({
      command: process.execPath,
      args: ["--agent", "codex"],
      env: { PATH: bin.dir, HOME: "/home/alice", CODEX_PATH: bin.codex, CODEX_CONFIG: TASMA_CODEX_CONFIG },
    });
    expect(resolve).not.toHaveBeenCalled();
  });

  it("fails when the adapter package cannot be resolved", async () => {
    const bin = await codexRunning("");
    const adapter = createCodexAdapter({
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

describe("codexAdapter.serve", () => {
  it("evaluates the entry of the adapter package, which serves ACP in this process", async () => {
    expect(entry.evaluated).toBe(0);

    await codexAdapter.serve?.();

    expect(entry.evaluated).toBe(1);
  });
});

describe("codexAdapter.loggedIn", () => {
  it("runs login status in HOME with the environment of a chat, and gives true for exit code 0", async () => {
    const out = await target();
    const home = await target();
    const { dir } = await codexRunning(recording(out, `pwd > '${out}/cwd'; echo 'Logged in using ChatGPT' >&2`));

    await expect(codexAdapter.loggedIn({ ...SESSION_ENV, PATH: dir, HOME: home, CODEX_HOME: "/srv/codex" }, liveSignal())).resolves.toBe(true);

    const seen = await seenBy(out);
    expect(seen.args).toBe("login\nstatus\n");
    expect((await readFile(join(out, "cwd"), "utf8")).trim()).toBe(await realpath(home));
    expect(seen.env).toContain("CODEX_HOME=/srv/codex");
    expect(seen.env).toContain(`PATH=${dir}`);
    for (const name of Object.keys(SESSION_ENV)) expect(seen.env.some((line) => line.startsWith(`${name}=`))).toBe(false);
  });

  it("gives false for exit code 1", async () => {
    const { dir } = await codexRunning("echo 'Not logged in' >&2; exit 1");

    await expect(codexAdapter.loggedIn({ PATH: dir, HOME: dir }, liveSignal())).resolves.toBe(false);
  });

  it.each([
    ["exit code 2", "exit 2"],
    ["a process that a signal ends", "kill -9 $$"],
  ])("gives undefined for %s", async (_name, script) => {
    const { dir } = await codexRunning(script);

    await expect(codexAdapter.loggedIn({ PATH: dir, HOME: dir }, liveSignal())).resolves.toBeUndefined();
  });

  it("gives undefined when codex runs longer than the time limit, and ends codex", async () => {
    const out = await target();
    const { dir } = await codexRunning(`echo $$ > '${out}/codex'; exec /bin/sleep 10`);
    // Long enough for codex to write its process id, as the first run of a new executable is slow on macOS.
    const adapter = createCodexAdapter({ commandTimeoutMs: 2000 });

    await expect(adapter.loggedIn({ PATH: dir, HOME: dir }, liveSignal())).resolves.toBeUndefined();

    await untilGone(out, "codex");
  });

  it("gives undefined with no codex on PATH", async () => {
    await expect(codexAdapter.loggedIn({ PATH: await target() }, liveSignal())).resolves.toBeUndefined();
    await expect(codexAdapter.loggedIn({}, liveSignal())).resolves.toBeUndefined();
  });
});

describe("codexAdapter.skillFiles", () => {
  it("gives the shared skills folder and the folder of the Codex home in HOME", () => {
    expect(codexAdapter.skillFiles({ HOME: "/home/alice" })).toEqual([
      "/home/alice/.agents/skills/tasma/SKILL.md",
      "/home/alice/.codex/skills/tasma/SKILL.md",
    ]);
  });

  it("gives the folder of an absolute CODEX_HOME", () => {
    expect(codexAdapter.skillFiles({ HOME: "/home/alice", CODEX_HOME: "/srv/codex" })).toEqual([
      "/home/alice/.agents/skills/tasma/SKILL.md",
      "/srv/codex/skills/tasma/SKILL.md",
    ]);
  });

  it.each(["", "codex/home"])("gives the folder of the Codex home in HOME with a CODEX_HOME of '%s'", (value) => {
    expect(codexAdapter.skillFiles({ HOME: "/home/alice", CODEX_HOME: value })).toEqual([
      "/home/alice/.agents/skills/tasma/SKILL.md",
      "/home/alice/.codex/skills/tasma/SKILL.md",
    ]);
  });

  it("gives the paths in the home directory of this user with no HOME", () => {
    expect(codexAdapter.skillFiles({})).toEqual([
      join(homedir(), ".agents", "skills", "tasma", "SKILL.md"),
      join(homedir(), ".codex", "skills", "tasma", "SKILL.md"),
    ]);
  });
});

describe("codexAdapter.skillListed", () => {
  const plugins = (...installed: unknown[]) => `echo '${JSON.stringify({ installed })}'`;

  it("runs plugin list --marketplace tasma --json with the environment of a chat, and gives true for an enabled tasma@tasma among other entries", async () => {
    const out = await target();
    const listed = plugins({ pluginId: "other@other", enabled: true }, { pluginId: "tasma@tasma", enabled: true });
    const { dir } = await codexRunning(recording(out, listed));

    await expect(codexAdapter.skillListed({ ...SESSION_ENV, PATH: dir, HOME: dir, CODEX_HOME: "/srv/codex" }, liveSignal())).resolves.toBe(true);

    const seen = await seenBy(out);
    expect(seen.args).toBe("plugin\nlist\n--marketplace\ntasma\n--json\n");
    expect(seen.env).toContain("CODEX_HOME=/srv/codex");
    for (const name of Object.keys(SESSION_ENV)) expect(seen.env.some((line) => line.startsWith(`${name}=`))).toBe(false);
  });

  it.each([
    ["a disabled tasma@tasma", plugins({ pluginId: "tasma@tasma", enabled: false })],
    ["no such entry", plugins({ pluginId: "other@other", enabled: true })],
    ["entries that are not objects", plugins(null, 1)],
    ["an empty list", plugins()],
  ])("gives false for %s", async (_name, script) => {
    const { dir } = await codexRunning(script);

    await expect(codexAdapter.skillListed({ PATH: dir, HOME: dir }, liveSignal())).resolves.toBe(false);
  });

  it.each([
    ["an exit code other than 0", `${plugins({ pluginId: "tasma@tasma", enabled: true })}; exit 1`],
    ["output that is not JSON", "echo 'No plugins installed'"],
    ["JSON with no installed array", "echo '{\"installed\":{}}'"],
    ["JSON that is not an object", "echo null"],
    ["a process that a signal ends", "kill -9 $$"],
  ])("gives undefined for %s", async (_name, script) => {
    const { dir } = await codexRunning(script);

    await expect(codexAdapter.skillListed({ PATH: dir, HOME: dir }, liveSignal())).resolves.toBeUndefined();
  });

  it("gives false with no codex on PATH", async () => {
    await expect(codexAdapter.skillListed({ PATH: await target() }, liveSignal())).resolves.toBe(false);
    await expect(codexAdapter.skillListed({}, liveSignal())).resolves.toBe(false);
  });

  it("gives undefined for a signal cancelled before the call, and starts no codex", async () => {
    const out = await target();
    const { dir } = await codexRunning(`: > '${out}/started'; ${plugins()}`);

    await expect(codexAdapter.skillListed({ PATH: dir, HOME: dir }, AbortSignal.abort())).resolves.toBeUndefined();
    await expect(codexAdapter.skillListed({ PATH: await target() }, AbortSignal.abort())).resolves.toBeUndefined();

    expect(existsSync(join(out, "started"))).toBe(false);
  });
});

describe("codexAdapter.limits", () => {
  const TEXT = "You've hit your usage limit. Try again later.";

  it("reads no update, and frees the agent at the end of a turn", () => {
    expect(codexAdapter.limits?.()).not.toHaveProperty("update");
    expect(codexAdapter.limits?.().turnEndFrees).toBe(true);
  });

  it("gives a limit with no reset time for a rejection of Codex for a usage limit", () => {
    expect(codexAdapter.limits?.().failure(RequestError.internalError({ message: TEXT, codexErrorInfo: "usageLimitExceeded" })))
      .toEqual({});
  });

  describe("on a machine in Tokyo at 5:00 AM", () => {
    beforeEach(() => {
      vi.stubEnv("TZ", "Asia/Tokyo");
      vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-01-15T20:00:00.000Z") });
    });

    afterEach(() => {
      vi.useRealTimers();
      vi.unstubAllEnvs();
    });

    it("gives a reset time in the zone and at the clock of the machine", () => {
      const error = RequestError.internalError({ message: "You've hit your usage limit. Try again at 3:04 PM.", codexErrorInfo: "usageLimitExceeded" });

      expect(codexAdapter.limits?.().failure(error)).toEqual({ resetsAt: "2026-01-16T06:04:00.000Z" });
    });
  });

  it.each<[string, unknown]>([
    ["a rejection for another error of Codex", RequestError.internalError({ message: TEXT, codexErrorInfo: "serverOverloaded" })],
    ["a rejection with no data", RequestError.internalError()],
    ["an error that is not a rejection", new Error(TEXT)],
  ])("gives nothing for %s", (_case, error) => {
    expect(codexAdapter.limits?.().failure(error)).toBeUndefined();
  });
});

describe("codexLimits", () => {
  /** 2:00 PM in Chicago, 5:00 AM of the next day in Tokyo. */
  const TWO_PM = Date.parse("2026-01-15T20:00:00.000Z");

  const CHICAGO = "America/Chicago";

  function limitOf(message: unknown, options: { now?: number; zone?: string } = {}): unknown {
    const { now = TWO_PM, zone = CHICAGO } = options;
    const data = message === undefined ? { codexErrorInfo: "usageLimitExceeded" } : { message, codexErrorInfo: "usageLimitExceeded" };
    return codexLimits({ now: () => now, zone }).failure(RequestError.internalError(data));
  }

  it.each<[string, string]>([
    ["You've hit your usage limit. Try again at 3:04 PM.", "2026-01-15T21:04:00.000Z"],
    ["You've hit your usage limit. Try again at 12:15 AM.", "2026-01-16T06:15:00.000Z"],
    ["You've hit your usage limit. Try again at 12:30 PM.", "2026-01-16T18:30:00.000Z"],
    ["You've hit your usage limit. Upgrade your plan or try again at Sep 12th, 2025 3:04 PM.", "2025-09-12T20:04:00.000Z"],
    ["You've hit your usage limit. Try again at Jan 1st, 2027 9:00 AM.", "2027-01-01T15:00:00.000Z"],
    ["You've hit your usage limit. Try again at Feb 22nd, 2027 12:00 AM.", "2027-02-22T06:00:00.000Z"],
    ["You've hit your usage limit. Try again at Mar 3rd, 2027 12:30 PM.", "2027-03-03T18:30:00.000Z"],
    ["You've hit your usage limit. Try again at Apr 4th, 2027 11:59 PM.", "2027-04-05T04:59:00.000Z"],
  ])("reads the reset time of %s", (message, resetsAt) => {
    expect(limitOf(message)).toEqual({ resetsAt });
  });

  it("gives the time of the current minute for a rejection in the minute of the text, not the next day", () => {
    const message = "You've hit your usage limit. Try again at 3:04 PM.";

    expect(limitOf(message, { now: Date.parse("2026-01-15T21:04:30.000Z") })).toEqual({ resetsAt: "2026-01-15T21:04:00.000Z" });
  });

  it("reads the time in the zone of its options", () => {
    expect(limitOf("You've hit your usage limit. Try again at 3:04 PM.", { zone: "Asia/Tokyo" }))
      .toEqual({ resetsAt: "2026-01-16T06:04:00.000Z" });
  });

  it.each<[string, unknown]>([
    ["a text that says later", "You've hit your usage limit. Try again later."],
    ["the text that asks to upgrade to Plus", "You've hit your usage limit. Upgrade to Plus to continue using Codex (https://example.com/plus)."],
    ["a time with no AM or PM", "You've hit your usage limit. Try again at 15:04."],
    ["no message", undefined],
    ["a message that is not a string", 7],
  ])("gives a limit with no reset time for %s", (_case, message) => {
    expect(limitOf(message)).toEqual({});
  });

  it("gives a limit with no reset time for a zone that Intl does not know", () => {
    expect(limitOf("You've hit your usage limit. Try again at 3:04 PM.", { zone: "Mars/Olympus_Mons" })).toEqual({});
  });

  it("reads a long text with no match in linear time", () => {
    const message = `You've hit your usage limit.${" or try again at Sep 12th, 2025 ".repeat(20_000)}`;
    const start = performance.now();

    expect(limitOf(message)).toEqual({});
    expect(performance.now() - start).toBeLessThan(500);
  });
});
