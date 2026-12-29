import type { ChatEvent, TransportReply } from "@tasma/protocol";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { appAvailable } from "../../src/api/app";
import { browseFileOutsideRepository, openFile } from "../../src/api/files";
import { codeColorClient } from "../../src/lib/shiki-client";
import type { PanelTarget } from "../../src/lib/side-panel-targets";
import { useNoticeStore } from "../../src/store/notices";
import { useSidePanelStore } from "../../src/store/side-panel";
import { useUiStore } from "../../src/store/ui";
import { chatPath, chatRecord } from "../chat-daemon";
import { BASH_OPTIONS, chatEntries, permissionRequest, textChunk, thoughtChunk, toolCall, turnEnd, userMessage } from "../chat-fixtures";
import { itemLink, ITEMS, itemLinks, NOW, OPEN, OPEN_PATH, recordFocus, renderDashboard, stubDashboard, stubLayout } from "../dashboard-fixtures";
import { filePath, fileReadsSettled, fileRefusal, fileReply, pictureReply, unchangedReply } from "../file-daemon";
import { stubColors } from "../file-view-fixtures";
import { heldBack, stubScrollIntoView, stubThreadDom, successReply } from "../helpers";
import { stubWindowWidth } from "../setup/match-media";
import { frame, recordAnnounced } from "../setup/notice-store";
import { MAIN, noPanel, openTabs, panel, stubInert, tab, tabNames } from "../side-panel-fixtures";
import { comment, task, TASK_PATH } from "../task-screen-fixtures";

vi.mock(import("../../src/api/app"), () => ({ appAvailable: vi.fn() }));

vi.mock(import("../../src/api/files"), async (importOriginal) => ({
  ...await importOriginal(),
  openFile: vi.fn(),
  browseFileOutsideRepository: vi.fn(),
}));

const PAGE = "/tasks/SAGA/SAGA-3";
const CHAT_PAGE = `${PAGE}?chat=2`;
const CART = "/repos/saga/src/cart.ts";
const ORDER = "/repos/saga/src/order.ts";
const README = "/repos/saga/README.md";
const OUTSIDE = "/tmp/notes.txt";
const CART_LINE: PanelTarget = { kind: "file", tag: "SAGA", path: CART, line: 2 };
const OUTSIDE_LINE: PanelTarget = { kind: "file", tag: "SAGA", path: OUTSIDE, line: 4 };
const README_TAB: PanelTarget = { kind: "file", tag: "SAGA", path: README };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.mocked(appAvailable).mockReturnValue(true);
  vi.mocked(openFile).mockReset().mockResolvedValue();
  vi.mocked(browseFileOutsideRepository).mockReset().mockResolvedValue(true);
  stubThreadDom();
  stubLayout();
  stubScrollIntoView();
  stubInert();
  stubColors(codeColorClient);
  useSidePanelStore.setState({ panels: new Map(), views: new Map(), width: null });
  useUiStore.setState({ lastDashboard: null, chatMove: null });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const EVENTS: readonly ChatEvent[] = [
  userMessage("Where is the merge?"),
  thoughtChunk("I look at [the first idea](src/cart.ts#L2)."),
  toolCall({
    toolCallId: "t1",
    title: "Edit",
    kind: "edit",
    status: "completed",
    content: [ORDER, CART].map((path) => ({ type: "diff", path, oldText: "a", newText: "b\nc" })),
  }),
  textChunk(`In [the merge](src/cart.ts#L2), [the rules](README.md), [the notes](${OUTSIDE}#L4) and [the next task](tasma://task/SAGA-4).`),
  turnEnd(),
];

const LOG = { cursor: EVENTS.length, entries: chatEntries(EVENTS) };

type OpenOptions = {
  replies?: Record<string, TransportReply | Promise<TransportReply>>;
  strict?: boolean;
  /** The log of chat 2. */
  log?: typeof LOG;
};

