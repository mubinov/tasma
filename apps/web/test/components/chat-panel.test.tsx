import type { AcpObject, ChatEvent } from "@tasma/protocol";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { appAvailable } from "../../src/api/app";
import { CHAT_CLIENT } from "../../src/api/mutations";
import { daemonKeys } from "../../src/api/queries";
import { ChatBody, ChatPanel } from "../../src/components/chat-panel";
import { useChatDraftStore } from "../../src/store/chat-drafts";
import { chatPath, chatRecord, eventsPath, stubChatLog, type ChatLogStub } from "../chat-daemon";
import {
  agentUpdate,
  chatEntries,
  IMAGE_FILE,
  PERMISSION_LOG,
  questionRequest,
  TEXT_FILE,
  TEXT_LOG,
  textChunk,
  thoughtChunk,
  toolCall,
  turnEnd,
  userMessage,
} from "../chat-fixtures";
import {
  cacheRecord,
  COMPOSER,
  header,
  heading,
  logOf,
  MODE_TRIGGER,
  panel,
  PERMISSION_WAITING,
  readStarted,
  renderAt,
  renderPanel,
  settle,
  spoken,
  tick,
} from "../chat-panel-fixtures";
import { heldBack, refusalReply, stubHitTest, stubThreadDom, successReply } from "../helpers";
import { bareBorders, KIT_BORDER_SELECTOR } from "../kit/borders";
import { colouredTokens, SHIKI_LOAD } from "../kit/shiki";
import { frame } from "../setup/notice-store";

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

/** The status line of the panel, which the kit thread does not hold. */
function statusLine(): HTMLElement {
  return panel().querySelector<HTMLElement>(':scope > [role="status"]')!;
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

it("shows a failed chat as Failed, with the whole reason", async () => {
  const reason = `The agent exited: ${"x".repeat(200)}`;
  await renderPanel(logOf(chatEntries([userMessage("Build."), { kind: "failed", reason }])));

  expect(await screen.findByText("Failed")).toBeTruthy();
  expect(await screen.findByText(`The chat failed: ${reason}`)).toBeTruthy();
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
