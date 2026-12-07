import { Buffer } from "node:buffer";
import {
  appendFile,
  chmod,
  link,
  mkdir,
  open,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  symlink,
  truncate,
  writeFile,
} from "node:fs/promises";
import { createServer } from "node:net";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  attachmentPath,
  attachmentsDirectory,
  createChat,
  createProjectChat,
  readAttachment,
  renameProject,
  writeAttachment,
} from "@tasma/engine";
import {
  CHAT_INPUT,
  chatDir,
  plant,
  project,
  PROJECT,
  PROJECT_CHAT_INPUT,
  projectChatDir,
  storeError,
  storeFault,
  tempRoot,
} from "./helpers.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

const LIMIT = 1000;

const BYTES = new TextEncoder().encode("Plan the spring release.\n");

const MISSING_ID = "00000000-0000-4000-8000-000000000000";

function options(root: string, tag = PROJECT) {
  return { project: tag, root };
}

/** A tree holding task `SAGA-1` with chat 1, and project chat 1. */
async function withChats(): Promise<string> {
  const root = await tempRoot();
  await project(root).createTask({ title: "First" });
  await createChat(options(root), "SAGA-1", CHAT_INPUT);
  await createProjectChat(options(root), PROJECT_CHAT_INPUT);
  return root;
}

async function mode(path: string): Promise<number> {
  return (await stat(path)).mode & 0o777;
}

const NO_SPACE = Object.assign(new Error("no space left on device"), { code: "ENOSPC" });

/** The prototype that every `FileHandle` shares, for a spy on one of its methods. */
async function handlePrototype(path: string): Promise<{ stat: () => Promise<unknown>; sync: () => Promise<void> }> {
  const probe = await open(path);
  const prototype = Object.getPrototypeOf(probe) as { stat: () => Promise<unknown>; sync: () => Promise<void> };
  await probe.close();
  return prototype;
}

