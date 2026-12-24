import type { ChatListItem } from "@tasma/protocol";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_CLIENT } from "../../src/api/mutations";
import { daemonKeys } from "../../src/api/queries";
import { BAND_HEIGHT, BANDED_ROW_CLASS, ROW_CLASS } from "../../src/components/chat-list-item";
import { FindShortcut } from "../../src/components/find-shortcut";
import { useSidePanelStore } from "../../src/store/side-panel";
import { useUiStore } from "../../src/store/ui";
import { chatPath, chatRecord, eventsPath } from "../chat-daemon";
import { chatEntries, modeOption, optionsUpdate, TEXT_LOG, turnEnd, userMessage } from "../chat-fixtures";
import {
  backLink,
  band,
  BROKEN,
  chatHeading,
  chatList,
  chatsPath,
  chatStatusLine,
  FAILURE,
  itemLink,
  itemLinks,
  ITEMS,
  itemState,
  LIST_EVENT,
  listItem,
  listReads,
  LONG,
  minutesAgo,
  missing,
  navigateSearch,
  NEEDS_YOU,
  noticeRoom,
  NOW,
  OPEN_PATH,
  OPEN,
  pageReply,
  projectFilter,
  PROJECTS,
  recordFocus,
  renderDashboard,
  scrollableList,
  searchField,
  stubDashboard,
  stubLayout,
  type DashboardStub,
} from "../dashboard-fixtures";
import {
  countReads,
  heldBack,
  pathsBeforeFeed,
  refusalReply,
  stubFocusVisible,
  stubScrollIntoView,
  stubThreadDom,
  successReply,
} from "../helpers";
import { stubWindowWidth } from "../setup/match-media";
import { frame } from "../setup/notice-store";
import { panel, tabNames } from "../side-panel-fixtures";
import { spoken } from "../update-fixtures";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.stubEnv("TZ", "UTC");
  stubThreadDom();
  stubLayout();
  document.title = "tasma";
  useSidePanelStore.setState({ panels: new Map(), views: new Map(), width: null });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** OPEN, stopped by a usage limit that ends at 18:20 of the day of NOW. */
const LIMITED = { ...OPEN, status: { state: "failed", limit: { resetsAt: "2026-10-22T18:20:00.000Z" } } } satisfies ChatListItem;

/** The line of a failed result, apart from the words that announce it. */
const LINE = { ignore: "[aria-live] *, script, style" };

describe("the screen", () => {
  it("opens with a hidden h1 and names the document Chats", async () => {
    await renderDashboard(stubDashboard());

    const heading = screen.getByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("Chats");
    expect(heading.classList.contains("sr-only")).toBe(true);
    expect(document.title).toBe("Chats · Tasma");
    expect(screen.getByRole("heading", { level: 2, name: "Chats" }).classList.contains("sr-only")).toBe(true);
  });

  it("starts at the window's top, with its columns below the band and no page scroll at a normal height", async () => {
    await renderDashboard(stubDashboard());

    const frame = screen.getByRole("heading", { level: 1 }).parentElement!;
    for (const name of [
      "-mt-[calc(--spacing(6)+var(--title-band))]",
      "sm:-mt-[calc(--spacing(10)+var(--title-band))]",
      "pt-(--title-band)",
      "h-screen",
      "border-l",
      "border-transparent",
    ]) {
      expect(frame.classList.contains(name), name).toBe(true);
    }
  });

  it("shows the route failure when the first page cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const stub = stubDashboard({ "/chats": refusalReply(500, { kind: "store", code: "chat-unreadable", message: "broken" }) });
    await renderDashboard(stub);

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Chats" })).toBeNull();
  });
});

