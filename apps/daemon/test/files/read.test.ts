import { execFile as execFileCallback } from "node:child_process";
import { chmod, mkdir, rm, symlink, truncate, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { describe, expect, it, onTestFinished } from "vitest";
import { ATTACHMENT_LIMITS } from "@tasma/protocol";
import type { ProjectFile } from "@tasma/protocol";
import { createFileLister } from "../../src/files/lister.js";
import { fileRoutes } from "../../src/files/routes.js";
import { failure, get, plant, projectConfig, projectsRoot, serving, success, type TestServer } from "../helpers.js";

const execFile = promisify(execFileCallback);

const PNG = Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);

/** A daemon over the project ALPHA, whose folder is `shop` in a folder of its own. */
async function scene(): Promise<{ root: string; server: TestServer; folder: string }> {
  const root = await projectsRoot("ALPHA");
  const folder = join(await projectsRoot(), "shop");
  await mkdir(folder);
  await declare(root, folder);
  const server = await serving(root, (host) => fileRoutes({ root, host, lister: createFileLister() }));
  return { root, server, folder };
}

async function declare(root: string, path: string): Promise<void> {
  await plant(projectConfig(root, "ALPHA"), `path: ${JSON.stringify(path)}\n`);
}

function request(server: TestServer, path: string, version?: string, tag = "ALPHA"): Promise<Response> {
  const query = new URLSearchParams(version === undefined ? { path } : { path, version });
  return get(server, `/projects/${tag}/file?${query.toString()}`);
}

async function read(server: TestServer, path: string, version?: string): Promise<ProjectFile> {
  const response = await request(server, path, version);
  expect(response.status).toBe(200);
  return (await success<ProjectFile>(response)).data;
}

async function expectRefusal(server: TestServer, path: string, status: number, code: string): Promise<void> {
  const response = await request(server, path);
  expect(response.status).toBe(status);
  const refusal = await failure(response);
  expect(refusal).toMatchObject({ kind: "daemon", code });
  expect(refusal.message).toContain(path);
}

