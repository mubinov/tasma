import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, createRootRouteWithContext, createRoute, createRouter, Outlet, RouterProvider } from "@tanstack/react-router";
import type { Chat, ChatEntry, TransportRequest } from "@tasma/protocol";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, vi } from "vitest";
import { daemonKeys } from "../src/api/queries";
import { ChatPanel } from "../src/components/chat-panel";
import type { RouterContext } from "../src/routes";
import { useNoticeStore } from "../src/store/notices";
import { chatPath, chatRecord, eventsPath, stubChatLog, type ChatLogStub } from "./chat-daemon";
import { atSeq, background, chatEntries } from "./chat-fixtures";
import { refusalReply, successReply, testContext } from "./helpers";

type PanelOptions = {
  focusOnMount?: boolean;
  /** True by default. */
  marked?: boolean;
  onClose?: () => void;
  /** The record of chat 2 in the cache before the panel mounts. */
  cached?: Chat;
  /** A host to render in place of the panel of chat 2. */
  host?: ReactNode;
  /** Renders in `StrictMode`, as main.tsx does. */
  strict?: boolean;
};

export async function renderPanel(
  log: ChatLogStub,
  { focusOnMount, marked = true, onClose = () => {}, cached, host, strict = false }: PanelOptions = {},
) {
  const context: RouterContext = { ...testContext(log.transport), client: log.client };
  if (cached !== undefined) {
    cacheRecord(context, cached);
  }
  const rootRoute = createRootRouteWithContext<RouterContext>()({ component: Outlet });
  const panel = host ?? (
    <ChatPanel
      tag="SAGA"
      task="SAGA-3"
      chat={2}
      marked={marked}
      onClose={onClose}
      {...(focusOnMount === undefined ? {} : { focusOnMount })}
    />
  );
  const router = createRouter({
    routeTree: rootRoute.addChildren([createRoute({ getParentRoute: () => rootRoute, path: "/", component: () => panel })]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context,
  });

  await act(async () => {
    await router.load();
  });
  render(
    <QueryClientProvider client={context.queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
    { reactStrictMode: strict },
  );

  return context;
}

export function cacheRecord(context: RouterContext, record: Chat): void {
  context.queryClient.setQueryData(daemonKeys.chat("SAGA", "SAGA-3", record.chat), { data: record, diagnostics: [] });
}

/** A daemon with the record of a chat whose log holds the entries, served at once. */
export function logOf(entries: readonly ChatEntry[], fields: Partial<Chat> = {}): ChatLogStub {
  const log = stubChatLog({ [chatPath()]: successReply(chatRecord({ seq: entries.length, ...fields })) });
  log.serve(0, { cursor: entries.length, entries: [...entries] });
  return log;
}

export function panel(): HTMLElement {
  return screen.getByRole("region", { name: /Chat 2|Claude · build/ });
}

export function heading(): HTMLElement {
  return screen.getByRole("heading", { level: 2 });
}

export function spoken(): string[] {
  return useNoticeStore.getState().announced.map(({ words }) => words);
}

export async function readStarted(log: ChatLogStub, path: string, count = 1): Promise<void> {
  await waitFor(() => {
    expect(log.readsOf(path)).toBe(count);
  });
}

export async function tick(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** The panel with the entries of the log, on a fake clock at the time of the entry `seq`. */
export async function renderAt(entries: readonly ChatEntry[], seq: number): Promise<ChatLogStub> {
  const log = stubChatLog({ [chatPath()]: successReply(chatRecord({ seq: entries.length })) });
  await renderPanel(log);
  await readStarted(log, eventsPath(0));
  vi.useFakeTimers({ now: Date.parse(atSeq(seq)) });
  log.answer(0, { cursor: entries.length, entries: [...entries] });
  await tick(0);
  return log;
}

export const COMPOSER = { name: "Message input" };

export function composer(): HTMLTextAreaElement {
  return screen.getByRole<HTMLTextAreaElement>("textbox", COMPOSER);
}

export async function findComposer(): Promise<HTMLTextAreaElement> {
  return screen.findByRole<HTMLTextAreaElement>("textbox", COMPOSER);
}

export function button(name: string): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name });
}

export const PERMISSION_WAITING = "Waiting for your permission below.";

export const PERMISSION_GROUP = "Claude asks for permission pnpm build";

export async function findPermissionOption(name: string): Promise<HTMLElement> {
  return within(await screen.findByRole("group", { name: PERMISSION_GROUP })).findByRole("button", { name });
}

export function posts(log: ChatLogStub): TransportRequest[] {
  return log.requests.filter(({ method }) => method === "POST");
}

export function notices() {
  return useNoticeStore.getState().notices;
}

/** The heading of the panel and the line under it, which holds the state. */
export function header(): HTMLElement {
  return heading().parentElement!;
}

export const WRITTEN = successReply(chatRecord({ seq: 5 }));

export const MESSAGES_PATH = `${chatPath()}/messages`;

export const PERMISSION_PATH = `${chatPath()}/permissions/r1`;

export function refused(status: number, code: "turn-running" | "already-answered" | "malformed-request") {
  return refusalReply(status, { kind: "daemon", code, message: `refused: ${code}` });
}

/** A log of the entries, served at once, and the write of each route answered with `WRITTEN`. */
export function writableLogOf(entries: readonly ChatEntry[], ...paths: string[]): ChatLogStub {
  const log = logOf(entries);
  for (const path of paths) {
    log.replies[`POST ${path}`] = WRITTEN;
  }
  return log;
}

export function ownTurnStarts(log: ChatLogStub, after: number): void {
  log.answer(after, { cursor: after + 1, entries: chatEntries([background({ ownTurn: true })], after + 1) });
}

export const MODE_TRIGGER = { name: / mode…?$/ };

/** Gives the pending writes and the log reads time to land. */
export async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

export function modeTrigger(): HTMLElement {
  return screen.getByRole("button", MODE_TRIGGER);
}

/** The labels of Stop and Send of the composer, in page order. */
export function composerButtons(): (string | null)[] {
  return screen.queryAllByRole("button", { name: /^(Stop generating|Send message)$/ }).map((one) => one.getAttribute("aria-label"));
}
