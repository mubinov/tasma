import type {
  AnyChatListItem,
  Chat,
  ChatListItem,
  ChatStatus,
  FeedEvent,
  ProjectChatListItem,
  TaskEntry,
  TransportReply,
} from "@tasma/protocol";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { CHAT_CLIENT, taskWriteOptions } from "../../src/api/mutations";
import { daemonKeys } from "../../src/api/queries";
import { BAND_HEIGHT, BANDED_ROW_CLASS, ROW_CLASS } from "../../src/components/chat-list-item";
import { ICON_BUTTON_CLASS, SCROLL_TO_TOP_CLASS } from "../../src/components/control-classes";
import { FindShortcut } from "../../src/components/find-shortcut";
import { STEP_ACTION_SELECTOR } from "../../src/lib/step-action";
import { useChatDraftStore } from "../../src/store/chat-drafts";
import { useNoticeStore } from "../../src/store/notices";
import { useUiStore } from "../../src/store/ui";
import { chatPath, chatRecord, eventsPath, projectChatPath, projectChatRecord, projectEventsPath } from "../chat-daemon";
import { chatEntries, modeOption, optionsUpdate, TEXT_LOG, turnEnd, userMessage } from "../chat-fixtures";
import {
  chatHeading,
  chatList,
  chatsPath,
  ITEMS,
  itemLink,
  itemLinks,
  listItem,
  menuItemNames,
  minutesAgo,
  newChatButton,
  NOW,
  OPEN,
  pageReply,
  projectItem,
  PROJECTS,
  renderDashboard,
  START_LOG,
  START_POST,
  START_RECORD,
  startDaemon,
  stubDashboard,
  stubLayout,
  type DashboardStub,
} from "../dashboard-fixtures";
import {
  countReads,
  FULL_SKIPPED,
  heldBack,
  pathsBeforeFeed,
  refusalReply,
  startOf,
  stubAnimations,
  stubFocusVisible,
  stubScrollIntoView,
  stubThreadDom,
  successReply,
} from "../helpers";
import { stubWindowWidth } from "../setup/match-media";
import { frame } from "../setup/notice-store";
import { READY } from "../start-agents-fixtures";
import { CHATS_PATH } from "../task-chats-daemon";
import { DOCS_WORKFLOW, frontmatter, LISTING_PATH, listing, TASK_PATH, task } from "../task-screen-fixtures";
import { spoken } from "../update-fixtures";

type Router = Awaited<ReturnType<typeof renderDashboard>>;

const OPEN_PATH = "/?task=SAGA-3&chat=2";

/** OPEN, stopped by a usage limit that ends at 18:20 of the day of NOW. */
const LIMITED = { ...OPEN, status: { state: "failed", limit: { resetsAt: "2026-10-22T18:20:00.000Z" } } } satisfies ChatListItem;

/** The reads of the list of the load, without the read of the agent state of the sidebar. */
function listReads(paths: readonly string[]): string[] {
  return pathsBeforeFeed(paths).filter((path) => path === "/chats" || path.startsWith("/chats?"));
}

/** The link of the open chat back to the list, which has the name of the sidebar link. */
function backLink(): HTMLElement {
  return within(screen.getByRole("main")).getByRole("link", { name: "Chats" });
}

const LIST_EVENT: FeedEvent = { kind: "chat", tag: "ACME", task: "ACME-7", chat: 1, step: "dev:test", state: "needs-you" };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.stubEnv("TZ", "UTC");
  stubThreadDom();
  stubLayout();
  document.title = "tasma";
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function missing(code: "chat-not-found" | "task-not-found" | "project-not-found") {
  return refusalReply(404, { kind: "store", code, message: "gone" });
}

function itemState(task: string, chat: number): string | null {
  const line = itemLink(task, chat).lastElementChild!;
  return line.children.length > 1 ? line.lastElementChild!.textContent : null;
}

/** The status line of the open chat, under the header. */
function chatStatusLine(): HTMLElement {
  return screen.getByRole("region", { name: /^SAGA-|^ACME-/ }).querySelector<HTMLElement>(':scope > [role="status"]')!;
}

function noticeRoom(element: HTMLElement): string[] {
  return [...element.classList].filter((name) => name.includes("--notice-stack-height"));
}

function searchField(): HTMLInputElement {
  return screen.getByRole("searchbox", { name: "Search chats" });
}

function projectFilter(): HTMLElement {
  return screen.getByRole("button", { name: /^Project: / });
}

/** Records each element that takes the focus from now on. */
function recordFocus(): Element[] {
  const focused: Element[] = [];
  function record(event: FocusEvent): void {
    focused.push(event.target as Element);
  }
  document.addEventListener("focusin", record);
  onTestFinished(() => {
    document.removeEventListener("focusin", record);
  });
  return focused;
}

/** Changes the search of the address, as Back or another window can, while the focus stays where it is. */
async function navigateSearch(router: Router, search: { project?: string; q?: string }): Promise<void> {
  await act(async () => {
    await router.navigate({ to: "/", search: (previous) => ({ ...previous, ...search }), replace: true });
  });
}

const FAILURE = "The chats cannot be loaded. The list shows the last result.";

/** The line of a failed result, apart from the words that announce it. */
const LINE = { ignore: "[aria-live] *, script, style" };

const BROKEN = refusalReply(500, { kind: "store", code: "chat-unreadable", message: "broken" });

/** Gives the scroll region of the list a scroll offset, which jsdom keeps at 0. */
function scrollableList() {
  const region = chatList().parentElement!;
  let top = 0;
  Object.defineProperty(region, "scrollTop", { configurable: true, get: () => top, set: (value: number) => (top = value) });
  // The virtualizer scrolls inside a commit, where a browser fires no `scroll`, and it keeps the new offset itself.
  Object.defineProperty(region, "scrollTo", {
    configurable: true,
    value: (options: ScrollToOptions) => {
      top = options.top!;
    },
  });
  return {
    top: () => top,
    scrollTo(y: number) {
      act(() => {
        top = y;
        region.dispatchEvent(new Event("scroll"));
      });
    },
  };
}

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

function band(name: RegExp): HTMLElement {
  return within(chatList()).getByRole("heading", { level: 3, name });
}

const NEEDS_YOU = { status: { state: "needs-you" } } as const;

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

