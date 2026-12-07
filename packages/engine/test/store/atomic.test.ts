import { execFile as execFileCallback } from "node:child_process";
import { constants } from "node:fs";
import { chmod, link, lstat, mkdir, open, readdir, readFile, realpath, stat, symlink } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { parseTask } from "@tasma/engine";
import {
  appendLine,
  type FileNode,
  nodeOf,
  carriedMode,
  checkOpenFlags,
  copyEntry,
  createConfined,
  createExclusive,
  discardDirectory,
  makeDirectory,
  moveEntry,
  openConfinedEntry,
  readRegularFile,
  readWithIdentity,
  removeFile,
  replaceFile,
  syncDirectory,
} from "../../src/store/atomic.js";
import { plant, project, read, statePath, tasksDir, taskFile, taskText, tempRoot } from "./helpers.js";

const execFile = promisify(execFileCallback);

/** The permission bits of one path, including the bits above the first nine. */
async function mode(path: string): Promise<number> {
  return (await stat(path)).mode & 0o7777;
}

/** A payload the write refuses once the file it writes into exists. */
const UNWRITABLE_PAYLOAD = 7 as unknown as string;

describe("a write that lands", () => {
  it("leaves no temp file behind", async () => {
    const root = await tempRoot();
    const handle = project(root);
    await handle.createTask({ title: "First" });

    await handle.updateTask("SAGA-1", { title: "Renamed" });

    await expect(readdir(tasksDir(root))).resolves.toEqual(["SAGA-1.md"]);
  });
});

describe("what a write leaves readable", () => {
  it("creates the task file, the counter and the directory for their owner alone", async () => {
    const root = await tempRoot();

    await project(root).createTask({ title: "First" });

    expect(await mode(tasksDir(root))).toBe(0o700);
    expect(await mode(taskFile(root, "SAGA-1"))).toBe(0o600);
    expect(await mode(statePath(root))).toBe(0o600);
  });

  it("keeps a mode a user narrowed by hand", async () => {
    const root = await tempRoot();
    const handle = project(root);
    await handle.createTask({ title: "First" });
    await chmod(taskFile(root, "SAGA-1"), 0o400);

    await handle.updateTask("SAGA-1", { title: "Renamed" });

    expect(await mode(taskFile(root, "SAGA-1"))).toBe(0o400);
  });

  it.each([
    ["a mode another writer widened", 0o666],
    ["a mode that grants the group", 0o640],
    ["the setuid bit", 0o4600],
  ])("does not carry %s onto the file it installs", async (_name, planted) => {
    const root = await tempRoot();
    const handle = project(root);
    await handle.createTask({ title: "First" });
    await chmod(taskFile(root, "SAGA-1"), planted);

    await handle.updateTask("SAGA-1", { title: "Renamed" });

    expect(await mode(taskFile(root, "SAGA-1"))).toBe(0o600);
  });

  it("carries no mode over from a name that holds no regular file, and replaces the name", async () => {
    const root = await tempRoot();
    const outside = join(root, "outside.md");
    await plant(outside, "text");
    await chmod(outside, 0o666);
    await mkdir(tasksDir(root), { recursive: true });
    await symlink(outside, taskFile(root, "SAGA-1"));

    await replaceFile(taskFile(root, "SAGA-1"), "new text");

    expect(await mode(taskFile(root, "SAGA-1"))).toBe(0o600);
    expect(await read(outside)).toBe("text");
  });
});

describe("readRegularFile", () => {
  it("returns at once for a pipe, which an open would otherwise wait on", async () => {
    const root = await tempRoot();
    const pipe = join(root, "pipe");
    await execFile("mkfifo", [pipe]);

    await expect(readRegularFile(pipe)).resolves.toBe("irregular");
  });

  it("reads a file a symbolic link points at when it is told to follow one", async () => {
    const root = await tempRoot();
    await plant(join(root, "outside.yml"), "text\n");
    await symlink(join(root, "outside.yml"), join(root, "link.yml"));

    await expect(readRegularFile(join(root, "link.yml"), true)).resolves.toEqual({ text: "text\n" });
  });

  it("lets a fault that is not a missing file reach the caller", async () => {
    const root = await tempRoot();
    await plant(join(root, "file"), "text");

    await expect(readRegularFile(join(root, "file", "under.yml"))).rejects.toMatchObject({ code: "ENOTDIR" });
  });
});

