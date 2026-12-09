import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { listFiles } from "../../src/files/list.js";
import { plant, projectsRoot } from "../helpers.js";

// Changes that another process makes to the tree while the walk runs, put in
// place at the moment that each test names.
const hooks = vi.hoisted(() => ({
  beforeRead: undefined as ((folder: string) => Promise<void>) | undefined,
  afterRead: undefined as ((folder: string) => Promise<void>) | undefined,
  failingRead: undefined as string | undefined,
  read: [] as string[],
  opened: [] as string[],
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readdir: async (path: string, options: { withFileTypes: true }) => {
      hooks.read.push(path);
      await hooks.beforeRead?.(path);
      const entries = await actual.readdir(path, options);
      await hooks.afterRead?.(path);
      return entries;
    },
    open: async (path: string, flags: number) => {
      const handle = await actual.open(path, flags);
      hooks.opened.push(path);
      if (path === hooks.failingRead) {
        handle.read = () => Promise.reject(new Error("EIO: i/o error, read"));
      }
      return handle;
    },
  };
});

const { realpath, rename, symlink } = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

afterEach(() => {
  hooks.beforeRead = undefined;
  hooks.afterRead = undefined;
  hooks.failingRead = undefined;
  hooks.read = [];
  hooks.opened = [];
});

/** A project folder with `a/x.txt` and `b/y.txt`, and a folder outside it with `secret.txt`, by their real paths. */
async function scene(): Promise<{ folder: string; outside: string }> {
  const folder = await realpath(await projectsRoot());
  const outside = await realpath(await projectsRoot());
  await plant(join(folder, "a/x.txt"), "");
  await plant(join(folder, "b/y.txt"), "");
  await plant(join(outside, "secret.txt"), "");
  return { folder, outside };
}

async function replaceWithLink(folder: string, target: string): Promise<void> {
  await rename(folder, `${folder}-old`);
  await symlink(target, folder);
}

const limits = { cap: 1000, bytes: 1024 * 1024, home: "/home-of-no-one", uid: process.getuid!() };

describe("listFiles and a folder that a link replaces during the walk", () => {
  it("does not read a folder that a link replaced after its parent was read", async () => {
    const { folder, outside } = await scene();
    hooks.beforeRead = async (path) => {
      if (path === join(folder, "a")) await replaceWithLink(join(folder, "b"), outside);
    };

    await expect(listFiles(folder, limits)).resolves.toEqual({ files: ["a/x.txt"], truncated: false });
    expect(hooks.read).not.toContain(join(folder, "b"));
  });

  it("does not list the names of a folder that a link replaced during its read", async () => {
    const { folder, outside } = await scene();
    hooks.beforeRead = async (path) => {
      if (path === join(folder, "b")) await replaceWithLink(path, outside);
    };

    await expect(listFiles(folder, limits)).resolves.toEqual({ files: ["a/x.txt"], truncated: false });
  });

  it("drops the folders found in a folder that a link replaced during its read", async () => {
    const { folder, outside } = await scene();
    await plant(join(outside, "deep/z.txt"), "");
    hooks.beforeRead = async (path) => {
      if (path === join(folder, "b")) await replaceWithLink(path, outside);
    };

    await listFiles(folder, limits);

    expect(hooks.read).not.toContain(join(folder, "b/deep"));
  });

  it("does not enter a folder that a link replaced right after the read of its parent", async () => {
    const { folder, outside } = await scene();
    hooks.afterRead = async (path) => {
      if (path === folder) await replaceWithLink(join(folder, "b"), outside);
    };

    await expect(listFiles(folder, limits)).resolves.toEqual({ files: ["a/x.txt"], truncated: false });
    expect(hooks.read).not.toContain(join(folder, "b"));
  });

  it("does not open a rule file through a folder that a link replaced after its read", async () => {
    const { folder, outside } = await scene();
    await plant(join(folder, "b/.gitignore"), "*.txt\n");
    await plant(join(outside, ".gitignore"), "*.txt\n");
    hooks.afterRead = async (path) => {
      if (path === join(folder, "b")) await replaceWithLink(path, outside);
    };

    await expect(listFiles(folder, limits)).resolves.toEqual({ files: ["a/x.txt"], truncated: false });
    expect(hooks.opened).not.toContain(join(folder, "b/.gitignore"));
  });
});

describe("listFiles and a rule file that fails at its read", () => {
  it("adds no set for it, and lists the files", async () => {
    const { folder } = await scene();
    await plant(join(folder, ".gitignore"), "*.txt\n");
    hooks.failingRead = join(folder, ".gitignore");

    await expect(listFiles(folder, limits)).resolves.toEqual({
      files: [".gitignore", "a/x.txt", "b/y.txt"],
      truncated: false,
    });
  });
});