describe("GET /projects/{project}/file", () => {
  it("answers the text of the file, not to be stored by a cache", async () => {
    const { server, folder } = await scene();
    await plant(join(folder, "src/cart.ts"), "const größe = 1;\r\n");

    const response = await request(server, join(folder, "src/cart.ts"));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(success<ProjectFile>(response)).resolves.toEqual({
      data: { changed: true, version: expect.any(String) as string, text: "const größe = 1;\r\n" },
      diagnostics: [],
    });
  });

  it("answers an empty text for an empty file", async () => {
    const { server, folder } = await scene();
    await plant(join(folder, "empty.txt"), "");

    await expect(read(server, join(folder, "empty.txt"))).resolves.toMatchObject({ changed: true, text: "" });
  });

  it("leaves out the byte order mark", async () => {
    const { server, folder } = await scene();
    await plant(join(folder, "notes.txt"), "\uFEFFnotes");

    await expect(read(server, join(folder, "notes.txt"))).resolves.toMatchObject({ text: "notes" });
  });

  it("reads a file that .gitignore excludes", async () => {
    const { server, folder } = await scene();
    await plant(join(folder, ".gitignore"), "*.log\n");
    await plant(join(folder, "debug.log"), "line");

    await expect(read(server, join(folder, "debug.log"))).resolves.toMatchObject({ text: "line" });
  });

  it("answers no text for the version that the caller has, and the new text after a change", async () => {
    const { server, folder } = await scene();
    const path = join(folder, "cart.ts");
    await plant(path, "one");
    const first = await read(server, path);

    await expect(read(server, path, first.version)).resolves.toEqual({ changed: false, version: first.version });

    await writeFile(path, "two");
    const second = await read(server, path, first.version);
    expect(second).toEqual({ changed: true, version: expect.any(String) as string, text: "two" });
    expect(second.version).not.toBe(first.version);

    await writeFile(path, "three");
    await expect(read(server, path, first.version)).resolves.toMatchObject({ changed: true, text: "three" });
  });

  it("reads a link to a file inside the folder, with the version of its target", async () => {
    const { server, folder } = await scene();
    await plant(join(folder, "docs/guide.md"), "guide");
    await symlink("docs/guide.md", join(folder, "README.md"));

    const target = await read(server, join(folder, "docs/guide.md"));

    await expect(read(server, join(folder, "README.md"))).resolves.toEqual(target);
  });

  it("reads through a project folder that is itself a link", async () => {
    const { root, server, folder } = await scene();
    await plant(join(folder, "cart.ts"), "text");
    const linked = join(dirname(folder), "linked");
    await symlink(folder, linked);
    await declare(root, linked);

    await expect(read(server, join(linked, "cart.ts"))).resolves.toMatchObject({ text: "text" });
    await expect(read(server, join(folder, "cart.ts"))).resolves.toMatchObject({ text: "text" });
  });

  it("reads a file of a project whose folder is the root of the disk", async () => {
    const { root, server, folder } = await scene();
    await plant(join(folder, "cart.ts"), "text");
    await declare(root, "/");

    await expect(read(server, join(folder, "cart.ts"))).resolves.toMatchObject({ text: "text" });
  });

  describe("refuses with file-outside-project", () => {
    it("a path outside, a path with .., and a sibling folder whose name starts with the name of the folder", async () => {
      const { server, folder } = await scene();
      const above = dirname(folder);
      await plant(join(above, "secret.txt"), "secret");
      await plant(join(above, "shop-old/cart.ts"), "secret");

      for (const path of [join(above, "secret.txt"), `${folder}/../secret.txt`, join(above, "shop-old/cart.ts"), above]) {
        await expectRefusal(server, path, 403, "file-outside-project");
      }
    });

    it("a link to a file outside and a file under a linked folder, with no name of the target", async () => {
      const { server, folder } = await scene();
      const outside = join(dirname(folder), "private");
      await plant(join(outside, "secret.txt"), "secret");
      await symlink(join(outside, "secret.txt"), join(folder, "link.txt"));
      await symlink(outside, join(folder, "linked"));

      for (const path of [join(folder, "link.txt"), join(folder, "linked/secret.txt")]) {
        await expectRefusal(server, path, 403, "file-outside-project");
        const refusal = await failure(await request(server, path));
        expect(refusal.message).not.toContain("private");
      }
    });
  });

  it("removes .. by the text of the path, before it follows a link", async () => {
    const { server, folder } = await scene();
    await plant(join(folder, "cart.ts"), "inside");
    await plant(join(dirname(folder), "cart.ts"), "outside");
    await mkdir(join(dirname(folder), "elsewhere"));
    await symlink(join(dirname(folder), "elsewhere"), join(folder, "linked"));

    await expect(read(server, `${folder}/linked/../cart.ts`)).resolves.toMatchObject({ text: "inside" });
  });

  it("refuses a missing file, a path below a file and a name that is too long with file-not-found", async () => {
    const { server, folder } = await scene();
    await plant(join(folder, "cart.ts"), "text");

    for (const path of ["gone.ts", "cart.ts/below", "a".repeat(300)]) {
      await expectRefusal(server, join(folder, path), 404, "file-not-found");
    }
  });

  it("reads a file at the limit, and refuses one byte more with file-too-large", async () => {
    const { server, folder } = await scene();
    const path = join(folder, "big.txt");
    await writeFile(path, "a".repeat(ATTACHMENT_LIMITS.text));

    const file = await read(server, path);
    expect(file.changed && file.text.length).toBe(ATTACHMENT_LIMITS.text);

    await truncate(path, ATTACHMENT_LIMITS.text + 1);
    await expectRefusal(server, path, 422, "file-too-large");
  });

  it("refuses bytes that are no text, a folder and a pipe with file-not-text", async () => {
    const { server, folder } = await scene();
    await plant(join(folder, "nul.txt"), "a\0b");
    await writeFile(join(folder, "latin.txt"), Uint8Array.of(0x67, 0x72, 0xf6));
    await writeFile(join(folder, "logo.png"), PNG);
    await mkdir(join(folder, "src"));
    await execFile("mkfifo", [join(folder, "pipe")]);

    for (const name of ["nul.txt", "latin.txt", "logo.png", "src", "pipe"]) {
      await expectRefusal(server, join(folder, name), 422, "file-not-text");
    }
    await expectRefusal(server, folder, 422, "file-not-text");
  });

  it("refuses a file with no read permission and a path that does not resolve with file-unreadable", async () => {
    const { server, folder } = await scene();
    await plant(join(folder, "locked.txt"), "text");
    await chmod(join(folder, "locked.txt"), 0o000);
    await plant(join(folder, "closed/cart.ts"), "text");
    await chmod(join(folder, "closed"), 0o000);
    onTestFinished(() => chmod(join(folder, "closed"), 0o700));
    await symlink("loop", join(folder, "loop"));

    for (const name of ["locked.txt", "closed/cart.ts", "loop"]) {
      await expectRefusal(server, join(folder, name), 422, "file-unreadable");
    }
  });

  it("refuses a project with no folder with project-has-no-folder", async () => {
    const { root, server, folder } = await scene();
    await rm(projectConfig(root, "ALPHA"));

    const response = await request(server, join(folder, "cart.ts"));

    expect(response.status).toBe(409);
    await expect(failure(response)).resolves.toEqual({
      kind: "daemon",
      code: "project-has-no-folder",
      message: "project ALPHA has no folder to read files in",
    });
  });

  it("refuses a tag that the tree does not list, as the other project routes do", async () => {
    const { server, folder } = await scene();

    const response = await request(server, join(folder, "cart.ts"), undefined, "GAMMA");

    expect(response.status).toBe(404);
    await expect(failure(response)).resolves.toMatchObject({ kind: "store", code: "project-not-found" });
  });

  it.each(["", "?path=", "?path=src%2Fcart.ts", "?path=~%2Fcart.ts", "?path=%2Fa%00b", "?path=%2Fa&path=%2Fb", "?path=%2Fa&line=3"])(
    "refuses the query \"%s\" with malformed-request",
    async (query) => {
      const { server } = await scene();

      const response = await get(server, `/projects/ALPHA/file${query}`);

      expect(response.status).toBe(400);
      await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "malformed-request" });
    },
  );
});
