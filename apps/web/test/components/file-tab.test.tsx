import type { TransportReply } from "@tasma/protocol";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appAvailable } from "../../src/api/app";
import { openFile } from "../../src/api/files";
import { daemonKeys, projectPicturePath } from "../../src/api/queries";
import { codeColorClient } from "../../src/lib/shiki-client";
import type { FileTarget } from "../../src/lib/side-panel-targets";
import { useSidePanelStore } from "../../src/store/side-panel";
import { chatPath, chatRecord } from "../chat-daemon";
import { NOW, OPEN_PATH, renderDashboard, stubDashboard, stubLayout } from "../dashboard-fixtures";
import { filePath, fileReadsSettled, fileRefusal, fileReply, pictureReply, unchangedReply } from "../file-daemon";
import {
  EDGE,
  isBar,
  isColored,
  LINE,
  lineElement,
  numbered,
  stubCodeLayout,
  stubColors,
} from "../file-view-fixtures";
import { heldBack, stubScrollIntoView, stubThreadDom, successReply, taskEvent } from "../helpers";
import { endLoad, loadingPicture, shownPicture, stubMeasures, zoomBar, zoomButton } from "../picture-fixtures";
import { frame } from "../setup/notice-store";
import {
  closeButton,
  FILE_LINK_WAYS,
  MAIN,
  openTabs,
  panel,
  stubInert,
  tab,
  tabNames,
  TASK,
} from "../side-panel-fixtures";
import { spoken } from "../update-fixtures";

vi.mock(import("../../src/api/app"), () => ({ appAvailable: vi.fn() }));

vi.mock(import("../../src/api/files"), async (importOriginal) => ({ ...await importOriginal(), openFile: vi.fn() }));

const PATH = "/repos/saga/src/cart.ts";
const CART: FileTarget = { kind: "file", tag: "SAGA", path: PATH };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.mocked(appAvailable).mockReturnValue(true);
  vi.mocked(openFile).mockReset().mockResolvedValue();
  stubThreadDom();
  stubLayout();
  stubCodeLayout();
  stubColors(codeColorClient);
  stubScrollIntoView();
  stubInert();
  stubReadInterval();
  useSidePanelStore.setState({ panels: new Map(), views: new Map(), width: null });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The callbacks of the intervals of 2 seconds. A fake clock for all intervals also stops the frames of jsdom. */
const intervals = new Map<number, () => void>();

function stubReadInterval(): void {
  const { setInterval: start, clearInterval: stop } = globalThis;
  let last = 0;
  intervals.clear();
  vi.stubGlobal("setInterval", (callback: () => void, delay: number) => {
    if (delay !== 2000) {
      return start(callback, delay);
    }
    last -= 1;
    intervals.set(last, callback);
    return last;
  });
  vi.stubGlobal("clearInterval", (id: number) => {
    if (!intervals.delete(id)) {
      stop(id);
    }
  });
}

function runIntervals(): void {
  act(() => {
    for (const callback of [...intervals.values()]) {
      callback();
    }
  });
}

type Reply = TransportReply | Promise<TransportReply>;

type TabOptions = { target?: FileTarget; projects?: TransportReply; strict?: boolean; held?: boolean };

/**
 * The Chats screen with a tab of the file. Each read gets `first` until the test changes the answer. With `held`, the
 * test answers the first read itself.
 */
async function renderTab(first: Reply, { target = CART, projects, strict = false, held = false }: TabOptions = {}) {
  const stub = stubDashboard({
    [chatPath(1)]: successReply(chatRecord({ chat: 1 })),
    ...(projects === undefined ? {} : { "/projects": projects }),
  });
  function answer(reply: Reply): void {
    for (const version of [undefined, "1", "2"]) {
      stub.replies[filePath(target.path, version)] = reply;
    }
  }
  answer(first);
  const router = await renderDashboard(stub, OPEN_PATH, { strict });
  const settled = () => fileReadsSettled(router);
  openTabs([target]);
  if (!held) {
    await settled();
  }
  /** Two seconds pass. */
  async function passInterval(): Promise<void> {
    runIntervals();
    await settled();
  }
  /** The next read, after the interval, gets `reply`. */
  async function change(reply: Reply): Promise<void> {
    answer(reply);
    await passInterval();
  }
  const reads = () => stub.paths.filter((path) => path.startsWith("/projects/SAGA/file?")).length;
  return { stub, router, answer, change, passInterval, reads, settled };
}

type Router = Awaited<ReturnType<typeof renderTab>>["router"];

const focused = () => document.activeElement;
const content = () => within(panel()).getByRole("tabpanel");
const inTab = () => within(content());
const source = () => inTab().queryByRole("group", { name: "cart.ts, source" });
const editorButton = () => inTab().queryByRole("button", { name: "Open in editor" });
const buttonNames = () => inTab().getAllByRole("button").map((one) => one.getAttribute("aria-label") ?? one.textContent);
const said = (words: string) => spoken().filter((one) => one === words).length;