/** The app at `path`, with the chats 1, 2 and 3 of the task. Chat 2 has the links, the edits and their row. */
async function open(path = CHAT_PAGE, { replies = {}, strict = false, log = LOG }: OpenOptions = {}) {
  const cart = fileReply("one\ntwo\nthree", "1");
  const readme = fileReply("# Rules", "1");
  const stub = stubDashboard({
    [chatPath()]: successReply(chatRecord({ seq: log.cursor, folder: "/repos/saga" })),
    [chatPath(1)]: successReply(chatRecord({ chat: 1, seq: 1 })),
    [chatPath(3)]: successReply(chatRecord({ chat: 3, seq: 1 })),
    "/chats/SAGA-3/2": successReply(OPEN),
    "/chats/SAGA-3/1": successReply(ITEMS[2]!),
    [filePath(CART)]: cart,
    [filePath(CART, "1")]: cart,
    [filePath(README)]: readme,
    [filePath(README, "1")]: readme,
    [filePath(OUTSIDE)]: fileReply("a\nb\nc\nd", "1"),
    ...replies,
  });
  stub.serve(0, log);
  for (const chat of [1, 3]) {
    stub.serve(0, { cursor: 1, entries: chatEntries([userMessage("Rename the parser.")]) }, chat);
  }
  const router = await renderDashboard(stub, path, { strict });
  return { stub, router, user: userEvent.setup() };
}

type Router = Awaited<ReturnType<typeof open>>["router"];

const link = (name = "the merge") => screen.findByRole("link", { name });
const row = () => screen.findByRole("button", { name: /^Edited 2 files/ });
const panels = () => useSidePanelStore.getState().panels;
const targets = () => panels().get("SAGA/SAGA-3/2")?.tabs;
const place = (router: Router) => router.state.location.href;

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    element.focus();
    fireEvent.click(element);
  });
}

/** Waits for the Chats screen with chat 2 and its transcript. */
async function moved(router: Router): Promise<void> {
  await waitFor(() => {
    expect(router.state.location).toMatchObject({ pathname: "/", search: { task: "SAGA-3", chat: "2" } });
  });
  await waitFor(() => {
    expect(screen.queryByRole("link", { name: "the merge" })).not.toBeNull();
  });
  await fileReadsSettled(router);
}

/** Every answer of the daemon arrived, and the app is still on the task page with no tab. */
async function stayed(router: Router, path = CHAT_PAGE): Promise<void> {
  await fileReadsSettled(router);
  expect(place(router)).toBe(path);
  expect(panels().size).toBe(0);
  expect(useUiStore.getState().chatMove).toBeNull();
}

async function goBack(router: Router): Promise<void> {
  act(() => {
    router.history.back();
  });
  await waitFor(() => {
    expect(place(router)).toBe(CHAT_PAGE);
  });
}

async function goForward(router: Router): Promise<void> {
  act(() => {
    router.history.forward();
  });
  await moved(router);
}

describe("a click in the chat of the task page", () => {
  it.each<[string, PanelTarget, (user: ReturnType<typeof userEvent.setup>) => Promise<HTMLElement>]>([
    ["a file link", CART_LINE, () => link()],
    ["a file link with no line", README_TAB, () => link("the rules")],
    ["a link to a file outside the project", OUTSIDE_LINE, () => link("the notes")],
    ["a file link in a thought", CART_LINE, async (user) => {
      await user.click(await screen.findByRole("button", { name: /^Reasoning/ }));
      return link("the first idea");
    }],
    ["the row of the edits", { kind: "changes", chat: MAIN, path: ORDER }, row],
    ["the control of a small diff", { kind: "changes", chat: MAIN, path: CART }, async (user) => {
      await user.click(await screen.findByRole("button", { name: /1 tool call/ }));
      return screen.getByRole("button", { name: "Show in Changes: cart.ts" });
    }],
  ])("opens the chat on the Chats screen with the target of %s", async (_name, target, find) => {
    const { router, user } = await open();
    const entries = router.history.length;
    await click(await find(user));
    await moved(router);

    expect(targets()).toEqual([target]);
    expect(place(router)).toBe(OPEN_PATH);
    expect(router.history.length).toBe(entries + 1);
    expect(openFile).not.toHaveBeenCalled();
  });

  it("moves also for a click with a modifier key", async () => {
    const { router } = await open();
    const element = await link();
    await act(async () => {
      fireEvent.click(element, { metaKey: true });
    });
    await moved(router);

    expect(targets()).toEqual([CART_LINE]);
  });

  it("shows a link in the browser, which moves", async () => {
    vi.mocked(appAvailable).mockReturnValue(false);
    const { router } = await open(CHAT_PAGE, { replies: { [TASK_PATH]: task({ body: "See [the plan](/repos/saga/src/cart.ts)." }) } });
    const element = await link();
    expect(screen.queryByRole("link", { name: "the plan" })).toBeNull();
    await click(element);
    await moved(router);

    expect(targets()).toEqual([CART_LINE]);
  });

  it("opens the editor for a link in the body and in a comment", async () => {
    const { router } = await open(CHAT_PAGE, {
      replies: {
        [TASK_PATH]: task({
          body: "See [the plan](/repos/saga/src/cart.ts#L2).",
          comments: [comment(1, { body: "See [the report](/repos/saga/README.md)." })],
        }),
      },
    });
    await link();
    await click(await link("the plan"));
    await click(await link("the report"));

    expect(vi.mocked(openFile).mock.calls).toEqual([[CART, 2], [README, undefined]]);
    await stayed(router);
  });

  it("opens the task of a task link on the task page", async () => {
    const { router } = await open();
    await click(await link("the next task"));
    await waitFor(() => {
      expect(router.state.location.pathname).toBe("/tasks/SAGA/SAGA-4");
    });

    expect(panels().size).toBe(0);
  });
});

