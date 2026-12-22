import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type { AcpObject, Chat, ChatEntry, ChatEvent, Diagnostic, TransportRequest } from "@tasma/protocol";
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { appAvailable } from "../../src/api/app";
import { FEED_MAPPINGS, filtersOf } from "../../src/api/feed-events";
import { CHAT_CLIENT } from "../../src/api/mutations";
import { daemonKeys } from "../../src/api/queries";
import { ChatBody, ChatPanel } from "../../src/components/chat-panel";
import { DropGuard } from "../../src/components/drop-guard";
import type { RouterContext } from "../../src/routes";
import { useChatDraftStore } from "../../src/store/chat-drafts";
import { heldFiles, useChatFilesStore } from "../../src/store/chat-files";
import { useNoticeStore } from "../../src/store/notices";
import { useUiStore } from "../../src/store/ui";
import { entry, listing } from "../board-fixtures";
import {
  chatPath,
  chatRecord,
  eventsPath,
  projectChatPath,
  projectChatRecord,
  projectEventsPath,
  stubChatLog,
  type ChatLogStub,
} from "../chat-daemon";
import {
  agentUpdate,
  atSeq,
  background,
  BASH_OPTIONS,
  chatEntries,
  commandsUpdate,
  codexEffortOption,
  CONFIRM_LOG,
  EDIT_LOG,
  effortOption,
  FORM_LOG,
  IMAGE_FILE,
  MODEL_VALUES,
  modelOption,
  modeOption,
  modeUpdate,
  optionsUpdate,
  PERMISSION_LOG,
  permissionRequest,
  permissionResolved,
  QUESTION_LOG,
  questionRequest,
  questionResolved,
  QUESTIONS_LOG,
  REFUSAL_LOG,
  TERMINAL_LOG,
  TEXT_FILE,
  TEXT_LOG,
  textChunk,
  thoughtChunk,
  toolCall,
  toolCallUpdate,
  turnEnd,
  userMessage,
} from "../chat-fixtures";
import {
  ASYNC_QUESTION_REQUEST,
  CODEX_ASYNC_MESSAGE,
  CODEX_ASYNC_QUESTION_LOG,
  CODEX_COMMAND_LOG,
  CODEX_EDIT_LOG,
  CODEX_FOLDER,
  CODEX_PERMISSION_LOG,
  CODEX_QUESTION_LOG,
  CODEX_READ_LOG,
  LOOP_COMMAND,
  PERMISSION_REQUEST,
  QUESTION_REQUEST,
  WRITE_COMMAND,
} from "../codex-fixtures";
import {
  heldBack,
  refusalReply,
  stubFocusVisible,
  stubHitTest,
  stubResizeObservers,
  stubThreadDom,
  successReply,
  taskEvent,
  testContext,
} from "../helpers";
import { bareBorders, KIT_BORDER_SELECTOR } from "../kit/borders";
import { focusedInMenu, focusOn, menuClosed, pressPickerKey } from "../picker-keys";
import { colouredTokens, SHIKI_LOAD } from "../kit/shiki";
import { frame } from "../setup/notice-store";
import { FakeRecognition, installSpeech, removeSpeech } from "../voice-fixtures";
import { attach, BUILD_BASE64, dropFiles, heldNames, pasteFiles, pickFiles, stubObjectUrls, textFile, rowItems, waitingRead } from "../composer-files";

vi.mock(import("../../src/api/app"), () => ({ appAvailable: vi.fn(() => false) }));

beforeEach(() => {
  stubThreadDom();
  useChatDraftStore.setState({ drafts: new Map() });
  vi.mocked(appAvailable).mockReturnValue(false);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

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

async function renderPanel(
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

function cacheRecord(context: RouterContext, record: Chat): void {
  context.queryClient.setQueryData(daemonKeys.chat("SAGA", "SAGA-3", record.chat), { data: record, diagnostics: [] });
}

/** A daemon with the record of a chat whose log holds the entries, served at once. */
function logOf(entries: readonly ChatEntry[], fields: Partial<Chat> = {}): ChatLogStub {
  const log = stubChatLog({ [chatPath()]: successReply(chatRecord({ seq: entries.length, ...fields })) });
  log.serve(0, { cursor: entries.length, entries: [...entries] });
  return log;
}

function panel(): HTMLElement {
  return screen.getByRole("region", { name: /Chat 2|Claude · build/ });
}

/** The status line of the panel, which the kit thread does not hold. */
function statusLine(): HTMLElement {
  return panel().querySelector<HTMLElement>(':scope > [role="status"]')!;
}

function heading(): HTMLElement {
  return screen.getByRole("heading", { level: 2 });
}

function spoken(): string[] {
  return useNoticeStore.getState().announced.map(({ words }) => words);
}

async function readStarted(log: ChatLogStub, path: string, count = 1): Promise<void> {
  await waitFor(() => {
    expect(log.readsOf(path)).toBe(count);
  });
}

async function tick(ms: number): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** The panel with the entries of the log, on a fake clock at the time of the entry `seq`. */
async function renderAt(entries: readonly ChatEntry[], seq: number): Promise<ChatLogStub> {
  const log = stubChatLog({ [chatPath()]: successReply(chatRecord({ seq: entries.length })) });
  await renderPanel(log);
  await readStarted(log, eventsPath(0));
  vi.useFakeTimers({ now: Date.parse(atSeq(seq)) });
  log.answer(0, { cursor: entries.length, entries: [...entries] });
  await tick(0);
  return log;
}

const COMPOSER = { name: "Message input" };

function composer(): HTMLTextAreaElement {
  return screen.getByRole<HTMLTextAreaElement>("textbox", COMPOSER);
}

async function findComposer(): Promise<HTMLTextAreaElement> {
  return screen.findByRole<HTMLTextAreaElement>("textbox", COMPOSER);
}

function button(name: string): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name });
}

const REQUEST_PANEL = { name: /asks (a question|for permission)/ };

/** The request panel above the composer. */
function requestPanel(): HTMLElement {
  return screen.getByRole("region", REQUEST_PANEL);
}

async function findRequestPanel(): Promise<HTMLElement> {
  return screen.findByRole("region", REQUEST_PANEL);
}

const PERMISSION_WAITING = "Waiting for your permission below.";

const QUESTION_WAITING = "Waiting for your answer below.";

const PERMISSION_GROUP = "Claude asks for permission pnpm build";

function permissionGroup(): HTMLElement {
  return screen.getByRole("group", { name: PERMISSION_GROUP });
}

async function findPermissionOption(name: string): Promise<HTMLElement> {
  return within(await screen.findByRole("group", { name: PERMISSION_GROUP })).findByRole("button", { name });
}

/** Whether each option of the open permission request is disabled. */
function optionsDisabled(): boolean[] {
  return within(permissionGroup()).getAllByRole<HTMLButtonElement>("button").map((option) => option.disabled);
}

const FORM_RULE = "Answer each question, then press Send. Dismiss declines the question.";

/** The name of the group of a kit form: its label, then the rule of the form. */
function formGroupName(label: string): string {
  return `${label} ${FORM_RULE}`;
}

const RELEASE_LABEL = "Please answer the following questions.";

const RELEASE_GROUP = formGroupName(RELEASE_LABEL);

const FORM_LABEL = "The deploy server needs two answers.";

const FORM_GROUP = formGroupName(FORM_LABEL);

const REFUSAL_GROUP = formGroupName("Model A declined this request. Retry with Model B?");

function optionNames(group: HTMLElement): (string | null)[] {
  return within(group).getAllByRole("button").map((option) => option.textContent);
}

function posts(log: ChatLogStub): TransportRequest[] {
  return log.requests.filter(({ method }) => method === "POST");
}

function notices() {
  return useNoticeStore.getState().notices;
}

it("shows the agent and the step in the heading, and the number of the chat", async () => {
  await renderPanel(logOf(TEXT_LOG));

  expect(await screen.findByRole("heading", { level: 2, name: "Claude · build" })).toBeTruthy();
  expect(within(panel()).getByText("Chat 2")).toBeTruthy();
});

it.each<[string, readonly ChatEvent[], string]>([
  ["working", [userMessage("Build.")], "Agent works"],
  ["needs-you", [userMessage("Build."), turnEnd()], "Needs you"],
  ["failed", [userMessage("Build."), { kind: "failed", reason: "The agent exited." }], "Failed"],
  ["continued-outside", [userMessage("Build."), { kind: "continued-outside", where: "vscode" }], "Continued in VS Code"],
  ["continued-outside", [userMessage("Build."), { kind: "continued-outside", where: "terminal" }], "Continued in terminal"],
  ["needs-you with a limit", [userMessage("Build."), { kind: "limit" }, turnEnd()], "Limit reached"],
  ["failed with a limit", [userMessage("Build."), { kind: "limit" }, { kind: "failed", reason: "Usage limit reached." }], "Limit reached"],
])("shows the state %s of a log as text", async (_state, events, text) => {
  await renderPanel(logOf(chatEntries(events)));

  expect(await screen.findByText(text)).toBeTruthy();
});

/** The heading of the panel and the line under it, which holds the state. */
function header(): HTMLElement {
  return heading().parentElement!;
}

it("shows a chat that a usage limit stopped with a hidden clock icon and the reset time, and Limit ended a minute after it", async () => {
  vi.stubEnv("TZ", "UTC");
  onTestFinished(() => {
    vi.unstubAllEnvs();
  });
  await renderAt(chatEntries([userMessage("Build."), { kind: "limit", resetsAt: "2026-09-01T10:30:00.000Z" }, turnEnd()]), 3);

  const mark = within(header()).getByText("Limit until 10:30");
  expect(mark.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");

  await tick(29 * 60_000);
  expect(within(header()).getByText("Limit until 10:30")).toBeTruthy();

  await tick(2 * 60_000);
  expect(within(header()).getByText("Limit ended")).toBeTruthy();
});

const QUESTION = questionRequest("r1", { message: "Which one?" });

it("shows no state in the header of a chat that is not marked and not busy", async () => {
  await renderPanel(logOf(chatEntries([userMessage("Build."), turnEnd()])), { marked: false });
  await waitFor(() => {
    expect(screen.getByRole("log")).toBeTruthy();
    expect(statusLine().textContent).toBe("");
  });

  expect(within(header()).queryByText("Needs you")).toBeNull();
});

it.each<[string, readonly ChatEvent[], string]>([
  ["Agent works while a turn runs", [userMessage("Build.")], "Agent works"],
  ["Needs you while the turn waits at a request", [userMessage("Build."), QUESTION], "Needs you"],
])("shows %s in the header of a chat that is not marked", async (_case, events, text) => {
  await renderPanel(logOf(chatEntries(events)), { marked: false });

  expect(await within(header()).findByText(text)).toBeTruthy();
});

it("shows the state of a chat that is not marked when only its busy time changes", async () => {
  const log = stubChatLog({ [chatPath()]: successReply(chatRecord({ seq: 2 })) });
  await renderPanel(log, { marked: false });
  await readStarted(log, eventsPath(0));
  log.answer(0, { cursor: 2, entries: chatEntries([userMessage("Build."), turnEnd()]) });
  await waitFor(() => {
    expect(statusLine().textContent).toBe("");
  });
  expect(within(header()).queryByText("Needs you")).toBeNull();

  log.answer(2, { cursor: 3, entries: chatEntries([QUESTION], 3) });
  expect(await within(header()).findByText("Needs you")).toBeTruthy();

  log.answer(3, { cursor: 4, entries: chatEntries([turnEnd()], 4) });
  await waitFor(() => {
    expect(within(header()).queryByText("Needs you")).toBeNull();
  });
});

describe("the context indicator", () => {
  function usage(used: number, fields: AcpObject = { size: 200_000 }): ChatEvent {
    return agentUpdate({ sessionUpdate: "usage_update", used, ...fields });
  }

  const INDICATOR = { name: /context used$/u };

  function indicator(): HTMLElement | null {
    return within(header()).queryByRole("button", INDICATOR);
  }

  it("shows the indicator after the state mark when the log has a usage_update", async () => {
    await renderPanel(logOf(TEXT_LOG));

    const shown = await within(header()).findByRole("button", { name: "9% context used" });
    expect(shown.textContent).toBe("9% context");
    expect(shown.previousElementSibling?.textContent).toBe("Needs you");
  });

  it.each<[string, readonly ChatEvent[]]>([
    ["before the first usage_update", [userMessage("Build."), turnEnd()]],
    ["for a usage_update with no size", [userMessage("Build."), usage(10, {}), turnEnd()]],
  ])("shows no indicator %s", async (_case, events) => {
    await renderPanel(logOf(chatEntries(events)));
    await waitFor(() => {
      expect(statusLine().textContent).toBe("");
    });

    expect(within(header()).getByText("Needs you")).toBeTruthy();
    expect(indicator()).toBeNull();
  });

  it("shows no indicator while the thread does not show", async () => {
    const entries = chatEntries([userMessage("Build."), usage(18_342), textChunk("Built."), turnEnd()]);
    const log = stubChatLog({ [chatPath()]: successReply(chatRecord({ seq: 4 })) });
    await renderPanel(log);
    await readStarted(log, eventsPath(0));

    log.answer(0, { cursor: 2, entries: entries.slice(0, 2) });
    await readStarted(log, eventsPath(2));
    expect(statusLine().textContent).toBe("Loading the chat");
    expect(indicator()).toBeNull();

    log.answer(2, { cursor: 4, entries: entries.slice(2) });
    expect(await within(header()).findByRole("button", { name: "9% context used" })).toBeTruthy();
  });

  it("changes the number when a new usage_update comes", async () => {
    const log = stubChatLog({ [chatPath()]: successReply(chatRecord({ seq: 2 })) });
    await renderPanel(log);
    await readStarted(log, eventsPath(0));
    log.answer(0, { cursor: 2, entries: chatEntries([userMessage("Build."), usage(18_342)]) });
    expect(await within(header()).findByRole("button", { name: "9% context used" })).toBeTruthy();

    log.answer(2, { cursor: 3, entries: chatEntries([usage(84_000)], 3) });

    expect(await within(header()).findByRole("button", { name: "42% context used" })).toBeTruthy();
    expect(within(header()).getAllByRole("button", INDICATOR)).toHaveLength(1);
  });

  it("shows the indicator also when the header shows no state mark", async () => {
    await renderPanel(logOf(chatEntries([userMessage("Build."), usage(18_342), turnEnd()])), { marked: false });

    expect(await within(header()).findByRole("button", { name: "9% context used" })).toBeTruthy();
    expect(within(header()).queryByText("Needs you")).toBeNull();
  });

  it("moves the focus to the heading when a focused indicator goes away on a reset", async () => {
    const log = stubChatLog({ [chatPath()]: successReply(chatRecord({ seq: 3 })) });
    await renderPanel(log);
    await readStarted(log, eventsPath(0));
    log.answer(0, { cursor: 3, entries: chatEntries([userMessage("Build."), usage(18_342), turnEnd()]) });
    const shown = await within(header()).findByRole("button", { name: "9% context used" });
    act(() => {
      shown.focus();
    });
    await readStarted(log, eventsPath(3));
    log.replies[chatPath()] = successReply(chatRecord({ seq: 1 }));

    log.answer(3, { reset: true, cursor: 0 });

    await waitFor(() => {
      expect(indicator()).toBeNull();
    });
    expect(document.activeElement).toBe(heading());
  });
});

it("writes seen from the composer of a chat with no mode picker when its end stays in view", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue({ bottom: 700 } as DOMRect);
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => 600 });
  onTestFinished(() => {
    Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
  });
  const log = logOf(TEXT_LOG);
  const seenPath = `${chatPath()}/seen`;
  log.replies[`POST ${seenPath}`] = successReply(chatRecord({ seq: TEXT_LOG.length, seen: TEXT_LOG.length }));
  await renderPanel(log);
  expect(await screen.findByText("Rename the parser module.")).toBeTruthy();
  expect(screen.queryByRole("button", MODE_TRIGGER)).toBeNull();

  await waitFor(() => {
    const sent = log.requests.filter(({ path }) => path === seenPath).map(({ body }) => body);
    expect(sent).toEqual([{ seq: TEXT_LOG.length, client: CHAT_CLIENT }]);
  }, { timeout: 3_000 });
});

it("shows Loading the chat until the log reaches the seq of the record, and the transcript only then", async () => {
  const log = stubChatLog({ [chatPath()]: successReply(chatRecord({ seq: 5 })) });
  await renderPanel(log);
  await readStarted(log, eventsPath(0));
  expect(statusLine().textContent).toBe("Loading the chat");

  log.answer(0, { cursor: 3, entries: TEXT_LOG.slice(0, 3) });
  await readStarted(log, eventsPath(3));

  expect(statusLine().textContent).toBe("Loading the chat");
  expect(screen.queryByRole("log")).toBeNull();
  expect(screen.queryByText("Needs you")).toBeNull();

  log.answer(3, { cursor: 5, entries: TEXT_LOG.slice(3, 5) });

  expect(await screen.findByRole("log")).toBeTruthy();
  await waitFor(() => {
    expect(statusLine().textContent).toBe("");
  });
});

/** One state of the DOM. `line` is the first `role="status"` of the page: the status line of the host. */
type DomState = {
  hasComposer: boolean;
  messages: number;
  empty: boolean;
  line: string;
  needsYou: boolean;
  reading: boolean;
};

function readDom(log: ChatLogStub): DomState {
  return {
    hasComposer: screen.queryByRole("textbox", COMPOSER) !== null,
    messages: document.querySelectorAll("[data-message-id]").length,
    empty: screen.queryByText("This chat has no messages yet.") !== null,
    line: document.querySelector('[role="status"]')?.textContent ?? "",
    needsYou: screen.queryByText("Needs you") !== null,
    reading: log.readsOf(eventsPath(0)) > 0,
  };
}

const BODY_HOST = <ChatBody tag="SAGA" task="SAGA-3" chat={2} headingRef={{ current: null }} />;

/**
 * Renders the panel, or the host, of a chat with `TEXT_LOG`, served in one or
 * two reads, and gives each state of the DOM until the thread shows, one for
 * each batch of mutations.
 */
async function watchOpen(host: ReactNode | undefined, reads: 1 | 2): Promise<{ states: DomState[]; end: DomState }> {
  const log = stubChatLog({ [chatPath()]: successReply(chatRecord({ seq: TEXT_LOG.length })) });
  const states: DomState[] = [];
  const observer = new MutationObserver(() => {
    states.push(readDom(log));
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
  onTestFinished(() => {
    observer.disconnect();
  });
  if (reads === 1) {
    log.serve(0, { cursor: TEXT_LOG.length, entries: [...TEXT_LOG] });
  }

  await renderPanel(log, host === undefined ? {} : { host });
  if (reads === 2) {
    await readStarted(log, eventsPath(0));
    log.answer(0, { cursor: 3, entries: TEXT_LOG.slice(0, 3) });
    await readStarted(log, eventsPath(3));
    log.answer(3, { cursor: TEXT_LOG.length, entries: TEXT_LOG.slice(3) });
  }
  await waitFor(() => {
    expect(readDom(log)).toMatchObject({ hasComposer: true, line: "" });
  });
  await settle();

  return { states, end: readDom(log) };
}

const HOSTS_AND_READS: [string, 1 | 2, ReactNode | undefined][] = [
  ["the chat panel", 1, undefined],
  ["the chat panel", 2, undefined],
  ["a host of the chat body", 1, BODY_HOST],
  ["a host of the chat body", 2, BODY_HOST],
];

it.each(HOSTS_AND_READS)("adds the message field of %s only with the messages, for a log in %i read(s)", async (_host, reads, host) => {
  const { states, end } = await watchOpen(host, reads);

  expect(states.filter(({ hasComposer, messages }) => hasComposer && messages === 0)).toEqual([]);
  expect(states.filter(({ empty }) => empty)).toEqual([]);
  expect(end).toMatchObject({ hasComposer: true, messages: 2, empty: false });
});

it.each(HOSTS_AND_READS)("shows Loading the chat in %s until the thread shows, for a log in %i read(s)", async (_host, reads, host) => {
  const { states, end } = await watchOpen(host, reads);

  expect(states.filter(({ hasComposer, line }) => hasComposer && line !== "")).toEqual([]);
  expect(states.filter(({ hasComposer, line, reading }) => reading && !hasComposer && line !== "Loading the chat")).toEqual([]);
  expect(states.filter(({ hasComposer, needsYou }) => !hasComposer && needsYou)).toEqual([]);
  expect(end).toMatchObject({ hasComposer: true, line: "", needsYou: host === undefined });
});

it("shows the user text, the agent text and the plan", async () => {
  await renderPanel(logOf(TEXT_LOG));

  expect(await screen.findByText("Rename the parser module.")).toBeTruthy();
  expect(screen.getByText("I renamed the module.")).toBeTruthy();
  expect(screen.getByText("Plan")).toBeTruthy();
  expect(screen.getByText("Rename the module")).toBeTruthy();
  expect(screen.getByText("Update the imports")).toBeTruthy();
});

it("shows a line break between the two lines of a user message", async () => {
  await renderPanel(logOf(chatEntries([userMessage("Rename the module.\nUpdate the imports."), turnEnd()])));

  const paragraph = (await screen.findByText(/^Rename the module\./)).closest("p")!;
  expect(paragraph.closest('[data-role="user"]')).not.toBeNull();
  expect([...paragraph.childNodes].map((node) => (node instanceof Text ? node.data : node.nodeName))).toEqual([
    "Rename the module.",
    "BR",
    "Update the imports.",
  ]);
});

it("shows a diff in its tool group, with the path in the chat folder and the changed lines", async () => {
  const user = userEvent.setup();
  await renderPanel(logOf(EDIT_LOG));

  await user.click(await screen.findByRole("button", { name: "2 tool calls" }));

  expect(screen.getByRole("button", { name: "Used tool: Edit src/parser.ts" })).toBeTruthy();
  expect(screen.getByText("src/parser.ts")).toBeTruthy();
  expect(screen.getByText("export function parse(input: string) {").previousElementSibling?.textContent).toBe("−");
  expect(screen.getByText("export function parseAll(input: string) {").previousElementSibling?.textContent).toBe("+");
  expect(screen.getByRole("button", { name: "Used tool: Write src/lexer.ts" })).toBeTruthy();
  expect(screen.getByText("src/lexer.ts")).toBeTruthy();
});

it("shows a terminal in its tool group, with the command, the output and the exit code", async () => {
  const user = userEvent.setup();
  await renderPanel(logOf(TERMINAL_LOG));

  await user.click(await screen.findByRole("button", { name: "1 tool call" }));

  expect(screen.getByRole("button", { name: "Used tool: pnpm test" })).toBeTruthy();
  const terminal = document.querySelector<HTMLElement>('[data-slot="terminal-block"]')!;
  expect(within(terminal).getByText("pnpm test")).toBeTruthy();
  expect(within(terminal).getByText("12 passed")).toBeTruthy();
  expect(within(terminal).getByText("exit 0")).toBeTruthy();
});

it("shows any other tool with the kit fallback, and the answer of its question under it", async () => {
  const user = userEvent.setup();
  await renderPanel(logOf(QUESTION_LOG));

  await user.click(await screen.findByRole("button", { name: "1 tool call" }));

  expect(screen.getByRole("button", { name: "Used tool: Which name should the module take?" })).toBeTruthy();
  expect(screen.getByText("Answered: lexer.")).toBeTruthy();
});

const ENDED_TOOLS_LOG = chatEntries([
  userMessage("Check the code."),
  toolCall({ toolCallId: "t1", title: "Read src/a.ts", kind: "read", status: "failed" }),
  toolCall({
    toolCallId: "t2",
    title: "pnpm lint",
    kind: "execute",
    status: "pending",
    content: [{ type: "terminal", terminalId: "t2" }],
  }),
  toolCallUpdate({ toolCallId: "t2", _meta: { terminal_output: { terminal_id: "t2", data: "lint error\n" } } }),
  toolCallUpdate({ toolCallId: "t2", status: "failed" }),
  toolCall({ toolCallId: "t3", title: "Fetch the page", kind: "fetch", status: "in_progress" }),
  toolCall({
    toolCallId: "t4",
    title: "pnpm dev",
    kind: "execute",
    status: "in_progress",
    content: [{ type: "terminal", terminalId: "t4" }],
  }),
  toolCallUpdate({ toolCallId: "t4", _meta: { terminal_exit: { terminal_id: "t4", exit_code: 130, signal: null } } }),
  turnEnd("cancelled"),
]);

it("does not show a failed or a stopped tool as done", async () => {
  const user = userEvent.setup();
  await renderPanel(logOf(ENDED_TOOLS_LOG));

  await user.click(await screen.findByRole("button", { name: "4 tool calls" }));

  expect(screen.getByRole("button", { name: "Failed tool: Read src/a.ts" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Failed tool: pnpm lint" })).toBeTruthy();
  expect(screen.getByText("lint error")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Cancelled tool: Fetch the page" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Cancelled tool: pnpm dev" })).toBeTruthy();
  const terminals = document.querySelectorAll<HTMLElement>('[data-slot="terminal-block"]');
  expect(terminals).toHaveLength(1);
  expect(terminals[0]!.dataset.state).toBe("failed");
  expect(within(terminals[0]!).getByText("exit 130")).toBeTruthy();
  expect(screen.queryByText("exit 0")).toBeNull();
  expect(screen.getByText("The turn was cancelled.")).toBeTruthy();
});

const NO_OUTPUT_LOG = chatEntries([
  userMessage("Look around."),
  toolCall({ toolCallId: "t1", title: "List files", kind: "search", status: "completed", rawOutput: { exit_code: 0 } }),
  toolCall({ toolCallId: "t2", title: "Fetch the page", kind: "fetch", status: "in_progress" }),
  toolCall({ toolCallId: "t3", title: "pnpm lint", kind: "execute", status: "pending", content: [{ type: "terminal", terminalId: "t3" }] }),
  toolCallUpdate({ toolCallId: "t3", status: "failed" }),
  toolCall({ toolCallId: "t4", title: "Format", kind: "edit", status: "completed", rawInput: { path: "a.ts" }, rawOutput: { exit_code: 0 } }),
  turnEnd("cancelled"),
]);

it("shows No output. for an ended tool whose body shows nothing, and no empty result box", async () => {
  const user = userEvent.setup();
  await renderPanel(logOf(NO_OUTPUT_LOG));

  await user.click(await screen.findByRole("button", { name: "4 tool calls" }));
  for (const name of ["Used tool: List files", "Cancelled tool: Fetch the page", "Used tool: Format"]) {
    await user.click(screen.getByRole("button", { name }));
  }

  expect(screen.getAllByText("No output.")).toHaveLength(3);
  expect(screen.getByText(/"path": "a\.ts"/)).toBeTruthy();
  expect(screen.queryByText("Result:")).toBeNull();
});

it("does not show No output. for a tool that runs", async () => {
  const user = userEvent.setup();
  await renderPanel(logOf(chatEntries([
    userMessage("Read the docs."),
    toolCall({ toolCallId: "t1", title: "Read the docs", kind: "read", status: "in_progress" }),
  ])));

  await user.click(await screen.findByRole("button", { name: "1 tool call" }));
  const trigger = screen.getByRole("button", { name: "Running tool: Read the docs" });
  await user.click(trigger);

  expect(trigger.getAttribute("aria-expanded")).toBe("true");
  expect(screen.queryByText("No output.")).toBeNull();
});

it("opens the tool group of a new permission request, announces it, and shows one button for each option", async () => {
  const log = stubChatLog({ [chatPath()]: successReply(chatRecord({ seq: 5 })) });
  const start = chatEntries([
    ...PERMISSION_LOG.slice(0, 4).map(({ event }) => event),
    toolCall({ toolCallId: "t9", title: "Read the docs", kind: "read", status: "in_progress" }),
  ]);
  await renderPanel(log);
  await readStarted(log, eventsPath(0));
  log.answer(0, { cursor: 5, entries: start });
  expect(await screen.findByText("Agent works")).toBeTruthy();
  expect(screen.queryByText(PERMISSION_WAITING)).toBeNull();
  expect(screen.queryByRole("region", REQUEST_PANEL)).toBeNull();

  log.answer(5, { cursor: 6, entries: chatEntries([PERMISSION_LOG[4]!.event], 6) });

  expect(await screen.findByText(PERMISSION_WAITING)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Waiting on tool: pnpm build" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Running tool: Read the docs" })).toBeTruthy();
  expect(within(requestPanel()).getByText("pnpm build", { selector: "p" }).className).toContain("font-mono");
  expect(optionNames(permissionGroup())).toEqual(BASH_OPTIONS.map(({ name }) => name as string));
  expect(screen.queryByText(/^Options: /)).toBeNull();
  expect(screen.getByText("Needs you")).toBeTruthy();
  await frame();
  expect(spoken()).toEqual(["Claude asks for permission: pnpm build"]);
});

it("does not announce a request that is open when the panel opens, and shows it in the request panel", async () => {
  await renderPanel(logOf(PERMISSION_LOG.slice(0, 5)));

  expect(await screen.findByText(PERMISSION_WAITING)).toBeTruthy();
  expect(within(requestPanel()).getByRole("group", { name: PERMISSION_GROUP })).toBeTruthy();
  await frame();
  expect(spoken()).toEqual([]);
});

it("shows a failed chat as Failed, with the whole reason", async () => {
  const reason = `The agent exited: ${"x".repeat(200)}`;
  await renderPanel(logOf(chatEntries([userMessage("Build."), { kind: "failed", reason }])));

  expect(await screen.findByText("Failed")).toBeTruthy();
  expect(await screen.findByText(`The chat failed: ${reason}`)).toBeTruthy();
});

const REQUESTS_LOG = chatEntries([
  userMessage("Do the work."),
  permissionRequest("p1", { toolCallId: "t1", title: "Chosen", kind: "execute" }, [
    { optionId: "allow", name: "Allow", kind: "allow_once" },
  ]),
  permissionResolved("p1", { outcome: "selected", optionId: "allow" }),
  permissionRequest("p2", { toolCallId: "t2", title: "Chosen by id", kind: "execute" }, []),
  permissionResolved("p2", { outcome: "selected", optionId: "allow-always" }),
  permissionRequest("p3", { toolCallId: "t3", title: "Chosen with no option", kind: "execute" }, []),
  permissionResolved("p3", { outcome: "selected" }),
  permissionRequest("p4", { toolCallId: "t4", title: "Cancelled", kind: "execute" }, []),
  permissionResolved("p4", { outcome: "cancelled" }),
  permissionRequest("p5", { toolCallId: "t5", title: "Ended", kind: "execute" }, []),
  toolCall({ toolCallId: "t6", title: "Asked", kind: "other" }),
  questionRequest("q1", { toolCallId: "t6", message: "Declined question", requestedSchema: {} }),
  questionResolved("q1", { action: "decline" }),
  toolCall({ toolCallId: "t7", title: "Asked", kind: "other" }),
  questionRequest("q2", { toolCallId: "t7", message: "Cancelled question", requestedSchema: {} }),
  questionResolved("q2", { action: "cancel" }),
  toolCall({ toolCallId: "t8", title: "Asked", kind: "other" }),
  questionRequest("q3", { toolCallId: "t8", message: "Ended question", requestedSchema: {} }),
  turnEnd(),
]);

it("shows each request that ended as text", async () => {
  const user = userEvent.setup();
  await renderPanel(logOf(REQUESTS_LOG));

  await user.click(await screen.findByRole("button", { name: "8 tool calls" }));

  expect(screen.getByText("Answered: Allow.")).toBeTruthy();
  expect(screen.getByText("Answered: allow-always.")).toBeTruthy();
  expect(screen.getByText("Answered.")).toBeTruthy();
  expect(screen.getByText("The request was cancelled.")).toBeTruthy();
  expect(screen.getByText("The request ended with no answer.")).toBeTruthy();
  expect(screen.getByText("Declined.")).toBeTruthy();
  expect(screen.getByText("The question was cancelled.")).toBeTruthy();
  expect(screen.getByText("The question ended with no answer.")).toBeTruthy();
});

it("shows an open question in the kit form of the request panel, with its fields, their choices and the free text", async () => {
  await renderPanel(logOf(QUESTIONS_LOG.slice(0, 4)));

  expect(await screen.findByText(QUESTION_WAITING)).toBeTruthy();
  const panel = requestPanel();
  expect(within(panel).getByText("Please answer the following questions.")).toBeTruthy();
  const version = within(panel).getByRole("group", { name: "Which version should the release take?" });
  expect(within(version).getByText("Version")).toBeTruthy();
  expect(within(version).getByRole("button", { name: /^2\.0\.0/ }).getAttribute("aria-pressed")).toBe("false");
  expect(within(version).getByRole("textbox", { name: "Which version should the release take?" })).toBeTruthy();
  const checks = within(panel).getByRole("group", { name: "Which checks should run first?" });
  expect(within(checks).getByText("Checks")).toBeTruthy();
  expect(within(checks).getByRole("button", { name: /^lint/ })).toBeTruthy();
  expect(button("Send").disabled).toBe(true);
  expect(button("Dismiss").disabled).toBe(false);
});

it("shows a question with no tool in the transcript, by the description of a field with no title", async () => {
  const log = logOf(chatEntries([
    userMessage("Pick a colour."),
    questionRequest("q1", {
      message: "Which colour?",
      requestedSchema: {
        type: "object",
        properties: { colour: { type: "string", description: "The colour of the badge.", enum: ["red", "blue"] } },
      },
    }),
  ]));
  await renderPanel(log);

  const group = await screen.findByRole("group", { name: formGroupName("Which colour?") });
  const field = within(group).getByRole("group", { name: "The colour of the badge." });
  expect(optionNames(field)).toEqual(["red", "blue"]);
  expect(requestPanel().contains(group)).toBe(true);
  expect(within(screen.getByRole("log")).getByText(QUESTION_WAITING)).toBeTruthy();
  expect(within(screen.getByRole("log")).getByText("Which colour?")).toBeTruthy();
});

it("shows the answer of a question with no tool", async () => {
  await renderPanel(logOf(REFUSAL_LOG));

  expect(await screen.findByText("Answered: retry_fallback.")).toBeTruthy();
});

it("shows a chat with no messages as empty", async () => {
  await renderPanel(logOf([]));

  expect(await screen.findByText("This chat has no messages yet.")).toBeTruthy();
  await waitFor(() => {
    expect(statusLine().textContent).toBe("");
  });
});

it("says that the log cannot be read after two failed reads, before and after it is ready, until a read succeeds", async () => {
  const log = stubChatLog({ [chatPath()]: successReply(chatRecord({ seq: 3 })) });
  await renderPanel(log);
  await readStarted(log, eventsPath(0));
  vi.useFakeTimers();

  log.refuse(0);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(statusLine().textContent).toBe("Loading the chat");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000);
  });
  expect(statusLine().textContent).toBe("The chat cannot be read now. Tasma tries again.");

  log.serve(0, { cursor: 3, entries: TEXT_LOG.slice(0, 3) });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000);
  });
  expect(statusLine().textContent).toBe("");

  log.refuse(3);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000);
  });
  expect(statusLine().textContent).toBe("The chat cannot be read now. Tasma tries again.");
  expect(screen.getByText("Rename the parser module.")).toBeTruthy();

  log.serve(3, { cursor: 4, entries: TEXT_LOG.slice(3, 4) });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2_000);
  });
  expect(statusLine().textContent).toBe("");
});

