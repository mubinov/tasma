import { join } from "node:path";
import { argv, stderr, stdout } from "node:process";
import { Readable } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { plant, projectsRoot } from "./helpers.js";

// The entry point reads the real argv and writes to the real stream, so the
// process is prepared around the one import that runs it. vitest keeps an
// imported module, so each test imports a new one.
const original = [...argv];

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  argv.splice(0, argv.length, ...original);
  process.exitCode = 0;
  vi.restoreAllMocks();
});

/** Runs the entry point with `args` after the script path, and gives the spy of the serve of each adapter. */
async function main(...args: string[]) {
  // Everything after the node executable is replaced: main.ts reads
  // argv.slice(2), so the script path has to be filled as well.
  argv.splice(1, argv.length, "tasma-daemon", ...args);
  const { AGENT_ADAPTERS } = await import("../src/lifecycle/run.js");
  const served = AGENT_ADAPTERS.map((adapter) => vi.spyOn(adapter, "serve").mockResolvedValue());
  await import("../src/main.js");
  return served;
}

it("hands argv to the daemon and reports the code it returns", async () => {
  const written = vi.spyOn(stderr, "write").mockReturnValue(true);
  // The value is no port at all, so the run ends while the flag is read and nothing binds.
  await main("--port", "nonsense");

  expect(written).toHaveBeenCalledWith('tasma-daemon: --port must be a whole number from 0 to 65535: "nonsense"\n');
  expect(process.exitCode).toBe(1);
});

it.each([
  ["claude", [1, 0]],
  ["codex", [0, 1]],
])("serves the agent that --agent %s names, and starts no daemon", async (agent, calls) => {
  const written = vi.spyOn(stderr, "write").mockReturnValue(true);

  const served = await main("--agent", agent);

  expect(served.map((serve) => serve.mock.calls.length)).toEqual(calls);
  expect(written).not.toHaveBeenCalled();
  expect(process.exitCode ?? 0).toBe(0);
});

it("writes the files of the folder that the request on stdin names as JSON at --list-files, and starts no daemon", async () => {
  const folder = await projectsRoot();
  await plant(join(folder, "src/cart.ts"), "");
  const written = vi.spyOn(stdout, "write").mockReturnValue(true);
  const limits = { cap: 1000, bytes: 1024 * 1024, home: "/home-of-no-one", uid: process.getuid!() };
  vi.spyOn(process, "stdin", "get").mockReturnValue(Readable.from([JSON.stringify({ folder, limits })]) as typeof process.stdin);

  const served = await main("--list-files");

  expect(written).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ files: ["src/cart.ts"], truncated: false }));
  for (const serve of served) expect(serve).not.toHaveBeenCalled();
  expect(process.exitCode ?? 0).toBe(0);
});

it.each(["--agent nonsense", "--agent", "--agent claude --version", "--agent codex --version"])("refuses %s, and serves nothing", async (line) => {
  const written = vi.spyOn(stderr, "write").mockReturnValue(true);

  const served = await main(...line.split(" "));

  expect(written).toHaveBeenCalledWith("tasma-daemon: --agent takes the name of one agent: claude, codex\n");
  expect(process.exitCode).toBe(1);
  for (const serve of served) expect(serve).not.toHaveBeenCalled();
});