describe("the items", () => {
  it("lists the chats in the order of the daemon, with the id, the time, the title, the step, and the state only where there is one", async () => {
    await renderDashboard(stubDashboard());

    expect(itemLinks().map((link) => link.getAttribute("data-chat-key"))).toEqual(["ACME-7/1", "SAGA-3/2", "SAGA-3/1"]);
    const first = itemLinks()[0]!;
    expect(within(first).getByText("ACME-7").className).toContain("font-mono");
    expect(within(first).getByText("ACME-7").className).toContain("wrap-anywhere");
    expect(first.querySelector("time")?.textContent).toBe("2m");
    expect(first.querySelector("time")?.getAttribute("datetime")).toBe(minutesAgo(2));
    expect(within(first).getByText("Ship the release")).toBeTruthy();
    expect(within(first).getByText("dev:test")).toBeTruthy();
    expect(itemState("ACME-7", 1)).toBe("Agent works");
    expect(itemState("SAGA-3", 2)).toBe("Needs you");
    expect(itemLink("SAGA-3", 1).querySelector("time")?.textContent).toBe("1h");
    expect(itemState("SAGA-3", 1)).toBeNull();
  });

  it("names each item by the id, the title, the step, the state when there is one, and the full time", async () => {
    await renderDashboard(stubDashboard());

    expect(itemLink("ACME-7", 1).getAttribute("aria-label")).toBe("ACME-7 Ship the release, dev:test, Agent works, 22 October 2026 11:58");
    expect(itemLink("SAGA-3", 1).getAttribute("aria-label")).toBe("SAGA-3 Build the parser, dev:research, 22 October 2026 10:30");
  });

  it("shows the limit mark of an item that a usage limit stopped, with the same text in its name", async () => {
    await renderDashboard(stubDashboard({ "/chats": pageReply([ITEMS[0]!, LIMITED, ITEMS[2]!]) }));

    expect(itemState("SAGA-3", 2)).toBe("Limit until 18:20");
    expect(itemLink("SAGA-3", 2).lastElementChild!.lastElementChild!.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(itemLink("SAGA-3", 2).getAttribute("aria-label")).toBe("SAGA-3 Build the parser, dev:review, Limit until 18:20, 22 October 2026 11:55");
  });

  it("states the total of all pages as the size of the list", async () => {
    const stub = stubDashboard({ "/chats": pageReply(ITEMS, "c1", 120), "/chats?after=c1": heldBack().reply });
    await renderDashboard(stub);

    expect(within(chatList()).getAllByRole("listitem")[0]?.getAttribute("aria-setsize")).toBe("120");
  });

  it("marks the item of the open chat as the current page, and no other item", async () => {
    await renderDashboard(stubDashboard(), OPEN_PATH);

    expect(itemLink("SAGA-3", 2).getAttribute("aria-current")).toBe("page");
    expect(itemLinks().filter((link) => link.hasAttribute("aria-current"))).toHaveLength(1);
    expect(itemLink("SAGA-3", 2).className).toContain("before:bg-text");
  });

  it("makes the item of the open chat the tab stop of the list, and the first item with no open chat", async () => {
    await renderDashboard(stubDashboard(), OPEN_PATH);
    expect(itemLinks().map((link) => link.tabIndex)).toEqual([-1, 0, -1]);
    cleanup();

    await renderDashboard(stubDashboard());
    expect(itemLinks().map((link) => link.tabIndex)).toEqual([0, -1, -1]);
  });

  it("counts the time of the items again each minute", async () => {
    const setInterval = vi.spyOn(globalThis, "setInterval");
    await renderDashboard(stubDashboard());
    const tick = setInterval.mock.calls.find(([, delay]) => delay === 60_000)![0];

    vi.setSystemTime(NOW + 60 * 60_000);
    act(() => {
      tick();
    });

    expect(itemLink("ACME-7", 1).querySelector("time")?.textContent).toBe("1h");
  });
});

/** The headings of the groups in the list, by their names. */
function bandNames(): string[] {
  return within(chatList()).queryAllByRole("heading", { level: 3 }).map((heading) => heading.textContent);
}

describe("the groups", () => {
  it("shows the band Active with the count of the active chats above the first row, and Other chats with the count of the others above the first other row", async () => {
    const stub = stubDashboard({ "/chats": pageReply(ITEMS, "c1", 12, 4), "/chats?after=c1": heldBack().reply });
    await renderDashboard(stub);

    expect(bandNames()).toEqual(["Active 4 chats", "Other chats 8"]);
    const active = band(/^Active/);
    const other = band(/^Other chats/);
    expect(active.closest("li")).toBe(itemLink("ACME-7", 1).closest("li"));
    expect(other.closest("li")).toBe(itemLink("SAGA-3", 1).closest("li"));
    expect(active.compareDocumentPosition(itemLink("ACME-7", 1)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(active.parentElement!.className).toContain("bg-line");
    expect(active.className).toContain("text-subtle");
    expect(active.className).toContain("uppercase");
  });

  it("gives each item a scroll margin that clears the button Scroll chats to top, and the item under a band the height of the band as well", async () => {
    await renderDashboard(stubDashboard());

    expect(itemLinks().map((link) => [link.classList.contains(BANDED_ROW_CLASS), link.classList.contains(ROW_CLASS)]))
      .toEqual([[true, false], [false, true], [true, false]]);
  });

  it("shows no band with no active chat", async () => {
    const others = [ITEMS[2]!, listItem("SAGA-1", 1, 120, { status: { state: "continued-outside", where: "terminal" } })];
    await renderDashboard(stubDashboard({ "/chats": pageReply(others) }));

    expect(bandNames()).toEqual([]);
  });

  it("shows a failed row under the band Active, and counts it in Active", async () => {
    const failed = listItem("SAGA-1", 1, 10, { status: { state: "failed" } });
    await renderDashboard(stubDashboard({ "/chats": pageReply([ITEMS[0]!, failed, ITEMS[2]!]) }));

    expect(bandNames()).toEqual(["Active 2 chats", "Other chats 1"]);
    expect(itemState("SAGA-1", 1)).toBe("Failed");
    expect(band(/^Other chats/).closest("li")).toBe(itemLink("SAGA-3", 1).closest("li"));
  });

  it("shows the band Active alone with only active chats", async () => {
    await renderDashboard(stubDashboard({ "/chats": pageReply(ITEMS.slice(0, 2)) }));

    expect(bandNames()).toEqual(["Active 2 chats"]);
  });

  it("says 1 chat in the hidden word of the band Active, and has no hidden word in Other chats", async () => {
    await renderDashboard(stubDashboard({ "/chats": pageReply([OPEN, ITEMS[2]!]) }));

    expect(bandNames()).toEqual(["Active 1 chat", "Other chats 1"]);
    expect(band(/^Active/).querySelector(".sr-only")?.textContent).toBe(" chat");
    expect(band(/^Other chats/).querySelector(".sr-only")).toBeNull();
  });

  it.each([
    ["the project filter", "/?project=SAGA", { project: "SAGA" }],
    ["the search", "/?q=parser", { q: "parser" }],
  ])("shows the counts of the page of %s", async (_name, path, filter) => {
    await renderDashboard(stubDashboard({ [chatsPath(filter)]: pageReply([OPEN, ITEMS[2]!], undefined, 9, 3) }), path);

    await waitFor(() => {
      expect(bandNames()).toEqual(["Active 3 chats", "Other chats 6"]);
    });
  });

  it("makes each band a heading that takes no focus, and moves Down from the last active row to the first other row", async () => {
    const user = userEvent.setup();
    await renderDashboard(stubDashboard());

    for (const heading of [band(/^Active/), band(/^Other chats/)]) {
      const row = heading.closest("li")!;
      expect([...row.querySelectorAll("[tabindex]")]).toEqual([row.querySelector("a")]);
      fireEvent.click(heading);
      expect(document.activeElement).toBe(document.body);
    }
    itemLink("SAGA-3", 2).focus();
    await user.keyboard("{ArrowDown}");

    expect(document.activeElement).toBe(itemLink("SAGA-3", 1));
  });

  it("keeps both headings in the document at the top of a long Active group and after a scroll to its end", async () => {
    const active = Array.from({ length: 19 }, (_, index) => listItem(`BETA-${String(40 - index)}`, 1, 10 + index, NEEDS_YOU));
    const others = [ITEMS[2]!, listItem("BETA-2", 1, 200), listItem("BETA-1", 1, 300)];
    await renderDashboard(stubDashboard({ "/chats": pageReply([...active, OPEN, ...others]) }), OPEN_PATH);

    expect(bandNames()).toEqual(["Active 20 chats", "Other chats 3"]);
    expect(itemLink("BETA-23", 1)).toBeNull();

    scrollableList().scrollTo(23 * 79 - 600);

    expect(bandNames()).toEqual(["Active 20 chats", "Other chats 3"]);
    expect(itemLink("BETA-38", 1)).toBeNull();
  });

  it("logs no error when a new chat comes first, under the band, above the view", async () => {
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.tagName === "LI" ? 79 + (this.querySelector("h3") === null ? 0 : BAND_HEIGHT) : 600;
    });
    const error = vi.spyOn(console, "error");
    const others = Array.from({ length: 10 }, (_, index) => listItem(`BETA-${String(20 - index)}`, 1, 100 + index));
    const stub = stubDashboard({ "/chats": pageReply([...ITEMS, ...others]) });
    await renderDashboard(stub);
    scrollableList().scrollTo(300);
    // The virtualizer measures no row in a commit until 150 ms after the last scroll.
    await act(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 200);
      });
    });

    stub.replies["/chats"] = pageReply([listItem("ACME-8", 1, 1, NEEDS_YOU), ...ITEMS, ...others]);
    await stub.send([LIST_EVENT]);

    await waitFor(() => {
      expect(itemLinks()[0]?.getAttribute("data-chat-key")).toBe("ACME-8/1");
    });
    expect(error).not.toHaveBeenCalled();
  });

  it("shows a chat that two loaded pages hold one time", async () => {
    const stub = stubDashboard({
      "/chats": pageReply(ITEMS, "c1", 4),
      "/chats?after=c1": pageReply([ITEMS[2]!, listItem("SAGA-1", 1, 600)], undefined, 4),
    });
    await renderDashboard(stub);

    await waitFor(() => {
      expect(itemLinks().map((link) => link.getAttribute("data-chat-key"))).toEqual(["ACME-7/1", "SAGA-3/2", "SAGA-3/1", "SAGA-1/1"]);
    });
  });
});

