import { mutationOptions, useMutationState, type QueryClient } from "@tanstack/react-query";
import type { ChatAgent, Client } from "@tasma/protocol";
import { reopenNotice, useNoticeStore } from "../../store/notices";
import { daemonKeys } from "../queries";
import { readsEnded, refusalWords, WriteError, type WriteFailure } from "./notices";

export type DefaultAgentWrite = { agent: ChatAgent; failure: WriteFailure };

export type ContinueAfterLimitWrite = { on: boolean; failure: WriteFailure };

const DEFAULT_AGENT_KEY = [...daemonKeys.all, "config", "default-agent"] as const;

const DEFAULT_AGENT_FAILURE_KEY = "default-agent-failure";

const CONTINUE_AFTER_LIMIT_KEY = [...daemonKeys.all, "config", "continue-after-limit"] as const;

const CONTINUE_AFTER_LIMIT_FAILURE_KEY = "continue-after-limit-failure";

function writeFailed(key: string, error: WriteError, failure: WriteFailure): void {
  reopenNotice({ key, form: "failure", title: failure.title, line: failure.line(error), words: [refusalWords(error)] });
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
      await readsEnded(queryClient, daemonKeys.setup());
    },
    onError: (error, { failure }) => {
      writeFailed(DEFAULT_AGENT_FAILURE_KEY, error, failure);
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

export function continueAfterLimitOptions(queryClient: QueryClient, client: Client) {
  return mutationOptions<void, WriteError, ContinueAfterLimitWrite>({
    mutationKey: CONTINUE_AFTER_LIMIT_KEY,
    mutationFn: async ({ on }) => {
      try {
        await client.updateUserConfig({ continue_after_limit: on });
      } catch (cause) {
        throw new WriteError(cause);
      }
    },
    retry: 0,
    // Ends after the new configuration arrives, so the switch shows the value of the write until then.
    onSuccess: async () => {
      useNoticeStore.getState().closeNotice(CONTINUE_AFTER_LIMIT_FAILURE_KEY);

      await queryClient.invalidateQueries({ queryKey: daemonKeys.config() });
      await readsEnded(queryClient, daemonKeys.config());
    },
    onError: (error, { failure }) => {
      writeFailed(CONTINUE_AFTER_LIMIT_FAILURE_KEY, error, failure);
    },
  });
}

/** The value of the continue_after_limit write that runs. */
export function usePendingContinueAfterLimit(): boolean | undefined {
  return useMutationState({
    filters: { mutationKey: CONTINUE_AFTER_LIMIT_KEY, status: "pending" },
    select: ({ state }) => (state.variables as ContinueAfterLimitWrite).on,
  })[0];
}