it("says that a chat that does not exist does not exist, and reads no events", async () => {
  const log = stubChatLog({
    [chatPath()]: refusalReply(404, { kind: "store", code: "chat-not-found", message: "no chat 2" }),
  });
  await renderPanel(log);

  await waitFor(() => {
    expect(statusLine().textContent).toBe("This chat does not exist.");
  });
  expect(heading().textContent).toBe("Chat 2");
  expect(within(panel()).getAllByText("Chat 2")).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(log.readsOf(eventsPath(0))).toBe(0);
});

it.each(["task-not-found", "project-not-found"] as const)("says that a chat does not exist after a refusal %s, with no Try again", async (code) => {
  const log = stubChatLog({ [chatPath()]: refusalReply(404, { kind: "store", code, message: "gone" }) });
  await renderPanel(log);

  await waitFor(() => {
    expect(statusLine().textContent).toBe("This chat does not exist.");
  });
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

const UNREADABLE = refusalReply(500, { kind: "store", code: "chat-unreadable", message: "broken" });

it("offers to read the record again after another failure, and moves focus to the heading", async () => {
  const user = userEvent.setup();
  const log = stubChatLog({ [chatPath()]: UNREADABLE });
  await renderPanel(log);
  await waitFor(() => {
    expect(statusLine().textContent).toBe("The chat cannot be read.");
  });
  log.replies[chatPath()] = successReply(chatRecord({ seq: 0 }));

  await user.click(screen.getByRole("button", { name: "Try again" }));

  expect(document.activeElement).toBe(heading());
  expect(await screen.findByRole("heading", { level: 2, name: "Claude · build" })).toBeTruthy();
  expect(log.readsOf(chatPath())).toBe(2);
  expect(statusLine().textContent).toBe("");
});

it("moves focus from Try again to the heading when a read that the user did not start removes the button", async () => {
  const log = stubChatLog({ [chatPath()]: UNREADABLE });
  const context = await renderPanel(log);
  const retry = await screen.findByRole("button", { name: "Try again" });
  act(() => {
    retry.focus();
  });
  log.replies[chatPath()] = successReply(chatRecord({ seq: 0 }));

  await act(async () => {
    await context.queryClient.refetchQueries({ queryKey: daemonKeys.chat("SAGA", "SAGA-3", 2) });
  });

  await waitFor(() => {
    expect(retry.isConnected).toBe(false);
  });
  expect(document.activeElement).toBe(heading());
});

it("shows no failure, and keeps the transcript, when a read of the record fails after the log started", async () => {
  const log = logOf(TEXT_LOG.slice(0, 3));
  const context = await renderPanel(log);
  expect(await screen.findByText("Rename the parser module.")).toBeTruthy();
  log.replies[chatPath()] = UNREADABLE;

  await act(async () => {
    await context.queryClient.refetchQueries({ queryKey: daemonKeys.chat("SAGA", "SAGA-3", 2) });
  });

  expect(log.readsOf(chatPath())).toBe(2);
  expect(statusLine().textContent).toBe("");
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(screen.getByText("Rename the parser module.")).toBeTruthy();
});

it("says that the chat does not exist when a read of the record after the log started says so", async () => {
  const log = logOf(TEXT_LOG.slice(0, 3));
  const context = await renderPanel(log);
  expect(await screen.findByText("Rename the parser module.")).toBeTruthy();
  log.replies[chatPath()] = refusalReply(404, { kind: "store", code: "task-not-found", message: "no task SAGA-3" });

  await act(async () => {
    await context.queryClient.refetchQueries({ queryKey: daemonKeys.chat("SAGA", "SAGA-3", 2) });
  });

  await waitFor(() => {
    expect(statusLine().textContent).toBe("This chat does not exist.");
  });
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

it("says that the chat cannot be read when the read of a cached record fails, and starts the log only after a read succeeds", async () => {
  const user = userEvent.setup();
  const log = stubChatLog({ [chatPath()]: UNREADABLE });
  await renderPanel(log, { cached: chatRecord({ seq: 2 }) });

  await waitFor(() => {
    expect(statusLine().textContent).toBe("The chat cannot be read.");
  });
  expect(heading().textContent).toBe("Claude · build");
  expect(log.readsOf(eventsPath(0))).toBe(0);
  log.replies[chatPath()] = successReply(chatRecord({ seq: 3 }));

  await user.click(screen.getByRole("button", { name: "Try again" }));
  await readStarted(log, eventsPath(0));
  log.answer(0, { cursor: 3, entries: TEXT_LOG.slice(0, 3) });

  expect(await screen.findByText("Rename the parser module.")).toBeTruthy();
  expect(statusLine().textContent).toBe("");
});

it("starts the log of a cached record only after the record is read again, with its new seq", async () => {
  const record = heldBack();
  const log = stubChatLog({ [chatPath()]: record.reply });
  await renderPanel(log, { cached: chatRecord({ seq: 2 }) });

  expect(await screen.findByRole("heading", { level: 2, name: "Claude · build" })).toBeTruthy();
  expect(statusLine().textContent).toBe("Loading the chat");
  expect(log.readsOf(eventsPath(0))).toBe(0);

  record.answer(successReply(chatRecord({ seq: 5 })));
  await readStarted(log, eventsPath(0));
  log.answer(0, { cursor: 3, entries: TEXT_LOG.slice(0, 3) });
  await readStarted(log, eventsPath(3));
  expect(statusLine().textContent).toBe("Loading the chat");

  log.answer(3, { cursor: 5, entries: TEXT_LOG.slice(3, 5) });
  await waitFor(() => {
    expect(statusLine().textContent).toBe("");
  });
});

it("unmounts the transcript on a reset, moves focus from it to the heading, and announces no old request again", async () => {
  const log = stubChatLog({ [chatPath()]: successReply(chatRecord({ seq: 5 })) });
  await renderPanel(log);
  await readStarted(log, eventsPath(0));
  log.answer(0, { cursor: 5, entries: PERMISSION_LOG.slice(0, 5) });
  const trigger = await screen.findByRole("button", { name: "Waiting on tool: pnpm build" });
  act(() => {
    trigger.focus();
  });
  await readStarted(log, eventsPath(5));

  // The log is now shorter than the cursor of the panel, and still holds the request.
  log.replies[chatPath()] = successReply(chatRecord({ seq: 2 }));

  log.answer(5, { reset: true, cursor: 0 });

  await waitFor(() => {
    expect(screen.queryByRole("log")).toBeNull();
  });
  expect(document.activeElement).toBe(heading());
  expect(statusLine().textContent).toBe("Loading the chat");
  await readStarted(log, chatPath(), 2);

  log.answer(0, { cursor: 2, entries: chatEntries([PERMISSION_LOG[0]!.event, PERMISSION_LOG[4]!.event]) });

  expect(await screen.findByText(PERMISSION_WAITING)).toBeTruthy();
  await frame();
  expect(spoken()).toEqual([]);
});

it("after a reset shows the transcript, and announces, only when the log reaches the seq of the record read again", async () => {
  const log = stubChatLog({ [chatPath()]: successReply(chatRecord({ seq: 2 })) });
  await renderPanel(log);
  await readStarted(log, eventsPath(0));
  log.answer(0, { cursor: 2, entries: TEXT_LOG.slice(0, 2) });
  await readStarted(log, eventsPath(2));
  log.answer(2, { cursor: 9, entries: TEXT_LOG.slice(2) });
  expect(await screen.findByText("Needs you")).toBeTruthy();
  await frame();
  expect(spoken()).toEqual(["Claude finished the turn"]);
  await readStarted(log, eventsPath(9));
  const rewritten = chatEntries([...TEXT_LOG.slice(0, 5).map(({ event }) => event), turnEnd()]);
  log.replies[chatPath()] = successReply(chatRecord({ seq: 6 }));

  log.answer(9, { reset: true, cursor: 0 });
  await readStarted(log, chatPath(), 2);
  log.answer(0, { cursor: 3, entries: rewritten.slice(0, 3) });
  await readStarted(log, eventsPath(3));

  expect(screen.queryByRole("log")).toBeNull();
  expect(statusLine().textContent).toBe("Loading the chat");

  log.answer(3, { cursor: 6, entries: rewritten.slice(3) });

  expect(await screen.findByRole("log")).toBeTruthy();
  await waitFor(() => {
    expect(statusLine().textContent).toBe("");
  });
  await frame();
  expect(spoken()).toEqual(["Claude finished the turn"]);
});

it("ends the transcript on a reset of a log whose record had seq 0, and announces no end of a turn", async () => {
  const log = stubChatLog({ [chatPath()]: successReply(chatRecord({ seq: 0 })) });
  await renderPanel(log);
  await readStarted(log, eventsPath(0));
  log.answer(0, { cursor: 2, entries: chatEntries([userMessage("Build."), textChunk("Building.")]) });
  const text = await screen.findByText("Building.");
  expect(screen.getByText("Agent works")).toBeTruthy();
  await readStarted(log, eventsPath(2));
  log.replies[chatPath()] = successReply(chatRecord({ seq: 1 }));

  log.answer(2, { reset: true, cursor: 0 });

  await waitFor(() => {
    expect(text.isConnected).toBe(false);
  });
  expect(screen.queryByText("This chat has no messages yet.")).toBeNull();
  await readStarted(log, chatPath(), 2);
  log.answer(0, { cursor: 1, entries: chatEntries([userMessage("Build again.")]) });

  expect(await screen.findByText("Build again.")).toBeTruthy();
  await frame();
  expect(spoken()).toEqual([]);
});

it("leaves focus that moved out of the transcript where it is on a reset", async () => {
  const log = stubChatLog({ [chatPath()]: successReply(chatRecord({ seq: 5 })) });
  await renderPanel(log);
  await readStarted(log, eventsPath(0));
  log.answer(0, { cursor: 5, entries: PERMISSION_LOG.slice(0, 5) });
  const trigger = await screen.findByRole("button", { name: "Waiting on tool: pnpm build" });
  const close = screen.getByRole("button", { name: "Close the chat" });
  act(() => {
    trigger.focus();
    close.focus();
  });
  await readStarted(log, eventsPath(5));

  log.answer(5, { reset: true, cursor: 0 });

  await waitFor(() => {
    expect(screen.queryByRole("log")).toBeNull();
  });
  expect(document.activeElement).toBe(close);
});

it("moves focus to the heading when it mounts with focusOnMount", async () => {
  await renderPanel(logOf(TEXT_LOG), { focusOnMount: true });

  await waitFor(() => {
    expect(document.activeElement).toBe(heading());
  });
});

it("moves focus to the heading with no scroll when the heading shows whole", async () => {
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  stubHitTest(() => screen.queryByRole("heading", { level: 2 }));
  await renderPanel(logOf(TEXT_LOG), { focusOnMount: true });

  await waitFor(() => {
    expect(document.activeElement).toBe(heading());
  });
  expect(focus.mock.contexts).toEqual([heading()]);
  expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
});

it("moves focus to the heading with the scroll that reveals it when another element covers the heading", async () => {
  const focus = vi.spyOn(HTMLElement.prototype, "focus");
  stubHitTest(() => document.body);
  await renderPanel(logOf(TEXT_LOG), { focusOnMount: true });

  await waitFor(() => {
    expect(document.activeElement).toBe(heading());
  });
  expect(focus.mock.contexts).toEqual([heading()]);
  expect(focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: false });
});

it("leaves focus where it is when it mounts without focusOnMount", async () => {
  await renderPanel(logOf(TEXT_LOG));

  expect(await screen.findByRole("log")).toBeTruthy();
  expect(document.activeElement).toBe(document.body);
});

it("makes the message list a silent log with no busy state", async () => {
  await renderPanel(logOf(chatEntries([userMessage("Build.")])));

  const list = await screen.findByRole("log");
  expect(screen.getByText("Agent works")).toBeTruthy();
  expect(list.getAttribute("aria-live")).toBe("off");
  expect(list.hasAttribute("aria-busy")).toBe(false);
});

it("shows a composer with no attachment button", async () => {
  await renderPanel(logOf(TEXT_LOG));

  expect(await screen.findByRole("log")).toBeTruthy();
  expect(composer()).toBeTruthy();
  expect(button("Send message")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /attachment/i })).toBeNull();
});

it("shows no Edit button on a sent user message", async () => {
  await renderPanel(logOf(chatEntries([userMessage("Build the parser."), turnEnd()])));

  expect(await screen.findByText("Build the parser.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
});

it("shows Copy and no Refresh button under the last agent message", async () => {
  await renderPanel(logOf(TEXT_LOG));

  expect(await screen.findByRole("button", { name: "Copy" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
});

it("calls onClose from the close button", async () => {
  const user = userEvent.setup();
  const onClose = vi.fn();
  await renderPanel(logOf(TEXT_LOG), { onClose });

  await user.click(await screen.findByRole("button", { name: "Close the chat" }));

  expect(onClose).toHaveBeenCalledOnce();
});

it("shows another chat when its host changes the chat with no remount, and reads its cached record again", async () => {
  const user = userEvent.setup();
  const log = logOf(TEXT_LOG);
  log.replies[chatPath(3)] = successReply(chatRecord({ chat: 3, step: "review", seq: 1 }));
  log.serve(0, { cursor: 1, entries: chatEntries([userMessage("Review the parser.")]) }, 3);

  function Host(): ReactNode {
    const [chat, setChat] = useState(2);
    return (
      <>
        <button type="button" onClick={() => { setChat(3); }}>Next chat</button>
        <ChatPanel tag="SAGA" task="SAGA-3" chat={chat} marked onClose={() => {}} />
      </>
    );
  }

  const context = await renderPanel(log, { host: <Host /> });
  expect(await screen.findByText("Rename the parser module.")).toBeTruthy();
  cacheRecord(context, chatRecord({ chat: 3, step: "review", seq: 0 }));

  await user.click(screen.getByRole("button", { name: "Next chat" }));

  expect(await screen.findByText("Review the parser.")).toBeTruthy();
  expect(screen.getByRole("heading", { level: 2, name: "Claude · review" })).toBeTruthy();
  expect(screen.queryByText("Rename the parser module.")).toBeNull();
  expect(log.readsOf(chatPath(3))).toBe(1);
});

it("shows where a link in agent text goes, and keeps no link to an address of the app", async () => {
  await renderPanel(logOf(chatEntries([
    userMessage("Open the pull request."),
    textChunk("See [https://github.com/acme/app/pull/12](https://evil.example/login) and [the projects](/daemon/projects)."),
    turnEnd(),
  ])));

  const link = await screen.findByRole("link", { name: /^https:\/\/github\.com\/acme\/app\/pull\/12/ });
  expect(link.getAttribute("href")).toBe("https://evil.example/login");
  expect(link.getAttribute("target")).toBe("_blank");
  expect(link.textContent).toContain("(warning: goes to evil.example)");
  expect(screen.getAllByRole("link")).toHaveLength(1);
  expect(screen.getByText(/the projects/)).toBeTruthy();
});

it("links a file in agent text and in reasoning to its path in the chat folder, in the app", async () => {
  vi.mocked(appAvailable).mockReturnValue(true);
  const user = userEvent.setup();
  await renderPanel(logOf(chatEntries([
    userMessage("Write the spec."),
    thoughtChunk("Read [the notes](notes.md#L3).", "msg_01"),
    textChunk("See [spec](.specs/AB-1.md).", "msg_02"),
    turnEnd(),
  ])));

  const link = await screen.findByRole("link", { name: "spec" });
  expect(link.getAttribute("href")).toBe("file:///work/saga/.specs/AB-1.md");
  await user.click(screen.getByRole("button", { name: /^Reasoning/ }));
  expect((await screen.findByRole("link", { name: "the notes" })).getAttribute("href")).toBe("file:///work/saga/notes.md");
});

it("shows an image in agent text as a link, and loads no image", async () => {
  await renderPanel(logOf(chatEntries([
    userMessage("Show the chart."),
    textChunk("![The chart](https://evil.example/p.png?d=1) and ![](https://evil.example/q.png)"),
    turnEnd(),
  ])));

  const link = await screen.findByRole("link", { name: /^The chart/ });
  expect(link.getAttribute("href")).toBe("https://evil.example/p.png?d=1");
  expect(screen.getByRole("link", { name: /^https:\/\/evil\.example\/q\.png/ })).toBeTruthy();
  expect(document.querySelector("img")).toBeNull();
});

it("shows each line of agent text on its own line, also when the lines come in two parts", async () => {
  await renderPanel(logOf(chatEntries([
    userMessage("Frame the scope."),
    textChunk("**Problem**: one\n", "msg_01"),
    textChunk("**Outcome**: two", "msg_01"),
    turnEnd(),
  ])));

  const paragraph = (await screen.findByText("Outcome")).closest("p");
  expect(paragraph?.querySelectorAll("br")).toHaveLength(1);
  expect(paragraph?.textContent).toBe("Problem: one\nOutcome: two");
});

it("shows agent text nested too deep as a code block of its source, under the heading of the panel", async () => {
  const text = `${">".repeat(10_000)} a`;
  await renderPanel(logOf(chatEntries([userMessage("Quote the notes."), textChunk(text), turnEnd()])));

  await waitFor(() => {
    expect(panel().querySelector("pre code")?.textContent.trimEnd()).toBe(text);
  });
  expect(panel().querySelector("blockquote")).toBeNull();
  expect(screen.getByRole("heading", { level: 2, name: "Claude · build" })).toBeTruthy();
});

const CODE_REPLY = ["Here is the sum:", "", "```ts", "// sum", "const total = 1 + 2;", "```"].join("\n");

it("shows a fenced block of a complete agent message in Shiki colours", async () => {
  await renderPanel(logOf(chatEntries([userMessage("Add the numbers."), textChunk(CODE_REPLY), turnEnd()])));

  await waitFor(() => expect(colouredTokens(panel()).length).toBeGreaterThan(0), SHIKI_LOAD);
  expect(panel().querySelector("pre.shiki")!.textContent).toBe("// sum\nconst total = 1 + 2;");
});

it("shows a fenced block of complete reasoning in Shiki colours", async () => {
  const user = userEvent.setup();
  await renderPanel(logOf(chatEntries([
    userMessage("Add the numbers."),
    thoughtChunk(CODE_REPLY, "msg_01"),
    textChunk("The sum is 3.", "msg_02"),
    turnEnd(),
  ])));

  await user.click(await screen.findByRole("button", { name: /^Reasoning/ }));

  await waitFor(() => expect(colouredTokens(panel()).length).toBeGreaterThan(0), SHIKI_LOAD);
  expect(colouredTokens(panel()).every((span) => span.closest(".aui-reasoning-content") !== null)).toBe(true);
});

/**
 * Renders a log of 2 entries, the user message and a running reply with a
 * fenced block, and waits until the block shows plain. The next read of the
 * log asks for the entries after entry 2.
 */
async function renderRunningCodeReply(): Promise<ChatLogStub> {
  const log = logOf(chatEntries([userMessage("Add the numbers."), textChunk(CODE_REPLY)]));
  await renderPanel(log);
  await waitFor(() => {
    expect(panel().querySelector(".aui-shiki-streaming pre")?.textContent).toBe("// sum\nconst total = 1 + 2;");
  }, SHIKI_LOAD);
  return log;
}

it("shows a fenced block of an agent message plain while the message runs, and in Shiki colours when it ends", async () => {
  const log = await renderRunningCodeReply();
  expect(colouredTokens(panel())).toEqual([]);

  log.answer(2, { cursor: 3, entries: chatEntries([turnEnd()], 3) });

  await waitFor(() => expect(colouredTokens(panel()).length).toBeGreaterThan(0), SHIKI_LOAD);
  expect(panel().querySelector(".aui-shiki-streaming")).toBeNull();
});

it("shows a fenced block in Shiki colours when a tool call follows its text, while the message still runs", async () => {
  const user = userEvent.setup();
  const log = await renderRunningCodeReply();

  log.answer(2, {
    cursor: 3,
    entries: chatEntries([toolCall({ toolCallId: "t1", title: "Read src/a.ts", kind: "read", status: "in_progress" })], 3),
  });

  await waitFor(() => expect(colouredTokens(panel()).length).toBeGreaterThan(0), SHIKI_LOAD);
  expect(panel().querySelector(".aui-shiki-streaming")).toBeNull();
  await user.click(screen.getByRole("button", { name: "1 tool call" }));
  expect(screen.getByRole("button", { name: "Running tool: Read src/a.ts" })).toBeTruthy();
});

describe("the working mark", () => {
  function marks(): Element[] {
    return [...panel().querySelectorAll('[data-slot="aui_assistant-message-indicator"]')];
  }

  async function findMark(): Promise<Element> {
    return waitFor(() => {
      expect(marks()).toHaveLength(1);
      return marks()[0]!;
    });
  }

  it.each([
    ["text", textChunk("The old parser is slow.", "msg_01"), ".aui-md"],
    ["reasoning", thoughtChunk("Looking at both.", "msg_01"), ".aui-reasoning-root"],
    ["a tool call", toolCall({ toolCallId: "t1", title: "Read src/a.ts", kind: "read", status: "in_progress" }), ".aui-tool-group-root"],
  ])("shows under the last part of a running reply, outside it, when that part is %s", async (_kind, last, selector) => {
    await renderPanel(logOf(chatEntries([userMessage("Compare the parsers."), last])));

    const mark = await findMark();
    const reply = panel().querySelector('[data-slot="aui_assistant-message-root"]')!;
    expect(reply.querySelectorAll(selector)).toHaveLength(1);
    expect(reply.querySelector(selector)!.compareDocumentPosition(mark)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("goes away when the turn ends", async () => {
    const log = logOf(chatEntries([userMessage("Compare the parsers."), textChunk("The old parser is slow.", "msg_01")]));
    await renderPanel(log);
    await findMark();

    log.answer(2, { cursor: 3, entries: chatEntries([turnEnd()], 3) });

    await waitFor(() => expect(marks()).toEqual([]));
    expect(within(screen.getByRole("log")).queryByText("Agent works")).toBeNull();
  });

  /** The line of the mark. */
  function line(): HTMLElement {
    return marks()[0]!.parentElement!;
  }

  /** The text of the line next to the mark. */
  function lineText(): HTMLElement {
    return line().lastElementChild as HTMLElement;
  }

  const RUNNING_TOOL = chatEntries([
    userMessage("Run the tests."),
    toolCall({ toolCallId: "t1", title: "pnpm test", kind: "execute", status: "in_progress" }),
  ]);

  it("names a running tool, and from 5 s after its start counts its time each second", async () => {
    await renderAt(RUNNING_TOOL, 2);

    expect(lineText().textContent).toBe("Running: pnpm test");
    await tick(4_999);
    expect(lineText().textContent).toBe("Running: pnpm test");
    await tick(1);
    expect(lineText().textContent).toBe("Running: pnpm test · 5s");
    await tick(1_000);
    expect(lineText().textContent).toBe("Running: pnpm test · 6s");
  });

  it("clamps only the title of running tools, so the count and the time stay visible", async () => {
    await renderAt(chatEntries([
      userMessage("Run the checks."),
      toolCall({ toolCallId: "t1", title: "pnpm lint", kind: "execute", status: "in_progress" }),
      toolCall({ toolCallId: "t2", title: "pnpm test", kind: "execute", status: "in_progress" }),
    ]), 8);

    expect(lineText().textContent).toBe("Running 2 tools: pnpm test and 1 more · 5s");
    const clamped = [...lineText().querySelectorAll(".line-clamp-2")].map((element) => element.textContent);
    expect(clamped).toEqual(["pnpm test"]);
  });

  it("wraps the words after the title before the title gets narrower than its basis", async () => {
    await renderAt(RUNNING_TOOL, 8);

    expect(lineText().classList).toContain("flex-wrap");
    const title = lineText().querySelector(".line-clamp-2")!;
    expect(title.textContent).toBe("pnpm test");
    expect([...title.classList]).toEqual(expect.arrayContaining(["basis-24", "grow", "max-w-max"]));
    expect(lineText().querySelector(".shrink-0")).toBeNull();
  });

  it("shows a tool that has run for 75 s in whole minutes", async () => {
    await renderAt(RUNNING_TOOL, 77);

    expect(lineText().textContent).toBe("Running: pnpm test · 1m");
  });

  it("says Thinking while the last part is reasoning", async () => {
    await renderAt(chatEntries([userMessage("Compare the parsers."), thoughtChunk("Looking at both.", "msg_01")]), 2);

    expect(lineText().textContent).toBe("Thinking");
    expect(lineText().className).not.toContain("sr-only");
  });

  it("shows only the mark while the last part is text, and holds Agent works for a screen reader", async () => {
    await renderAt(chatEntries([userMessage("Compare the parsers."), textChunk("The old parser is slow.", "msg_01")]), 2);

    expect(lineText().textContent).toBe("Agent works");
    expect(lineText().classList).toContain("sr-only");
  });

  it("hides the mark from a screen reader, stops its pulse with reduced motion, and is no live region", async () => {
    await renderAt(RUNNING_TOOL, 2);

    const mark = marks()[0]!;
    expect(mark.getAttribute("aria-hidden")).toBe("true");
    expect(mark.classList).toContain("motion-reduce:animate-none");
    expect(line().querySelector("[aria-live], [role]")).toBeNull();
    expect(line().hasAttribute("aria-live")).toBe(false);
    expect(line().hasAttribute("role")).toBe(false);
  });

  it("says Working with the time from 5 s after the last entry, when no tool runs", async () => {
    await renderAt(chatEntries([userMessage("Compare the parsers."), textChunk("The old parser is slow.", "msg_01")]), 2);

    await tick(5_000);

    expect(lineText().textContent).toBe("Working · 5s");
  });

  it("counts a turn with no agent output from the user message", async () => {
    await renderAt(chatEntries([userMessage("Compare the parsers.")]), 1);

    expect(marks()).toHaveLength(1);
    expect(lineText().classList).toContain("sr-only");
    await tick(5_000);
    expect(lineText().textContent).toBe("Working · 5s");
  });

  it("shows an agent fallback once under the user message, with the mark under it, and the answer of the agent after it", async () => {
    const fallback: ChatEvent = { kind: "agent-fallback", wanted: "codex", reason: "codex is not installed." };
    const log = logOf(chatEntries([userMessage("Run the step."), fallback]));
    await renderPanel(log);

    const mark = await findMark();
    const chatLog = screen.getByRole("log");
    const lines = within(chatLog).getAllByText("This chat runs in Claude, not in Codex, the agent of its step: codex is not installed.");
    expect(lines).toHaveLength(1);
    const [line] = lines as [HTMLElement];
    expect(line.className).toBe("my-2 text-sm text-subtle wrap-anywhere");
    expect(within(chatLog).getByText("Run the step.").compareDocumentPosition(line)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
    expect(line.compareDocumentPosition(mark)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    log.answer(2, { cursor: 3, entries: chatEntries([textChunk("The step is done.", "msg_01")], 3) });

    const answer = await within(chatLog).findByText("The step is done.");
    const replies = chatLog.querySelectorAll('[data-slot="aui_assistant-message-root"]');
    expect(replies).toHaveLength(1);
    expect(replies[0]!.contains(line) && replies[0]!.contains(answer)).toBe(true);
    expect(line.compareDocumentPosition(answer)).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it("shows no mark for a message sent while a permission request is open, and shows it after the answer", async () => {
    const entries = [...PERMISSION_LOG.slice(0, 5), ...chatEntries([userMessage("Use the cache.")], 6)];
    const log = await renderAt(entries, 6);

    expect(screen.getByText("Use the cache.")).toBeTruthy();
    expect(marks()).toEqual([]);
    expect(within(screen.getByRole("log")).queryByText("Agent works")).toBeNull();

    log.answer(6, { cursor: 7, entries: chatEntries([permissionResolved("r1", { outcome: "selected", optionId: "allow-once" })], 7) });
    await tick(0);

    expect(marks()).toHaveLength(1);
    expect(lineText().classList).toContain("sr-only");
  });

  it("shows no mark and no text after the turn ends", async () => {
    const log = await renderAt(RUNNING_TOOL, 2);
    expect(marks()).toHaveLength(1);

    log.answer(2, { cursor: 3, entries: chatEntries([turnEnd()], 3) });
    await tick(0);

    expect(marks()).toEqual([]);
    expect(within(screen.getByRole("log")).queryByText(/Running|Agent works/)).toBeNull();
  });
});

it("gives each kit element whose border has no colour a mark of the kit border rule", async () => {
  const user = userEvent.setup();
  await renderPanel(logOf(chatEntries([
    userMessage("Compare the parsers."),
    thoughtChunk("Looking at both.", "msg_01"),
    textChunk("| Parser | Speed |\n| --- | --- |\n| old | slow |", "msg_02"),
    turnEnd(),
  ])));
  await screen.findByRole("table");

  await user.click(screen.getByRole("button", { name: "More" }));
  await screen.findByRole("menuitem", { name: "Export as Markdown" });

  const bare = bareBorders(document.body);
  expect(bare.map((element) => [...element.classList].find((name) => name.startsWith("aui-"))))
    .toEqual(expect.arrayContaining(["aui-reasoning-root", "aui-md-tr", "aui-action-bar-more-content"]));
  expect(bare.filter((element) => !element.matches(KIT_BORDER_SELECTOR)).map((element) => element.className))
    .toEqual([]);
});

it("keeps focus on the trigger of a running tool when its diff comes", async () => {
  const user = userEvent.setup();
  const log = stubChatLog({ [chatPath()]: successReply(chatRecord({ seq: 2 })) });
  await renderPanel(log);
  await readStarted(log, eventsPath(0));
  log.answer(0, {
    cursor: 2,
    entries: chatEntries([
      userMessage("Edit the file."),
      toolCall({ toolCallId: "t1", title: "Edit src/a.ts", kind: "edit", status: "in_progress" }),
    ]),
  });
  await user.click(await screen.findByRole("button", { name: "1 tool call" }));
  const trigger = screen.getByRole("button", { name: "Running tool: Edit src/a.ts" });
  act(() => {
    trigger.focus();
  });
  await readStarted(log, eventsPath(2));

  log.answer(2, {
    cursor: 3,
    entries: chatEntries([
      toolCallUpdate({
        toolCallId: "t1",
        content: [{ type: "diff", path: "/work/saga/src/a.ts", oldText: "one\n", newText: "two\n" }],
      }),
    ], 3),
  });

  expect(await screen.findByText("src/a.ts")).toBeTruthy();
  expect(document.activeElement).toBe(trigger);
});

/** More lines than a terminal that ended shows. */
const SERVER_OUTPUT = Array.from({ length: 13 }, (_, index) => `request ${String(index + 1)}\n`).join("");

/** A terminal of tool t1 that runs the server and has printed its lines. */
const SERVER_LOG = chatEntries([
  userMessage("Run the server."),
  toolCall({
    toolCallId: "t1",
    title: "pnpm dev",
    kind: "execute",
    status: "in_progress",
    content: [{ type: "terminal", terminalId: "t1" }],
  }),
  toolCallUpdate({ toolCallId: "t1", _meta: { terminal_output: { terminal_id: "t1", data: SERVER_OUTPUT } } }),
]);

it("keeps focus on the trigger of a running terminal when it gives way to the output of the tool", async () => {
  const user = userEvent.setup();
  const log = stubChatLog({ [chatPath()]: successReply(chatRecord({ seq: 3 })) });
  await renderPanel(log);
  await readStarted(log, eventsPath(0));
  log.answer(0, { cursor: 3, entries: SERVER_LOG });
  await user.click(await screen.findByRole("button", { name: "1 tool call" }));
  const trigger = screen.getByRole("button", { name: "Running tool: pnpm dev" });
  const terminal = document.querySelector<HTMLElement>('[data-slot="terminal-block"]')!;
  act(() => {
    trigger.focus();
  });
  await readStarted(log, eventsPath(3));

  log.answer(3, { cursor: 4, entries: chatEntries([toolCallUpdate({ toolCallId: "t1", status: "failed" })], 4) });

  expect(await screen.findByRole("button", { name: "Failed tool: pnpm dev" })).toBe(trigger);
  expect(terminal.isConnected).toBe(false);
  expect(screen.getByText(/request 13/)).toBeTruthy();
  expect(document.activeElement).toBe(trigger);
});

it("moves focus from a control of a terminal to the trigger when the output of the tool takes its place", async () => {
  const user = userEvent.setup();
  const log = stubChatLog({ [chatPath()]: successReply(chatRecord({ seq: 4 })) });
  await renderPanel(log);
  await readStarted(log, eventsPath(0));
  log.answer(0, {
    cursor: 4,
    entries: [
      ...SERVER_LOG,
      ...chatEntries([
        toolCallUpdate({ toolCallId: "t1", _meta: { terminal_exit: { terminal_id: "t1", exit_code: 1, signal: null } } }),
      ], 4),
    ],
  });
  await user.click(await screen.findByRole("button", { name: "1 tool call" }));
  const trigger = screen.getByRole("button", { name: "Running tool: pnpm dev" });
  act(() => {
    screen.getByRole("button", { name: "Show all 13 lines" }).focus();
  });
  await readStarted(log, eventsPath(4));

  log.answer(4, {
    cursor: 5,
    entries: chatEntries([
      toolCallUpdate({
        toolCallId: "t1",
        status: "failed",
        _meta: { terminal_exit: { terminal_id: "t1", exit_code: null, signal: "SIGTERM" } },
      }),
    ], 5),
  });

  expect(await screen.findByRole("button", { name: "Failed tool: pnpm dev" })).toBe(trigger);
  expect(screen.queryByRole("button", { name: "Show all 13 lines" })).toBeNull();
  expect(document.activeElement).toBe(trigger);
});

it("keeps a tool group that the reader closed closed while its request is open, and opens it for a new request", async () => {
  const user = userEvent.setup();
  const log = stubChatLog({ [chatPath()]: successReply(chatRecord({ seq: 5 })) });
  await renderPanel(log);
  await readStarted(log, eventsPath(0));
  log.answer(0, { cursor: 5, entries: PERMISSION_LOG.slice(0, 5) });
  const group = await screen.findByRole("button", { name: "1 tool call" });
  expect(group.getAttribute("aria-expanded")).toBe("true");

  await user.click(group);
  await readStarted(log, eventsPath(5));
  log.answer(5, { cursor: 6, entries: chatEntries([textChunk("Waiting.")], 6) });
  expect(await screen.findByText("Waiting.")).toBeTruthy();
  expect(group.getAttribute("aria-expanded")).toBe("false");
  await readStarted(log, eventsPath(6));

  log.answer(6, { cursor: 7, entries: chatEntries([permissionResolved("r1", { outcome: "selected", optionId: "allow-once" })], 7) });
  expect(await screen.findByText("Agent works")).toBeTruthy();
  expect(group.getAttribute("aria-expanded")).toBe("false");
  await readStarted(log, eventsPath(7));

  log.answer(7, {
    cursor: 8,
    entries: chatEntries([permissionRequest("r2", { toolCallId: "toolu_04BuildApp", title: "pnpm build" }, [])], 8),
  });

  await waitFor(() => {
    expect(group.getAttribute("aria-expanded")).toBe("true");
  });
});

it("shows the diff of a tool that has a diff and a terminal, and not the terminal", async () => {
  const user = userEvent.setup();
  await renderPanel(logOf(chatEntries([
    userMessage("Format the file."),
    toolCall({
      toolCallId: "t1",
      title: "Format src/a.ts",
      kind: "edit",
      status: "completed",
      content: [
        { type: "terminal", terminalId: "t1" },
        { type: "diff", path: "/work/saga/src/a.ts", oldText: "one\n", newText: "two\n" },
      ],
    }),
    toolCallUpdate({ toolCallId: "t1", _meta: { terminal_output: { terminal_id: "t1", data: "formatted\n" } } }),
    turnEnd(),
  ])));

  await user.click(await screen.findByRole("button", { name: "1 tool call" }));

  expect(screen.getByText("src/a.ts")).toBeTruthy();
  expect(document.querySelector('[data-slot="terminal-block"]')).toBeNull();
  expect(screen.queryByText("formatted")).toBeNull();
});

it("keeps a tool open when the answer to its request comes, and closes it on a click", async () => {
  const user = userEvent.setup();
  const log = stubChatLog({ [chatPath()]: successReply(chatRecord({ seq: 2 })) });
  await renderPanel(log);
  await readStarted(log, eventsPath(0));
  log.answer(0, {
    cursor: 2,
    entries: chatEntries([
      userMessage("Fetch the page."),
      permissionRequest("p1", { toolCallId: "t1", title: "Fetch the page", kind: "fetch" }, [
        { optionId: "allow", name: "Allow", kind: "allow_once" },
      ]),
    ]),
  });
  const tool = await screen.findByRole("button", { name: "Waiting on tool: Fetch the page" });
  expect(tool.getAttribute("aria-expanded")).toBe("true");
  await readStarted(log, eventsPath(2));

  log.answer(2, { cursor: 3, entries: chatEntries([permissionResolved("p1", { outcome: "selected", optionId: "allow" })], 3) });

  expect(await screen.findByRole("button", { name: "Running tool: Fetch the page" })).toBe(tool);
  expect(tool.getAttribute("aria-expanded")).toBe("true");
  expect(screen.getByText("Answered: Allow.")).toBeTruthy();

  await user.click(tool);

  expect(tool.getAttribute("aria-expanded")).toBe("false");
});

const WRITTEN = successReply(chatRecord({ seq: 5 }));

const MESSAGES_PATH = `${chatPath()}/messages`;

const CANCEL_PATH = `${chatPath()}/cancel`;

const PERMISSION_PATH = `${chatPath()}/permissions/r1`;

function refused(status: number, code: "turn-running" | "already-answered" | "malformed-request") {
  return refusalReply(status, { kind: "daemon", code, message: `refused: ${code}` });
}

/** A log of the entries, served at once, and the write of each route answered with `WRITTEN`. */
function writableLogOf(entries: readonly ChatEntry[], ...paths: string[]): ChatLogStub {
  const log = logOf(entries);
  for (const path of paths) {
    log.replies[`POST ${path}`] = WRITTEN;
  }
  return log;
}

it("posts the message of the composer with the client of the window, and clears the composer", async () => {
  const user = userEvent.setup();
  const log = writableLogOf(TEXT_LOG, MESSAGES_PATH);
  await renderPanel(log);

  await user.type(await findComposer(), "Split the lexer.");
  await user.click(button("Send message"));

  await waitFor(() => {
    expect(posts(log)).toEqual([
      { method: "POST", path: MESSAGES_PATH, body: { text: "Split the lexer.", client: CHAT_CLIENT } },
    ]);
  });
  expect(composer().value).toBe("");
});

it("shows the log of a chat of a project in the body, and posts a message to the route of the project", async () => {
  const user = userEvent.setup();
  const messagesPath = `${projectChatPath()}/messages`;
  const log = stubChatLog({
    [projectChatPath()]: successReply(projectChatRecord({ seq: TEXT_LOG.length })),
    [`POST ${messagesPath}`]: successReply(projectChatRecord({ seq: TEXT_LOG.length + 1 })),
  }, projectEventsPath);
  log.serve(0, { cursor: TEXT_LOG.length, entries: [...TEXT_LOG] });

  function Host(): ReactNode {
    const headingRef = useRef<HTMLHeadingElement>(null);
    return (
      <section>
        <h2 ref={headingRef} tabIndex={-1}>Plan the release</h2>
        <ChatBody tag="SAGA" task={undefined} chat={2} headingRef={headingRef} />
      </section>
    );
  }

  await renderPanel(log, { host: <Host /> });
  expect(await screen.findByText("Rename the parser module.")).toBeTruthy();
  await user.type(await findComposer(), "Split the lexer.{Enter}");

  await waitFor(() => {
    expect(posts(log)).toEqual([
      { method: "POST", path: messagesPath, body: { text: "Split the lexer.", client: CHAT_CLIENT } },
    ]);
  });
  expect(log.readsOf(projectChatPath())).toBeGreaterThan(0);
  expect(log.readsOf(projectEventsPath(0))).toBe(1);
  expect(log.paths.filter((path) => path.includes("/tasks/"))).toEqual([]);
});

it("puts a refused message back in the composer, and opens its notice", async () => {
  const user = userEvent.setup();
  const log = logOf(TEXT_LOG);
  log.replies[`POST ${MESSAGES_PATH}`] = refused(409, "turn-running");
  await renderPanel(log);

  await user.type(await findComposer(), "Split the lexer.{Enter}");

  await waitFor(() => {
    expect(composer().value).toBe("Split the lexer.");
  });
  expect(posts(log)).toHaveLength(1);
  expect(notices()).toEqual([
    expect.objectContaining({
      form: "failure",
      title: "The message to chat 2 of SAGA-3 was not sent.",
      line: "Chat 2 stops for a restart. Write to the new chat when it opens.",
      words: ["daemon/turn-running · refused: turn-running"],
    }),
  ]);
});

/** The labels of Stop and Send of the composer, in page order. */
function composerButtons(): (string | null)[] {
  return screen.queryAllByRole("button", { name: /^(Stop generating|Send message)$/ }).map((one) => one.getAttribute("aria-label"));
}

const TURN_PLACEHOLDER = "Queue another message";

const IDLE_PLACEHOLDER = "Send a message...";

it.each<[string, readonly ChatEntry[]]>([
  ["runs", chatEntries([userMessage("Build.")])],
  ["waits at a request", PERMISSION_LOG.slice(0, 5)],
])("shows only Stop while a turn %s and the message input is empty, and Stop posts the cancel", async (_name, entries) => {
  const user = userEvent.setup();
  const log = writableLogOf(entries, CANCEL_PATH);
  await renderPanel(log);

  await user.click(await screen.findByRole("button", { name: "Stop generating" }));

  expect(composerButtons()).toEqual(["Stop generating"]);
  await waitFor(() => {
    expect(posts(log)).toEqual([{ method: "POST", path: CANCEL_PATH, body: { client: CHAT_CLIENT } }]);
  });
});

it("posts no cancel and keeps the text when Escape is pressed in the composer during a turn", async () => {
  const user = userEvent.setup();
  const log = writableLogOf(chatEntries([userMessage("Build.")]), CANCEL_PATH);
  await renderPanel(log);
  await screen.findByRole("button", { name: "Stop generating" });

  await user.type(composer(), "Split the lexer.{Escape}");
  await act(async () => {});

  expect(posts(log)).toEqual([]);
  expect(composer().value).toBe("Split the lexer.");
  expect(composerButtons()).toEqual(["Send message"]);
  expect(composer().placeholder).toBe(TURN_PLACEHOLDER);
});

it("moves the focus from Stop to the heading when a dictated phrase fills the input during a turn", async () => {
  installSpeech();
  onTestFinished(removeSpeech);
  await renderPanel(logOf(chatEntries([userMessage("Build.")])));
  (await screen.findByRole("button", { name: "Stop generating" })).focus();

  fireEvent.click(screen.getByRole("button", { name: "Voice input" }));
  act(() => {
    FakeRecognition.last().audioStart();
    FakeRecognition.last().results([{ text: "Split the lexer.", final: true }]);
  });

  await waitFor(() => {
    expect(composerButtons()).toEqual(["Send message"]);
  });
  expect(composer().value).toBe("Split the lexer.");
  expect(document.activeElement).toBe(heading());
});

const SPACES_AND_NEW_LINE = "  {Shift>}{Enter}{/Shift}";

it.each<[string, readonly ChatEntry[], string, string, string, boolean]>([
  ["an idle chat and an empty input", TEXT_LOG, IDLE_PLACEHOLDER, "", "Send message", true],
  ["an idle chat and a text", TEXT_LOG, IDLE_PLACEHOLDER, "Then test it.", "Send message", false],
  ["an idle chat and only spaces", TEXT_LOG, IDLE_PLACEHOLDER, "   ", "Send message", true],
  ["a turn and an empty input", chatEntries([userMessage("Build.")]), TURN_PLACEHOLDER, "", "Stop generating", false],
  ["a turn and a text", chatEntries([userMessage("Build.")]), TURN_PLACEHOLDER, "Then test it.", "Send message", false],
  ["a turn and only spaces and a new line", chatEntries([userMessage("Build.")]), TURN_PLACEHOLDER, SPACES_AND_NEW_LINE, "Stop generating", false],
  ["a turn at a request and an empty input", PERMISSION_LOG.slice(0, 5), TURN_PLACEHOLDER, "", "Stop generating", false],
  ["a turn at a request and a text", PERMISSION_LOG.slice(0, 5), TURN_PLACEHOLDER, "Then test it.", "Send message", false],
])("shows one button for %s", async (_case, entries, placeholder, typed, label, disabled) => {
  const user = userEvent.setup();
  await renderPanel(logOf(entries));
  await waitFor(() => {
    expect(composer().placeholder).toBe(placeholder);
  });

  if (typed !== "") {
    await user.type(composer(), typed);
  }

  expect(composerButtons()).toEqual([label]);
  expect(button(label).disabled).toBe(disabled);
});

it("changes Stop to Send at the first character during a turn, and back when the character is deleted", async () => {
  const user = userEvent.setup();
  await renderPanel(logOf(chatEntries([userMessage("Build.")])));
  await screen.findByRole("button", { name: "Stop generating" });

  await user.type(composer(), "T");

  expect(composerButtons()).toEqual(["Send message"]);
  expect(button("Send message").disabled).toBe(false);

  await user.keyboard("{Backspace}");

  expect(composerButtons()).toEqual(["Stop generating"]);
});

it("does nothing on Enter in an empty message input during a turn", async () => {
  const user = userEvent.setup();
  const log = writableLogOf(chatEntries([userMessage("Build.")]), CANCEL_PATH, MESSAGES_PATH);
  await renderPanel(log);
  await screen.findByRole("button", { name: "Stop generating" });

  await user.type(composer(), "{Enter}");
  await act(async () => {});

  expect(posts(log)).toEqual([]);
  expect(composer().value).toBe("");
  expect(composerButtons()).toEqual(["Stop generating"]);
});

it("moves focus from Send to the message input when a key press on Send sends the text during a turn", async () => {
  const user = userEvent.setup();
  const log = writableLogOf(chatEntries([userMessage("Build.")]), MESSAGES_PATH);
  await renderPanel(log);
  await screen.findByRole("button", { name: "Stop generating" });
  await user.type(composer(), "Then test it.");
  act(() => {
    button("Send message").focus();
  });

  await user.keyboard("{Enter}");

  await waitFor(() => {
    expect(posts(log)).toEqual([{ method: "POST", path: MESSAGES_PATH, body: { text: "Then test it.", client: CHAT_CLIENT } }]);
  });
  expect(composer().value).toBe("");
  expect(composerButtons()).toEqual(["Stop generating"]);
  expect(document.activeElement).toBe(composer());
});

it("moves focus from Stop to the heading when a refused send puts its text back during a turn", async () => {
  const user = userEvent.setup();
  const log = logOf(chatEntries([userMessage("Build.")]));
  const write = heldBack();
  log.replies[`POST ${MESSAGES_PATH}`] = write.reply;
  await renderPanel(log);
  await screen.findByRole("button", { name: "Stop generating" });
  await user.type(composer(), "Then test it.{Enter}");
  const stop = await screen.findByRole("button", { name: "Stop generating" });
  act(() => {
    stop.focus();
  });

  write.answer(refused(409, "turn-running"));

  await waitFor(() => {
    expect(composer().value).toBe("Then test it.");
  });
  expect(composerButtons()).toEqual(["Send message"]);
  expect(document.activeElement).toBe(heading());
});

function ownTurnStarts(log: ChatLogStub, after: number): void {
  log.answer(after, { cursor: after + 1, entries: chatEntries([background({ ownTurn: true })], after + 1) });
}

describe("with a background job and an own turn", () => {
  const ENDED = [userMessage("Build."), turnEnd()];

  it.each<[string, readonly ChatEvent[], string, readonly string[]]>([
    ["a job wait", [userMessage("Build."), background({ job: true }), turnEnd()], "Agent works", ["Send message"]],
    ["an own turn", [...ENDED, background({ job: true, ownTurn: true })], "Agent works", ["Stop generating"]],
    ["the end of both", [...ENDED, background({ job: true, ownTurn: true }), background()], "Needs you", ["Send message"]],
  ])("shows the state and the buttons of %s", async (_case, events, state, buttons) => {
    await renderPanel(logOf(chatEntries(events)));

    await waitFor(() => {
      expect(composerButtons()).toEqual(buttons);
    });
    expect(within(header()).getByText(state)).toBeTruthy();
  });

  it("shows the state of a job wait in a chat that is not marked, because the chat is busy", async () => {
    await renderPanel(logOf(chatEntries([userMessage("Build."), background({ job: true }), turnEnd()])), { marked: false });

    await screen.findByRole("button", { name: "Send message" });
    expect(within(header()).getByText("Agent works")).toBeTruthy();
  });

  it("sends a message during a job wait", async () => {
    const user = userEvent.setup();
    const entries = chatEntries([userMessage("Build."), background({ job: true }), turnEnd()]);
    const log = writableLogOf(entries, MESSAGES_PATH);
    await renderPanel(log);

    await user.type(await findComposer(), "Then test it.{Enter}");

    await waitFor(() => {
      expect(posts(log)).toEqual([{ method: "POST", path: MESSAGES_PATH, body: { text: "Then test it.", client: CHAT_CLIENT } }]);
    });
  });

  it("keeps the buttons of a request when its own turn ends, and posts the answer", async () => {
    const user = userEvent.setup();
    const log = writableLogOf(chatEntries([
      ...ENDED,
      background({ ownTurn: true }),
      permissionRequest("r1", { toolCallId: "t1", title: "pnpm build", kind: "execute" }, BASH_OPTIONS),
      background(),
    ]), PERMISSION_PATH);
    await renderPanel(log);

    await user.click(await findPermissionOption("Yes"));

    await waitFor(() => {
      expect(posts(log)).toEqual([
        { method: "POST", path: PERMISSION_PATH, body: { optionId: "allow-once", client: CHAT_CLIENT } },
      ]);
    });
    expect(within(header()).getByText("Needs you")).toBeTruthy();
  });

  it("posts the cancel from Stop in an own turn", async () => {
    const user = userEvent.setup();
    const log = writableLogOf(chatEntries([...ENDED, background({ ownTurn: true })]), CANCEL_PATH);
    await renderPanel(log);

    await user.click(await screen.findByRole("button", { name: "Stop generating" }));

    await waitFor(() => {
      expect(posts(log)).toEqual([{ method: "POST", path: CANCEL_PATH, body: { client: CHAT_CLIENT } }]);
    });
  });

  it("keeps focus on Send when an own turn starts, and Enter in the message input posts the message", async () => {
    const user = userEvent.setup();
    const log = writableLogOf(chatEntries(ENDED), MESSAGES_PATH);
    await renderPanel(log);
    await user.type(await findComposer(), "Then test it.");
    act(() => {
      button("Send message").focus();
    });

    ownTurnStarts(log, 2);

    await waitFor(() => {
      expect(composer().placeholder).toBe(TURN_PLACEHOLDER);
    });
    expect(composerButtons()).toEqual(["Send message"]);
    expect(document.activeElement).toBe(button("Send message"));
    act(() => {
      composer().focus();
    });
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(posts(log)).toEqual([{ method: "POST", path: MESSAGES_PATH, body: { text: "Then test it.", client: CHAT_CLIENT } }]);
    });
  });

  it("moves focus from Stop to the heading when an own turn ends", async () => {
    const log = logOf(chatEntries([...ENDED, background({ ownTurn: true })]));
    await renderPanel(log);
    const stop = await screen.findByRole("button", { name: "Stop generating" });
    act(() => {
      stop.focus();
    });

    log.answer(3, { cursor: 4, entries: chatEntries([background()], 4) });

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Stop generating" })).toBeNull();
    });
    expect(document.activeElement).toBe(heading());
    expect(composerButtons()).toEqual(["Send message"]);
  });

  it("keeps the text, an enabled Send and the focus on Send when an own turn ends", async () => {
    const user = userEvent.setup();
    const log = logOf(chatEntries([...ENDED, background({ ownTurn: true })]));
    await renderPanel(log);
    await screen.findByRole("button", { name: "Stop generating" });
    await user.type(composer(), "Then test it.");
    act(() => {
      button("Send message").focus();
    });

    log.answer(3, { cursor: 4, entries: chatEntries([background()], 4) });

    await waitFor(() => {
      expect(composer().placeholder).toBe(IDLE_PLACEHOLDER);
    });
    expect(composer().value).toBe("Then test it.");
    expect(composerButtons()).toEqual(["Send message"]);
    expect(button("Send message").disabled).toBe(false);
    expect(document.activeElement).toBe(button("Send message"));
  });

  it("moves focus from a control of a message to the heading when an own turn removes it", async () => {
    const log = logOf(TEXT_LOG);
    await renderPanel(log);
    const copy = await screen.findByRole("button", { name: "Copy" });
    act(() => {
      copy.focus();
    });

    ownTurnStarts(log, TEXT_LOG.length);

    await screen.findByRole("button", { name: "Stop generating" });
    expect(screen.queryByRole("button", { name: "Copy" })).toBeNull();
    expect(document.activeElement).toBe(heading());
  });

  it("leaves the focus alone when an own turn removes a control that the focus already left", async () => {
    const log = logOf(TEXT_LOG);
    await renderPanel(log);
    const copy = await screen.findByRole("button", { name: "Copy" });
    act(() => {
      copy.focus();
      copy.blur();
    });

    ownTurnStarts(log, TEXT_LOG.length);

    await screen.findByRole("button", { name: "Stop generating" });
    expect(document.activeElement).toBe(document.body);
  });

  it("moves focus from the item of an open menu of a message to the heading when an own turn removes it", async () => {
    const user = userEvent.setup();
    const log = logOf(TEXT_LOG);
    await renderPanel(log);
    const more = await screen.findByRole("button", { name: "More" });
    act(() => {
      more.focus();
    });
    await user.keyboard("{Enter}");
    const item = await screen.findByRole("menuitem", { name: "Export as Markdown" });
    await waitFor(() => {
      expect(document.activeElement).toBe(item);
    });

    ownTurnStarts(log, TEXT_LOG.length);

    await waitFor(() => {
      expect(item.isConnected).toBe(false);
    });
    expect(document.activeElement).toBe(heading());
  });

  it("moves focus to the heading when an own turn removes the control that an inactive window holds", async () => {
    const log = logOf(TEXT_LOG);
    await renderPanel(log);
    const copy = await screen.findByRole("button", { name: "Copy" });
    act(() => {
      copy.focus();
      copy.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    });

    ownTurnStarts(log, TEXT_LOG.length);

    await screen.findByRole("button", { name: "Stop generating" });
    expect(document.activeElement).toBe(heading());
  });

  it("moves focus to the heading from a control that sends `focusout` as it leaves, as Chrome does", async () => {
    const log = logOf(TEXT_LOG);
    await renderPanel(log);
    const copy = await screen.findByRole("button", { name: "Copy" });
    act(() => {
      copy.focus();
    });
    // eslint-disable-next-line @typescript-eslint/unbound-method -- the spy calls it with its own `this`
    const remove = Node.prototype.removeChild;
    vi.spyOn(Node.prototype, "removeChild").mockImplementation(function <T extends Node>(this: Node, child: T): T {
      if (child.contains(copy) && document.activeElement === copy) {
        copy.blur();
      }
      return remove.call(this, child) as T;
    });

    ownTurnStarts(log, TEXT_LOG.length);

    await screen.findByRole("button", { name: "Stop generating" });
    expect(document.activeElement).toBe(heading());
  });

  it("moves focus from Send to the message input when a key press sends the draft, before the message is in the log", async () => {
    const user = userEvent.setup();
    const log = logOf(chatEntries(ENDED));
    const write = heldBack();
    log.replies[`POST ${MESSAGES_PATH}`] = write.reply;
    await renderPanel(log);
    await user.type(await findComposer(), "Then test it.");
    act(() => {
      button("Send message").focus();
    });

    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(document.activeElement).toBe(composer());
    });
    expect(posts(log)).toHaveLength(1);
    write.answer(WRITTEN);
  });

  it("leaves focus in the empty message input when Stop takes the place of Send", async () => {
    const log = logOf(chatEntries(ENDED));
    await renderPanel(log);
    const input = await findComposer();
    act(() => {
      input.focus();
    });

    ownTurnStarts(log, 2);

    await screen.findByRole("button", { name: "Stop generating" });
    expect(document.activeElement).toBe(composer());
  });

  it("leaves focus in the empty message input when Stop leaves", async () => {
    const log = logOf(chatEntries([...ENDED, background({ ownTurn: true })]));
    await renderPanel(log);
    await screen.findByRole("button", { name: "Stop generating" });
    act(() => {
      composer().focus();
    });

    log.answer(3, { cursor: 4, entries: chatEntries([background()], 4) });

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Stop generating" })).toBeNull();
    });
    expect(document.activeElement).toBe(composer());
  });
});

it("opens a notice when the daemon refuses Stop", async () => {
  const user = userEvent.setup();
  const log = logOf(chatEntries([userMessage("Build.")]));
  log.replies[`POST ${CANCEL_PATH}`] = refused(400, "malformed-request");
  await renderPanel(log);

  await user.click(await screen.findByRole("button", { name: "Stop generating" }));

  await waitFor(() => {
    expect(notices()).toEqual([
      expect.objectContaining({
        title: "The turn of chat 2 of SAGA-3 did not stop.",
        line: "The daemon refused it, so nothing changed in the chat. Its own words are below.",
      }),
    ]);
  });
});

it("posts the message on Enter during a turn, and clears the composer", async () => {
  const user = userEvent.setup();
  const log = writableLogOf(chatEntries([userMessage("Build.")]), MESSAGES_PATH);
  await renderPanel(log);

  await user.type(await findComposer(), "Then test it.{Enter}");

  await waitFor(() => {
    expect(posts(log)).toEqual([{ method: "POST", path: MESSAGES_PATH, body: { text: "Then test it.", client: CHAT_CLIENT } }]);
  });
  expect(composer().value).toBe("");
});

it("asks to queue another message during a turn, and to send a message after it", async () => {
  const log = logOf(chatEntries([userMessage("Build.")]));
  await renderPanel(log);
  expect((await findComposer()).placeholder).toBe(TURN_PLACEHOLDER);

  log.answer(1, { cursor: 2, entries: chatEntries([turnEnd()], 2) });

  await waitFor(() => {
    expect(composer().placeholder).toBe(IDLE_PLACEHOLDER);
  });
  expect(composerButtons()).toEqual(["Send message"]);
});

it("keeps a permission request open to an answer after a message that comes during it", async () => {
  const user = userEvent.setup();
  const log = writableLogOf(PERMISSION_LOG.slice(0, 5), PERMISSION_PATH);
  await renderPanel(log);
  await findPermissionOption("Yes");

  log.answer(5, { cursor: 6, entries: chatEntries([userMessage("Use the other script.")], 6) });
  expect(await screen.findByText("Use the other script.")).toBeTruthy();
  await user.click(await findPermissionOption("Yes"));

  await waitFor(() => {
    expect(posts(log)).toEqual([{ method: "POST", path: PERMISSION_PATH, body: { optionId: "allow-once", client: CHAT_CLIENT } }]);
  });
});

/** A host that shows chat 2 of SAGA-3, and chat 3 after a click on Other chat. */
function TwoChats(): ReactNode {
  const [chat, setChat] = useState(2);
  return (
    <>
      <button type="button" onClick={() => { setChat(chat === 2 ? 3 : 2); }}>Other chat</button>
      <ChatPanel tag="SAGA" task="SAGA-3" chat={chat} marked onClose={() => {}} />
    </>
  );
}

/** Chat 2 with the log of the stub, and chat 3 with a short log, in a host that shows one of them. */
async function renderTwoChats(log: ChatLogStub, { strict = false }: { strict?: boolean } = {}): Promise<void> {
  log.replies[chatPath(3)] = successReply(chatRecord({ chat: 3, step: "review", seq: 1 }));
  log.serve(0, { cursor: 1, entries: chatEntries([userMessage("Review the parser."), turnEnd()]) }, 3);
  await renderPanel(log, { host: <TwoChats />, strict });
}

/** Shows the other chat, and waits for a text of its log. */
async function showOtherChat(user: ReturnType<typeof userEvent.setup>, text: string): Promise<void> {
  await user.click(screen.getByRole("button", { name: "Other chat" }));
  expect(await screen.findByText(text)).toBeTruthy();
}

it("keeps the draft of a chat when its host shows another chat and comes back", async () => {
  const user = userEvent.setup();
  await renderTwoChats(logOf(TEXT_LOG));
  await user.type(await findComposer(), "Rename the tests too.");

  await showOtherChat(user, "Review the parser.");
  expect(composer().value).toBe("");

  await showOtherChat(user, "Rename the parser module.");
  await waitFor(() => {
    expect(composer().value).toBe("Rename the tests too.");
  });
});

it("keeps a message that the daemon refuses after its chat closed, and shows it when the chat opens again", async () => {
  const user = userEvent.setup();
  const log = logOf(TEXT_LOG);
  const write = heldBack();
  log.replies[`POST ${MESSAGES_PATH}`] = write.reply;
  await renderTwoChats(log);
  await user.type(await findComposer(), "Split the lexer.{Enter}");
  await waitFor(() => {
    expect(posts(log)).toHaveLength(1);
  });
  await showOtherChat(user, "Review the parser.");

  write.answer(refused(400, "malformed-request"));

  await waitFor(() => {
    expect(notices()).toEqual([expect.objectContaining({ title: "The message to chat 2 of SAGA-3 was not sent." })]);
  });
  expect(composer().value).toBe("");
  await showOtherChat(user, "Rename the parser module.");
  await waitFor(() => {
    expect(composer().value).toBe("Split the lexer.");
  });
});

it("puts a message that the daemon refuses in front of the text of a composer of its chat that opened after the send", async () => {
  const user = userEvent.setup();
  const log = logOf(TEXT_LOG);
  const write = heldBack();
  log.replies[`POST ${MESSAGES_PATH}`] = write.reply;
  await renderTwoChats(log);
  await user.type(await findComposer(), "Split the lexer.{Enter}");
  await waitFor(() => {
    expect(posts(log)).toHaveLength(1);
  });
  await showOtherChat(user, "Review the parser.");
  await showOtherChat(user, "Rename the parser module.");
  await user.type(composer(), "Then test it.");

  write.answer(refused(400, "malformed-request"));

  await waitFor(() => {
    expect(composer().value).toBe("Split the lexer.\nThen test it.");
  });
});

it("posts the option of a clicked button, locks the buttons, and announces the answer with focus on the message field when the log closes the request", async () => {
  const user = userEvent.setup();
  const log = writableLogOf(PERMISSION_LOG.slice(0, 5), PERMISSION_PATH);
  await renderPanel(log);

  await user.click(await findPermissionOption("Yes"));

  await waitFor(() => {
    expect(posts(log)).toEqual([
      { method: "POST", path: PERMISSION_PATH, body: { optionId: "allow-once", client: CHAT_CLIENT } },
    ]);
  });
  expect(optionsDisabled()).toEqual([true, true, true]);

  log.answer(5, { cursor: 6, entries: chatEntries([permissionResolved("r1", { outcome: "selected", optionId: "allow-once" })], 6) });

  expect(await screen.findByText("Answered: Yes.")).toBeTruthy();
  expect(screen.queryByRole("region", REQUEST_PANEL)).toBeNull();
  expect(document.activeElement).toBe(composer());
  await frame();
  expect(spoken()).toEqual(["Answered: Yes."]);
});

it("closes a request that is already answered, with no write, and moves focus from its buttons to the message field", async () => {
  const log = logOf(PERMISSION_LOG.slice(0, 5));
  await renderPanel(log);
  const yes = await findPermissionOption("Yes");
  act(() => {
    yes.focus();
  });

  log.answer(5, {
    cursor: 6,
    entries: chatEntries([
      { kind: "permission-resolved", request: "r1", outcome: { outcome: "selected", optionId: "reject" }, client: "app-0a1b2c3d" },
    ], 6),
  });

  expect(await screen.findByText("Answered: No.")).toBeTruthy();
  expect(screen.queryByRole("group", { name: PERMISSION_GROUP })).toBeNull();
  expect(posts(log)).toEqual([]);
  expect(document.activeElement).toBe(composer());
  await frame();
  expect(spoken()).toEqual(["Answered: No."]);
});

it("announces nothing and keeps focus when a request closes while focus is outside the request panel", async () => {
  const log = logOf(PERMISSION_LOG.slice(0, 5));
  await renderPanel(log);
  await findPermissionOption("Yes");
  act(() => {
    heading().focus();
  });

  log.answer(5, { cursor: 6, entries: chatEntries([permissionResolved("r1", { outcome: "selected", optionId: "reject" })], 6) });

  expect(await screen.findByText("Answered: No.")).toBeTruthy();
  expect(screen.queryByRole("region", REQUEST_PANEL)).toBeNull();
  expect(document.activeElement).toBe(heading());
  await frame();
  expect(spoken()).toEqual([]);
});

it("opens the warning notice for an answer that came too late, and keeps the buttons locked until the log closes the request", async () => {
  const user = userEvent.setup();
  const log = logOf(PERMISSION_LOG.slice(0, 5));
  log.replies[`POST ${PERMISSION_PATH}`] = refused(409, "already-answered");
  await renderPanel(log);

  await user.click(await findPermissionOption("Yes"));

  await waitFor(() => {
    expect(notices()).toEqual([
      expect.objectContaining({
        form: "warning",
        title: "Your answer to chat 2 of SAGA-3 was not used.",
        line: "The request was already closed: it was answered, cancelled or ended. "
          + "The chat shows the outcome.",
      }),
    ]);
  });
  expect(optionsDisabled()).toEqual([true, true, true]);
  expect(within(permissionGroup()).queryByRole("alert")).toBeNull();

  log.answer(5, { cursor: 6, entries: chatEntries([permissionResolved("r1", { outcome: "selected", optionId: "reject" })], 6) });

  expect(await screen.findByText("Answered: No.")).toBeTruthy();
  expect(screen.queryByRole("group", { name: PERMISSION_GROUP })).toBeNull();
});

it("shows Not sent and makes the buttons active again when the daemon refuses an answer, and opens its notice", async () => {
  const user = userEvent.setup();
  const log = logOf(PERMISSION_LOG.slice(0, 5));
  log.replies[`POST ${PERMISSION_PATH}`] = refused(400, "malformed-request");
  await renderPanel(log);

  await user.click(await findPermissionOption("Yes"));

  expect((await within(permissionGroup()).findByRole("alert")).textContent).toBe("Not sent. The notice gives the reason.");
  expect(optionsDisabled()).toEqual([false, false, false]);
  expect(notices()).toEqual([
    expect.objectContaining({
      form: "failure",
      title: "The answer to chat 2 of SAGA-3 was not sent.",
      line: "The daemon refused it, so nothing changed in the chat. Its own words are below.",
    }),
  ]);
});

it("shows the kit Deny of a request with no reject option, and writes nothing for it", async () => {
  const user = userEvent.setup();
  const log = logOf(chatEntries([
    userMessage("Fetch the page."),
    permissionRequest("p1", { toolCallId: "t1", title: "Fetch the page", kind: "fetch" }, [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
    ]),
  ]));
  await renderPanel(log);
  const group = await screen.findByRole("group", { name: "Claude asks for permission Fetch the page" });

  await user.click(within(group).getByRole("button", { name: "Deny" }));

  expect((await within(group).findByRole("alert")).textContent).toBe(
    "This request has no option for this answer. To end it, stop the turn with the Stop generating button. The button shows when the message field is empty.",
  );
  expect(posts(log)).toEqual([]);
});

const QUESTIONS_PATH = `${chatPath()}/questions/r3`;

it.each<[string, readonly ChatEntry[], string]>([
  ["on a tool", QUESTIONS_LOG.slice(0, 4), RELEASE_LABEL],
  ["with no tool", FORM_LOG.slice(0, 2), FORM_LABEL],
])("names an open question %s by the message, then by the rule of its kit form", async (_name, entries, label) => {
  await renderPanel(logOf(entries));

  expect(await screen.findByRole("group", { name: formGroupName(label) })).toBeTruthy();
  expect(screen.getByText(FORM_RULE)).toBeTruthy();
});

it("answers a question with no fields and no tool with Accept, with no rule, and shows Answered when the log closes it", async () => {
  const user = userEvent.setup();
  const path = `${chatPath()}/questions/r6`;
  const log = writableLogOf(CONFIRM_LOG.slice(0, 2), path);
  await renderPanel(log);
  const group = await screen.findByRole("group", { name: "Publish the preview to the team?" });

  expect(optionNames(group)).toEqual(["Accept", "Decline"]);
  expect(screen.queryByText(FORM_RULE)).toBeNull();
  await user.click(within(group).getByRole("button", { name: "Accept" }));

  await waitFor(() => {
    expect(posts(log)).toEqual([{ method: "POST", path, body: { action: "accept", content: {}, client: CHAT_CLIENT } }]);
  });

  log.answer(2, { cursor: 3, entries: chatEntries([CONFIRM_LOG[2]!.event], 3) });

  expect(await screen.findByText("Answered.")).toBeTruthy();
});

it("declines a question with no fields on a tool with Decline, with no rule", async () => {
  const user = userEvent.setup();
  const path = `${chatPath()}/questions/q2`;
  const log = writableLogOf(chatEntries([
    userMessage("Publish the preview."),
    toolCall({ toolCallId: "t2", title: "Publish", kind: "execute", status: "pending" }),
    questionRequest("q2", { toolCallId: "t2", message: "Publish to the team?", requestedSchema: { type: "object", properties: {} } }),
  ]), path);
  await renderPanel(log);
  const group = await screen.findByRole("group", { name: "Publish to the team?" });

  expect(optionNames(group)).toEqual(["Accept", "Decline"]);
  expect(screen.queryByText(FORM_RULE)).toBeNull();
  await user.click(within(group).getByRole("button", { name: "Decline" }));

  await waitFor(() => {
    expect(posts(log)).toEqual([{ method: "POST", path, body: { action: "decline", client: CHAT_CLIENT } }]);
  });
});

it("posts the answers of the kit form of a question on a tool", async () => {
  const user = userEvent.setup();
  const log = writableLogOf(QUESTIONS_LOG.slice(0, 4), QUESTIONS_PATH);
  await renderPanel(log);
  const group = await screen.findByRole("group", { name: RELEASE_GROUP });

  await user.click(within(group).getByRole("button", { name: /^2\.0\.0/ }));
  await user.click(within(group).getByRole("button", { name: /^lint/ }));
  await user.click(within(group).getByRole("button", { name: /^test/ }));
  await user.click(within(group).getByRole("button", { name: "Send" }));

  await waitFor(() => {
    expect(posts(log)).toEqual([
      {
        method: "POST",
        path: QUESTIONS_PATH,
        body: { action: "accept", content: { question_0: "2.0.0", question_1: ["lint", "test"] }, client: CHAT_CLIENT },
      },
    ]);
  });
});

it("posts a decline for Dismiss", async () => {
  const user = userEvent.setup();
  const log = writableLogOf(QUESTIONS_LOG.slice(0, 4), QUESTIONS_PATH);
  await renderPanel(log);

  await user.click(within(await screen.findByRole("group", { name: RELEASE_GROUP })).getByRole("button", { name: "Dismiss" }));

  await waitFor(() => {
    expect(posts(log)).toEqual([{ method: "POST", path: QUESTIONS_PATH, body: { action: "decline", client: CHAT_CLIENT } }]);
  });
});

it("posts the answer of a question with no tool, and moves focus from its form to the message field when the log closes it", async () => {
  const user = userEvent.setup();
  const path = `${chatPath()}/questions/r4`;
  const log = writableLogOf(REFUSAL_LOG.slice(0, 2), path);
  await renderPanel(log);
  const group = await screen.findByRole("group", { name: REFUSAL_GROUP });

  await user.click(within(group).getByRole("button", { name: /^Retry with Model B/ }));
  await user.click(within(group).getByRole("button", { name: "Send" }));

  await waitFor(() => {
    expect(posts(log)).toEqual([
      { method: "POST", path, body: { action: "accept", content: { choice: "retry_fallback" }, client: CHAT_CLIENT } },
    ]);
  });
  expect(group.contains(document.activeElement)).toBe(true);

  log.answer(2, { cursor: 3, entries: chatEntries([REFUSAL_LOG[2]!.event], 3) });

  expect(await screen.findByText("Answered: retry_fallback.")).toBeTruthy();
  expect(screen.queryByRole("group", { name: REFUSAL_GROUP })).toBeNull();
  expect(document.activeElement).toBe(composer());
});

it("shows the kit text for a bad number and posts nothing, then posts the fixed answer", async () => {
  const user = userEvent.setup();
  const path = `${chatPath()}/questions/r5`;
  const log = writableLogOf(FORM_LOG.slice(0, 2), path);
  await renderPanel(log);
  const group = await screen.findByRole("group", { name: FORM_GROUP });
  await user.click(within(group).getByRole("button", { name: "Yes" }));
  const retries = within(group).getByRole("textbox", { name: "Retries" });

  await user.type(retries, "9");
  await user.click(within(group).getByRole("button", { name: "Send" }));

  expect((await within(group).findByRole("alert")).textContent).toBe("Retries: type a whole number from 1 to 5.");
  expect(posts(log)).toEqual([]);

  await user.clear(retries);
  await user.type(retries, "3");
  await user.click(within(group).getByRole("button", { name: "Send" }));

  await waitFor(() => {
    expect(posts(log)).toEqual([
      { method: "POST", path, body: { action: "accept", content: { confirm: true, retries: 3 }, client: CHAT_CLIENT } },
    ]);
  });
});

it("keeps the text of an open question form when the log changes", async () => {
  const user = userEvent.setup();
  const log = logOf(FORM_LOG.slice(0, 2));
  await renderPanel(log);
  const group = await screen.findByRole("group", { name: FORM_GROUP });
  await user.type(within(group).getByRole("textbox", { name: "Retries" }), "4");

  log.answer(2, { cursor: 3, entries: chatEntries([textChunk("Waiting for the form.")], 3) });

  expect(await screen.findByText("Waiting for the form.")).toBeTruthy();
  expect(within(group).getByRole<HTMLTextAreaElement>("textbox", { name: "Retries" }).value).toBe("4");
});

it("answers the open question of a tool whose permission closed, under the question and not under the permission", async () => {
  const user = userEvent.setup();
  const path = `${chatPath()}/questions/q1`;
  const log = writableLogOf(chatEntries([
    userMessage("Deploy the preview."),
    permissionRequest("p1", { toolCallId: "t1", title: "Deploy", kind: "execute" }, [
      { optionId: "allow", name: "Allow", kind: "allow_once" },
    ]),
    permissionResolved("p1", { outcome: "selected", optionId: "allow" }),
    questionRequest("q1", {
      toolCallId: "t1",
      message: "Which host?",
      requestedSchema: { type: "object", properties: { host: { type: "string", enum: ["preview", "staging"] } } },
    }),
  ]), path);
  await renderPanel(log);

  const group = await screen.findByRole("group", { name: formGroupName("Which host?") });
  expect(screen.getByText("Answered: Allow.")).toBeTruthy();
  expect(screen.queryByText(PERMISSION_WAITING)).toBeNull();
  expect(within(requestPanel()).getByText("Claude asks a question")).toBeTruthy();
  await user.click(within(group).getByRole("button", { name: "staging" }));
  await user.click(within(group).getByRole("button", { name: "Send" }));

  await waitFor(() => {
    expect(posts(log)).toEqual([
      { method: "POST", path, body: { action: "accept", content: { host: "staging" }, client: CHAT_CLIENT } },
    ]);
  });
});

describe("a Codex chat", () => {
  const CODEX = { agent: "codex" } as const;

  /** A daemon with the record of a Codex chat whose log holds the entries, which takes a write to each path. */
  function codexLogOf(entries: readonly ChatEntry[], ...paths: string[]): ChatLogStub {
    const log = logOf(entries, CODEX);
    for (const path of paths) {
      log.replies[`POST ${path}`] = WRITTEN;
    }
    return log;
  }

  const QUESTION_GROUP = formGroupName("Codex needs your input to continue.");

  const HOST_QUESTION = "Which host should the deploy use?";

  it("shows a command in a terminal with each part of its output, under the heading of Codex", async () => {
    const user = userEvent.setup();
    await renderPanel(codexLogOf(CODEX_COMMAND_LOG));

    expect(await screen.findByRole("heading", { level: 2, name: "Codex · build" })).toBeTruthy();
    await user.click(await screen.findByRole("button", { name: "1 tool call" }));

    const terminal = document.querySelector<HTMLElement>('[data-slot="terminal-block"]')!;
    expect(within(terminal).getByText(LOOP_COMMAND)).toBeTruthy();
    expect(["line 1", "line 2", "line 3"].map((line) => within(terminal).getByText(line))).toHaveLength(3);
    expect(within(terminal).getByText("exit 0")).toBeTruthy();
  });

  it("shows a read and a search with their output and no exit code, and No output. for a search with none", async () => {
    const user = userEvent.setup();
    await renderPanel(codexLogOf(CODEX_READ_LOG));

    await user.click(await screen.findByRole("button", { name: "3 tool calls" }));
    for (const name of [
      `Used tool: Read file '${CODEX_FOLDER}/notes.txt'`,
      "Used tool: Search for 'beta' in notes.txt",
      "Failed tool: Search for 'omega' in notes.txt",
    ]) {
      await user.click(screen.getByRole("button", { name }));
    }

    expect(screen.getByText("alpha build beta deploy gamma review")).toBeTruthy();
    expect(screen.getByText("2:beta deploy")).toBeTruthy();
    expect(screen.getAllByText("Result:")).toHaveLength(2);
    expect(screen.getByText("No output.")).toBeTruthy();
    expect(screen.queryByText(/exit_code/)).toBeNull();
  });

  it("shows the diffs of an edit, with the file names in the chat folder", async () => {
    const user = userEvent.setup();
    await renderPanel(codexLogOf(CODEX_EDIT_LOG));

    await user.click(await screen.findByRole("button", { name: "1 tool call" }));

    expect(screen.getByRole("button", { name: "Used tool: Editing files" })).toBeTruthy();
    expect(screen.getByText("notes.txt")).toBeTruthy();
    expect(screen.getByText("beta deploy").previousElementSibling?.textContent).toBe("−");
    expect(screen.getByText("beta release").previousElementSibling?.textContent).toBe("+");
    expect(screen.getByText("todo.txt")).toBeTruthy();
    expect(screen.getByText("check the build").previousElementSibling?.textContent).toBe("+");
  });

  it("shows the options of a permission request, posts the chosen one, and shows the answer when the log closes the request", async () => {
    const user = userEvent.setup();
    const path = `${chatPath()}/permissions/${PERMISSION_REQUEST}`;
    const log = codexLogOf(CODEX_PERMISSION_LOG.slice(0, 8), path);
    await renderPanel(log);
    const group = await screen.findByRole("group", { name: `Codex asks for permission ${WRITE_COMMAND}` });

    expect(optionNames(group)).toEqual([
      "Yes, proceed",
      `Yes, and don't ask again for commands that start with \`${WRITE_COMMAND}\``,
      "No, and tell Codex what to do differently",
    ]);
    await user.click(within(group).getByRole("button", { name: "Yes, proceed" }));

    await waitFor(() => {
      expect(posts(log)).toEqual([{ method: "POST", path, body: { optionId: "allow_once", client: CHAT_CLIENT } }]);
    });

    log.answer(8, { cursor: 9, entries: chatEntries([CODEX_PERMISSION_LOG[8]!.event], 9) });

    expect(await screen.findByText("Answered: Yes, proceed.")).toBeTruthy();
  });

  it("shows a question with no tool, with its header, its two choices and the free text, and enables Send after a choice alone", async () => {
    const user = userEvent.setup();
    await renderPanel(codexLogOf(CODEX_QUESTION_LOG.slice(0, 5)));
    const group = await screen.findByRole("group", { name: QUESTION_GROUP });
    const host = within(group).getByRole("group", { name: HOST_QUESTION });

    expect(within(host).getByText("Host")).toBeTruthy();
    expect(optionNames(host)).toEqual(["previewUse the preview host.", "stagingUse the staging host."]);
    expect(within(host).getByRole("textbox", { name: HOST_QUESTION }).getAttribute("placeholder")).toBe("Or type an answer");
    expect(screen.queryByRole("button", { name: /tool/ })).toBeNull();
    expect(button("Send").disabled).toBe(true);

    await user.click(within(host).getByRole("button", { name: /^preview/ }));

    expect(button("Send").disabled).toBe(false);
  });

  it("sends typed text alone as the Other choice and a note, and moves focus to the message field, and the answer line shows the text", async () => {
    const user = userEvent.setup();
    const path = `${chatPath()}/questions/${QUESTION_REQUEST}`;
    const log = codexLogOf(CODEX_QUESTION_LOG.slice(0, 5), path);
    await renderPanel(log);
    const group = await screen.findByRole("group", { name: QUESTION_GROUP });

    await user.type(within(group).getByRole("textbox", { name: HOST_QUESTION }), "the canary host");
    await user.click(within(group).getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(posts(log)).toEqual([
        {
          method: "POST",
          path,
          body: { action: "accept", content: { host: "None of the above", host_note: "the canary host" }, client: CHAT_CLIENT },
        },
      ]);
    });

    log.answer(5, { cursor: 6, entries: chatEntries([CODEX_QUESTION_LOG[5]!.event], 6) });

    expect(await screen.findByText("Answered: the canary host.")).toBeTruthy();
    expect(screen.queryByRole("group", { name: QUESTION_GROUP })).toBeNull();
    expect(document.activeElement).toBe(composer());
    expect(screen.queryByText(/tool: other/)).toBeNull();
  });

  const ASYNC_GROUP = `${CODEX_ASYNC_MESSAGE} ${FORM_RULE}`;

  const ASYNC_PATH = `${chatPath()}/questions/${ASYNC_QUESTION_REQUEST}`;

  /** The async question is open, and Codex has sent nothing after it. */
  const ASYNC_ASKED = CODEX_ASYNC_QUESTION_LOG.slice(0, 4);

  it("keeps an async question in the request panel while Codex works, with a typed answer, and posts the answer", async () => {
    const user = userEvent.setup();
    const log = codexLogOf(ASYNC_ASKED, ASYNC_PATH);
    await renderPanel(log);
    const group = await screen.findByRole("group", { name: ASYNC_GROUP });
    const chat = screen.getByRole("log");

    expect(within(requestPanel()).getByText(CODEX_ASYNC_MESSAGE)).toBeTruthy();
    expect(within(chat).getByText(QUESTION_WAITING)).toBeTruthy();
    expect(within(chat).queryByRole("button", { name: "Send" })).toBeNull();
    await user.type(within(group).getByRole("textbox", { name: HOST_QUESTION }), "the canary host");

    log.answer(4, { cursor: 9, entries: CODEX_ASYNC_QUESTION_LOG.slice(4, 9) });

    expect(await within(chat).findByText("While you choose, I’ll read the notes.")).toBeTruthy();
    expect(within(chat).getByRole("button", { name: "2 tool calls" })).toBeTruthy();
    expect(requestPanel().contains(group)).toBe(true);
    expect(within(group).getByRole<HTMLTextAreaElement>("textbox", { name: HOST_QUESTION }).value).toBe("the canary host");
    await user.click(within(group).getByRole("button", { name: "Send" }));

    await waitFor(() => {
      expect(posts(log)).toEqual([
        {
          method: "POST",
          path: ASYNC_PATH,
          body: { action: "accept", content: { host: "None of the above", host_note: "the canary host" }, client: CHAT_CLIENT },
        },
      ]);
    });
  });

  it("announces the answer of an async question with focus on the message field when the log closes it, and shows it in the chat", async () => {
    const user = userEvent.setup();
    const log = codexLogOf(CODEX_ASYNC_QUESTION_LOG.slice(0, 9), ASYNC_PATH);
    await renderPanel(log);
    const group = await screen.findByRole("group", { name: ASYNC_GROUP });
    await user.type(within(group).getByRole("textbox", { name: HOST_QUESTION }), "the canary host");
    await user.click(within(group).getByRole("button", { name: "Send" }));
    await waitFor(() => {
      expect(posts(log)).toHaveLength(1);
    });

    log.answer(9, { cursor: 10, entries: CODEX_ASYNC_QUESTION_LOG.slice(9, 10) });

    expect(await within(screen.getByRole("log")).findByText("Answered: the canary host.")).toBeTruthy();
    expect(screen.queryByRole("region", REQUEST_PANEL)).toBeNull();
    expect(document.activeElement).toBe(composer());
    await frame();
    expect(spoken()).toEqual(["Answered: the canary host."]);
  });

  it("removes an async question at the end of the turn with focus in the panel, and announces its result one time", async () => {
    const log = codexLogOf(CODEX_ASYNC_QUESTION_LOG.slice(0, 9));
    await renderPanel(log);
    const group = await screen.findByRole("group", { name: ASYNC_GROUP });
    act(() => {
      within(group).getByRole("textbox", { name: HOST_QUESTION }).focus();
    });

    log.answer(9, { cursor: 10, entries: chatEntries([turnEnd()], 10) });

    expect(await within(screen.getByRole("log")).findByText("The question ended with no answer.")).toBeTruthy();
    expect(screen.queryByRole("region", REQUEST_PANEL)).toBeNull();
    expect(document.activeElement).toBe(composer());
    await frame();
    expect(spoken().filter((words) => words === "The question ended with no answer.")).toHaveLength(1);
  });
});

describe("the request panel", () => {
  /** A permission request, then a question with no fields and no tool, both open. */
  const TWO_REQUESTS = chatEntries([
    ...PERMISSION_LOG.slice(0, 5).map(({ event }) => event),
    questionRequest("q1", { message: "Publish the preview to the team?", requestedSchema: { type: "object", properties: {} } }),
  ]);
  const ALLOWED = permissionResolved("r1", { outcome: "selected", optionId: "allow-once" });

  it("shows the oldest of two open requests with its count, and after its answer focuses the group of the next one", async () => {
    const user = userEvent.setup();
    const log = writableLogOf(TWO_REQUESTS, PERMISSION_PATH);
    await renderPanel(log);
    const panel = await screen.findByRole("region", { name: "Claude asks for permission 1 of 2" });

    expect(within(panel).getByText("1 of 2")).toBeTruthy();
    expect(within(panel).getByText("pnpm build", { selector: "p" })).toBeTruthy();
    expect(within(panel).queryByText("Publish the preview to the team?")).toBeNull();
    await user.click(within(panel).getByRole("button", { name: "Yes" }));
    await waitFor(() => {
      expect(posts(log)).toHaveLength(1);
    });

    log.answer(6, { cursor: 7, entries: chatEntries([ALLOWED], 7) });

    const next = await screen.findByRole("group", { name: "Publish the preview to the team?" });
    expect(screen.getByRole("region", { name: "Claude asks a question" }).contains(next)).toBe(true);
    expect(screen.queryByText("1 of 2")).toBeNull();
    expect(document.activeElement).toBe(next);
    expect(optionNames(next)).toEqual(["Accept", "Decline"]);
    await frame();
    expect(spoken()).toEqual(["Answered: Yes."]);
  });

  it("leaves focus outside the panel when the next request closes, also when StrictMode runs the effects of its form again", async () => {
    const user = userEvent.setup();
    const log = writableLogOf(TWO_REQUESTS, PERMISSION_PATH);
    await renderPanel(log, { strict: true });
    await user.click(await findPermissionOption("Yes"));
    log.answer(6, { cursor: 7, entries: chatEntries([ALLOWED], 7) });
    const next = await screen.findByRole("group", { name: "Publish the preview to the team?" });
    expect(document.activeElement).toBe(next);
    act(() => {
      heading().focus();
    });

    log.answer(7, { cursor: 8, entries: chatEntries([questionResolved("q1", { action: "accept", content: {} })], 8) });

    expect(await within(screen.getByRole("log")).findByText("Answered.")).toBeTruthy();
    expect(screen.queryByRole("region", REQUEST_PANEL)).toBeNull();
    expect(document.activeElement).toBe(heading());
    await frame();
    expect(spoken()).toEqual(["Answered: Yes."]);
  });

  it("focuses the group of the next request with no announcement when the shown request is asked again", async () => {
    const log = logOf(TWO_REQUESTS);
    await renderPanel(log);
    const yes = await findPermissionOption("Yes");
    act(() => {
      yes.focus();
    });

    log.answer(6, { cursor: 7, entries: chatEntries([PERMISSION_LOG[4]!.event], 7) });

    const next = await screen.findByRole("group", { name: "Publish the preview to the team?" });
    expect(screen.getByRole("region", { name: "Claude asks a question 1 of 2" }).contains(next)).toBe(true);
    expect(document.activeElement).toBe(next);
    await frame();
    expect(spoken()).toEqual([]);
  });

  it("names its section by the title and the count, and its body by the title, and Shift+Tab from the message field reaches its form", async () => {
    const user = userEvent.setup();
    await renderPanel(logOf(TWO_REQUESTS));
    const panel = await screen.findByRole("region", { name: "Claude asks for permission 1 of 2" });
    const body = within(panel).getByRole("group", { name: "Claude asks for permission" });

    expect(body.contains(permissionGroup())).toBe(true);
    expect(body.tabIndex).toBe(-1);
    act(() => {
      composer().focus();
    });
    await user.tab({ shift: true });

    expect(document.activeElement).toBe(within(permissionGroup()).getByRole("button", { name: "No" }));
  });

  it("gives a question no height limit of its own, and keeps the minimum height", async () => {
    await renderPanel(logOf(QUESTION_LOG.slice(0, 4)));
    const panel = await screen.findByRole("region", { name: "Claude asks a question" });

    expect([...panel.classList].filter((name) => name.startsWith("max-h-"))).toEqual([]);
    expect(panel.classList.contains("min-h-[min(8rem,50cqh)]")).toBe(true);
  });

  it("stops a permission request at half of the chat area", async () => {
    await renderPanel(logOf(PERMISSION_LOG.slice(0, 5)));
    const panel = await screen.findByRole("region", { name: "Claude asks for permission" });

    expect(panel.classList.contains("max-h-[50cqh]")).toBe(true);
  });

  it("leaves a strip of the chat area above the panel and the composer", async () => {
    await renderPanel(logOf(QUESTION_LOG.slice(0, 4)));
    const panel = await findRequestPanel();

    expect(panel.parentElement!.classList.contains("max-h-[calc(100cqh-clamp(3rem,25cqh,6rem))]")).toBe(true);
  });

  it("makes its body a tab stop while the body overflows", async () => {
    const resize = stubResizeObservers();
    await renderPanel(logOf(PERMISSION_LOG.slice(0, 5)));
    const body = within(await findRequestPanel()).getByRole("group", { name: "Claude asks for permission" });
    expect(body.tabIndex).toBe(-1);

    vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(900);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(400);
    resize.report(body);

    expect(body.tabIndex).toBe(0);
  });

  it("announces the result and focuses the message field when the request closes with focus on its overflowing body", async () => {
    const resize = stubResizeObservers();
    const log = logOf(PERMISSION_LOG.slice(0, 5));
    await renderPanel(log);
    const body = within(await findRequestPanel()).getByRole("group", { name: "Claude asks for permission" });
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(900);
    vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(400);
    resize.report(body);
    act(() => {
      body.focus();
    });
    expect(body.tabIndex).toBe(0);

    log.answer(5, { cursor: 6, entries: chatEntries([ALLOWED], 6) });

    expect(await within(screen.getByRole("log")).findByText("Answered: Yes.")).toBeTruthy();
    expect(screen.queryByRole("region", REQUEST_PANEL)).toBeNull();
    expect(document.activeElement).toBe(composer());
    await frame();
    expect(spoken()).toEqual(["Answered: Yes."]);
  });

  it("announces the result and focuses the group of the next request when the shown one closes with focus on its body", async () => {
    const user = userEvent.setup();
    const log = logOf(TWO_REQUESTS);
    await renderPanel(log);
    const panel = await findRequestPanel();
    await user.click(within(panel).getByText("pnpm build", { selector: "p" }));
    expect(document.activeElement).toBe(within(panel).getByRole("group", { name: "Claude asks for permission" }));

    log.answer(6, { cursor: 7, entries: chatEntries([ALLOWED], 7) });

    const next = await screen.findByRole("group", { name: "Publish the preview to the team?" });
    expect(document.activeElement).toBe(next);
    await frame();
    expect(spoken()).toEqual(["Answered: Yes."]);
  });

  it("shows the input of the tool of a permission request", async () => {
    const tool = { toolCallId: "t5", title: "mcp__notes__delete", kind: "other", status: "pending", rawInput: { path: "/notes/old.md" } };
    await renderPanel(logOf(chatEntries([userMessage("Clean the notes."), toolCall(tool), permissionRequest("r5", tool, BASH_OPTIONS)])));

    const panel = await findRequestPanel();
    expect(within(panel).getByText("mcp__notes__delete", { selector: "p" })).toBeTruthy();
    expect(within(panel).getByText(/"path": "\/notes\/old\.md"/).tagName).toBe("PRE");
    cleanup();

    await renderPanel(logOf(PERMISSION_LOG.slice(0, 5)));

    expect(within(await findRequestPanel()).getByText("pnpm build", { selector: "[data-slot='terminal-block'] span" })).toBeTruthy();
  });

  it("disables the controls of the request that takes the place of an answered one for a moment", async () => {
    const user = userEvent.setup();
    const log = writableLogOf(TWO_REQUESTS, PERMISSION_PATH, `${chatPath()}/questions/q1`);
    await renderPanel(log);
    const yes = await findPermissionOption("Yes");
    expect(yes.matches(":disabled")).toBe(false);
    await user.click(yes);
    log.answer(6, { cursor: 7, entries: chatEntries([ALLOWED], 7) });
    const next = await screen.findByRole("group", { name: "Publish the preview to the team?" });
    const accept = within(next).getByRole("button", { name: "Accept" });

    expect(accept.matches(":disabled")).toBe(true);
    await user.click(accept);
    await waitFor(() => {
      expect(accept.matches(":disabled")).toBe(false);
    });
    expect(posts(log)).toHaveLength(1);

    await user.click(accept);
    await waitFor(() => {
      expect(posts(log)).toHaveLength(2);
    });
  });

  it("enables the controls of a request that is open when the chat opens, and disables those of a later one for half a second", async () => {
    const log = logOf(PERMISSION_LOG.slice(0, 5));
    await renderPanel(log);
    expect((await findPermissionOption("Yes")).matches(":disabled")).toBe(false);
    vi.useFakeTimers();
    log.answer(5, { cursor: 6, entries: chatEntries([ALLOWED], 6) });
    await tick(0);
    expect(screen.queryByRole("region", REQUEST_PANEL)).toBeNull();
    await tick(5_000);

    log.answer(6, { cursor: 7, entries: chatEntries([TWO_REQUESTS[5]!.event], 7) });
    await tick(0);

    const accept = within(requestPanel()).getByRole("button", { name: "Accept" });
    expect(accept.matches(":disabled")).toBe(true);
    await tick(499);
    expect(accept.matches(":disabled")).toBe(true);
    await tick(1);
    expect(accept.matches(":disabled")).toBe(false);
  });

  it("keeps the controls of a request disabled for half a second also when it shows while the lock of a closed one runs", async () => {
    const log = logOf(PERMISSION_LOG.slice(0, 4));
    await renderPanel(log);
    expect(await screen.findByText("Build the app.")).toBeTruthy();
    vi.useFakeTimers();

    log.answer(4, { cursor: 5, entries: chatEntries([PERMISSION_LOG[4]!.event], 5) });
    await tick(0);
    expect(within(permissionGroup()).getByRole("button", { name: "Yes" }).matches(":disabled")).toBe(true);
    await tick(100);
    log.answer(5, { cursor: 6, entries: chatEntries([ALLOWED], 6) });
    await tick(0);
    expect(screen.queryByRole("region", REQUEST_PANEL)).toBeNull();
    await tick(300);
    log.answer(6, { cursor: 7, entries: chatEntries([TWO_REQUESTS[5]!.event], 7) });
    await tick(0);

    const accept = within(requestPanel()).getByRole("button", { name: "Accept" });
    await tick(300);
    expect(accept.matches(":disabled")).toBe(true);
    await tick(200);
    expect(accept.matches(":disabled")).toBe(false);
  });
});

const OPTIONS_PATH = `${chatPath()}/options`;

/** A turn that ended, after the first list of the options, in Accept edits. */
const MODE_LOG = chatEntries([
  optionsUpdate(modeOption("acceptEdits")),
  userMessage("Build."),
  textChunk("Built."),
  turnEnd(),
]);

const AUTO_LIST = optionsUpdate(modeOption("auto"));

const MODE_TRIGGER = { name: / mode…?$/ };

function modeTrigger(): HTMLElement {
  return screen.getByRole("button", MODE_TRIGGER);
}

/** Picks the value by its name in the mode menu. */
async function pickMode(user: ReturnType<typeof userEvent.setup>, name: string): Promise<void> {
  await user.click(await screen.findByRole("button", MODE_TRIGGER));
  await user.click(await screen.findByRole("menuitemradio", { name }));
}

const MODEL_TRIGGER = { name: /^Model: / };

function modelTrigger(): HTMLElement {
  return screen.getByRole("button", MODEL_TRIGGER);
}

/** Picks the value by its name in the model menu. */
async function pickModel(user: ReturnType<typeof userEvent.setup>, name: string): Promise<void> {
  await user.click(await screen.findByRole("button", MODEL_TRIGGER));
  await user.click(await screen.findByRole("menuitemradio", { name }));
}

/** Focuses the trigger, opens its menu with Enter, and waits for the focus in the menu named `menuName`. */
async function openFromKeyboard(
  user: ReturnType<typeof userEvent.setup>,
  trigger: { name: RegExp | string },
  menuName: string,
): Promise<HTMLElement> {
  const shown = await screen.findByRole("button", trigger);
  act(() => {
    shown.focus();
  });
  await user.keyboard("{Enter}");
  const menu = await screen.findByRole("menu", { name: menuName });
  await waitFor(() => {
    expect(menu.contains(document.activeElement)).toBe(true);
  });
  return menu;
}

/** The answer of the option route: the record with the `seq` of the log when the daemon answered. */
function optionAnswer(seq: number, diagnostics: Diagnostic[] = []) {
  return successReply(chatRecord({ seq }), diagnostics);
}

/** A held answer of the option route for the next pick. */
function holdPick(log: ChatLogStub) {
  const held = heldBack();
  log.replies[`POST ${OPTIONS_PATH}`] = held.reply;
  return held;
}

/** Gives the pending writes and the log reads time to land. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

/** Each text that the trigger shows from now on, one for each change. */
function watchTrigger(trigger: { name: RegExp } = MODE_TRIGGER): string[] {
  const seen: string[] = [screen.getByRole("button", trigger).textContent];
  const observer = new MutationObserver(() => {
    const text = screen.queryByRole("button", trigger)?.textContent;
    if (text !== undefined && text !== seen.at(-1)) {
      seen.push(text);
    }
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  onTestFinished(() => {
    observer.disconnect();
  });
  return seen;
}

function modeWords(): string[] {
  return spoken().filter((words) => words.startsWith("Mode:"));
}

it("shows the mode of the chat in the composer, and no picker for a log with no options", async () => {
  await renderPanel(logOf(MODE_LOG));

  const trigger = await screen.findByRole("button", { name: "Accept edits mode" });
  expect(composer().closest("form")?.contains(trigger)).toBe(true);
  cleanup();

  await renderPanel(logOf(TEXT_LOG));

  await findComposer();
  expect(screen.queryByRole("button", MODE_TRIGGER)).toBeNull();
});

it("puts the picker line under the card, after Send in the order of the page, with room for the focus ring", async () => {
  const user = userEvent.setup();
  await renderPanel(logOf(MODE_LOG));

  const trigger = await screen.findByRole("button", { name: "Accept edits mode" });
  const line = trigger.closest<HTMLElement>("[data-picker-line]")!;
  const card = composer().closest('[data-slot="aui_composer-shell"]')!;
  expect(card.contains(line)).toBe(false);
  expect(card.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(line.className).toContain("px-1");
  expect(line.className).toContain("pb-1");
  expect(trigger.className).toContain("px-1.5");
  expect(trigger.hasAttribute("aria-labelledby")).toBe(false);

  await user.type(composer(), "Test it.");
  act(() => {
    button("Send message").focus();
  });
  await user.tab();
  expect(document.activeElement).toBe(trigger);
});

it("puts the effort picker after the mode and the model in the line of a Claude chat", async () => {
  await renderPanel(logOf(chatEntries([optionsUpdate(effortOption("high"), modelOption("default"), modeOption("auto"))])));

  const line = (await screen.findByRole("button", { name: "High effort" })).closest<HTMLElement>("[data-picker-line]")!;
  expect(within(line).getAllByRole("button").map((trigger) => trigger.getAttribute("aria-label")))
    .toEqual(["Auto mode", "Model: Default", "High effort"]);
});

it.each([
  ["with another number", { tag: "SAGA", chat: 7 }],
  ["of another project", { tag: "ACME", chat: 2 }],
])("leaves a started chat %s alone when the composer of a project chat shows", async (_name, chat) => {
  const started = { ...chat, focus: true, words: "The chat started." };
  useUiStore.setState({ startedChat: started });
  onTestFinished(() => {
    useUiStore.setState({ startedChat: null });
  });
  const record = successReply(projectChatRecord({ seq: TEXT_LOG.length }));
  const log = stubChatLog({ [projectChatPath()]: record }, projectEventsPath);
  log.serve(0, { cursor: TEXT_LOG.length, entries: [...TEXT_LOG] });

  await renderPanel(log, { host: <ChatBody tag="SAGA" task={undefined} chat={2} headingRef={{ current: null }} /> });
  await findComposer();

  expect(useUiStore.getState().startedChat).toEqual(started);
  expect(spoken()).not.toContain("The chat started.");
});

it("offers the values of the agent without the hidden ones", async () => {
  const user = userEvent.setup();
  await renderPanel(logOf(MODE_LOG));

  await user.click(await screen.findByRole("button", MODE_TRIGGER));

  const menu = await screen.findByRole("menu", { name: "Mode" });
  const names = ["Manual", "Accept edits", "Auto", "Bypass permissions"];
  expect(within(menu).getAllByRole("menuitemradio")).toEqual(
    names.map((name) => within(menu).getByRole("menuitemradio", { name })),
  );
});

it("posts a pick with the client of the window, keeps Send on while it runs, and announces its mode one time after a message in it", async () => {
  const user = userEvent.setup();
  const log = writableLogOf(MODE_LOG, MESSAGES_PATH);
  const held = holdPick(log);
  await renderPanel(log);
  await user.type(await findComposer(), "Then test it.");
  const pickPost = { method: "POST", path: OPTIONS_PATH, body: { configId: "mode", value: "auto", client: CHAT_CLIENT } };

  await pickMode(user, "Auto");

  await waitFor(() => {
    expect(posts(log)).toEqual([pickPost]);
  });
  expect(modeTrigger().textContent).toBe("Auto mode…");
  expect(button("Send message").disabled).toBe(false);
  await user.type(composer(), "{Enter}");
  await waitFor(() => {
    expect(posts(log)).toEqual([
      pickPost,
      { method: "POST", path: MESSAGES_PATH, body: { text: "Then test it.", client: CHAT_CLIENT } },
    ]);
  });

  log.answer(4, { cursor: 5, entries: chatEntries([userMessage("Then test it.")], 5) });
  held.answer(optionAnswer(6));
  await settle();
  expect(modeTrigger().textContent).toBe("Auto mode…");
  log.answer(5, { cursor: 6, entries: chatEntries([AUTO_LIST], 6) });
  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Auto mode");
  });
  log.answer(6, { cursor: 8, entries: chatEntries([textChunk("Tested."), turnEnd()], 7) });

  expect(await screen.findByRole("button", { name: "Send message" })).toBeTruthy();
  await frame();
  expect(modeWords()).toEqual(["Mode: Auto"]);
});

it("keeps Auto… until the log reaches the seq of an answer that comes first, and announces Mode: Auto one time", async () => {
  const user = userEvent.setup();
  const log = logOf(MODE_LOG);
  const held = holdPick(log);
  await renderPanel(log);
  await screen.findByRole("button", MODE_TRIGGER);
  const seen = watchTrigger();

  await pickMode(user, "Auto");
  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Auto mode…");
  });
  held.answer(optionAnswer(6));
  await settle();
  log.answer(4, { cursor: 5, entries: chatEntries([agentUpdate({ sessionUpdate: "usage_update", used: 9 })], 5) });
  await settle();
  expect(modeTrigger().textContent).toBe("Auto mode…");

  log.answer(5, { cursor: 6, entries: chatEntries([AUTO_LIST], 6) });

  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Auto mode");
  });
  expect(seen).toEqual(["Accept edits mode", "Auto mode…", "Auto mode"]);
  await frame();
  expect(modeWords()).toEqual(["Mode: Auto"]);
});

it("ends the period at the answer when the log reaches its seq first, with one announcement", async () => {
  const user = userEvent.setup();
  const log = logOf(MODE_LOG);
  const held = holdPick(log);
  await renderPanel(log);

  await pickMode(user, "Auto");
  log.answer(4, { cursor: 5, entries: chatEntries([AUTO_LIST], 5) });
  await settle();
  expect(modeTrigger().textContent).toBe("Auto mode…");
  await frame();
  expect(modeWords()).toEqual([]);

  held.answer(optionAnswer(5));

  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Auto mode");
  });
  await frame();
  expect(modeWords()).toEqual(["Mode: Auto"]);
});

