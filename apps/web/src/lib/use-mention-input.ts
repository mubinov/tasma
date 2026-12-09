import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import type { TaskEntry } from "@tasma/protocol";
import { tasksQuery } from "../api/queries";

/** What the `@` menu takes from its host. */
export type MentionInput = {
  /** The tasks of the project of the chat, or none with no list. */
  tasks: readonly TaskEntry[];
  /** False turns the trigger off: no project, a list that loads, a read that failed with no data. */
  available: boolean;
};

const NO_TASK_ENTRIES: readonly TaskEntry[] = [];

/** The list of the `@` menu: the tasks of the project. With no project, no read runs. */
export function useMentionInput(tag: string | null): MentionInput {
  const { client, queryClient } = useRouter().options.context;
  // An empty tag only fills the key.
  const { data } = useQuery({ ...tasksQuery(client, tag ?? ""), enabled: tag !== null }, queryClient);

  // Not `isSuccess`: a read that fails again keeps the data of the last one.
  return { tasks: data?.data.entries ?? NO_TASK_ENTRIES, available: data !== undefined };
}
