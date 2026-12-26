import { buildPath, routes, type DaemonErrorCode, type TransportReply } from "@tasma/protocol";
import { waitFor } from "@testing-library/react";
import { expect } from "vitest";
import { daemonKeys } from "../src/api/queries";
import { refusalReply, successReply, type renderWithRouter } from "./helpers";
import { frame } from "./setup/notice-store";

type Router = Awaited<ReturnType<typeof renderWithRouter>>;

/** The path of a read of a file, as the client asks for it. */
export function filePath(path: string, version?: string, project = "SAGA"): string {
  return buildPath(routes.readProjectFile, { project }, version === undefined ? { path } : { path, version });
}

/** Every read of a file has its answer, and the page shows it. */
export async function fileReadsSettled(router: Router): Promise<void> {
  const { queryClient } = router.options.context;
  await waitFor(() => {
    expect(queryClient.isFetching({ queryKey: [...daemonKeys.all, "project-file"] })).toBe(0);
  });
  await frame();
}

export function fileReply(text: string, version: string): TransportReply {
  return successReply({ changed: true, version, kind: "text", text });
}

export function pictureReply(version: string): TransportReply {
  return successReply({ changed: true, version, kind: "image" });
}

export function unchangedReply(version: string): TransportReply {
  return successReply({ changed: false, version });
}

export function fileRefusal(code: DaemonErrorCode): TransportReply {
  return refusalReply(422, { kind: "daemon", code, message: "refused" });
}