it.each(["answer", "log"] as const)(
  "announces Mode: Accept edits one time for a pick of Auto that the adapter keeps in Accept edits, with the %s first",
  async (first) => {
    const user = userEvent.setup();
    const log = logOf(MODE_LOG);
    const held = holdPick(log);
    await renderPanel(log);
    const kept = optionsUpdate(modeOption("acceptEdits"));

    await pickMode(user, "Auto");
    await settle();
    if (first === "answer") {
      held.answer(optionAnswer(5));
      await settle();
      log.answer(4, { cursor: 5, entries: chatEntries([kept], 5) });
    } else {
      log.answer(4, { cursor: 5, entries: chatEntries([kept], 5) });
      await settle();
      held.answer(optionAnswer(5));
    }

    await waitFor(() => {
      expect(modeTrigger().textContent).toBe("Accept edits mode");
    });
    await frame();
    expect(modeWords()).toEqual(["Mode: Accept edits"]);
  },
);

/** Resets the log while a pick is pending: the record is read again, and the new transcript reads the log from 0. */
async function resetDuringPick(log: ChatLogStub, user: ReturnType<typeof userEvent.setup>) {
  const held = holdPick(log);
  await pickMode(user, "Auto");
  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Auto mode…");
  });
  log.replies[chatPath()] = successReply(chatRecord({ seq: 4 }));
  log.answer(4, { reset: true, cursor: 0 });
  await readStarted(log, chatPath(), 2);
  await readStarted(log, eventsPath(0), 2);
  return held;
}

