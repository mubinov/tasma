import { expect, it, vi } from "vitest";
import { readAllSchedules } from "@tasma/engine";
import { projectsRoot } from "./helpers.js";

// A project removed between the discovery and the read is a race, so the
// discovery is made to name one that is not there.
vi.mock("../../src/store/projects.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/store/projects.js")>();
  return { ...actual, discoverProjects: async (root?: string) => ["GONE", ...(await actual.discoverProjects(root))] };
});

it("passes over a project that is gone since the discovery", async () => {
  await expect(readAllSchedules(await projectsRoot("SAGA"))).resolves.toEqual({ schedules: [], diagnostics: [] });
});
