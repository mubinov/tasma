import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readProjectFile } from "../../src/files/read.js";
import { plant, projectsRoot } from "../helpers.js";

// A change that another process makes to the tree between the resolve of the
// path and the open of the file.
const hooks = vi.hoisted(() => ({
  afterResolve: undefined as ((path: string) => Promise<void>) | undefined,
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    realpath: async (path: string) => {
      const real = await actual.realpath(path);
      await hooks.afterResolve?.(path);
      return real;
    },
  };
});

const { realpath, rename, rm, symlink } = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");

afterEach(() => {
  hooks.afterResolve = undefined;
});

/** A project folder with `src/cart.ts`, and a folder outside it with a `cart.ts`, by their real paths. */
async function scene(): Promise<{ folder: string; outside: string; path: string }> {
  const folder = await realpath(await projectsRoot());
  const outside = await realpath(await projectsRoot());
  const path = join(folder, "src/cart.ts");
  await plant(path, "inside");
  await plant(join(outside, "cart.ts"), "secret");
  return { folder, outside, path };
}

describe("readProjectFile and a tree that changes after the resolve of the path", () => {
  it("does not read through a link that replaced the file", async () => {
    const { folder, outside, path } = await scene();
    hooks.afterResolve = async (resolved) => {
      if (resolved !== path) return;
      await rm(path);
      await symlink(join(outside, "cart.ts"), path);
    };

    await expect(readProjectFile(folder, { path })).rejects.toMatchObject({ code: "file-not-text" });
  });

  it("does not read through a link that replaced the folder of the file", async () => {
    const { folder, outside, path } = await scene();
    hooks.afterResolve = async (resolved) => {
      if (resolved !== path) return;
      await rename(join(folder, "src"), join(folder, "old"));
      await symlink(outside, join(folder, "src"));
    };

    await expect(readProjectFile(folder, { path })).rejects.toMatchObject({ code: "file-not-text" });
  });

  it("refuses a file that is gone with file-not-found", async () => {
    const { folder, path } = await scene();
    hooks.afterResolve = async (resolved) => {
      if (resolved === path) await rm(path);
    };

    await expect(readProjectFile(folder, { path })).rejects.toMatchObject({ code: "file-not-found" });
  });
});