it("shows no control beside a small diff in the request panel of the task page", async () => {
  const events = [
    userMessage("Where is the merge?"),
    permissionRequest("r1", {
      toolCallId: "t1",
      title: "Edit",
      kind: "edit",
      status: "completed",
      content: [{ type: "diff", path: CART, oldText: "a", newText: "b\nc" }],
    }, BASH_OPTIONS),
  ];
  await open(CHAT_PAGE, { log: { cursor: events.length, entries: chatEntries(events) } });
  const request = await screen.findByRole("region", { name: /asks for permission/ });

  expect(request.textContent).toContain("cart.ts");
  expect(within(request).queryByRole("button", { name: /^Show in Changes/ })).toBeNull();
});

describe("the check of a file link", () => {
  it.each(["file-not-text", "file-too-large"] as const)("opens only the editor after %s", async (code) => {
    const { router } = await open(CHAT_PAGE, { replies: { [filePath(CART)]: fileRefusal(code) } });
    const element = await link();
    await click(element);
    await stayed(router);

    expect(openFile).toHaveBeenCalledExactlyOnceWith(CART, 2);
    expect(document.activeElement).toBe(element);
  });

  describe("to a page", () => {
    const path = "/tmp/mockup.html";
    const events = [userMessage("Where is the merge?"), textChunk(`In [the merge](src/cart.ts) on [the mockup](${path}).`), turnEnd()];
    const options = {
      log: { cursor: events.length, entries: chatEntries(events) },
      replies: { [filePath(path)]: fileReply("<p>One</p>", "1"), [filePath(path, "1")]: unchangedReply("1") },
    };

    it("stays when the page opens in the browser", async () => {
      const { router } = await open(CHAT_PAGE, options);
      const element = await link("the mockup");
      await click(element);
      await stayed(router);

      expect(browseFileOutsideRepository).toHaveBeenCalledExactlyOnceWith(path);
      expect(document.activeElement).toBe(element);
    });

    it("moves when the page is in a repository", async () => {
      vi.mocked(browseFileOutsideRepository).mockResolvedValue(false);
      const { router } = await open(CHAT_PAGE, options);
      await click(await link("the mockup"));
      await moved(router);

      expect(targets()).toEqual([{ kind: "file", tag: "SAGA", path }]);
    });

    it("stays after a key press before the answer that the page is in a repository", async () => {
      let answer: (opened: boolean) => void = () => {};
      vi.mocked(browseFileOutsideRepository).mockReturnValue(new Promise((resolve) => {
        answer = resolve;
      }));
      const { router, user } = await open(CHAT_PAGE, options);
      await click(await link("the mockup"));
      await user.keyboard("a");
      await act(async () => {
        answer(false);
      });

      await stayed(router);
    });
  });

  it("moves for a picture, which its tab shows", async () => {
    const path = "/tmp/screen.png";
    const events = [userMessage("Where is the merge?"), textChunk(`In [the merge](src/cart.ts) on [the screen](${path}).`), turnEnd()];
    const { router } = await open(CHAT_PAGE, {
      log: { cursor: events.length, entries: chatEntries(events) },
      replies: { [filePath(path)]: pictureReply("1"), [filePath(path, "1")]: unchangedReply("1") },
    });
    await click(await link("the screen"));
    await moved(router);

    expect(targets()).toEqual([{ kind: "file", tag: "SAGA", path }]);
    expect(within(panel()).getByRole("group", { name: "screen.png, picture" })).toBeTruthy();
    expect(openFile).not.toHaveBeenCalled();
  });

  it("moves after another failure, and the tab shows it", async () => {
    const { router } = await open(CHAT_PAGE, { replies: { [filePath(CART)]: fileRefusal("file-not-found") } });
    await click(await link());
    await moved(router);

    expect(targets()).toEqual([CART_LINE]);
    expect(openFile).not.toHaveBeenCalled();
  });

  /** Clicks the link to cart.ts, whose check waits for `answer`. */
  async function check() {
    const { reply, answer } = heldBack();
    const app = await open(CHAT_PAGE, { replies: { [filePath(CART)]: reply } });
    await click(await link());
    return { ...app, answer: () => act(async () => {
      answer(fileReply("one\ntwo\nthree", "1"));
    }) };
  }

  it.each<[string, (user: ReturnType<typeof userEvent.setup>) => Promise<unknown>]>([
    ["a key press", (user) => user.keyboard("a")],
    ["a key press with a modifier key", (user) => user.keyboard("{Meta>}a{/Meta}")],
    ["a pointer press", (user) => user.pointer({ keys: "[MouseLeft>]", target: document.body })],
    // A screen reader can press a control with no pointer event before the click.
    ["a click with no pointer press", () => click(screen.getByRole("button", { name: /^Reasoning/ }))],
  ])("stays on the task page after %s", async (_name, act) => {
    const { router, user, answer } = await check();
    await act(user);
    await answer();

    await stayed(router);
  });

  it.each<[string, () => void]>([
    ["a modifier key alone", () => {
      for (const key of ["Control", "Alt", "Shift", "Meta", "CapsLock"]) {
        fireEvent.keyDown(document.activeElement!, { key });
      }
    }],
    ["the repeat of a held Enter", () => {
      fireEvent.keyDown(document.activeElement!, { key: "Enter", repeat: true });
    }],
  ])("moves after %s", async (_name, press) => {
    const { router, answer } = await check();
    press();
    await answer();
    await moved(router);

    expect(targets()).toEqual([CART_LINE]);
  });

  it("moves for the last of two clicks", async () => {
    const { router, user, answer } = await check();
    await user.click(await link("the rules"));
    await waitFor(() => {
      expect(place(router)).toBe(OPEN_PATH);
    });
    await answer();
    await moved(router);

    expect(targets()).toEqual([README_TAB]);
  });

  it("opens the editor for a file that is not text also after a key press, and keeps the focus", async () => {
    const { reply, answer } = heldBack();
    const { router, user } = await open(CHAT_PAGE, { replies: { [filePath(OUTSIDE)]: reply } });
    const element = await link("the notes");
    await click(element);
    await user.keyboard("a");
    await act(async () => {
      answer(fileRefusal("file-not-text"));
    });
    await stayed(router);

    expect(openFile).toHaveBeenCalledExactlyOnceWith(OUTSIDE, 4);
    expect(document.activeElement).toBe(element);
  });

  it.each<[string, string]>([
    ["the chat closed", PAGE],
    ["another chat opened", `${PAGE}?chat=3`],
    ["another task opened", "/tasks/SAGA/SAGA-4?chat=2"],
    ["another screen opened", "/settings"],
  ])("moves nothing when %s before the answer", async (_name, path) => {
    const { router, answer } = await check();
    await act(async () => {
      router.history.push(path);
    });
    await answer();

    await stayed(router, path);
  });
});

