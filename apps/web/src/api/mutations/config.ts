import { mutationOptions, useMutationState, type QueryClient } from "@tanstack/react-query";
import type { ChatAgent, Client } from "@tasma/protocol";
import { reopenNotice, useNoticeStore } from "../../store/notices";
import { daemonKeys } from "../queries";
import { refusalWords, WriteError, type WriteFailure } from "./notices";

export type DefaultAgentWrite = { agent: ChatAgent; failure: WriteFailure };

const DEFAULT_AGENT_KEY = [...daemonKeys.all, "config", "default-agent"] as const;

const DEFAULT_AGENT_FAILURE_KEY = "default-agent-failure";

/**
 * After the write, the daemon publishes two `config` events, and the invalidation of each cancels the setup read that
 * runs and starts a new one. The promise of an invalidation follows one such cancel, not two.
 */
async function setupReadsEnded(queryClient: QueryClient): Promise<void> {
  for (;;) {
    const running = queryClient.getQueryCache().findAll({ queryKey: daemonKeys.setup(), fetchStatus: "fetching" });

    if (running.length === 0) {
      return;
    }
    // A query that fetches has a promise.
    await Promise.allSettled(running.map((query) => query.promise!));
  }
}

export function defaultAgentOptions(queryClient: QueryClient, client: Client) {
  return mutationOptions<void, WriteError, DefaultAgentWrite>({
    mutationKey: DEFAULT_AGENT_KEY,
    mutationFn: async ({ agent }) => {
      try {
        await client.updateUserConfig({ default_agent: agent });
      } catch (cause) {
        throw new WriteError(cause);
      }
    },
    retry: 0,
    // Ends after the new status arrives, so the select shows the agent of the write until then.
    onSuccess: async () => {
      useNoticeStore.getState().closeNotice(DEFAULT_AGENT_FAILURE_KEY);

      await queryClient.invalidateQueries({ queryKey: daemonKeys.setup() });
      await setupReadsEnded(queryClient);
    },
    onError: (error, { failure }) => {
      reopenNotice({
        key: DEFAULT_AGENT_FAILURE_KEY,
        form: "failure",
        title: failure.title,
        line: failure.line(error),
        words: [refusalWords(error)],
      });
    },
  });
}

/** The agent of the default agent write that runs. */
export function usePendingDefaultAgent(): ChatAgent | undefined {
  return useMutationState({
    filters: { mutationKey: DEFAULT_AGENT_KEY, status: "pending" },
    select: ({ state }) => (state.variables as DefaultAgentWrite).agent,
  })[0];
}
