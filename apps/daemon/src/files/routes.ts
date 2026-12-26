// The routes over files: the list of the folder that a project declares, for the
// `@` menu of the composer, and one file at any path of the disk: its text, or
// the bytes of its picture.

import { homedir } from "node:os";
import { routes } from "@tasma/protocol";
import type { ProjectFile, ProjectFiles, Success } from "@tasma/protocol";
import { DaemonError } from "../http/failure.js";
import type { AnyRouteEntry, ByteReply } from "../http/router.js";
import { projectFolder } from "../projects/folder.js";
import type { ProjectHost } from "../projects/host.js";
import { assertNoQuery, readProjectFileQuery } from "../tasks/filter.js";
import type { FileLister } from "./lister.js";
import { readPicture, readProjectFile } from "./read.js";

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
}): AnyRouteEntry[] {
  return [
    {
      route: routes.listProjectFiles,
      handler: async (request): Promise<Success<ProjectFiles>> => {
        assertNoQuery(request.query);
        const tag = request.params.project!;
        // Refuses a tag that the tree does not list, with the answer of the other project routes.
        await host.tags(tag);
        const folder = await projectFolder(tag, root);
        if (folder === undefined) {
          throw new DaemonError("project-has-no-folder", `project ${tag} has no folder to list files in`);
        }
        const limits = { cap: CAP, bytes: BYTES, home: homedir(), uid: process.getuid!() };
        const { files, truncated } = await lister.list(folder, limits);
        return { data: { folder, files, truncated }, diagnostics: [] };
      },
    },
    {
      route: routes.readProjectFile,
      handler: async (request): Promise<Success<ProjectFile>> => {
        const query = readProjectFileQuery(request.query);
        await host.tags(request.params.project);
        return { data: await readProjectFile(query), diagnostics: [] };
      },
    },
    {
      route: routes.readProjectPicture,
      bytes: async (request): Promise<ByteReply> => {
        const { path } = readProjectFileQuery(request.query);
        await host.tags(request.params.project);
        // The path names a file that changes.
        return { ...await readPicture(path), immutable: false };
      },
    },
  ];
}