it("announces at the end of the period a mode that the log changes before the answer, in a transcript that mounts during the pick", async () => {
  const user = userEvent.setup();
  const log = logOf(MODE_LOG);
  await renderPanel(log);
  const held = await resetDuringPick(log, user);

  log.answer(0, { cursor: 4, entries: [...MODE_LOG] });
  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Auto mode…");
  });
  log.answer(4, { cursor: 5, entries: chatEntries([AUTO_LIST], 5) });
  await settle();
  await frame();
  expect(modeWords()).toEqual([]);

  held.answer(optionAnswer(5));

  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Auto mode");
  });
  await frame();
  expect(modeWords()).toEqual(["Mode: Auto"]);
});

it("announces later, one time, a mode that the log changes after the answer, in a transcript that mounts during the pick", async () => {
  const user = userEvent.setup();
  const log = logOf(MODE_LOG);
  await renderPanel(log);
  const held = await resetDuringPick(log, user);

  log.answer(0, { cursor: 4, entries: [...MODE_LOG] });
  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Auto mode…");
  });
  held.answer(optionAnswer(5));
  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Accept edits mode");
  });
  await frame();
  expect(modeWords()).toEqual([]);

  log.answer(4, { cursor: 5, entries: chatEntries([AUTO_LIST], 5) });

  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Auto mode");
  });
  await frame();
  expect(modeWords()).toEqual(["Mode: Auto"]);
});

