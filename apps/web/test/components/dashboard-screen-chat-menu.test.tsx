import type { Chat, ChatListItem, FeedEvent, TaskEntry, TransportReply } from "@tasma/protocol";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_CLIENT, taskWriteOptions } from "../../src/api/mutations";
import { ICON_BUTTON_CLASS } from "../../src/components/control-classes";
import { STEP_ACTION_SELECTOR } from "../../src/lib/step-action";
import { useNoticeStore } from "../../src/store/notices";
import { useSidePanelStore } from "../../src/store/side-panel";
import { chatPath, chatRecord, projectChatPath, projectChatRecord } from "../chat-daemon";
import { chatEntries, TEXT_LOG, turnEnd, userMessage } from "../chat-fixtures";
import {
  BROKEN,
  chatHeading,
  chatList,
  itemLink,
  itemLinks,
  ITEMS,
  itemState,
  LIST_EVENT,
  listItem,
  LONG,
  menuItemNames,
  NOW,
  OPEN_PATH,
  OPEN,
  pageReply,
  projectItem,
  renderDashboard,
  stubDashboard,
  stubLayout,
  type DashboardStub,
} from "../dashboard-fixtures";
import { FULL_SKIPPED, heldBack, refusalReply, startOf, stubAnimations, stubScrollIntoView, stubThreadDom, successReply } from "../helpers";
import { stubWindowWidth } from "../setup/match-media";
import { frame } from "../setup/notice-store";
import { CART, CHANGES, openTabs, stubInert, tab } from "../side-panel-fixtures";
import { READY } from "../start-agents-fixtures";
import { CHATS_PATH } from "../task-chats-daemon";
import { DOCS_WORKFLOW, frontmatter, LISTING_PATH, listing, TASK_PATH, task } from "../task-screen-fixtures";
import { spoken } from "../update-fixtures";

vi.mock("../../src/components/side-panel-kinds", async () => ({
  PANEL_KINDS: (await import("../side-panel-fixtures")).TEST_KINDS,
}));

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

  describe("while the side panel starts to cover the chat", () => {
    beforeEach(() => {
      stubInert();
      stubScrollIntoView();
    });

    afterEach(() => {
      cleanup();
      useSidePanelStore.setState({ panels: new Map() });
    });

    async function renderBeside() {
      const size = stubWindowWidth(880);
      const stub = stepDaemon();
      const router = await renderDashboard(stub, OPEN_PATH);
      openTabs([CART, CHANGES]);
      return { size, stub, router, user: userEvent.setup() };
    }

    async function expectNewChat(router: Awaited<ReturnType<typeof renderDashboard>>): Promise<void> {
      await waitFor(() => {
        expect(router.latestLocation.search).toEqual({ task: "SAGA-3", chat: "3" });
      });
      await waitFor(() => {
        expect(chatHeading().nextElementSibling?.textContent).toBe("Claude · research · Chat 3");
      });
      expect(document.activeElement).toBe(chatHeading());
    }

    it("selects the new chat when the panel covers the chat during the request", async () => {
      const { size, stub, router, user } = await renderBeside();
      const send = await restartHeld(user, stub);
      size.set(800);
      await waitFor(() => {
        expect(document.activeElement).toBe(tab("Changes"));
      });

      await send(addChat3(stub));

      await expectNewChat(router);
    });

    it("selects the new chat when the panel covers the chat under the dialog", async () => {
      const { size, stub, router, user } = await renderBeside();
      const { reply, answer } = heldBack();
      stub.replies[START] = reply;
      const dialog = await chooseRestart(user);
      size.set(800);
      await user.click(within(dialog).getByRole("button", { name: "Restart" }));
      await waitFor(() => {
        expect(document.activeElement).toBe(tab("Changes"));
      });

      await act(async () => {
        answer(addChat3(stub));
      });

      await expectNewChat(router);
    });

    it.each<[string, number, () => HTMLElement]>([
      ["in the content of the panel", 800, () => screen.getByRole("textbox", { name: "Note" })],
      ["on the active tab beside the chat", 880, () => tab("Changes")],
    ])("keeps the old chat when the focus is %s", async (_name, width, element) => {
      const { size, stub, router, user } = await renderBeside();
      const send = await restartHeld(user, stub);
      size.set(width);
      await frame();
      element().focus();

      await send(addChat3(stub));

      await waitFor(() => {
        expect(spoken()).toContain(RESTARTED);
      });
      expect(router.latestLocation.search.chat).toBe("2");
      expect(document.activeElement).toBe(element());
    });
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

      expect(menuItemNames(await screen.findByRole("menu"))).toEqual(["Rename", "Mark as not active"]);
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
