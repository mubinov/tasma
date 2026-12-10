import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import type { TaskEntry } from "@tasma/protocol";
import { filesQuery, tasksQuery } from "../api/queries";

/** What the `@` menu takes from its host. */
export type MentionInput = {
  /** The tasks of the project of the chat, or none with no list. */
  tasks: readonly TaskEntry[];
  /** The paths of the Files group, or none when the group does not show. */
  files: readonly string[];
  /** The Files group shows: the list is there, and in an open chat it is of the folder of the chat. */
  filesShown: boolean;
  /** The tasks have a list or the Files group shows. False turns the trigger off. */
  available: boolean;
  /** Reads the files again. A read that runs goes on. */
  onOpen: () => void;
};

const NO_TASK_ENTRIES: readonly TaskEntry[] = [];

const NO_FILES: readonly string[] = [];

/**
 * The lists of the `@` menu: the tasks and the files of the project. With no project, no read runs. `folder` is the
 * folder that the agent of an open chat works in: a project that moved since lists the files of another folder.
 */
export function useMentionInput(tag: string | null, folder?: string): MentionInput {
  const { client, queryClient } = useRouter().options.context;
  // An empty tag only fills the key.
  const { data: tasksReply } = useQuery({ ...tasksQuery(client, tag ?? ""), enabled: tag !== null }, queryClient);
  const { data: filesReply, refetch } = useQuery(
    { ...filesQuery(client, tag ?? ""), enabled: tag !== null },
    queryClient,
  );
  // Not `isSuccess`: a read that fails again keeps the data of the last one.
  const filesShown = filesReply !== undefined && (folder === undefined || filesReply.data.folder === folder);

  return {
    tasks: tasksReply?.data.entries ?? NO_TASK_ENTRIES,
    files: filesShown ? filesReply.data.files : NO_FILES,
    filesShown,
    available: tasksReply !== undefined || filesShown,
    onOpen: () => {
      void refetch({ cancelRefetch: false });
    },
  };
}
