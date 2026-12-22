/**
 * Runs typecheck, lint and test at the same time, and gives one result.
 *
 *   pnpm check
 *   pnpm check:changed
 *
 * `pnpm check` is the final check of a change. `pnpm check:changed` is faster
 * and can miss an error:
 *
 * - Lint reads the result of an unchanged file from its cache, so it misses a
 *   type-aware error that a change in another file causes. When lint fails, it
 *   runs again with an empty cache, because the cache also keeps an error that
 *   a change in another file fixed.
 * - Vitest selects tests by imports, so it misses a test that reads a changed
 *   file from the disk.
 * - A change of a Vitest setup file or a Vitest config selects no test by
 *   itself.
 *
 * A change of packages/protocol or packages/engine selects many tests, and a
 * change of a package.json selects all of them. The Vitest pattern for a
 * package.json does not match below a folder whose name starts with a dot, so
 * in such a checkout that change selects no test by itself.
 *
 * Node runs this file directly, so it uses only erasable TypeScript syntax.
 */
import { spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { isEntryPoint } from "./kit-update.ts";

const USAGE = "usage: node scripts/check.ts [--changed]";

const LINT_CACHE_FOLDER = "node_modules/.cache/eslint/";
const LINT_CACHE = ["--cache", "--cache-strategy", "content", "--cache-location", LINT_CACHE_FOLDER];

/** The pnpm arguments of each check. The first one is also the name of the check. */
export function checksOf(changed: boolean): [string, ...string[]][] {
  return [
    ["typecheck"],
    ["lint", ...(changed ? LINT_CACHE : [])],
    ["test", ...(changed ? ["--changed", "main", "--passWithNoTests"] : [])],
  ];
}

export type Result = { passed: boolean; output: string };

export type Tools = {
  run: (args: readonly string[]) => Promise<Result>;
  clearLintCache: () => void;
  print: (text: string) => void;
  printError: (text: string) => void;
};

/** Runs a command to its end. A command that does not start or that a signal ends is a failed one. */
export function run(command: string, args: readonly string[], cwd: string): Promise<Result> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, stdio: ["ignore", "pipe", "pipe"] });
    const chunks: Buffer[] = [];
    const finish = (passed: boolean, note = "") => {
      resolve({ passed, output: Buffer.concat(chunks).toString("utf8") + note });
    };
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", (error) => {
      finish(false, `${error.message}\n`);
    });
    child.on("close", (code, signal) => {
      finish(code === 0, signal === null ? "" : `ended by ${signal}\n`);
    });
  });
}

export function clearLintCache(root: string): void {
  rmSync(join(root, LINT_CACHE_FOLDER), { recursive: true, force: true });
}

/** Runs the checks for the command line, and gives the exit code. */
export async function main(args: readonly string[], tools: Tools): Promise<number> {
  const changed = args[0] === "--changed";
  if (args.length > (changed ? 1 : 0)) {
    tools.printError(`${USAGE}\n`);
    return 2;
  }

  const passed = await Promise.all(checksOf(changed).map(async (check) => {
    const start = performance.now();
    let result = await tools.run(check);
    if (changed && check[0] === "lint" && !result.passed) {
      tools.clearLintCache();
      result = await tools.run(check);
    }
    const seconds = ((performance.now() - start) / 1000).toFixed(1);
    const line = `${check[0]} ${result.passed ? "passed" : "failed"} in ${seconds} s\n`;
    tools.print(result.passed ? line : line + result.output);
    return result.passed;
  }));
  return passed.every(Boolean) ? 0 : 1;
}

if (isEntryPoint(process.argv[1], import.meta.url)) {
  const root = join(import.meta.dirname, "..");
  process.exitCode = await main(process.argv.slice(2), {
    run: (args) => run("pnpm", args, root),
    clearLintCache: () => {
      clearLintCache(root);
    },
    print: (text) => process.stdout.write(text),
    printError: (text) => process.stderr.write(text),
  });
}