async function storedName(name: string): Promise<string> {
  const root = await withChats();
  return (await writeAttachment(options(root), "SAGA-1", 1, { name, bytes: BYTES })).name;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("a stored attachment", () => {
  it.each([
    ["a chat of a task", "SAGA-1", (root: string) => chatDir(root, "1", 1)],
    ["a project chat", undefined, (root: string) => projectChatDir(root, 1)],
  ])("is written and read back with the same bytes, in %s", async (_name, task, folderOf) => {
    const root = await withChats();

    const stored = await writeAttachment(options(root), task, 1, { name: "notes.txt", bytes: BYTES });

    expect(stored.id).toMatch(UUID);
    expect(stored.name).toBe("notes.txt");
    expect(stored.path).toBe(join(folderOf(root), "attachments", stored.id, "notes.txt"));
    await expect(readAttachment(options(root), task, 1, stored.id, stored.name, LIMIT)).resolves.toEqual(BYTES);
    expect(attachmentPath(options(root), task, 1, stored.id, stored.name)).toBe(stored.path);
  });

  it("stands in folders of mode 0700 and a file of mode 0600", async () => {
    const root = await withChats();

    const stored = await writeAttachment(options(root), "SAGA-1", 1, { name: "notes.txt", bytes: BYTES });

    expect(await mode(join(chatDir(root, "1", 1), "attachments"))).toBe(0o700);
    expect(await mode(join(chatDir(root, "1", 1), "attachments", stored.id))).toBe(0o700);
    expect(await mode(stored.path)).toBe(0o600);
  });

  it("gets a new id at each write, also for the same name", async () => {
    const root = await withChats();

    const first = await writeAttachment(options(root), "SAGA-1", 1, { name: "notes.txt", bytes: BYTES });
    const second = await writeAttachment(options(root), "SAGA-1", 1, { name: "notes.txt", bytes: Buffer.from("two") });

    expect(first.id).not.toBe(second.id);
    await expect(readAttachment(options(root), "SAGA-1", 1, first.id, "notes.txt", LIMIT)).resolves.toEqual(BYTES);
  });

  it("leaves the file of a failed write empty in the folder of its id", async () => {
    const root = await withChats();
    const attachments = join(chatDir(root, "1", 1), "attachments");
    vi.spyOn(await handlePrototype(root), "sync").mockRejectedValueOnce(NO_SPACE);

    await expect(writeAttachment(options(root), "SAGA-1", 1, { name: "notes.txt", bytes: BYTES }))
      .rejects.toMatchObject({ code: "ENOSPC" });

    const [id] = await readdir(attachments);
    expect((await stat(join(attachments, id!, "notes.txt"))).size).toBe(0);
  });

  it("removes no file outside the chat when a link replaces the folder of its id before the write fails", async () => {
    const root = await withChats();
    const attachments = join(chatDir(root, "1", 1), "attachments");
    const outside = join(root, "outside");
    await plant(join(outside, "notes.txt"), "kept");
    vi.spyOn(await handlePrototype(root), "sync").mockImplementationOnce(async () => {
      const [id] = await readdir(attachments);
      await rename(join(attachments, id!), join(root, "aside"));
      await symlink(outside, join(attachments, id!));
      throw NO_SPACE;
    });

    await expect(writeAttachment(options(root), "SAGA-1", 1, { name: "notes.txt", bytes: BYTES }))
      .rejects.toMatchObject({ code: "ENOSPC" });

    await expect(readFile(join(outside, "notes.txt"), "utf8")).resolves.toBe("kept");
  });

  it("reads under the new tag and the new task id after a project rename", async () => {
    const root = await withChats();
    const ofTask = await writeAttachment(options(root), "SAGA-1", 1, { name: "a.txt", bytes: BYTES });
    const ofProject = await writeAttachment(options(root), undefined, 1, { name: "b.txt", bytes: BYTES });

    await renameProject(options(root), { tag: "NEW" });

    await expect(readAttachment(options(root, "NEW"), "NEW-1", 1, ofTask.id, "a.txt", LIMIT)).resolves.toEqual(BYTES);
    await expect(readAttachment(options(root, "NEW"), undefined, 1, ofProject.id, "b.txt", LIMIT)).resolves.toEqual(BYTES);
    expect(attachmentPath(options(root, "NEW"), "NEW-1", 1, ofTask.id, "a.txt"))
      .toBe(join(chatDir(root, "1", 1, "NEW"), "attachments", ofTask.id, "a.txt"));
    const gone = await storeError(readAttachment(options(root), "SAGA-1", 1, ofTask.id, "a.txt", LIMIT));
    expect(gone.code).toBe("project-not-found");
  });

  it("is written and read in a tree that stands behind a symbolic link", async () => {
    const real = await withChats();
    const root = `${real}-link`;
    await symlink(real, root);
    onTestFinished(() => rm(root));

    const stored = await writeAttachment(options(root), "SAGA-1", 1, { name: "notes.txt", bytes: BYTES });

    expect(stored.path).toBe(join(chatDir(root, "1", 1), "attachments", stored.id, "notes.txt"));
    await expect(readAttachment(options(root), "SAGA-1", 1, stored.id, "notes.txt", LIMIT)).resolves.toEqual(BYTES);
  });

  it("is gone after a delete of its task", async () => {
    const root = await withChats();
    const stored = await writeAttachment(options(root), "SAGA-1", 1, { name: "notes.txt", bytes: BYTES });

    await project(root).deleteTask("SAGA-1");

    await expect(stat(stored.path)).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("the stored name", () => {
  it("replaces each separator, NUL, control character and lone surrogate with _", async () => {
    expect(await storedName("a/b\\c\u0000d\u0001e\u001ff\u007fg\ud800h.txt")).toBe("a_b_c_d_e_f_g_h.txt");
  });

  it("keeps the other characters, a space and a pair of surrogates included", async () => {
    expect(await storedName("Größe 漢字 𝄞 notes.v2.txt")).toBe("Größe 漢字 𝄞 notes.v2.txt");
  });

  it("keeps a name of 255 bytes", async () => {
    const name = `${"a".repeat(251)}.txt`;

    expect(await storedName(name)).toBe(name);
  });

  it("cuts the part before the last dot to 255 bytes and keeps the extension after it", async () => {
    expect(await storedName(`${"a".repeat(300)}.tar.gz`)).toBe(`${"a".repeat(252)}.gz`);
  });

  it("never cuts inside a character", async () => {
    const name = await storedName(`${"é".repeat(200)}.txt`);

    expect(name).toBe(`${"é".repeat(125)}.txt`);
    expect(Buffer.byteLength(name)).toBe(254);
    expect(await storedName("𝄞".repeat(70))).toBe("𝄞".repeat(63));
  });

  it("cuts the end of the name when the extension alone is too long", async () => {
    expect(await storedName(`a.${"b".repeat(300)}`)).toBe(`a.${"b".repeat(253)}`);
    expect(await storedName(`.${"b".repeat(300)}`)).toBe(`.${"b".repeat(254)}`);
  });

  it.each(["", ".", ".."])("is file for the name %j", async (name) => {
    expect(await storedName(name)).toBe("file");
  });
});

describe("the attachments folder of a chat", () => {
  it.each([
    ["a chat of a task", "SAGA-1", (root: string) => chatDir(root, "1", 1)],
    ["a project chat", undefined, (root: string) => projectChatDir(root, 1)],
  ])("is made when it is absent and given again, in %s", async (_name, task, folderOf) => {
    const root = await withChats();
    const expected = join(folderOf(root), "attachments");

    await expect(attachmentsDirectory(options(root), task, 1)).resolves.toBe(expected);
    await expect(attachmentsDirectory(options(root), task, 1)).resolves.toBe(expected);
    expect((await stat(expected)).isDirectory()).toBe(true);
  });

  it.each([
    ["a symbolic link", (path: string, root: string) => symlink(join(root, "outside"), path)],
    ["a file", (path: string) => writeFile(path, "no folder")],
  ])("is refused when its name holds %s, by a write and by the folder call", async (_name, put) => {
    const root = await withChats();
    await mkdir(join(root, "outside"));
    await put(join(chatDir(root, "1", 1), "attachments"), root);

    const written = await storeError(writeAttachment(options(root), "SAGA-1", 1, { name: "a.txt", bytes: BYTES }));
    const folder = await storeError(attachmentsDirectory(options(root), "SAGA-1", 1));

    expect([written.code, folder.code]).toEqual(["attachment-unreadable", "attachment-unreadable"]);
    await expect(readdir(join(root, "outside"))).resolves.toEqual([]);
  });
});

describe("a call on a chat that is not there", () => {
  it.each([
    ["a missing chat", "SAGA-1", 2, "chat-not-found"],
    ["a missing project chat", undefined, 2, "chat-not-found"],
    ["a missing task", "SAGA-9", 1, "task-not-found"],
  ])("is refused for %s", async (_name, task, chat, code) => {
    const root = await withChats();

    const written = await storeError(writeAttachment(options(root), task, chat, { name: "a.txt", bytes: BYTES }));
    const read = await storeError(readAttachment(options(root), task, chat, MISSING_ID, "a.txt", LIMIT));
    const folder = await storeError(attachmentsDirectory(options(root), task, chat));

    expect([written.code, read.code, folder.code]).toEqual([code, code, code]);
  });

  it("is refused for a missing project", async () => {
    const root = await withChats();

    const read = await storeError(readAttachment(options(root, "GONE"), undefined, 1, MISSING_ID, "a.txt", LIMIT));

    expect(read.code).toBe("project-not-found");
  });
});

describe("a read of an attachment", () => {
  it.each([
    ["no attachments folder", async () => undefined],
    ["no folder of the id", async (root: string) => mkdir(join(chatDir(root, "1", 1), "attachments"))],
    ["no file", async (root: string) => mkdir(join(chatDir(root, "1", 1), "attachments", MISSING_ID), { recursive: true })],
  ])("is refused as not found when there is %s", async (_name, prepare) => {
    const root = await withChats();
    await prepare(root);

    const error = await storeError(readAttachment(options(root), "SAGA-1", 1, MISSING_ID, "a.txt", LIMIT));

    expect(error.code).toBe("attachment-not-found");
  });

  it("is refused as not found for a stored id with another name", async () => {
    const root = await withChats();
    const stored = await writeAttachment(options(root), "SAGA-1", 1, { name: "a.txt", bytes: BYTES });

    const error = await storeError(readAttachment(options(root), "SAGA-1", 1, stored.id, "b.txt", LIMIT));

    expect(error.code).toBe("attachment-not-found");
  });

  it.each([
    ["the attachments folder", [], ["attachments"]],
    ["the folder of the id", ["attachments"], [MISSING_ID]],
    ["the file", ["attachments", MISSING_ID], ["a.txt"]],
  ])("is refused when a symbolic link stands at %s", async (_name, above, linked) => {
    const root = await withChats();
    const outside = join(root, "outside");
    await plant(join(outside, "attachments", MISSING_ID, "a.txt"), "secret");
    const parent = join(chatDir(root, "1", 1), ...above);
    await mkdir(parent, { recursive: true });
    await symlink(join(outside, ...above, ...linked), join(parent, ...linked));

    const error = await storeError(readAttachment(options(root), "SAGA-1", 1, MISSING_ID, "a.txt", LIMIT));

    expect(error.code).toBe("attachment-unreadable");
  });

  it.each([
    ["the attachments folder", ["attachments"]],
    ["the folder of the id", ["attachments", MISSING_ID]],
  ])("is refused when a file stands at %s", async (_name, path) => {
    const root = await withChats();
    await plant(join(chatDir(root, "1", 1), ...path), "no folder");

    const error = await storeError(readAttachment(options(root), "SAGA-1", 1, MISSING_ID, "a.txt", LIMIT));

    expect(error.code).toBe("attachment-unreadable");
  });

  it("is refused when a socket stands at the name of the file", async () => {
    const root = await withChats();
    const stored = await writeAttachment(options(root), "SAGA-1", 1, { name: "a.txt", bytes: BYTES });
    // A socket path holds at most 104 bytes, so the socket is made at the root and moved.
    const socket = join(root, "s.sock");
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(socket, resolve));
    onTestFinished(() => void server.close());
    await rm(stored.path);
    await rename(socket, stored.path);

    const error = await storeError(readAttachment(options(root), "SAGA-1", 1, stored.id, "a.txt", LIMIT));

    expect(error.code).toBe("attachment-unreadable");
  });

  it.each([
    ["the file", (stored: { path: string }) => stored.path],
    ["the folder of the id", (stored: { path: string }) => dirname(stored.path)],
  ])("is refused when %s has mode 000", async (_name, pathOf) => {
    const root = await withChats();
    const stored = await writeAttachment(options(root), "SAGA-1", 1, { name: "a.txt", bytes: BYTES });
    const path = pathOf(stored);
    const before = await mode(path);
    await chmod(path, 0);

    const error = await storeError(readAttachment(options(root), "SAGA-1", 1, stored.id, "a.txt", LIMIT))
      .finally(() => chmod(path, before));

    expect(error.code).toBe("attachment-unreadable");
  });

  it("is refused when the name of the file holds a folder", async () => {
    const root = await withChats();
    await mkdir(join(chatDir(root, "1", 1), "attachments", MISSING_ID, "a.txt"), { recursive: true });

    const error = await storeError(readAttachment(options(root), "SAGA-1", 1, MISSING_ID, "a.txt", LIMIT));

    expect(error.code).toBe("attachment-unreadable");
  });

  it("is refused for a file with a second name", async () => {
    const root = await withChats();
    const stored = await writeAttachment(options(root), "SAGA-1", 1, { name: "a.txt", bytes: BYTES });
    await link(stored.path, join(root, "second.txt"));

    const error = await storeError(readAttachment(options(root), "SAGA-1", 1, stored.id, "a.txt", LIMIT));

    expect(error.code).toBe("attachment-unreadable");
  });

  it("is refused for a file over the limit, and gives a file at the limit", async () => {
    const root = await withChats();
    const stored = await writeAttachment(options(root), "SAGA-1", 1, { name: "a.txt", bytes: BYTES });

    const error = await storeError(readAttachment(options(root), "SAGA-1", 1, stored.id, "a.txt", BYTES.length - 1));

    expect(error.code).toBe("attachment-unreadable");
    await expect(readAttachment(options(root), "SAGA-1", 1, stored.id, "a.txt", BYTES.length)).resolves.toEqual(BYTES);
  });

  /** Changes the file right after the read takes the stat of its open handle. */
  async function afterStat(change: (path: string) => Promise<void>): Promise<string> {
    const root = await withChats();
    const stored = await writeAttachment(options(root), "SAGA-1", 1, { name: "a.txt", bytes: BYTES });
    const prototype = await handlePrototype(stored.path);
    const original = prototype.stat;
    vi.spyOn(prototype, "stat").mockImplementation(async function (this: unknown) {
      const entry = await original.call(this);
      await change(stored.path);
      return entry;
    });
    const bytes = await readAttachment(options(root), "SAGA-1", 1, stored.id, "a.txt", LIMIT);
    return Buffer.from(bytes).toString("utf8");
  }

  it("gives only the bytes of the stat when the file grows after it", async () => {
    await expect(afterStat((path) => appendFile(path, "more"))).resolves.toBe("Plan the spring release.\n");
  });

  it("gives only the bytes in the file when the file gets shorter after the stat", async () => {
    await expect(afterStat((path) => truncate(path, 4))).resolves.toBe("Plan");
  });
});

describe("the form of an id and a name", () => {
  it.each([
    ["an uppercase id", "0000000A-0000-4000-B000-00000000000F", "a.txt"],
    ["an id that is not a UUID", "..", "a.txt"],
    ["an id of another UUID version", "00000000-0000-1000-8000-000000000000", "a.txt"],
    ["a name with a separator", MISSING_ID, "a/b"],
    ["an empty name", MISSING_ID, ""],
    ["the name ..", MISSING_ID, ".."],
    ["a name over 255 bytes", MISSING_ID, "a".repeat(256)],
  ])("is refused as not found for %s, by the path and by a read", async (_name, id, name) => {
    const root = await withChats();

    const path = storeFault(() => attachmentPath(options(root), "SAGA-1", 1, id, name));
    const read = await storeError(readAttachment(options(root), "SAGA-1", 1, id, name, LIMIT));

    expect([path.code, read.code]).toEqual(["attachment-not-found", "attachment-not-found"]);
  });
});
