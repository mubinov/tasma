import { queryOptions } from "@tanstack/react-query";
import { buildPath, routes, type ChatFile } from "@tasma/protocol";
import { DAEMON_PATH_PREFIX } from "./paths";
import { daemonKeys, type ChatPlace } from "./queries";

/**
 * The route of a stored file of a chat, or `undefined` for a name that no path
 * segment can carry: the chat log is a file on disk, and its names are not
 * checked.
 */
export function attachmentPath({ tag, task, chat }: ChatPlace, { id, name }: ChatFile): string | undefined {
  try {
    return DAEMON_PATH_PREFIX + (task === undefined
      ? buildPath(routes.readProjectChatAttachment, { project: tag, chat, attachment: id, name })
      : buildPath(routes.readChatAttachment, { project: tag, id: task, chat, attachment: id, name }));
  } catch {
    return undefined;
  }
}

/** The stored file is there: `true` for 200, `false` for any other answer or a failed request. */
export function attachmentPresenceQuery(path: string) {
  return queryOptions({
    queryKey: daemonKeys.attachmentPresence(path),
    queryFn: async (): Promise<boolean> => {
      try {
        return (await fetch(path, { method: "HEAD" })).status === 200;
      } catch {
        return false;
      }
    },
    retry: false,
    staleTime: Infinity,
  });
}

/** The text of a stored text file. Any answer other than 200 fails. */
export function attachmentTextQuery(path: string) {
  return queryOptions({
    queryKey: daemonKeys.attachmentText(path),
    queryFn: async (): Promise<string> => {
      const response = await fetch(path);
      if (response.status !== 200) {
        throw new Error(`The stored file answered ${String(response.status)}.`);
      }
      return response.text();
    },
    retry: false,
    staleTime: Infinity,
  });
}
