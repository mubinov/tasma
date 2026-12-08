import { chmod, mkdir, readdir, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { openAgentCommands, renameProject } from "@tasma/engine";
import { bareRoot, chatsDir, PROJECT, projectDir, read, storeError, tempRoot } from "./helpers.js";

const REVIEW = { name: "review", description: "Review the changes", input: { hint: "branch" } };
const STATUS = { name: "status", description: "Show the session status", input: null };

function fileOf(root: string, project: string = PROJECT): string {
  return join(chatsDir(root, project), "agent-commands.json");
}

/** A root with project SAGA and its `chats/`. */
async function chatsRoot(): Promise<string> {
  const root = await tempRoot();
  await mkdir(chatsDir(root));
  return root;
}

async function stored(root: string): Promise<Record<string, unknown>> {
  return JSON.parse(await read(fileOf(root))) as Record<string, unknown>;
}

describe("openAgentCommands", () => {
  it("names the file in chats/ of the project", async () => {
    const root = await chatsRoot();

    expect(openAgentCommands(root).path(PROJECT)).toBe(fileOf(root));
  });

  it("reads a missing file as no lists, with no diagnostic", async () => {
    const root = await chatsRoot();

    await expect(openAgentCommands(root).read(PROJECT)).resolves.toEqual({ lists: {}, diagnostics: [] });
  });

  it("reads a project with no chats/ as no lists, with no diagnostic", async () => {
    const root = await tempRoot();

    await expect(openAgentCommands(root).read(PROJECT)).resolves.toEqual({ lists: {}, diagnostics: [] });
  });

  it("writes the list of an agent, gives true, and reads it back", async () => {
    const root = await chatsRoot();
    const commands = openAgentCommands(root);

    await expect(commands.save(PROJECT, "claude", [REVIEW, STATUS])).resolves.toBe(true);

    expect(await stored(root)).toEqual({ claude: [REVIEW, STATUS] });
    expect(await read(fileOf(root))).toBe(`${JSON.stringify({ claude: [REVIEW, STATUS] }, null, 2)}\n`);
    await expect(commands.read(PROJECT)).resolves.toEqual({ lists: { claude: [REVIEW, STATUS] }, diagnostics: [] });
    expect((await stat(fileOf(root))).mode & 0o777).toBe(0o600);
  });

  it("writes an empty list", async () => {
    const root = await chatsRoot();

    await expect(openAgentCommands(root).save(PROJECT, "codex", [])).resolves.toBe(true);

    expect(await stored(root)).toEqual({ codex: [] });
  });

  it("replaces the list of the agent and keeps every other key of the file", async () => {
    const root = await chatsRoot();
    await writeFile(fileOf(root), JSON.stringify({ claude: [REVIEW], codex: [STATUS], later: 1 }));

    await expect(openAgentCommands(root).save(PROJECT, "claude", [STATUS])).resolves.toBe(true);

    expect(await stored(root)).toEqual({ claude: [STATUS], codex: [STATUS], later: 1 });
  });

  it("gives false for a list equal to the stored one, and leaves the file as it is", async () => {
    const root = await chatsRoot();
    const text = JSON.stringify({ claude: [REVIEW, STATUS], codex: [STATUS] });
    await writeFile(fileOf(root), text);
    const before = await stat(fileOf(root));

    await expect(openAgentCommands(root).save(PROJECT, "claude", [REVIEW, STATUS])).resolves.toBe(false);

    const after = await stat(fileOf(root));
    expect(after.ino).toBe(before.ino);
    expect(after.mtimeMs).toBe(before.mtimeMs);
    expect(await read(fileOf(root))).toBe(text);
  });

  it("writes a list with the same commands in another order", async () => {
    const root = await chatsRoot();
    await writeFile(fileOf(root), JSON.stringify({ claude: [REVIEW, STATUS] }));

    await expect(openAgentCommands(root).save(PROJECT, "claude", [STATUS, REVIEW])).resolves.toBe(true);

    expect(await stored(root)).toEqual({ claude: [STATUS, REVIEW] });
  });

  it("puts a new file in the place of the old one and leaves no temp file", async () => {
    const root = await chatsRoot();
    await writeFile(fileOf(root), JSON.stringify({ claude: [] }));
    const before = await stat(fileOf(root));

    await openAgentCommands(root).save(PROJECT, "claude", [REVIEW]);

    expect((await stat(fileOf(root))).ino).not.toBe(before.ino);
    expect(await readdir(chatsDir(root))).toEqual(["agent-commands.json"]);
  });

  it.each([
    ["is not JSON", "{ claude", /^this file is not JSON: /],
    ["is no JSON object", "[1, 2]", /^this file is not a JSON object$/],
  ])("reads a file that %s as no lists, with a diagnostic, and a save replaces it", async (_name, text, fault) => {
    const root = await chatsRoot();
    await writeFile(fileOf(root), text);
    const commands = openAgentCommands(root);

    const before = await commands.read(PROJECT);

    expect(before.lists).toEqual({});
    expect(before.diagnostics).toMatchObject([{ code: "config-unreadable", path: fileOf(root) }]);
    expect(before.diagnostics[0]?.message).toMatch(fault);

    await expect(commands.save(PROJECT, "claude", [REVIEW])).resolves.toBe(true);

    expect(await stored(root)).toEqual({ claude: [REVIEW] });
  });

  it("reads a name that holds a link as no lists, with a diagnostic", async () => {
    const root = await chatsRoot();
    await writeFile(join(root, "elsewhere.json"), JSON.stringify({ claude: [REVIEW] }));
    await symlink(join(root, "elsewhere.json"), fileOf(root));

    await expect(openAgentCommands(root).read(PROJECT)).resolves.toEqual({
      lists: {},
      diagnostics: [{ code: "config-unreadable", message: "this name holds no regular file", path: fileOf(root) }],
    });
  });

  it.skipIf(process.getuid?.() === 0)("reads a file it cannot open as no lists, with the cause", async () => {
    const root = await chatsRoot();
    await writeFile(fileOf(root), JSON.stringify({ claude: [REVIEW] }));
    await chmod(fileOf(root), 0o000);
    onTestFinished(() => chmod(fileOf(root), 0o600));

    const read = await openAgentCommands(root).read(PROJECT);

    expect(read.lists).toEqual({});
    expect(read.diagnostics[0]?.message).toMatch(/^this file cannot be read: .*EACCES/);
  });

  it.each([
    ["an entry that is not an array", { name: "review" }],
    ["an item that is not an object", [REVIEW, "status"]],
    ["an item that is null", [REVIEW, null]],
    ["an item that is an array", [[REVIEW]]],
  ])("gives no list to an agent with %s, and keeps the list of the other agent", async (_name, entry) => {
    const root = await chatsRoot();
    await writeFile(fileOf(root), JSON.stringify({ codex: entry, claude: [REVIEW] }));

    await expect(openAgentCommands(root).read(PROJECT)).resolves.toEqual({
      lists: { claude: [REVIEW] },
      diagnostics: [{ code: "config-unreadable", message: "the commands of codex are not usable", path: fileOf(root) }],
    });
  });

  it("reads a key __proto__ as an agent of its own, not as the prototype of the lists", async () => {
    const root = await chatsRoot();
    await writeFile(fileOf(root), "{ \"__proto__\": [] }");

    const { lists } = await openAgentCommands(root).read(PROJECT);

    expect(Object.getPrototypeOf(lists)).toBe(Object.prototype);
    expect(Object.hasOwn(lists, "__proto__")).toBe(true);
  });

  it("refuses a project that does not exist with project-not-found, and writes nothing", async () => {
    const root = await bareRoot();
    const commands = openAgentCommands(root);

    expect((await storeError(commands.read("OTHER"))).code).toBe("project-not-found");
    expect((await storeError(commands.save("OTHER", "claude", [REVIEW]))).code).toBe("project-not-found");
    expect(await readdir(root)).toEqual([]);
  });

  it("refuses a tag that is not valid with project-invalid", async () => {
    const root = await chatsRoot();
    const commands = openAgentCommands(root);

    expect((await storeError(commands.read("saga"))).code).toBe("project-invalid");
    expect((await storeError(commands.save("../SAGA", "claude", [REVIEW]))).code).toBe("project-invalid");
  });

  it.each([
    ["a symbolic link", async (root: string) => {
      await mkdir(join(root, "outside"));
      await symlink(join(root, "outside"), chatsDir(root));
    }],
    ["a file", (root: string) => writeFile(chatsDir(root), "no directory")],
  ])("refuses a chats/ that is %s with project-invalid, and writes nothing through it", async (_name, build) => {
    const root = await tempRoot();
    await build(root);
    const commands = openAgentCommands(root);

    expect((await storeError(commands.read(PROJECT))).code).toBe("project-invalid");
    expect((await storeError(commands.save(PROJECT, "claude", [REVIEW]))).code).toBe("project-invalid");
    await expect(readdir(root)).resolves.not.toContain("agent-commands.json");
  });

  it("fails a save when chats/ does not exist, and creates no directory", async () => {
    const root = await tempRoot();

    await expect(openAgentCommands(root).save(PROJECT, "claude", [REVIEW])).rejects.toMatchObject({ code: "ENOENT" });

    expect(await readdir(projectDir(root))).toEqual([]);
  });

  it("runs the saves one at a time: three saves of one list write the file once", async () => {
    const root = await chatsRoot();
    const commands = openAgentCommands(root);

    const saved = await Promise.all([
      commands.save(PROJECT, "claude", [REVIEW]),
      commands.save(PROJECT, "claude", [REVIEW]),
      commands.save(PROJECT, "claude", [REVIEW]),
    ]);

    expect(saved).toEqual([true, false, false]);
    expect(await stored(root)).toEqual({ claude: [REVIEW] });
  });

  it("runs the saves one at a time, so each one keeps the others", async () => {
    const root = await chatsRoot();
    const commands = openAgentCommands(root);

    await Promise.all([
      commands.save(PROJECT, "claude", [REVIEW]),
      commands.save(PROJECT, "codex", [STATUS]),
      commands.save(PROJECT, "claude", [REVIEW, STATUS]),
    ]);

    expect(await stored(root)).toEqual({ claude: [REVIEW, STATUS], codex: [STATUS] });
  });

  it("rejects a save that fails, and runs the next one", async () => {
    const root = await chatsRoot();
    await mkdir(fileOf(root));
    await writeFile(join(fileOf(root), "inside"), "");
    const commands = openAgentCommands(root);

    const failed = commands.save(PROJECT, "claude", [REVIEW]);
    const later = failed.catch(() => undefined)
      .then(() => rm(fileOf(root), { recursive: true }))
      .then(() => commands.save(PROJECT, "codex", [STATUS]));

    await expect(failed).rejects.toThrow();
    await expect(later).resolves.toBe(true);
    expect(await stored(root)).toEqual({ codex: [STATUS] });
  });

  it("keeps the lists of a project with the project through a rename of its tag", async () => {
    const root = await chatsRoot();
    const commands = openAgentCommands(root);
    await commands.save(PROJECT, "claude", [REVIEW]);

    await renameProject({ project: PROJECT, root }, { tag: "EPIC" });

    await expect(commands.read("EPIC")).resolves.toEqual({ lists: { claude: [REVIEW] }, diagnostics: [] });
    expect((await storeError(commands.read(PROJECT))).code).toBe("project-not-found");
  });
});
