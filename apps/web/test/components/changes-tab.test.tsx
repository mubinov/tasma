import type { AcpObject, ChatEvent, TransportReply } from "@tasma/protocol";
import { act, cleanup, createEvent, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChangesTarget } from "../../src/components/changed-files";
import { codeColorClient } from "../../src/lib/shiki-client";
import { panelView, useSidePanelStore } from "../../src/store/side-panel";
import { chatPath, chatRecord, eventsPath } from "../chat-daemon";
import { chatEntries, textChunk, toolCall, toolCallUpdate, turnEnd, userMessage } from "../chat-fixtures";
import { BROKEN, missing, NOW, OPEN_PATH, renderDashboard, stubDashboard, stubLayout } from "../dashboard-fixtures";
import { filePath, fileReply } from "../file-daemon";
import { LINE, stubCodeLayout, stubColors } from "../file-view-fixtures";
import { heldBack, stubScrollIntoView, stubThreadDom, successReply, taskEvent } from "../helpers";
import { frame } from "../setup/notice-store";
import { MAIN, openTabs, panel, stubInert, tab, tabNames, TASK } from "../side-panel-fixtures";
import { spoken } from "../update-fixtures";

const CART = "/work/saga/src/cart.ts";
const ORDER = "/work/saga/src/order.ts";
const NOTES = "/tmp/notes.txt";
const TAB_KEY = "changes:SAGA/SAGA-3/2";

/** The height that the stub gives the header of a file with no height in `headers`. */
const HEADER = 36;

/** By the text of the path. */
const headers = new Map<string, number>();

let colorJobs: ReturnType<typeof stubColors>;
let layout: ReturnType<typeof stubCodeLayout>;

