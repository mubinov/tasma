import { useQuery, type QueryClient, type QueryState } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import {
  isAgentReady,
  type AgentSetup,
  type ChatAgent,
  type Client,
  type SetupStatus,
  type Success,
  type WorkflowStep,
} from "@tasma/protocol";
import { useEffect, useEffectEvent, useState } from "react";
import { agentSetupQuery } from "../api/queries";
import { newestSetup } from "./setup-steps";
import { useMinute } from "./use-minute";

export type StartAgents = {
  /** The ready agents in the order of the setup status when two or more are ready; else empty. */
  choices: readonly ChatAgent[];
  /** The agent that the main Start action uses and why, or undefined: then no item is marked. */
  main: { agent: ChatAgent; from: "step" | "default" } | undefined;
};

export type StartAgentsInput = {
  /** The current step as its workflow states it, or undefined. */
  workflowStep: Pick<WorkflowStep, "agent" | "agent_required"> | undefined;
  /** Reads at first need and runs the login check. Else the hook reads the cache only. */
  enabled: boolean;
};

const NONE: StartAgents = { choices: [], main: undefined };

/** The login check reads only when the last read is older than this. */
const LOGIN_CHECK_MS = 60_000;

export const START_AGENT_MARKS: Record<NonNullable<StartAgents["main"]>["from"], string> = {
  step: "step agent",
  default: "default",
};

function oneAgentOffered(queryClient: QueryClient): boolean {
  return newestSetup(queryClient)?.agents.length === 1;
}

function atLimit(entry: AgentSetup | undefined, now: number): boolean {
  const limit = entry?.limit;

  return limit !== undefined && (limit.resetsAt === undefined || Date.parse(limit.resetsAt) > now);
}

/** The mark follows the agent choice of the daemon for a start with no agent. */
function startAgentsOf(
  status: SetupStatus | undefined,
  workflowStep: StartAgentsInput["workflowStep"],
  now: number,
): StartAgents {
  const choices = status?.agents.filter(isAgentReady).map(({ agent }) => agent) ?? [];

  if (status === undefined || choices.length < 2) {
    return NONE;
  }
  const stepAgent = choices.find((agent) => agent === workflowStep?.agent);
  const stepAtLimit = atLimit(status.agents.find(({ agent }) => agent === workflowStep?.agent), now);
  if (stepAgent !== undefined && !stepAtLimit) {
    return { choices, main: { agent: stepAgent, from: "step" } };
  }
  // The main Start fails, or the daemon refuses it.
  if (workflowStep?.agent !== undefined && workflowStep.agent_required === true) {
    return { choices, main: undefined };
  }
  const { defaultAgent } = status;
  // The fallback to the default agent is the agent at its limit, so the main Start fails.
  if (stepAtLimit && defaultAgent === workflowStep?.agent) {
    return { choices, main: undefined };
  }

  return { choices, main: defaultAgent === undefined ? undefined : { agent: defaultAgent, from: "default" } };
}

/** An agent is installed but not logged in, and the last read, with an answer or a failure, is older than the limit. */
function loginCheckDue(state: QueryState<Success<SetupStatus>> | undefined, now: number): boolean {
  if (state?.data === undefined) {
    return false;
  }
  const waits = state.data.data.agents.some((entry) => entry.installed === "pass" && !isAgentReady(entry));

  return waits && now - Math.max(state.dataUpdatedAt, state.errorUpdatedAt) > LOGIN_CHECK_MS;
}

/**
 * The entry of `agentSetupQuery`. While `enabled`, a mount reads only when the
 * entry has no answer or was invalidated, and the login check reads at the
 * mount and at each focus of the window. With one agent offered, nothing reads.
 */
function useAgentSetup(enabled: boolean): SetupStatus | undefined {
  const { client, queryClient } = useRouter().options.context;
  const [one] = useState(() => oneAgentOffered(queryClient));
  const reads = enabled && !one;
  const options = agentSetupQuery(client);
  const { data, refetch } = useQuery({ ...options, staleTime: Infinity, enabled: reads }, queryClient);

  const checkLogin = useEffectEvent(() => {
    if (loginCheckDue(queryClient.getQueryState(options.queryKey), Date.now())) {
      void refetch({ cancelRefetch: false });
    }
  });

  // The library itself reacts only to `visibilitychange`, and a switch to
  // another app usually leaves the window visible.
  useEffect(() => {
    if (!reads) {
      return undefined;
    }
    function onFocus(): void {
      checkLogin();
    }

    checkLogin();
    window.addEventListener("focus", onFocus);
    return () => {
      window.removeEventListener("focus", onFocus);
    };
  }, [reads]);

  return data?.data;
}

/** The agents that a start of the step can pick, and the agent of the main Start action. */
export function useStartAgents({ workflowStep, enabled }: StartAgentsInput): StartAgents {
  return startAgentsOf(useAgentSetup(enabled), workflowStep, useMinute());
}

/** The reads of `useStartAgents` with `enabled`, for a screen whose menus read the cache only. */
export function useStartAgentReads(): void {
  useAgentSetup(true);
}

/**
 * Reads the agent list again at once after a start or a restart from the app,
 * also with no enabled observer. A failed read changes nothing.
 */
export function readStartAgentsAgain(queryClient: QueryClient, client: Client): void {
  const options = agentSetupQuery(client);

  if (queryClient.getQueryState(options.queryKey) === undefined || oneAgentOffered(queryClient)) {
    return;
  }
  void queryClient.query({ ...options, staleTime: 0 }).catch(() => undefined);
}