describe("the move", () => {
  it("keeps the filter of the last Chats screen, also when it does not hold the chat", async () => {
    const { router } = await open("/?project=ACME&q=release");
    await act(async () => {
      await router.navigate({ to: "/tasks/$project/$task", params: { project: "SAGA", task: "SAGA-3" }, search: { chat: "2" } });
    });
    await click(await row());
    await moved(router);

    expect(router.state.location.search).toEqual({ project: "ACME", q: "release", task: "SAGA-3", chat: "2" });
    expect(itemLinks()).toEqual([itemLink("ACME-7", 1)]);
    expect(targets()).toEqual([{ kind: "changes", chat: MAIN, path: ORDER }]);
  });

  it("keeps the tabs of the chat, and gives the tab of the file the new line", async () => {
    openTabs([{ kind: "file", tag: "SAGA", path: CART, line: 3 }, README_TAB]);
    const { router } = await open();
    await click(await link());
    await moved(router);

    expect(targets()).toEqual([CART_LINE, README_TAB]);
    expect(tab("cart.ts").getAttribute("aria-selected")).toBe("true");
    await waitFor(() => {
      expect(document.activeElement).toBe(tab("cart.ts"));
    });
  });

  it("opens the tab one time: not at Back and Forward, and not at a later visit", async () => {
    const { router } = await open();
    await click(await row());
    await moved(router);
    act(() => {
      useSidePanelStore.setState({ panels: new Map() });
    });

    await goBack(router);
    await goForward(router);
    expect(noPanel()).toBe(true);

    await click(itemLink("SAGA-3", 1));
    await click(itemLink("SAGA-3", 2));
    await moved(router);
    expect(panels().size).toBe(0);
  });

  it("adds one history entry for a double click", async () => {
    const { router, user } = await open();
    const entries = router.history.length;
    await user.dblClick(await row());
    await moved(router);

    expect(router.history.length).toBe(entries + 1);
  });
});