/** A tree under its real path, with `real/inner.txt` and `linked`, a link to `real`. */
async function linkedTree(): Promise<string> {
  const root = await realpath(await tempRoot());
  await plant(join(root, "real", "inner.txt"), "inside");
  await symlink(join(root, "real"), join(root, "linked"));
  return root;
}

describe("openConfinedEntry", () => {
  it("opens a regular file", async () => {
    const root = await linkedTree();

    const opened = await openConfinedEntry(join(root, "real", "inner.txt"));

    if (typeof opened === "string") throw new Error(`opened as ${opened}`);
    await opened.handle.close();
    expect(opened.entry.size).toBe(6);
  });

  it("gives irregular for a link at a folder, which the last-component rule follows", async () => {
    const root = await linkedTree();

    await expect(openConfinedEntry(join(root, "linked", "inner.txt"))).resolves.toBe("irregular");
    await expect(readRegularFile(join(root, "linked", "inner.txt"))).resolves.toEqual({ text: "inside" });
  });

  it("gives irregular for a link at the last component, and absent for no file", async () => {
    const root = await linkedTree();
    await symlink(join(root, "real", "inner.txt"), join(root, "real", "link.txt"));

    await expect(openConfinedEntry(join(root, "real", "link.txt"))).resolves.toBe("irregular");
    await expect(openConfinedEntry(join(root, "real", "none.txt"))).resolves.toBe("absent");
  });
});

describe("createConfined", () => {
  it("writes the file with the file mode of this layer", async () => {
    const root = await linkedTree();
    const path = join(root, "real", "new.bin");

    await createConfined(path, new Uint8Array([1, 2, 3]));

    expect([...(await readFile(path))]).toEqual([1, 2, 3]);
    expect(await mode(path)).toBe(0o600);
  });

  it("refuses a link at a folder, and writes nothing behind it", async () => {
    const root = await linkedTree();

    await expect(createConfined(join(root, "linked", "new.bin"), new Uint8Array([1])))
      .rejects.toMatchObject({ code: "ELOOP" });

    await expect(readdir(join(root, "real"))).resolves.toEqual(["inner.txt"]);
  });

  it("empties the file and leaves it when the write fails after the create", async () => {
    const root = await linkedTree();
    const path = join(root, "real", "new.bin");
    const probe = await open(join(root, "real", "inner.txt"));
    const prototype = Object.getPrototypeOf(probe) as { sync: () => Promise<void> };
    await probe.close();
    const sync = vi.spyOn(prototype, "sync").mockRejectedValueOnce(Object.assign(new Error("no space"), { code: "ENOSPC" }));
    onTestFinished(() => sync.mockRestore());

    await expect(createConfined(path, new Uint8Array([1, 2, 3]))).rejects.toMatchObject({ code: "ENOSPC" });

    expect((await stat(path)).size).toBe(0);
  });
});

