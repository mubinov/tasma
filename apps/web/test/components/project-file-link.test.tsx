import { RouterContextProvider } from "@tanstack/react-router";
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { appAvailable } from "../../src/api/app";
import { browseFileOutsideRepository, FileActionError, openFile, revealFile } from "../../src/api/files";
import { MarkdownLink } from "../../src/components/markdown";
import { codeColorClient } from "../../src/lib/shiki-client";
import { useNoticeStore } from "../../src/store/notices";
import { useSidePanelStore } from "../../src/store/side-panel";
import { chatPath, chatRecord } from "../chat-daemon";
import { chatEntries, textChunk, turnEnd, userMessage } from "../chat-fixtures";
import { chatHeading, NOW, OPEN_PATH, renderDashboard, stubDashboard, stubLayout } from "../dashboard-fixtures";
import { filePath, fileReadsSettled, fileRefusal, fileReply } from "../file-daemon";
import { stubColors } from "../file-view-fixtures";
import { readsOf, stubAnimations, stubScrollIntoView, stubThreadDom, successReply } from "../helpers";
import { stubWindowWidth } from "../setup/match-media";
import { frame } from "../setup/notice-store";
import { FILE_LINK_WAYS, itemNames, linkMenu, panel, stubInert, tab, tabNames } from "../side-panel-fixtures";
import { spoken } from "../update-fixtures";

vi.mock(import("../../src/api/app"), () => ({ appAvailable: vi.fn() }));

vi.mock(import("../../src/api/files"), async (importOriginal) => ({
  ...await importOriginal(),
  openFile: vi.fn(),
  revealFile: vi.fn(),
  browseFileOutsideRepository: vi.fn(),
}));

const PATH = "/repos/saga/src/cart.ts";
const OUTSIDE = "/tmp/notes.txt";
const INVOICE = "/tmp/invoice.pdf";
const MOCKUP = "/tmp/mockup.html";
const TASK_PAGE = "/tasks/SAGA/SAGA-3?chat=2";
const EDITOR_ITEMS = ["Open in editor", "Show in Finder", "Copy path"];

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
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const NODE: ComponentProps<typeof MarkdownLink>["node"] = {
  type: "element",
  tagName: "a",
  properties: { dataPath: PATH, dataTag: "SAGA", dataText: "cart" },
  children: [{ type: "text", value: "cart" }],
};

const NO_TAG: typeof NODE = { ...NODE, properties: { ...NODE.properties, dataTag: undefined } };

/** One link, beside the app at `path`. Its text names its project, unless `node` has no tag. */
async function renderLink(path: string, node = NODE) {
  const stub = stubDashboard({ [filePath(PATH)]: fileReply("one", "1") });
  const router = await renderDashboard(stub, path);
  render(
    <RouterContextProvider router={router}>
      <p data-testid="text"><MarkdownLink node={node} href="src/cart.ts#L2">cart</MarkdownLink></p>
    </RouterContextProvider>,
  );
  return { stub, text: within(screen.getByTestId("text")), settled: () => fileReadsSettled(router) };
}

const panels = () => useSidePanelStore.getState().panels;

describe.each([["the app", true], ["the browser", false]])("in %s", (_name, app) => {
  beforeEach(() => {
    vi.mocked(appAvailable).mockReturnValue(app);
  });

  it("opens the side panel with a main chat, also with a modifier key", async () => {
    const { text, settled } = await renderLink(OPEN_PATH);
    const link = text.getByRole("link", { name: "cart" });
    const event = createEvent.click(link, { metaKey: true });
    await act(async () => {
      fireEvent(link, event);
    });
    await settled();

    expect(event.defaultPrevented).toBe(true);
    expect(panels().get("SAGA/SAGA-3/2")!.tabs).toEqual([{ kind: "file", tag: "SAGA", path: PATH, line: 2 }]);
    expect(openFile).not.toHaveBeenCalled();
  });

  it.each([TASK_PAGE, "/?new=1"])("opens no side panel at %s", async (path) => {
    const { stub, text } = await renderLink(path);

    if (app) {
      await act(async () => {
        fireEvent.click(text.getByRole("link", { name: "cart" }));
      });
      expect(openFile).toHaveBeenCalledExactlyOnceWith(PATH, 2);
    } else {
      expect(screen.getByTestId("text").innerHTML).toBe("cart");
    }
    expect(readsOf(stub, filePath(PATH))).toBe(0);
    expect(panels().size).toBe(0);
  });

  it("has the side panel first in its menu with a main chat", async () => {
    const { text } = await renderLink(OPEN_PATH);
    const menu = await linkMenu(text.getByRole("link", { name: "cart" }));

    expect(menu.getAttribute("aria-label")).toBe("File link");
    expect(itemNames(menu)).toEqual(["Open in side panel", ...EDITOR_ITEMS]);
  });
});

