import type { SetupStatus } from "@tasma/protocol";
import { act, waitFor, within } from "@testing-library/react";
import { expect } from "vitest";
import { agentSetupQuery } from "../src/api/queries";
import { agentEntry, FULL_SKIPPED, readsOf, setupStatus, type renderWithRouter } from "./helpers";
import { frame } from "./setup/notice-store";
import type { TaskChatsStub } from "./task-chats-daemon";

type Router = Awaited<ReturnType<typeof renderWithRouter>>;

/** The feed's first read invalidates every query, so the agent list can be read twice. */
export async function agentListSettled(router: Router, daemon: TaskChatsStub): Promise<void> {
  const { client, queryClient } = router.options.context;
  await waitFor(() => {
    expect(readsOf(daemon, FULL_SKIPPED)).toBeGreaterThan(0);
    expect(queryClient.isFetching({ queryKey: agentSetupQuery(client).queryKey })).toBe(0);
  });
}

/** Claude and Codex ready, Claude the default agent. */
export const READY = setupStatus({ agents: [agentEntry("claude"), agentEntry("codex")], defaultAgent: "claude" });

/** Claude ready, Codex installed and logged out. */
export const CODEX_LOGGED_OUT = setupStatus({
  agents: [agentEntry("claude"), agentEntry("codex", { loggedIn: "fail" })],
  defaultAgent: "claude",
});

/** The agent list gets a new answer, as after a read. */
export async function newAnswer(router: Router, answer: SetupStatus): Promise<void> {
  const { client, queryClient } = router.options.context;
  act(() => {
    queryClient.setQueryData(agentSetupQuery(client).queryKey, { data: answer, diagnostics: [] });
  });
  await frame();
}

/** The accessible names of the items of a menu. */
export function itemNames(menu: HTMLElement): string[] {
  return within(menu).getAllByRole("menuitem").map((item) => item.getAttribute("aria-label")!);
}