describe("with unsaved edits", () => {
  const dialog = () => screen.findByRole("alertdialog", { name: "Discard your changes?" });

  /** Changes the title, saves it when there is a `save`, and clicks the row of the edits. */
  async function askToLeave(save?: Promise<TransportReply>) {
    const app = await open(CHAT_PAGE, save && { replies: { [`PATCH ${TASK_PATH}`]: save } });
    const { user } = app;
    const button = await row();
    await user.click(within(screen.getByRole("main")).getByRole("button", { name: "Edit" }));
    const title = screen.getByRole("textbox", { name: "Title" });
    await waitFor(() => {
      expect(document.activeElement).toBe(title);
    });
    await user.type(title, " II");
    if (save !== undefined) {
      await user.click(screen.getByRole("button", { name: "Save" }));
    }
    await click(button);
    await dialog();
    expect(panels().size).toBe(0);
    return { ...app, button };
  }

  async function movedToTab(router: Router): Promise<void> {
    await moved(router);
    expect(tabNames()).toEqual(["Changes"]);
    await waitFor(() => {
      expect(document.activeElement).toBe(tab("Changes"));
    });
  }

  it("moves after Discard, and gives the focus to the tab", async () => {
    const { router, user } = await askToLeave();
    await user.click(within(await dialog()).getByRole("button", { name: "Discard" }));

    await movedToTab(router);
  });

  it("moves after a save, and gives the focus to the tab", async () => {
    const { reply, answer } = heldBack();
    const { router } = await askToLeave(reply);
    await act(async () => {
      answer(successReply({ id: "SAGA-3" }));
    });

    await movedToTab(router);
  });

  it("opens no tab after Keep editing, also at a later visit of the chat", async () => {
    const { router, user, button } = await askToLeave();
    await user.click(within(await dialog()).getByRole("button", { name: "Keep editing" }));
    await waitFor(() => {
      expect(document.activeElement).toBe(button);
    });
    expect(place(router)).toBe(CHAT_PAGE);

    await act(async () => {
      void router.navigate({ to: "/", search: { task: "SAGA-3", chat: "2" } });
    });
    await user.click(within(await dialog()).getByRole("button", { name: "Discard" }));
    await moved(router);
    expect(panels().size).toBe(0);
  });
});

describe("the focus", () => {
  it.each<[string, { strict?: boolean; width?: number }]>([
    ["beside the chat", {}],
    ["over the chat", { width: 800 }],
    ["in strict mode", { strict: true }],
  ])("goes to the active tab, and the line is announced after it, with the panel %s", async (_name, { strict = false, width }) => {
    if (width !== undefined) {
      stubWindowWidth(width);
    }
    const { router } = await open(CHAT_PAGE, { strict });
    const focusAtLine = new Set<Element | null>();
    onTestFinished(useNoticeStore.subscribe(({ announced }) => {
      if (announced.at(-1)?.words === "Line 2 of 3: two") {
        focusAtLine.add(document.activeElement);
      }
    }));
    const element = await link();
    const focused = recordFocus();
    await click(element);
    await moved(router);
    await frame();

    expect(tabNames()).toEqual(["cart.ts"]);
    expect(document.activeElement).toBe(tab("cart.ts"));
    expect(focused.at(-1)).toBe(tab("cart.ts"));
    expect([...focusAtLine]).toEqual([tab("cart.ts")]);
    expect(within(panel()).getByRole("group", { name: "cart.ts, source" }).textContent).toContain("two");
  });
});