describe("the menu", () => {
  it.each([
    ["on the task page", TASK_PAGE, NODE],
    ["in New chat", "/?new=1", NODE],
    ["with no tag", OPEN_PATH, NO_TAG],
  ])("has no side panel %s", async (_name, path, node) => {
    const { text } = await renderLink(path, node);

    expect(itemNames(await linkMenu(text.getByRole("link", { name: "cart" })))).toEqual(EDITOR_ITEMS);
  });

  it("opens the editor at the line, with no tab", async () => {
    const { stub, text } = await renderLink(OPEN_PATH);
    fireEvent.click(within(await linkMenu(text.getByRole("link", { name: "cart" }))).getByRole("menuitem", { name: "Open in editor" }));

    expect(openFile).toHaveBeenCalledExactlyOnceWith(PATH, 2);
    expect(readsOf(stub, filePath(PATH))).toBe(0);
    expect(panels().size).toBe(0);
  });

  it("opens the tab at the line when the menu has closed and the focus is back on the link", async () => {
    stubAnimations();
    const { stub, text } = await renderLink(OPEN_PATH);
    const link = text.getByRole("link", { name: "cart" });
    const menu = await linkMenu(link);
    const seen: { focus: Element | null; menu: Element | null; reads: number }[] = [];
    onTestFinished(useSidePanelStore.subscribe(() => {
      seen.push({ focus: document.activeElement, menu: screen.queryByRole("menu"), reads: readsOf(stub, filePath(PATH)) });
    }));
    await act(async () => {
      fireEvent.click(within(menu).getByRole("menuitem", { name: "Open in side panel" }));
    });
    expect(readsOf(stub, filePath(PATH))).toBe(0);

    await waitFor(() => {
      expect(panels().get("SAGA/SAGA-3/2")?.tabs).toEqual([{ kind: "file", tag: "SAGA", path: PATH, line: 2 }]);
    });
    expect(seen).toEqual([{ focus: link, menu: null, reads: 1 }]);
    expect(openFile).not.toHaveBeenCalled();
  });

  it("shows the notice of an item that needs the app, in the browser", async () => {
    vi.mocked(appAvailable).mockReturnValue(false);
    vi.mocked(openFile).mockRejectedValue(new FileActionError("no app", null));
    vi.mocked(revealFile).mockRejectedValue(new FileActionError("no app", null));
    const { text } = await renderLink(OPEN_PATH);
    for (const [name, title] of [
      ["Open in editor", "Tasma cannot open the file."],
      ["Show in Finder", "Tasma cannot show the file in Finder."],
    ] as const) {
      fireEvent.click(within(await linkMenu(text.getByRole("link", { name: "cart" }))).getByRole("menuitem", { name }));
      await waitFor(() => {
        expect(useNoticeStore.getState().notices.map((notice) => notice.title)).toContain(title);
      });
      expect(screen.queryByRole("menu")).toBeNull();
    }
  });
});

it("opens nothing after a click that an earlier handler prevented", async () => {
  const { stub, text } = await renderLink(OPEN_PATH);
  // The link menu prevents a Control-click.
  await act(async () => {
    fireEvent.click(text.getByRole("link", { name: "cart" }), { ctrlKey: true });
  });

  expect(readsOf(stub, filePath(PATH))).toBe(0);
  expect(panels().size).toBe(0);
});

const [[, click]] = FILE_LINK_WAYS as [typeof FILE_LINK_WAYS[number]];

/**
 * The chat with links to two lines of cart.ts, to it through `linked/..`, to README.md, and to a text file, a PDF and
 * an HTML page outside the project.
 */
async function renderChat(path: string) {
  const entries = chatEntries([
    userMessage("Where is the merge?"),
    textChunk(
      `In [the merge](src/cart.ts#L2), [the count](src/cart.ts#L3), [the rules](README.md), [the linked file](linked/../src/cart.ts), [the notes](${OUTSIDE}#L4), [the invoice](${INVOICE}) and [the mockup](${MOCKUP}).`,
    ),
    turnEnd(),
  ]);
  const cart = fileReply("one\ntwo\nthree", "1");
  const stub = stubDashboard({
    [chatPath()]: successReply(chatRecord({ seq: entries.length, folder: "/repos/saga" })),
    [filePath(PATH)]: cart,
    [filePath(PATH, "1")]: cart,
    [filePath("/repos/saga/README.md")]: fileReply("# Rules", "1"),
    [filePath(OUTSIDE)]: fileReply("a\nb\nc\nd", "1"),
    [filePath(INVOICE)]: fileRefusal("file-not-text"),
    [filePath(MOCKUP)]: fileReply("<p>One</p>", "1"),
  });
  stub.serve(0, { cursor: entries.length, entries });
  const router = await renderDashboard(stub, path);
  const link = (name: string) => screen.findByRole("link", { name });
  async function open(name: string, way = click): Promise<void> {
    await way(await link(name));
    await fileReadsSettled(router);
  }
  return { link, open };
}