it("starts no period in a transcript whose first view comes after the answer, and announces a later change one time", async () => {
  const user = userEvent.setup();
  const log = logOf(MODE_LOG);
  await renderPanel(log);
  const held = await resetDuringPick(log, user);
  held.answer(optionAnswer(5));
  await settle();

  log.answer(0, { cursor: 4, entries: [...MODE_LOG] });
  expect(await screen.findByRole("button", { name: "Accept edits mode" })).toBeTruthy();
  log.answer(4, { cursor: 5, entries: chatEntries([AUTO_LIST], 5) });

  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Auto mode");
  });
  await frame();
  expect(modeWords()).toEqual(["Mode: Auto"]);
});

it("announces nothing at the end of a period whose view has no mode option", async () => {
  const user = userEvent.setup();
  const log = logOf(MODE_LOG);
  const held = holdPick(log);
  await renderPanel(log);

  await pickMode(user, "Auto");
  await settle();
  log.answer(4, { cursor: 5, entries: chatEntries([optionsUpdate()], 5) });
  await waitFor(() => {
    expect(screen.queryByRole("button", MODE_TRIGGER)).toBeNull();
  });
  held.answer(optionAnswer(5));
  await settle();

  await frame();
  expect(modeWords()).toEqual([]);
});

it("announces the mode of a pick that succeeds and opens the notice of a later pick that fails", async () => {
  const user = userEvent.setup();
  const log = logOf(MODE_LOG);
  const held = holdPick(log);
  await renderPanel(log);
  await pickMode(user, "Auto");
  await waitFor(() => {
    expect(posts(log)).toHaveLength(1);
  });
  log.replies[`POST ${OPTIONS_PATH}`] = refusalReply(422, {
    kind: "daemon",
    code: "option-refused",
    message: "the agent refused \"default\" for \"mode\"",
  });

  await pickMode(user, "Manual");
  await waitFor(() => {
    expect(notices()).toEqual([expect.objectContaining({ title: "Mode of chat 2 of SAGA-3 did not change." })]);
  });
  expect(modeTrigger().textContent).toBe("Auto mode…");
  held.answer(optionAnswer(5));
  log.answer(4, { cursor: 5, entries: chatEntries([AUTO_LIST], 5) });

  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Auto mode");
  });
  await frame();
  expect(modeWords()).toEqual(["Mode: Auto"]);
});