describe("a focused item that leaves the group Active", () => {
  /** ACME-7 loses its mark and goes to Other chats, after OPEN. */
  async function moveAcme(stub: DashboardStub): Promise<void> {
    const [acme, open, older] = ITEMS as [ChatListItem, ChatListItem, ChatListItem];
    stub.replies["/chats"] = pageReply([open, { ...acme, status: undefined }, older]);

    await stub.send([LIST_EVENT]);

    await waitFor(() => {
      expect(itemLinks().map((link) => link.getAttribute("data-chat-key"))).toEqual(["SAGA-3/2", "ACME-7/1", "SAGA-3/1"]);
    });
  }

  it("keeps the focus on the item after a keyboard focus, and scrolls it into view", async () => {
    stubFocusVisible(true);
    const scrollIntoView = stubScrollIntoView();
    const stub = stubDashboard();
    await renderDashboard(stub);
    const acme = itemLink("ACME-7", 1);
    acme.focus();

    await moveAcme(stub);

    expect(document.activeElement).toBe(acme);
    expect(band(/^Other chats/).closest("li")).toBe(acme.closest("li"));
    expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: "nearest" });
    expect(scrollIntoView.mock.contexts[0]).toBe(acme);
  });

  it("keeps the focus on the item after a pointer focus, and keeps the view", async () => {
    stubFocusVisible(false);
    const scrollIntoView = stubScrollIntoView();
    const stub = stubDashboard();
    await renderDashboard(stub);
    const acme = itemLink("ACME-7", 1);
    acme.focus();

    await moveAcme(stub);

    expect(document.activeElement).toBe(acme);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("keeps the view at the top when the focused first item leaves Active and a new chat comes first", async () => {
    stubFocusVisible(false);
    const [acme, open, older] = ITEMS as [ChatListItem, ChatListItem, ChatListItem];
    const others = Array.from({ length: 10 }, (_, index) => listItem(`BETA-${String(20 - index)}`, 1, 100 + index));
    const stub = stubDashboard({ "/chats": pageReply([...ITEMS, ...others]) });
    await renderDashboard(stub);
    const list = scrollableList();
    itemLink("ACME-7", 1).focus();

    stub.replies["/chats"] = pageReply([listItem("ACME-8", 1, 1, NEEDS_YOU), open, { ...acme, status: undefined }, older, ...others]);
    await stub.send([LIST_EVENT]);

    await waitFor(() => {
      expect(itemLinks()[0]?.getAttribute("data-chat-key")).toBe("ACME-8/1");
    });
    expect(list.top()).toBe(0);
  });
});

describe("the address", () => {
  it("opens a chat on a click, in place of the address entry, and keeps the focus on the item", async () => {
    const user = userEvent.setup();
    const router = await renderDashboard(stubDashboard());
    const entries = router.history.length;

    await user.click(itemLink("SAGA-3", 2));

    await waitFor(() => {
      expect(router.state.location.search).toEqual({ task: "SAGA-3", chat: "2" });
    });
    expect(router.history.length).toBe(entries);
    expect(chatHeading().textContent).toBe("SAGA-3 Build the parser");
    expect(document.activeElement).toBe(itemLink("SAGA-3", 2));
    expect(itemLinks().map((link) => link.tabIndex)).toEqual([-1, 0, -1]);
  });

  it("opens a chat with Enter on the focused item", async () => {
    const user = userEvent.setup();
    const router = await renderDashboard(stubDashboard());
    itemLink("ACME-7", 1).focus();

    await user.keyboard("{ArrowDown}");
    expect(router.state.location.search).toEqual({ task: undefined, chat: undefined });
    await user.keyboard("{Enter}");

    await waitFor(() => {
      expect(router.state.location.search).toEqual({ task: "SAGA-3", chat: "2" });
    });
  });

  it("shows the chat of the address when the screen opens", async () => {
    await renderDashboard(stubDashboard(), OPEN_PATH);

    expect(chatHeading().textContent).toBe("SAGA-3 Build the parser");
    expect(screen.queryByText("Select a chat in the list.")).toBeNull();
  });

  it("keeps the address after Open task, and shows the same chat and tab after Open task page and Back", async () => {
    stubScrollIntoView();
    const user = userEvent.setup();
    const router = await renderDashboard(stubDashboard(), OPEN_PATH);

    await user.click(screen.getByRole("link", { name: "Open task" }));
    expect(tabNames()).toEqual(["SAGA-3"]);
    expect(router.state.location.search).toEqual({ task: "SAGA-3", chat: "2" });

    await user.click(within(panel()).getByRole("link", { name: "Open task page" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Build the parser" })).toBeTruthy();
    expect(router.state.location.search).toEqual({ chat: undefined });

    await act(async () => {
      router.history.back();
    });

    await waitFor(() => {
      expect(chatHeading().textContent).toBe("SAGA-3 Build the parser");
    });
    expect(router.state.location.search).toEqual({ task: "SAGA-3", chat: "2" });
    expect(tabNames()).toEqual(["SAGA-3"]);
  });

  it.each([
    "/?task=SAGA-3",
    "/?chat=2",
    "/?task=saga-3&chat=2",
    "/?task=SAGA-3&chat=0",
    "/?task=SAGA-3&chat=two",
    "/?task=a/b-1&chat=1",
    "/?task=SAGA&chat=1",
  ])("opens no chat for %s", async (path) => {
    const router = await renderDashboard(stubDashboard(), path);

    expect(router.state.location.search).toEqual({ task: undefined, chat: undefined });
    expect(screen.getByText("Select a chat in the list.")).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 2, name: /^[A-Z0-9]+-\d+/ })).toBeNull();
  });
});

