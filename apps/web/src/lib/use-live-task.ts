import { useQuery } from "@tanstack/react-query";
import type { Client, Frontmatter, Workflow } from "@tasma/protocol";
import { usePendingTaskWrites, type PendingTaskWrites } from "../api/mutations";
import { workflowQuery } from "../api/queries";
import { applyPendingFrontmatter } from "./task-properties";

export type LiveTask = {
  /** The frontmatter with the pending writes of this task laid over it. */
  frontmatter: Frontmatter;
  /** The pending writes of the project. */
  writes: PendingTaskWrites["writes"];
  /**
   * The workflow that `frontmatter` names. `null` for a workflow that does not
   * read, `undefined` while the read is in flight.
   */
  workflow: Workflow | null | undefined;
};

/** @param frontmatter The frontmatter of the last read that landed. */
export function useLiveTask(client: Client, tag: string, frontmatter: Frontmatter): LiveTask {
  const { writes } = usePendingTaskWrites([tag]);
  const live = applyPendingFrontmatter(frontmatter, writes);
  // Not under Suspense: a read or a pick can bring a workflow name the loader
  // did not read, and a new key would suspend the page until its read lands.
  const { data: read } = useQuery({
    ...workflowQuery(client, live.workflow ?? ""),
    enabled: live.workflow !== undefined,
  });

  return { frontmatter: live, writes, workflow: read === null ? null : read?.data };
}