describe("the header", () => {
  it("shows the path inside the project, and opens the editor at the line", async () => {
    await renderTab(fileReply(numbered(5), "1"), { target: { ...CART, line: 3 } });

    expect(inTab().getByText("src/cart.ts")).toBeTruthy();
    expect(inTab().getByText("Read-only")).toBeTruthy();
    expect(buttonNames()).toEqual(["Open in editor"]);
    fireEvent.click(editorButton()!);
    expect(openFile).toHaveBeenCalledExactlyOnceWith(PATH, 3);
  });

  it.each([
    ["a file that is not inside the folder", successReply([{ tag: "SAGA", path: "/repos/other" }])],
    ["a project with no folder", successReply([{ tag: "SAGA" }])],
  ])("shows the full path of %s", async (_name, projects) => {
    await renderTab(fileReply("one", "1"), { projects });

    expect(inTab().getByText(PATH)).toBeTruthy();
  });

  it("has no Open in editor in the browser", async () => {
    vi.mocked(appAvailable).mockReturnValue(false);
    await renderTab(fileReply("one", "1"));

    expect(source()).not.toBeNull();
    expect(editorButton()).toBeNull();
  });

  it("has the view button of a Markdown file before Open in editor", async () => {
    await renderTab(fileReply("# Cart\n\n[rules](rules.md)", "1"), {
      target: { ...CART, path: "/repos/saga/docs/cart.md" },
    });

    expect(inTab().getByRole("heading", { level: 3, name: "Cart" })).toBeTruthy();
    expect(inTab().getByRole("link", { name: "rules" }).getAttribute("href")).toBe("file:///repos/saga/docs/rules.md");
    expect(buttonNames()).toEqual(["Show source", "Open in editor"]);
    fireEvent.click(inTab().getByRole("button", { name: "Show source" }));
    expect(inTab().getByRole("group", { name: "cart.md, source" })).toBeTruthy();
  });

  it("is the only content until the first result", async () => {
    const { reply, answer } = heldBack();
    const { settled } = await renderTab(reply, { held: true });
    expect(content().textContent).toBe("src/cart.tsRead-onlyOpen in editor");

    act(() => {
      answer(fileReply("one", "1"));
    });
    await settled();
    expect(source()!.textContent).toContain("one");
  });
});

describe.each(FILE_LINK_WAYS)("a file link in formatted Markdown, by %s", (_name, open) => {
  const DOC: FileTarget = { ...CART, path: "/repos/saga/docs/guide.md" };
  const RULES = "/repos/saga/docs/rules.md";
  const NOTES = "/tmp/notes.txt";
  const INVOICE = "/tmp/invoice.pdf";
  const TEXT = `# Guide

[the rules](rules.md) [the merge](../src/cart.ts#L3) [the end](guide.md#L5) [the start](guide.md) [the notes](${NOTES}#L4) [the invoice](${INVOICE})

The end.`;

  const docSource = () => inTab().queryByRole("group", { name: "guide.md, source" });
  const docLink = (name: string) => inTab().getByRole("link", { name });

  /** Opens a link in the active tab of the guide, which has a tab of cart.ts after it. */
  async function openLink(name: string): Promise<HTMLElement> {
    const { stub, settled } = await renderTab(fileReply(TEXT, "1"), { target: DOC });
    Object.assign(stub.replies, {
      [filePath(RULES)]: fileReply("# Rules", "1"),
      [filePath(PATH)]: fileReply(numbered(5), "1"),
      [filePath(PATH, "1")]: unchangedReply("1"),
      [filePath(NOTES)]: fileReply(numbered(5), "1"),
      [filePath(INVOICE)]: fileRefusal("file-not-text"),
    });
    openTabs([CART]);
    await settled();
    openTabs([DOC]);
    await settled();
    const link = docLink(name);
    await open(link);
    await settled();
    return link;
  }

  const targets = () => useSidePanelStore.getState().panels.get("SAGA/SAGA-3/2")!.tabs;

  it.each([["the app", true], ["the browser", false]])("opens a file from the folder of the text in %s, and its tab gets the focus", async (_place, app) => {
    vi.mocked(appAvailable).mockReturnValue(app);
    await openLink("the rules");

    expect(targets()).toEqual([DOC, CART, { ...CART, path: RULES }]);
    await waitFor(() => {
      expect(focused()).toBe(tab("rules.md"));
    });
    expect(inTab().getByRole("heading", { name: "Rules" })).toBeTruthy();
  });

  it("with .. moves the tab that the file has", async () => {
    await openLink("the merge");

    expect(targets()).toEqual([DOC, { ...CART, line: 3 }]);
    await waitFor(() => {
      expect(focused()).toBe(tab("cart.ts"));
    });
    await frame();
    expect(said("Line 3 of 5: line 3")).toBe(1);
  });

  it("to a line of the same file shows the source at the line, which gets the focus", async () => {
    await openLink("the end");

    expect(targets()).toEqual([{ ...DOC, line: 5 }, CART]);
    expect(docSource()).not.toBeNull();
    expect(focused()).toBe(docSource());
    await frame();
    expect(said("Line 5 of 5: The end.")).toBe(1);
  });

  it("to the same file with no line changes nothing", async () => {
    const link = await openLink("the start");

    expect(targets()).toEqual([DOC, CART]);
    expect(docSource()).toBeNull();
    expect(focused()).toBe(link);
    await frame();
    expect(spoken().at(-1)).toBe("guide.md opened in the side panel");
  });

  it("to a file outside the project opens its tab at the line with the full path, and the tab gets the focus", async () => {
    await openLink("the notes");

    expect(targets()).toEqual([DOC, CART, { ...CART, path: NOTES, line: 4 }]);
    await waitFor(() => {
      expect(focused()).toBe(tab("notes.txt"));
    });
    expect(inTab().getByText(NOTES)).toBeTruthy();
    await frame();
    expect(said("Line 4 of 5: line 4")).toBe(1);
    expect(openFile).not.toHaveBeenCalled();
  });

  it("to a file that is not text opens the editor, and keeps the focus", async () => {
    const link = await openLink("the invoice");

    expect(openFile).toHaveBeenCalledExactlyOnceWith(INVOICE, undefined);
    expect(targets()).toEqual([DOC, CART]);
    expect(focused()).toBe(link);
  });
});