describe("the header", () => {
  it("shows the id and the title, the agent, the step, the number and the state of the item, and Open task", async () => {
    await renderDashboard(stubDashboard(), OPEN_PATH);

    const heading = chatHeading();
    expect(heading.tabIndex).toBe(-1);
    expect(heading.firstElementChild?.textContent).toBe("SAGA-3");
    expect(heading.firstElementChild?.className).toContain("wrap-anywhere");
    const line = heading.nextElementSibling!;
    expect(line.textContent).toBe("Claude · dev:review · Chat 2Needs you");
    expect(screen.getByRole("link", { name: "Open task" }).getAttribute("href")).toBe("/tasks/SAGA/SAGA-3");
    expect(screen.queryByRole("button", { name: "Close the chat" })).toBeNull();
    expect(within(screen.getByRole("main")).queryByRole("link", { name: "Chats" })).toBeNull();
  });

  it("shows the limit mark of an item that a usage limit stopped", async () => {
    await renderDashboard(stubDashboard({ "/chats": pageReply([ITEMS[0]!, LIMITED, ITEMS[2]!]) }), OPEN_PATH);

    const line = chatHeading().nextElementSibling!;
    expect(line.textContent).toBe("Claude · dev:review · Chat 2Limit until 18:20");
    expect(line.lastElementChild!.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("shows no state for an item that has none", async () => {
    await renderDashboard(stubDashboard(), "/?task=SAGA-3&chat=1");

    expect(chatHeading().nextElementSibling?.textContent).toBe("Claude · dev:research · Chat 1");
  });

  it("reads the item of an open chat that the loaded pages do not hold, and selects no item", async () => {
    const other = listItem("SAGA-9", 4, 3000, { title: "Plan the cache", step: "dev:plan", status: { state: "failed" } });
    const stub = stubDashboard({ "/chats/SAGA-9/4": successReply(other) });
    await renderDashboard(stub, "/?task=SAGA-9&chat=4");

    await waitFor(() => {
      expect(chatHeading().textContent).toBe("SAGA-9 Plan the cache");
    });
    expect(chatHeading().nextElementSibling?.textContent).toBe("Claude · dev:plan · Chat 4Failed");
    expect(itemLinks().some((link) => link.hasAttribute("aria-current"))).toBe(false);
    expect(pathsBeforeFeed(stub.paths).filter((path) => path === "/chats/SAGA-9/4")).toHaveLength(1);
  });

  it("shows the id alone while the item is read the first time", async () => {
    const stub = stubDashboard({ "/chats/SAGA-9/4": heldBack().reply });
    await renderDashboard(stub, "/?task=SAGA-9&chat=4");

    expect(chatHeading().textContent).toBe("SAGA-9");
    expect(chatHeading().nextElementSibling).toBeNull();
    expect(screen.queryByRole("link", { name: "Open task" })).toBeNull();
  });

  it.each(["chat-not-found", "task-not-found", "project-not-found"] as const)(
    "shows the id alone and This chat does not exist. after %s",
    async (code) => {
      const stub = stubDashboard({
        "/chats/SAGA-9/4": missing(code),
        "/projects/SAGA/tasks/SAGA-9/chats/4": missing(code),
      });
      await renderDashboard(stub, "/?task=SAGA-9&chat=4");

      await waitFor(() => {
        expect(chatStatusLine().textContent).toBe("This chat does not exist.");
      });
      expect(chatHeading().textContent).toBe("SAGA-9");
      expect(chatHeading().nextElementSibling).toBeNull();
      expect(screen.queryByRole("link", { name: "Open task" })).toBeNull();
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    },
  );

  it("shows the id alone when the item cannot be read, and the transcript of a record that can", async () => {
    const stub = stubDashboard({
      "/chats": pageReply([]),
      "/chats/SAGA-3/2": refusalReply(500, { kind: "store", code: "chat-unreadable", message: "broken" }),
    });
    await renderDashboard(stub, OPEN_PATH);

    await waitFor(() => {
      expect(stub.paths).toContain("/chats/SAGA-3/2");
    });
    expect(chatHeading().textContent).toBe("SAGA-3");
    expect(chatHeading().nextElementSibling).toBeNull();
    await waitFor(() => {
      expect(chatStatusLine().textContent).toBe("");
    });
  });

  it("keeps the status line of the chat in the column of the header", async () => {
    await renderDashboard(stubDashboard(), OPEN_PATH);

    expect(chatStatusLine().className).toContain("max-w-[44rem]");
  });

  describe("the context indicator", () => {
    const INDICATOR = { name: /context used$/u };

    it("shows the indicator after the state of a chat whose log has a usage_update", async () => {
      const stub = stubDashboard();
      await renderDashboard(stub, OPEN_PATH);

      stub.answer(0, { cursor: TEXT_LOG.length, entries: [...TEXT_LOG] });

      const line = chatHeading().nextElementSibling as HTMLElement;
      const indicator = await within(line).findByRole("button", { name: "9% context used" });
      expect(indicator.previousElementSibling?.textContent).toBe("Needs you");
    });

    it("shows the indicator of a chat whose item has no state", async () => {
      const stub = stubDashboard({ [chatPath(1)]: successReply(chatRecord({ chat: 1, step: "dev:research" })) });
      stub.serve(0, { cursor: TEXT_LOG.length, entries: [...TEXT_LOG] }, 1);

      await renderDashboard(stub, "/?task=SAGA-3&chat=1");

      const line = chatHeading().nextElementSibling as HTMLElement;
      expect(await within(line).findByRole("button", { name: "9% context used" })).toBeTruthy();
      expect(line.firstElementChild?.textContent).toBe("Claude · dev:research · Chat 1");
    });

    it("shows no indicator before the first usage_update", async () => {
      const stub = stubDashboard();
      await renderDashboard(stub, OPEN_PATH);

      stub.answer(0, { cursor: 2, entries: chatEntries([userMessage("Build."), turnEnd()]) });

      await waitFor(() => {
        expect(screen.getByRole("log")).toBeTruthy();
        expect(chatStatusLine().textContent).toBe("");
      });
      expect(screen.queryByRole("button", INDICATOR)).toBeNull();
      expect(chatHeading().nextElementSibling?.textContent).toBe("Claude · dev:review · Chat 2Needs you");
    });

    it("moves the focus to the heading when a focused indicator goes away on a reset", async () => {
      const stub = stubDashboard();
      await renderDashboard(stub, OPEN_PATH);
      stub.answer(0, { cursor: TEXT_LOG.length, entries: [...TEXT_LOG] });
      const indicator = await screen.findByRole("button", { name: "9% context used" });
      act(() => {
        indicator.focus();
      });
      await waitFor(() => {
        expect(stub.readsOf(eventsPath(TEXT_LOG.length))).toBe(1);
      });
      stub.replies[chatPath()] = successReply(chatRecord({ step: "dev:review", seq: 1 }));

      stub.answer(TEXT_LOG.length, { reset: true, cursor: 0 });

      await waitFor(() => {
        expect(screen.queryByRole("button", INDICATOR)).toBeNull();
      });
      expect(document.activeElement).toBe(chatHeading());
    });
  });
});

describe("the empty texts", () => {
  it("says that there are no chats, and shows no text on the chat side", async () => {
    await renderDashboard(stubDashboard({ "/chats": pageReply([]) }));

    const empty = screen.getByText("No chats yet. Press New chat to start one. A chat also shows here when an agent starts a step of a task.");
    expect(empty.hasAttribute("tabindex")).toBe(false);
    expect(screen.queryByRole("list", { name: "Chats" })).toBeNull();
    expect(screen.queryByText("Select a chat in the list.")).toBeNull();
  });

  it("asks to select a chat while no chat is open", async () => {
    await renderDashboard(stubDashboard());

    expect(screen.getByText("Select a chat in the list.")).toBeTruthy();
  });

  it("keeps no room for the notice stack below the text that asks to select a chat", async () => {
    await renderDashboard(stubDashboard());

    expect(noticeRoom(screen.getByText("Select a chat in the list.").parentElement!)).toEqual([]);
  });
});

function olderStatus(): HTMLElement {
  return within(chatList().parentElement!).getAllByRole("status").at(-1)!;
}

/** The first read of the feed reads the list again, and the list asks for the older page again. */
async function olderPageAskedAgain(stub: DashboardStub): Promise<void> {
  await waitFor(() => {
    expect(stub.paths.filter((path) => path === "/chats?after=c1")).toHaveLength(2);
  });
}

describe("older chats", () => {
  it("loads the next page when the end of the list is in view, and says that it loads", async () => {
    const older = heldBack();
    const stub = stubDashboard({ "/chats": pageReply(ITEMS, "c1", 4), "/chats?after=c1": older.reply });
    await renderDashboard(stub);

    await waitFor(() => {
      expect(olderStatus().textContent).toBe("Loading older chats");
    });
    expect(olderStatus().closest("li")).toBeNull();

    older.answer(pageReply([listItem("SAGA-1", 1, 600)], undefined, 4));

    await waitFor(() => {
      expect(itemLinks()).toHaveLength(4);
    });
    expect(olderStatus().textContent).toBe("");
    expect(pathsBeforeFeed(stub.paths).filter((path) => path.startsWith("/chats?after="))).toEqual(["/chats?after=c1"]);
  });

  it("loads the next page when the list scrolls near its end", async () => {
    const stub = stubDashboard({ "/chats": pageReply(LONG, "c1", 21), "/chats?after=c1": heldBack().reply });
    await renderDashboard(stub);
    const list = scrollableList();
    expect(stub.paths).not.toContain("/chats?after=c1");

    // 20 items of 79px end 1580px down; the part in view is 600px tall.
    list.scrollTo(1580 - 600 - 600);

    await waitFor(() => {
      expect(stub.paths).toContain("/chats?after=c1");
    });
  });

  it("loads the next page on Down on the last item, and keeps the focus on it", async () => {
    const user = userEvent.setup();
    const stub = stubDashboard({ "/chats": pageReply(LONG, "c1", 21), "/chats?after=c1": heldBack().reply });
    await renderDashboard(stub);
    itemLinks()[0]!.focus();

    await user.keyboard("{End}");
    expect(stub.paths).not.toContain("/chats?after=c1");
    await user.keyboard("{ArrowDown}");

    await waitFor(() => {
      expect(stub.paths).toContain("/chats?after=c1");
    });
    expect(document.activeElement).toBe(itemLink("BETA-21", 1));
  });

  it("says that older chats cannot be loaded, loads them again with Try again, and moves the focus to the last item", async () => {
    const user = userEvent.setup();
    const stub = stubDashboard({
      "/chats": pageReply(ITEMS, "c1", 4),
      "/chats?after=c1": refusalReply(500, { kind: "store", code: "chat-unreadable", message: "broken" }),
    });
    await renderDashboard(stub);
    await olderPageAskedAgain(stub);
    const retry = await screen.findByRole("button", { name: "Try again" });
    expect(olderStatus().textContent).toBe("Older chats cannot be loaded.");
    expect(retry.parentElement).toBe(olderStatus().parentElement);
    expect(retry.classList).toContain("shrink-0");
    expect(pathsBeforeFeed(stub.paths).filter((path) => path === "/chats?after=c1")).toHaveLength(1);

    const older = heldBack();
    stub.replies["/chats?after=c1"] = older.reply;
    await user.click(retry);

    expect(olderStatus().textContent).toBe("Loading older chats");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(document.activeElement).toBe(itemLink("SAGA-3", 1));

    older.answer(pageReply([listItem("SAGA-1", 1, 600)], undefined, 4));
    await waitFor(() => {
      expect(itemLinks()).toHaveLength(4);
    });
  });

  it("loads no older page in place of a live refresh that reads, so the refresh shows", async () => {
    const stub = stubDashboard({
      "/chats": pageReply(ITEMS, "c1", 4),
      "/chats?after=c1": refusalReply(500, { kind: "store", code: "chat-unreadable", message: "broken" }),
    });
    await renderDashboard(stub);
    await olderPageAskedAgain(stub);
    await screen.findByRole("button", { name: "Try again" });
    const olderReads = countReads(stub, "/chats?after=c1");
    const refresh = heldBack();
    stub.replies["/chats"] = refresh.reply;

    await stub.send([LIST_EVENT]);

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    });
    expect(olderReads()).toBe(0);

    const [acme, ...rest] = ITEMS as [ChatListItem, ...ChatListItem[]];
    await act(async () => {
      refresh.answer(pageReply([{ ...acme, status: { state: "failed" } }, ...rest], "c1", 4));
    });

    await waitFor(() => {
      expect(itemState("ACME-7", 1)).toBe("Failed");
    });
  });

  it("asks again for the older page that a live refresh cancels, once the refresh ends with the same pages", async () => {
    const stub = stubDashboard({ "/chats": pageReply(ITEMS, "c1", 4), "/chats?after=c1": heldBack().reply });
    await renderDashboard(stub);
    await waitFor(() => {
      expect(olderStatus().textContent).toBe("Loading older chats");
    });
    const refresh = heldBack();
    const older = heldBack();
    stub.replies["/chats"] = refresh.reply;
    stub.replies["/chats?after=c1"] = older.reply;

    await stub.send([LIST_EVENT]);
    await waitFor(() => {
      expect(olderStatus().textContent).toBe("");
    });
    await act(async () => {
      refresh.answer(pageReply(ITEMS, "c1", 4));
    });

    await waitFor(() => {
      expect(stub.paths.filter((path) => path === "/chats?after=c1")).toHaveLength(2);
    });
    older.answer(pageReply([listItem("SAGA-1", 1, 600)], undefined, 4));
    await waitFor(() => {
      expect(itemLinks()).toHaveLength(4);
    });
  });

  it("moves the focus from Try again to the last item when a live refresh ends the failure", async () => {
    const stub = stubDashboard({
      "/chats": pageReply(ITEMS, "c1", 4),
      "/chats?after=c1": refusalReply(500, { kind: "store", code: "chat-unreadable", message: "broken" }),
    });
    await renderDashboard(stub);
    const retry = await screen.findByRole("button", { name: "Try again" });
    retry.focus();
    stub.replies["/chats"] = pageReply(ITEMS);

    await stub.send([LIST_EVENT]);

    await waitFor(() => {
      expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    });
    expect(document.activeElement).toBe(itemLink("SAGA-3", 1));
  });
});

describe("the search and the project in the address", () => {
  it("reads the search and the project of the address at load, and lists their chats", async () => {
    const stub = stubDashboard();
    await renderDashboard(stub, "/?project=SAGA&q=parser");

    expect(searchField().value).toBe("parser");
    expect(projectFilter().textContent).toContain("Saga");
    expect(screen.getByRole("button", { name: "Project: Saga SAGA" })).toBe(projectFilter());
    expect(listReads(stub.paths)).toEqual(["/chats?project=SAGA&q=parser"]);
    expect(itemLinks().map((link) => link.getAttribute("data-chat-key"))).toEqual(["SAGA-3/2", "SAGA-3/1"]);
  });

  it.each([
    ["/?project=ZETA", "ZETA"],
    ["/?project=saga", undefined],
  ])("lists the chats of all projects for %s, with All projects in the filter", async (path, project) => {
    const stub = stubDashboard();
    const router = await renderDashboard(stub, path);

    expect(screen.getByRole("button", { name: "Project: All projects" })).toBe(projectFilter());
    expect(listReads(stub.paths)).toEqual(["/chats"]);
    expect(itemLinks()).toHaveLength(3);
    expect(router.state.location.search).toEqual({ project });
  });

  it("shows a search of spaces in the field, and lists the chats of all projects", async () => {
    const stub = stubDashboard();
    await renderDashboard(stub, "/?q=%20%20");

    expect(searchField().value).toBe("  ");
    expect(listReads(stub.paths)).toEqual(["/chats"]);
  });

  it("keeps the search and the project when an item opens its chat", async () => {
    const user = userEvent.setup();
    const router = await renderDashboard(stubDashboard(), "/?project=SAGA&q=parser");

    await user.click(itemLink("SAGA-3", 2));

    await waitFor(() => {
      expect(router.state.location.search).toEqual({ project: "SAGA", q: "parser", task: "SAGA-3", chat: "2" });
    });
  });

  it("keeps the search and the project when Chats closes the chat", async () => {
    stubWindowWidth(1000);
    const user = userEvent.setup();
    const router = await renderDashboard(stubDashboard(), "/?project=SAGA&q=parser&task=SAGA-3&chat=2");

    await user.click(backLink());

    await waitFor(() => {
      expect(router.state.location.search).toEqual({ project: "SAGA", q: "parser" });
    });
    expect(searchField().value).toBe("parser");
  });

  it("lists the chats of all projects when the project of the filter is deleted, and announces the count", async () => {
    const stub = stubDashboard();
    await renderDashboard(stub, "/?project=ACME");
    stub.replies["/projects"] = successReply(PROJECTS.filter((project) => project.tag !== "ACME"));
    stub.replies["/chats"] = pageReply(ITEMS.filter((item) => item.tag !== "ACME"));

    await stub.send([{ kind: "project", tag: "ACME", change: "deleted" }]);

    await waitFor(() => {
      expect(itemLinks()).toHaveLength(2);
    });
    expect(screen.getByRole("button", { name: "Project: All projects" })).toBe(projectFilter());
    await waitFor(() => {
      expect(spoken()).toEqual(["2 chats"]);
    });
  });
});

describe("the record of the address for the back link of a task page", () => {
  beforeEach(() => {
    useUiStore.setState({ lastDashboard: null });
  });

  it("holds the address of the screen at mount", async () => {
    await renderDashboard(stubDashboard(), "/?project=SAGA&q=parser&task=SAGA-3&chat=2");

    expect(useUiStore.getState().lastDashboard)
      .toStrictEqual({ project: "SAGA", q: "parser", task: "SAGA-3", chat: "2" });
  });

  it("follows the address when an item opens another chat", async () => {
    const user = userEvent.setup();
    await renderDashboard(stubDashboard(), "/?project=SAGA&q=parser&task=SAGA-3&chat=2");

    await user.click(itemLink("SAGA-3", 1));

    await waitFor(() => {
      expect(useUiStore.getState().lastDashboard)
        .toStrictEqual({ project: "SAGA", q: "parser", task: "SAGA-3", chat: "1" });
    });
  });

  it("holds no key at mount on the address with no search", async () => {
    await renderDashboard(stubDashboard(), "/");

    expect(useUiStore.getState().lastDashboard).toStrictEqual({});
  });

  it("holds the open chat of a project", async () => {
    await renderDashboard(stubDashboard(), "/?tag=SAGA&chat=2");

    expect(useUiStore.getState().lastDashboard).toStrictEqual({ tag: "SAGA", chat: "2" });
  });

  it("holds the New chat view", async () => {
    await renderDashboard(stubDashboard(), "/?project=SAGA&new=1");

    expect(useUiStore.getState().lastDashboard).toStrictEqual({ project: "SAGA", new: "1" });
  });
});

describe("the search", () => {
  it("names the field, and stands with the project filter between the hidden heading and the list", async () => {
    await renderDashboard(stubDashboard());

    const field = searchField();
    const heading = screen.getByRole("heading", { level: 2, name: "Chats" });
    expect(field.getAttribute("placeholder")).toBe("Search");
    expect(field.closest(".w-full")).not.toBeNull();
    expect(heading.compareDocumentPosition(field) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(field.compareDocumentPosition(projectFilter()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(projectFilter().compareDocumentPosition(chatList()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("writes the text to the address after a short wait, in place of the address entry, and lists the chats that match", async () => {
    const user = userEvent.setup();
    const stub = stubDashboard();
    const router = await renderDashboard(stub);
    const entries = router.history.length;

    await user.type(searchField(), "parser");
    expect(router.state.location.search.q).toBeUndefined();

    await waitFor(() => {
      expect(router.state.location.search.q).toBe("parser");
    });
    expect(router.history.length).toBe(entries);
    await waitFor(() => {
      expect(itemLinks().map((link) => link.getAttribute("data-chat-key"))).toEqual(["SAGA-3/2", "SAGA-3/1"]);
    });
    expect(stub.paths).toContain("/chats?q=parser");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("writes the text at once on Enter", async () => {
    const user = userEvent.setup();
    const router = await renderDashboard(stubDashboard());

    await user.type(searchField(), "ship{Enter}");

    expect(router.state.location.search.q).toBe("ship");
  });

  it("clears the search with Escape, and with the clear button, which keeps the focus in the field", async () => {
    const user = userEvent.setup();
    const router = await renderDashboard(stubDashboard(), "/?q=parser");
    searchField().focus();

    await user.keyboard("{Escape}");

    expect(searchField().value).toBe("");
    await waitFor(() => {
      expect(router.state.location.search.q).toBeUndefined();
    });

    await user.type(searchField(), "ship{Enter}");
    await user.click(screen.getByRole("button", { name: "Clear the search" }));

    expect(searchField().value).toBe("");
    expect(document.activeElement).toBe(searchField());
    await waitFor(() => {
      expect(router.state.location.search.q).toBeUndefined();
    });
  });

  it("keeps the items of the last result, with no busy mark, until the new result comes", async () => {
    const user = userEvent.setup();
    const read = heldBack();
    const stub = stubDashboard({ [chatsPath({ q: "ship" })]: read.reply });
    await renderDashboard(stub);

    await user.type(searchField(), "ship{Enter}");
    await waitFor(() => {
      expect(stub.paths).toContain("/chats?q=ship");
    });

    expect(itemLinks()).toHaveLength(3);
    expect(searchField().parentElement!.querySelector(".animate-spin")).toBeNull();

    read.answer(pageReply([ITEMS[0]!]));
    await waitFor(() => {
      expect(itemLinks()).toHaveLength(1);
    });
  });

  it("marks the words of the search in the id, the title and the step, and keeps the name of the item", async () => {
    await renderDashboard(stubDashboard(), "/?q=acme%20release%20test");

    const item = itemLink("ACME-7", 1);
    expect([...item.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual(["ACME", "release", "test"]);
    expect(item.querySelector("mark")?.className).toContain("bg-match");
    expect(item.getAttribute("aria-label")).toBe("ACME-7 Ship the release, dev:test, Agent works, 22 October 2026 11:58");
  });

  it("marks nothing with no search", async () => {
    await renderDashboard(stubDashboard());

    expect(chatList().querySelectorAll("mark")).toHaveLength(0);
  });

  it("focuses and selects the text of the field on Cmd+F", async () => {
    const router = await renderDashboard(stubDashboard(), "/?q=ship");
    render(<FindShortcut router={router} />);

    act(() => {
      expect(fireEvent.keyDown(window, { key: "f", code: "KeyF", metaKey: true })).toBe(false);
    });

    expect(document.activeElement).toBe(searchField());
    expect([searchField().selectionStart, searchField().selectionEnd]).toEqual([0, 4]);
  });

  it("leaves Cmd+F to the browser in the narrow window with an open chat", async () => {
    stubWindowWidth(1000);
    const router = await renderDashboard(stubDashboard(), OPEN_PATH);
    render(<FindShortcut router={router} />);

    expect(fireEvent.keyDown(window, { key: "f", code: "KeyF", metaKey: true })).toBe(true);
  });
});

describe("the project filter", () => {
  it("lists All projects, a separator and the projects in order, and checks the project of the address", async () => {
    const user = userEvent.setup();
    await renderDashboard(stubDashboard(), "/?project=SAGA");

    await user.click(projectFilter());

    const menu = await screen.findByRole("menu");
    const items = within(menu).getAllByRole("menuitemradio");
    expect(items.map((item) => item.textContent)).toEqual(["All projects", "Acme ACME", "Saga SAGA", "DUNE"]);
    expect(items.map((item) => item.getAttribute("aria-checked"))).toEqual(["false", "false", "true", "false"]);
    expect(items[0]?.nextElementSibling?.getAttribute("role")).toBe("separator");
  });

  it("checks All projects for a tag that no project has", async () => {
    const user = userEvent.setup();
    await renderDashboard(stubDashboard(), "/?project=ZETA");

    await user.click(projectFilter());

    const menu = await screen.findByRole("menu");
    expect(within(menu).getByRole("menuitemradio", { name: "All projects" }).getAttribute("aria-checked")).toBe("true");
  });

  it("shows the chats of the chosen project, in place of the address entry, and keeps the open chat and the search", async () => {
    const user = userEvent.setup();
    const router = await renderDashboard(stubDashboard(), "/?q=e&task=SAGA-3&chat=2");
    const entries = router.history.length;

    await user.click(projectFilter());
    await user.click(within(await screen.findByRole("menu")).getByRole("menuitemradio", { name: "Acme ACME" }));

    await waitFor(() => {
      expect(itemLinks().map((link) => link.getAttribute("data-chat-key"))).toEqual(["ACME-7/1"]);
    });
    expect(router.state.location.search).toEqual({ project: "ACME", q: "e", task: "SAGA-3", chat: "2" });
    expect(router.history.length).toBe(entries);
    expect(screen.getByRole("button", { name: "Project: Acme ACME" })).toBe(projectFilter());
    expect(chatHeading().textContent).toBe("SAGA-3 Build the parser");
    expect(itemLinks().some((link) => link.hasAttribute("aria-current"))).toBe(false);
  });

  it("names a project with no name by its tag, and shows all chats again with All projects", async () => {
    const user = userEvent.setup();
    const router = await renderDashboard(stubDashboard(), "/?project=DUNE");
    expect(screen.getByRole("button", { name: "Project: DUNE" })).toBe(projectFilter());

    await user.click(projectFilter());
    await user.click(within(await screen.findByRole("menu")).getByRole("menuitemradio", { name: "All projects" }));

    await waitFor(() => {
      expect(itemLinks()).toHaveLength(3);
    });
    expect(router.state.location.search).toEqual({});
  });

  it("moves the focus to the heading of the chat when a resize removes the list while the menu is open", async () => {
    const width = stubWindowWidth(1680);
    const user = userEvent.setup();
    await renderDashboard(stubDashboard(), OPEN_PATH);
    await user.click(projectFilter());
    await screen.findByRole("menu");

    act(() => {
      width.set(1000);
    });

    await waitFor(() => {
      expect(document.activeElement).toBe(chatHeading());
    });
  });
});

describe("the empty texts of a filter", () => {
  it.each([
    ["/?q=zzz", 'No chats match "zzz".'],
    ["/?project=DUNE&q=zzz", 'No chats match "zzz".'],
    ["/?project=DUNE", "This project has no chats."],
  ])("says for %s: %s", async (path, text) => {
    await renderDashboard(stubDashboard(), path);

    expect(screen.getByText(text).hasAttribute("tabindex")).toBe(false);
    expect(screen.getByText(text).classList).toContain("wrap-anywhere");
    expect(screen.queryByRole("list", { name: "Chats" })).toBeNull();
    expect(screen.queryByText("Select a chat in the list.")).toBeNull();
  });
});

describe("a failed result", () => {
  async function failSearch(stub = stubDashboard({ [chatsPath({ q: "ship" })]: BROKEN })) {
    const user = userEvent.setup();
    const router = await renderDashboard(stub);
    await user.type(searchField(), "ship{Enter}");
    const line = await screen.findByText(FAILURE, LINE);
    return { user, router, stub, line };
  }

  it("shows the line with Try again under the controls, keeps the last result, and announces the failure", async () => {
    const { line } = await failSearch();

    expect(projectFilter().compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line.compareDocumentPosition(chatList()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(line.parentElement?.querySelector("button")?.textContent).toBe("Try again");
    expect(itemLinks()).toHaveLength(3);
    expect(screen.queryByRole("alert")).toBeNull();
    await waitFor(() => {
      expect(spoken()).toEqual([FAILURE]);
    });
  });

  it("ties the line to the search field when the search changed", async () => {
    const { line } = await failSearch();

    expect(line.id).not.toBe("");
    expect(searchField().getAttribute("aria-describedby")).toBe(line.id);
    expect(projectFilter().hasAttribute("aria-describedby")).toBe(false);
  });

  it("ties the line to the project filter when the project changed", async () => {
    const user = userEvent.setup();
    await renderDashboard(stubDashboard({ [chatsPath({ project: "ACME" })]: BROKEN }));

    await user.click(projectFilter());
    await user.click(within(await screen.findByRole("menu")).getByRole("menuitemradio", { name: "Acme ACME" }));

    const line = await screen.findByText(FAILURE, LINE);
    expect(projectFilter().getAttribute("aria-describedby")).toBe(line.id);
    expect(searchField().hasAttribute("aria-describedby")).toBe(false);
  });

  it("announces a failed read of Try again, and no failed read that a feed event starts", async () => {
    const { router, stub, user } = await failSearch();
    const { queryClient } = router.options.context;
    const errors = () => queryClient.getQueryState(daemonKeys.chatList({ q: "ship" }))?.errorUpdateCount;
    await waitFor(() => {
      expect(spoken()).toEqual([FAILURE]);
    });

    await stub.send([LIST_EVENT]);
    await waitFor(() => {
      expect(errors()).toBe(2);
    });
    await frame();
    expect(spoken()).toEqual([FAILURE]);

    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(errors()).toBe(3);
    });
    await waitFor(() => {
      expect(spoken()).toEqual([FAILURE, FAILURE]);
    });
  });

  it("announces no failed read that a feed event starts after a Try again of an earlier request of the same search", async () => {
    const { router, stub, user } = await failSearch();
    const { queryClient } = router.options.context;
    const errors = () => queryClient.getQueryState(daemonKeys.chatList({ q: "ship" }))?.errorUpdateCount;
    await waitFor(() => {
      expect(spoken()).toEqual([FAILURE]);
    });
    await user.click(screen.getByRole("button", { name: "Try again" }));
    await waitFor(() => {
      expect(spoken()).toEqual([FAILURE, FAILURE]);
    });
    await user.click(screen.getByRole("button", { name: "Clear the search" }));
    await waitFor(() => {
      expect(screen.queryByText(FAILURE, LINE)).toBeNull();
    });

    await user.type(searchField(), "ship{Enter}");
    await waitFor(() => {
      expect(spoken()).toEqual([FAILURE, FAILURE, FAILURE]);
    });
    await stub.send([LIST_EVENT]);
    await waitFor(() => {
      expect(errors()).toBe(4);
    });
    await frame();

    expect(spoken()).toEqual([FAILURE, FAILURE, FAILURE]);
  });

  it("keeps the line while Try again reads, and moves the focus to the search field when the result comes", async () => {
    const { stub, user } = await failSearch();
    const read = heldBack();
    stub.replies[chatsPath({ q: "ship" })] = read.reply;
    const retry = screen.getByRole("button", { name: "Try again" });

    await user.click(retry);
    await waitFor(() => {
      expect(stub.paths.filter((path) => path === "/chats?q=ship")).toHaveLength(2);
    });
    expect(screen.getByText(FAILURE, LINE)).toBeTruthy();
    expect(document.activeElement).toBe(retry);

    read.answer(pageReply([ITEMS[0]!]));

    await waitFor(() => {
      expect(itemLinks()).toHaveLength(1);
    });
    expect(screen.queryByText(FAILURE, LINE)).toBeNull();
    expect(document.activeElement).toBe(searchField());
  });

  it("removes the line when the search goes back to the result on the screen, and announces nothing for it", async () => {
    const { user } = await failSearch();
    await waitFor(() => {
      expect(spoken()).toEqual([FAILURE]);
    });

    await user.click(screen.getByRole("button", { name: "Clear the search" }));

    await waitFor(() => {
      expect(screen.queryByText(FAILURE, LINE)).toBeNull();
    });
    expect(searchField().hasAttribute("aria-describedby")).toBe(false);
    await frame();
    expect(spoken()).toEqual([FAILURE]);
  });
});

describe("a new search or filter result", () => {
  it("starts the list at its top, also when the list was scrolled down with the pointer over it", async () => {
    const stub = stubDashboard({
      "/chats": pageReply(LONG, "c1", 21),
      "/chats?after=c1": heldBack().reply,
      [chatsPath({ q: "beta-3" })]: pageReply(LONG.slice(1, 11)),
    });
    const router = await renderDashboard(stub);
    const before = chatList().parentElement!;
    scrollableList().scrollTo(500);
    fireEvent.pointerEnter(before);

    await navigateSearch(router, { q: "beta-3" });

    await waitFor(() => {
      expect(itemLinks()).toHaveLength(10);
    });
    expect(chatList().parentElement).not.toBe(before);
    expect(chatList().parentElement!.scrollTop).toBe(0);
  });

  it("keeps the scroll position on a live refresh", async () => {
    const stub = stubDashboard({ "/chats": pageReply(LONG, "c1", 21), "/chats?after=c1": heldBack().reply });
    await renderDashboard(stub);
    const region = chatList().parentElement!;
    scrollableList().scrollTo(500);
    const [first, ...rest] = LONG as [ChatListItem, ...ChatListItem[]];
    stub.replies["/chats"] = pageReply([{ ...first, status: { state: "failed" } }, ...rest], "c1", 21);

    await stub.send([LIST_EVENT]);

    await waitFor(() => {
      expect(itemState("BETA-40", 1)).toBe("Failed");
    });
    expect(chatList().parentElement).toBe(region);
    expect(region.scrollTop).toBe(500);
  });

  it("moves the focus from an item to the item of the open chat in the new result, once", async () => {
    const router = await renderDashboard(stubDashboard(), OPEN_PATH);
    itemLink("SAGA-3", 1).focus();
    const focused = recordFocus();

    await navigateSearch(router, { q: "saga" });

    await waitFor(() => {
      expect(itemLinks()).toHaveLength(2);
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(itemLink("SAGA-3", 2));
    });
    expect(focused).toEqual([itemLink("SAGA-3", 2)]);
  });

  it("moves the focus from an item to the first item of the new result with no open chat", async () => {
    const router = await renderDashboard(stubDashboard());
    itemLink("ACME-7", 1).focus();

    await navigateSearch(router, { project: "SAGA" });

    await waitFor(() => {
      expect(document.activeElement).toBe(itemLink("SAGA-3", 2));
    });
  });

  it("moves the focus from an item that a window in the background left focused", async () => {
    const router = await renderDashboard(stubDashboard());
    itemLink("ACME-7", 1).focus();
    fireEvent.blur(itemLink("ACME-7", 1));

    await navigateSearch(router, { project: "SAGA" });

    await waitFor(() => {
      expect(document.activeElement).toBe(itemLink("SAGA-3", 2));
    });
  });

  it("takes no focus when the focus is outside the list", async () => {
    const user = userEvent.setup();
    await renderDashboard(stubDashboard());
    await user.click(itemLink("ACME-7", 1));
    await user.click(searchField());

    await user.type(searchField(), "saga{Enter}");

    await waitFor(() => {
      expect(itemLinks()).toHaveLength(2);
    });
    expect(document.activeElement).toBe(searchField());
  });

  it("moves the focus from Try again of the older chats to the item of the new result, once", async () => {
    const stub = stubDashboard({ "/chats": pageReply(ITEMS, "c1", 4), "/chats?after=c1": BROKEN });
    const router = await renderDashboard(stub);
    (await screen.findByRole("button", { name: "Try again" })).focus();
    const focused = recordFocus();

    await navigateSearch(router, { q: "parser" });

    await waitFor(() => {
      expect(document.activeElement).toBe(itemLink("SAGA-3", 2));
    });
    expect(focused).toEqual([itemLink("SAGA-3", 2)]);
  });

  it.each(["an item", "Try again of the older chats"])(
    "moves the focus from %s to the search field when the new result is empty, once",
    async (from) => {
      const stub = stubDashboard({ "/chats": pageReply(ITEMS, "c1", 4), "/chats?after=c1": BROKEN });
      const router = await renderDashboard(stub);
      const retry = await screen.findByRole("button", { name: "Try again" });
      (from === "an item" ? itemLink("ACME-7", 1) : retry).focus();
      const focused = recordFocus();

      await navigateSearch(router, { q: "zzz" });

      await waitFor(() => {
        expect(document.activeElement).toBe(searchField());
      });
      expect(focused).toEqual([searchField()]);
    },
  );

  it("announces the count of a new result, and no change of state in it", async () => {
    const user = userEvent.setup();
    const [acme] = ITEMS as [ChatListItem];
    const stub = stubDashboard({ [chatsPath({ project: "ACME" })]: pageReply([{ ...acme, status: { state: "needs-you" } }]) });
    await renderDashboard(stub);
    expect(spoken()).toEqual([]);

    await user.click(projectFilter());
    await user.click(within(await screen.findByRole("menu")).getByRole("menuitemradio", { name: "Acme ACME" }));
    await waitFor(() => {
      expect(spoken()).toEqual(["1 chat"]);
    });

    await user.click(projectFilter());
    await user.click(within(await screen.findByRole("menu")).getByRole("menuitemradio", { name: "DUNE" }));
    await waitFor(() => {
      expect(spoken()).toEqual(["1 chat", "No chats"]);
    });

    await user.click(projectFilter());
    await user.click(within(await screen.findByRole("menu")).getByRole("menuitemradio", { name: "All projects" }));
    await waitFor(() => {
      expect(spoken()).toEqual(["1 chat", "No chats", "3 chats"]);
    });
  });

  it("announces a chat that now needs you after a live refresh of the same filter", async () => {
    const stub = stubDashboard();
    await renderDashboard(stub, "/?project=ACME");
    const [acme] = ITEMS as [ChatListItem];
    stub.replies[chatsPath({ project: "ACME" })] = pageReply([{ ...acme, status: { state: "needs-you" } }]);

    await stub.send([LIST_EVENT]);

    await waitFor(() => {
      expect(spoken()).toEqual(["ACME-7 needs you"]);
    });
  });
});

describe("the chat", () => {
  it("keeps no room for the notice stack below the open chat", async () => {
    await renderDashboard(stubDashboard(), OPEN_PATH);

    expect(noticeRoom(screen.getByRole("region", { name: /^SAGA-/ }))).toEqual([]);
  });

  it("sends a message from the composer of the open chat", async () => {
    const user = userEvent.setup();
    const stub = stubDashboard({ [`POST ${chatPath()}/messages`]: successReply(chatRecord({ step: "dev:review" })) });
    await renderDashboard(stub, OPEN_PATH);
    stub.answer(0, { cursor: TEXT_LOG.length, entries: [...TEXT_LOG] });

    await user.type(await screen.findByRole("textbox", { name: "Message input" }), "Split the lexer.{Enter}");

    await waitFor(() => {
      expect(stub.requests.filter(({ method }) => method === "POST")).toEqual([
        { method: "POST", path: `${chatPath()}/messages`, body: { text: "Split the lexer.", client: CHAT_CLIENT } },
      ]);
    });
  });

  it("shows the mode of the open chat in its composer, and posts a pick", async () => {
    const user = userEvent.setup();
    const stub = stubDashboard({ [`POST ${chatPath()}/options`]: successReply(chatRecord({ seq: 2 })) });
    await renderDashboard(stub, OPEN_PATH);
    stub.answer(0, { cursor: 1, entries: chatEntries([optionsUpdate(modeOption("acceptEdits"))]) });

    await user.click(await screen.findByRole("button", { name: "Accept edits mode" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Auto" }));

    await waitFor(() => {
      expect(stub.requests.filter(({ method }) => method === "POST")).toEqual([
        { method: "POST", path: `${chatPath()}/options`, body: { configId: "mode", value: "auto", client: CHAT_CLIENT } },
      ]);
    });
  });
});