it("announces nothing of the tab that was active before", async () => {
  const gone = "/repos/saga/src/gone.ts";
  openTabs([{ kind: "file", tag: "SAGA", path: gone }]);
  const { router } = await open(OPEN_PATH, { replies: { [filePath(gone)]: fileRefusal("file-not-found") } });
  await waitFor(() => {
    expect(panel().textContent).toContain("gone.ts does not exist.");
  });
  await act(async () => {
    await router.navigate({ to: "/tasks/$project/$task", params: { project: "SAGA", task: "SAGA-3" }, search: { chat: "2" } });
  });
  const element = await link();
  await frame();
  const words = recordAnnounced();
  await click(element);
  await moved(router);
  await frame();

  expect(tabNames()).toEqual(["gone.ts", "cart.ts"]);
  expect(words).toContain("Line 2 of 3: two");
  expect(words).not.toContain("gone.ts does not exist.");
});

/** The top of the view, and the top of the message input under it. */
const VIEW_TOP = 100;
const INPUT_TOP = 700;
const CONTENT_HEIGHT = 5000;

type Tops = { message: number; item: number; group: number };

/**
 * Gives the thread a layout, which jsdom does not have. `tops` gives the tops
 * in the content of the thread for the screen that shows: only the Chats screen
 * has a side panel. Each item is 20 px high.
 */
function stubThreadLayout(tops: (chats: boolean) => Tops) {
  const scrolls: number[] = [];
  const scrollTops = new WeakMap<Element, number>();
  const viewportOf = (element: Element) => element.closest('[data-slot="aui_thread-viewport"]');

  vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(CONTENT_HEIGHT);
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(Element.prototype, "scrollTop", "get").mockImplementation(function (this: Element) {
    return scrollTops.get(this) ?? 0;
  });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const viewport = viewportOf(this);
    if (viewport === null || viewport === this) {
      return new DOMRect(0, VIEW_TOP, 0, 600);
    }
    if (this.closest("[data-message-id]") === null) {
      return new DOMRect(0, INPUT_TOP, 0, 100);
    }
    const { message, item, group } = tops(document.querySelector("[data-side-panel]") !== null);
    const top = this.hasAttribute("data-chat-item") ? item : this.hasAttribute("data-tool-group") ? group : message;
    return new DOMRect(0, VIEW_TOP + top - viewport.scrollTop, 0, 20);
  });
  Object.defineProperty(Element.prototype, "scrollTo", {
    configurable: true,
    value(this: Element, { top }: ScrollToOptions) {
      if (viewportOf(this) === this) {
        scrolls.push(top!);
        scrollTops.set(this, top!);
      }
    },
  });
  const style = document.createElement("style");
  style.textContent = "[data-chat-item], [data-tool-group] { outline-width: 0px; outline-offset: 0px }";
  document.head.append(style);
  onTestFinished(() => {
    style.remove();
  });

  return {
    scrolls,
    /** The reader scrolls the thread. */
    read: (top: number): void => {
      scrollTops.set(document.querySelector('[data-slot="aui_thread-viewport"]')!, top);
      scrolls.length = 0;
    },
  };
}