describe("the states", () => {
  const STATES = [
    ["does not exist.", fileRefusal("file-not-found")],
    ["is too large to show.", fileRefusal("file-too-large")],
    ["is not a text file or a picture.", fileRefusal("file-not-text")],
    ["cannot be read.", fileRefusal("file-unreadable")],
  ] as const;

  it.each(STATES)("says that a file with no text %s", async (words, refusal) => {
    const { change } = await renderTab(refusal);
    expect(inTab().getByText(`cart.ts ${words}`)).toBeTruthy();
    expect(source()).toBeNull();
    expect(editorButton() === null).toBe(words === "does not exist.");
    await frame();
    expect(said(`cart.ts ${words}`)).toBe(1);

    await change(fileReply("one", "1"));
    expect(inTab().queryByText(`cart.ts ${words}`)).toBeNull();
    expect(source()!.textContent).toContain("one");
    await frame();
    expect(said("cart.ts can be read again.")).toBe(1);
  });

  it.each(STATES)("keeps the last version of a file that %s", async (words, refusal) => {
    const state = `cart.ts ${words} This is the last version.`;
    const { change } = await renderTab(fileReply("one", "1"));
    await change(refusal);

    expect(inTab().getByText(state)).toBeTruthy();
    expect(source()!.textContent).toContain("one");
    expect(editorButton() === null).toBe(words === "does not exist.");
    await frame();
    expect(said(state)).toBe(1);

    await change(unchangedReply("1"));
    expect(inTab().queryByText(state)).toBeNull();
    expect(source()!.textContent).toContain("one");
  });

  it("says that the file cannot be read when no answer comes", async () => {
    const failed = Promise.reject<TransportReply>(new Error("connection refused"));
    failed.catch(() => {});
    await renderTab(failed);

    expect(inTab().getByText("cart.ts cannot be read.")).toBeTruthy();
  });

  it("announces a change of the state, and not the same state again", async () => {
    const { change } = await renderTab(fileRefusal("file-not-found"), { strict: true });
    await frame();
    await change(fileRefusal("file-not-found"));
    await frame();
    expect(said("cart.ts does not exist.")).toBe(1);

    await change(fileRefusal("file-not-text"));
    await frame();
    expect(said("cart.ts is not a text file or a picture.")).toBe(1);
    expect(said("cart.ts can be read again.")).toBe(0);
  });

  it("shows an empty file as a text", async () => {
    await renderTab(fileReply("", "1"));

    expect(source()).not.toBeNull();
    await frame();
    expect(spoken()).toEqual(["cart.ts opened in the side panel"]);
  });
});

describe("the update", () => {
  it("shows a new text after 2 seconds, in the same place, and announces nothing", async () => {
    const { change, reads } = await renderTab(fileReply(numbered(100), "1"), { target: { ...CART, line: 42 } });
    await frame();
    const before = spoken().length;
    const count = reads();
    const region = source()!;
    region.scrollTop = 1700;
    fireEvent.scroll(region);
    await change(fileReply(`${numbered(100)}\nlast`, "2"));

    expect(reads()).toBe(count + 1);
    expect(source()).toBe(region);
    expect(region.scrollTop).toBe(1700);
    expect(region.textContent).toContain("last");
    await frame();
    expect(spoken()).toHaveLength(before);
  });

  it("reads only while the window is visible, and at once when it is visible again", async () => {
    let visibility: DocumentVisibilityState = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
    const { answer, passInterval, reads, settled } = await renderTab(fileReply("one", "1"));
    async function setWindow(next: DocumentVisibilityState): Promise<void> {
      visibility = next;
      // The query library starts the read in a later microtask.
      await act(async () => {
        fireEvent(document, new Event("visibilitychange", { bubbles: true }));
      });
      await settled();
    }
    await setWindow("hidden");
    const count = reads();
    await passInterval();
    expect(reads()).toBe(count);

    answer(fileReply("two", "2"));
    await setWindow("visible");
    expect(reads()).toBe(count + 1);
    expect(source()!.textContent).toContain("two");
  });

  it.each([
    ["for a tab that is not active", () => {
      openTabs([TASK]);
    }, () => tab("cart.ts")],
    ["for a hidden panel", () => {
      fireEvent.click(within(panel()).getByRole("button", { name: "Hide side panel" }));
    }, () => screen.getByRole("button", { name: "Show side panel" })],
  ])("does not read %s, and reads at once when the tab shows again", async (_name, leave, comeBack) => {
    const { answer, passInterval, reads, settled } = await renderTab(fileReply("one", "1"));
    act(() => {
      leave();
    });
    await settled();
    const count = reads();
    await passInterval();
    expect(reads()).toBe(count);

    answer(fileReply("two", "2"));
    act(() => {
      fireEvent.click(comeBack());
    });
    await settled();
    expect(reads()).toBe(count + 1);
    expect(source()!.textContent).toContain("two");
  });

  it("does not read after a change of a task", async () => {
    const { stub, reads, settled } = await renderTab(fileReply("one", "1"));
    const count = reads();
    await stub.send([taskEvent("SAGA-3")]);
    await settled();

    expect(reads()).toBe(count);
  });

  it("moves the same tab for each new target, also to the same line", async () => {
    const target = { ...CART, line: 90 };
    await renderTab(fileReply(numbered(100), "1"), { target });
    const top = source()!.scrollTop;
    expect(top).toBeGreaterThan(0);
    openTabs([{ ...CART, line: 50 }]);
    expect(source()!.scrollTop).toBeLessThan(top);
    openTabs([target]);
    source()!.scrollTop = 0;
    openTabs([target]);

    expect(source()!.scrollTop).toBe(top);
    expect(tabNames()).toEqual(["cart.ts"]);
  });
});

