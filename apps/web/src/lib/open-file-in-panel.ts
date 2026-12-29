import type { QueryClient } from "@tanstack/react-query";
import type { Client } from "@tasma/protocol";
import { projectFileQuery, type ChatPlace } from "../api/queries";
import { reopenNotice } from "../store/notices";
import { openFileLink, openPageOfClick } from "./file-link";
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
 * Reads the file, then gives the target of its tab in a side panel to `open`.
 * A file that a tab cannot show opens in the editor. After each other failure,
 * the tab shows the state. It never rejects.
 */
export async function openCheckedFile(
  { client, queryClient }: Clients,
  target: FileTarget,
  open: (target: FileTarget) => void,
): Promise<void> {
  const path = withoutParentSegments(target.path);
  const { failure } = await queryClient.query(projectFileQuery(client, target.tag, path));

  if (failure === "file-not-text" || failure === "file-too-large") {
    await openFileLink(path, target.line, reopenNotice);
  } else {
    open({ ...target, path });
  }
}

/**
 * A click on a file link: `openPageOfClick` with the path that a tab would show, and then `openCheckedFile`. It never
 * rejects.
 */
export async function openClickedFile(
  clients: Clients,
  target: FileTarget,
  open: (target: FileTarget) => void,
): Promise<void> {
  if (!await openPageOfClick(withoutParentSegments(target.path), target.line)) {
    await openCheckedFile(clients, target, open);
  }
}

/** Opens the file in the side panel of the main chat, after the check of `openCheckedFile`. */
export function openFileInPanel(clients: Clients, main: ChatPlace, target: FileTarget): Promise<void> {
  return openCheckedFile(clients, target, (checked) => {
    openInSidePanel(main, checked);
  });
}
