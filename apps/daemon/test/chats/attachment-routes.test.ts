import { Buffer } from "node:buffer";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { renameProject, writeAttachment } from "@tasma/engine";
import { attachmentRoutes } from "../../src/chats/attachment-routes.js";
import {
  chatFolder,
  failure,
  get,
  head,
  logFile,
  plant,
  plantChat,
  plantProjectChat,
  projectsRoot,
  startTestServer,
  taskFile,
  taskText,
} from "../helpers.js";
import type { TestServer } from "../helpers.js";

const TEXT = Buffer.from("Plan the spring release.\n");

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

const MISSING_ID = "00000000-0000-4000-8000-000000000000";

type World = { root: string; server: TestServer };

/** A tree with task SAGA-3 and its chat 1, and project chat 1, served by the attachment routes alone. */
async function world(): Promise<World> {
  const root = await projectsRoot("SAGA");
  await plant(taskFile(root, "SAGA", "SAGA-3"), taskText("SAGA-3"));
  await plantChat(root, { tag: "SAGA", digits: "3", chat: 1 }, {}, [{ kind: "user", text: "Read the file", client: "app" }]);
  await plantProjectChat(root, { tag: "SAGA", chat: 1 });
  return { root, server: await startTestServer(attachmentRoutes({ root })) };
}

function taskPath(id: string, name: string, tag = "SAGA", task = "SAGA-3"): string {
  return `/projects/${tag}/tasks/${task}/chats/1/attachments/${id}/${name}`;
}

function projectPath(id: string, name: string): string {
  return `/projects/SAGA/chats/1/attachments/${id}/${name}`;
}

describe("the attachment routes", () => {
  it.each([
    ["a text file of a chat of a task", "SAGA-3", TEXT, "text/plain; charset=utf-8"],
    ["an image of a chat of a task", "SAGA-3", PNG, "image/png"],
    ["a text file of a project chat", undefined, TEXT, "text/plain; charset=utf-8"],
    ["an image of a project chat", undefined, PNG, "image/png"],
  ])("answer %s with its bytes and the media type of its kind", async (_name, task, bytes, mediaType) => {
    const { root, server } = await world();
    const stored = await writeAttachment({ project: "SAGA", root }, task, 1, { name: "file one", bytes });
    const name = encodeURIComponent(stored.name);
    const path = task === undefined ? projectPath(stored.id, name) : taskPath(stored.id, name);

    const response = await get(server, path);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(mediaType);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
  });

  it("answer HEAD with 200 for a stored file and 404 for a missing one", async () => {
    const { root, server } = await world();
    const stored = await writeAttachment({ project: "SAGA", root }, "SAGA-3", 1, { name: "a.txt", bytes: TEXT });

    const found = await head(server, taskPath(stored.id, "a.txt"));
    const missing = await head(server, taskPath(MISSING_ID, "a.txt"));

    expect([found.status, missing.status]).toEqual([200, 404]);
    expect(found.headers.get("content-length")).toBe(String(TEXT.byteLength));
  });

  it("answer 404 for an unknown id, an id that is not a UUID and a wrong name", async () => {
    const { root, server } = await world();
    const stored = await writeAttachment({ project: "SAGA", root }, "SAGA-3", 1, { name: "a.txt", bytes: TEXT });

    for (const path of [taskPath(MISSING_ID, "a.txt"), taskPath("not-an-id", "a.txt"), taskPath(stored.id, "b.txt")]) {
      const response = await get(server, path);

      expect(response.status, path).toBe(404);
      expect((await failure(response)).code, path).toBe("attachment-not-found");
    }
  });

  it("answer 404 for a chat number that names no chat, and for a missing task", async () => {
    const { server } = await world();

    const chat = await get(server, `/projects/SAGA/tasks/SAGA-3/chats/0/attachments/${MISSING_ID}/a.txt`);
    const task = await get(server, taskPath(MISSING_ID, "a.txt", "SAGA", "SAGA-9"));

    expect([(await failure(chat)).code, (await failure(task)).code]).toEqual(["chat-not-found", "task-not-found"]);
  });

  it.each(["%2F", "%5C", "%00"])("answer 400 for a name that holds %s", async (escape) => {
    const { server } = await world();

    const response = await get(server, taskPath(MISSING_ID, `a${escape}b.txt`));

    expect(response.status).toBe(400);
    expect((await failure(response)).code).toBe("malformed-request");
  });

  it("send an id of %2E%2E to another path, never to a stored file", async () => {
    const { root, server } = await world();
    await writeAttachment({ project: "SAGA", root }, "SAGA-3", 1, { name: "a.txt", bytes: TEXT });

    const response = await get(server, taskPath("%2E%2E", "a.txt"));

    expect(response.status).toBe(404);
    expect((await failure(response)).code).toBe("route-not-found");
  });

  it("answer 422 for a stored file of no accepted kind", async () => {
    const { root, server } = await world();
    const stored = await writeAttachment({ project: "SAGA", root }, "SAGA-3", 1, {
      name: "a.bin",
      bytes: Buffer.from([0x61, 0x00, 0x62]),
    });

    const response = await get(server, taskPath(stored.id, "a.bin"));

    expect(response.status).toBe(422);
    expect((await failure(response)).code).toBe("attachment-unreadable");
  });

  it("refuse a query", async () => {
    const { root, server } = await world();
    const stored = await writeAttachment({ project: "SAGA", root }, "SAGA-3", 1, { name: "a.txt", bytes: TEXT });

    const response = await get(server, `${taskPath(stored.id, "a.txt")}?download=1`);

    expect((await failure(response)).code).toBe("malformed-request");
  });

  it("answer under the new tag and the new task id after a project rename, and 404 under the old tag", async () => {
    const { root, server } = await world();
    const ofTask = await writeAttachment({ project: "SAGA", root }, "SAGA-3", 1, { name: "a.txt", bytes: TEXT });

    await renameProject({ project: "SAGA", root }, { tag: "NEW" });

    const renamed = await get(server, taskPath(ofTask.id, "a.txt", "NEW", "NEW-3"));
    const old = await get(server, taskPath(ofTask.id, "a.txt"));
    expect(renamed.status).toBe(200);
    expect(Buffer.from(await renamed.arrayBuffer())).toEqual(TEXT);
    expect(old.status).toBe(404);
    expect((await failure(old)).code).toBe("project-not-found");
  });

  it("change neither the log nor the record of the chat", async () => {
    const { root, server } = await world();
    const stored = await writeAttachment({ project: "SAGA", root }, "SAGA-3", 1, { name: "a.txt", bytes: TEXT });
    const record = join(chatFolder(root, "SAGA", "3", 1), "chat.json");
    const before = [await readFile(logFile(root, "SAGA", "3", 1), "utf8"), await readFile(record, "utf8")];

    expect((await get(server, taskPath(stored.id, "a.txt"))).status).toBe(200);

    const after = [await readFile(logFile(root, "SAGA", "3", 1), "utf8"), await readFile(record, "utf8")];
    expect(after).toEqual(before);
  });
});
