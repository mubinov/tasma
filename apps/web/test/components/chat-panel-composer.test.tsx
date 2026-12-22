import type { ChatEntry, ChatEvent } from "@tasma/protocol";
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRef, useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { FEED_MAPPINGS, filtersOf } from "../../src/api/feed-events";
import { CHAT_CLIENT } from "../../src/api/mutations";
import { daemonKeys } from "../../src/api/queries";
import { ChatBody, ChatPanel } from "../../src/components/chat-panel";
import { DropGuard } from "../../src/components/drop-guard";
import { useChatDraftStore } from "../../src/store/chat-drafts";
import { heldFiles, useChatFilesStore } from "../../src/store/chat-files";
import { entry, listing } from "../board-fixtures";
import { chatPath, chatRecord, projectChatPath, projectChatRecord, projectEventsPath, stubChatLog, type ChatLogStub } from "../chat-daemon";
import {
  background,
  BASH_OPTIONS,
  chatEntries,
  commandsUpdate,
  modeOption,
  optionsUpdate,
  PARSER_AGENT,
  PERMISSION_LOG,
  permissionRequest,
  PRINTER_AGENT,
  subagents,
  SUBAGENTS_STOPPED,
  TEXT_LOG,
  textChunk,
  turnEnd,
  userMessage,
} from "../chat-fixtures";
import {
  button,
  composer,
  composerButtons,
  findComposer,
  findPermissionOption,
  header,
  heading,
  logOf,
  MESSAGES_PATH,
  modeTrigger,
  notices,
  ownTurnStarts,
  PERMISSION_PATH,
  posts,
  refused,
  renderPanel,
  settle,
  spoken,
  writableLogOf,
  WRITTEN,
} from "../chat-panel-fixtures";
import { CODEX_COMMAND_LOG } from "../codex-fixtures";
import { heldBack, stubThreadDom, successReply, taskEvent } from "../helpers";
import { frame } from "../setup/notice-store";
import { FakeRecognition, installSpeech, removeSpeech } from "../voice-fixtures";
import {
  attach,
  BUILD_BASE64,
  dropFiles,
  heldNames,
  pasteFiles,
  pickFiles,
  stubObjectUrls,
  textFile,
  rowItems,
  waitingRead,
} from "../composer-files";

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

it("shows a composer with no attachment button", async () => {
  await renderPanel(logOf(TEXT_LOG));

  expect(await screen.findByRole("log")).toBeTruthy();
  expect(composer()).toBeTruthy();
  expect(button("Send message")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /attachment/i })).toBeNull();
});

const CANCEL_PATH = `${chatPath()}/cancel`;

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

describe("with subagents", () => {
  const WAITS = [userMessage("Build."), textChunk("Two agents read."), subagents(PARSER_AGENT, PRINTER_AGENT), turnEnd()];

  it("shows the count, Stop and the working state after the turn, and adds no message", async () => {
    await renderPanel(logOf(chatEntries(WAITS)));

    expect(await screen.findByRole("button", { name: "2 agents working" })).toBeTruthy();
    expect(composerButtons()).toEqual(["Stop generating"]);
    expect(within(header()).getByText("Agent works")).toBeTruthy();
    expect(document.querySelectorAll('[data-role="assistant"]')).toHaveLength(1);
  });

  it("shows no count with no subagent", async () => {
    await renderPanel(logOf(chatEntries([userMessage("Build.")])));
    await screen.findByRole("button", { name: "Stop generating" });

    expect(screen.queryByRole("button", { name: /working$/u })).toBeNull();
  });

  it("posts the cancel from Stop with only subagents at work, and then shows the notice of the stop", async () => {
    const user = userEvent.setup();
    const log = writableLogOf(chatEntries(WAITS), CANCEL_PATH);
    await renderPanel(log);

    await user.click(await screen.findByRole("button", { name: "Stop generating" }));
    await waitFor(() => {
      expect(posts(log)).toEqual([{ method: "POST", path: CANCEL_PATH, body: { client: CHAT_CLIENT } }]);
    });
    log.answer(4, { cursor: 5, entries: chatEntries([SUBAGENTS_STOPPED], 5) });

    expect(await screen.findByText("The turn was cancelled.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /working$/u })).toBeNull();
    expect(composerButtons()).toEqual(["Send message"]);
    expect(within(header()).getByText("Needs you")).toBeTruthy();
  });

  describe("the focus when the last subagent ends and the agent stops working", () => {
    const WAITS_WITH_MODE = [optionsUpdate(modeOption("auto")), ...WAITS];

    async function focusCount(): Promise<HTMLElement> {
      const count = await screen.findByRole("button", { name: "2 agents working" });
      act(() => {
        count.focus();
      });
      return count;
    }

    async function openAgents(): Promise<void> {
      await focusCount();
      await userEvent.setup().keyboard("{Enter}");
      const popup = await screen.findByRole("dialog", { name: "Working agents" });
      await waitFor(() => {
        expect(document.activeElement).toBe(popup);
      });
    }

    it.each([
      ["the button", focusCount, subagents()],
      ["the popup", openAgents, subagents()],
      ["the button after a stop", focusCount, SUBAGENTS_STOPPED],
    ])("goes from %s to the last picker", async (_case, focus, end) => {
      const log = logOf(chatEntries(WAITS_WITH_MODE));
      await renderPanel(log);
      await focus();

      log.answer(5, { cursor: 6, entries: chatEntries([end], 6) });

      await waitFor(() => {
        expect(composerButtons()).toEqual(["Send message"]);
      });
      expect(document.activeElement).toBe(modeTrigger());
      expect(screen.queryByRole("dialog")).toBeNull();
    });

    it("goes from the list in the popup to the last picker", async () => {
      const log = logOf(chatEntries(WAITS_WITH_MODE));
      await renderPanel(log);
      await openAgents();
      await userEvent.setup().tab();
      expect(document.activeElement).toBe(screen.getByRole("list", { name: "Working agents" }));

      log.answer(5, { cursor: 6, entries: chatEntries([subagents()], 6) });

      await waitFor(() => {
        expect(composerButtons()).toEqual(["Send message"]);
      });
      expect(document.activeElement).toBe(modeTrigger());
    });

    it("goes from the button to the message field with no picker", async () => {
      const log = logOf(chatEntries(WAITS));
      await renderPanel(log);
      await focusCount();

      log.answer(4, { cursor: 5, entries: chatEntries([subagents()], 5) });

      await waitFor(() => {
        expect(composerButtons()).toEqual(["Send message"]);
      });
      expect(document.activeElement).toBe(composer());
    });
  });
});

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
