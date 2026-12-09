import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import type { ProjectFiles } from "@tasma/protocol";
import { createFileLister } from "../../src/files/lister.js";
import { fileRoutes } from "../../src/files/routes.js";
import { createProjectHost } from "../../src/projects/host.js";
import { failure, get, plant, projectConfig, projectsRoot, startTestServer, success } from "../helpers.js";

/** `tasma-daemon --list-files` from the source: Node runs it with its types stripped. */
const LIST_CHILD = [process.execPath, new URL("./list-child.ts", import.meta.url).pathname];

/** A daemon serving the file routes over a tree with a project of each tag. */
async function serving(tags: string[], options: { command?: string[]; timeLimitMs?: number } = {}) {
  const root = await projectsRoot(...tags);
  const host = createProjectHost({ root });
  onTestFinished(() => host.close());
  const lister = createFileLister({ command: LIST_CHILD, ...options });
  const server = await startTestServer(fileRoutes({ root, host, lister }));
  return { root, server };
}

async function declare(root: string, tag: string, path: string): Promise<void> {
  await plant(projectConfig(root, tag), `path: ${JSON.stringify(path)}\n`);
}

describe("GET /projects/{project}/files", () => {
  it("answers the files of the folder of the project, and the folder that it listed", async () => {
    const { root, server } = await serving(["ALPHA"]);
    const folder = join(await projectsRoot(), "shop");
    await plant(join(folder, ".gitignore"), "*.log\n");
    await plant(join(folder, "src/cart.ts"), "");
    await plant(join(folder, "debug.log"), "");
    await declare(root, "ALPHA", folder);

    const response = await get(server, "/projects/ALPHA/files");

    expect(response.status).toBe(200);
    await expect(success<ProjectFiles>(response)).resolves.toEqual({
      data: { folder, files: [".gitignore", "src/cart.ts"], truncated: false },
      diagnostics: [],
    });
  });

  it("answers an empty cut list when the walk runs past the time limit, and stays free for other requests", async () => {
    const { root, server } = await serving(["ALPHA"], { timeLimitMs: 1000 });
    const folder = join(await projectsRoot(), "shop");
    // The regular expression of this pattern backtracks for minutes on the name below.
    await plant(join(folder, ".gitignore"), "*a*a*a*a*a*a*a*a*a*a*a*a*b\n");
    await plant(join(folder, "a".repeat(40)), "");
    await declare(root, "ALPHA", folder);

    let slowAnswered = false;
    const slow = get(server, "/projects/ALPHA/files").finally(() => (slowAnswered = true));
    const other = await get(server, "/projects/GAMMA/files");

    expect(other.status).toBe(404);
    expect(slowAnswered).toBe(false);
    const response = await slow;
    expect(response.status).toBe(200);
    await expect(success<ProjectFiles>(response)).resolves.toEqual({
      data: { folder, files: [], truncated: true },
      diagnostics: [],
    });
  });

  it("refuses with internal when the walk fails", async () => {
    const { root, server } = await serving(["ALPHA"], { command: [process.execPath, "-e", "process.exit(1)", "--"] });
    await declare(root, "ALPHA", await projectsRoot());

    const response = await get(server, "/projects/ALPHA/files");

    expect(response.status).toBe(500);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "internal" });
  });

  it("refuses a project with no folder with project-has-no-folder", async () => {
    const { server } = await serving(["ALPHA"]);

    const response = await get(server, "/projects/ALPHA/files");

    expect(response.status).toBe(409);
    await expect(failure(response)).resolves.toEqual({
      kind: "daemon",
      code: "project-has-no-folder",
      message: "project ALPHA has no folder to list files in",
    });
  });

  it("refuses a project whose path is a file, or names nothing, with project-has-no-folder", async () => {
    const { root, server } = await serving(["ALPHA", "BETA"]);
    const file = join(await projectsRoot(), "notes.txt");
    await plant(file, "");
    await declare(root, "ALPHA", file);
    await declare(root, "BETA", join(file, "..", "gone"));

    const asFile = await get(server, "/projects/ALPHA/files");
    const gone = await get(server, "/projects/BETA/files");

    expect(asFile.status).toBe(409);
    await expect(failure(asFile)).resolves.toMatchObject({ code: "project-has-no-folder" });
    expect(gone.status).toBe(409);
    await expect(failure(gone)).resolves.toMatchObject({ code: "project-has-no-folder" });
  });

  it.each([
    ["GAMMA", "GAMMA"],
    ["alpha", "alpha"],
    ["bad%20tag", "bad tag"],
  ])("refuses %s, a tag that the tree does not list, with project-not-found, as the other project routes do", async (segment, tag) => {
    const { server } = await serving(["ALPHA"]);

    const response = await get(server, `/projects/${segment}/files`);

    expect(response.status).toBe(404);
    await expect(failure(response)).resolves.toEqual({
      kind: "store",
      code: "project-not-found",
      message: `no project of this tree is tagged "${tag}"`,
    });
  });

  it("refuses a query", async () => {
    const { server } = await serving(["ALPHA"]);

    const response = await get(server, "/projects/ALPHA/files?q=cart");

    expect(response.status).toBe(400);
    await expect(failure(response)).resolves.toMatchObject({ kind: "daemon", code: "malformed-request" });
  });
});
