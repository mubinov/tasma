import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { openAgentLimits } from "@tasma/engine";
import { bareRoot, read } from "./helpers.js";

const AT = "2026-01-15T14:02:11.000Z";
const RESETS_AT = "2026-01-15T19:00:00.000Z";

function fileOf(root: string): string {
  return join(root, "agent-limits.json");
}

describe("openAgentLimits", () => {
  it("names the file in the root", async () => {
    const root = await bareRoot();

    expect(openAgentLimits(root).path).toBe(fileOf(root));
  });

  it("reads a missing file as no entries, with no diagnostic", async () => {
    const root = await bareRoot();

    await expect(openAgentLimits(root).read()).resolves.toEqual({ entries: {}, diagnostics: [] });
  });

  it("reads the entry of each agent, with and without a reset time", async () => {
    const root = await bareRoot();
    await writeFile(fileOf(root), JSON.stringify({ claude: { at: AT, resetsAt: RESETS_AT }, codex: { at: AT } }));

    await expect(openAgentLimits(root).read()).resolves.toEqual({
      entries: { claude: { at: AT, resetsAt: RESETS_AT }, codex: { at: AT } },
      diagnostics: [],
    });
  });

  it.each([
    ["is not JSON", "{ claude", /^this file is not JSON: /],
    ["is no JSON object", "[1, 2]", /^this file is not a JSON object$/],
  ])("reads a file that %s as no entries, with a diagnostic", async (_name, text, fault) => {
    const root = await bareRoot();
    await writeFile(fileOf(root), text);

    const read = await openAgentLimits(root).read();

    expect(read.entries).toEqual({});
    expect(read.diagnostics).toMatchObject([{ code: "config-unreadable", path: fileOf(root) }]);
    expect(read.diagnostics[0]?.message).toMatch(fault);
  });

  it.each([
    ["an entry that is not an object", "x"],
    ["no time of the limit", { resetsAt: RESETS_AT }],
    ["a time of the limit that is not a time", { at: "yesterday" }],
    ["a time of the limit that is not a string", { at: 7 }],
    ["a reset time that is not a time", { at: AT, resetsAt: "2026-02-30T10:00:00.000Z" }],
    ["a reset time that is not a string", { at: AT, resetsAt: null }],
  ])("gives no entry to an agent with %s, and keeps the entry of the other agent", async (_name, entry) => {
    const root = await bareRoot();
    await writeFile(fileOf(root), JSON.stringify({ codex: entry, claude: { at: AT } }));

    await expect(openAgentLimits(root).read()).resolves.toEqual({
      entries: { claude: { at: AT } },
      diagnostics: [{ code: "config-unreadable", message: "the limit of codex is not usable", path: fileOf(root) }],
    });
  });

  it("writes the entries into a new file, makes the root, and reads them back", async () => {
    const root = join(await bareRoot(), "tree");
    const limits = openAgentLimits(root);
    const entries = { claude: { at: AT, resetsAt: RESETS_AT }, codex: { at: AT } };

    await limits.write(entries);

    expect(JSON.parse(await read(fileOf(root)))).toEqual(entries);
    await expect(limits.read()).resolves.toEqual({ entries, diagnostics: [] });
    expect((await stat(fileOf(root))).mode & 0o777).toBe(0o600);
  });

  it("replaces the whole file, and leaves no temp file", async () => {
    const root = await bareRoot();
    await writeFile(fileOf(root), JSON.stringify({ claude: { at: AT }, later: [1] }));

    await openAgentLimits(root).write({ codex: { at: AT } });

    expect(JSON.parse(await read(fileOf(root)))).toEqual({ codex: { at: AT } });
    expect(await readdir(root)).toEqual(["agent-limits.json"]);
  });

  it("runs the writes one at a time, in order", async () => {
    const root = await bareRoot();
    const limits = openAgentLimits(root);

    await Promise.all([
      limits.write({ claude: { at: AT } }),
      limits.write({ claude: { at: AT, resetsAt: RESETS_AT } }),
      limits.write({}),
    ]);

    expect(JSON.parse(await read(fileOf(root)))).toEqual({});
  });

  it("rejects a write that fails, and runs the next one", async () => {
    const root = await bareRoot();
    await mkdir(fileOf(root));
    await writeFile(join(fileOf(root), "inside"), "");
    const limits = openAgentLimits(root);

    const failed = limits.write({ claude: { at: AT } });
    const next = failed.catch(() => undefined).then(() => rm(fileOf(root), { recursive: true }));
    const later = next.then(() => limits.write({ codex: { at: AT } }));

    await expect(failed).rejects.toThrow();
    await later;
    expect(JSON.parse(await read(fileOf(root)))).toEqual({ codex: { at: AT } });
  });
});