describe("the reading position", () => {
  const AT_42 = { ...CART, line: 42 };
  const SPOKEN_42 = "Line 42 of 100: line 42";
  const TOP_42 = EDGE + 41.5 * LINE - 200;
  const text = fileReply(numbered(100), "1");
  const place = (region = source()!) => [region.scrollTop, region.scrollLeft];

  function scroll(region: HTMLElement, top: number, left = 0): void {
    region.scrollTop = top;
    region.scrollLeft = left;
    fireEvent.scroll(region);
  }

  function click(element: HTMLElement): void {
    act(() => {
      element.focus();
      fireEvent.click(element);
    });
  }

  /** Goes to the tab of a task, and comes back to the file. */
  function visitTask(file = "cart.ts"): void {
    openTabs([TASK]);
    click(tab(file));
  }

  const showChat = (router: Router, chat: string) => act(async () => {
    await router.navigate({ to: "/", search: { task: "SAGA-3", chat } });
  });

  const WAYS: [string, (router: Router) => Promise<void> | void, (router: Router) => Promise<void> | void][] = [
    ["another tab", () => {
      openTabs([TASK]);
    }, () => {
      click(tab("cart.ts"));
    }],
    ["a hidden panel", () => {
      click(within(panel()).getByRole("button", { name: "Hide side panel" }));
    }, () => {
      click(screen.getByRole("button", { name: "Show side panel" }));
    }],
    ["another chat", (router) => showChat(router, "1"), (router) => showChat(router, "2")],
    ["another screen", (router) => act(async () => {
      await router.navigate({ to: "/tasks" });
    }), async (router) => {
      await act(async () => {
        router.history.back();
      });
      await screen.findByRole("region", { name: "Side panel" });
    }],
  ];

  it.each(WAYS)("stays with the bar after a visit to %s, with no jump and no move of the focus", async (_name, leave, comeBack) => {
    const { router, settled } = await renderTab(text, { target: AT_42 });
    expect(isColored(lineElement(source()!, 42))).toBe(true);
    expect(said(SPOKEN_42)).toBe(1);
    scroll(source()!, 1200, 30);

    await leave(router);
    await settled();
    expect(screen.queryByRole("group", { name: "cart.ts, source" })).toBeNull();
    await comeBack(router);
    await settled();

    expect(place()).toEqual([1200, 30]);
    const line = lineElement(source()!, 42);
    expect([isBar(line), isColored(line)]).toEqual([true, false]);
    expect(said(SPOKEN_42)).toBe(1);
    expect(content().contains(focused())).toBe(false);
  });

  it("stays in StrictMode, where the effects of a new tab run twice, and a new link jumps", async () => {
    const { settled } = await renderTab(text, { target: AT_42, strict: true });
    scroll(source()!, 1200, 30);
    const before = said(SPOKEN_42);
    visitTask();
    await settled();
    expect(place()).toEqual([1200, 30]);
    expect(said(SPOKEN_42)).toBe(before);

    openTabs([AT_42]);
    await settled();
    expect(place()).toEqual([TOP_42, 0]);
    expect(said(SPOKEN_42)).toBe(before + 1);
  });

  it.each([42, 90])("gives way to a new link to line %i from another tab, which jumps", async (line) => {
    const { settled } = await renderTab(text, { target: AT_42 });
    const words = `Line ${String(line)} of 100: line ${String(line)}`;
    const before = said(words);
    scroll(source()!, 0, 30);
    openTabs([TASK]);
    openTabs([{ ...CART, line }]);
    await settled();

    expect(place()).toEqual([EDGE + (line - 0.5) * LINE - 200, 0]);
    expect(isColored(lineElement(source()!, line))).toBe(true);
    expect(said(words)).toBe(before + 1);
  });

  it("stays for a link with no line", async () => {
    const { settled } = await renderTab(text, { target: AT_42 });
    scroll(source()!, 1200);
    openTabs([TASK]);
    openTabs([CART]);
    await settled();

    expect(place()).toEqual([1200, 0]);
    expect(isColored(lineElement(source()!, 42))).toBe(false);
    expect(said(SPOKEN_42)).toBe(1);
  });

  it("starts again after a close of the tab", async () => {
    const { settled } = await renderTab(text);
    openTabs([TASK, CART]);
    scroll(source()!, 1200);
    fireEvent.click(closeButton("cart.ts"));
    openTabs([CART]);
    await settled();

    expect(place()).toEqual([0, 0]);
  });

  it("is another one in the panel of another main chat", async () => {
    const { router, settled } = await renderTab(text);
    scroll(source()!, 1200);
    await showChat(router, "1");
    openTabs([CART], { ...MAIN, chat: 1 });
    await settled();
    expect(place()).toEqual([0, 0]);
    scroll(source()!, 300);

    await showChat(router, "2");
    expect(place()).toEqual([1200, 0]);
    await showChat(router, "1");
    expect(place()).toEqual([300, 0]);
  });

  it("is not kept when the user leaves before the first text, and the next visit jumps", async () => {
    const { reply, answer } = heldBack();
    const { settled } = await renderTab(reply, { target: AT_42, held: true });
    openTabs([TASK]);
    expect(useSidePanelStore.getState().views.size).toBe(0);

    act(() => {
      answer(text);
    });
    click(tab("cart.ts"));
    await settled();

    expect(place()).toEqual([TOP_42, 0]);
    expect(said(SPOKEN_42)).toBe(1);
  });

  it("is the end of the file when the text comes back shorter", async () => {
    const { answer, router, settled } = await renderTab(text, { target: AT_42 });
    // A browser keeps the scroll inside the content; jsdom does not.
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called with the element as `this`
    const setTop = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop")!.set!;
    vi.spyOn(Element.prototype, "scrollTop", "set").mockImplementation(function (this: Element, top) {
      const height = Number.parseFloat((this.firstElementChild as HTMLElement).style.height) * 16;
      setTop.call(this, Math.min(top, height - 400));
    });
    scroll(source()!, 1200);
    expect(place()).toEqual([1200, 0]);
    openTabs([TASK]);
    const { queryClient } = router.options.context;
    // The cache forgets a text that no tab showed for some minutes.
    queryClient.removeQueries({ queryKey: [...daemonKeys.all, "project-file"] });
    answer(fileReply(numbered(40), "2"));
    click(tab("cart.ts"));
    await settled();

    expect(place()).toEqual([2 * EDGE + 40 * LINE - 400, 0]);
    expect(lineElement(source()!, 40).textContent).toContain("line 40");
    expect(source()!.querySelector(".sr-only")).toBeNull();
    expect(said(SPOKEN_42)).toBe(1);
  });

  it("shows again with the state of a file that cannot be read, which is announced", async () => {
    const state = "cart.ts does not exist. This is the last version.";
    const { change, settled } = await renderTab(text);
    await change(fileRefusal("file-not-found"));
    scroll(source()!, 1200);
    expect(said(state)).toBe(1);
    visitTask();
    await settled();

    expect(place()).toEqual([1200, 0]);
    expect(inTab().getByText(state)).toBeTruthy();
    expect(said(state)).toBe(2);
  });

  describe("of a Markdown file", () => {
    const DOC: FileTarget = { ...CART, path: "/repos/saga/docs/guide.md" };
    const docSource = () => inTab().queryByRole("group", { name: "guide.md, source" });
    const docFormatted = () => inTab().queryByRole("group", { name: "guide.md, formatted" });
    const show = (view: string) => {
      click(inTab().getByRole("button", { name: `Show ${view}` }));
    };

    it("stays in the formatted text after a jump, and the source then starts with a new jump", async () => {
      const { settled } = await renderTab(text, { target: { ...DOC, line: 42 } });
      show("formatted");
      scroll(docFormatted()!, 300, 20);
      visitTask("guide.md");
      await settled();
      expect(docSource()).toBeNull();
      expect(place(docFormatted()!)).toEqual([300, 20]);
      expect(said(SPOKEN_42)).toBe(1);

      show("source");
      await settled();
      expect(place(docSource()!)).toEqual([TOP_42, 0]);
      expect(isColored(lineElement(docSource()!, 42))).toBe(true);
      expect(said(SPOKEN_42)).toBe(2);
    });

    it("stays in the source that the user chose, and a second return has the last view", async () => {
      const { settled } = await renderTab(text, { target: DOC });
      show("source");
      scroll(docSource()!, 1200, 30);
      visitTask("guide.md");
      await settled();
      expect(docFormatted()).toBeNull();
      expect(place(docSource()!)).toEqual([1200, 30]);

      show("formatted");
      expect(place(docFormatted()!)).toEqual([0, 0]);
      scroll(docFormatted()!, 500);
      visitTask("guide.md");
      await settled();
      expect(place(docFormatted()!)).toEqual([500, 0]);
    });
  });
});

