import { useQuery, type QueryClient } from "@tanstack/react-query";
import type { AgentOptions, ChatAgent, Client, SetupStatus } from "@tasma/protocol";
import { agentOptionsQuery, agentSetupQuery } from "../api/queries";

export type ScheduleAgentReads = {
  /** The last answer, also while a new read runs or after it failed. */
  status: SetupStatus | undefined;
  /** `failed` and `checking` are only for a read with no earlier answer. */
  check: "checking" | "answered" | "failed";
  /** The last list that a read gave. With no agent, it can be the list of any agent. */
  lists: AgentOptions | undefined;
  /** A read of the list of the agent ended, with an answer or a failure. */
  listsRead: boolean;
};

/** What the schedule dialog reads about the agents, for the selected agent or `null` for the default one. */
export function useScheduleAgentReads(
  queryClient: QueryClient,
  client: Client,
  agent: ChatAgent | null,
): ScheduleAgentReads {
  const setup = useQuery(agentSetupQuery(client), queryClient);
  // "claude" only fills the key: no read runs without an agent.
  const options = useQuery({ ...agentOptionsQuery(client, agent ?? "claude"), enabled: agent !== null }, queryClient);
  const unanswered = setup.isError ? "failed" : "checking";

  return {
    status: setup.data?.data,
    check: setup.data === undefined ? unanswered : "answered",
    lists: options.data?.data,
    listsRead: agent !== null && options.isFetched,
  };
}
