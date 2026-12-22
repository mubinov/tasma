import type { ChatEntry, ChatEvent } from "@tasma/protocol";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_CLIENT } from "../../src/api/mutations";
import { useChatDraftStore } from "../../src/store/chat-drafts";
import { chatPath, chatRecord, eventsPath, stubChatLog, type ChatLogStub } from "../chat-daemon";
import {
  BASH_OPTIONS,
  chatEntries,
  CONFIRM_LOG,
  EDIT_LOG,
  FORM_LOG,
  PERMISSION_LOG,
  permissionRequest,
  permissionResolved,
  QUESTION_LOG,
  questionRequest,
  questionResolved,
  QUESTIONS_LOG,
  REFUSAL_LOG,
  TERMINAL_LOG,
  textChunk,
  thoughtChunk,
  toolCall,
  toolCallUpdate,
  turnEnd,
  userMessage,
} from "../chat-fixtures";
import {
  button,
  composer,
  findPermissionOption,
  heading,
  logOf,
  notices,
  panel,
  PERMISSION_GROUP,
  PERMISSION_PATH,
  PERMISSION_WAITING,
  posts,
  readStarted,
  refused,
  renderAt,
  renderPanel,
  spoken,
  tick,
  writableLogOf,
  WRITTEN,
} from "../chat-panel-fixtures";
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
import { stubResizeObservers, stubThreadDom, successReply } from "../helpers";
import { frame } from "../setup/notice-store";

beforeEach(() => {
  stubThreadDom();
  useChatDraftStore.setState({ drafts: new Map() });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const REQUEST_PANEL = { name: /asks (a question|for permission)/ };

/** The request panel above the composer. */
function requestPanel(): HTMLElement {
  return screen.getByRole("region", REQUEST_PANEL);
}

async function findRequestPanel(): Promise<HTMLElement> {
  return screen.findByRole("region", REQUEST_PANEL);
}

const QUESTION_WAITING = "Waiting for your answer below.";

function permissionGroup(): HTMLElement {
  return screen.getByRole("group", { name: PERMISSION_GROUP });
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
