import { RouterContextProvider } from "@tanstack/react-router";
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ComponentProps } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appAvailable } from "../../src/api/app";
import { openFile } from "../../src/api/files";
import { MarkdownLink } from "../../src/components/markdown";
import { codeColorClient } from "../../src/lib/shiki-client";
import { useSidePanelStore } from "../../src/store/side-panel";
import { chatPath, chatRecord } from "../chat-daemon";
import { chatEntries, textChunk, turnEnd, userMessage } from "../chat-fixtures";
import { chatHeading, NOW, OPEN_PATH, renderDashboard, stubDashboard, stubLayout } from "../dashboard-fixtures";
import { filePath, fileReadsSettled, fileRefusal, fileReply } from "../file-daemon";
import { stubColors } from "../file-view-fixtures";
import { readsOf, stubScrollIntoView, stubThreadDom, successReply } from "../helpers";
import { stubWindowWidth } from "../setup/match-media";
import { frame } from "../setup/notice-store";
import { panel, stubInert, tab, tabNames } from "../side-panel-fixtures";
import { spoken } from "../update-fixtures";

vi.mock(import("../../src/api/app"), () => ({ appAvailable: vi.fn() }));

vi.mock(import("../../src/api/files"), async (importOriginal) => ({ ...await importOriginal(), openFile: vi.fn() }));

const PATH = "/repos/saga/src/cart.ts";
const OUTSIDE = "/tmp/notes.txt";
const TASK_PAGE = "/tasks/SAGA/SAGA-3?chat=2";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.mocked(appAvailable).mockReturnValue(true);
  vi.mocked(openFile).mockReset().mockResolvedValue();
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

/** One link that names its project, beside the app at `path`. */
async function renderLink(path: string) {
  const stub = stubDashboard({ [filePath(PATH)]: fileReply("one", "1") });
  const router = await renderDashboard(stub, path);
  render(
    <RouterContextProvider router={router}>
      <p data-testid="text"><MarkdownLink node={NODE} href="src/cart.ts#L2">cart</MarkdownLink></p>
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

/** The chat with links to two lines of cart.ts, to it through `linked/..`, to README.md and to a file outside. */
async function renderChat(path: string) {
  const entries = chatEntries([
    userMessage("Where is the merge?"),
    textChunk(
      `In [the merge](src/cart.ts#L2), [the count](src/cart.ts#L3), [the rules](README.md), [the linked file](linked/../src/cart.ts) and [the notes](${OUTSIDE}#L4).`,
    ),
    turnEnd(),
  ]);
  const cart = fileReply("one\ntwo\nthree", "1");
  const stub = stubDashboard({
    [chatPath()]: successReply(chatRecord({ seq: entries.length, folder: "/repos/saga" })),
    [filePath(PATH)]: cart,
    [filePath(PATH, "1")]: cart,
    [filePath("/repos/saga/README.md")]: fileReply("# Rules", "1"),
    [filePath(OUTSIDE)]: fileRefusal("file-outside-project"),
  });
  stub.serve(0, { cursor: entries.length, entries });
  const router = await renderDashboard(stub, path);
  const link = (name: string) => screen.findByRole("link", { name });
  async function click(name: string): Promise<void> {
    const one = await link(name);
    act(() => {
      one.focus();
    });
    await act(async () => {
      fireEvent.click(one);
    });
    await fileReadsSettled(router);
  }
  return { link, click };
}

describe("a link in the text of the agent", () => {
  it("opens one tab for two lines of a file, and keeps the focus and the main chat", async () => {
    const { link, click } = await renderChat(OPEN_PATH);
    const heading = chatHeading();
    await click("the merge");
    await waitFor(() => {
      expect(tabNames()).toEqual(["cart.ts"]);
    });
    expect(within(panel()).getByRole("group", { name: "cart.ts, source" }).textContent).toContain("two");
    await frame();
    expect(spoken()).toEqual(expect.arrayContaining(["cart.ts opened in the side panel", "Line 2 of 3: two"]));

    await click("the count");
    await frame();
    expect(spoken()).toContain("Line 3 of 3: three");
    expect(tabNames()).toEqual(["cart.ts"]);
    expect(document.activeElement).toBe(await link("the count"));
    expect(chatHeading()).toBe(heading);
  });

  it("opens a file with no line", async () => {
    const { click } = await renderChat(OPEN_PATH);
    await click("the rules");

    expect(panels().get("SAGA/SAGA-3/2")!.tabs).toEqual([{ kind: "file", tag: "SAGA", path: "/repos/saga/README.md" }]);
  });

  it("gives the editor the file that the tab shows, for a path with ..", async () => {
    const { click } = await renderChat(OPEN_PATH);
    await click("the linked file");

    expect(within(panel()).getByRole("group", { name: "cart.ts, source" }).textContent).toContain("two");
    fireEvent.click(within(panel()).getByRole("button", { name: "Open in editor" }));
    expect(openFile).toHaveBeenCalledExactlyOnceWith(PATH, undefined);
  });

  it("gives the focus to the active tab when the panel then covers the chat", async () => {
    stubWindowWidth(800);
    const { click } = await renderChat(OPEN_PATH);
    await click("the merge");

    await waitFor(() => {
      expect(document.activeElement).toBe(tab("cart.ts"));
    });
  });

  it("opens the editor for a file outside the project, with no tab", async () => {
    const { click } = await renderChat(OPEN_PATH);
    await click("the notes");

    expect(openFile).toHaveBeenCalledExactlyOnceWith(OUTSIDE, 4);
    expect(panels().size).toBe(0);
  });

  it("opens the editor on the task page", async () => {
    const { click } = await renderChat(TASK_PAGE);
    await click("the merge");

    expect(openFile).toHaveBeenCalledExactlyOnceWith(PATH, 2);
    expect(panels().size).toBe(0);
  });
});