describe("a focused element that leaves", () => {
  async function leaveFrom(first: Reply, next: Reply): Promise<void> {
    const { change } = await renderTab(first);
    act(() => {
      editorButton()!.focus();
    });
    await change(next);
  }

  it("gives the focus to the text while the text stays", async () => {
    await leaveFrom(fileReply("one", "1"), fileRefusal("file-not-found"));

    expect(focused()).toBe(source());
  });

  it.each([
    ["the text comes", fileReply("one", "1")],
    ["the file with no text does not exist now", fileRefusal("file-not-found")],
  ])("gives the focus to the tab panel when %s", async (_name, next) => {
    await leaveFrom(fileRefusal("file-not-text"), next);

    await waitFor(() => {
      expect(focused()).toBe(content());
    });
  });
});

describe("a picture", () => {
  const CHART_PATH = "/repos/saga/docs/chart.png";
  const CHART: FileTarget = { ...CART, path: CHART_PATH };
  const FAILED = "chart.png cannot be shown.";
  const GONE = "chart.png does not exist.";
  const LAST = `${GONE} This is the last version.`;
  const BACK = "chart.png can be read again.";

  const region = () => inTab().getByRole("group", { name: "chart.png, picture" });
  const shown = () => shownPicture(region())?.getAttribute("src");
  const loading = () => loadingPicture(region())?.getAttribute("src");
  const address = (version: string) => projectPicturePath("SAGA", CHART_PATH, version);
  /** What the tab says about the file: in the place of the picture, and above it. */
  const words = () => ({
    place: region().textContent,
    above: [...content().querySelectorAll("p")].filter((one) => !region().contains(one)).map((one) => one.textContent),
  });
  const NO_WORDS = { place: "", above: [] };

  async function end(loaded: boolean): Promise<void> {
    endLoad(region(), loaded);
    await frame();
  }

  /** Every state that was announced, in order. */
  const announcedStates = () => spoken().filter((one) => one.startsWith("chart.png ") && !one.includes("opened in"));

  it("shows with the header of a text file, at the address of its version, and announces nothing", async () => {
    await renderTab(pictureReply("1"), { target: CHART });
    expect(loading()).toBe(address("1"));
    await end(true);

    expect(shown()).toBe(address("1"));
    expect(inTab().getByRole("img", { name: "chart.png" })).toBeTruthy();
    expect(inTab().getByText("docs/chart.png")).toBeTruthy();
    expect(inTab().getByText("Read-only")).toBeTruthy();
    expect(buttonNames()).toEqual(["Open in editor", "Zoom out", "Zoom in", "Fit", "100%"]);
    expect(words()).toEqual(NO_WORDS);
    expect(announcedStates()).toEqual([]);
  });

  it("does not change for the line of a link, which the editor gets", async () => {
    await renderTab(pictureReply("1"), { target: { ...CHART, line: 3 } });
    await end(true);
    const picture = shownPicture(region());
    openTabs([{ ...CHART, line: 9 }]);

    expect(shownPicture(region())).toBe(picture);
    expect(loading()).toBeUndefined();
    fireEvent.click(editorButton()!);
    expect(openFile).toHaveBeenCalledExactlyOnceWith(CHART_PATH, 9);
  });

  it("stays until a new version has loaded, with no announcement", async () => {
    const { change } = await renderTab(pictureReply("1"), { target: CHART });
    await end(true);
    await change(pictureReply("2"));
    expect(shown()).toBe(address("1"));
    expect(loading()).toBe(address("2"));

    await end(true);
    expect(shown()).toBe(address("2"));
    expect(announcedStates()).toEqual([]);
  });

  it("loads one time for one version", async () => {
    const { change } = await renderTab(pictureReply("1"), { target: CHART });
    await end(true);
    const picture = shownPicture(region());
    for (const reply of [unchangedReply("1"), fileRefusal("file-unreadable"), unchangedReply("1")]) {
      await change(reply);
      expect(shownPicture(region())).toBe(picture);
      expect(loading()).toBeUndefined();
    }
  });

  it("that does not load gives its place to a text, which two failed versions announce one time", async () => {
    const { change } = await renderTab(pictureReply("1"), { target: CHART, strict: true });
    await end(false);
    expect(words()).toEqual({ place: FAILED, above: [] });
    expect(announcedStates()).toEqual([FAILED]);

    await change(pictureReply("2"));
    expect(loading()).toBe(address("2"));
    expect(words()).toEqual({ place: FAILED, above: [] });
    await end(false);
    expect(announcedStates()).toEqual([FAILED]);

    await change(pictureReply("1"));
    await end(true);
    expect(words()).toEqual(NO_WORDS);
    expect(announcedStates()).toEqual([FAILED, BACK]);
  });

  it.each([
    ["does not exist.", "file-not-found"],
    ["cannot be read.", "file-unreadable"],
  ] as const)("stays under the state of a file that %s", async (state, code) => {
    const line = `chart.png ${state} This is the last version.`;
    const { change } = await renderTab(pictureReply("1"), { target: CHART });
    await end(true);
    await change(fileRefusal(code));

    expect(words()).toEqual({ place: "", above: [line] });
    expect(shown()).toBe(address("1"));
    expect(editorButton() === null).toBe(code === "file-not-found");
    expect(announcedStates()).toEqual([line]);

    await change(unchangedReply("1"));
    expect(words()).toEqual(NO_WORDS);
    expect(announcedStates()).toEqual([line, BACK]);
  });

  it("keeps the state above it until the new version of a file that came back has loaded", async () => {
    const { change } = await renderTab(pictureReply("1"), { target: CHART });
    await end(true);
    await change(fileRefusal("file-not-found"));
    await change(pictureReply("2"));
    expect(words()).toEqual({ place: "", above: [LAST] });
    expect(announcedStates()).toEqual([LAST]);

    await end(false);
    expect(words()).toEqual({ place: FAILED, above: [] });
    expect(announcedStates()).toEqual([LAST, FAILED]);
  });

  it("of a deleted file has only a text after a return to its tab, and says nothing before the load ends", async () => {
    const { change, settled } = await renderTab(pictureReply("1"), { target: CHART });
    await end(true);
    await change(fileRefusal("file-not-found"));
    openTabs([TASK]);
    openTabs([CHART]);
    await settled();
    expect(words()).toEqual(NO_WORDS);
    expect(announcedStates()).toEqual([LAST]);

    await end(false);
    expect(words()).toEqual({ place: GONE, above: [] });
    expect(announcedStates()).toEqual([LAST, GONE]);
  });

  it("is tried again with the same version at the first good read after a failed one", async () => {
    const { change } = await renderTab(pictureReply("1"), { target: CHART });
    await end(false);
    await change(unchangedReply("1"));
    expect(loading()).toBeUndefined();

    await change(fileRefusal("file-unreadable"));
    expect(words()).toEqual({ place: "chart.png cannot be read.", above: [] });
    expect(loading()).toBeUndefined();
    await change(unchangedReply("1"));
    expect(loading()).toBe(address("1"));
    expect(words()).toEqual({ place: "chart.png cannot be read.", above: [] });

    await end(true);
    expect(words()).toEqual(NO_WORDS);
    expect(announcedStates()).toEqual([FAILED, "chart.png cannot be read.", BACK]);
  });

  describe("whose try still runs at the first good read after a failed one", () => {
    async function readDuringTry() {
      const tab = await renderTab(pictureReply("1"), { target: CHART });
      const first = loadingPicture(region());
      await tab.change(fileRefusal("file-unreadable"));
      await tab.change(unchangedReply("1"));
      expect(loadingPicture(region())).toBe(first);
      return tab;
    }

    it("is tried again when that try fails, and only one time", async () => {
      await readDuringTry();
      await end(false);
      expect(loading()).toBe(address("1"));
      expect(words()).toEqual(NO_WORDS);
      expect(announcedStates()).toEqual([]);

      await end(false);
      expect(loading()).toBeUndefined();
      expect(words()).toEqual({ place: FAILED, above: [] });
      expect(announcedStates()).toEqual([FAILED]);
    });

    it("is not tried again when that try succeeds", async () => {
      await readDuringTry();
      await end(true);

      expect(shown()).toBe(address("1"));
      expect(loading()).toBeUndefined();
    });

    it("waits for the next good read when the last read failed at the end of that try", async () => {
      const { change } = await readDuringTry();
      await change(fileRefusal("file-unreadable"));
      await end(false);
      expect(loading()).toBeUndefined();
      expect(words()).toEqual({ place: "chart.png cannot be read.", above: [] });

      await change(unchangedReply("1"));
      expect(loading()).toBe(address("1"));
    });
  });

  it("of a file that did not exist keeps the state until it has loaded", async () => {
    const { change } = await renderTab(fileRefusal("file-not-found"), { target: CHART });
    await change(pictureReply("1"));
    expect(words()).toEqual({ place: GONE, above: [] });
    expect(announcedStates()).toEqual([GONE]);

    await end(true);
    expect(words()).toEqual(NO_WORDS);
    expect(announcedStates()).toEqual([GONE, BACK]);
  });

  it("takes the place of a text, and a text takes its place, and the tab panel gets the focus of what leaves", async () => {
    const { change } = await renderTab(fileReply("one", "1"), { target: CHART });
    const text = () => inTab().queryByRole("group", { name: "chart.png, source" });
    act(() => {
      text()!.focus();
    });
    await change(pictureReply("2"));
    expect(text()).toBeNull();
    await end(true);
    expect(shown()).toBe(address("2"));
    await waitFor(() => {
      expect(focused()).toBe(content());
    });

    act(() => {
      zoomButton("Zoom in").focus();
    });
    await change(fileReply("two", "1"));
    expect(text()!.textContent).toContain("two");
    expect(inTab().queryByRole("img")).toBeNull();
    await waitFor(() => {
      expect(focused()).toBe(content());
    });
  });
});

