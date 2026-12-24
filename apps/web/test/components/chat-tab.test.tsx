import type { ChatEntry, ChatListItem, FeedEvent, TransportReply } from "@tasma/protocol";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatPlaceText, type ChatPlace } from "../../src/api/queries";
import { LinkMenuKeys } from "../../src/components/link-menu";
import type { PanelTarget } from "../../src/lib/side-panel-targets";
import { useChatDraftStore } from "../../src/store/chat-drafts";
import { useNoticeStore } from "../../src/store/notices";
import { useSidePanelStore } from "../../src/store/side-panel";
import { useUiStore } from "../../src/store/ui";
import { chatPath, chatRecord, eventsPath, projectChatPath, projectChatRecord, projectEventsPath } from "../chat-daemon";
import {
  chatEntries,
  modelOption,
  optionsUpdate,
  PERMISSION_LOG,
  TEXT_FILE,
  turnEnd,
  userMessage,
} from "../chat-fixtures";
import {
  BROKEN,
  chatList,
  ITEMS,
  itemLink,
  menuItemNames,
  missing,
  NOW,
  OPEN,
  OPEN_PATH,
  pageReply,
  projectItem,
  renderDashboard,
  stubDashboard,
  stubLayout,
} from "../dashboard-fixtures";
import { stubAnimations, stubScrollIntoView, stubThreadDom, successReply, taskEvent } from "../helpers";
import { pressPickerKey } from "../picker-keys";
import { stubWindowWidth } from "../setup/match-media";
import { frame } from "../setup/notice-store";
import { CART, MAIN, noPanel, openTabs, panel, stubInert, tab, tabNames } from "../side-panel-fixtures";
import { spoken } from "../update-fixtures";
import { FakeRecognition, installSpeech, removeSpeech } from "../voice-fixtures";

const SECOND: ChatPlace = { ...MAIN, chat: 1 };
const PROJECT_CHAT: ChatPlace = { tag: "SAGA", task: undefined, chat: 5 };
const CHAT_TAB: PanelTarget = { kind: "chat", chat: SECOND };
const PROJECT_TAB: PanelTarget = { kind: "chat", chat: PROJECT_CHAT };

const SECOND_ITEM = "/chats/SAGA-3/1";
const PROJECT_ITEM = "/projects/SAGA/chats/5/item";
const SECOND_NAME = "SAGA-3 chat 1";
const MAIN_NAME = "SAGA-3 chat 2";

const SECOND_EVENT: FeedEvent = { kind: "chat", tag: "SAGA", task: "SAGA-3", chat: 1, step: "dev:research", state: "needs-you" };

const WIDE = 1680;
/** The list hides beside a panel. */
const NO_LIST = 1100;
/** The panel covers the main chat. */
const COVERS = 800;

type Replies = Record<string, TransportReply | Promise<TransportReply>>;

function secondItem(fields: Partial<ChatListItem> = {}): ChatListItem {
  return { ...ITEMS[2]!, title: "Find the grammar", ...fields };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  stubThreadDom();
  stubLayout();
  stubScrollIntoView();
  stubInert();
  useSidePanelStore.setState({ panels: new Map(), views: new Map(), width: null });
  useUiStore.setState({ sidebarCollapsed: false, autoShrink: "ready" });
  useChatDraftStore.setState(useChatDraftStore.getInitialState());
  useNoticeStore.setState({ notices: [], announced: [] });
});