describe("a new chat above the view", () => {
  const others = Array.from({ length: 10 }, (_, index) => listItem(`BETA-${String(20 - index)}`, 1, 100 + index));

  function toTop(): HTMLElement | null {
    return screen.queryByRole("button", { name: "Scroll chats to top" });
  }

  it("shows at the top under Active when the open chat stops in the same update, and the open chat stays selected under Other chats", async () => {
    const [acme, open, older] = ITEMS as [ChatListItem, ChatListItem, ChatListItem];
    const stub = stubDashboard({ "/chats": pageReply([...ITEMS, ...others]) });
    await renderDashboard(stub, OPEN_PATH);
    const list = scrollableList();
    // The open chat, under ACME-7, stays whole in view.
    list.scrollTo(40);

    stub.replies["/chats"] = pageReply([listItem("ACME-8", 1, 1, NEEDS_YOU), acme, { ...open, status: undefined }, older, ...others]);
    await stub.send([LIST_EVENT]);

    await waitFor(() => {
      expect(itemLinks()[0]?.getAttribute("data-chat-key")).toBe("ACME-8/1");
    });
    expect(band(/^Active/).closest("li")).toBe(itemLink("ACME-8", 1).closest("li"));
    expect(band(/^Other chats/).closest("li")).toBe(itemLink("SAGA-3", 2).closest("li"));
    expect(itemLink("SAGA-3", 2).getAttribute("aria-current")).toBe("page");
    expect(list.top()).toBe(0);
  });

  it("shows Scroll chats to top while the list is scrolled, with the look of the control of the task page, before the items in the tab order", async () => {
    const user = userEvent.setup();
    await renderDashboard(stubDashboard({ "/chats": pageReply([...ITEMS, ...others]) }));
    expect(toTop()).toBeNull();

    scrollableList().scrollTo(300);

    const button = toTop()!;
    expect(button.className).toBe(SCROLL_TO_TOP_CLASS);
    expect(button.getAttribute("type")).toBe("button");
    expect(button.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    projectFilter().focus();
    await user.tab();
    expect(document.activeElement).toBe(button);
    await user.tab();
    expect(document.activeElement).toBe(itemLink("ACME-7", 1));
  });

  it("returns the list to its top on a click and focuses the first item", async () => {
    const user = userEvent.setup();
    await renderDashboard(stubDashboard({ "/chats": pageReply([...ITEMS, ...others]) }), OPEN_PATH);
    const list = scrollableList();
    list.scrollTo(300);

    await user.click(toTop()!);

    expect(list.top()).toBe(0);
    expect(document.activeElement).toBe(itemLink("ACME-7", 1));
  });

  it("moves the focus to the first item when it goes away with the focus, and the focus then holds the items in view", async () => {
    const stub = stubDashboard({ "/chats": pageReply([...ITEMS, ...others]) });
    await renderDashboard(stub, OPEN_PATH);
    const list = scrollableList();
    list.scrollTo(300);
    toTop()!.focus();

    list.scrollTo(0);

    expect(toTop()).toBeNull();
    expect(document.activeElement).toBe(itemLink("ACME-7", 1));

    stub.replies["/chats"] = pageReply([listItem("ACME-8", 1, 1, NEEDS_YOU), ...ITEMS, ...others]);
    await stub.send([LIST_EVENT]);
    await waitFor(() => {
      expect(itemLinks()[0]?.getAttribute("data-chat-key")).toBe("ACME-8/1");
    });
    expect(list.top()).toBeGreaterThan(0);
  });

  it("goes away with the list while it holds the focus, and the new list takes the focus", async () => {
    const router = await renderDashboard(stubDashboard());
    scrollableList().scrollTo(40);
    toTop()!.focus();

    await navigateSearch(router, { project: "SAGA" });

    await waitFor(() => {
      expect(document.activeElement).toBe(itemLink("SAGA-3", 2));
    });
    expect(toTop()).toBeNull();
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

  it("shows the same chat after Open task and Back", async () => {
    const user = userEvent.setup();
    const router = await renderDashboard(stubDashboard(), OPEN_PATH);

    await user.click(screen.getByRole("link", { name: "Open task" }));
    expect(await screen.findByRole("heading", { level: 1, name: "Build the parser" })).toBeTruthy();
    expect(router.state.location.search).toEqual({ chat: undefined });

    await act(async () => {
      router.history.back();
    });

    await waitFor(() => {
      expect(chatHeading().textContent).toBe("SAGA-3 Build the parser");
    });
    expect(router.state.location.search).toEqual({ task: "SAGA-3", chat: "2" });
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

describe("New chat", () => {
  const CHAT_EVENT: FeedEvent = { kind: "project-chat", tag: "SAGA", chat: 5, state: "failed" };
  const LIST_FAILED_WORDS = "Chat 5 of SAGA failed";
  const START_FAILED_WORDS = "Chat 5 of SAGA failed.";

  function messageField(): Promise<HTMLTextAreaElement> {
    return screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Message input" });
  }

  function row(status: ChatStatus): ProjectChatListItem {
    return projectItem("SAGA", 5, 0, { title: "Plan the release", status });
  }

  /** The view with SAGA selected, after Send, with the answer held. */
  async function sent(replies: Record<string, TransportReply> = {}) {
    useUiStore.setState({ lastChatProject: "SAGA" });
    const { reply, answer } = heldBack();
    const stub = startDaemon({ [START_POST]: reply, ...replies });
    const router = await renderDashboard(stub, "/?new=1");
    const user = userEvent.setup();

    await user.type(await messageField(), "Plan the release{Enter}");
    await screen.findByText("Plan the release");
    return { stub, router, user, answer };
  }

  function answered(state: ChatStatus["state"] = "working"): TransportReply {
    return successReply({ chat: projectChatRecord({ ...START_RECORD, state }) });
  }

  async function listReads(stub: DashboardStub, items: readonly AnyChatListItem[], at: number): Promise<void> {
    vi.setSystemTime(at);
    stub.replies["/chats"] = pageReply(items);
    await stub.send([CHAT_EVENT]);
    await frame();
  }

  beforeEach(() => {
    useUiStore.setState({ lastChatProject: null, startedChat: null, chatStartWatch: null, arrivalWords: null });
    useChatDraftStore.setState({ drafts: new Map() });
  });

  it("shows the button below the rows, at the full width, with a hidden icon", async () => {
    await renderDashboard(stubDashboard());

    const button = newChatButton();
    expect(button.className).toContain("w-full");
    expect(button.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
    expect(chatList().compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(button.parentElement!.classList.contains("p-3")).toBe(true);
    expect(noticeRoom(button.parentElement!)).toEqual([]);
  });

  it("shows the button with the empty text", async () => {
    await renderDashboard(stubDashboard({ "/chats": pageReply([]) }));

    expect(newChatButton()).toBeTruthy();
  });

  it("shows the button after a failed read of a filter", async () => {
    const stub = stubDashboard({ [chatsPath({ q: "zebra" })]: refusalReply(500, { kind: "daemon", code: "internal", message: "broken" }) });
    await renderDashboard(stub);

    fireEvent.change(searchField(), { target: { value: "zebra" } });

    await waitFor(() => {
      expect(spoken()).toContain(FAILURE);
    });
    expect(newChatButton()).toBeTruthy();
  });

  it("opens the view on a press, keeps the filter and clears an open chat", async () => {
    const user = userEvent.setup();
    const router = await renderDashboard(stubDashboard(), `${OPEN_PATH}&project=SAGA`);

    await user.click(newChatButton());

    await waitFor(() => {
      expect(router.state.location.search).toEqual({ project: "SAGA", new: "1" });
    });
    expect(await messageField()).toBe(document.activeElement);
  });

  it("keeps the text and the project on a second press, and moves the focus to the field", async () => {
    const user = userEvent.setup();
    await renderDashboard(startDaemon({ [START_POST]: heldBack().reply }), "/?new=1");
    const field = await messageField();
    const region = within(screen.getByRole("region", { name: "New chat" }));

    await user.type(field, "Plan");
    await user.click(region.getByRole("button", { name: "Select a project" }));
    await user.click(await screen.findByRole("menuitemradio", { name: "Saga SAGA" }));
    await user.click(newChatButton());

    await waitFor(() => {
      expect(document.activeElement).toBe(field);
    });
    expect(field.value).toBe("Plan");
    expect(region.getByRole("button", { name: "Project: Saga SAGA" })).toBeTruthy();
  });

  it("opens the view from the address", async () => {
    await renderDashboard(stubDashboard(), "/?new=1");

    expect(screen.getByRole("heading", { level: 2, name: "New chat" })).toBeTruthy();
    expect(screen.queryByText("Select a chat in the list.")).toBeNull();
  });

  it("keeps no room for the notice stack below the view", async () => {
    await renderDashboard(stubDashboard(), "/?new=1");

    expect(noticeRoom(screen.getByRole("region", { name: "New chat" }))).toEqual([]);
  });

  it("opens the chat for an address that names a chat and the view", async () => {
    const router = await renderDashboard(stubDashboard(), `${OPEN_PATH}&new=1`);

    expect(chatHeading()).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 2, name: "New chat" })).toBeNull();
    expect(router.state.location.search).toEqual({ task: "SAGA-3", chat: "2" });
  });

  it("drops a value of new that is not 1", async () => {
    const router = await renderDashboard(stubDashboard(), "/?new=yes");

    expect(screen.queryByRole("heading", { level: 2, name: "New chat" })).toBeNull();
    expect(router.state.location.search).toEqual({});
  });

  it("does not announce the chat of the start during the wait, and the start announces it one time", async () => {
    const { stub, answer } = await sent();

    await listReads(stub, [row({ state: "failed" }), ...ITEMS], NOW + 1000);
    await waitFor(() => {
      expect(itemLink("SAGA", 5)).toBeTruthy();
    });
    await listReads(stub, [row({ state: "failed" }), ...ITEMS.slice(0, 2)], NOW + 2000);
    expect(spoken()).not.toContain(LIST_FAILED_WORDS);
    expect(useUiStore.getState().chatStartWatch).not.toBeNull();

    vi.setSystemTime(NOW + 3000);
    await act(async () => {
      answer(answered("failed"));
      await Promise.resolve();
    });
    await screen.findByRole("heading", { level: 2, name: /^SAGA/ });
    await act(async () => {
      stub.answer(0, START_LOG, 5);
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(spoken()).toContain(START_FAILED_WORDS);
    });
    await frame();

    expect(spoken().filter((words) => words === START_FAILED_WORDS)).toHaveLength(1);
    expect(spoken()).not.toContain(LIST_FAILED_WORDS);
    expect(useUiStore.getState().chatStartWatch).toBeNull();
  });

  it("announces a later change of the chat of the start", async () => {
    const { stub, answer, router } = await sent();
    stub.replies["/chats"] = pageReply([row({ state: "working" }), ...ITEMS]);

    vi.setSystemTime(NOW + 1000);
    await act(async () => {
      answer(answered());
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(useUiStore.getState().chatStartWatch).toBeNull();
    });
    await act(async () => {
      await router.navigate({ to: "/", search: {} });
    });
    await listReads(stub, [row({ state: "needs-you" }), ...ITEMS], NOW + 2000);

    await waitFor(() => {
      expect(spoken()).toContain("Chat 5 of SAGA needs you");
    });
  });

  it("ends the watch of the start when the read after the answer gives a list equal to the last one", async () => {
    const { answer } = await sent();

    vi.setSystemTime(NOW + 1000);
    await act(async () => {
      answer(answered());
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(useUiStore.getState().chatStartWatch).toBeNull();
    });
  });

  it("announces a chat of the tag that the list knew at Send", async () => {
    const known = projectItem("SAGA", 2, 30, { title: "An older question", status: { state: "working" } });
    const { stub } = await sent({ "/chats": pageReply([known, ...ITEMS]) });

    await listReads(stub, [{ ...known, status: { state: "needs-you" } }, ...ITEMS], NOW + 1000);

    await waitFor(() => {
      expect(spoken()).toContain("Chat 2 of SAGA needs you");
    });
  });

  it("announces a chat of another project during the wait", async () => {
    const { stub } = await sent();

    await listReads(stub, [{ ...ITEMS[0]!, status: { state: "needs-you" } }, ...ITEMS.slice(1)], NOW + 1000);

    await waitFor(() => {
      expect(spoken()).toContain("ACME-7 needs you");
    });
  });

  it("keeps the watch of the start on another screen and ends it at the first read after the user comes back", async () => {
    const { answer, router } = await sent();

    await act(async () => {
      await router.navigate({ to: "/settings" });
    });
    vi.setSystemTime(NOW + 1000);
    await act(async () => {
      answer(answered());
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    expect(useUiStore.getState().chatStartWatch?.answeredAt).toBe(NOW + 1000);

    vi.setSystemTime(NOW + 2000);
    await act(async () => {
      await router.navigate({ to: "/", search: {} });
    });

    await waitFor(() => {
      expect(useUiStore.getState().chatStartWatch).toBeNull();
    });
  });

  it("does not announce the started chat while the address still shows the view", async () => {
    const { stub } = await sent();
    useUiStore.getState().setChatStartWatch(null);
    useUiStore.getState().setStartedChat({ tag: "SAGA", chat: 5, focus: false, words: "Chat 5 of SAGA started." });

    await listReads(stub, [row({ state: "needs-you" }), ...ITEMS], NOW + 1000);
    await waitFor(() => {
      expect(itemLink("SAGA", 5)).toBeTruthy();
    });
    await frame();

    expect(spoken()).not.toContain("Chat 5 of SAGA needs you");
  });

  it("announces a change of the list while the view shows and no start waits", async () => {
    const stub = stubDashboard({}, projectEventsPath);
    await renderDashboard(stub, "/?new=1");

    await listReads(stub, [{ ...ITEMS[0]!, status: { state: "needs-you" } }, ...ITEMS.slice(1)], NOW + 1000);

    await waitFor(() => {
      expect(spoken()).toContain("ACME-7 needs you");
    });
  });

  it("does not take the words of a start for a filter change while the chat of the start is not open", async () => {
    await renderDashboard(stubDashboard(), "/?new=1");
    useUiStore.getState().setStartedChat({ tag: "SAGA", chat: 5, focus: false, words: "Chat 5 of SAGA started." });

    fireEvent.change(searchField(), { target: { value: "parser" } });
    await frame();

    await waitFor(() => {
      expect(spoken()).toContain("2 chats");
    });
    expect(useUiStore.getState().startedChat?.words).toBe("Chat 5 of SAGA started.");
  });

  it("says only the count of a new filter when the words of the open started chat are gone", async () => {
    await renderDashboard(stubDashboard(), "/?tag=SAGA&chat=2");
    useUiStore.getState().setStartedChat({ tag: "SAGA", chat: 2, focus: false, words: null });

    fireEvent.change(searchField(), { target: { value: "parser" } });

    await waitFor(() => {
      expect(spoken()).toContain("2 chats");
    });
    expect(spoken()).toHaveLength(1);
  });

  it("leaves the words to the chat when the chat takes the focus and the filter changes", async () => {
    const router = await renderDashboard(stubDashboard(), "/");

    useUiStore.getState().setStartedChat({ tag: "SAGA", chat: 2, focus: true, words: "Chat 2 of SAGA started." });
    await act(async () => {
      await router.navigate({ to: "/", search: { tag: "SAGA", chat: "2", project: "SAGA" } });
    });
    await waitFor(() => {
      expect(spoken()).toContain("2 chats");
    });

    expect(useUiStore.getState().startedChat?.words).toBe("Chat 2 of SAGA started.");
  });
});

/** Twenty chats of one project, newest first, so the end of the first page is not in view. */
const LONG: readonly ChatListItem[] = Array.from({ length: 20 }, (_, index) => listItem(`BETA-${String(40 - index)}`, 1, 10 + index));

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

describe("live updates", () => {
  it("shows a new chat at the top while the list is at its top", async () => {
    const stub = stubDashboard();
    await renderDashboard(stub);
    const newer = listItem("ACME-8", 1, 0, { title: "Fix the build", status: { state: "working" } });
    stub.replies["/chats"] = pageReply([newer, ...ITEMS]);

    await stub.send([{ kind: "chat", tag: "ACME", task: "ACME-8", chat: 1, step: "build", state: "working" }]);

    await waitFor(() => {
      expect(itemLinks()[0]?.getAttribute("data-chat-key")).toBe("ACME-8/1");
    });
    expect(itemState("ACME-8", 1)).toBe("Agent works");
  });

  it("follows a change of state, of a title and of the status of a task", async () => {
    const stub = stubDashboard();
    await renderDashboard(stub);
    const [acme, open, older] = ITEMS as [ChatListItem, ChatListItem, ChatListItem];
    stub.replies["/chats"] = pageReply([{ ...acme, status: { state: "failed" } }, { ...open, title: "Build the lexer", status: undefined }, older]);

    await stub.send([{ kind: "task", tag: "SAGA", id: "SAGA-3", change: "changed" }]);

    await waitFor(() => {
      expect(itemState("ACME-7", 1)).toBe("Failed");
    });
    expect(itemState("SAGA-3", 2)).toBeNull();
    expect(within(itemLink("SAGA-3", 2)).getByText("Build the lexer")).toBeTruthy();
  });

  it("drops the state of the open chat from its item and its header when a chat event reads an item with none", async () => {
    const stub = stubDashboard();
    await renderDashboard(stub, OPEN_PATH);
    const [acme, open, older] = ITEMS as [ChatListItem, ChatListItem, ChatListItem];
    stub.replies["/chats"] = pageReply([acme, { ...open, status: undefined }, older]);

    await stub.send([{ kind: "chat", tag: "SAGA", task: "SAGA-3", chat: 2, step: "dev:review", state: "needs-you" }]);

    await waitFor(() => {
      expect(itemState("SAGA-3", 2)).toBeNull();
    });
    expect(chatHeading().nextElementSibling?.textContent).toBe("Claude · dev:review · Chat 2");
  });

  it("drops the items of a removed project", async () => {
    const stub = stubDashboard();
    await renderDashboard(stub);
    stub.replies["/chats"] = pageReply(ITEMS.filter((item) => item.tag !== "ACME"));

    await stub.send([{ kind: "project", tag: "ACME", change: "deleted" }]);

    await waitFor(() => {
      expect(itemLinks()).toHaveLength(2);
    });
  });

  it("shows This chat does not exist. and the id alone when the task of the open chat is deleted", async () => {
    const stub = stubDashboard();
    await renderDashboard(stub, OPEN_PATH);
    expect(chatHeading().textContent).toBe("SAGA-3 Build the parser");
    stub.replies["/chats"] = pageReply(ITEMS.filter((item) => item.task !== "SAGA-3"));
    stub.replies["/chats/SAGA-3/2"] = missing("task-not-found");
    stub.replies[chatPath()] = missing("task-not-found");

    await stub.send([{ kind: "task", tag: "SAGA", id: "SAGA-3", change: "deleted" }]);

    await waitFor(() => {
      expect(chatStatusLine().textContent).toBe("This chat does not exist.");
    });
    await waitFor(() => {
      expect(chatHeading().textContent).toBe("SAGA-3");
    });
    expect(screen.queryByRole("link", { name: "Open task" })).toBeNull();
  });

  it("keeps the header of an open chat that new chats push out of the loaded pages, and then reads its item", async () => {
    const stub = stubDashboard();
    await renderDashboard(stub, OPEN_PATH);
    const item = heldBack();
    stub.replies["/chats"] = pageReply([listItem("ACME-9", 1, 0)], "c1", 4);
    stub.replies["/chats?after=c1"] = heldBack().reply;
    stub.replies["/chats/SAGA-3/2"] = item.reply;

    await stub.send([{ kind: "chat", tag: "ACME", task: "ACME-9", chat: 1, step: "build", state: "working" }]);

    await waitFor(() => {
      expect(stub.paths).toContain("/chats/SAGA-3/2");
    });
    expect(chatHeading().textContent).toBe("SAGA-3 Build the parser");
    expect(itemLinks().some((link) => link.hasAttribute("aria-current"))).toBe(false);

    item.answer(successReply({ ...OPEN, title: "Build the lexer" }));
    await waitFor(() => {
      expect(chatHeading().textContent).toBe("SAGA-3 Build the lexer");
    });
  });

  it("announces a chat other than the open one that now needs you or failed, and not the first result", async () => {
    const stub = stubDashboard();
    await renderDashboard(stub, OPEN_PATH);
    expect(spoken()).toEqual([]);
    const [acme, open, older] = ITEMS as [ChatListItem, ChatListItem, ChatListItem];
    stub.replies["/chats"] = pageReply([{ ...acme, status: { state: "needs-you" } }, { ...open, status: { state: "failed" } }, older]);

    await stub.send([LIST_EVENT]);

    await waitFor(() => {
      expect(spoken()).toContain("ACME-7 needs you");
    });
    expect(spoken()).not.toContain("SAGA-3 failed");
  });

  it("announces nothing for a failed chat that comes back after a result left out its project", async () => {
    const [acme, ...rest] = ITEMS as [ChatListItem, ...ChatListItem[]];
    const withFailedChat = pageReply([{ ...acme, status: { state: "failed" } }, ...rest]);
    const stub = stubDashboard({ "/chats": withFailedChat });
    await renderDashboard(stub);
    stub.replies["/chats"] = pageReply(rest);

    await stub.send([LIST_EVENT]);
    await waitFor(() => {
      expect(itemLinks()).toHaveLength(2);
    });
    stub.replies["/chats"] = withFailedChat;
    await stub.send([LIST_EVENT]);
    await waitFor(() => {
      expect(itemLinks()).toHaveLength(3);
    });

    expect(spoken()).toEqual([]);
  });

  it("forgets the chats of the last filter, so a failed chat that now matches the new one is announced", async () => {
    const failed: ChatListItem = { ...ITEMS[0]!, status: { state: "failed" } };
    const other = ITEMS[2]!;
    const stub = stubDashboard({ "/chats": pageReply([failed, other]), [chatsPath({ q: "parser" })]: pageReply([other]) });
    const router = await renderDashboard(stub);

    await navigateSearch(router, { q: "parser" });
    await waitFor(() => {
      expect(spoken()).toEqual(["1 chat"]);
    });
    stub.replies[chatsPath({ q: "parser" })] = pageReply([failed, other]);
    await stub.send([LIST_EVENT]);

    await waitFor(() => {
      expect(spoken()).toEqual(["1 chat", "ACME-7 failed"]);
    });
  });

  it("announces in the narrow window too, where the list is not shown", async () => {
    stubWindowWidth("narrow");
    const stub = stubDashboard();
    await renderDashboard(stub, OPEN_PATH);
    expect(screen.queryByRole("list", { name: "Chats" })).toBeNull();
    const [acme, ...rest] = ITEMS as [ChatListItem, ...ChatListItem[]];
    stub.replies["/chats"] = pageReply([{ ...acme, status: { state: "failed" } }, ...rest]);

    await stub.send([LIST_EVENT]);

    await waitFor(() => {
      expect(spoken()).toContain("ACME-7 failed");
    });
  });

  it("moves the focus from a removed item to the next item, and from the last item to the search field", async () => {
    const stub = stubDashboard();
    await renderDashboard(stub);
    itemLink("ACME-7", 1).focus();
    stub.replies["/chats"] = pageReply([OPEN]);

    await stub.send([{ kind: "task", tag: "ACME", id: "ACME-7", change: "deleted" }]);

    await waitFor(() => {
      expect(document.activeElement).toBe(itemLink("SAGA-3", 2));
    });

    stub.replies["/chats"] = pageReply([]);
    await stub.send([{ kind: "task", tag: "SAGA", id: "SAGA-3", change: "deleted" }]);

    await waitFor(() => {
      expect(document.activeElement).toBe(searchField());
    });
  });

  it("leaves the focus in the search field when a chat comes to the empty list", async () => {
    const stub = stubDashboard();
    await renderDashboard(stub);
    itemLink("ACME-7", 1).focus();
    stub.replies["/chats"] = pageReply([]);
    await stub.send([{ kind: "project", tag: "ACME", change: "deleted" }]);
    await waitFor(() => {
      expect(document.activeElement).toBe(searchField());
    });
    stub.replies["/chats"] = pageReply([OPEN]);

    await stub.send([{ kind: "chat", tag: "SAGA", task: "SAGA-3", chat: 2, step: "dev:review", state: "needs-you" }]);

    await waitFor(() => {
      expect(itemLinks()).toHaveLength(1);
    });
    expect(document.activeElement).toBe(searchField());
  });

  it("moves the focus from Try again of the older chats to the search field when a live update removes the last item", async () => {
    const stub = stubDashboard({ "/chats": pageReply(ITEMS, "c1", 4), "/chats?after=c1": BROKEN });
    await renderDashboard(stub);
    (await screen.findByRole("button", { name: "Try again" })).focus();
    const focused = recordFocus();
    stub.replies["/chats"] = pageReply([]);

    await stub.send([{ kind: "project", tag: "SAGA", change: "deleted" }]);

    await waitFor(() => {
      expect(document.activeElement).toBe(searchField());
    });
    expect(focused).toEqual([searchField()]);
  });

  it("moves the focus from Open task to the heading when the item of the open chat goes away", async () => {
    const stub = stubDashboard();
    await renderDashboard(stub, OPEN_PATH);
    screen.getByRole("link", { name: "Open task" }).focus();
    stub.replies["/chats"] = pageReply(ITEMS.filter((item) => item.task !== "SAGA-3"));
    stub.replies["/chats/SAGA-3/2"] = missing("task-not-found");

    await stub.send([{ kind: "task", tag: "SAGA", id: "SAGA-3", change: "deleted" }]);

    await waitFor(() => {
      expect(screen.queryByRole("link", { name: "Open task" })).toBeNull();
    });
    expect(document.activeElement).toBe(chatHeading());
  });
});

describe("the narrow window", () => {
  it("shows the list alone with no open chat", async () => {
    stubWindowWidth("narrow");
    await renderDashboard(stubDashboard());

    expect(chatList()).toBeTruthy();
    expect(chatList().closest(".w-full")).not.toBeNull();
    expect(screen.queryByText("Select a chat in the list.")).toBeNull();
  });

  it("shows the chat alone with Chats on a click of an item, and moves the focus to the heading", async () => {
    stubWindowWidth("narrow");
    const user = userEvent.setup();
    await renderDashboard(stubDashboard());

    await user.click(itemLink("SAGA-3", 2));

    await waitFor(() => {
      expect(screen.queryByRole("list", { name: "Chats" })).toBeNull();
    });
    expect(document.activeElement).toBe(chatHeading());
    expect(backLink()).toBeTruthy();
  });

  it("shows the list again from Chats, in place of the address entry, with the focus on the item of the chat", async () => {
    stubWindowWidth("narrow");
    const user = userEvent.setup();
    const router = await renderDashboard(stubDashboard(), OPEN_PATH);
    const entries = router.history.length;

    await user.click(backLink());

    await waitFor(() => {
      expect(document.activeElement).toBe(itemLink("SAGA-3", 2));
    });
    expect(router.state.location.search).toEqual({ task: undefined, chat: undefined });
    expect(router.history.length).toBe(entries);
  });

  it("moves the focus from Chats to the first item when the list does not hold the chat", async () => {
    stubWindowWidth("narrow");
    const user = userEvent.setup();
    const stub = stubDashboard({ "/chats/SAGA-9/4": successReply(listItem("SAGA-9", 4, 3000)) });
    await renderDashboard(stub, "/?task=SAGA-9&chat=4");

    await user.click(backLink());

    await waitFor(() => {
      expect(document.activeElement).toBe(itemLink("ACME-7", 1));
    });
  });

  it("moves the focus from Chats to the search field when the list has no items", async () => {
    stubWindowWidth("narrow");
    const user = userEvent.setup();
    const stub = stubDashboard({ "/chats": pageReply([]), "/chats/SAGA-3/2": successReply(OPEN) });
    await renderDashboard(stub, OPEN_PATH);

    await user.click(backLink());

    await waitFor(() => {
      expect(document.activeElement).toBe(searchField());
    });
  });

  it("takes no focus when chats come to the empty list that Chats opened, and keeps the closed chat as the tab stop", async () => {
    stubWindowWidth("narrow");
    const user = userEvent.setup();
    const stub = stubDashboard({ "/chats": pageReply([]), "/chats/SAGA-3/2": successReply(OPEN) });
    await renderDashboard(stub, OPEN_PATH);
    await user.click(backLink());
    await waitFor(() => {
      expect(document.activeElement).toBe(searchField());
    });
    stub.replies["/chats"] = pageReply(ITEMS);

    await stub.send([LIST_EVENT]);

    await waitFor(() => {
      expect(itemLinks()).toHaveLength(3);
    });
    expect(document.activeElement).toBe(searchField());
    expect(itemLinks().map((link) => link.tabIndex)).toEqual([-1, 0, -1]);
  });

  it("makes the first item the tab stop of a new result after Chats, not the closed chat", async () => {
    stubWindowWidth("narrow");
    const user = userEvent.setup();
    const router = await renderDashboard(stubDashboard(), OPEN_PATH);
    await user.click(backLink());
    await waitFor(() => {
      expect(document.activeElement).toBe(itemLink("SAGA-3", 2));
    });

    await navigateSearch(router, { q: "dev" });

    await waitFor(() => {
      expect(document.activeElement).toBe(itemLink("ACME-7", 1));
    });
    expect(itemLinks().map((link) => link.tabIndex)).toEqual([0, -1, -1]);
  });

  it("takes no focus after a resize when a modified click on Chats closes nothing", async () => {
    const width = stubWindowWidth("narrow");
    const user = userEvent.setup();
    const router = await renderDashboard(stubDashboard(), OPEN_PATH);

    await user.keyboard("{Meta>}");
    await user.click(backLink());
    await user.keyboard("{/Meta}");
    expect(router.state.location.search).toEqual({ task: "SAGA-3", chat: "2" });
    (document.activeElement as HTMLElement).blur();

    width.set("wide");

    expect(chatList()).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
  });

  it("does not mark Chats as the current page", async () => {
    stubWindowWidth("narrow");
    await renderDashboard(stubDashboard(), OPEN_PATH);

    expect(backLink().hasAttribute("aria-current")).toBe(false);
  });

  it("takes no focus in a later mount of the list that a resize causes", async () => {
    const width = stubWindowWidth("narrow");
    const user = userEvent.setup();
    await renderDashboard(stubDashboard(), OPEN_PATH);
    await user.click(backLink());
    await waitFor(() => {
      expect(document.activeElement).toBe(itemLink("SAGA-3", 2));
    });

    await user.click(itemLink("ACME-7", 1));
    await waitFor(() => {
      expect(document.activeElement).toBe(chatHeading());
    });
    (document.activeElement as HTMLElement).blur();
    width.set("wide");

    expect(chatList()).toBeTruthy();
    expect(document.activeElement).toBe(document.body);
  });

  it("moves the focus from Chats to the heading when the window becomes wide", async () => {
    const width = stubWindowWidth("narrow");
    await renderDashboard(stubDashboard(), OPEN_PATH);
    backLink().focus();

    width.set("wide");

    expect(within(screen.getByRole("main")).queryByRole("link", { name: "Chats" })).toBeNull();
    expect(document.activeElement).toBe(chatHeading());
  });

  it("moves the focus from the list to the heading when the window becomes narrow with a chat open", async () => {
    const width = stubWindowWidth("wide");
    await renderDashboard(stubDashboard(), OPEN_PATH);
    itemLink("ACME-7", 1).focus();

    width.set("narrow");

    expect(screen.queryByRole("list", { name: "Chats" })).toBeNull();
    expect(document.activeElement).toBe(chatHeading());
  });

  it("leaves the focus where it is when the window becomes narrow with no chat open", async () => {
    const width = stubWindowWidth("wide");
    await renderDashboard(stubDashboard());
    itemLink("ACME-7", 1).focus();

    width.set("narrow");

    expect(document.activeElement).toBe(itemLink("ACME-7", 1));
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
    stubWindowWidth("narrow");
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
    stubWindowWidth("narrow");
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
    const width = stubWindowWidth("wide");
    const user = userEvent.setup();
    await renderDashboard(stubDashboard(), OPEN_PATH);
    await user.click(projectFilter());
    await screen.findByRole("menu");

    act(() => {
      width.set("narrow");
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

describe("the Chat menu", () => {
  type User = ReturnType<typeof userEvent.setup>;

  const START = `POST ${CHATS_PATH}`;
  const ON_RESEARCH = task({ fields: { workflow: "dev", step: "research" } });
  const ON_APPROVE = task({ fields: { workflow: "dev", step: "approve" } });
  const TASK_EVENT: FeedEvent = { kind: "task", tag: "SAGA", id: "SAGA-3", change: "changed" };
  const NEW_CHAT_EVENT: FeedEvent = { kind: "chat", tag: "SAGA", task: "SAGA-3", chat: 3, step: "research", state: "working" };
  const TOOLTIP = { selector: "[data-side], [data-side] *" };
  const RESTARTED = "The research chat of SAGA-3 restarted.";
  // Above the 600 ms open delay of a hover.
  const PAST_HOVER_MS = 1000;
  /** The text of the move item while the transcript of the chat does not show: its line, then its hint. */
  const MOVE_WAITING = "Move to approveAvailable when the chat shows";

  /** A chat of SAGA-3 that holds its first message. */
  function stepChat(number: number, step = "research"): Chat {
    return chatRecord({ chat: number, step, seq: 3 });
  }

  const STEP_ROWS: readonly ChatListItem[] = [
    listItem("SAGA-3", 2, 5, { title: "Build the parser", step: "research", status: { state: "needs-you" } }),
    listItem("SAGA-3", 1, 90, { title: "Build the parser", step: "research" }),
    listItem("ACME-7", 1, 120, { title: "Ship the release", step: "dev:test" }),
  ];

  /** The list with chat 2 busy: it cannot be marked, so a test of Restart alone sees the button go away. */
  function busyRows(): TransportReply {
    return pageReply([{ ...STEP_ROWS[0]!, busy: true }, ...STEP_ROWS.slice(1)]);
  }

  /** The list after chat 2 moves to Other chats. */
  function movedRows(): TransportReply {
    return pageReply([{ ...STEP_ROWS[0]!, status: undefined }, ...STEP_ROWS.slice(1)]);
  }

  /** The daemon of SAGA-3 on the step `research`, with chats 1 and 2. */
  function stepDaemon(replies: Record<string, TransportReply | Promise<TransportReply>> = {}): DashboardStub {
    const stub = stubDashboard({
      "/chats": pageReply(STEP_ROWS),
      [TASK_PATH]: ON_RESEARCH,
      [CHATS_PATH]: successReply([stepChat(1), stepChat(2)]),
      [chatPath()]: successReply(stepChat(2)),
      [chatPath(1)]: successReply(stepChat(1)),
      ...replies,
    });
    stub.hold(0, 1);
    return stub;
  }

  function chatMenu(): Promise<HTMLElement> {
    return screen.findByRole("button", { name: /^Chat menu/ });
  }

  function queryChatMenu(): HTMLElement | null {
    return screen.queryByRole("button", { name: /^Chat menu/ });
  }

  async function chooseRestart(user: User): Promise<HTMLElement> {
    await user.click(await chatMenu());
    await user.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Restart research" }));
    return screen.findByRole("alertdialog");
  }

  /** Confirms a restart with its answer held, and gives what sends the answer. */
  async function restartHeld(user: User, stub: DashboardStub): Promise<(reply: TransportReply) => Promise<void>> {
    const { reply, answer } = heldBack();
    stub.replies[START] = reply;
    await user.click(within(await chooseRestart(user)).getByRole("button", { name: "Restart" }));
    await screen.findByRole("button", { name: "Chat menu, restarting" });
    return async (sent) => {
      await act(async () => {
        answer(sent);
      });
      await frame();
    };
  }

  /** Makes the daemon list chat 3, and gives its answer to the restart. */
  function addChat3(stub: DashboardStub): TransportReply {
    stub.replies[CHATS_PATH] = successReply([stepChat(1), stepChat(2), stepChat(3)]);
    stub.replies[chatPath(3)] = successReply(stepChat(3));
    stub.replies["/chats/SAGA-3/3"] = successReply(listItem("SAGA-3", 3, 0, { title: "Build the parser", step: "research" }));
    stub.hold(0, 3);
    return successReply({ chat: stepChat(3), started: true });
  }

  async function sendUntilMenuGone(stub: DashboardStub, event: FeedEvent): Promise<void> {
    await stub.send([event]);
    await waitFor(() => {
      expect(queryChatMenu()).toBeNull();
    });
  }

  function startRequests(stub: DashboardStub): DashboardStub["requests"] {
    return stub.requests.filter(({ method, path }) => method === "POST" && path === CHATS_PATH);
  }

  it("shows after Open task on the chat that Open research opens, as the step action", async () => {
    await renderDashboard(stepDaemon(), OPEN_PATH);

    const button = await chatMenu();

    expect(button.getAttribute("aria-label")).toBe("Chat menu");
    expect(screen.getByRole("link", { name: "Open task" }).nextElementSibling).toBe(button);
    expect(button.matches(STEP_ACTION_SELECTOR)).toBe(true);
    expect(button.className).toContain(ICON_BUTTON_CLASS);
    expect(button.hasAttribute("aria-disabled")).toBe(false);
  });

  it("does not show on an older chat in Other chats", async () => {
    const stub = stepDaemon();
    await renderDashboard(stub, "/?task=SAGA-3&chat=1");

    await waitFor(() => {
      expect(stub.paths).toContain(TASK_PATH);
      expect(stub.paths).toContain(CHATS_PATH);
    });
    await frame();

    expect(queryChatMenu()).toBeNull();
    expect(screen.getByRole("link", { name: "Open task" })).toBeTruthy();
  });

  it.each<[string, Record<string, TransportReply | Promise<TransportReply>>]>([
    ["a chat of a past step", { [CHATS_PATH]: successReply([stepChat(1, "plan"), stepChat(2, "plan")]) }],
    ["a chat that is not the newest chat of its task", { [CHATS_PATH]: successReply([stepChat(1), stepChat(2), stepChat(3)]) }],
    ["a task with no workflow", { [TASK_PATH]: task() }],
    ["a task whose workflow is refused", { "/workflows/dev": BROKEN }],
    ["a task read that loads", { [TASK_PATH]: heldBack().reply }],
    ["a workflow read that loads", { "/workflows/dev": heldBack().reply }],
    ["a chats read that loads", { [CHATS_PATH]: heldBack().reply }],
    ["a task read that fails", { [TASK_PATH]: BROKEN }],
    ["a chats read that fails", { [CHATS_PATH]: BROKEN }],
  ])("holds only Mark as not active on %s", async (_name, replies) => {
    const user = userEvent.setup();
    const stub = stepDaemon(replies);
    await renderDashboard(stub, OPEN_PATH);

    await waitFor(() => {
      expect(stub.paths).toContain(TASK_PATH);
      expect(stub.paths).toContain(CHATS_PATH);
    });
    await frame();
    await user.click(await chatMenu());

    expect(menuItemNames(await screen.findByRole("menu"))).toEqual(["Mark as not active"]);
    expect(screen.getByRole("link", { name: "Open task" })).toBeTruthy();
  });

  it("holds the move item, Restart research and Mark as not active, in this order", async () => {
    const user = userEvent.setup();
    await renderDashboard(stepDaemon(), OPEN_PATH);

    await user.click(await chatMenu());

    const menu = await screen.findByRole("menu");
    expect(menuItemNames(menu)).toEqual([MOVE_WAITING, "Restart research", "Mark as not active"]);
    expect(within(menu).getAllByRole("menuitem")[0]!.querySelector("svg")).not.toBeNull();
    expect(within(menu).getByRole("menuitem", { name: "Mark as not active" }).querySelector("svg")).not.toBeNull();
  });

  it("marks the chat from its last item, and returns the focus to the button that Restart keeps", async () => {
    stubAnimations();
    const user = userEvent.setup();
    const stub = stepDaemon({ [`POST ${chatPath()}/inactive`]: successReply(stepChat(2)) });
    await renderDashboard(stub, OPEN_PATH);
    stub.replies["/chats"] = movedRows();

    await user.click(await chatMenu());
    await user.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Mark as not active" }));

    await waitFor(() => {
      expect(spoken()).toContain("Chat 2 of SAGA-3 is in Other chats.");
    });
    expect(stub.requests.filter(({ method }) => method === "POST")).toEqual([
      { method: "POST", path: `${chatPath()}/inactive`, body: { client: CHAT_CLIENT } },
    ]);
    expect(document.activeElement).toBe(await chatMenu());
    await user.click(await chatMenu());
    expect(menuItemNames(await screen.findByRole("menu"))).toEqual([MOVE_WAITING, "Restart research"]);
  });

  it("closes an open menu when Restart and the move item come after Mark, and keeps the focus on the button", async () => {
    const user = userEvent.setup();
    const taskRead = heldBack();
    const stub = stepDaemon({ [TASK_PATH]: taskRead.reply });
    await renderDashboard(stub, OPEN_PATH);
    await user.click(await chatMenu());
    await screen.findByRole("menu");

    await act(async () => {
      taskRead.answer(ON_RESEARCH);
    });

    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    expect(document.activeElement).toBe(await chatMenu());
    await user.click(await chatMenu());
    expect(menuItemNames(await screen.findByRole("menu"))).toEqual([MOVE_WAITING, "Restart research", "Mark as not active"]);
  });

  it("closes an open menu when Mark goes away and Restart stays, and keeps the focus on the button", async () => {
    const user = userEvent.setup();
    const stub = stepDaemon();
    await renderDashboard(stub, OPEN_PATH);
    await user.click(await chatMenu());
    await screen.findByRole("menu");

    stub.replies["/chats"] = busyRows();
    await stub.send([NEW_CHAT_EVENT]);

    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    expect(document.activeElement).toBe(await chatMenu());
    await user.click(await chatMenu());
    expect(menuItemNames(await screen.findByRole("menu"))).toEqual([MOVE_WAITING, "Restart research"]);
  });

  it("closes an open menu that holds only Mark when Mark goes away, and the focus goes to the heading", async () => {
    const user = userEvent.setup();
    const stub = stepDaemon({ [TASK_PATH]: task() });
    await renderDashboard(stub, OPEN_PATH);
    await user.click(await chatMenu());
    await screen.findByRole("menu");

    stub.replies["/chats"] = busyRows();
    await sendUntilMenuGone(stub, NEW_CHAT_EVENT);

    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    expect(document.activeElement).toBe(chatHeading());
  });

  it("wraps the step name in its menu, and the menu keeps to the width of the window", async () => {
    const user = userEvent.setup();
    await renderDashboard(stepDaemon(), OPEN_PATH);

    await user.click(await chatMenu());

    const menu = await screen.findByRole("menu");

    expect([...within(menu).getByText("Restart research").classList]).toEqual(expect.arrayContaining(["min-w-0", "wrap-anywhere"]));
    expect([...menu.classList]).toContain("max-w-(--available-width)");
  });

  it("asks before a restart, and Cancel sends nothing and returns the focus to the button", async () => {
    const user = userEvent.setup();
    const stub = stepDaemon();
    await renderDashboard(stub, OPEN_PATH);

    const dialog = await chooseRestart(user);

    expect(dialog).toBe(screen.getByRole("alertdialog", { name: "Restart the step of SAGA-3?" }));

    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));

    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(document.activeElement).toBe(await chatMenu());
    expect(startRequests(stub)).toEqual([]);
  });

  it("sends the agent that the dialog picks with the restart", async () => {
    const user = userEvent.setup();
    const stub = stepDaemon({
      "/setup?mode=start": successReply(startOf(READY)),
      [FULL_SKIPPED]: successReply(READY),
    });
    await renderDashboard(stub, OPEN_PATH);
    stub.replies[START] = heldBack().reply;
    const dialog = await chooseRestart(user);

    await user.click(await within(dialog).findByRole("button", { name: "Agent Claude" }));
    await user.click(within(await screen.findByRole("menu", { name: "Agent" })).getByRole("menuitemradio", { name: "Codex" }));
    await user.click(within(dialog).getByRole("button", { name: "Restart" }));

    await waitFor(() => {
      expect(startRequests(stub)).toEqual([
        expect.objectContaining({ body: { client: CHAT_CLIENT, restart: true, agent: "codex" } }),
      ]);
    });
    await waitFor(() => {
      expect(spoken()).toContain("Restarting the research chat of SAGA-3 in Codex");
    });
  });

  it("sends the restart and waits on the button, which keeps the focus and stays when the list holds chat 3 before the answer", async () => {
    const user = userEvent.setup();
    const stub = stepDaemon();
    const router = await renderDashboard(stub, OPEN_PATH);

    await restartHeld(user, stub);

    const button = await chatMenu();
    expect(startRequests(stub)).toEqual([
      expect.objectContaining({ body: { client: CHAT_CLIENT, restart: true } }),
    ]);
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute("aria-label")).toBe("Chat menu, restarting");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.querySelector("svg")!.getAttribute("class")).toContain("animate-spin motion-reduce:animate-none");

    await user.click(button);
    await user.keyboard("{Enter}");
    expect(screen.queryByRole("menu")).toBeNull();

    stub.replies[CHATS_PATH] = successReply([stepChat(1), stepChat(2), stepChat(3)]);
    await stub.send([NEW_CHAT_EVENT]);
    await waitFor(() => {
      expect(stub.paths.filter((path) => path === CHATS_PATH).length).toBeGreaterThan(1);
    });
    await frame();

    expect(await chatMenu()).toBe(button);
    expect(button.getAttribute("aria-label")).toBe("Chat menu, restarting");
    expect(document.activeElement).toBe(button);
    expect(router.latestLocation.search.chat).toBe("2");
  });

  it("gives a tooltip during the wait and none at rest", async () => {
    const user = userEvent.setup();
    const stub = stepDaemon();
    await renderDashboard(stub, OPEN_PATH);
    await user.hover(await chatMenu());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, PAST_HOVER_MS));
    });
    expect(screen.queryByText("Chat menu", TOOLTIP)).toBeNull();
    await user.unhover(await chatMenu());

    await restartHeld(user, stub);
    await user.hover(await chatMenu());

    expect(await screen.findByText("Restarting research", TOOLTIP, { timeout: 1.5 * PAST_HOVER_MS })).toBeTruthy();
  });

  it("selects the new chat by a replace after the answer, and the heading takes the focus", async () => {
    const user = userEvent.setup();
    const stub = stepDaemon();
    const router = await renderDashboard(stub, OPEN_PATH);
    const entries = router.history.length;
    const scrollTo = vi.fn();
    vi.stubGlobal("scrollTo", scrollTo);
    const send = await restartHeld(user, stub);

    await send(addChat3(stub));

    await waitFor(() => {
      expect(router.latestLocation.search).toEqual({ task: "SAGA-3", chat: "3" });
    });
    expect(router.history.length).toBe(entries);
    await waitFor(() => {
      expect(chatHeading().nextElementSibling?.textContent).toBe("Claude · research · Chat 3");
    });
    expect(document.activeElement).toBe(chatHeading());
    await waitFor(() => {
      expect(spoken()).toContain(RESTARTED);
    });
    expect((await chatMenu()).getAttribute("aria-label")).toBe("Chat menu");
    expect(document.activeElement).toBe(chatHeading());
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("keeps the search and the project of the address when it selects the new chat", async () => {
    const user = userEvent.setup();
    const stub = stepDaemon();
    const router = await renderDashboard(stub, "/?project=SAGA&q=parser&task=SAGA-3&chat=2");
    const send = await restartHeld(user, stub);

    await send(addChat3(stub));

    await waitFor(() => {
      expect(router.latestLocation.search).toEqual({ project: "SAGA", q: "parser", task: "SAGA-3", chat: "3" });
    });
  });

  it.each<[string, () => void]>([
    ["the heading", () => {
      chatHeading().focus();
    }],
    ["<main>", () => {
      const main = screen.getByRole("main");
      main.tabIndex = -1;
      main.focus();
    }],
    ["<body>", () => {
      (document.activeElement as HTMLElement).blur();
    }],
  ])("selects the new chat with the focus on %s", async (_name, focus) => {
    const user = userEvent.setup();
    const stub = stepDaemon();
    const router = await renderDashboard(stub, OPEN_PATH);
    const send = await restartHeld(user, stub);
    act(focus);

    await send(addChat3(stub));

    await waitFor(() => {
      expect(router.latestLocation.search.chat).toBe("3");
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(chatHeading());
    });
  });

  it("moves nothing with the focus in the composer of chat 2", async () => {
    const user = userEvent.setup();
    const stub = stepDaemon();
    const router = await renderDashboard(stub, OPEN_PATH);
    stub.answer(0, { cursor: TEXT_LOG.length, entries: [...TEXT_LOG] });
    const composer = await screen.findByRole("textbox", { name: "Message input" });
    const send = await restartHeld(user, stub);
    act(() => {
      composer.focus();
    });

    await send(addChat3(stub));

    await waitFor(() => {
      expect(spoken()).toContain(RESTARTED);
    });
    expect(router.latestLocation.search.chat).toBe("2");
    expect(document.activeElement).toBe(composer);
    await waitFor(async () => {
      expect((await chatMenu()).getAttribute("aria-label")).toBe("Chat menu");
    });
    await user.click(await chatMenu());
    expect(menuItemNames(await screen.findByRole("menu"))).toEqual(["Mark as not active"]);
  });

  it("moves nothing when another chat is selected during the wait", async () => {
    const user = userEvent.setup();
    const stub = stepDaemon();
    const router = await renderDashboard(stub, OPEN_PATH);
    const send = await restartHeld(user, stub);

    await user.click(itemLink("SAGA-3", 1));
    await waitFor(() => {
      expect(router.latestLocation.search.chat).toBe("1");
    });
    expect(queryChatMenu()).toBeNull();

    await send(addChat3(stub));

    await waitFor(() => {
      expect(spoken()).toContain(RESTARTED);
    });
    expect(router.latestLocation.search.chat).toBe("1");
  });

  it("moves nothing when the screen left the dashboard during the wait", async () => {
    const user = userEvent.setup();
    const stub = stepDaemon();
    const router = await renderDashboard(stub, OPEN_PATH);
    const send = await restartHeld(user, stub);

    await act(async () => {
      await router.navigate({ to: "/tasks/$project/$task", params: { project: "SAGA", task: "SAGA-3" } });
    });
    await send(addChat3(stub));

    await waitFor(() => {
      expect(spoken()).toContain(RESTARTED);
    });
    expect(router.latestLocation.pathname).toBe("/tasks/SAGA/SAGA-3");
    expect(router.latestLocation.search.chat).toBeUndefined();
  });

  it("shows no Chat menu on the new chat until the answer", async () => {
    const user = userEvent.setup();
    const stub = stepDaemon();
    const router = await renderDashboard(stub, OPEN_PATH);
    const send = await restartHeld(user, stub);
    const reply = addChat3(stub);
    await stub.send([NEW_CHAT_EVENT]);

    await act(async () => {
      await router.navigate({ to: "/", search: { task: "SAGA-3", chat: "3" } });
    });
    await waitFor(() => {
      expect(stub.paths.filter((path) => path === CHATS_PATH).length).toBeGreaterThan(1);
    });
    await frame();
    expect(queryChatMenu()).toBeNull();

    await send(reply);

    expect((await chatMenu()).getAttribute("aria-label")).toBe("Chat menu");
    expect(router.latestLocation.search.chat).toBe("3");
  });

  it("shows the notice of a refused restart, and the dots again with the focus on the button", async () => {
    const user = userEvent.setup();
    const stub = stepDaemon();
    await renderDashboard(stub, OPEN_PATH);
    const send = await restartHeld(user, stub);
    const button = await chatMenu();

    await send(refusalReply(409, { kind: "daemon", code: "step-stale", message: "research is not a step of dev" }));

    await waitFor(() => {
      expect(button.getAttribute("aria-label")).toBe("Chat menu");
    });
    expect(button.hasAttribute("aria-disabled")).toBe(false);
    expect(button.querySelector("svg")!.getAttribute("class") ?? "").not.toContain("animate-spin");
    expect(document.activeElement).toBe(button);
    expect(useNoticeStore.getState().notices).toEqual([
      expect.objectContaining({ key: "chat-start-failure:SAGA-3", title: "The research chat of SAGA-3 did not restart" }),
    ]);
  });

  it("goes away after chat-not-current, and the focus goes to the heading", async () => {
    const user = userEvent.setup();
    const stub = stepDaemon({ "/chats": busyRows() });
    await renderDashboard(stub, OPEN_PATH);
    const send = await restartHeld(user, stub);
    stub.replies[TASK_PATH] = ON_APPROVE;
    await stub.send([TASK_EVENT]);
    await frame();
    expect(await chatMenu()).toBe(document.activeElement);

    await send(refusalReply(409, { kind: "daemon", code: "chat-not-current", message: "SAGA-3 moved to the step \"approve\"" }));

    await waitFor(() => {
      expect(queryChatMenu()).toBeNull();
    });
    expect(document.activeElement).toBe(chatHeading());
    expect(useNoticeStore.getState().notices).toEqual([
      expect.objectContaining({
        line: "The task moved to another step while the agent of chat 2 stopped. Chat 2 stopped, and no new chat started.",
      }),
    ]);
  });

  it("closes its menu when it goes away with the menu open, and the focus goes to the heading", async () => {
    const user = userEvent.setup();
    const stub = stepDaemon({ "/chats": busyRows() });
    await renderDashboard(stub, OPEN_PATH);
    await user.click(await chatMenu());
    await screen.findByRole("menu");
    stub.replies[TASK_PATH] = ON_APPROVE;

    await sendUntilMenuGone(stub, TASK_EVENT);

    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    expect(document.activeElement).toBe(chatHeading());
  });

  it("sends the focus to the heading when a read fails with the focus on the button", async () => {
    const stub = stepDaemon({ "/chats": busyRows() });
    await renderDashboard(stub, OPEN_PATH);
    const button = await chatMenu();
    act(() => {
      button.focus();
    });
    stub.replies[CHATS_PATH] = BROKEN;

    await sendUntilMenuGone(stub, NEW_CHAT_EVENT);

    expect(document.activeElement).toBe(chatHeading());
  });

  it("closes the dialog with Nothing restarted when chat 2 is no longer the chat of its step, and focuses the heading", async () => {
    const user = userEvent.setup();
    const stub = stepDaemon({ "/chats": busyRows() });
    await renderDashboard(stub, OPEN_PATH);
    stub.replies[TASK_PATH] = ON_APPROVE;

    await user.click(await chatMenu());
    await user.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Restart research" }));

    await waitFor(() => {
      expect(useNoticeStore.getState().notices).toHaveLength(1);
    });
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(useNoticeStore.getState().notices).toEqual([
      expect.objectContaining({ key: "chat-restart-skipped:SAGA-3", title: "Nothing restarted" }),
    ]);
    await waitFor(() => {
      expect(queryChatMenu()).toBeNull();
    });
    expect(document.activeElement).toBe(chatHeading());
    expect(startRequests(stub)).toEqual([]);
  });

  it("keeps the dialog of its chat when another chat opens under it, and restarts that chat", async () => {
    const user = userEvent.setup();
    const stub = stepDaemon({ "/projects/ACME/tasks/ACME-7": task({ fields: { id: "ACME-7" } }) });
    const router = await renderDashboard(stub, OPEN_PATH);
    const dialog = await chooseRestart(user);

    await act(async () => {
      await router.navigate({ to: "/", search: { task: "ACME-7", chat: "1" } });
    });
    expect(within(dialog).getByText("Restart the step of SAGA-3?")).toBeTruthy();
    stub.replies[START] = addChat3(stub);
    await user.click(within(dialog).getByRole("button", { name: "Restart" }));

    await waitFor(() => {
      expect(spoken()).toContain(RESTARTED);
    });
    expect(startRequests(stub)).toHaveLength(1);
    expect(router.latestLocation.search).toEqual({ task: "ACME-7", chat: "1" });
    expect(document.activeElement).toBe(chatHeading());
  });

  describe("the move item", () => {
    const MOVE = `PATCH ${TASK_PATH}`;
    /** A log that reaches the `seq` of the record of `stepChat`, with a turn that runs. */
    const BUSY_LOG = chatEntries([userMessage("Rename the module."), turnEnd(), userMessage("Split the lexer.")]);
    const SKIPPED = "step-move-skipped:SAGA-3";
    const MOVED = "SAGA-3 is on the step approve.";

    function card(id: string, status: string, order?: number): TaskEntry {
      return {
        id,
        path: `/repos/saga/tasks/${id}.md`,
        blocked: false,
        frontmatter: frontmatter({ id, status, title: `Task ${id}`, ...(order === undefined ? {} : { order }) }),
      };
    }

    /** SAGA-3 on the last step, `approve`, with its newest chat on it, and a Done column with an ordered card first. */
    function lastStepDaemon(replies: Record<string, TransportReply | Promise<TransportReply>> = {}): DashboardStub {
      return stepDaemon({
        [TASK_PATH]: ON_APPROVE,
        [CHATS_PATH]: successReply([stepChat(1), stepChat(2, "approve")]),
        [chatPath()]: successReply(stepChat(2, "approve")),
        [LISTING_PATH]: listing([card("SAGA-3", "In Progress"), card("SAGA-2", "Done"), card("SAGA-1", "Done", 500)]),
        ...replies,
      });
    }

    function moveRequests(stub: DashboardStub): DashboardStub["requests"] {
      return stub.requests.filter(({ method }) => method === "PATCH");
    }

    /** Shows the transcript of chat 2 after a turn that ended. */
    function showIdle(stub: DashboardStub): void {
      stub.answer(0, { cursor: TEXT_LOG.length, entries: [...TEXT_LOG] });
    }

    /** Opens the Chat menu, and gives its move item when the item has the name `name`. */
    async function moveItem(user: User, name = "Move to approve"): Promise<HTMLElement> {
      await user.click(await chatMenu());
      return within(await screen.findByRole("menu")).findByRole("menuitem", { name });
    }

    async function chooseMove(user: User, name = "Move to approve"): Promise<HTMLElement> {
      await user.click(await moveItem(user, name));
      return screen.findByRole("alertdialog");
    }

    async function dialogClosed(): Promise<void> {
      await waitFor(() => {
        expect(screen.queryByRole("alertdialog")).toBeNull();
      });
    }

    async function focusOnMenuButton(): Promise<void> {
      const button = await chatMenu();
      await waitFor(() => {
        expect(document.activeElement).toBe(button);
      });
    }

    /** Waits until the menu has read the task, the chats, the project and its tasks. */
    async function readsDone(stub: DashboardStub): Promise<void> {
      await waitFor(() => {
        expect(stub.paths).toEqual(expect.arrayContaining([TASK_PATH, CHATS_PATH, "/projects/SAGA", LISTING_PATH]));
      });
      await frame();
    }

    it("asks before it moves the task to the next step, sends only the step, and says the step after the answer", async () => {
      const user = userEvent.setup();
      const write = heldBack();
      const stub = stepDaemon({ [MOVE]: write.reply });
      await renderDashboard(stub, OPEN_PATH);
      showIdle(stub);

      const dialog = await chooseMove(user);

      expect(dialog).toBe(screen.getByRole("alertdialog", { name: "Move SAGA-3 to approve?" }));
      expect(within(dialog).getByText("approve", { selector: ".font-mono" })).toBeTruthy();
      expect(dialog.textContent).toContain("The step changes to approve. The status does not change, and no chat starts.");
      expect(moveRequests(stub)).toEqual([]);

      await user.click(within(dialog).getByRole("button", { name: "Move" }));

      await waitFor(() => {
        expect(moveRequests(stub)).toEqual([{ method: "PATCH", path: TASK_PATH, body: { step: "approve" } }]);
      });
      await dialogClosed();
      await focusOnMenuButton();
      await user.click(await chatMenu());
      expect(menuItemNames(await screen.findByRole("menu"))).toEqual(["Mark as not active"]);
      await user.keyboard("{Escape}");
      expect(spoken()).not.toContain(MOVED);

      stub.replies[TASK_PATH] = ON_APPROVE;
      await act(async () => {
        write.answer(successReply({ id: "SAGA-3" }));
      });

      await waitFor(() => {
        expect(spoken()).toContain(MOVED);
      });
    });

    it("reads the workflow of a pending write", async () => {
      const user = userEvent.setup();
      const research = DOCS_WORKFLOW.steps.map((step, index) => (index === 0 ? { ...step, name: "research" } : step));
      const stub = stepDaemon({
        [MOVE]: heldBack().reply,
        "/workflows/docs": successReply({ ...DOCS_WORKFLOW, steps: research }),
      });
      const router = await renderDashboard(stub, OPEN_PATH);
      const { queryClient, client } = router.options.context;
      showIdle(stub);
      await moveItem(user, "Move to approve");
      await user.keyboard("{Escape}");

      act(() => {
        void queryClient.getMutationCache().build(queryClient, taskWriteOptions(queryClient, client)).execute({
          id: "SAGA-3",
          writes: [{ id: "SAGA-3", change: { workflow: "docs", step: null } }],
          failure: { title: "SAGA-3 was not changed", line: () => "" },
        });
      });

      expect(await moveItem(user, "Move to publish")).toBeTruthy();
    });

    it("completes a task on the last step with the first final status, at the top of its column, with no Restart until the answer", async () => {
      const user = userEvent.setup();
      const write = heldBack();
      const stub = lastStepDaemon({ [MOVE]: write.reply });
      await renderDashboard(stub, OPEN_PATH);
      showIdle(stub);

      const dialog = await chooseMove(user, "Complete task");

      expect(dialog).toBe(screen.getByRole("alertdialog", { name: "Complete SAGA-3?" }));
      expect(within(dialog).getByText("Done", { selector: ".font-mono" })).toBeTruthy();
      expect(dialog.textContent).toContain("The status changes to Done. The step does not change.");

      await user.click(within(dialog).getByRole("button", { name: "Complete" }));

      await waitFor(() => {
        expect(moveRequests(stub)).toEqual([{ method: "PATCH", path: TASK_PATH, body: { status: "Done", order: -500 } }]);
      });
      await dialogClosed();
      await focusOnMenuButton();
      await user.click(await chatMenu());
      expect(menuItemNames(await screen.findByRole("menu"))).toEqual(["Mark as not active"]);
      await user.keyboard("{Escape}");

      await act(async () => {
        write.answer(successReply({ id: "SAGA-3" }));
      });
      await waitFor(() => {
        expect(spoken()).toContain("SAGA-3 is Done.");
      });
    });

    it("sends nothing on Cancel and on Esc, returns the focus to the button, and sends one write for two activations", async () => {
      const user = userEvent.setup();
      const stub = stepDaemon({ [MOVE]: successReply({ id: "SAGA-3" }) });
      await renderDashboard(stub, OPEN_PATH);
      showIdle(stub);

      await user.click(within(await chooseMove(user)).getByRole("button", { name: "Cancel" }));
      await dialogClosed();
      await focusOnMenuButton();

      await chooseMove(user);
      await user.keyboard("{Escape}");
      await dialogClosed();
      await focusOnMenuButton();
      expect(moveRequests(stub)).toEqual([]);

      const confirm = within(await chooseMove(user)).getByRole("button", { name: "Move" });
      act(() => {
        confirm.click();
        confirm.click();
      });

      // A second write waits in the queue until the first is answered and the listings read again.
      await waitFor(() => {
        expect(spoken()).toContain(MOVED);
      });
      await frame();
      expect(moveRequests(stub)).toHaveLength(1);
    });

    it("closes the dialog with Nothing moved when the step of the task changes, and returns the focus to the button", async () => {
      const user = userEvent.setup();
      const stub = stepDaemon();
      await renderDashboard(stub, OPEN_PATH);
      showIdle(stub);
      await chooseMove(user);

      stub.replies[TASK_PATH] = ON_APPROVE;
      await stub.send([TASK_EVENT]);

      await dialogClosed();
      expect(useNoticeStore.getState().notices).toEqual([
        expect.objectContaining({
          key: SKIPPED,
          form: "warning",
          title: "Nothing moved",
          line: "SAGA-3 or chat 2 changed. Open the Chat menu again to see the current item.",
        }),
      ]);
      await focusOnMenuButton();
      expect(moveRequests(stub)).toEqual([]);
    });

    it("closes the dialog with Nothing moved when a turn starts, and says that the agent works", async () => {
      const user = userEvent.setup();
      const stub = stepDaemon();
      await renderDashboard(stub, OPEN_PATH);
      showIdle(stub);
      await chooseMove(user);

      const next = TEXT_LOG.length + 1;
      stub.answer(TEXT_LOG.length, { cursor: next, entries: chatEntries([userMessage("Split the lexer.")], next) });

      await dialogClosed();
      expect(useNoticeStore.getState().notices).toEqual([
        expect.objectContaining({
          key: SKIPPED,
          title: "Nothing moved",
          line: "The agent in chat 2 is working now. Try again when it stops.",
        }),
      ]);
      await focusOnMenuButton();
      expect(moveRequests(stub)).toEqual([]);
    });

    it("closes Nothing moved when a move is sent", async () => {
      const user = userEvent.setup();
      const stub = stepDaemon({ [MOVE]: successReply({ id: "SAGA-3" }) });
      await renderDashboard(stub, OPEN_PATH);
      showIdle(stub);
      await chooseMove(user);
      const next = TEXT_LOG.length + 1;
      stub.answer(TEXT_LOG.length, { cursor: next, entries: chatEntries([userMessage("Split the lexer.")], next) });
      await dialogClosed();
      expect(useNoticeStore.getState().notices).toEqual([expect.objectContaining({ key: SKIPPED })]);
      stub.answer(next, { cursor: next + 1, entries: chatEntries([turnEnd()], next + 1) });

      await user.click(within(await chooseMove(user)).getByRole("button", { name: "Move" }));

      await waitFor(() => {
        expect(spoken()).toContain(MOVED);
      });
      expect(useNoticeStore.getState().notices).toEqual([]);
    });

    it("closes the dialog with Nothing moved, and focuses the heading, when the step change leaves no item", async () => {
      const user = userEvent.setup();
      const stub = stepDaemon({ "/chats": busyRows() });
      await renderDashboard(stub, OPEN_PATH);
      showIdle(stub);
      await chooseMove(user);

      stub.replies[TASK_PATH] = ON_APPROVE;
      await stub.send([TASK_EVENT]);

      await dialogClosed();
      expect(useNoticeStore.getState().notices).toEqual([expect.objectContaining({ key: SKIPPED, title: "Nothing moved" })]);
      await waitFor(() => {
        expect(queryChatMenu()).toBeNull();
      });
      expect(document.activeElement).toBe(chatHeading());
      expect(moveRequests(stub)).toEqual([]);
    });

    it.each<[string, Record<string, TransportReply | Promise<TransportReply>>]>([
      ["a task with a final status", { [TASK_PATH]: task({ fields: { workflow: "dev", step: "research", status: "Done" } }) }],
      ["a project read that fails", { "/projects/SAGA": BROKEN }],
      ["a project read that loads", { "/projects/SAGA": heldBack().reply }],
    ])("is not in the menu on %s", async (_name, replies) => {
      const user = userEvent.setup();
      const stub = stepDaemon(replies);
      await renderDashboard(stub, OPEN_PATH);
      showIdle(stub);
      await readsDone(stub);

      await user.click(await chatMenu());

      expect(menuItemNames(await screen.findByRole("menu"))).toEqual(["Restart research", "Mark as not active"]);
    });

    it("has no Complete task while the tasks of the project do not read", async () => {
      const user = userEvent.setup();
      const stub = lastStepDaemon({ [LISTING_PATH]: BROKEN });
      await renderDashboard(stub, OPEN_PATH);
      showIdle(stub);
      await readsDone(stub);

      await user.click(await chatMenu());

      expect(menuItemNames(await screen.findByRole("menu"))).toEqual(["Restart approve", "Mark as not active"]);
    });

    it("is not in the menu of a chat of a project", async () => {
      const user = userEvent.setup();
      const stub = stubDashboard({
        "/chats": pageReply([projectItem("SAGA", 2, 5, { status: { state: "needs-you" } })]),
        [projectChatPath(2)]: successReply(projectChatRecord()),
      });
      await renderDashboard(stub, "/?tag=SAGA&chat=2");

      await user.click(await chatMenu());

      expect(menuItemNames(await screen.findByRole("menu"))).toEqual(["Mark as not active"]);
    });

    it("stays in the menu of a busy chat, disabled with its reason, and is enabled in the open menu when the turn ends", async () => {
      const user = userEvent.setup();
      const stub = stepDaemon();
      await renderDashboard(stub, OPEN_PATH);
      stub.answer(0, { cursor: BUSY_LOG.length, entries: BUSY_LOG });

      const item = await moveItem(user, "Move to approve. Available when the agent stops");
      const menu = screen.getByRole("menu");

      expect(item.getAttribute("aria-disabled")).toBe("true");
      expect(item.textContent).toBe("Move to approveAvailable when the agent stops");
      expect(within(item).getByText("Available when the agent stops").className).toBe("block text-xs text-subtle");
      expect([...item.classList]).toContain("data-[disabled]:text-subtle");
      await user.click(item);
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(moveRequests(stub)).toEqual([]);

      const next = BUSY_LOG.length + 1;
      stub.answer(BUSY_LOG.length, { cursor: next, entries: chatEntries([turnEnd()], next) });

      const enabled = await within(menu).findByRole("menuitem", { name: "Move to approve" });
      expect(enabled.hasAttribute("aria-disabled")).toBe(false);
      expect(enabled.textContent).toBe("Move to approve");
      expect(screen.getByRole("menu")).toBe(menu);
    });

    it("is disabled while the log of the chat loads", async () => {
      const user = userEvent.setup();
      await renderDashboard(stepDaemon(), OPEN_PATH);

      const item = await moveItem(user, "Move to approve. Available when the chat shows");

      expect(item.getAttribute("aria-disabled")).toBe("true");
      expect(item.textContent).toBe(MOVE_WAITING);
    });

    it("is disabled again in the open menu after a reset of the log", async () => {
      const user = userEvent.setup();
      const stub = stepDaemon();
      await renderDashboard(stub, OPEN_PATH);
      showIdle(stub);
      await moveItem(user);
      const menu = screen.getByRole("menu");

      stub.answer(TEXT_LOG.length, { reset: true, cursor: 0 });

      const item = await within(menu).findByRole("menuitem", { name: "Move to approve. Available when the chat shows" });
      expect(item.getAttribute("aria-disabled")).toBe("true");
    });

    it("is not enabled at any time when a busy chat opens after an idle chat", async () => {
      const user = userEvent.setup();
      const record = heldBack();
      const stub = stepDaemon({ [chatPath()]: record.reply });
      const router = await renderDashboard(stub, "/?task=SAGA-3&chat=1");
      stub.answer(0, { cursor: TEXT_LOG.length, entries: [...TEXT_LOG] }, 1);
      await screen.findByRole("textbox", { name: "Message input" });

      await user.click(itemLink("SAGA-3", 2));
      await waitFor(() => {
        expect(router.latestLocation.search.chat).toBe("2");
      });
      const item = await moveItem(user, "Move to approve. Available when the chat shows");
      const menu = screen.getByRole("menu");
      expect(item.getAttribute("aria-disabled")).toBe("true");

      await act(async () => {
        record.answer(successReply(stepChat(2)));
      });
      expect(within(menu).getByRole("menuitem", { name: "Move to approve. Available when the chat shows" })).toBeTruthy();
      stub.answer(0, { cursor: BUSY_LOG.length, entries: BUSY_LOG });

      const busyItem = await within(menu).findByRole("menuitem", { name: "Move to approve. Available when the agent stops" });
      expect(busyItem.getAttribute("aria-disabled")).toBe("true");
    });

    it("is disabled when a chat opens again, until a new read of its record shows its transcript", async () => {
      const user = userEvent.setup();
      const stub = stepDaemon({ [chatPath(1)]: heldBack().reply });
      const router = await renderDashboard(stub, OPEN_PATH);
      showIdle(stub);
      await moveItem(user);
      await user.keyboard("{Escape}");

      await user.click(itemLink("SAGA-3", 1));
      await waitFor(() => {
        expect(router.latestLocation.search.chat).toBe("1");
      });
      stub.replies[chatPath()] = heldBack().reply;
      await user.click(itemLink("SAGA-3", 2));
      await waitFor(() => {
        expect(router.latestLocation.search.chat).toBe("2");
      });

      const item = await moveItem(user, "Move to approve. Available when the chat shows");
      expect(item.getAttribute("aria-disabled")).toBe("true");
    });

    it("shows the failure notice of a refused move, and the item again", async () => {
      const user = userEvent.setup();
      const stub = stepDaemon({ [MOVE]: BROKEN });
      await renderDashboard(stub, OPEN_PATH);
      showIdle(stub);

      await user.click(within(await chooseMove(user)).getByRole("button", { name: "Move" }));

      await waitFor(() => {
        expect(useNoticeStore.getState().notices).toEqual([
          expect.objectContaining({ key: "task-write-failure:SAGA-3", form: "failure", title: "SAGA-3 was not moved to approve" }),
        ]);
      });
      await user.click(await chatMenu());
      expect(menuItemNames(await screen.findByRole("menu"))).toEqual(["Move to approve", "Restart research", "Mark as not active"]);
      expect(spoken()).not.toContain(MOVED);
    });
  });
});

describe("the right-click menu of a row", () => {
  const MARK = `POST ${chatPath()}/inactive`;
  const MARKED = "Chat 2 of SAGA-3 is in Other chats.";
  const [ACME, , OLDER] = ITEMS as [ChatListItem, ChatListItem, ChatListItem];

  function markItem(): Promise<HTMLElement> {
    return screen.findByRole("menuitem", { name: "Mark as not active, chat 2 of SAGA-3" });
  }

  /** The list after chat 2 of SAGA-3 moves to Other chats. */
  function movedRows(): TransportReply {
    return pageReply([ACME, { ...OPEN, status: undefined }, OLDER]);
  }

  it("opens on a right click on an idle row in Active, and its item marks the chat without opening it", async () => {
    const user = userEvent.setup();
    const stub = stubDashboard({ [MARK]: successReply(chatRecord()) });
    const router = await renderDashboard(stub);
    const before = router.state.location.href;
    const row = itemLink("SAGA-3", 2);
    stub.replies["/chats"] = movedRows();

    expect(fireEvent.contextMenu(row)).toBe(false);

    const menu = await screen.findByRole("menu");
    expect(menu.className).toContain("min-w-52");
    expect(row.hasAttribute("data-popup-open")).toBe(true);
    expect([...row.classList]).toEqual(expect.arrayContaining([
      "data-[popup-open]:bg-surface-2",
      "data-[popup-open]:inset-ring-1",
      "data-[popup-open]:inset-ring-graphic",
    ]));
    expect(within(menu).getAllByRole("menuitem")).toEqual([await markItem()]);
    expect((await markItem()).textContent).toBe("Mark as not active");

    await user.click(await markItem());

    await waitFor(() => {
      expect(spoken()).toContain(MARKED);
    });
    expect(spoken()).toContain("Marking chat 2 of SAGA-3 as not active");
    expect(stub.requests.filter(({ method }) => method === "POST")).toEqual([
      { method: "POST", path: `${chatPath()}/inactive`, body: { client: CHAT_CLIENT } },
    ]);
    expect(itemLinks().map((link) => link.getAttribute("data-chat-key"))).toEqual(["ACME-7/1", "SAGA-3/2", "SAGA-3/1"]);
    expect(itemState("SAGA-3", 2)).toBeNull();
    expect(router.state.location.href).toBe(before);
  });

  it.each<[string, ChatListItem[], string, number]>([
    ["a busy row", [{ ...ACME, busy: true }, OPEN, OLDER], "ACME-7", 1],
    ["a row in Other chats", [...ITEMS], "SAGA-3", 1],
  ])("does not open on %s, and leaves the right click to WebKit", async (_name, rows, task, chat) => {
    await renderDashboard(stubDashboard({ "/chats": pageReply(rows) }));

    expect(fireEvent.contextMenu(itemLink(task, chat))).toBe(true);
    await frame();

    expect(screen.queryByRole("menu")).toBeNull();
  });

  it.each<[string, ChatListItem[], string, number]>([
    ["an idle row in Active", [...ITEMS], "SAGA-3", 2],
    ["a busy row", [{ ...ACME, busy: true }, OPEN, OLDER], "ACME-7", 1],
    ["a row in Other chats", [...ITEMS], "SAGA-3", 1],
  ])("is marked for the selection guard on %s", async (_name, rows, task, chat) => {
    await renderDashboard(stubDashboard({ "/chats": pageReply(rows) }));

    expect(itemLink(task, chat).getAttribute("data-no-context-select")).toBe("");
  });

  it("does not open while the mark of its chat is pending", async () => {
    const user = userEvent.setup();
    await renderDashboard(stubDashboard({ [MARK]: heldBack().reply }));
    fireEvent.contextMenu(itemLink("SAGA-3", 2));
    await user.click(await markItem());
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });

    expect(fireEvent.contextMenu(itemLink("SAGA-3", 2))).toBe(true);
    await frame();

    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("does not open the chat on a Control-click", async () => {
    const router = await renderDashboard(stubDashboard());
    const before = router.state.location.href;

    expect(fireEvent.click(itemLink("SAGA-3", 2), { ctrlKey: true })).toBe(false);
    await frame();

    expect(router.state.location.href).toBe(before);
  });

  it("closes when its item goes away while it is open", async () => {
    const stub = stubDashboard();
    await renderDashboard(stub);
    fireEvent.contextMenu(itemLink("SAGA-3", 2));
    await screen.findByRole("menu");

    stub.replies["/chats"] = pageReply([ACME, { ...OPEN, busy: true }, OLDER]);
    await stub.send([LIST_EVENT]);

    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    expect(itemLink("SAGA-3", 2).hasAttribute("data-popup-open")).toBe(false);
  });

  it("keeps the focus on a focused row when its busy changes", async () => {
    const stub = stubDashboard();
    await renderDashboard(stub);
    const row = itemLink("SAGA-3", 2);
    row.focus();

    async function listAgain(rows: readonly ChatListItem[]): Promise<void> {
      const reads = stub.readsOf("/chats");
      stub.replies["/chats"] = pageReply(rows);
      await stub.send([LIST_EVENT]);
      await waitFor(() => {
        expect(stub.readsOf("/chats")).toBeGreaterThan(reads);
      });
      await frame();
    }

    await listAgain([ACME, { ...OPEN, busy: true }, OLDER]);

    expect(document.activeElement).toBe(row);
    expect(itemLink("SAGA-3", 2)).toBe(row);
    expect(fireEvent.contextMenu(row)).toBe(true);

    await listAgain(ITEMS);

    expect(document.activeElement).toBe(row);
    expect(itemLink("SAGA-3", 2)).toBe(row);
    expect(fireEvent.contextMenu(row)).toBe(false);
  });

  it("hands the focus to the next row when the marked chat moves past the loaded pages", async () => {
    stubAnimations();
    const user = userEvent.setup();
    const first = listItem("BETA-41", 1, 5, { status: { state: "needs-you" } });
    const stub = stubDashboard({
      "/chats": pageReply([first, ...LONG], "c1", 30),
      "/chats?after=c1": heldBack().reply,
      "POST /projects/BETA/tasks/BETA-41/chats/1/inactive": successReply(chatRecord({ task: "BETA-41", chat: 1 })),
    });
    await renderDashboard(stub);
    const row = itemLink("BETA-41", 1);
    row.focus();
    stub.replies["/chats"] = pageReply(LONG, "c1", 30, 0);

    fireEvent.contextMenu(row);
    await user.click(await screen.findByRole("menuitem", { name: "Mark as not active, chat 1 of BETA-41" }));

    await waitFor(() => {
      expect(chatList().querySelector('[data-chat-key="BETA-41/1"]')).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(itemLink("BETA-40", 1));
    });
    expect(spoken()).toContain("Chat 1 of BETA-41 is in Other chats.");
  });

  it("opens the failure notice with the line of turn-running when the daemon refuses the mark", async () => {
    const user = userEvent.setup();
    await renderDashboard(stubDashboard({
      [MARK]: refusalReply(409, { kind: "daemon", code: "turn-running", message: "a turn runs" }),
    }));
    fireEvent.contextMenu(itemLink("SAGA-3", 2));

    await user.click(await markItem());

    await waitFor(() => {
      expect(useNoticeStore.getState().notices).toEqual([
        expect.objectContaining({
          key: "chat-write-failure:SAGA/SAGA-3/2:inactive",
          form: "failure",
          title: "Chat 2 of SAGA-3 did not move to Other chats.",
          line: "The agent of chat 2 works or waits for an answer, so the chat stays in Active. "
            + "Mark it again when the agent stops.",
        }),
      ]);
    });
    expect(spoken()).not.toContain(MARKED);
  });
});