/** The width and the scroll position of the picture that shows in a region. */
const zoomedPlace = (region: HTMLElement) => [shownPicture(region)!.style.width, region.scrollLeft, region.scrollTop];

/** Goes to 150%, which is 1,500 px of a picture of 1,000 px, and scrolls there. */
function zoomAndScroll(region: HTMLElement): void {
  fireEvent.click(zoomButton("100%"));
  fireEvent.click(zoomButton("Zoom in"));
  region.scrollLeft = 120;
  region.scrollTop = 60;
  fireEvent.scroll(region);
}

describe("the zoom of a picture", () => {
  const CHART: FileTarget = { ...CART, path: "/repos/saga/docs/chart.png" };
  const SIZE = { width: 1000, height: 600 };
  const region = () => inTab().getByRole("group", { name: "chart.png, picture" });

  it("stays with the place after a visit to another tab, also when a new link names a line", async () => {
    const { settled } = await renderTab(pictureReply("1"), { target: CHART });
    endLoad(region(), true, SIZE);
    zoomAndScroll(region());

    for (const target of [CHART, { ...CHART, line: 3 }]) {
      openTabs([TASK]);
      openTabs([target]);
      await settled();
      endLoad(region(), true, SIZE);
      expect(zoomedPlace(region())).toEqual(["1500px", 120, 60]);
    }
  });

  it("stays with the place when the tab left the page before the picture loaded", async () => {
    const { settled } = await renderTab(pictureReply("1"), { target: CHART });
    endLoad(region(), true, SIZE);
    zoomAndScroll(region());

    for (const loads of [false, true]) {
      openTabs([TASK]);
      openTabs([CHART]);
      await settled();
      expect(zoomBar()).toBeNull();
      if (loads) {
        endLoad(region(), true, SIZE);
      }
    }
    expect(zoomedPlace(region())).toEqual(["1500px", 120, 60]);
  });

  it("starts at fit after a close of the tab", async () => {
    const { settled } = await renderTab(pictureReply("1"), { target: CHART });
    endLoad(region(), true, SIZE);
    zoomAndScroll(region());
    act(() => {
      useSidePanelStore.getState().closeTab(MAIN, "file:SAGA:/repos/saga/docs/chart.png");
    });
    openTabs([CHART]);
    await settled();
    endLoad(region(), true, SIZE);

    expect(zoomButton("Fit").getAttribute("aria-pressed")).toBe("true");
    expect([region().scrollLeft, region().scrollTop]).toEqual([0, 0]);
  });

  it("and its place are not those of a text when the file changes its kind while the tab is away", async () => {
    const { answer, settled } = await renderTab(fileReply(numbered(100), "1"), { target: CHART });
    const text = () => inTab().getByRole("group", { name: "chart.png, source" });
    async function comeBackTo(reply: Reply): Promise<void> {
      openTabs([TASK]);
      answer(reply);
      openTabs([CHART]);
      await settled();
      runIntervals();
      await settled();
    }

    text().scrollTop = 500;
    await comeBackTo(pictureReply("2"));
    endLoad(region(), true, SIZE);
    expect(zoomButton("Fit").getAttribute("aria-pressed")).toBe("true");
    expect(region().scrollTop).toBe(0);

    zoomAndScroll(region());
    await comeBackTo(fileReply(numbered(100), "1"));
    expect([text().scrollLeft, text().scrollTop]).toEqual([0, 0]);
  });
});