it("announces the mode that the log changes during a pick that fails", async () => {
  const user = userEvent.setup();
  const log = logOf(MODE_LOG);
  const held = holdPick(log);
  await renderPanel(log);

  await pickMode(user, "Auto");
  log.answer(4, { cursor: 5, entries: chatEntries([modeUpdate("default")], 5) });
  await settle();
  await frame();
  expect(modeWords()).toEqual([]);
  held.answer(refused(400, "malformed-request"));

  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Manual mode");
  });
  await frame();
  expect(modeWords()).toEqual(["Mode: Manual"]);
});

it("announces nothing for a pick that fails with no change of the mode", async () => {
  const user = userEvent.setup();
  const log = logOf(MODE_LOG);
  log.replies[`POST ${OPTIONS_PATH}`] = refused(400, "malformed-request");
  await renderPanel(log);

  await pickMode(user, "Auto");

  await waitFor(() => {
    expect(notices()).toHaveLength(1);
  });
  expect(modeTrigger().textContent).toBe("Accept edits mode");
  await frame();
  expect(modeWords()).toEqual([]);
});

it("announces a change of the mode in the log outside a pick", async () => {
  const log = logOf(MODE_LOG);
  await renderPanel(log);
  await screen.findByRole("button", MODE_TRIGGER);

  log.answer(4, { cursor: 5, entries: chatEntries([modeUpdate("default")], 5) });

  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Manual mode");
  });
  await frame();
  expect(modeWords()).toEqual(["Mode: Manual"]);
});

it("opens the failure notice of a refused pick with the words of the daemon", async () => {
  const user = userEvent.setup();
  const log = logOf(MODE_LOG);
  log.replies[`POST ${OPTIONS_PATH}`] = refusalReply(422, {
    kind: "daemon",
    code: "option-refused",
    message: "the agent of chat 2 of SAGA-3 refused \"auto\" for \"mode\": no auto mode",
  });
  await renderPanel(log);

  await pickMode(user, "Auto");

  await waitFor(() => {
    expect(notices()).toEqual([
      expect.objectContaining({
        form: "failure",
        title: "Mode of chat 2 of SAGA-3 did not change.",
        line: "The daemon refused it, so Mode did not change. Its own words are below.",
        words: ["daemon/option-refused · the agent of chat 2 of SAGA-3 refused \"auto\" for \"mode\": no auto mode"],
      }),
    ]);
  });
});

it("opens the warning notice, with the path of the file, of a pick that the daemon did not save", async () => {
  const user = userEvent.setup();
  const log = logOf(MODE_LOG);
  log.replies[`POST ${OPTIONS_PATH}`] = optionAnswer(4, [
    {
      code: "option-not-saved",
      message: "the value \"auto\" of \"mode\" is not saved as the default of claude: disk full",
      path: "/work/home/.tasma/agent-defaults.json",
    },
  ]);
  await renderPanel(log);

  await pickMode(user, "Auto");

  await waitFor(() => {
    expect(notices()).toEqual([
      expect.objectContaining({
        form: "warning",
        title: "Mode of chat 2 of SAGA-3 changed, but it is not saved.",
        words: [
          "/work/home/.tasma/agent-defaults.json: the value \"auto\" of \"mode\" is not saved as the default of claude: disk full",
        ],
      }),
    ]);
  });
});

it("posts a pick during a turn", async () => {
  const user = userEvent.setup();
  const log = writableLogOf(chatEntries([optionsUpdate(modeOption("acceptEdits")), userMessage("Build.")]), OPTIONS_PATH);
  await renderPanel(log);
  expect(await screen.findByRole("button", { name: "Stop generating" })).toBeTruthy();

  await pickMode(user, "Auto");

  await waitFor(() => {
    expect(posts(log)).toEqual([
      { method: "POST", path: OPTIONS_PATH, body: { configId: "mode", value: "auto", client: CHAT_CLIENT } },
    ]);
  });
});

it("moves focus to the message field when the last option leaves the log with its menu open", async () => {
  const user = userEvent.setup();
  const log = logOf(MODE_LOG);
  await renderPanel(log);
  await openFromKeyboard(user, MODE_TRIGGER, "Mode");

  log.answer(4, { cursor: 5, entries: chatEntries([optionsUpdate()], 5) });

  await waitFor(() => {
    expect(document.activeElement).toBe(composer());
  });
});

it("shows a mode option with the id constructor", async () => {
  await renderPanel(logOf(chatEntries([optionsUpdate({ ...modeOption("auto"), id: "constructor" })])));

  expect(await screen.findByRole("button", { name: "Auto mode" })).toBeTruthy();
});

it("keeps the newer of two picks whose answers come in the wrong order", async () => {
  const user = userEvent.setup();
  const log = logOf(MODE_LOG);
  const first = holdPick(log);
  await renderPanel(log);
  await pickMode(user, "Auto");
  await waitFor(() => {
    expect(posts(log)).toHaveLength(1);
  });
  const second = holdPick(log);
  await pickMode(user, "Manual");
  await waitFor(() => {
    expect(posts(log)).toHaveLength(2);
  });

  second.answer(optionAnswer(6));
  await settle();
  first.answer(optionAnswer(5));
  await settle();
  log.answer(4, { cursor: 5, entries: chatEntries([AUTO_LIST], 5) });
  await settle();
  expect(modeTrigger().textContent).toBe("Manual mode…");

  log.answer(5, { cursor: 6, entries: chatEntries([modeUpdate("default")], 6) });

  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Manual mode");
  });
  await frame();
  expect(modeWords()).toEqual(["Mode: Manual"]);
});

describe("the model picker", () => {
  /** A turn that ended, after the first list of the options, in Accept edits on the default model. */
  const MODEL_LOG = chatEntries([
    optionsUpdate(modelOption("default"), modeOption("acceptEdits")),
    userMessage("Build."),
    textChunk("Built."),
    turnEnd(),
  ]);

  /** The values in the triggers of the picker line of the composer, in their order. */
  async function pickerValues(): Promise<string[]> {
    const line = (await screen.findByRole("button", MODEL_TRIGGER)).closest("[data-picker-line]")!;
    return within(line as HTMLElement).getAllByRole("button").map((trigger) => trigger.textContent);
  }

  function optionWords(): string[] {
    return spoken().filter((words) => words.startsWith("Mode:") || words.startsWith("Model:"));
  }

  const OPTION_REFUSED = refusalReply(422, { kind: "daemon", code: "option-refused", message: "the agent refused the value" });

  it("shows Mode, then Model, in one picker line of a task chat", async () => {
    await renderPanel(logOf(MODEL_LOG));

    expect(await pickerValues()).toEqual(["Accept edits mode", "Default"]);
    expect(screen.getByRole("button", { name: "Model: Default" })).toBe(modelTrigger());
    expect(composer().closest("form")?.contains(modelTrigger())).toBe(true);
  });

  it("shows Mode, then Model, in one picker line of a project chat", async () => {
    const record = successReply(projectChatRecord({ seq: MODEL_LOG.length }));
    const log = stubChatLog({ [projectChatPath()]: record }, projectEventsPath);
    log.serve(0, { cursor: MODEL_LOG.length, entries: [...MODEL_LOG] });

    await renderPanel(log, { host: <ChatBody tag="SAGA" task={undefined} chat={2} headingRef={{ current: null }} /> });

    expect(await pickerValues()).toEqual(["Accept edits mode", "Default"]);
  });

  it("shows only Model for a log with only a model option", async () => {
    await renderPanel(logOf(chatEntries([optionsUpdate(modelOption("default"))])));

    expect(await pickerValues()).toEqual(["Default"]);
    expect(screen.queryByRole("button", MODE_TRIGGER)).toBeNull();
  });

  it("offers the models of the agent with their descriptions", async () => {
    const user = userEvent.setup();
    await renderPanel(logOf(MODEL_LOG));

    await user.click(await screen.findByRole("button", MODEL_TRIGGER));

    const menu = await screen.findByRole("menu", { name: "Model" });
    expect(within(menu).getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual([
      "DefaultModel A",
      "Model BThe larger model",
      "Model CThe smaller model",
    ]);
  });

  it("posts a pick of the model, shows its wait in the Model trigger alone, and announces the model one time", async () => {
    const user = userEvent.setup();
    const log = logOf(MODEL_LOG);
    const held = holdPick(log);
    await renderPanel(log);

    await pickModel(user, "Model B");

    await waitFor(() => {
      expect(posts(log)).toEqual([
        { method: "POST", path: OPTIONS_PATH, body: { configId: "model", value: "model-b", client: CHAT_CLIENT } },
      ]);
    });
    expect(modelTrigger().textContent).toBe("Model B…");
    expect(modeTrigger().textContent).toBe("Accept edits mode");
    held.answer(optionAnswer(5));
    log.answer(4, { cursor: 5, entries: chatEntries([optionsUpdate(modelOption("model-b"), modeOption("acceptEdits"))], 5) });

    await waitFor(() => {
      expect(modelTrigger().textContent).toBe("Model B");
    });
    await frame();
    expect(optionWords()).toEqual(["Model: Model B"]);
  });

  it("keeps a picked model while a later mode pick has a higher seq", async () => {
    const user = userEvent.setup();
    const log = logOf(MODEL_LOG);
    const model = holdPick(log);
    await renderPanel(log);
    await screen.findByRole("button", MODEL_TRIGGER);
    const seen = watchTrigger(MODEL_TRIGGER);

    await pickModel(user, "Model B");
    await waitFor(() => {
      expect(posts(log)).toHaveLength(1);
    });
    model.answer(optionAnswer(10));
    await settle();
    const mode = holdPick(log);
    await pickMode(user, "Auto");
    await waitFor(() => {
      expect(posts(log)).toHaveLength(2);
    });
    mode.answer(optionAnswer(12));
    await settle();
    const usage = agentUpdate({ sessionUpdate: "usage_update", used: 9 });
    log.answer(4, { cursor: 9, entries: chatEntries([usage, usage, usage, usage, usage], 5) });
    await settle();

    expect(modelTrigger().textContent).toBe("Model B…");
    expect(modeTrigger().textContent).toBe("Auto mode…");

    log.answer(9, {
      cursor: 12,
      entries: chatEntries([
        optionsUpdate(modelOption("model-b"), modeOption("acceptEdits")),
        usage,
        optionsUpdate(modelOption("model-b"), modeOption("auto")),
      ], 10),
    });

    await waitFor(() => {
      expect(modeTrigger().textContent).toBe("Auto mode");
    });
    expect(seen).toEqual(["Default", "Model B…", "Model B"]);
    await frame();
    expect(optionWords()).toEqual(["Mode: Auto", "Model: Model B"]);
  });

  it("opens the failure notice of a refused model pick with the name Model", async () => {
    const user = userEvent.setup();
    const log = logOf(MODEL_LOG);
    log.replies[`POST ${OPTIONS_PATH}`] = OPTION_REFUSED;
    await renderPanel(log);

    await pickModel(user, "Model B");

    await waitFor(() => {
      expect(notices()).toEqual([
        expect.objectContaining({ form: "failure", title: "Model of chat 2 of SAGA-3 did not change." }),
      ]);
    });
    expect(modelTrigger().textContent).toBe("Default");
  });

  it("keeps the failure notice of a refused mode pick open after a model pick succeeds", async () => {
    const user = userEvent.setup();
    const log = logOf(MODEL_LOG);
    log.replies[`POST ${OPTIONS_PATH}`] = OPTION_REFUSED;
    await renderPanel(log);
    await pickMode(user, "Auto");
    await waitFor(() => {
      expect(notices()).toHaveLength(1);
    });
    log.replies[`POST ${OPTIONS_PATH}`] = optionAnswer(5);

    await pickModel(user, "Model B");
    await waitFor(() => {
      expect(posts(log)).toHaveLength(2);
    });
    await settle();

    expect(notices()).toEqual([expect.objectContaining({ title: "Mode of chat 2 of SAGA-3 did not change." })]);
  });

  it("moves focus to the Mode picker before it when the model option leaves the log with its menu open", async () => {
    const user = userEvent.setup();
    const log = logOf(MODEL_LOG);
    await renderPanel(log);
    await openFromKeyboard(user, MODEL_TRIGGER, "Model");

    log.answer(4, { cursor: 5, entries: chatEntries([optionsUpdate(modeOption("acceptEdits"))], 5) });

    await waitFor(() => {
      expect(document.activeElement).toBe(modeTrigger());
    });
    expect(modeTrigger().textContent).toBe("Accept edits mode");
  });

  it("closes an open Model menu whose list changes and gives the focus to its trigger", async () => {
    const user = userEvent.setup();
    const log = logOf(MODEL_LOG);
    await renderPanel(log);
    await openFromKeyboard(user, MODEL_TRIGGER, "Model");
    const twoModels = MODEL_VALUES.slice(0, 2);

    log.answer(4, { cursor: 5, entries: chatEntries([optionsUpdate(modelOption("default", twoModels), modeOption("acceptEdits"))], 5) });

    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(modelTrigger());
    });
  });
});

