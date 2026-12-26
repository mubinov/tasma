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

/** The most bytes of a picture. */
const PICTURE_LIMIT = 50_000_000;

/** A daemon over the project ALPHA, whose folder is `shop` in a folder of its own. */
async function scene(): Promise<{ root: string; server: TestServer; folder: string }> {
  const root = await projectsRoot("ALPHA");
  const folder = join(await projectsRoot(), "shop");
  await mkdir(folder);
  await plant(projectConfig(root, "ALPHA"), `path: ${JSON.stringify(folder)}\n`);
  const server = await serving(root, (host) => fileRoutes({ root, host, lister: createFileLister() }));
  return { root, server, folder };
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

/** The message of the refusal. */
async function expectRefusal(server: TestServer, path: string, status: number, code: string): Promise<string> {
  const response = await request(server, path);
  expect(response.status).toBe(status);
  const refusal = await failure(response);
  expect(refusal).toMatchObject({ kind: "daemon", code });
  expect(refusal.message).toContain(path);
  return refusal.message;
}

describe("GET /projects/{project}/file", () => {
  it("answers the text of the file, not to be stored by a cache", async () => {
    const { server, folder } = await scene();
    await plant(join(folder, "src/cart.ts"), "const größe = 1;\r\n");

    const response = await request(server, join(folder, "src/cart.ts"));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    await expect(success<ProjectFile>(response)).resolves.toEqual({
      data: { changed: true, version: expect.any(String) as string, kind: "text", text: "const größe = 1;\r\n" },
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
    expect(second).toEqual({ changed: true, version: expect.any(String) as string, kind: "text", text: "two" });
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

  describe("reads a file outside the folder of the project", () => {
    it.each([
      ["by its absolute path", (folder: string) => join(dirname(folder), "private/notes.txt")],
      ["by a path with ..", (folder: string) => `${folder}/../private/notes.txt`],
      ["by a link in the folder", (folder: string) => join(folder, "link.txt")],
      ["below a linked folder", (folder: string) => join(folder, "linked/notes.txt")],
    ])("%s", async (_name, pathOf) => {
      const { server, folder } = await scene();
      const outside = join(dirname(folder), "private");
      await plant(join(outside, "notes.txt"), "notes");
      await symlink(join(outside, "notes.txt"), join(folder, "link.txt"));
      await symlink(outside, join(folder, "linked"));

      await expect(read(server, pathOf(folder))).resolves.toMatchObject({ text: "notes" });
    });

    it("of a project with no folder", async () => {
      const { root, server, folder } = await scene();
      await plant(join(folder, "cart.ts"), "text");
      await rm(projectConfig(root, "ALPHA"));

      await expect(read(server, join(folder, "cart.ts"))).resolves.toMatchObject({ text: "text" });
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
    expect(file.changed && file.kind === "text" && file.text.length).toBe(ATTACHMENT_LIMITS.text);

    await truncate(path, ATTACHMENT_LIMITS.text + 1);
    expect(await expectRefusal(server, path, 422, "file-too-large")).toContain("5000000 bytes");
  });

  describe("of a picture", () => {
    it("answers the kind with no bytes, whatever the name of the file", async () => {
      const { server, folder } = await scene();
      await writeFile(join(folder, "logo.txt"), PNG);

      await expect(read(server, join(folder, "logo.txt"))).resolves.toEqual({
        changed: true,
        version: expect.any(String) as string,
        kind: "image",
      });
    });

    it("answers an SVG as text", async () => {
      const { server, folder } = await scene();
      const text = "<svg xmlns=\"http://www.w3.org/2000/svg\"/>";
      await plant(join(folder, "icon.svg"), text);

      await expect(read(server, join(folder, "icon.svg"))).resolves.toMatchObject({ kind: "text", text });
    });

    it("answers only the version that the caller has, and the kind again after a change", async () => {
      const { server, folder } = await scene();
      const path = join(folder, "logo.png");
      await writeFile(path, PNG);
      const first = await read(server, path);

      await expect(read(server, path, first.version)).resolves.toEqual({ changed: false, version: first.version });

      await writeFile(path, Buffer.concat([PNG, PNG]));
      const second = await read(server, path, first.version);
      expect(second).toMatchObject({ changed: true, kind: "image" });
      expect(second.version).not.toBe(first.version);
    });

    it("accepts more bytes than a text can have, and refuses one byte over its own limit with file-too-large", async () => {
      const { server, folder } = await scene();
      const path = join(folder, "logo.png");
      await writeFile(path, PNG);

      for (const size of [ATTACHMENT_LIMITS.text + 1, PICTURE_LIMIT]) {
        await truncate(path, size);
        await expect(read(server, path)).resolves.toMatchObject({ kind: "image" });
      }

      await truncate(path, PICTURE_LIMIT + 1);
      expect(await expectRefusal(server, path, 422, "file-too-large")).toContain("50000000 bytes");
    });
  });

  it("refuses bytes that are no text, a folder, a pipe and a loop of links with file-not-text", async () => {
    const { server, folder } = await scene();
    await plant(join(folder, "nul.txt"), "a\0b");
    await writeFile(join(folder, "latin.txt"), Uint8Array.of(0x67, 0x72, 0xf6));
    await mkdir(join(folder, "src"));
    await execFile("mkfifo", [join(folder, "pipe")]);
    await symlink("loop", join(folder, "loop"));

    for (const name of ["nul.txt", "latin.txt", "src", "pipe", "loop"]) {
      await expectRefusal(server, join(folder, name), 422, "file-not-text");
    }
    await expectRefusal(server, folder, 422, "file-not-text");
  });

  it("refuses a file with no read permission and a file in a closed folder with file-unreadable", async () => {
    const { server, folder } = await scene();
    await plant(join(folder, "locked.txt"), "text");
    await chmod(join(folder, "locked.txt"), 0o000);
    await plant(join(folder, "closed/cart.ts"), "text");
    await chmod(join(folder, "closed"), 0o000);
    onTestFinished(() => chmod(join(folder, "closed"), 0o700));

    for (const name of ["locked.txt", "closed/cart.ts"]) {
      await expectRefusal(server, join(folder, name), 422, "file-unreadable");
    }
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