describe("the position", () => {
  /** The text wraps in another way on the Chats screen. */
  const TOPS = (chats: boolean): Tops => (chats
    ? { message: 1000, item: 1900, group: 1400 }
    : { message: 1000, item: 1500, group: 1200 });

  /** The scroll position that puts `top` of the Chats screen at the height that `item` had at 1300. */
  const HEIGHT = TOPS(false).item - 1300;

  it("puts the item at its height, also when the panel covers the chat", async () => {
    stubWindowWidth(800);
    const { scrolls, read } = stubThreadLayout(TOPS);
    const { router } = await open();
    const element = await link();
    read(1300);
    await click(element);
    await moved(router);

    expect(scrolls).toEqual([TOPS(true).item - HEIGHT]);
  });

  it("puts the header of the closed group at the height of the control in it", async () => {
    const { scrolls, read } = stubThreadLayout(TOPS);
    const { router, user } = await open();
    await user.click(await screen.findByRole("button", { name: /1 tool call/ }));
    read(1300);
    await click(screen.getByRole("button", { name: "Show in Changes: cart.ts" }));
    await moved(router);

    expect(scrolls).toEqual([TOPS(true).group - HEIGHT]);
    expect(screen.getByRole("button", { name: /1 tool call/ }).getAttribute("aria-expanded")).toBe("false");
  });

  it("puts a link in the text that the agent writes now at its height, and then shows the new text", async () => {
    const running = EVENTS.slice(0, -1);
    const { scrolls, read } = stubThreadLayout(TOPS);
    const { stub, router } = await open(CHAT_PAGE, { log: { cursor: running.length, entries: chatEntries(running) } });
    const element = await link();
    read(1300);
    await click(element);
    await moved(router);

    expect(scrolls).toEqual([TOPS(true).item - HEIGHT]);

    await act(async () => {
      stub.answer(running.length, {
        cursor: running.length + 1,
        entries: chatEntries([textChunk(" The merge is done.")], running.length + 1),
      });
    });
    await waitFor(() => {
      expect(document.querySelector('[role="log"]')!.textContent).toContain("The merge is done.");
    });
  });

  it("measures the item after the check", async () => {
    const { reply, answer } = heldBack();
    const { scrolls, read } = stubThreadLayout(TOPS);
    const { router } = await open(CHAT_PAGE, { replies: { [filePath(README)]: reply } });
    const element = await link("the rules");
    read(1200);
    await click(element);
    read(1300);
    await act(async () => {
      answer(fileReply("# Rules", "1"));
    });
    await moved(router);

    expect(scrolls).toEqual([TOPS(true).item - HEIGHT]);
  });

  it("opens the chat at its usual place when the item is gone at the move", async () => {
    const { reply, answer } = heldBack();
    const { scrolls, read } = stubThreadLayout(TOPS);
    const { stub, router } = await open(CHAT_PAGE, { replies: { [filePath(README)]: reply } });
    const element = await link("the rules");
    read(1300);
    await click(element);
    stub.hold(0);
    await act(async () => {
      stub.answer(EVENTS.length, { reset: true, cursor: 0 });
    });
    await waitFor(() => {
      expect(screen.queryByRole("link", { name: "the rules" })).toBeNull();
    });
    stub.serve(0, LOG);
    await act(async () => {
      answer(fileReply("# Rules", "1"));
    });
    await moved(router);

    expect(targets()).toEqual([README_TAB]);
    expect(scrolls).toEqual([CONTENT_HEIGHT]);
  });

  it("counts for the first open of the chat only", async () => {
    const { scrolls, read } = stubThreadLayout(TOPS);
    const { stub, router } = await open();
    const element = await link();
    read(1300);
    await click(element);
    await moved(router);
    expect(scrolls).toEqual([TOPS(true).item - HEIGHT]);

    scrolls.length = 0;
    await act(async () => {
      stub.answer(EVENTS.length, { reset: true, cursor: 0 });
    });
    stub.serve(0, LOG);
    await act(async () => {
      stub.answer(0, LOG);
    });
    await waitFor(() => {
      expect(scrolls).toEqual([CONTENT_HEIGHT]);
    });

    await click(itemLink("SAGA-3", 1));
    await screen.findByText("Rename the parser.");
    scrolls.length = 0;
    await click(itemLink("SAGA-3", 2));
    await moved(router);
    expect(scrolls).toEqual([CONTENT_HEIGHT]);
  });

  it("still counts after a reset of the log that comes before the first open", async () => {
    const { scrolls, read } = stubThreadLayout(TOPS);
    const { stub, router } = await open();
    const element = await row();
    read(1300);
    stub.hold(0);
    await click(element);
    await waitFor(() => {
      expect(tabNames()).toEqual(["Changes"]);
    });
    await act(async () => {
      stub.answer(0, { reset: true, cursor: 0 });
    });
    await act(async () => {
      stub.answer(0, LOG);
    });
    await moved(router);

    expect(scrolls).toEqual([TOPS(true).item - HEIGHT]);
  });
});