describe("the effort picker", () => {
  /** A turn that ended, after the first list of the options, in Auto mode on the default model with high effort. */
  const EFFORT_LOG = chatEntries([
    optionsUpdate(modeOption("auto"), modelOption("default"), effortOption("high")),
    userMessage("Build."),
    textChunk("Built."),
    turnEnd(),
  ]);

  const MODEL_ONLY_LOG = chatEntries([optionsUpdate(modelOption("default"))]);

  const EFFORT_TRIGGER = { name: / effort…?$|^Effort, loading$/ };

  function effortTrigger(): HTMLElement {
    return screen.getByRole("button", EFFORT_TRIGGER);
  }

  /** The accessible name of each trigger of the picker line, in its order. */
  function lineNames(): (string | null)[] {
    const line = modelTrigger().closest<HTMLElement>("[data-picker-line]")!;
    return within(line).getAllByRole("button").map((trigger) => trigger.getAttribute("aria-label"));
  }

  async function focusTrigger(name: { name: RegExp | string }): Promise<HTMLElement> {
    const trigger = await screen.findByRole("button", name);
    act(() => {
      trigger.focus();
    });
    return trigger;
  }

  it("shows the Effort picker of a Claude list, with the values of the agent in a menu named Effort", async () => {
    const user = userEvent.setup();
    await renderPanel(logOf(EFFORT_LOG));

    await user.click(await screen.findByRole("button", { name: "High effort" }));

    const menu = await screen.findByRole("menu", { name: "Effort" });
    expect(within(menu).getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual(["Low", "High"]);
  });

  it("shows the Effort picker of a Codex list, named by the picker and not by the name that Codex sends", async () => {
    const user = userEvent.setup();
    await renderPanel(logOf(chatEntries([optionsUpdate(modelOption("default"), codexEffortOption("medium"))]), { agent: "codex" }));

    await user.click(await screen.findByRole("button", { name: "Medium effort" }));

    const menu = await screen.findByRole("menu", { name: "Effort" });
    expect(within(menu).getAllByRole("menuitemradio").map((item) => item.textContent))
      .toEqual(["LowShort reasoning", "MediumSome reasoning", "HighLong reasoning"]);
  });

  it.each([
    ["Claude", EFFORT_LOG, {}, "effort", "Low"],
    ["Codex", chatEntries([optionsUpdate(modelOption("default"), codexEffortOption("medium"))]), { agent: "codex" } as const, "reasoning_effort", "Low"],
  ])("posts an effort pick of %s with the option id of the agent, and shows its wait", async (_agent, entries, fields, configId, name) => {
    const user = userEvent.setup();
    const log = logOf(entries, fields);
    holdPick(log);
    await renderPanel(log);

    await user.click(await screen.findByRole("button", EFFORT_TRIGGER));
    await user.click(await screen.findByRole("menuitemradio", { name }));

    await waitFor(() => {
      expect(posts(log)).toEqual([
        { method: "POST", path: OPTIONS_PATH, body: { configId, value: "low", client: CHAT_CLIENT } },
      ]);
    });
    expect(effortTrigger().textContent).toBe("Low effort…");
  });

  it("opens the failure notice of a refused Codex effort pick with the name Effort", async () => {
    const user = userEvent.setup();
    const log = logOf(chatEntries([optionsUpdate(modelOption("default"), codexEffortOption("medium"))]), { agent: "codex" });
    log.replies[`POST ${OPTIONS_PATH}`] = refused(400, "malformed-request");
    await renderPanel(log);

    await user.click(await screen.findByRole("button", EFFORT_TRIGGER));
    await user.click(await screen.findByRole("menuitemradio", { name: "High" }));

    await waitFor(() => {
      expect(notices()).toEqual([expect.objectContaining({ title: "Effort of chat 2 of SAGA-3 did not change." })]);
    });
  });

  it("loads in the same element from a model pick until the log has its answer, which keeps the focus", async () => {
    const user = userEvent.setup();
    const log = logOf(EFFORT_LOG);
    const held = holdPick(log);
    await renderPanel(log);
    const effort = await screen.findByRole("button", { name: "High effort" });

    await pickModel(user, "Model B");

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Effort, loading" })).toBe(effort);
    });
    expect(effort.getAttribute("aria-disabled")).toBe("true");
    expect(lineNames()).toEqual(["Auto mode", "Model: Model B…", "Effort, loading"]);
    act(() => {
      effort.focus();
    });
    held.answer(optionAnswer(5));
    await settle();
    expect(effortTrigger().getAttribute("aria-label")).toBe("Effort, loading");

    log.answer(4, { cursor: 5, entries: chatEntries([optionsUpdate(modeOption("auto"), modelOption("model-b"), effortOption("low"))], 5) });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Low effort" })).toBe(effort);
    });
    expect(document.activeElement).toBe(effort);
    await frame();
    expect(spoken().filter((words) => /^(Model|Effort)/.test(words))).toEqual(["Model: Model B", "Effort: Low"]);
  });

  it("loads after a model pick in a chat with no Effort picker, and leaves with no words when the new model has no effort", async () => {
    const user = userEvent.setup();
    const log = logOf(MODEL_ONLY_LOG);
    const held = holdPick(log);
    await renderPanel(log);
    await screen.findByRole("button", MODEL_TRIGGER);

    await pickModel(user, "Model B");
    await waitFor(() => {
      expect(lineNames()).toEqual(["Model: Model B…", "Effort, loading"]);
    });
    held.answer(optionAnswer(2));
    log.answer(1, { cursor: 2, entries: chatEntries([optionsUpdate(modelOption("model-b"))], 2) });

    await waitFor(() => {
      expect(lineNames()).toEqual(["Model: Model B"]);
    });
    await frame();
    expect(spoken().filter((words) => /^(Model|Effort)/.test(words))).toEqual(["Model: Model B"]);
  });

  it("shows the old list again when the model pick fails", async () => {
    const user = userEvent.setup();
    const log = logOf(EFFORT_LOG);
    const held = holdPick(log);
    await renderPanel(log);

    await pickModel(user, "Model B");
    await screen.findByRole("button", { name: "Effort, loading" });
    held.answer(refused(400, "malformed-request"));

    expect(await screen.findByRole("button", { name: "High effort" })).toBe(effortTrigger());
    expect(lineNames()).toEqual(["Auto mode", "Model: Default", "High effort"]);
  });

  it("does not load for a model change that comes from the log alone", async () => {
    const log = logOf(EFFORT_LOG);
    await renderPanel(log);
    await screen.findByRole("button", { name: "High effort" });
    const seen = watchTrigger(EFFORT_TRIGGER);

    log.answer(4, { cursor: 5, entries: chatEntries([optionsUpdate(modeOption("auto"), modelOption("model-b"), effortOption("low"))], 5) });

    await waitFor(() => {
      expect(effortTrigger().textContent).toBe("Low effort");
    });
    expect(seen).toEqual(["High effort", "Low effort"]);
  });

  it("gives the focus of an Effort picker that leaves to the Model picker before it", async () => {
    const log = logOf(EFFORT_LOG);
    await renderPanel(log);
    await focusTrigger({ name: "High effort" });

    log.answer(4, { cursor: 5, entries: chatEntries([optionsUpdate(modeOption("auto"), modelOption("model-c"))], 5) });

    await waitFor(() => {
      expect(document.activeElement).toBe(modelTrigger());
    });
  });

  it("gives the focus of an Effort picker that leaves with its menu open to the Model picker before it", async () => {
    const user = userEvent.setup();
    const log = logOf(EFFORT_LOG);
    await renderPanel(log);
    await openFromKeyboard(user, { name: "High effort" }, "Effort");

    log.answer(4, { cursor: 5, entries: chatEntries([optionsUpdate(modeOption("auto"), modelOption("model-c"))], 5) });

    await waitFor(() => {
      expect(document.activeElement).toBe(modelTrigger());
    });
  });

  it("gives the focus of a Mode picker that leaves to the Model picker that takes its place", async () => {
    const log = logOf(EFFORT_LOG);
    await renderPanel(log);
    await focusTrigger({ name: "Auto mode" });

    log.answer(4, { cursor: 5, entries: chatEntries([optionsUpdate(modelOption("default"), effortOption("high"))], 5) });

    await waitFor(() => {
      expect(document.activeElement).toBe(modelTrigger());
    });
  });

  it("gives the focus of the last picker that leaves to the message field", async () => {
    const log = logOf(chatEntries([optionsUpdate(effortOption("high"))]));
    await renderPanel(log);
    await focusTrigger({ name: "High effort" });

    log.answer(1, { cursor: 2, entries: chatEntries([optionsUpdate()], 2) });

    await waitFor(() => {
      expect(document.activeElement).toBe(composer());
    });
  });
});

describe("the keys of the pickers", () => {
  /** A turn that ended, after the first list of the options, in Auto mode on the default model with high effort. */
  const KEYS_LOG = chatEntries([
    optionsUpdate(modeOption("auto"), modelOption("default"), effortOption("high")),
    userMessage("Build."),
    textChunk("Built."),
    turnEnd(),
  ]);

  const EFFORT_TRIGGER = { name: / effort…?$|^Effort, loading$/ };

  beforeEach(() => {
    stubHitTest(() => null);
  });

  it.each([
    ["M", "Mode", "Auto"],
    ["I", "Model", "Default"],
    ["E", "Effort", "High"],
  ])("open with %s the menu %s of a task chat from the message field, and Escape gives the field back", async (letter, name, item) => {
    const user = userEvent.setup();
    await renderPanel(logOf(KEYS_LOG));
    focusOn(await findComposer());

    expect(pressPickerKey(letter)).toBe(false);
    await focusedInMenu(name, item);
    await user.keyboard("{Escape}");

    await menuClosed();
    expect(document.activeElement).toBe(composer());
  });

  it("open a menu of a project chat from a message of the history, and give the focus back to it", async () => {
    const user = userEvent.setup();
    const record = successReply(projectChatRecord({ seq: KEYS_LOG.length }));
    const log = stubChatLog({ [projectChatPath()]: record }, projectEventsPath);
    log.serve(0, { cursor: KEYS_LOG.length, entries: [...KEYS_LOG] });
    await renderPanel(log, { host: <ChatBody tag="SAGA" task={undefined} chat={2} headingRef={{ current: null }} /> });
    const copy = (await within(await screen.findByRole("log")).findAllByRole("button", { name: "Copy" }))[0]!;
    focusOn(copy);

    pressPickerKey("I");
    await focusedInMenu("Model", "Default");
    await user.keyboard("{Escape}");

    await menuClosed();
    expect(document.activeElement).toBe(copy);
  });

  it("say that the Effort picker loads after a model pick, and leave the press and the focus in place", async () => {
    const user = userEvent.setup();
    const log = logOf(KEYS_LOG);
    holdPick(log);
    await renderPanel(log);
    await pickModel(user, "Model B");
    await screen.findByRole("button", { name: "Effort, loading" });
    focusOn(composer());

    expect(pressPickerKey("E")).toBe(true);
    await frame();

    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(composer());
    expect(spoken()).toContain("Effort is loading");
  });

  it("give the focus back to the Effort picker after a model pick, and to the Model picker when the new model has no effort", async () => {
    const user = userEvent.setup();
    const log = logOf(KEYS_LOG);
    const held = holdPick(log);
    await renderPanel(log);
    const effort = await screen.findByRole("button", { name: "High effort" });
    focusOn(effort);

    pressPickerKey("I");
    await focusedInMenu("Model", "Default");
    await user.click(screen.getByRole("menuitemradio", { name: "Model B" }));
    await menuClosed();

    await waitFor(() => {
      expect(document.activeElement).toBe(effort);
    });
    expect(effort.getAttribute("aria-label")).toBe("Effort, loading");
    held.answer(optionAnswer(5));
    log.answer(4, { cursor: 5, entries: chatEntries([optionsUpdate(modeOption("auto"), modelOption("model-b"))], 5) });

    await waitFor(() => {
      expect(screen.queryByRole("button", EFFORT_TRIGGER)).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(modelTrigger());
    });
  });
});

/** A finished chat of two turns. */
const TWO_TURNS = chatEntries([
  userMessage("Rename the parser."),
  textChunk("I renamed it."),
  turnEnd(),
  userMessage("Update the imports."),
  textChunk("I updated them."),
  turnEnd(),
]);

const RUNNING_TURN = TWO_TURNS.slice(0, -1);

/** The first unread message is `u4`. */
const SEEN_FIRST_TURN = 3;

const CONTENT_HEIGHT = 5000;

const UNREAD_TOP = 1200;

function threadViewport(): HTMLElement {
  return document.querySelector<HTMLElement>('[data-slot="aui_thread-viewport"]')!;
}

/**
 * Gives the thread a layout, since jsdom has none: `u4` sits at `UNREAD_TOP`,
 * the content is `box.scrollHeight` high, and `scrollTo` moves `scrollTop` as
 * far as the content lets it.
 */
function stubThreadLayout() {
  const resize = stubResizeObservers();
  const scrolls: ScrollToOptions[] = [];
  const scrollTexts: string[] = [];
  const box = { scrollTop: 0, scrollHeight: CONTENT_HEIGHT, clientHeight: 600 };

  vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
    return this.dataset.messageId === "u4" ? UNREAD_TOP : 0;
  });
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function (this: HTMLElement) {
    return this.closest('[data-slot="aui_thread-viewport"]');
  });
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(() => box.scrollHeight);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(() => box.clientHeight);
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(() => box.scrollTop);
  Object.defineProperty(Element.prototype, "scrollTo", {
    configurable: true,
    value(this: Element, options: ScrollToOptions) {
      scrolls.push(options);
      scrollTexts.push(this.textContent);
      box.scrollTop = Math.min(options.top ?? box.scrollTop, box.scrollHeight - box.clientHeight);
    },
  });

  return {
    scrolls,
    scrollTexts,
    box,
    growContent: (): void => {
      box.scrollHeight += 100;
      resize.report(threadViewport());
    },
  };
}

/** Reports a scroll of the viewport to the end of its content. */
function scrollToContentEnd(box: ReturnType<typeof stubThreadLayout>["box"]): void {
  box.scrollTop = box.scrollHeight - box.clientHeight;
  act(() => {
    threadViewport().dispatchEvent(new Event("scroll"));
  });
}

async function waitForOpenScroll(scrolls: readonly ScrollToOptions[], top: number): Promise<void> {
  await waitFor(() => {
    expect(scrolls).toContainEqual({ top, behavior: "instant" });
  });
}

it("opens a chat that is not busy at the first message after seen", async () => {
  const { scrolls } = stubThreadLayout();

  await renderPanel(logOf(TWO_TURNS, { seen: SEEN_FIRST_TURN }));

  await waitForOpenScroll(scrolls, UNREAD_TOP);
  expect(scrolls).not.toContainEqual({ top: CONTENT_HEIGHT, behavior: "instant" });
});

it.each<[string, readonly ChatEntry[], Partial<Chat>]>([
  ["a busy chat, also with messages after seen,", RUNNING_TURN, { seen: SEEN_FIRST_TURN }],
  ["a chat with no seen", TWO_TURNS, {}],
  ["a chat seen to its last entry", TWO_TURNS, { seen: TWO_TURNS.length }],
])("opens %s at its end", async (_chat, entries, fields) => {
  const { scrolls } = stubThreadLayout();

  await renderPanel(logOf(entries, fields));

  await waitForOpenScroll(scrolls, CONTENT_HEIGHT);
  expect(scrolls).not.toContainEqual({ top: UNREAD_TOP, behavior: "instant" });
});

/**
 * Serves a log in two reads, split after `first` entries. The kit store takes
 * the first read before the second read arrives.
 */
async function renderInTwoReads(
  entries: readonly ChatEntry[],
  first: number,
  fields: Partial<Chat> = {},
): Promise<void> {
  const log = stubChatLog({ [chatPath()]: successReply(chatRecord({ seq: entries.length, ...fields })) });

  await renderPanel(log);
  await settle();
  log.answer(0, { cursor: first, entries: entries.slice(0, first) });
  await settle();
  log.answer(first, { cursor: entries.length, entries: entries.slice(first) });
}

it("has the text of a reply that crossed a read in the page when a chat opens at its end", async () => {
  const { scrolls, scrollTexts } = stubThreadLayout();

  await renderInTwoReads(TWO_TURNS, TWO_TURNS.length - 1, { seen: TWO_TURNS.length });

  await waitForOpenScroll(scrolls, CONTENT_HEIGHT);
  expect(scrollTexts[scrolls.findIndex(({ behavior }) => behavior === "instant")]).toContain("I updated them.");
});

it("has the text of a reply that crossed a read in the page when a chat opens at a message below it", async () => {
  const { scrolls, scrollTexts } = stubThreadLayout();

  await renderInTwoReads(TWO_TURNS, 2, { seen: SEEN_FIRST_TURN });

  await waitForOpenScroll(scrolls, UNREAD_TOP);
  expect(scrollTexts[scrolls.findIndex(({ top }) => top === UNREAD_TOP)]).toContain("I renamed it.");
});

it("shows only messages of the log when a finished chat comes in two reads", async () => {
  stubThreadLayout();
  const shown = new Set<string>();
  const observer = new MutationObserver(() => {
    for (const message of document.querySelectorAll<HTMLElement>("[data-message-id]")) {
      shown.add(message.dataset.messageId!);
    }
  });
  observer.observe(document.body, { childList: true, subtree: true });
  onTestFinished(() => {
    observer.disconnect();
  });

  await renderInTwoReads(TWO_TURNS, 2);

  await waitFor(() => {
    expect(shown).toContain("a5");
  });
  expect([...shown].sort()).toEqual(["a2", "a5", "u1", "u4"]);
});

it("takes no run start from the open of a busy chat, so new content follows with no smooth scroll", async () => {
  const { scrolls, box, growContent } = stubThreadLayout();

  await renderPanel(logOf(RUNNING_TURN));
  await waitForOpenScroll(scrolls, CONTENT_HEIGHT);
  await frame();
  expect(scrolls.filter(({ behavior }) => behavior !== "instant")).toEqual([]);

  scrolls.length = 0;
  growContent();

  expect(scrolls).toEqual([{ top: box.scrollHeight, behavior: "instant" }]);
});

it("takes no run start from the open of a busy chat that comes in two reads", async () => {
  const { scrolls } = stubThreadLayout();

  await renderInTwoReads(RUNNING_TURN, 2);

  await waitForOpenScroll(scrolls, CONTENT_HEIGHT);
  await frame();
  expect(scrolls.filter(({ behavior }) => behavior !== "instant")).toEqual([]);
});

it("follows a chat that opened at a message only after the reader reached its end", async () => {
  const { scrolls, box, growContent } = stubThreadLayout();

  await renderPanel(logOf(TWO_TURNS, { seen: SEEN_FIRST_TURN }));
  await waitForOpenScroll(scrolls, UNREAD_TOP);

  scrolls.length = 0;
  growContent();
  expect(scrolls).toEqual([]);

  scrollToContentEnd(box);
  growContent();
  expect(scrolls).toEqual([{ top: box.scrollHeight, behavior: "instant" }]);
});

it("scrolls a chat that opened at a message to the end at a run start, and follows after that", async () => {
  const { scrolls, box, growContent } = stubThreadLayout();
  const log = logOf(TWO_TURNS, { seen: SEEN_FIRST_TURN });

  await renderPanel(log);
  await waitForOpenScroll(scrolls, UNREAD_TOP);

  scrolls.length = 0;
  log.answer(TWO_TURNS.length, {
    cursor: TWO_TURNS.length + 1,
    entries: chatEntries([userMessage("Run the tests.")], TWO_TURNS.length + 1),
  });
  await waitFor(() => {
    expect(scrolls).toContainEqual({ top: box.scrollHeight, behavior: "auto" });
  });

  scrolls.length = 0;
  scrollToContentEnd(box);
  growContent();
  expect(scrolls).toEqual([{ top: box.scrollHeight, behavior: "instant" }]);
});

describe("with a reader away from the end during a turn", () => {
  async function renderAwayFromEnd() {
    const layout = stubThreadLayout();
    const log = logOf(RUNNING_TURN);

    await renderPanel(log);
    await waitForOpenScroll(layout.scrolls, CONTENT_HEIGHT);
    await frame();
    layout.box.scrollTop = 0;
    act(() => {
      threadViewport().dispatchEvent(new Event("scroll"));
    });
    layout.scrolls.length = 0;
    return { ...layout, log };
  }

  it("scrolls to the end at a message of the user", async () => {
    const { scrolls, box, log } = await renderAwayFromEnd();

    log.answer(RUNNING_TURN.length, {
      cursor: RUNNING_TURN.length + 1,
      entries: chatEntries([userMessage("Run the tests.")], RUNNING_TURN.length + 1),
    });

    await waitFor(() => {
      expect(scrolls).toContainEqual({ top: box.scrollHeight, behavior: "auto" });
    });
  });

  it("keeps the place of the reader at more text of the agent", async () => {
    const { scrolls, log } = await renderAwayFromEnd();

    log.answer(RUNNING_TURN.length, {
      cursor: RUNNING_TURN.length + 1,
      entries: chatEntries([textChunk(" Now the tests.")], RUNNING_TURN.length + 1),
    });

    await screen.findByText(/Now the tests/);
    expect(scrolls).toEqual([]);
  });
});

it("keeps the place of the reader when an own turn starts", async () => {
  const { scrolls, growContent } = stubThreadLayout();
  const log = logOf(TWO_TURNS, { seen: SEEN_FIRST_TURN });

  await renderPanel(log);
  await waitForOpenScroll(scrolls, UNREAD_TOP);

  scrolls.length = 0;
  ownTurnStarts(log, TWO_TURNS.length);
  await screen.findByRole("button", { name: "Stop generating" });
  await frame();
  growContent();

  expect(scrolls).toEqual([]);
});

it("follows the output of an own turn when the reader is at the end", async () => {
  const { scrolls, box, growContent } = stubThreadLayout();
  const log = logOf(TWO_TURNS, { seen: SEEN_FIRST_TURN });

  await renderPanel(log);
  await waitForOpenScroll(scrolls, UNREAD_TOP);
  scrollToContentEnd(box);

  ownTurnStarts(log, TWO_TURNS.length);
  await screen.findByRole("button", { name: "Stop generating" });
  scrolls.length = 0;
  growContent();

  expect(scrolls).toEqual([{ top: box.scrollHeight, behavior: "instant" }]);
});

it("follows an own turn whose first output comes in the commit of its start, when the reader is at the end", async () => {
  const { scrolls, box, growContent } = stubThreadLayout();
  const log = logOf(TWO_TURNS, { seen: SEEN_FIRST_TURN });

  await renderPanel(log);
  await waitForOpenScroll(scrolls, UNREAD_TOP);
  scrollToContentEnd(box);

  box.scrollHeight += 100;
  ownTurnStarts(log, TWO_TURNS.length);
  await screen.findByRole("button", { name: "Stop generating" });
  scrolls.length = 0;
  growContent();

  expect(scrolls).toEqual([{ top: box.scrollHeight, behavior: "instant" }]);
});

it("keeps the place of a pointer reader with an opened disclosure at the first output of an own turn", async () => {
  const { scrolls, box, growContent } = stubThreadLayout();
  const user = userEvent.setup();
  stubFocusVisible(false);
  const entries = chatEntries([
    userMessage("Read the file."),
    toolCall({ toolCallId: "t1", title: "Read src/a.ts", kind: "read", status: "completed" }),
    turnEnd(),
  ]);
  const log = logOf(entries);

  await renderPanel(log);
  await waitForOpenScroll(scrolls, CONTENT_HEIGHT);
  scrollToContentEnd(box);
  await user.click(threadViewport().querySelector('[data-message-id] [aria-expanded="false"]')!);
  scrolls.length = 0;
  growContent();
  expect(scrolls).toEqual([]);

  ownTurnStarts(log, entries.length);
  await screen.findByRole("button", { name: "Stop generating" });
  await frame();
  growContent();

  expect(scrolls).toEqual([]);

  scrollToContentEnd(box);
  growContent();

  expect(scrolls).toEqual([{ top: box.scrollHeight, behavior: "instant" }]);
});

it("stops the follow while keyboard focus is in a message, and starts it again only at the end", async () => {
  const { scrolls, box, growContent } = stubThreadLayout();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  stubFocusVisible(true);

  await renderPanel(logOf(RUNNING_TURN));
  await waitForOpenScroll(scrolls, CONTENT_HEIGHT);
  const control = document.createElement("button");
  threadViewport().querySelector("[data-message-id]")!.append(control);

  act(() => {
    control.focus();
  });
  scrolls.length = 0;
  growContent();
  expect(scrolls).toEqual([]);

  act(() => {
    composer().focus();
  });
  growContent();
  expect(scrolls).toEqual([]);

  scrollToContentEnd(box);
  growContent();
  expect(scrolls).toEqual([{ top: box.scrollHeight, behavior: "instant" }]);
});

it("keeps the button to the end disabled while text grows above a focused element at the end of the view", async () => {
  const { scrolls, box } = stubThreadLayout();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  stubFocusVisible(true);
  const entries = chatEntries([
    userMessage("Write the list."),
    textChunk("One.", "m1"),
    userMessage("Here is the seed list."),
  ]);
  const log = logOf(entries);

  await renderPanel(log);
  await waitForOpenScroll(scrolls, CONTENT_HEIGHT);
  await frame();
  const viewport = threadViewport();
  /** Each `Two.` of the reply above the message of the user makes the content 100 px taller. */
  const growth = (): number => 100 * (viewport.querySelector('[data-message-id="a2"]')!.textContent.split("Two.").length - 1);
  Object.defineProperty(box, "scrollHeight", { get: () => CONTENT_HEIGHT + growth() });
  scrollToContentEnd(box);
  const control = document.createElement("button");
  viewport.getBoundingClientRect = () => ({ top: 0, bottom: box.clientHeight }) as DOMRect;
  viewport.querySelector(".aui-thread-viewport-footer")!.getBoundingClientRect = () => ({ top: box.clientHeight - 50 }) as DOMRect;
  control.getBoundingClientRect = () => {
    const top = CONTENT_HEIGHT - 100 + growth() - box.scrollTop;
    return { top, bottom: top + 20 } as DOMRect;
  };
  control.style.outlineWidth = "2px";
  control.style.outlineOffset = "2px";
  viewport.querySelector('[data-message-id="u3"]')!.append(control);
  act(() => {
    control.focus();
  });
  const toEnd = screen.getByRole<HTMLButtonElement>("button", { name: "Scroll to bottom" });
  expect(toEnd.disabled).toBe(true);
  let changes = 0;
  const observer = new MutationObserver((records) => {
    changes += records.length;
  });
  observer.observe(toEnd, { attributes: true, attributeFilter: ["disabled"] });
  onTestFinished(() => {
    observer.disconnect();
  });
  scrolls.length = 0;

  log.answer(entries.length, {
    cursor: entries.length + 1,
    entries: chatEntries([textChunk(" Two.", "m1")], entries.length + 1),
  });
  await waitFor(() => {
    expect(growth()).toBe(100);
  });
  await settle();

  expect(scrolls).toEqual([{ top: CONTENT_HEIGHT + 100 - box.clientHeight, behavior: "instant" }]);
  expect(changes).toBe(0);
  expect(toEnd.disabled).toBe(true);
});

it("lifts a focused element of a message from under the composer to above it", async () => {
  const { scrolls, box } = stubThreadLayout();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  stubFocusVisible(true);
  await renderPanel(logOf(chatEntries([
    userMessage("Write the list."),
    textChunk("One.", "m1"),
    userMessage("Here is the seed list."),
  ])));
  await waitForOpenScroll(scrolls, CONTENT_HEIGHT);
  await frame();
  const viewport = threadViewport();
  const footerTop = box.clientHeight - 150;
  viewport.getBoundingClientRect = () => ({ top: 0, bottom: box.clientHeight }) as DOMRect;
  viewport.querySelector(".aui-thread-viewport-footer")!.getBoundingClientRect = () => ({ top: footerTop }) as DOMRect;
  const control = document.createElement("button");
  control.getBoundingClientRect = () => {
    const top = CONTENT_HEIGHT - 300 - box.scrollTop;
    return { top, bottom: top + 20 } as DOMRect;
  };
  control.style.outlineWidth = "2px";
  control.style.outlineOffset = "2px";
  viewport.querySelector('[data-message-id="u3"]')!.append(control);
  const behindEnd = CONTENT_HEIGHT - box.clientHeight - 250;
  box.scrollTop = behindEnd;
  act(() => {
    viewport.dispatchEvent(new Event("scroll"));
  });
  scrolls.length = 0;

  act(() => {
    control.focus();
  });
  await settle();

  expect(scrolls).toEqual([{ top: behindEnd + 125, behavior: "instant" }]);
  expect(control.getBoundingClientRect().bottom + 4).toBe(footerTop - 1);
});

