import { spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { checksOf, clearLintCache, main, run, type Result } from "../scripts/check.ts";
import { workspaceRoot } from "../workspace.js";

const SCRIPT = join(workspaceRoot, "scripts", "check.ts");

const PASS: Result = { passed: true, output: "all good\n" };
const FAIL: Result = { passed: false, output: "first fault\nsecond fault\n" };

/**
 * Runs `main` with a fake runner, which gives each check the result under its name, or a pass.
 * After the lint cache is cleared, lint gives the result under `lintAgain`.
 */
async function mainWith(args: string[], results: Record<string, Result | Promise<Result>> = {}) {
  let cleared = false;
  const ran: string[] = [];
  const printed: string[] = [];
  const errors: string[] = [];
  const code = await main(args, {
    run: async (check) => {
      ran.push(check.join(" "));
      return results[cleared && check[0] === "lint" ? "lintAgain" : check[0]!] ?? PASS;
    },
    clearLintCache: () => {
      ran.push("clear the lint cache");
      cleared = true;
    },
    print: (text) => printed.push(text),
    printError: (text) => errors.push(text),
  });
  return { code, ran, printed, errors };
}

function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "check-test-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

describe("the commands", () => {
  it("are the full checks without an argument", async () => {
    expect((await mainWith([])).ran).toEqual(["typecheck", "lint", "test"]);
  });

  it("use the lint cache and the changed tests with --changed", async () => {
    expect((await mainWith(["--changed"])).ran).toEqual([
      "typecheck",
      "lint --cache --cache-strategy content --cache-location node_modules/.cache/eslint/",
      "test --changed main --passWithNoTests",
    ]);
  });

  it("are scripts of the root package.json", () => {
    const { scripts } = JSON.parse(readFileSync(join(workspaceRoot, "package.json"), "utf8")) as {
      scripts: Record<string, string>;
    };

    expect(Object.keys(scripts)).toEqual(expect.arrayContaining(checksOf(false).map(([name]) => name)));
    expect(scripts.check).toBe("node scripts/check.ts");
    expect(scripts["check:changed"]).toBe("node scripts/check.ts --changed");
  });
});

describe("the result", () => {
  it("is one line for each check and exit code 0 when all pass", async () => {
    const { code, printed } = await mainWith([]);

    expect(code).toBe(0);
    expect(printed).toEqual([
      expect.stringMatching(/^typecheck passed in \d+\.\d s\n$/),
      expect.stringMatching(/^lint passed in \d+\.\d s\n$/),
      expect.stringMatching(/^test passed in \d+\.\d s\n$/),
    ]);
  });

  it("has the output of a failed check after its line, and exit code 1", async () => {
    const { code, printed } = await mainWith([], { lint: FAIL });

    expect(code).toBe(1);
    expect(printed).toEqual([
      expect.stringMatching(/^typecheck passed in \d+\.\d s\n$/),
      expect.stringMatching(/^lint failed in \d+\.\d s\nfirst fault\nsecond fault\n$/),
      expect.stringMatching(/^test passed in \d+\.\d s\n$/),
    ]);
  });

  it("waits for the checks that still run after one fails", async () => {
    let finish: (result: Result) => void = () => {};
    const slow = new Promise<Result>((resolve) => {
      finish = resolve;
    });
    const running = mainWith([], { typecheck: FAIL, test: slow });
    let ended = false;
    void running.then(() => {
      ended = true;
    });

    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(ended).toBe(false);
    finish(PASS);
    const { code, ran, printed } = await running;

    expect(code).toBe(1);
    expect(ran).toEqual(["typecheck", "lint", "test"]);
    expect(printed.at(-1)).toMatch(/^test passed/);
  });

  it.each([["--force"], ["--changed", "--force"]])("is the usage and exit code 2 for %s %s", async (...args) => {
    const { code, ran, printed, errors } = await mainWith(args);

    expect(code).toBe(2);
    expect(ran).toEqual([]);
    expect(printed).toEqual([]);
    expect(errors).toEqual(["usage: node scripts/check.ts [--changed]\n"]);
  });
});

describe("a failed lint", () => {
  const LINT = checksOf(true)[1]!.join(" ");

  it("runs again without the cached errors with --changed, and passes when they are gone", async () => {
    const { code, ran, printed } = await mainWith(["--changed"], { lint: FAIL });

    expect(code).toBe(0);
    expect(ran.slice(-2)).toEqual(["clear the lint cache", LINT]);
    expect(ran.filter((command) => command === LINT)).toHaveLength(2);
    expect(printed).toHaveLength(3);
    expect(printed).toContainEqual(expect.stringMatching(/^lint passed in \d+\.\d s\n$/));
  });

  it("has only the output of the second run when that run fails too", async () => {
    const { code, ran, printed } = await mainWith(["--changed"], {
      lint: FAIL,
      lintAgain: { passed: false, output: "a real fault\n" },
    });

    expect(code).toBe(1);
    expect(ran.filter((command) => command === LINT)).toHaveLength(2);
    expect(printed).toContainEqual(expect.stringMatching(/^lint failed in \d+\.\d s\na real fault\n$/));
  });

  it("does not run again without --changed, and no other check does", async () => {
    expect((await mainWith([], { lint: FAIL })).ran).toEqual(["typecheck", "lint", "test"]);
    expect((await mainWith(["--changed"], { typecheck: FAIL, test: FAIL })).ran).toHaveLength(3);
  });
});

describe("clearLintCache", () => {
  it("deletes the cache folder that lint uses, and accepts that there is none", () => {
    const root = scratch();
    const cache = join(root, checksOf(true)[1]!.at(-1)!);
    mkdirSync(cache, { recursive: true });
    writeFileSync(join(cache, ".cache_1"), "[]");

    clearLintCache(root);
    expect(existsSync(cache)).toBe(false);
    expect(existsSync(join(root, "node_modules"))).toBe(true);
    clearLintCache(root);
  });
});

describe("run", () => {
  const node = (code: string) => run(process.execPath, ["-e", code], scratch());

  it("gives the output of both streams of a command that passes", async () => {
    const { passed, output } = await node("console.log('to stdout'); console.error('to stderr')");

    expect(passed).toBe(true);
    expect(output).toContain("to stdout\n");
    expect(output).toContain("to stderr\n");
  });

  it("fails for an exit code other than 0", async () => {
    expect(await node("console.log('a fault'); process.exitCode = 3")).toEqual({ passed: false, output: "a fault\n" });
  });

  it("fails for a command that a signal ends", async () => {
    expect(await node("process.kill(process.pid, 'SIGKILL')")).toEqual({ passed: false, output: "ended by SIGKILL\n" });
  });

  it("fails for a command that does not start", async () => {
    const { passed, output } = await run(join(scratch(), "missing"), [], workspaceRoot);

    expect(passed).toBe(false);
    expect(output).toContain("ENOENT");
  });
});

describe("the script", () => {
  it("runs pnpm in the root of the repository and exits with the result", () => {
    const bin = scratch();
    writeFileSync(join(bin, "pnpm"), '#!/bin/sh\necho "$1 in $PWD"\n[ "$1" != lint ]\n');
    chmodSync(join(bin, "pnpm"), 0o755);
    const env = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` };

    const result = spawnSync(process.execPath, [SCRIPT], { cwd: bin, env, encoding: "utf8" });

    expect(result.status).toBe(1);
    expect(result.stdout).toMatch(/^typecheck passed/m);
    expect(result.stdout).toMatch(/^test passed/m);
    expect(result.stdout).toContain(`lint in ${workspaceRoot}\n`);
    expect(result.stdout).not.toContain("typecheck in");
  });

  it("clears the lint cache of its own repository before the second lint", () => {
    const root = scratch();
    cpSync(join(workspaceRoot, "scripts"), join(root, "scripts"), { recursive: true });
    const cache = join(root, checksOf(true)[1]!.at(-1)!);
    mkdirSync(cache, { recursive: true });
    symlinkSync(join(workspaceRoot, "node_modules", "yaml"), join(root, "node_modules", "yaml"));
    const bin = scratch();
    writeFileSync(join(bin, "pnpm"), `#!/bin/sh\n[ "$1" != lint ] || [ ! -d '${cache}' ]\n`);
    chmodSync(join(bin, "pnpm"), 0o755);
    const env = { ...process.env, PATH: `${bin}${delimiter}${process.env.PATH}` };

    const result = spawnSync(process.execPath, [join(root, "scripts", "check.ts"), "--changed"], { env, encoding: "utf8" });

    expect(result.stdout).toMatch(/^lint passed/m);
    expect(result.status).toBe(0);
  });

  it("prints the usage to stderr for an unknown argument", () => {
    const result = spawnSync(process.execPath, [SCRIPT, "--force"], { encoding: "utf8" });

    expect(result.status).toBe(2);
    expect(result.stderr).toBe("usage: node scripts/check.ts [--changed]\n");
  });
});