describe("makeDirectory", () => {
  it("creates the directory and passes over a name that already holds one", async () => {
    const root = await tempRoot();
    const path = join(root, "made");

    await makeDirectory(path);
    await makeDirectory(path);

    expect(await mode(path)).toBe(0o700);
  });

  it("lets a fault that is not an existing name reach the caller", async () => {
    const root = await tempRoot();

    await expect(makeDirectory(join(root, "missing", "made"))).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("syncDirectory", () => {
  it("passes over a directory it cannot open, because the content is already flushed", async () => {
    const root = await tempRoot();

    await expect(syncDirectory(join(root, "nothing"))).resolves.toBeUndefined();
  });

  it.each([
    ["a pipe, which an open would otherwise wait on", async (path: string) => execFile("mkfifo", [path])],
    ["a regular file, which no flush of a directory entry concerns", async (path: string) => plant(path, "text\n")],
  ])("returns at once for %s", async (_name, stage) => {
    const root = await tempRoot();
    const path = join(root, "name");
    await stage(path);

    await expect(syncDirectory(path)).resolves.toBeUndefined();
  });
});

describe("the open flags this layer needs", () => {
  it("accepts the set the platform running the tests defines", () => {
    expect(() => checkOpenFlags(constants)).not.toThrow();
  });

  it.each(["O_NOFOLLOW", "O_NONBLOCK", "O_DIRECTORY"])("refuses a platform that defines no %s", (name) => {
    expect(() => checkOpenFlags({ ...constants, [name]: undefined })).toThrow(name);
  });
});

describe("a write that fails", () => {
  it("leaves the file it was replacing byte-identical", async () => {
    const root = await tempRoot();
    await plant(taskFile(root, "SAGA-1"), taskText("SAGA-1"));
    const before = await read(taskFile(root, "SAGA-1"));

    await expect(replaceFile(taskFile(root, "SAGA-1"), UNWRITABLE_PAYLOAD)).rejects.toThrow();

    expect(await read(taskFile(root, "SAGA-1"))).toBe(before);
    await expect(readdir(tasksDir(root))).resolves.toEqual(["SAGA-1.md"]);
  });

  it("removes the temp file it had opened", async () => {
    const root = await tempRoot();
    await plant(taskFile(root, "SAGA-1"), taskText("SAGA-1"));

    await expect(replaceFile(taskFile(root, "SAGA-1"), UNWRITABLE_PAYLOAD)).rejects.toThrow();

    await expect(readdir(tasksDir(root))).resolves.toEqual(["SAGA-1.md"]);
  });

  it("removes a file an exclusive create had just made", async () => {
    const root = await tempRoot();
    await plant(join(tasksDir(root), "other.txt"), "keep me");

    await expect(createExclusive(taskFile(root, "SAGA-1"), UNWRITABLE_PAYLOAD)).rejects.toThrow();

    await expect(readdir(tasksDir(root))).resolves.toEqual(["other.txt"]);
  });

  it("leaves a file the exclusive create did not make", async () => {
    const root = await tempRoot();
    await plant(taskFile(root, "SAGA-1"), taskText("SAGA-1"));
    const before = await read(taskFile(root, "SAGA-1"));

    await expect(createExclusive(taskFile(root, "SAGA-1"), "new text")).rejects.toMatchObject({ code: "EEXIST" });

    expect(await read(taskFile(root, "SAGA-1"))).toBe(before);
  });
});

describe("a target the filesystem cannot reach", () => {
  it("lets the fault reach the caller and writes no temp file", async () => {
    const root = await tempRoot();
    await plant(tasksDir(root), "a file where the directory belongs");

    await expect(replaceFile(taskFile(root, "SAGA-1"), "text")).rejects.toMatchObject({ code: "ENOTDIR" });
  });
});

describe("a file written out from one that stands elsewhere", () => {
  it("takes the mode of the file it was written from, narrowed to what this layer installs", async () => {
    const root = await tempRoot();
    const source = join(root, "source.yml");
    await plant(source, "name: Saga\n");
    await chmod(source, 0o400);

    await createExclusive(join(root, "copy.yml"), "name: Saga\n", await carriedMode(source));

    expect(await mode(join(root, "copy.yml"))).toBe(0o400);
  });

  it("installs no wider mode than this layer's own", async () => {
    const root = await tempRoot();
    const source = join(root, "source.yml");
    await plant(source, "name: Saga\n");
    await chmod(source, 0o666);

    await createExclusive(join(root, "copy.yml"), "name: Saga\n", await carriedMode(source));

    expect(await mode(join(root, "copy.yml"))).toBe(0o600);
  });
});

describe("discardDirectory", () => {
  it("takes away a directory that holds nothing", async () => {
    const root = await tempRoot();
    await mkdir(join(root, "claim"));

    await discardDirectory(join(root, "claim"));

    await expect(lstat(join(root, "claim"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("leaves a directory another writer has put something under standing", async () => {
    const root = await tempRoot();
    await plant(join(root, "claim", "theirs.md"), "what another writer put there");

    await expect(discardDirectory(join(root, "claim"))).resolves.toBeUndefined();

    await expect(read(join(root, "claim", "theirs.md"))).resolves.toBe("what another writer put there");
  });

  it("passes over a name that holds nothing at all", async () => {
    const root = await tempRoot();

    await expect(discardDirectory(join(root, "never-made"))).resolves.toBeUndefined();
  });
});

describe("removeFile", () => {
  it("deletes the file", async () => {
    const root = await tempRoot();
    await plant(taskFile(root, "SAGA-1"), taskText("SAGA-1"));

    await removeFile(taskFile(root, "SAGA-1"));

    await expect(readdir(tasksDir(root))).resolves.toEqual([]);
  });
});

describe("two writers on one file", () => {
  it("leaves a file that parses, with the last write winning", async () => {
    const root = await tempRoot();
    await plant(taskFile(root, "SAGA-1"), taskText("SAGA-1"));
    const handle = project(root);
    const titles = ["One", "Two", "Three", "Four", "Five"];

    await Promise.all(titles.map((title) => handle.updateTask("SAGA-1", { title })));

    const { task } = parseTask(await read(taskFile(root, "SAGA-1")));
    expect(titles).toContain(task.frontmatter.title);
    await expect(readdir(tasksDir(root))).resolves.toEqual(["SAGA-1.md"]);
  });

  it("never lets a reader see a file that is half written", async () => {
    const root = await tempRoot();
    await plant(taskFile(root, "SAGA-1"), taskText("SAGA-1"));
    const handle = project(root);
    const long = `\n${"A line of the body.\n".repeat(2000)}`;

    const writes = Promise.all([
      handle.updateTask("SAGA-1", { body: long }),
      handle.updateTask("SAGA-1", { body: "\nShort.\n" }),
    ]);
    const reads: string[] = [];
    for (let attempt = 0; attempt < 50; attempt += 1) reads.push(await read(taskFile(root, "SAGA-1")));
    await writes;

    for (const text of reads) expect(() => parseTask(text)).not.toThrow();
  });
});

describe("moveEntry", () => {
  it("installs a whole directory under the new name in one step", async () => {
    const root = await tempRoot();
    const from = join(root, "projects", "SAGA");
    const to = join(root, "projects", "NEW");
    await plant(join(from, "tasks", "SAGA-1.md"), taskText("SAGA-1"));

    await moveEntry(from, to);

    await expect(readdir(join(to, "tasks"))).resolves.toEqual(["SAGA-1.md"]);
    await expect(readdir(join(root, "projects"))).resolves.toEqual(["NEW"]);
  });

  it("passes on the errno of a move the filesystem refuses", async () => {
    const root = await tempRoot();
    const to = join(root, "projects", "NEW");
    await mkdir(join(to, "held"), { recursive: true });

    await expect(moveEntry(join(root, "projects", "SAGA"), to)).rejects.toMatchObject({
      code: expect.stringMatching(/^(?:ENOTEMPTY|EEXIST)$/) as string,
    });
  });
});

describe("copyEntry", () => {
  it("copies a directory and everything under it", async () => {
    const root = await tempRoot();
    const from = join(root, "projects", "SAGA");
    await plant(join(from, "tasks", "SAGA-1.md"), taskText("SAGA-1"));

    await copyEntry(from, join(root, "copy"));

    await expect(read(join(root, "copy", "tasks", "SAGA-1.md"))).resolves.toBe(taskText("SAGA-1"));
    await expect(read(join(from, "tasks", "SAGA-1.md"))).resolves.toBe(taskText("SAGA-1"));
  });

  it("copies a symbolic link as the link it is, following nothing", async () => {
    const root = await tempRoot();
    await plant(join(root, "outside.md"), "outside the copy");
    const link = join(root, "projects", "SAGA", "link.md");
    await symlink(join(root, "outside.md"), link);

    await copyEntry(link, join(root, "copy.md"));

    expect((await lstat(join(root, "copy.md"))).isSymbolicLink()).toBe(true);
  });

  it("refuses a target that already exists rather than writing over it", async () => {
    const root = await tempRoot();
    await plant(join(root, "one.md"), "one");
    await plant(join(root, "two.md"), "two");

    await expect(copyEntry(join(root, "one.md"), join(root, "two.md"))).rejects.toMatchObject({ code: "ERR_FS_CP_EEXIST" });
  });
});

describe("appendLine", () => {
  /** A node for a call that refuses before it compares one. */
  const ANY_NODE: FileNode = { dev: 0, ino: 0 };

  it("adds the text after the end of the file, and answers where the file now ends", async () => {
    const root = await tempRoot();
    const path = join(root, "log");
    await plant(path, "one\n");

    await expect(appendLine(path, "two\n", nodeOf(await stat(path)))).resolves.toEqual({ end: 8 });

    await expect(read(path)).resolves.toBe("one\ntwo\n");
  });

  it("answers absent for a missing file, and creates none", async () => {
    const root = await tempRoot();
    const path = join(root, "log");

    await expect(appendLine(path, "one\n", ANY_NODE)).resolves.toBe("absent");

    await expect(readdir(root)).resolves.toEqual(["projects"]);
  });

  it("answers irregular for a symbolic link, and leaves the file it points at alone", async () => {
    const root = await tempRoot();
    await plant(join(root, "outside"), "outside\n");
    await symlink(join(root, "outside"), join(root, "log"));

    await expect(appendLine(join(root, "log"), "one\n", ANY_NODE)).resolves.toBe("irregular");

    await expect(read(join(root, "outside"))).resolves.toBe("outside\n");
  });

  it("answers irregular for a file with a second name, and leaves that file alone", async () => {
    const root = await tempRoot();
    const path = join(root, "log");
    await plant(join(root, "outside"), "outside\n");
    await link(join(root, "outside"), path);

    await expect(appendLine(path, "one\n", nodeOf(await stat(path)))).resolves.toBe("irregular");

    await expect(read(join(root, "outside"))).resolves.toBe("outside\n");
  });

  it.each([
    ["a directory", async (root: string) => {
      await mkdir(join(root, "log"));
      return join(root, "log");
    }],
    ["a device, which opens for writing", async () => "/dev/null"],
  ])("answers irregular for %s", async (_name, build) => {
    const root = await tempRoot();

    await expect(appendLine(await build(root), "one\n", ANY_NODE)).resolves.toBe("irregular");
  });

  it("answers replaced for another file under the name, and writes nothing", async () => {
    const root = await tempRoot();
    const path = join(root, "log");
    await plant(join(root, "first"), "one\n");
    const node = nodeOf(await stat(join(root, "first")));
    await plant(path, "other\n");

    await expect(appendLine(path, "two\n", node)).resolves.toBe("replaced");

    await expect(read(path)).resolves.toBe("other\n");
  });

  it("lets a fault that is not a missing file or a link reach the caller", async () => {
    const root = await tempRoot();
    const path = join(root, "log");
    await plant(path, "one\n");
    await chmod(path, 0o400);

    await expect(appendLine(path, "two\n", nodeOf(await stat(path)))).rejects.toMatchObject({ code: "EACCES" });
  });
});

describe("readWithIdentity", () => {
  it("answers with the text and the identity of the bytes it read", async () => {
    const root = await tempRoot();
    const path = taskFile(root, "SAGA-1");
    await plant(path, taskText("SAGA-1"));
    const entry = await stat(path);

    const answer = await readWithIdentity(path);

    expect(answer).toEqual({
      text: taskText("SAGA-1"),
      identity: { ino: entry.ino, size: entry.size, mtimeMs: entry.mtimeMs },
    });
  });

  it.each([
    ["absent", async (path: string) => path],
    ["irregular", async (path: string) => {
      await symlink(path, `${path}.link`);
      return `${path}.link`;
    }],
  ])("answers %s for a name that holds no regular file it may read", async (answer, build) => {
    const root = await tempRoot();
    const path = taskFile(root, "SAGA-1");
    await mkdir(tasksDir(root), { recursive: true });
    if (answer === "irregular") await plant(path, taskText("SAGA-1"));

    await expect(readWithIdentity(await build(path))).resolves.toBe(answer);
  });
});
