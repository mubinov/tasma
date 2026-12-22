import { mkdtempSync, rmSync } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

// A setup file runs once per test file, so each file gets a home of its own and
// a test that never stubs HOME still cannot reach the real tree.
const home = mkdtempSync(join(tmpdir(), "tasma-test-home-"));

process.env.HOME = home;

// fsync protects data from a power loss, which no test can observe, and it
// takes milliseconds on macOS.
const handle = await open("/dev/null");
const prototype = Object.getPrototypeOf(handle) as { sync: () => Promise<void> };
await handle.close();
prototype.sync = async () => {};

afterAll(() => {
  rmSync(home, { recursive: true, force: true });
});