afterEach(() => {
  cleanup();
  removeSpeech();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Options = { path?: string; width?: number; tabs?: readonly PanelTarget[]; menuKeys?: boolean };

/** The Chats screen with chat 2 of SAGA-3 open, chat 1 of SAGA-3 and chat 5 of SAGA. */
async function renderChats(
  replies: Replies = {},
  { path = OPEN_PATH, width = WIDE, tabs = [CHAT_TAB], menuKeys = false }: Options = {},
) {
  const size = stubWindowWidth(width);
  const stub = stubDashboard({
    [chatPath()]: successReply(chatRecord({ step: "dev:review", seq: 1 })),
    [chatPath(1)]: successReply(chatRecord({ chat: 1, seq: 1 })),
    [SECOND_ITEM]: successReply(secondItem()),
    [projectChatPath(5)]: successReply(projectChatRecord({ chat: 5, seq: 1 })),
    [PROJECT_ITEM]: successReply(projectItem("SAGA", 5, 3, { status: { state: "needs-you" } })),
    ...replies,
  }, (after, chat) => (chat === 5 ? projectEventsPath(after, chat) : eventsPath(after, chat)));
  stub.hold(0, 1);
  stub.hold(0, 5);
  const router = await renderDashboard(stub, path);
  if (menuKeys) {
    render(<LinkMenuKeys />);
  }
  if (tabs.length > 0) {
    openTabs(tabs);
  }
  await act(async () => {});
  return { size, stub, router, user: userEvent.setup() };
}

type Stub = Awaited<ReturnType<typeof renderChats>>["stub"];

/** Both chats show their transcripts. */
async function showBoth(
  stub: Stub,
  { main = chatEntries([userMessage("Build it"), turnEnd()]), second = chatEntries([userMessage("Find it"), turnEnd()]) }:
  { main?: readonly ChatEntry[]; second?: readonly ChatEntry[] } = {},
): Promise<void> {
  await act(async () => {
    stub.answer(0, { cursor: main.length, entries: [...main] });
    stub.answer(0, { cursor: second.length, entries: [...second] }, 1);
  });
  await waitFor(() => {
    expect(screen.getAllByRole("textbox", { name: "Message input" })).toHaveLength(2);
  });
  await frame();
}

const focused = () => document.activeElement;
const content = () => within(panel()).getByRole("tabpanel");
const inTab = () => within(content());
const mainSection = () => document.querySelector<HTMLElement>("[data-chat-heading]")!.closest("section")!;
const mainHeading = () => document.querySelector<HTMLElement>("[data-chat-heading]")!;
const tabHeading = () => inTab().getByRole("heading", { level: 2 });
const headerLine = () => tabHeading().nextElementSibling?.textContent;
const status = () => content().querySelector('[role="status"]')!.textContent;
const mainChatLink = () => inTab().queryByRole("link", { name: "Open as main chat" });
const fieldIn = (side: HTMLElement) => within(side).getByRole<HTMLTextAreaElement>("textbox", { name: "Message input" });
const secondField = () => fieldIn(content());
const mainField = () => fieldIn(mainSection());
const covered = () => document.querySelector("[data-covered-chat]") !== null;

async function expectFocus(element: () => Element | null): Promise<void> {
  await waitFor(() => {
    expect(focused()).toBe(element());
  });
}

async function expectStatus(text: string): Promise<void> {
  await waitFor(() => {
    expect(status()).toBe(text);
  });
}

describe("the header", () => {
  it("shows the id, the title, the agent, the step, the number and the state of a chat of a task", async () => {
    await renderChats({ [SECOND_ITEM]: successReply(secondItem({ status: { state: "needs-you" } })) });

    await waitFor(() => {
      expect(tabHeading().textContent).toBe("SAGA-3 Find the grammar");
    });
    expect(headerLine()).toBe("Claude · dev:research · Chat 1Needs you");
    expect(tabHeading().tabIndex).toBe(-1);
    expect(tabHeading().hasAttribute("data-chat-heading")).toBe(false);
    expect(within(panel()).getByRole("tabpanel", { name: SECOND_NAME })).toBeTruthy();
    expect(mainHeading().textContent).toBe("SAGA-3 Build the parser");
  });

  it("shows the tag, the title, the agent and the state of a chat of a project", async () => {
    await renderChats({}, { tabs: [PROJECT_TAB] });

    await waitFor(() => {
      expect(tabHeading().textContent).toBe("SAGA Question 5 about SAGA");
    });
    expect(headerLine()).toBe("ClaudeNeeds you");
    expect(tab("SAGA chat 5")).toBeTruthy();
  });

  it("shows only the id while the item is not read", async () => {
    await renderChats({ [SECOND_ITEM]: new Promise(() => {}) });

    expect(tabHeading().textContent).toBe("SAGA-3");
    expect(headerLine()).toBeUndefined();
    expect(mainChatLink()).toBeNull();
  });

  it("follows the state of the chat", async () => {
    const { stub } = await renderChats({ [SECOND_ITEM]: successReply(secondItem({ status: { state: "working" } })) });
    await waitFor(() => {
      expect(headerLine()).toContain("Agent works");
    });

    stub.replies[SECOND_ITEM] = successReply(secondItem({ status: { state: "needs-you" } }));
    await stub.send([SECOND_EVENT]);

    await waitFor(() => {
      expect(headerLine()).toContain("Needs you");
    });
  });
});

describe("the states", () => {
  it("name the chat while it loads, and go away with the transcript", async () => {
    const { stub } = await renderChats();
    expect(status()).toBe(`Loading ${SECOND_NAME}`);
    expect(mainSection().querySelector(':scope > [role="status"]')!.textContent).toBe("Loading the chat");

    await showBoth(stub);

    expect(status()).toBe("");
  });

  it("say that a chat does not exist, with no Open as main chat", async () => {
    await renderChats({ [chatPath(1)]: missing("chat-not-found"), [SECOND_ITEM]: missing("chat-not-found") });

    await expectStatus(`${SECOND_NAME} does not exist.`);
    expect(tabHeading().textContent).toBe("SAGA-3");
    expect(mainChatLink()).toBeNull();
    expect(inTab().queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("have Try again for a record that cannot be read, which gives its focus to the heading of the tab", async () => {
    const { stub, user } = await renderChats({ [chatPath(1)]: BROKEN });
    await expectStatus(`${SECOND_NAME} cannot be read.`);

    stub.replies[chatPath(1)] = successReply(chatRecord({ chat: 1, seq: 1 }));
    await user.click(inTab().getByRole("button", { name: "Try again" }));

    await expectStatus(`Loading ${SECOND_NAME}`);
    expect(focused()).toBe(tabHeading());
  });

  it("say that Tasma tries again after the log failed two times", async () => {
    const { stub } = await renderChats();
    await act(async () => {
      stub.refuse(0, 1);
    });

    await waitFor(() => {
      expect(status()).toBe(`${SECOND_NAME} cannot be read now. Tasma tries again.`);
    }, { timeout: 4_000 });
  });

  it("follow a chat that is deleted while its tab is open, and the focus goes from the link to the heading", async () => {
    const { stub } = await renderChats();
    await waitFor(() => {
      expect(mainChatLink()).not.toBeNull();
    });
    await showBoth(stub);
    mainChatLink()!.focus();

    stub.replies[chatPath(1)] = missing("chat-not-found");
    stub.replies[SECOND_ITEM] = missing("chat-not-found");
    await stub.send([taskEvent("SAGA-3", "deleted")]);

    await expectStatus(`${SECOND_NAME} does not exist.`);
    await waitFor(() => {
      expect(mainChatLink()).toBeNull();
    });
    expect(focused()).toBe(tabHeading());
  });
});

describe("two live chats", () => {
  const MESSAGES = (chat: number) => `POST ${chatPath(chat)}/messages`;

  it("keep the text of each composer in its own chat, also after a visit to another tab", async () => {
    const { stub, user } = await renderChats({}, { tabs: [CART, CHAT_TAB] });
    await showBoth(stub);
    await user.type(mainField(), "for the main chat");
    await user.type(secondField(), "for the second chat");
    expect(mainField().value).toBe("for the main chat");

    await user.click(tab("cart.ts"));
    expect(screen.getAllByRole("textbox", { name: "Message input" })).toHaveLength(1);
    await user.click(tab(SECOND_NAME));

    await waitFor(() => {
      expect(secondField().value).toBe("for the second chat");
    });
    expect(mainField().value).toBe("for the main chat");
  });

  it("send each message to its own chat", async () => {
    const { stub, user } = await renderChats({
      [MESSAGES(1)]: successReply(chatRecord({ chat: 1 })),
      [MESSAGES(2)]: successReply(chatRecord()),
    });
    await showBoth(stub);
    const sent = () => stub.requests.filter(({ method }) => method === "POST").map(({ path }) => path);

    await user.type(secondField(), "Go on{Enter}");
    await waitFor(() => {
      expect(sent()).toEqual([`${chatPath(1)}/messages`]);
    });

    await user.type(mainField(), "Go on{Enter}");
    await waitFor(() => {
      expect(sent()).toEqual([`${chatPath(1)}/messages`, `${chatPath(2)}/messages`]);
    });
  });

  it("answer a request of the second chat there, and the main chat gets no answer", async () => {
    const answer = `${chatPath(1)}/permissions/r1`;
    const { stub, user } = await renderChats({ [`POST ${answer}`]: successReply(chatRecord({ chat: 1 })) });
    const open = PERMISSION_LOG.slice(0, PERMISSION_LOG.findIndex(({ event }) => event.kind === "permission") + 1);
    await showBoth(stub, { main: open, second: open });

    const group = inTab().getByRole("group", { name: "Claude asks for permission pnpm build" });
    await user.click(within(group).getAllByRole("button")[0]!);

    await waitFor(() => {
      expect(stub.requests.filter(({ method }) => method === "POST").map(({ path }) => path)).toEqual([answer]);
    });
  });

  it("open a picker with its key in the chat that has the focus", async () => {
    const { stub } = await renderChats();
    const log = chatEntries([userMessage("Build it"), optionsUpdate(modelOption("default")), turnEnd()]);
    await showBoth(stub, { main: log, second: log });
    secondField().focus();

    pressPickerKey("I");

    await waitFor(() => {
      expect(inTab().getByRole("button", { name: /^Model: / }).getAttribute("aria-expanded")).toBe("true");
    });
    expect(within(mainSection()).getByRole("button", { name: /^Model: /, hidden: true }).getAttribute("aria-expanded")).toBe("false");
  });
});

describe("the words of two chats", () => {
  /** A turn of the agent ends in both chats. */
  async function endTurns(stub: Stub, chats: readonly number[]): Promise<void> {
    await act(async () => {
      for (const chat of chats) {
        stub.answer(1, { cursor: 2, entries: chatEntries([turnEnd()], 2) }, chat);
      }
    });
    await frame();
  }

  const RUNNING = chatEntries([userMessage("Build it")]);

  it("start with the name of their chat, and the open of the tab says no old message", async () => {
    const { stub } = await renderChats();
    await showBoth(stub, { main: RUNNING, second: RUNNING });
    expect(spoken()).toEqual([`${SECOND_NAME} opened in the side panel`]);

    await endTurns(stub, [1, 2]);

    expect(spoken().slice(1).toSorted()).toEqual([
      `${SECOND_NAME}: Claude finished the turn`,
      `${MAIN_NAME}: Claude finished the turn`,
    ]);
  });

  it("have no name while one chat shows", async () => {
    const { stub, user } = await renderChats();
    await showBoth(stub, { main: RUNNING, second: RUNNING });
    await user.click(within(panel()).getByRole("button", { name: "Hide side panel" }));

    await endTurns(stub, [2]);

    expect(spoken()).toEqual([`${SECOND_NAME} opened in the side panel`, "Claude finished the turn"]);
  });

  it("leave the main chat and the second chat out of the words of the list, and keep a chat in a tab that is not active", async () => {
    const working = { state: "working" } as const;
    const rows = (state: ChatListItem["status"]) => pageReply([
      { ...OPEN, status: state! },
      secondItem({ status: state! }),
      projectItem("SAGA", 5, 100, { status: state! }),
    ]);
    const { stub } = await renderChats({ "/chats": rows(working) }, { tabs: [PROJECT_TAB, CHAT_TAB] });

    stub.replies["/chats"] = rows({ state: "needs-you" });
    await stub.send([SECOND_EVENT]);

    await waitFor(() => {
      expect(spoken()).toContain("Chat 5 of SAGA needs you");
    });
    expect(spoken()).not.toContain("SAGA-3 needs you");
  });
});

describe("Open in side panel in the menu of a row", () => {
  const OPEN_NAME = "Open in side panel, chat 1 of SAGA-3";

  async function rowMenu(row: HTMLElement): Promise<HTMLElement> {
    fireEvent.contextMenu(row);
    return screen.findByRole("menu");
  }

  function panelTabs(): readonly PanelTarget[] | undefined {
    return useSidePanelStore.getState().panels.get(chatPlaceText(MAIN))?.tabs;
  }

  it("opens the chat in a tab beside the main chat, which does not load again, and the focus stays on the row", async () => {
    const { stub, router, user } = await renderChats({}, { tabs: [] });
    const { href } = router.state.location;
    const heading = mainHeading();
    const reads = stub.readsOf(chatPath(2));
    const row = itemLink("SAGA-3", 1);
    row.focus();

    const menu = await rowMenu(row);
    expect(menuItemNames(menu)).toEqual(["Open in side panel"]);
    await user.click(within(menu).getByRole("menuitem", { name: OPEN_NAME }));

    await waitFor(() => {
      expect(tabNames()).toEqual([SECOND_NAME]);
    });
    expect(router.state.location.href).toBe(href);
    expect(mainHeading()).toBe(heading);
    expect(stub.readsOf(chatPath(2))).toBe(reads);
    expect(focused()).toBe(row);
    await frame();
    expect(spoken()).toEqual([`${SECOND_NAME} opened in the side panel`]);
  });

  it("makes the tab of a chat active when it has one", async () => {
    const { user } = await renderChats({}, { tabs: [CHAT_TAB, CART] });
    expect(tab("cart.ts").getAttribute("aria-selected")).toBe("true");

    await user.click(within(await rowMenu(itemLink("SAGA-3", 1))).getByRole("menuitem", { name: OPEN_NAME }));

    await waitFor(() => {
      expect(tab(SECOND_NAME).getAttribute("aria-selected")).toBe("true");
    });
    expect(panelTabs()).toEqual([CHAT_TAB, CART]);
  });

  it("is the first item, before Rename and Mark as not active", async () => {
    await renderChats({
      "/chats": pageReply([OPEN, projectItem("SAGA", 5, 6, { status: { state: "needs-you" } })]),
    }, { tabs: [] });

    const menu = await rowMenu(itemLink("SAGA", 5));

    expect(menuItemNames(menu)).toEqual(["Open in side panel", "Rename", "Mark as not active"]);
    expect(within(menu).getByRole("menuitem", { name: "Open in side panel, chat 5 of SAGA" })).toBeTruthy();
  });

  it("is not on the row of the main chat", async () => {
    await renderChats({}, { tabs: [] });

    expect(menuItemNames(await rowMenu(itemLink("SAGA-3", 2)))).toEqual(["Mark as not active"]);
  });

  it.each([["no main chat", "/"], ["the New chat view", "/?new=1"]])("does not show with %s", async (_name, path) => {
    await renderChats({}, { path, tabs: [] });

    expect(fireEvent.contextMenu(itemLink("SAGA-3", 1))).toBe(true);
    expect(menuItemNames(await rowMenu(itemLink("SAGA-3", 2)))).toEqual(["Mark as not active"]);
  });

  it("closes the open menu when it comes or goes", async () => {
    const { router } = await renderChats({}, { path: "/", tabs: [] });
    await rowMenu(itemLink("SAGA-3", 2));

    for (const chat of ["1", undefined]) {
      await act(async () => {
        await router.navigate({ to: "/", search: chat === undefined ? {} : { task: "SAGA-3", chat } });
      });
      await waitFor(() => {
        expect(screen.queryByRole("menu")).toBeNull();
      });
      if (chat !== undefined) {
        expect(menuItemNames(await rowMenu(itemLink("SAGA-3", 2)))).toEqual(["Open in side panel", "Mark as not active"]);
      }
    }
  });

  it("holds no later result of another menu after the row marks its chat", async () => {
    const { user } = await renderChats({ [`POST ${chatPath(2)}/inactive`]: successReply(chatRecord()) }, { path: "/?task=SAGA-3&chat=1", tabs: [] });
    await user.click(within(await rowMenu(itemLink("SAGA-3", 2))).getByRole("menuitem", { name: /^Mark as not active/ }));
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });

    await user.click(within(await rowMenu(itemLink("ACME-7", 1))).getByRole("menuitem", { name: /^Open in side panel/ }));

    await waitFor(() => {
      expect(tabNames()).toEqual(["ACME-7 chat 1"]);
    });
  });

  describe("with the keyboard", () => {
    function stubBox(row: HTMLElement): [number, number][] {
      const points: [number, number][] = [];
      vi.spyOn(row, "getClientRects").mockReturnValue(
        [DOMRect.fromRect({ x: 20, y: 100, width: 280, height: 79 })] as unknown as DOMRectList,
      );
      row.addEventListener("contextmenu", (event) => {
        points.push([event.clientX, event.clientY]);
      });
      return points;
    }

    it("opens the menu below the row with Control-Return, and the item opens the tab", async () => {
      const { router, user } = await renderChats({}, { tabs: [] });
      const { href } = router.state.location;
      const row = itemLink("SAGA-3", 1);
      const points = stubBox(row);
      expect(row.getAttribute("aria-keyshortcuts")).toBe("Control+Enter");
      row.focus();

      await user.keyboard("{Control>}{Enter}{/Control}");

      const menu = await screen.findByRole("menu");
      // The menu shows 5px above the point.
      expect(points).toEqual([[20, 184]]);
      await waitFor(() => {
        expect(menu.contains(focused())).toBe(true);
      });
      await user.keyboard("{ArrowDown}");
      await expectFocus(() => within(menu).getByRole("menuitem", { name: OPEN_NAME }));
      await user.keyboard("{Enter}");
      await waitFor(() => {
        expect(tabNames()).toEqual([SECOND_NAME]);
      });
      expect(focused()).toBe(row);
      expect(router.state.location.href).toBe(href);
    });

    it("does nothing on a row with no item", async () => {
      const { router, user } = await renderChats({}, { path: "/", tabs: [], menuKeys: true });
      const { href } = router.state.location;
      const row = itemLink("SAGA-3", 1);
      const points = stubBox(row);
      expect(row.hasAttribute("aria-keyshortcuts")).toBe(false);
      row.focus();

      await user.keyboard("{Control>}{Enter}{/Control}");
      await frame();

      expect(points).toEqual([]);
      expect(screen.queryByRole("menu")).toBeNull();
      expect(router.state.location.href).toBe(href);
      expect(fireEvent.contextMenu(row)).toBe(true);
    });

    it("opens the menu below the row for the show-menu action of VoiceOver", async () => {
      await renderChats({}, { tabs: [], menuKeys: true });
      const row = itemLink("SAGA-3", 1);
      const points = stubBox(row);
      row.focus();

      fireEvent.contextMenu(row, { clientX: 150, clientY: 140 });

      expect(await screen.findByRole("menuitem", { name: OPEN_NAME })).toBeTruthy();
      expect(points).toEqual([[20, 184]]);
    });
  });

  it("gives the focus of the list that the tab hides to the heading of the main chat, or to the active tab when the panel covers it", async () => {
    const { size, user } = await renderChats({}, { width: NO_LIST, tabs: [] });
    const row = itemLink("SAGA-3", 1);
    row.focus();
    await user.click(within(await rowMenu(row)).getByRole("menuitem", { name: OPEN_NAME }));

    await waitFor(() => {
      expect(screen.queryByRole("list", { name: "Chats" })).toBeNull();
    });
    expect(covered()).toBe(false);
    await expectFocus(mainHeading);

    size.set(COVERS);
    expect(covered()).toBe(true);
    await expectFocus(() => tab(SECOND_NAME));
  });
});

describe("Open as main chat", () => {
  async function openAsMain({ router, user }: Pick<Awaited<ReturnType<typeof renderChats>>, "router" | "user">): Promise<void> {
    await waitFor(() => {
      expect(mainChatLink()).not.toBeNull();
    });
    mainChatLink()!.focus();
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(router.state.location.search.chat).not.toBe("2");
    });
  }

  it("replaces the address, keeps the filter and the draft, and gives the focus to the heading of the main chat", async () => {
    const { stub, router, user } = await renderChats(
      { "/chats?project=SAGA": pageReply([OPEN, secondItem()]) },
      { path: `${OPEN_PATH}&project=SAGA`, tabs: [CART, CHAT_TAB] },
    );
    await showBoth(stub);
    await user.type(secondField(), "for the second chat");
    const { length } = router.history;

    await openAsMain({ router, user });

    expect(router.state.location.search).toEqual({ project: "SAGA", task: "SAGA-3", chat: "1" });
    expect(router.history.length).toBe(length);
    expect(noPanel()).toBe(true);
    await expectFocus(mainHeading);
    await waitFor(() => {
      expect(mainField().value).toBe("for the second chat");
    });

    await user.click(itemLink("SAGA-3", 2));
    await waitFor(() => {
      expect(tabNames()).toEqual(["cart.ts", SECOND_NAME]);
    });
  });

  it("opens a chat of a project by its tag", async () => {
    const { router, user } = await renderChats({}, { tabs: [PROJECT_TAB] });

    await openAsMain({ router, user });

    expect(router.state.location.search).toEqual({ tag: "SAGA", chat: "5" });
  });

  it("gives the focus to the active tab of the new main chat when its panel covers it", async () => {
    const { router, user } = await renderChats({}, { width: COVERS });
    openTabs([CART], SECOND);

    await openAsMain({ router, user });

    expect(covered()).toBe(true);
    await expectFocus(() => tab("cart.ts"));
  });

  it("does nothing on a Control-click", async () => {
    const { router } = await renderChats();
    const { href } = router.state.location;
    await waitFor(() => {
      expect(mainChatLink()).not.toBeNull();
    });

    expect(fireEvent.click(mainChatLink()!, { ctrlKey: true })).toBe(false);
    expect(router.state.location.href).toBe(href);
  });
});

describe("voice input in two chats", () => {
  const voiceButton = (side: HTMLElement) => within(side).getByRole("button", { name: "Voice input" });

  it("moves to the chat whose button is pressed, and text typed in the other chat changes nothing", async () => {
    installSpeech();
    const { stub, user } = await renderChats();
    await showBoth(stub);
    fireEvent.click(voiceButton(mainSection()));
    const first = FakeRecognition.last();
    act(() => {
      first.audioStart();
      first.results([{ text: "check", final: false }]);
    });
    await user.type(secondField(), "typed");
    act(() => {
      first.results([{ text: "check the page", final: false }]);
    });
    expect(mainField().value).toBe("check the page");
    expect(secondField().value).toBe("typed");

    fireEvent.click(voiceButton(content()));

    expect(first.aborted).toBe(true);
    expect(voiceButton(mainSection()).getAttribute("aria-pressed")).toBe("false");
    expect(voiceButton(content()).getAttribute("aria-pressed")).toBe("true");
    act(() => {
      FakeRecognition.last().audioStart();
      FakeRecognition.last().results([{ text: "the header", final: true }]);
    });
    expect(mainField().value).toBe("check the page");
    expect(secondField().value).toBe("typed the header");
  });

  it("ends with Open as main chat and keeps its words", async () => {
    installSpeech();
    const { stub, user } = await renderChats();
    await showBoth(stub);
    fireEvent.click(voiceButton(content()));
    const recording = FakeRecognition.last();
    act(() => {
      recording.audioStart();
      recording.results([{ text: "check the page", final: false }]);
    });

    await user.click(mainChatLink()!);

    await waitFor(() => {
      expect(noPanel()).toBe(true);
    });
    expect(recording.aborted).toBe(true);
    await waitFor(() => {
      expect(mainField().value).toBe("check the page");
    });
  });
});

describe("the focus", () => {
  it("goes from a request that leaves to the composer of the second chat", async () => {
    const open = PERMISSION_LOG.slice(0, PERMISSION_LOG.findIndex(({ event }) => event.kind === "permission") + 1);
    const { stub } = await renderChats();
    await showBoth(stub, { second: open });
    inTab().getByRole("group", { name: "Claude asks for permission pnpm build" }).querySelector("button")!.focus();

    await act(async () => {
      stub.answer(open.length, {
        cursor: open.length + 1,
        entries: chatEntries([{ kind: "permission-resolved", request: "r1", outcome: { outcome: "cancelled" } }], open.length + 1),
      }, 1);
    });

    await expectFocus(secondField);
  });

  it.each([["beside", WIDE], ["over", COVERS]])("goes back to the picker of the second chat when its menu closes %s the main chat", async (_name, width) => {
    const { stub, user } = await renderChats({}, { width });
    const log = chatEntries([userMessage("Build it"), optionsUpdate(modelOption("default")), turnEnd()]);
    await showBoth(stub, { main: log, second: log });
    const picker = inTab().getByRole("button", { name: /^Model: / });
    await user.click(picker);
    await waitFor(() => {
      expect(focused()!.closest('[role="menu"]')).not.toBeNull();
    });

    await user.keyboard("{Escape}");

    await expectFocus(() => picker);
  });

  it.each<[string, number, () => HTMLElement]>([
    ["second", 1, tabHeading],
    ["main", 2, mainHeading],
  ])("goes to the heading of the %s chat when the dialog of its file closes after the file left", async (_name, chat, element) => {
    stubAnimations();
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("Build failed.\n")));
    const { stub, user } = await renderChats();
    const log = chatEntries([{ kind: "user", text: "Read the log", client: "web-1", files: [TEXT_FILE] }, turnEnd()]);
    await showBoth(stub, chat === 1 ? { second: log } : { main: log });
    await user.click(await screen.findByRole("button", { name: "Open checkout.log" }));
    const close = await screen.findByRole("button", { name: "Close" });
    await expectFocus(() => close);

    await act(async () => {
      stub.answer(2, { reset: true, cursor: 0 }, chat);
    });

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await expectFocus(element);
  });

  it("does not move when the tab opens", async () => {
    await renderChats({}, { tabs: [] });
    mainHeading().focus();
    openTabs([CHAT_TAB]);
    await frame();

    expect(focused()).toBe(mainHeading());
    expect(chatList()).toBeTruthy();
  });
});