it("shows a focused element of a message from above the view at once, with its focus ring", async () => {
  const { scrolls, box } = stubThreadLayout();
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  stubFocusVisible(true);
  await renderPanel(logOf(chatEntries([
    userMessage("Write the list."),
    textChunk("One.", "m1"),
    userMessage("Here is the seed list."),
  ])));
  await waitForOpenScroll(scrolls, CONTENT_HEIGHT);
  await frame();
  const viewport = threadViewport();
  viewport.getBoundingClientRect = () => ({ top: 0, bottom: box.clientHeight }) as DOMRect;
  viewport.querySelector(".aui-thread-viewport-footer")!.getBoundingClientRect = () => ({ top: box.clientHeight - 150 }) as DOMRect;
  const control = document.createElement("button");
  control.getBoundingClientRect = () => {
    const top = CONTENT_HEIGHT - box.clientHeight - 100 - box.scrollTop;
    return { top, bottom: top + 20 } as DOMRect;
  };
  control.style.outlineWidth = "2px";
  control.style.outlineOffset = "2px";
  viewport.querySelector('[data-message-id="u3"]')!.append(control);
  scrollToContentEnd(box);
  scrolls.length = 0;

  act(() => {
    control.focus();
  });
  await settle();

  expect(scrolls).toEqual([{ top: CONTENT_HEIGHT - box.clientHeight - 104, behavior: "instant" }]);
  expect(control.getBoundingClientRect().top - 4).toBe(0);
});

it("marks no message of the thread with a placeholder height", async () => {
  await renderPanel(logOf(TEXT_LOG));

  const messages = await waitFor(() => {
    const found = [...document.querySelectorAll("[data-message-id]")];
    expect(found).not.toEqual([]);
    return found;
  });
  for (const message of messages) {
    expect(message.className).not.toMatch(/content-visibility|contain-intrinsic-size/);
  }
});

it("takes the smooth scroll off the viewport under reduced motion", async () => {
  await renderPanel(logOf(TEXT_LOG));

  await findComposer();
  expect(threadViewport().className).toContain("motion-reduce:scroll-auto");
});

describe("the / menu", () => {
  async function menuRows(): Promise<string[]> {
    const user = userEvent.setup();
    await user.type(await findComposer(), "/");
    const list = screen.getByRole("listbox", { name: "Commands" });
    return within(list).getAllByRole("option").map((row) => row.getAttribute("aria-label")!);
  }

  it("shows the commands of the log of an open chat", async () => {
    await renderPanel(logOf(chatEntries([
      commandsUpdate({ name: "init", description: "Write a file of instructions.", input: null }),
      userMessage("Build."),
      textChunk("Built."),
      commandsUpdate(
        { name: "review", description: "Review the changes of the current branch", input: null },
        { name: "compact", description: "Make the conversation shorter.", input: { hint: "[instructions]" } },
      ),
      turnEnd(),
    ])));

    expect(await menuRows()).toEqual([
      "/review, Review the changes of the current branch",
      "/compact, [instructions], Make the conversation shorter.",
    ]);
  });

  it("shows no logout and no plan of Codex, and a skill as $<skill>", async () => {
    await renderPanel(logOf(CODEX_COMMAND_LOG, { agent: "codex" }));

    expect((await menuRows()).map((row) => row.split(", ")[0])).toEqual([
      "/mcp",
      "/skills",
      "/status",
      "/review",
      "/review-branch",
      "/review-commit",
      "/compact",
      "/goal",
      "/rename",
      "$release-notes",
      "$seed-data",
    ]);
  });
});

describe("the @ menu", () => {
  async function menuRows(): Promise<string[]> {
    const list = await screen.findByRole("listbox", { name: "Mentions" });
    return within(list).getAllByRole("option").map((row) => row.getAttribute("aria-label")!);
  }

  it("shows the tasks of the project of the chat, and the new list after a task event", async () => {
    const log = logOf(TEXT_LOG);
    log.replies["/projects/SAGA/tasks"] = listing([
      entry(3, { title: "Build the totals", status: "In Progress" }),
      entry(5, { title: "Check the gap of the totals", status: "To Do" }),
    ]);
    const { queryClient } = await renderPanel(log);
    const user = userEvent.setup();

    await user.type(await findComposer(), "@");
    expect(await menuRows()).toEqual([
      "SAGA-5, Check the gap of the totals, To Do",
      "SAGA-3, Build the totals, In Progress",
    ]);

    log.replies["/projects/SAGA/tasks"] = listing([
      entry(3, { title: "Build the totals", status: "Done" }),
      entry(5, { title: "Check the gap of the totals", status: "To Do" }),
      entry(6, { title: "Move the totals up", status: "Backlog" }),
    ]);
    await act(async () => {
      await Promise.all(filtersOf([taskEvent("SAGA-6", "created")], FEED_MAPPINGS).map((filter) => queryClient.invalidateQueries(filter)));
    });

    await waitFor(async () => {
      expect(await menuRows()).toEqual([
        "SAGA-6, Move the totals up, Backlog",
        "SAGA-5, Check the gap of the totals, To Do",
        "SAGA-3, Build the totals, Done",
      ]);
    });
  });

  const FILES_PATH = "/projects/SAGA/files";

  function filesReply(folder: string) {
    return successReply({ folder, files: ["README.md", "src/totals/gap.css"], truncated: false });
  }

  /** A daemon with one task, and the files of the folder `folder`. */
  async function withFiles(folder = "/work/saga") {
    const log = logOf(TEXT_LOG);
    log.replies["/projects/SAGA/tasks"] = listing([entry(3, { title: "Build the totals", status: "In Progress" })]);
    log.replies[FILES_PATH] = filesReply(folder);
    const { queryClient } = await renderPanel(log);
    await waitFor(() => {
      expect(queryClient.getQueryData(daemonKeys.files("SAGA"))).toBeDefined();
    });
    return log;
  }

  it("shows the files of the folder of the chat above the tasks", async () => {
    await withFiles();
    const user = userEvent.setup();

    await user.type(await findComposer(), "@");

    expect(await menuRows()).toEqual(["README.md", "gap.css, src/totals/", "SAGA-3, Build the totals, In Progress"]);
  });

  it("shows no Files group for a list of another folder than the folder of the chat", async () => {
    await withFiles("/work/saga-moved");
    const user = userEvent.setup();

    await user.type(await findComposer(), "@");

    expect(await menuRows()).toEqual(["SAGA-3, Build the totals, In Progress"]);
    expect(within(screen.getByRole("listbox", { name: "Mentions" })).queryByRole("group", { name: "Files" })).toBeNull();
  });

  it("reads the files again at each open of the popover", async () => {
    const log = await withFiles();
    const user = userEvent.setup();
    expect(log.readsOf(FILES_PATH)).toBe(1);

    await user.type(await findComposer(), "@");
    await waitFor(() => {
      expect(log.readsOf(FILES_PATH)).toBe(2);
    });

    await user.keyboard("{Escape} @");
    await waitFor(() => {
      expect(log.readsOf(FILES_PATH)).toBe(3);
    });
  });

  it("starts no second read at an open while a read runs, and shows the files when it ends", async () => {
    const held = heldBack();
    const log = logOf(TEXT_LOG);
    log.replies["/projects/SAGA/tasks"] = listing([entry(3, { title: "Build the totals", status: "In Progress" })]);
    log.replies[FILES_PATH] = held.reply;
    await renderPanel(log);
    const user = userEvent.setup();
    await waitFor(() => {
      expect(log.readsOf(FILES_PATH)).toBe(1);
    });

    await user.type(await findComposer(), "@");
    expect(await menuRows()).toEqual(["SAGA-3, Build the totals, In Progress"]);
    expect(log.readsOf(FILES_PATH)).toBe(1);

    await act(async () => {
      held.answer(filesReply("/work/saga"));
      await Promise.resolve();
    });
    await waitFor(async () => {
      expect(await menuRows()).toEqual(["README.md", "gap.css, src/totals/", "SAGA-3, Build the totals, In Progress"]);
    });
    expect(log.readsOf(FILES_PATH)).toBe(1);
  });
});

it("shows the files of a user message of the log above its text, each with the route of its stored file", async () => {
  const files = [IMAGE_FILE, TEXT_FILE];
  const base = "/daemon/projects/SAGA/tasks/SAGA-3/chats/2/attachments";
  const heads: string[] = [];
  vi.stubGlobal("fetch", (path: string) => {
    heads.push(path);
    return Promise.resolve(new Response(null, { status: 200 }));
  });
  await renderPanel(logOf(chatEntries([{ kind: "user", text: "See these.", client: "web-1", files }, turnEnd()])));

  const message = (await screen.findByText("See these.")).closest<HTMLElement>('[data-role="user"]')!;
  const row = within(message).getByRole("list");
  expect(row.compareDocumentPosition(message.querySelector(".aui-user-message-content")!) & Node.DOCUMENT_POSITION_FOLLOWING)
    .toBeTruthy();
  expect(row.querySelector("img")!.getAttribute("src")).toBe(`${base}/${files[0]!.id}/cart-page.png`);
  expect(await within(row).findByRole("button", { name: "Open checkout.log" })).toBeTruthy();
  expect(heads).toEqual([`${base}/${files[1]!.id}/checkout.log`]);
});

describe("files in the composer", () => {
  const PLACE_KEY = "SAGA/SAGA-3/2";

  const PLACE = { tag: "SAGA", task: "SAGA-3", chat: 2 };

  beforeEach(() => {
    useChatFilesStore.setState({ held: new Map(), returned: new Map(), restored: new Map(), refusals: new Map() });
  });

  function filesOf(log: ChatLogStub): unknown {
    return posts(log).map(({ body }) => (body as { files?: unknown }).files);
  }

  it("has Attach files, which works during a turn", async () => {
    await renderPanel(logOf(chatEntries([userMessage("Build.")])));
    await findComposer();

    expect(button("Attach files").disabled).toBe(false);
  });

  it("adds the files of a pick of Attach files, of a paste into the message input and of a drop on the card", async () => {
    const user = userEvent.setup();
    await renderPanel(logOf(TEXT_LOG));

    await user.click(await findComposer());
    await pickFiles(user, [textFile("picked.txt")]);
    pasteFiles(composer(), [textFile("pasted.txt")]);
    dropFiles([textFile("dropped.txt")]);

    await waitFor(() => {
      expect(heldNames(PLACE)).toEqual(["picked.txt", "pasted.txt", "dropped.txt"]);
    });
    expect(rowItems()).toEqual(["picked.txt Text · 6 bytes", "pasted.txt Text · 6 bytes", "dropped.txt Text · 6 bytes"]);
  });

  it("posts the files with the message, and clears the row", async () => {
    const user = userEvent.setup();
    const log = writableLogOf(TEXT_LOG, MESSAGES_PATH);
    await renderPanel(log);

    await user.type(await findComposer(), "Read this.");
    await attach(composer(), textFile("notes.txt"));
    await user.click(button("Send message"));

    await waitFor(() => {
      expect(posts(log)).toEqual([{
        method: "POST",
        path: MESSAGES_PATH,
        body: { text: "Read this.", client: CHAT_CLIENT, files: [{ name: "notes.txt", data: BUILD_BASE64 }] },
      }]);
    });
    expect(rowItems()).toEqual([]);
    expect(heldNames(PLACE)).toEqual([]);
  });

  it("posts a message with files and no text", async () => {
    const user = userEvent.setup();
    const log = writableLogOf(TEXT_LOG, MESSAGES_PATH);
    await renderPanel(log);

    pasteFiles(await findComposer(), [textFile("notes.txt")]);
    await waitFor(() => {
      expect(rowItems()).toEqual(["notes.txt Text · 6 bytes"]);
    });
    await user.click(button("Send message"));

    await waitFor(() => {
      expect(posts(log).map(({ body }) => body)).toEqual([
        { text: "", client: CHAT_CLIENT, files: [{ name: "notes.txt", data: BUILD_BASE64 }] },
      ]);
    });
  });

  it("posts a message with files during a turn", async () => {
    const user = userEvent.setup();
    const log = writableLogOf(chatEntries([userMessage("Build.")]), MESSAGES_PATH);
    await renderPanel(log);

    await attach(await findComposer(), textFile("notes.txt"));
    await user.type(composer(), "Then read this.{Enter}");

    await waitFor(() => {
      expect(filesOf(log)).toEqual([[{ name: "notes.txt", data: BUILD_BASE64 }]]);
    });
  });

  it("sends nothing while a file is preparing, and the message once it is ready", async () => {
    const user = userEvent.setup();
    const log = writableLogOf(TEXT_LOG, MESSAGES_PATH);
    const slow = waitingRead(textFile("notes.txt"), "whole");
    await renderPanel(log);

    await user.type(await findComposer(), "Read this.");
    pasteFiles(composer(), [slow.file]);
    await waitFor(() => {
      expect(button("Send message").getAttribute("aria-disabled")).toBe("true");
    });
    await user.type(composer(), "{Enter}");
    await user.click(button("Send message"));

    expect(posts(log)).toEqual([]);
    expect(composer().value).toBe("Read this.");
    slow.release();
    await waitFor(() => {
      expect(button("Send message").hasAttribute("aria-disabled")).toBe(false);
    });
    await user.type(composer(), "{Enter}");
    await waitFor(() => {
      expect(filesOf(log)).toEqual([[{ name: "notes.txt", data: BUILD_BASE64 }]]);
    });
  });

  it("puts the text and the files of a refused send back, with no extra row in the thread, and the next send shows once", async () => {
    const user = userEvent.setup();
    const log = logOf(TEXT_LOG);
    log.replies[`POST ${MESSAGES_PATH}`] = refused(400, "malformed-request");
    await renderPanel(log);

    await user.type(await findComposer(), "Split the lexer.");
    await attach(composer(), textFile("notes.txt"));
    await user.type(composer(), "{Enter}");

    await waitFor(() => {
      expect(composer().value).toBe("Split the lexer.");
    });
    await waitFor(() => {
      expect(rowItems()).toEqual(["notes.txt Text · 6 bytes"]);
    });
    expect(within(screen.getByRole("log")).queryByText("Split the lexer.")).toBeNull();

    log.replies[`POST ${MESSAGES_PATH}`] = WRITTEN;
    await user.type(composer(), "{Enter}");
    await waitFor(() => {
      expect(posts(log)).toHaveLength(2);
    });
    log.answer(TEXT_LOG.length, {
      cursor: TEXT_LOG.length + 1,
      entries: chatEntries([userMessage("Split the lexer.")], TEXT_LOG.length + 1),
    });
    expect(await within(screen.getByRole("log")).findByText("Split the lexer.")).toBeTruthy();
    expect(within(screen.getByRole("log")).getAllByText("Split the lexer.")).toHaveLength(1);
  });

  it("keeps the files of a chat when its host shows another chat and comes back, once each", async () => {
    const user = userEvent.setup();
    const notes = textFile("notes.txt");
    await renderTwoChats(logOf(TEXT_LOG), { strict: true });

    await attach(await findComposer(), notes);
    await showOtherChat(user, "Review the parser.");
    expect(rowItems()).toEqual([]);

    await showOtherChat(user, "Rename the parser module.");
    await waitFor(() => {
      expect(rowItems()).toEqual(["notes.txt Text · 6 bytes"]);
    });
    expect(heldFiles(PLACE)).toEqual([notes]);
    expect(useChatFilesStore.getState().restored.get(PLACE_KEY)).toHaveLength(1);
  });

  describe("a file that goes back into the composer when the host shows another chat before it shows", () => {
    it("stays with the chat", async () => {
      const user = userEvent.setup();
      const { file: notes, release } = waitingRead(textFile("notes.txt"), "head");
      useChatFilesStore.getState().setHeld(PLACE, [notes]);
      await renderTwoChats(logOf(TEXT_LOG));
      await findComposer();

      await showOtherChat(user, "Review the parser.");
      release();
      await settle();

      expect(heldFiles(PLACE)).toEqual([notes]);
      await showOtherChat(user, "Rename the parser module.");
      await waitFor(() => {
        expect(rowItems()).toEqual(["notes.txt Text · 6 bytes"]);
      });
    });

    it("stays when the host comes back to the chat before the file shows", async () => {
      const user = userEvent.setup();
      const { file: notes, release } = waitingRead(textFile("notes.txt"), "head");
      useChatFilesStore.getState().setHeld(PLACE, [notes]);
      await renderTwoChats(logOf(TEXT_LOG));
      await findComposer();

      await showOtherChat(user, "Review the parser.");
      await showOtherChat(user, "Rename the parser module.");
      release();
      await waitFor(() => {
        expect(rowItems()).toEqual(["notes.txt Text · 6 bytes"]);
      });
      await settle();

      expect(rowItems()).toEqual(["notes.txt Text · 6 bytes"]);
      expect(heldFiles(PLACE)).toEqual([notes]);
    });
  });

  it("keeps no file that goes back into the composer and that the user removes before it is ready", async () => {
    const user = userEvent.setup();
    const { file: notes, release } = waitingRead(textFile("notes.txt"), "whole");
    useChatFilesStore.getState().setHeld(PLACE, [notes]);
    await renderTwoChats(logOf(TEXT_LOG));
    await findComposer();
    await waitFor(() => {
      expect(rowItems()).toEqual(["notes.txt Text · 6 bytes, preparing"]);
    });

    await user.click(button("Remove notes.txt"));
    await showOtherChat(user, "Review the parser.");
    release();
    await settle();
    await showOtherChat(user, "Rename the parser module.");
    await settle();

    expect(rowItems()).toEqual([]);
    expect(heldFiles(PLACE)).toEqual([]);
  });

  it("keeps a file that the user adds when the user removes the last file that went back into the composer", async () => {
    const user = userEvent.setup();
    const { file: notes, release: releaseNotes } = waitingRead(textFile("notes.txt"), "whole");
    const { file: plan, release: releasePlan } = waitingRead(textFile("plan.txt"), "head");
    useChatFilesStore.getState().setHeld(PLACE, [notes]);
    await renderPanel(logOf(TEXT_LOG));
    const field = await findComposer();
    await waitFor(() => {
      expect(rowItems()).toEqual(["notes.txt Text · 6 bytes, preparing"]);
    });

    pasteFiles(field, [plan]);
    await user.click(button("Remove notes.txt"));
    releasePlan();
    releaseNotes();

    await waitFor(() => {
      expect(rowItems()).toEqual(["plan.txt Text · 6 bytes"]);
    });
    expect(heldNames(PLACE)).toEqual(["plan.txt"]);
  });

  it("shows no refused file in the row", async () => {
    await renderPanel(logOf(TEXT_LOG));

    pasteFiles(await findComposer(), [new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00])], "report.pdf")]);

    await waitFor(() => {
      expect(useChatFilesStore.getState().refusals.get(PLACE_KEY)).toEqual([expect.objectContaining({ name: "report.pdf", reason: "kind" })]);
    });
    expect(rowItems()).toEqual([]);
  });

  it("takes a file that fails while it is prepared out of the row", async () => {
    stubObjectUrls();
    await renderPanel(logOf(TEXT_LOG));

    pasteFiles(await findComposer(), [new File([new Uint8Array([0xff, 0xd8, 0xff, 0x00])], "broken.jpg")]);

    await waitFor(() => {
      expect(useChatFilesStore.getState().refusals.get(PLACE_KEY)).toEqual([expect.objectContaining({ name: "broken.jpg", reason: "unreadable" })]);
    });
    await waitFor(() => {
      expect(rowItems()).toEqual([]);
    });
    expect(heldFiles(PLACE)).toEqual([]);
  });

  describe("the focus when the last file leaves from its remove button and the message field is empty", () => {
    it("goes to the message field after a remove from the keyboard", async () => {
      const user = userEvent.setup();
      await renderPanel(logOf(TEXT_LOG));
      await attach(await findComposer(), textFile("notes.txt"));
      act(() => {
        button("Remove notes.txt").focus();
      });

      await user.keyboard("{Enter}");

      await waitFor(() => {
        expect(rowItems()).toEqual([]);
      });
      expect(document.activeElement).toBe(composer());
    });

    it("goes to the message field when the file fails while it prepares", async () => {
      stubObjectUrls();
      let fail!: (error: Error) => void;
      const decode = new Promise<never>((_, reject) => {
        fail = reject;
      });
      vi.stubGlobal("createImageBitmap", () => decode);
      await renderPanel(logOf(TEXT_LOG));
      pasteFiles(await findComposer(), [new File([new Uint8Array([0xff, 0xd8, 0xff, 0x00])], "broken.jpg")]);
      await waitFor(() => {
        expect(rowItems()).toEqual(["broken.jpg, preparing"]);
      });
      act(() => {
        button("Remove broken.jpg").focus();
      });

      fail(new Error("The image cannot be decoded."));

      await waitFor(() => {
        expect(rowItems()).toEqual([]);
      });
      expect(document.activeElement).toBe(composer());
    });
  });

  it("shows the line of a refused file under the card, and the row and the lines in the tab order", async () => {
    const user = userEvent.setup();
    await renderPanel(logOf(TEXT_LOG));
    const field = await findComposer();
    pasteFiles(field, [textFile("notes.txt"), textFile("plan.txt"), new File([new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x00])], "report.pdf")]);
    await waitFor(() => {
      expect(rowItems()).toEqual(["notes.txt Text · 6 bytes", "plan.txt Text · 6 bytes"]);
    });
    expect(screen.getByRole("alert").textContent).toContain("report.pdf was not added. Tasma accepts images and text files.");

    act(() => {
      button("Remove notes.txt").focus();
    });
    const order: string[] = [];
    for (let step = 0; step < 6; step += 1) {
      const active = document.activeElement!;
      order.push(active.getAttribute("aria-label") ?? active.textContent);
      await user.tab();
    }

    expect(order).toEqual(["Remove notes.txt", "Remove plan.txt", "Message input", "Attach files", "Send message", "Dismiss"]);
  });

  describe("Send while a file is not ready", () => {
    async function preparing() {
      const user = userEvent.setup();
      const log = writableLogOf(TEXT_LOG, MESSAGES_PATH);
      const slow = waitingRead(textFile("notes.txt"), "whole");
      await renderPanel(log);
      await user.type(await findComposer(), "Read this.");
      pasteFiles(composer(), [slow.file]);
      await waitFor(() => {
        expect(button("Send message").getAttribute("aria-disabled")).toBe("true");
      });
      return { user, log, slow };
    }

    it("looks disabled, stays focusable, and has the description and the tooltip Waiting for attachments", async () => {
      const { user } = await preparing();
      const send = button("Send message");

      expect(send.disabled).toBe(false);
      expect(screen.getByRole("button", { name: "Send message", description: "Waiting for attachments" })).toBe(send);
      expect(send.className.split(" ")).toEqual(expect.arrayContaining([
        "aria-disabled:opacity-50",
        "aria-disabled:hover:bg-primary",
        "aria-disabled:active:scale-100",
        "aria-disabled:active:not-aria-[haspopup]:translate-y-0",
      ]));
      await user.hover(send);
      expect(await screen.findByText("Waiting for attachments", { ignore: "[hidden], .sr-only" })).toBeTruthy();
    });

    it("sends nothing on a press, Enter or the steer key, says Waiting for attachments, and keeps the text and the file", async () => {
      const { user, log } = await preparing();

      await user.click(button("Send message"));
      await frame();
      await user.click(composer());
      await user.keyboard("{Enter}");
      await frame();
      await user.keyboard("{Meta>}{Shift>}{Enter}{/Shift}{/Meta}");
      await frame();

      expect(spoken().filter((words) => words === "Waiting for attachments")).toHaveLength(3);
      expect(posts(log)).toEqual([]);
      expect(composer().value).toBe("Read this.");
      expect(rowItems()).toEqual(["notes.txt Text · 6 bytes, preparing"]);
    });

    it("keeps the focus on Send when the file is ready, and sends then", async () => {
      const { user, log, slow } = await preparing();
      act(() => {
        button("Send message").focus();
      });
      const send = document.activeElement;

      slow.release();
      await waitFor(() => {
        expect(button("Send message").hasAttribute("aria-disabled")).toBe(false);
      });
      expect(document.activeElement).toBe(send);
      expect(screen.getByRole("button", { name: "Send message", description: "" })).toBe(send);

      await user.keyboard("{Enter}");
      await waitFor(() => {
        expect(filesOf(log)).toEqual([[{ name: "notes.txt", data: BUILD_BASE64 }]]);
      });
    });
  });

  it("shows the drop text while files are dragged over the card, and keeps the focus in the message field through the drop", async () => {
    const user = userEvent.setup();
    await renderPanel(logOf(TEXT_LOG));
    await user.click(await findComposer());
    const card = document.querySelector<HTMLElement>('[data-slot="aui_composer-shell"]')!;
    const text = card.querySelector("[data-drop-text]")!;
    expect(text.textContent).toBe("Drop images or text files to attach them");
    expect(text.classList.contains("hidden")).toBe(true);
    expect(card.hasAttribute("data-dragging")).toBe(false);

    fireEvent.dragEnter(card, { dataTransfer: { files: [], types: ["Files"] } });
    expect(card.getAttribute("data-dragging")).toBe("true");
    expect(text.classList.contains("group-data-[dragging=true]/drop:flex")).toBe(true);
    expect(document.activeElement).toBe(composer());

    dropFiles([textFile("dropped.txt")]);
    await waitFor(() => {
      expect(rowItems()).toEqual(["dropped.txt Text · 6 bytes"]);
    });
    expect(card.hasAttribute("data-dragging")).toBe(false);
    expect(document.activeElement).toBe(composer());
  });

  it("takes a drag of files over the card with a copy, and leaves a drag of text over the message field, under the drop guard", async () => {
    render(<DropGuard />);
    await renderPanel(logOf(TEXT_LOG));
    await findComposer();
    const card = document.querySelector<HTMLElement>('[data-slot="aui_composer-shell"]')!;

    for (const drag of ["dragEnter", "dragOver"] as const) {
      const dataTransfer = { files: [], types: ["Files"], dropEffect: "move" };
      const event = createEvent[drag](card, { dataTransfer });
      fireEvent(card, event);
      expect(event.defaultPrevented).toBe(true);
      expect(dataTransfer.dropEffect).toBe("copy");
    }

    for (const drag of ["dragEnter", "dragOver"] as const) {
      const dataTransfer = { files: [], types: ["text/plain"], dropEffect: "move" };
      const event = createEvent[drag](composer(), { dataTransfer });
      fireEvent(composer(), event);
      expect(event.defaultPrevented).toBe(false);
      expect(dataTransfer.dropEffect).toBe("move");
    }

    dropFiles([textFile("dropped.txt")]);
    await waitFor(() => {
      expect(rowItems()).toEqual(["dropped.txt Text · 6 bytes"]);
    });
  });
});