describe("an SVG", () => {
  const ICON: FileTarget = { ...CART, path: "/repos/saga/docs/icon.svg" };
  const text = fileReply("<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"12\"/>\n<!-- end -->", "1");
  const picture = () => inTab().queryByRole("group", { name: "icon.svg, picture" });
  const iconSource = () => inTab().queryByRole("group", { name: "icon.svg, source" });

  it("keeps the choice of source after a return to its tab", async () => {
    stubMeasures();
    const { settled } = await renderTab(text, { target: ICON });
    expect(picture()).not.toBeNull();
    expect(buttonNames()).toEqual(["Show source", "Open in editor"]);
    fireEvent.click(inTab().getByRole("button", { name: "Show source" }));
    openTabs([TASK]);
    openTabs([ICON]);
    await settled();
    expect(iconSource()).not.toBeNull();

    fireEvent.click(inTab().getByRole("button", { name: "Show picture" }));
    openTabs([TASK]);
    openTabs([ICON]);
    await settled();
    expect(picture()).not.toBeNull();
  });

  it("keeps the zoom and the place after a return to its tab, also when no picture showed at the last visit", async () => {
    const measures = stubMeasures();
    const { settled } = await renderTab(text, { target: ICON });
    measures[0]!.load(1000, 600);
    endLoad(picture()!, true);
    zoomAndScroll(picture()!);

    for (const loads of [false, true]) {
      openTabs([TASK]);
      openTabs([ICON]);
      await settled();
      expect(zoomBar()).toBeNull();
      if (loads) {
        measures.at(-1)!.load(1000, 600);
        endLoad(picture()!, true);
      }
    }
    expect(zoomedPlace(picture()!)).toEqual(["1500px", 120, 60]);
  });

  it("moves to its source for a new link to a line", async () => {
    stubMeasures();
    await renderTab(text, { target: ICON });
    openTabs([{ ...ICON, line: 2 }]);

    expect(picture()).toBeNull();
    expect(isColored(lineElement(iconSource()!, 2))).toBe(true);
  });

  it("that cannot be shown has the state of its text above it", async () => {
    const measures = stubMeasures();
    const { change } = await renderTab(text, { target: ICON });
    measures[0]!.fail();
    await change(fileRefusal("file-not-found"));

    expect(picture()!.textContent).toBe("icon.svg cannot be shown.");
    expect(inTab().getByText("icon.svg does not exist. This is the last version.")).toBeTruthy();
    expect(said("icon.svg cannot be shown.")).toBe(1);
  });
});