/** Gives the files of the scroll region their places: jsdom has no layout. */
function stubFileLayout(): void {
  const original = Object.getOwnPropertyDescriptor(Element.prototype, "getBoundingClientRect")!.value as () => DOMRect;
  const headerOf = (section: Element) => headers.get(section.querySelector("h3")!.textContent) ?? HEADER;
  const heightOf = (section: Element) => (
    headerOf(section) + Number.parseFloat(section.querySelector<HTMLElement>("[data-changed-lines]")?.style.height ?? "0") * 16
  );
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const section = this.closest("section:has(> .sticky)");
    if (section === null) {
      return original.call(this);
    }
    const before = [...section.parentElement!.children].slice(0, [...section.parentElement!.children].indexOf(section));
    const top = before.reduce((sum, one) => sum + heightOf(one), 0) - section.closest("[role=group]")!.scrollTop;
    if (this === section) {
      return new DOMRect(0, top, 500, heightOf(section));
    }
    return this === section.firstElementChild
      ? new DOMRect(0, Math.min(Math.max(top, 0), top + heightOf(section) - headerOf(section)), 500, headerOf(section))
      : new DOMRect(0, top + headerOf(section), 500, heightOf(section) - headerOf(section));
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  stubThreadDom();
  stubLayout();
  layout = stubCodeLayout();
  headers.clear();
  stubFileLayout();
  colorJobs = stubColors(codeColorClient);
  stubScrollIntoView();
  stubInert();
  useSidePanelStore.setState({ panels: new Map(), views: new Map(), width: null });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

let lastTool = 0;

/** A completed edit of one file. */
function edit(path: string, oldText: string | null, newText: string, line?: number): ChatEvent[] {
  lastTool += 1;
  const locations: AcpObject[] = line === undefined ? [] : [{ path, line }];
  return [toolCall({
    toolCallId: `tool-${String(lastTool)}`,
    title: "Edit",
    kind: "edit",
    status: "completed",
    content: [{ type: "diff", path, oldText, newText }],
    locations,
  })];
}

/** `count` lines, each with the name. */
function lines(name: string, count: number): string {
  return Array.from({ length: count }, (_, index) => `${name} ${String(index + 1)}`).join("\n");
}

type TabOptions = {
  path?: string;
  replies?: Record<string, TransportReply | Promise<TransportReply>>;
  /** The test answers the log itself. */
  held?: boolean;
  strict?: boolean;
};

/** The Chats screen with chat 2 of SAGA-3 open, and the tab of its changes. */
async function renderTab(
  events: readonly ChatEvent[],
  { path, replies = {}, held = false, strict = false }: TabOptions = {},
) {
  const stub = stubDashboard({ [chatPath()]: successReply(chatRecord({ seq: events.length })), ...replies });
  if (!held && events.length > 0) {
    stub.serve(0, { cursor: events.length, entries: chatEntries(events) });
  }
  await renderDashboard(stub, OPEN_PATH, { strict });
  await frame();
  let cursor = events.length;
  const open = async (next?: string): Promise<ChangesTarget> => {
    const target: ChangesTarget = { kind: "changes", chat: MAIN, ...(next === undefined ? {} : { path: next }) };
    openTabs([target]);
    await act(async () => {});
    await frame();
    // The log can be ready after the first frame.
    await frame();
    return target;
  };
  await open(path);

  return {
    stub,
    open,
    user: userEvent.setup(),
    /** New events of the chat. */
    add: async (added: readonly ChatEvent[]): Promise<void> => {
      const after = cursor;
      cursor += added.length;
      await act(async () => {
        stub.answer(after, { cursor, entries: chatEntries(added, after + 1) });
      });
      await frame();
    },
  };
}

const content = () => within(panel()).getByRole("tabpanel");
const inTab = () => within(content());
const region = () => inTab().getByRole("group", { name: /^Changes, / });
const noRegion = () => inTab().queryByRole("group", { name: /^Changes, / }) === null;
const status = () => inTab().getByRole("status").textContent;
const filter = (name: string) => inTab().getByRole("radio", { name });
const picked = () => inTab().getAllByRole("radio").filter((one) => one.getAttribute("aria-checked") === "true")
  .map((one) => one.textContent);
const pathButtons = () => inTab().getAllByRole("heading", { level: 3 }).map((one) => within(one).getByRole("button"));
const paths = () => pathButtons().map((one) => one.textContent);
const totals = () => inTab().getByText("Show").parentElement!.textContent;
const focused = () => document.activeElement;
const place = () => region().scrollTop;

function fileLines(path: string): HTMLElement {
  return inTab().getByRole("button", { name: path }).closest("section")!.querySelector<HTMLElement>("[data-changed-lines]")!;
}

/** The numbers of the drawn lines of a file, from 0. */
function drawn(path: string): number[] {
  return [...fileLines(path).children].map((line) => Number((line as HTMLElement).dataset.line));
}

function range(first: number, last: number): number[] {
  return Array.from({ length: last - first + 1 }, (_, index) => first + index);
}

function scroll(top: number): void {
  region().scrollTop = top;
  fireEvent.scroll(region());
}

function textAt(path: string, line: number): Node {
  const code = fileLines(path).querySelector(`[data-line="${String(line)}"] [data-code-text]`)!;
  return document.createTreeWalker(code, NodeFilter.SHOW_TEXT).nextNode()!;
}

function select(anchor: Node, anchorOffset: number, focus: Node, focusOffset: number): void {
  act(() => {
    document.getSelection()!.setBaseAndExtent(anchor, anchorOffset, focus, focusOffset);
    document.dispatchEvent(new Event("selectionchange"));
  });
}

function copied(): string | null {
  const setData = vi.fn<(type: string, text: string) => void>();
  const event = createEvent.copy(region(), { clipboardData: { setData } });
  fireEvent(region(), event);
  return event.defaultPrevented ? setData.mock.calls[0]![1] : null;
}

const TWO_REPLIES = [
  userMessage("Change the cart."),
  ...edit(CART, "a\nb\n", "a\nc\nd\n", 41),
  ...edit(NOTES, null, "note"),
  ...edit(CART, "x\n", "x\ny\n", 3),
  turnEnd(),
  userMessage("Now the order."),
  ...edit(ORDER, "one", "two"),
  textChunk("Done."),
  turnEnd(),
];

describe("the list", () => {
  it("shows the files of the whole chat in the order of their first edit, with the totals", async () => {
    await renderTab(TWO_REPLIES);

    expect(tabNames()).toEqual(["Changes"]);
    expect(picked()).toEqual(["Whole chat"]);
    expect(screen.getByRole("radiogroup", { name: "Show" })).toBeTruthy();
    expect(region().getAttribute("aria-label")).toBe("Changes, whole chat");
    expect(region().tabIndex).toBe(0);
    expect(paths()).toEqual(["src/cart.ts", NOTES, "src/order.ts"]);
    expect(totals()).toContain("3 files +5−25 lines added, 2 lines removed");
    expect(status()).toBe("");
    expect([...fileLines("src/cart.ts").children].map((line) => line.textContent)).toEqual([
      "41Edit 1 of 2, line 41: a",
      "42−Removed: b",
      "42+Added: c",
      "43+Added: d",
      "3Edit 2 of 2, line 3: x",
      "4+Added: y",
    ]);
    expect([...fileLines("src/cart.ts").children].map((line) => line.className.includes("before:bg-graphic")))
      .toEqual([false, false, false, false, true, false]);
    expect([...fileLines("src/order.ts").children].map((line) => line.textContent))
      .toEqual(["−Edit 1 of 1: Removed: one", "+Added: two"]);
  });

  it("shows the edits after the last user message with Last reply, says the totals, and keeps the focus", async () => {
    const { user } = await renderTab(TWO_REPLIES);

    await user.click(filter("Last reply"));
    await frame();

    expect(paths()).toEqual(["src/order.ts"]);
    expect(region().getAttribute("aria-label")).toBe("Changes, last reply");
    expect(focused()).toBe(filter("Last reply"));
    expect(spoken().at(-1)).toBe("Last reply: 1 file, 1 line added, 1 line removed");

    await user.keyboard("{ArrowLeft}");
    await frame();
    expect(picked()).toEqual(["Whole chat"]);
    expect(focused()).toBe(filter("Whole chat"));
    expect(spoken().at(-1)).toBe("Whole chat: 3 files, 5 lines added, 2 lines removed");
  });

  it("shows a file with an edit of no lines as its header alone", async () => {
    await renderTab([...edit(CART, "", ""), ...edit(ORDER, "a", "b")], { path: ORDER });

    const section = inTab().getByRole("button", { name: "src/cart.ts" }).closest("section")!;
    expect(section.children).toHaveLength(1);
    expect(place()).toBe(HEADER);
    scroll(0);
    select(textAt("src/order.ts", 0), 0, textAt("src/order.ts", 1), 1);
    expect(copied()).toBe("a\nb");
  });

  it.each([
    ["a file of the project", "src/cart.ts", CART, "cart.ts"],
    ["a file outside the project", NOTES, NOTES, "notes.txt"],
  ])("opens %s in a tab of the panel from its path", async (_name, shown, path, title) => {
    const { user } = await renderTab(TWO_REPLIES, { replies: { [filePath(path)]: fileReply("a", "1") } });

    await user.click(inTab().getByRole("button", { name: shown }));

    await waitFor(() => {
      expect(tabNames()).toEqual(["Changes", title]);
    });
    expect(useSidePanelStore.getState().panels.get("SAGA/SAGA-3/2")!.tabs[1])
      .toEqual({ kind: "file", tag: "SAGA", path });
    expect(focused()).toBe(tab(title));
  });
});

describe("the states", () => {
  it("shows Loading with no bar until the log is ready", async () => {
    const events = [userMessage("Hello")];
    const { stub } = await renderTab(events, { held: true });
    expect(status()).toBe("Loading the changes");
    expect(inTab().queryByRole("radiogroup")).toBeNull();

    await act(async () => {
      stub.answer(0, { cursor: 1, entries: chatEntries(events) });
    });

    expect(status()).toBe("No edits in this chat. File changes that a command makes do not show here.");
    expect(noRegion()).toBe(true);
    expect(totals()).toBe("ShowWhole chatLast reply");
  });

  it("says that the last reply has no edits, with no announcement of the totals", async () => {
    const { user } = await renderTab([...edit(CART, "a", "b"), userMessage("Thanks.")]);
    const before = spoken().length;

    await user.click(filter("Last reply"));
    await frame();

    expect(status()).toBe("No edits in the last reply.");
    expect(noRegion()).toBe(true);
    expect(spoken()).toHaveLength(before);
  });

  it("offers a new read of a record that cannot be read, and moves the focus to the tab panel", async () => {
    const { stub, user } = await renderTab(TWO_REPLIES, { replies: { [chatPath()]: BROKEN } });
    expect(status()).toBe("The changes cannot be read.");
    const { reply, answer } = heldBack();
    stub.replies[chatPath()] = reply;

    await user.click(inTab().getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(status()).toBe("Loading the changes");
    });
    await waitFor(() => {
      expect(focused()).toBe(content());
    });
    await act(async () => {
      answer(successReply(chatRecord({ seq: TWO_REPLIES.length })));
    });

    await waitFor(() => {
      expect(paths()).toHaveLength(3);
    });
    expect(status()).toBe("");
  });

  it("says that the chat does not exist, also after the list showed", async () => {
    const { stub } = await renderTab(TWO_REPLIES);
    stub.replies[chatPath()] = BROKEN;
    await stub.send([taskEvent("SAGA-3", "deleted")]);
    await frame();
    expect(status()).toBe("");
    expect(paths()).toHaveLength(3);

    stub.replies[chatPath()] = missing("chat-not-found");
    await stub.send([taskEvent("SAGA-3", "deleted")]);

    await waitFor(() => {
      expect(status()).toBe("This chat does not exist.");
    });
    expect(noRegion()).toBe(true);
    expect(inTab().queryByRole("radiogroup")).toBeNull();
    expect(inTab().queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("keeps the list under the text of a log that cannot be read", async () => {
    const { stub } = await renderTab(TWO_REPLIES);

    await act(async () => {
      stub.refuse(TWO_REPLIES.length);
    });

    await waitFor(() => {
      expect(status()).toBe("The changes cannot be read now. Tasma tries again.");
    }, { timeout: 5000 });
    expect(paths()).toHaveLength(3);
  });

  it("starts again from Loading after a reset of the log", async () => {
    const { stub } = await renderTab(TWO_REPLIES);
    const { reply, answer } = heldBack();

    await act(async () => {
      stub.answer(TWO_REPLIES.length, { reset: true, cursor: 0 });
      stub.replies[eventsPath(0)] = reply;
    });
    await waitFor(() => {
      expect(status()).toBe("Loading the changes");
    });
    expect(noRegion()).toBe(true);
    stub.hold(TWO_REPLIES.length);
    await act(async () => {
      answer(successReply({ cursor: TWO_REPLIES.length, entries: chatEntries(TWO_REPLIES) }));
    });

    await waitFor(() => {
      expect(paths()).toHaveLength(3);
    });
  });
});

describe("the drawing", () => {
  it("draws only the lines near the view, in one long file and in many files", async () => {
    const many = Array.from({ length: 30 }, (_, index) => edit(`/work/saga/f${String(index)}.ts`, null, lines("x", 10)));
    await renderTab([...edit(CART, null, lines("cart", 1000)), ...many.flat()]);
    expect(drawn("src/cart.ts")).toEqual(range(0, 38));
    expect(fileLines("src/cart.ts").style.height).toBe("1250rem");
    expect(drawn("f0.ts")).toEqual([]);

    scroll(HEADER + 500 * LINE);
    expect(drawn("src/cart.ts")).toEqual(range(480, 539));

    scroll(HEADER + 1000 * LINE);
    expect(drawn("src/cart.ts")).toEqual(range(980, 999));
    expect(drawn("f0.ts")).toEqual(range(0, 9));
    expect(drawn("f20.ts")).toEqual([]);
  });

  it("draws more lines when the region gets higher", async () => {
    await renderTab(edit(CART, null, lines("cart", 1000)));

    layout.layout.height = 800;
    layout.resizes.report(region());

    expect(drawn("src/cart.ts")).toEqual(range(0, 58));
  });

  it("makes each file as wide as the longest line of all files", async () => {
    await renderTab([...edit(CART, "a", "b"), ...edit(ORDER, null, "x".repeat(300), 12_345)]);

    expect((region().firstElementChild as HTMLElement).style.width).toBe("calc(307ch + 2.625rem)");
  });

  it("asks for the colors of an edit when it comes near, one time, also after a change of the filter", async () => {
    const { user } = await renderTab([
      ...edit(CART, "old", lines("cart", 100)),
      userMessage("Next"),
      ...edit(ORDER, "let a", "let b"),
    ]);
    expect(colorJobs.map(({ text, language }) => [text.slice(0, 6), language])).toEqual([["old", "ts"], ["cart 1", "ts"]]);

    scroll(HEADER + 100 * LINE);
    expect(colorJobs.slice(2).map(({ text }) => text)).toEqual(["let a", "let b"]);
    colorJobs[2]!.send([[{ text: "let", style: { color: "red" } }, { text: " a" }]]);
    colorJobs[3]!.send([[{ text: "let", style: { color: "blue" } }, { text: " b" }]]);
    expect(within(fileLines("src/order.ts")).getAllByText("let").map((one) => one.style.color)).toEqual(["red", "blue"]);

    await user.click(filter("Last reply"));
    expect(within(fileLines("src/order.ts")).getAllByText("let").map((one) => one.style.color)).toEqual(["red", "blue"]);
    expect(colorJobs).toHaveLength(4);
    expect(colorJobs.some(({ cancelled }) => cancelled)).toBe(false);

    openTabs([TASK]);
    expect(colorJobs.every(({ cancelled }) => cancelled)).toBe(true);
  });
});

describe("the copy", () => {
  it("gives the text of the selected lines, also of lines that are not drawn", async () => {
    await renderTab(edit(CART, null, lines("cart", 500)));
    const start = textAt("src/cart.ts", 1);
    select(start, 3, start, 5);
    scroll(HEADER + 300 * LINE);
    expect(drawn("src/cart.ts")[0]).toBe(1);

    select(start, 5, textAt("src/cart.ts", 299), 4);
    scroll(HEADER + 150 * LINE);
    expect(drawn("src/cart.ts")).not.toContain(200);

    expect(copied()).toBe(["2", ...range(3, 299).map((number) => `cart ${String(number)}`), "cart"].join("\n"));
  });

  it("gives the lines of several files with no headers and no hidden words, in either direction", async () => {
    await renderTab(TWO_REPLIES);
    const [start, end] = [textAt("src/cart.ts", 4), textAt("src/order.ts", 1)];

    select(start, 0, end, 2);
    expect(copied()).toBe("x\ny\nnote\none\ntw");
    select(end, 2, start, 0);
    expect(copied()).toBe("x\ny\nnote\none\ntw");
  });

  it("leaves the copy to the browser with no selection, with an end before the list, and inside a header", async () => {
    await renderTab(TWO_REPLIES);
    expect(copied()).toBeNull();

    const start = textAt("src/cart.ts", 0);
    select(start, 0, start, 0);
    expect(copied()).toBeNull();
    select(start, 1, inTab().getByText("Show").firstChild!, 0);
    expect(copied()).toBeNull();
    const path = pathButtons()[1]!.firstChild!;
    select(path, 0, path, 4);
    expect(copied()).toBeNull();
  });

  // WebKit puts the end of a selection of full lines at the next text of the page.
  it.each([
    ["in the next header", () => inTab().getAllByRole("heading", { level: 3 })[1]!, "\n"],
    ["after the list", () => document.body.lastElementChild!, "\none\ntwo"],
  ])("gives all lines, also those that are not drawn, with an end %s", async (_name, outside, rest) => {
    await renderTab([...edit(CART, null, lines("cart", 500)), ...edit(ORDER, "one", "two")]);
    const start = textAt("src/cart.ts", 1);
    select(start, 0, outside(), 0);
    scroll(HEADER + 480 * LINE);
    expect(drawn("src/cart.ts")).not.toContain(200);
    const expected = range(2, 500).map((number) => `cart ${String(number)}`).join("\n") + rest;

    expect(copied()).toBe(expected);
    select(outside(), 0, start, 0);
    expect(copied()).toBe(expected);
  });

  it("goes past a file with no lines from an end in its header", async () => {
    await renderTab([...edit(CART, "a", "b"), ...edit(NOTES, "", ""), ...edit(ORDER, "c", "d"), ...edit("/tmp/last.txt", "", "")]);
    const [, notes, order, last] = inTab().getAllByRole("heading", { level: 3 });

    select(textAt("src/cart.ts", 0), 0, notes!, 0);
    expect(copied()).toBe("a\nb\n");
    select(notes!, 0, last!, 0);
    expect(copied()).toBe("c\nd");
    select(notes!, 0, order!, 0);
    expect(copied()).toBeNull();
  });

  it("leaves the copy to the browser with no lines in all files", async () => {
    await renderTab([...edit(CART, "", ""), ...edit(ORDER, "", "")]);
    const [cart, order] = pathButtons();

    select(cart!.firstChild!, 0, order!.firstChild!, 3);

    expect(copied()).toBeNull();
  });

  it("keeps the selection when an edit comes after the lines, and removes it when earlier lines change", async () => {
    const first = edit(CART, "a", "b");
    const { add } = await renderTab(first);
    select(textAt("src/cart.ts", 0), 0, textAt("src/cart.ts", 1), 1);

    await add(edit(CART, "c", "d"));
    expect(drawn("src/cart.ts")).toHaveLength(4);
    expect(copied()).toBe("a\nb");

    await add([toolCallUpdate({
      toolCallId: `tool-${String(lastTool - 1)}`,
      content: [{ type: "diff", path: CART, oldText: "a", newText: "z" }],
    })]);
    expect(document.getSelection()!.rangeCount).toBe(0);
  });

  it.each(["forward", "backward"])("removes a %s selection over two files when only the first file changes", async (way) => {
    const { add } = await renderTab([...edit(CART, "a", "b"), ...edit(ORDER, "c", "d")]);
    const [start, end] = [textAt("src/cart.ts", 0), textAt("src/order.ts", 1)];
    if (way === "forward") {
      select(start, 0, end, 1);
    } else {
      select(end, 1, start, 0);
    }

    await add([toolCallUpdate({
      toolCallId: `tool-${String(lastTool - 1)}`,
      content: [{ type: "diff", path: CART, oldText: "a", newText: "z" }],
    })]);

    expect(document.getSelection()!.rangeCount).toBe(0);
    expect(paths()).toEqual(["src/cart.ts", "src/order.ts"]);
  });

  it("removes the selection at a change of the filter that keeps the lines", async () => {
    await renderTab(edit(CART, "a", "b"));
    select(textAt("src/cart.ts", 0), 0, textAt("src/cart.ts", 1), 1);

    // A click of user-event moves the selection itself.
    fireEvent.click(filter("Last reply"));

    expect(picked()).toEqual(["Last reply"]);
    expect(paths()).toEqual(["src/cart.ts"]);
    expect(document.getSelection()!.rangeCount).toBe(0);
  });

  it("finds no line at an end of the selection in a file that is out of view", async () => {
    await renderTab([...edit(CART, null, lines("cart", 200)), ...edit(ORDER, "a", "b")]);
    const far = fileLines("src/order.ts");
    expect(far.children).toHaveLength(0);

    select(textAt("src/cart.ts", 0), 0, far, 0);

    expect(copied()).toBeNull();
  });
});

describe("an update of the chat", () => {
  it("shows a new edit, says nothing, and keeps the line at the top when lines come above it", async () => {
    const { add } = await renderTab([
      userMessage("Change both."),
      ...edit(CART, "a", "b"),
      ...edit(ORDER, null, lines("order", 200)),
    ]);
    const top = 2 * HEADER + 2 * LINE + 50 * LINE + 7;
    scroll(top);
    const said = spoken().length;

    await add(edit(CART, null, lines("new", 30)));

    expect(place()).toBe(top + 30 * LINE);
    expect(drawn("src/order.ts")).toContain(51);
    expect(spoken()).toHaveLength(said);

    await add(edit(ORDER, "c", "d"));
    expect(place()).toBe(top + 30 * LINE);
  });

  it("keeps the header at the top when the first edit of its file changes", async () => {
    const { add } = await renderTab([...edit(CART, "a", "b"), ...edit(ORDER, null, lines("order", 200))]);
    const orderTool = `tool-${String(lastTool)}`;
    scroll(2 * HEADER + 2 * LINE);

    await add([
      ...edit(CART, "c", "d"),
      toolCallUpdate({ toolCallId: orderTool, content: [{ type: "diff", path: ORDER, oldText: "x", newText: "y" }] }),
    ]);

    expect(place()).toBe(2 * HEADER + 4 * LINE);
  });

  it("keeps the place at a file with no lines", async () => {
    const { add } = await renderTab([...edit(CART, "a", "b"), ...edit(NOTES, "", ""), ...edit(ORDER, null, lines("x", 99))]);
    scroll(HEADER + 2 * LINE);

    await add(edit(CART, "c", "d"));

    expect(place()).toBe(HEADER + 4 * LINE);
  });

  it("keeps the next file at its place when an edit comes after the lines that the header above it covers", async () => {
    const { add } = await renderTab([...edit(CART, "a", "b"), ...edit(ORDER, null, lines("order", 200))]);
    scroll(2 * LINE + 10);

    await add(edit(CART, "c", "d"));

    expect(place()).toBe(4 * LINE + 10);
  });

  it("keeps its place in a bounce past the last line", async () => {
    const { add } = await renderTab(edit(CART, null, lines("cart", 100)));
    scroll(HEADER + 120 * LINE);

    await add(edit(CART, "c", "d"));

    expect(place()).toBe(HEADER + 120 * LINE);
  });

  it("keeps the first line under its header when a narrower region makes the header higher", async () => {
    await renderTab(TWO_REPLIES);

    headers.set("src/cart.ts", HEADER + 18);
    layout.resizes.report(region());

    expect(place()).toBe(0);
  });

  it("moves by the growth of the headers above the file at the top, and not of its own header", async () => {
    await renderTab([...edit(CART, "a", "b"), ...edit(ORDER, null, lines("order", 200))]);
    const top = HEADER + 2 * LINE + 50 * LINE + 7;
    scroll(top);

    headers.set("src/cart.ts", HEADER + 18);
    headers.set("src/order.ts", HEADER + 36);
    layout.resizes.report(region());

    expect(place()).toBe(top + 18);
  });

  it("moves to the top for a new user message with Last reply, and shows the edits of its reply from the top", async () => {
    const { add, user } = await renderTab(edit(CART, null, lines("cart", 200)));
    await user.click(filter("Last reply"));
    scroll(50 * LINE);
    region().focus();

    await add([userMessage("Next")]);
    expect(status()).toBe("No edits in the last reply.");
    await waitFor(() => {
      expect(focused()).toBe(content());
    });

    await add(edit(ORDER, null, lines("order", 200)));
    expect(status()).toBe("");
    expect(place()).toBe(0);

    scroll(50 * LINE);
    await add([userMessage("More"), ...edit(ORDER, null, lines("more", 200))]);
    expect(place()).toBe(0);
  });

  it("moves to the top at a change of the filter", async () => {
    const { user } = await renderTab(edit(CART, null, lines("cart", 200)));
    scroll(50 * LINE);
    region().scrollLeft = 30;

    await user.click(filter("Last reply"));

    expect([place(), region().scrollLeft]).toEqual([0, 0]);
    expect(drawn("src/cart.ts")[0]).toBe(0);
  });
});

describe("the file to show", () => {
  const LONG = [
    userMessage("Change the cart."),
    ...edit(CART, null, lines("cart", 100)),
    userMessage("Now the order."),
    ...edit(ORDER, null, lines("order", 100)),
  ];
  const ORDER_TOP = HEADER + 100 * LINE;

  it.each([false, true])("puts the header of the file at the top, and says its counts (strict: %s)", async (strict) => {
    await renderTab(LONG, { path: ORDER, strict });

    expect(place()).toBe(ORDER_TOP);
    expect(drawn("src/order.ts")[0]).toBe(0);
    expect(spoken()).toEqual(["Changes opened in the side panel", "order.ts: 100 lines added, 0 lines removed"]);
  });

  it("keeps the header of the file at the top when the browser drops the fraction of the scroll position", async () => {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called with the element as `this`
    const setTop = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!.set!;
    vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, top) {
      setTop.call(this, Math.trunc(top));
    });
    headers.set("src/cart.ts", HEADER + 0.58);
    const { add } = await renderTab(LONG, { path: ORDER });
    expect(place()).toBe(ORDER_TOP);

    await add(edit(CART, null, lines("new", 30)));

    expect(place()).toBe(ORDER_TOP + 30 * LINE);
  });

  it("says the counts of the last reply for a file that the last reply has", async () => {
    const { open, user } = await renderTab(TWO_REPLIES.concat(edit(CART, "e", "f")));
    await user.click(filter("Last reply"));

    await open(CART);

    expect(picked()).toEqual(["Last reply"]);
    expect(spoken().at(-1)).toBe("cart.ts: 1 line added, 1 line removed");
  });

  it("goes to the same file again for each click", async () => {
    const { open } = await renderTab(LONG, { path: ORDER });
    scroll(0);
    region().scrollLeft = 40;

    await open(ORDER);

    expect([place(), region().scrollLeft]).toEqual([ORDER_TOP, 0]);
    expect(spoken().filter((words) => words.startsWith("order.ts:"))).toHaveLength(2);
  });

  it("changes to the whole chat for a file that is not in the last reply, and says it in one message", async () => {
    const { open, user } = await renderTab(LONG);
    await user.click(filter("Last reply"));

    await open(ORDER);
    expect(picked()).toEqual(["Last reply"]);
    await open(CART);

    expect(picked()).toEqual(["Whole chat"]);
    expect(place()).toBe(0);
    expect(spoken().at(-1)).toBe("Whole chat. cart.ts: 100 lines added, 0 lines removed");
    expect(panelView(MAIN, TAB_KEY)!.changes).toBe("chat");
    expect([filter("Whole chat").tabIndex, filter("Last reply").tabIndex]).toEqual([0, -1]);
    act(() => {
      filter("Whole chat").focus();
    });
    await user.keyboard("{ArrowRight}");
    expect(picked()).toEqual(["Last reply"]);
    expect([filter("Whole chat").tabIndex, filter("Last reply").tabIndex]).toEqual([-1, 0]);
  });

  it("waits for a file that comes after the click, and keeps the filter until then", async () => {
    const { add, open, user } = await renderTab(LONG);
    await user.click(filter("Last reply"));
    await open(NOTES);
    expect(picked()).toEqual(["Last reply"]);
    scroll(20);
    fireEvent.keyDown(region(), { key: "Shift" });
    fireEvent.keyDown(region(), { key: "ArrowDown", repeat: true });

    await add(edit(NOTES, null, "note"));

    expect(place()).toBe(HEADER + 100 * LINE);
    expect(spoken().at(-1)).toBe("notes.txt: 1 line added, 0 lines removed");
  });

  it.each([
    ["wheel", () => fireEvent.wheel(region())],
    ["key", () => fireEvent.keyDown(content(), { key: "ArrowDown" })],
    ["pointer press", () => fireEvent.pointerDown(region())],
  ])("does not go to the file after a %s of the user", async (_name, input) => {
    const { add, open } = await renderTab(LONG);
    const target = await open(NOTES);

    input();
    await add(edit(NOTES, null, "note"));

    expect(place()).toBe(0);
    expect(spoken().some((words) => words.startsWith("notes.txt"))).toBe(false);
    expect(panelView(MAIN, TAB_KEY)!.shownTarget).toEqual(target);
  });

  it("has its last filter and position after a return, and does not go to the file again", async () => {
    const { user } = await renderTab(LONG, { path: CART });
    await user.click(filter("Last reply"));
    scroll(300);

    openTabs([TASK]);
    await user.click(tab("Changes"));
    await waitFor(() => {
      expect(noRegion()).toBe(false);
    });

    expect(picked()).toEqual(["Last reply"]);
    expect(place()).toBe(300);
    expect(drawn("src/order.ts")).toContain(30);
  });

  it("shows a new last reply from its top after a return", async () => {
    const { add, user } = await renderTab(LONG);
    await user.click(filter("Last reply"));
    scroll(300);

    openTabs([TASK]);
    await add([userMessage("Next"), ...edit(ORDER, null, lines("next", 100))]);
    await user.click(tab("Changes"));
    await waitFor(() => {
      expect(textAt("src/order.ts", 0).textContent).toBe("next 1");
    });

    expect(picked()).toEqual(["Last reply"]);
    expect(place()).toBe(0);
  });
});