describe("a link in the text of the agent", () => {
  it.each(FILE_LINK_WAYS)("opens one tab for two lines of a file by %s, and keeps the focus and the main chat", async (_name, way) => {
    const { link, open } = await renderChat(OPEN_PATH);
    const heading = chatHeading();
    await open("the merge", way);
    await waitFor(() => {
      expect(tabNames()).toEqual(["cart.ts"]);
    });
    expect(within(panel()).getByRole("group", { name: "cart.ts, source" }).textContent).toContain("two");
    await frame();
    expect(spoken()).toEqual(expect.arrayContaining(["cart.ts opened in the side panel", "Line 2 of 3: two"]));

    await open("the count", way);
    await frame();
    expect(spoken()).toContain("Line 3 of 3: three");
    expect(tabNames()).toEqual(["cart.ts"]);
    expect(document.activeElement).toBe(await link("the count"));
    expect(chatHeading()).toBe(heading);
  });

  it("opens a file with no line", async () => {
    const { open } = await renderChat(OPEN_PATH);
    await open("the rules");

    expect(panels().get("SAGA/SAGA-3/2")!.tabs).toEqual([{ kind: "file", tag: "SAGA", path: "/repos/saga/README.md" }]);
  });

  it("gives the editor the file that the tab shows, for a path with ..", async () => {
    const { open } = await renderChat(OPEN_PATH);
    await open("the linked file");

    expect(within(panel()).getByRole("group", { name: "cart.ts, source" }).textContent).toContain("two");
    fireEvent.click(within(panel()).getByRole("button", { name: "Open in editor" }));
    expect(openFile).toHaveBeenCalledExactlyOnceWith(PATH, undefined);
  });

  it.each(FILE_LINK_WAYS)("gives the focus to the active tab when the panel then covers the chat after %s", async (_name, way) => {
    stubWindowWidth(800);
    const { open } = await renderChat(OPEN_PATH);
    await open("the merge", way);

    await waitFor(() => {
      expect(document.activeElement).toBe(tab("cart.ts"));
    });
  });

  it.each(FILE_LINK_WAYS)("opens a tab at the line for a file outside the project by %s, and keeps the focus", async (_name, way) => {
    const { link, open } = await renderChat(OPEN_PATH);
    await open("the notes", way);

    expect(panels().get("SAGA/SAGA-3/2")!.tabs).toEqual([{ kind: "file", tag: "SAGA", path: OUTSIDE, line: 4 }]);
    await frame();
    expect(spoken()).toEqual(expect.arrayContaining(["notes.txt opened in the side panel", "Line 4 of 4: d"]));
    expect(document.activeElement).toBe(await link("the notes"));
    expect(openFile).not.toHaveBeenCalled();
  });

  it.each(FILE_LINK_WAYS)("opens the editor for a file that is not text by %s, with no tab, and keeps the focus", async (_name, way) => {
    const { link, open } = await renderChat(OPEN_PATH);
    await open("the invoice", way);

    expect(openFile).toHaveBeenCalledExactlyOnceWith(INVOICE, undefined);
    expect(panels().size).toBe(0);
    expect(document.activeElement).toBe(await link("the invoice"));
  });

  it("opens a page in the browser, with no tab, and keeps the focus", async () => {
    const { link, open } = await renderChat(OPEN_PATH);
    await open("the mockup");

    expect(browseFileOutsideRepository).toHaveBeenCalledExactlyOnceWith(MOCKUP);
    expect(panels().size).toBe(0);
    expect(document.activeElement).toBe(await link("the mockup"));
  });

  it("opens the tab of a page in a repository", async () => {
    vi.mocked(browseFileOutsideRepository).mockResolvedValue(false);
    const { open } = await renderChat(OPEN_PATH);
    await open("the mockup");

    expect(panels().get("SAGA/SAGA-3/2")!.tabs).toEqual([{ kind: "file", tag: "SAGA", path: MOCKUP }]);
  });

  it("opens the side panel of the Chats screen from the task page", async () => {
    const { open } = await renderChat(TASK_PAGE);
    await open("the merge");
    await waitFor(() => {
      expect(tabNames()).toEqual(["cart.ts"]);
    });

    expect(panels().get("SAGA/SAGA-3/2")!.tabs).toEqual([{ kind: "file", tag: "SAGA", path: PATH, line: 2 }]);
    expect(openFile).not.toHaveBeenCalled();
  });
});
