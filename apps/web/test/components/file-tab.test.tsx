import type { TransportReply } from "@tasma/protocol";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appAvailable } from "../../src/api/app";
import { openFile } from "../../src/api/files";
import { codeColorClient } from "../../src/lib/shiki-client";
import type { FileTarget } from "../../src/lib/side-panel-targets";
import { useSidePanelStore } from "../../src/store/side-panel";
import { NOW, OPEN_PATH, renderDashboard, stubDashboard, stubLayout } from "../dashboard-fixtures";
import { filePath, fileReadsSettled, fileRefusal, fileReply, unchangedReply } from "../file-daemon";
import { numbered, stubCodeLayout, stubColors } from "../file-view-fixtures";
import { heldBack, stubScrollIntoView, stubThreadDom, successReply, taskEvent } from "../helpers";
import { frame } from "../setup/notice-store";
import { FILE_LINK_WAYS, openTabs, panel, stubInert, tab, tabNames, TASK } from "../side-panel-fixtures";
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
  const stub = stubDashboard(projects === undefined ? {} : { "/projects": projects });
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
  return { stub, answer, change, passInterval, reads, settled };
}

const focused = () => document.activeElement;
const content = () => within(panel()).getByRole("tabpanel");
const inTab = () => within(content());
const source = () => inTab().queryByRole("group", { name: "cart.ts, source" });
const editorButton = () => inTab().queryByRole("button", { name: "Open in editor" });
const buttonNames = () => inTab().getAllByRole("button").map((one) => one.textContent);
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
  const TEXT = `# Guide

[the rules](rules.md) [the merge](../src/cart.ts#L3) [the end](guide.md#L5) [the start](guide.md) [the notes](${NOTES}#L4)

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
      [filePath(NOTES)]: fileRefusal("file-outside-project"),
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

  it("to a file outside the project opens the editor, and keeps the focus", async () => {
    const link = await openLink("the notes");

    expect(openFile).toHaveBeenCalledExactlyOnceWith(NOTES, 4);
    expect(targets()).toEqual([DOC, CART]);
    expect(focused()).toBe(link);
  });
});

describe("the states", () => {
  const STATES = [
    ["does not exist.", fileRefusal("file-not-found")],
    ["is larger than 5 MB.", fileRefusal("file-too-large")],
    ["is not a text file.", fileRefusal("file-not-text")],
    ["is outside the project folder.", fileRefusal("file-outside-project")],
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
    expect(said("cart.ts is not a text file.")).toBe(1);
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
