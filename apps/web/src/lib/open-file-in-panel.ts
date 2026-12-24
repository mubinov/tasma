import type { QueryClient } from "@tanstack/react-query";
import type { Client } from "@tasma/protocol";
import { projectFileQuery, type ChatPlace } from "../api/queries";
import { reopenNotice } from "../store/notices";
import { openFileLink } from "./file-link";
import { openInSidePanel } from "./open-in-side-panel";
import type { FileTarget } from "./side-panel-targets";

type Clients = { client: Client; queryClient: QueryClient };

/** The path that the daemon reads: it removes `..` by the text of the path. The editor follows a link first. */
function withoutParentSegments(path: string): string {
  const kept: string[] = [];
  for (const segment of path.split("/").slice(1)) {
    if (segment === "..") {
      kept.pop();
    } else {
      kept.push(segment);
    }
  }
  return `/${kept.join("/")}`;
}

/**
 * Opens the file in the side panel of the main chat. A file that no read of the
 * project can give opens in the editor. It never rejects.
 */
export async function openFileInPanel(
  { client, queryClient }: Clients,
  main: ChatPlace,
  target: FileTarget,
): Promise<void> {
  const path = withoutParentSegments(target.path);
  const { failure } = await queryClient.query(projectFileQuery(client, target.tag, path));

  if (failure === "file-outside-project" || failure === "project-has-no-folder") {
    await openFileLink(target.path, target.line, reopenNotice);
  } else {
    openInSidePanel(main, { ...target, path });
  }
}
