import type { Chat, ChatEntry } from "@tasma/protocol";
import { act, cleanup, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { useChatDraftStore } from "../../src/store/chat-drafts";
import { chatPath, chatRecord, stubChatLog } from "../chat-daemon";
import { chatEntries, TEXT_LOG, textChunk, toolCall, turnEnd, userMessage } from "../chat-fixtures";
import { composer, findComposer, logOf, ownTurnStarts, renderPanel, settle } from "../chat-panel-fixtures";
import { stubFocusVisible, stubResizeObservers, stubThreadDom, successReply } from "../helpers";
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
