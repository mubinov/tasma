import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createFileLister, selfCommand } from "../../src/files/lister.js";
import { plant, projectsRoot } from "../helpers.js";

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

/** `tasma-daemon --list-files` from the source: Node runs it with its types stripped. */
const LIST_CHILD = [process.execPath, new URL("./list-child.ts", import.meta.url).pathname];

const limits = { cap: 1000, bytes: 1000, home: "/home-of-no-one", uid: process.getuid!() };

/**
 * A child that adds its pid as a line of `log`, then answers `files` after
 * `delayMs`, or never when `delayMs` is undefined.
 */
function fakeChild(log: string, files: string[], delayMs?: number): string[] {
  const answer = JSON.stringify({ files, truncated: false });
  const end = delayMs === undefined ? "setInterval(() => {}, 1000);" : `setTimeout(() => process.stdout.write(${JSON.stringify(answer)}), ${delayMs});`;
  const script = `require("node:fs").appendFileSync(${JSON.stringify(log)}, process.pid + "\\n"); ${end}`;
  // `--` ends the options of Node, so the argument of the lister reaches the script.
  return [process.execPath, "-e", script, "--"];
}

async function pids(log: string): Promise<number[]> {
  const text = await readFile(log, "utf8").catch(() => "");
  return text.split("\n").filter(Boolean).map(Number);
}

/** Whether a process with this pid is still alive, after a short wait for a killed one to end. */
async function alive(pid: number): Promise<boolean> {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    try {
      process.kill(pid, 0);
    } catch {
      return false;
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return true;
}

describe("createFileLister", () => {
  it("answers the walk of the child process", async () => {
    const folder = await projectsRoot();
    await plant(join(folder, ".gitignore"), "*.log\n");
    await plant(join(folder, "src/cart.ts"), "");
    await plant(join(folder, "debug.log"), "");

    const lister = createFileLister({ command: LIST_CHILD });

    await expect(lister.list(folder, limits)).resolves.toEqual({ files: [".gitignore", "src/cart.ts"], truncated: false });
  });

  it("sends the request on the stdin of the child, and keeps it out of the arguments", async () => {
    const answer = "JSON.stringify({ files: [...process.argv.slice(1), request], truncated: false })";
    const script = `require("node:stream/consumers").text(process.stdin).then((request) => process.stdout.write(${answer}));`;
    const lister = createFileLister({ command: [process.execPath, "-e", script, "--"] });

    await expect(lister.list("/shop", limits)).resolves.toEqual({
      files: ["--list-files", JSON.stringify({ folder: "/shop", limits })],
      truncated: false,
    });
  });

  it("fails with the error of a write to the stdin of the child", async () => {
    const stdin = Object.assign(new EventEmitter(), { end: () => stdin.emit("error", new Error("write EPIPE")) });
    const stdout = new EventEmitter();
    const child = Object.assign(new EventEmitter(), { pid: 1, stdin, stdout, stderr: null, kill: () => false });
    spawning.next = child as unknown as ChildProcess;
    const lister = createFileLister();

    await expect(lister.list("/one", limits)).rejects.toThrow("write EPIPE");
  });

  it("kills the child at the time limit and answers an empty cut list", async () => {
    const log = join(await projectsRoot(), "pids");
    const lister = createFileLister({ command: fakeChild(log, ["a.ts"]), timeLimitMs: 500 });

    await expect(lister.list("/anywhere", limits)).resolves.toEqual({ files: [], truncated: true });

    const [pid] = await pids(log);
    expect(pid).toBeDefined();
    expect(await alive(pid!)).toBe(false);
  });

  it("shares the walk of a folder that is still running, and starts a new one after it ends", async () => {
    const log = join(await projectsRoot(), "pids");
    const lister = createFileLister({ command: fakeChild(log, ["a.ts"], 300) });

    const [first, second, other] = await Promise.all([
      lister.list("/one", limits),
      lister.list("/one", limits),
      lister.list("/two", limits),
    ]);
    const third = await lister.list("/one", limits);

    expect([first, second, other, third]).toEqual(Array(4).fill({ files: ["a.ts"], truncated: false }));
    expect(await pids(log)).toHaveLength(3);
  });

  it("kills each running child at stop, and answers an empty cut list to each call", async () => {
    const log = join(await projectsRoot(), "pids");
    const lister = createFileLister({ command: fakeChild(log, ["a.ts"]) });
    const running = lister.list("/one", limits);
    while ((await pids(log)).length === 0) await new Promise((resolve) => setTimeout(resolve, 20));

    lister.stop();

    await expect(running).resolves.toEqual({ files: [], truncated: true });
    await expect(lister.list("/two", limits)).resolves.toEqual({ files: [], truncated: true });
    const [pid] = await pids(log);
    expect(await alive(pid!)).toBe(false);
    expect(await pids(log)).toHaveLength(1);
  });

  it("kills the child when it writes more than the byte limit, and answers an empty cut list", async () => {
    const log = join(await projectsRoot(), "pids");
    const script = `require("node:fs").appendFileSync(${JSON.stringify(log)}, process.pid + "\\n"); process.stdout.write("x".repeat(${limits.bytes + 1})); setInterval(() => {}, 1000);`;
    const lister = createFileLister({ command: [process.execPath, "-e", script, "--"] });

    await expect(lister.list("/one", limits)).resolves.toEqual({ files: [], truncated: true });

    const [pid] = await pids(log);
    expect(await alive(pid!)).toBe(false);
  });

  it("fails when the child ends with a code other than 0, or cannot start", async () => {
    const failing = createFileLister({ command: [process.execPath, "-e", "process.exit(3)", "--"] });
    const missing = createFileLister({ command: [join(await projectsRoot(), "no-such-command")] });

    await expect(failing.list("/one", limits)).rejects.toThrow("the walk of the file list ended with code 3");
    await expect(missing.list("/one", limits)).rejects.toThrow(/ENOENT/);
  });

  it("fails with the error of a spawn that makes no stdout, as at EMFILE", async () => {
    const stdio = { stdin: null, stdout: null, stderr: null };
    const child = Object.assign(new EventEmitter(), { pid: undefined, ...stdio, kill: () => false });
    spawning.next = child as unknown as ChildProcess;
    const lister = createFileLister();

    const answer = lister.list("/one", limits);
    child.emit("error", new Error("spawn EMFILE"));

    await expect(answer).rejects.toThrow("spawn EMFILE");
  });
});

describe("selfCommand", () => {
  it("runs the compiled binary alone, and a runtime with the script of the daemon", () => {
    const script = process.argv[1];

    expect(selfCommand("compiled")).toEqual([process.execPath]);
    expect(selfCommand("node")).toEqual([process.execPath, script]);
    expect(selfCommand("bun")).toEqual([process.execPath, "--no-env-file", "--config=/dev/null", script]);
  });
});
