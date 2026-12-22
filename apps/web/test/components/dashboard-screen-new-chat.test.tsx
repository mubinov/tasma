import type { AnyChatListItem, ChatListItem, ChatStatus, FeedEvent, ProjectChatListItem, TransportReply } from "@tasma/protocol";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SCROLL_TO_TOP_CLASS } from "../../src/components/control-classes";
import { useChatDraftStore } from "../../src/store/chat-drafts";
import { useUiStore } from "../../src/store/ui";
import { chatPath, projectChatRecord, projectEventsPath } from "../chat-daemon";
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
  missing,
  navigateSearch,
  NEEDS_YOU,
  newChatButton,
  noticeRoom,
  NOW,
  OPEN_PATH,
  OPEN,
  pageReply,
  projectFilter,
  projectItem,
  recordFocus,
  renderDashboard,
  scrollableList,
  searchField,
  START_LOG,
  START_POST,
  START_RECORD,
  startDaemon,
  stubDashboard,
  stubLayout,
  type DashboardStub,
} from "../dashboard-fixtures";
import { heldBack, refusalReply, stubThreadDom, successReply } from "../helpers";
import { stubWindowWidth } from "../setup/match-media";
import { frame } from "../setup/notice-store";
import { spoken } from "../update-fixtures";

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
