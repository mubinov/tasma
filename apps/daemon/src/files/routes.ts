// The routes over the files of the folder of a project: the list for the `@` menu
// of the composer, and the text of one file. They read only the folder that the
// project declares.

import { homedir } from "node:os";
import { routes } from "@tasma/protocol";
import type { ProjectFile, ProjectFiles, Success } from "@tasma/protocol";
import { DaemonError } from "../http/failure.js";
import type { RouteEntry } from "../http/router.js";
import { projectFolder } from "../projects/folder.js";
import type { ProjectHost } from "../projects/host.js";
import { assertNoQuery, readProjectFileQuery } from "../tasks/filter.js";
import type { FileLister } from "./lister.js";
import { readProjectFile } from "./read.js";

const CAP = 50_000;

/** About 170 bytes for each path of a list at the cap. */
const BYTES = 8 * 1024 * 1024;

export function fileRoutes({
  root,
  host,
  lister,
}: {
  root?: string;
  host: Pick<ProjectHost, "tags">;
  lister: FileLister;
}): RouteEntry[] {
  /** `use` ends the refusal for a project with no folder. */
  async function folderOf(tag: string, use: string): Promise<string> {
    // Refuses a tag that the tree does not list, with the answer of the other project routes.
    await host.tags(tag);
    const folder = await projectFolder(tag, root);
    if (folder === undefined) {
      throw new DaemonError("project-has-no-folder", `project ${tag} has no folder to ${use}`);
    }
    return folder;
  }

  return [
    {
      route: routes.listProjectFiles,
      handler: async (request): Promise<Success<ProjectFiles>> => {
        assertNoQuery(request.query);
        const folder = await folderOf(request.params.project!, "list files in");
        const limits = { cap: CAP, bytes: BYTES, home: homedir(), uid: process.getuid!() };
        const { files, truncated } = await lister.list(folder, limits);
        return { data: { folder, files, truncated }, diagnostics: [] };
      },
    },
    {
      route: routes.readProjectFile,
      handler: async (request): Promise<Success<ProjectFile>> => {
        const query = readProjectFileQuery(request.query);
        const folder = await folderOf(request.params.project!, "read files in");
        return { data: await readProjectFile(folder, query), diagnostics: [] };
      },
    },
  ];
}
