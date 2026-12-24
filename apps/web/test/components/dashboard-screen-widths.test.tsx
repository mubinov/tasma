import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import type { ChatPlace } from "../../src/api/queries";
import { UpdateEvents } from "../../src/components/update-events";
import { focusChatHeading, focusInView } from "../../src/lib/focus-in-view";
import { useSidePanelStore } from "../../src/store/side-panel";
import { useUiStore } from "../../src/store/ui";
import { chatPath, chatRecord, projectChatPath, projectChatRecord } from "../chat-daemon";
import { chatEntries, TEXT_FILE, turnEnd } from "../chat-fixtures";
import {
  backLink,
  chatHeading,
  chatList,
  itemLink,
  listItem,
  NOW,
  OPEN_PATH,
  pageReply,
  projectItem,
  renderDashboard,
  stubDashboard,
  stubLayout,
} from "../dashboard-fixtures";
import { stubScrollIntoView, stubThreadDom, successReply } from "../helpers";
import { stubWindowWidth } from "../setup/match-media";
import { CART, CHANGES, closeButton, edge, MAIN, noPanel, openTabs, panel, README, setWidths, stubInert, tab } from "../side-panel-fixtures";
import { AVAILABLE, resetUpdateUi, stubApp } from "../update-fixtures";

vi.mock("../../src/components/side-panel-kinds", async () => ({
  PANEL_KINDS: (await import("../side-panel-fixtures")).TEST_KINDS,
}));

const OTHER: ChatPlace = { tag: "SAGA", task: "SAGA-3", chat: 1 };

const PROJECT_CHAT: ChatPlace = { tag: "SAGA", task: undefined, chat: 5 };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  window.localStorage.clear();
  stubThreadDom();
  stubLayout();
  stubScrollIntoView();
  stubInert();
  useSidePanelStore.setState({ panels: new Map(), width: null });
  useUiStore.setState({ sidebarCollapsed: false, autoShrink: "ready" });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function renderAt(width: number, path = OPEN_PATH) {
  const size = stubWindowWidth(width);
  const stub = stubDashboard({ [chatPath(1)]: successReply(chatRecord({ chat: 1 })) });
  const router = await renderDashboard(stub, path);
  return { size, stub, router, user: userEvent.setup() };
}

type Router = Awaited<ReturnType<typeof renderAt>>["router"];

async function goTo(router: Router, search: { task?: string; chat?: string }): Promise<void> {
  await act(async () => {
    await router.navigate({ to: "/", search });
  });
}

const focused = () => document.activeElement;

async function expectFocus(element: () => Element | null): Promise<void> {
  await waitFor(() => {
    expect(focused()).toBe(element());
  });
}

const listShows = () => screen.queryByRole("list", { name: "Chats" }) !== null;

const covered = () => chatSection().closest("[inert]") !== null;

/** Also while it is inert. */
function chatSection(): HTMLElement {
  return document.querySelector<HTMLElement>("[data-chat-heading]")!.closest("section")!;
}

function heading(): HTMLElement {
  return document.querySelector<HTMLElement>("[data-chat-heading]")!;
}

const sidebarButton = (name: "Expand" | "Collapse") => screen.getByRole("button", { name: `${name} sidebar` });

const hideButton = () => within(panel()).getByRole("button", { name: "Hide side panel" });

describe("the navigation", () => {
  it("shrinks with the first open panel, saves nothing, and keeps the list mounted", async () => {
    const { size, router } = await renderAt(1280);
    const list = chatList();
    openTabs([CART]);
    expect(sidebarButton("Expand").getAttribute("aria-expanded")).toBe("false");
    expect(chatList()).toBe(list);
    expect(covered()).toBe(false);
    expect(window.localStorage.getItem("tasma.sidebar")).toBeNull();

    fireEvent.click(hideButton());
    expect(sidebarButton("Expand")).toBeTruthy();
    await goTo(router, { task: "SAGA-3", chat: "1" });
    expect(sidebarButton("Expand")).toBeTruthy();
    size.set(1680);
    expect(sidebarButton("Expand")).toBeTruthy();
    expect(chatList()).toBe(list);
  });

  it("does not change in a window with room for all columns", async () => {
    await renderAt(1680);
    openTabs([CART]);

    expect(sidebarButton("Collapse")).toBeTruthy();
    expect(listShows()).toBe(true);
  });

  it("stays wide after Expand on this visit, and shrinks again on the next", async () => {
    const { router, user } = await renderAt(1280);
    openTabs([CART]);
    await user.click(sidebarButton("Expand"));
    expect(focused()).toBe(sidebarButton("Collapse"));
    expect(listShows()).toBe(false);
    expect(covered()).toBe(false);

    await act(async () => {
      await router.navigate({ to: "/settings" });
    });
    expect(sidebarButton("Collapse")).toBeTruthy();
    await goTo(router, { task: "SAGA-3", chat: "2" });
    expect(sidebarButton("Expand")).toBeTruthy();
    expect(listShows()).toBe(true);

    await act(async () => {
      await router.navigate({ to: "/settings" });
    });
    expect(sidebarButton("Collapse")).toBeTruthy();
  });
});

describe("the screen", () => {
  const BESIDE_ICONS = ["absolute", "right-0", "left-[max(--spacing(16),var(--title-controls))]"];

  const besideIcons = () => {
    const { classList } = screen.getByRole("heading", { level: 1 }).parentElement!;
    return BESIDE_ICONS.every((name) => classList.contains(name));
  };

  /** Tells for each shrink if the screen had its end width at the start, with the content of the tab on the page. */
  function placesAtShrink(): boolean[] {
    const places: boolean[] = [];
    onTestFinished(useUiStore.subscribe(({ autoShrink }, before) => {
      if (autoShrink === "shrunk" && before.autoShrink !== "shrunk") {
        expect(sidebarButton("Collapse")).toBeTruthy();
        expect(within(panel()).getByText("Content of cart.ts")).toBeTruthy();
        places.push(besideIcons());
      }
    }));
    return places;
  }

  it("has its end width before the navigation shrinks, also after a visit to another screen", async () => {
    const { router } = await renderAt(1280);
    const places = placesAtShrink();
    expect(besideIcons()).toBe(false);
    openTabs([CART]);
    expect(places).toEqual([true]);

    await act(async () => {
      await router.navigate({ to: "/settings" });
    });
    await goTo(router, { task: "SAGA-3", chat: "2" });
    expect(places).toEqual([true, true]);
    expect(besideIcons()).toBe(true);
  });

  it("follows the width of the navigation that the user changes", async () => {
    const { user } = await renderAt(1680);
    openTabs([CART]);
    expect(besideIcons()).toBe(false);

    await user.click(sidebarButton("Collapse"));
    expect(besideIcons()).toBe(true);
    await user.click(sidebarButton("Expand"));
    expect(besideIcons()).toBe(false);
  });
});

describe("the chat list", () => {
  it("gives way to the chat and the panel, and Chats leads to it", async () => {
    const { user } = await renderAt(1100);
    openTabs([CART]);
    expect(listShows()).toBe(false);
    expect(covered()).toBe(false);

    await user.click(backLink());
    await waitFor(() => {
      expect(listShows()).toBe(true);
    });
    expect(noPanel()).toBe(true);
    expect(screen.getByText("Select a chat in the list.")).toBeTruthy();
  });

  it("comes back when the panel hides, if it fits with no panel", async () => {
    await renderAt(1100);
    openTabs([CART]);
    fireEvent.click(hideButton());

    expect(listShows()).toBe(true);
  });

  it("gives its focus to the heading of a chat that is not covered", async () => {
    await renderAt(1100);
    itemLink("SAGA-3", 2).focus();
    openTabs([CART]);

    expect(listShows()).toBe(false);
    await expectFocus(chatHeading);
  });

  it("gives its focus to the active tab when the panel covers the chat", async () => {
    const { size } = await renderAt(1680);
    openTabs([CART]);
    itemLink("SAGA-3", 2).focus();
    size.set(800);

    await expectFocus(() => tab("cart.ts"));
  });

  it.each<[string, number, () => HTMLElement]>([
    ["the heading of a chat that is not covered", 1100, chatHeading],
    ["the active tab of a panel that covers the chat", 800, () => tab("cart.ts")],
  ])("gives the focus of the open menu of a row to %s", async (_name, width, element) => {
    const { size } = await renderAt(1680);
    openTabs([CART]);
    fireEvent.contextMenu(itemLink("SAGA-3", 2));
    const menu = await screen.findByRole("menu");
    await waitFor(() => {
      expect(menu.contains(focused())).toBe(true);
    });
    size.set(width);

    expect(listShows()).toBe(false);
    await expectFocus(element);
  });

  it("moves no focus when it hides after the menu of a row closed", async () => {
    const { size, user } = await renderAt(1680);
    openTabs([CART]);
    fireEvent.contextMenu(itemLink("SAGA-3", 2));
    await screen.findByRole("menu");
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    hideButton().focus();
    size.set(1100);

    expect(listShows()).toBe(false);
    expect(focused()).toBe(hideButton());
  });
});

describe("a panel that covers the chat", () => {
  it("keeps the chat mounted and inert, has no edge, and keeps the saved width", async () => {
    const { size } = await renderAt(880);
    useSidePanelStore.setState({ width: 512 });
    openTabs([CART]);
    const section = chatSection();
    const content = within(panel()).getByRole("textbox", { name: "Note" });
    expect(covered()).toBe(false);

    size.set(824);
    expect(covered()).toBe(true);
    expect(chatSection()).toBe(section);
    expect(screen.queryByRole("separator", { name: "Side panel width" })).toBeNull();
    expect(panel().style.width).toBe("");
    expect(within(panel()).getByRole("textbox", { name: "Note" })).toBe(content);

    size.set(825);
    expect(covered()).toBe(false);
    expect(panel().getAttribute("style")).toContain("512px");
    expect(edge()).toBeTruthy();
  });

  it("ends a drag of the edge with no save", async () => {
    Object.defineProperty(HTMLElement.prototype, "setPointerCapture", { configurable: true, value: vi.fn() });
    onTestFinished(() => {
      Reflect.deleteProperty(HTMLElement.prototype, "setPointerCapture");
    });
    const { size } = await renderAt(1680);
    openTabs([CART]);
    setWidths({ panel: 500, container: 1000 });
    fireEvent.pointerDown(edge(), { clientX: 500, button: 0, buttons: 1, pointerId: 1 });
    fireEvent.pointerMove(edge(), { clientX: 460, buttons: 1, pointerId: 1 });
    expect(panel().getAttribute("style")).toContain("540px");

    size.set(800);
    size.set(1680);
    expect(panel().getAttribute("style")).toContain("50%");
    expect(useSidePanelStore.getState().width).toBeNull();
  });
});

describe("the focus", () => {
  it("goes from the chat to the active tab when a tab opens over it", async () => {
    await renderAt(800);
    heading().focus();
    openTabs([CART]);

    await expectFocus(() => tab("cart.ts"));
  });

  it("goes from the chat to the active tab when a resize covers it, and stays there when the chat is free again", async () => {
    const { size } = await renderAt(880);
    openTabs([CART, CHANGES]);
    heading().focus();
    size.set(800);
    await expectFocus(() => tab("Changes"));

    size.set(880);
    expect(focused()).toBe(tab("Changes"));
  });

  it("stays outside the chat when the panel starts to cover it", async () => {
    await renderAt(800);
    sidebarButton("Collapse").focus();
    openTabs([CART]);

    expect(covered()).toBe(true);
    expect(focused()).toBe(sidebarButton("Expand"));
  });

  it.each([["on it", false], ["in its menu", true]])("goes to the active tab from an edge that leaves with the focus %s", async (_name, menu) => {
    const { size, user } = await renderAt(880);
    openTabs([CART]);
    edge().focus();
    if (menu) {
      await user.keyboard("{Enter}");
      await waitFor(() => {
        expect(focused()!.closest('[role="menu"]')).not.toBeNull();
      });
    }
    size.set(800);

    await expectFocus(() => tab("cart.ts"));
  });

  it("goes from the panel to the active tab of the covering panel of a new main chat", async () => {
    const { router } = await renderAt(800);
    openTabs([CART]);
    openTabs([{ kind: "changes", chat: OTHER }], OTHER);
    tab("cart.ts").focus();
    await goTo(router, { task: "SAGA-3", chat: "1" });

    await expectFocus(() => tab("Changes"));
  });

  it("goes from the list to the active tab of the covering panel of a new main chat", async () => {
    const { user } = await renderAt(800, "/");
    openTabs([CART]);
    await user.click(itemLink("SAGA-3", 2));

    await expectFocus(() => tab("cart.ts"));
  });

  it("goes to Show after Hide, and to the active tab after Show", async () => {
    const { user } = await renderAt(800);
    openTabs([CART]);
    await user.click(hideButton());
    expect(covered()).toBe(false);
    const show = screen.getByRole("button", { name: "Show side panel" });
    expect(focused()).toBe(show);

    await user.click(show);
    await expectFocus(() => tab("cart.ts"));
  });

  it("goes to the heading when the last tab closes", async () => {
    const { user } = await renderAt(800);
    openTabs([CART]);
    await user.click(closeButton("cart.ts"));

    expect(focused()).toBe(chatHeading());
  });

  it("stays on the sidebar button when Expand makes the panel cover the chat, and Collapse frees it", async () => {
    const { user } = await renderAt(880);
    openTabs([CART]);
    await user.click(sidebarButton("Expand"));
    expect(covered()).toBe(true);
    expect(focused()).toBe(sidebarButton("Collapse"));

    await user.click(sidebarButton("Collapse"));
    expect(covered()).toBe(false);
    expect(focused()).toBe(sidebarButton("Expand"));
  });

  it("goes to the active tab with a late move to the chat, and stays on an element outside the chat", async () => {
    await renderAt(800);
    openTabs([CART]);
    expect(focused()).toBe(document.body);
    focusChatHeading();
    await expectFocus(() => tab("cart.ts"));

    hideButton().focus();
    focusChatHeading();
    focusInView(chatSection().querySelector("a"));
    await act(async () => {});
    expect(focused()).toBe(hideButton());
  });
});

describe("a popup of the chat that is open when the panel starts to cover it", () => {
  /** A chat of a project, whose Chat menu has Rename. */
  async function renderProjectChat() {
    const size = stubWindowWidth(880);
    const stub = stubDashboard({
      "/chats": pageReply([projectItem("SAGA", 5, 2, { status: { state: "needs-you" } }), listItem("ACME-7", 1, 9)]),
      [projectChatPath(5)]: successReply(projectChatRecord({ chat: 5 })),
    });
    await renderDashboard(stub, "/?tag=SAGA&chat=5");
    openTabs([CART], PROJECT_CHAT);
    return { size, user: userEvent.setup() };
  }

  async function openMenu(user: ReturnType<typeof userEvent.setup>): Promise<HTMLElement> {
    await user.click(await screen.findByRole("button", { name: "Chat menu" }));
    const menu = await screen.findByRole("menu");
    await waitFor(() => {
      expect(menu.contains(focused())).toBe(true);
    });
    return menu;
  }

  it("keeps the focus, and gives it to the active tab when a menu closes", async () => {
    const { size, user } = await renderProjectChat();
    const menu = await openMenu(user);
    size.set(800);
    expect(covered()).toBe(true);
    expect(menu.contains(focused())).toBe(true);

    await user.keyboard("{Escape}");
    await expectFocus(() => tab("cart.ts"));
  });

  it("gives the focus to the active tab when a dialog closes", async () => {
    const { size, user } = await renderProjectChat();
    const menu = await openMenu(user);
    await user.click(within(menu).getByRole("menuitem", { name: "Rename" }));
    const name = await screen.findByRole("textbox", { name: "Name" });
    await expectFocus(() => name);
    size.set(800);
    expect(focused()).toBe(name);

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await expectFocus(() => tab("cart.ts"));
  });

  it("gives the focus to a dialog that an item of the menu opens, and then to the active tab", async () => {
    const { size, user } = await renderProjectChat();
    const menu = await openMenu(user);
    size.set(800);
    await user.click(within(menu).getByRole("menuitem", { name: "Rename" }));
    const name = await screen.findByRole("textbox", { name: "Name" });
    await expectFocus(() => name);
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    expect(focused()).toBe(name);

    await user.keyboard("{Escape}");
    await expectFocus(() => tab("cart.ts"));
  });

  it("gives the focus to the active tab when the dialog of an attachment closes", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response("Build failed.\n")));
    const { size, stub, user } = await renderAt(880);
    openTabs([CART], MAIN);
    await act(async () => {
      stub.answer(0, { cursor: 2, entries: chatEntries([{ kind: "user", text: "Read the log", client: "web-1", files: [TEXT_FILE] }, turnEnd()]) });
    });
    await user.click(await screen.findByRole("button", { name: "Open checkout.log" }));
    const close = await screen.findByRole("button", { name: "Close" });
    await expectFocus(() => close);
    size.set(800);
    expect(focused()).toBe(close);

    await user.click(close);
    await expectFocus(() => tab("cart.ts"));
  });

  it("does not move a focus that was not in the popup", async () => {
    await renderAt(800);
    openTabs([CART]);
    const popup = document.createElement("div");
    document.body.append(popup);
    await act(async () => {});
    popup.remove();
    await act(async () => {});

    expect(focused()).toBe(document.body);
  });

  it("leaves the focus to a dialog that returns it outside the chat", async () => {
    stubApp(AVAILABLE);
    onTestFinished(resetUpdateUi);
    const { router, user } = await renderAt(800);
    render(<UpdateEvents queryClient={router.options.context.queryClient} />);
    openTabs([CART]);
    const update = await screen.findByRole("button", { name: "Update to 0.2.0" });
    await user.click(update);
    const later = await screen.findByRole("button", { name: "Later" });
    await expectFocus(() => later);

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    await expectFocus(() => update);
  });

  it("leaves the focus to the neighbor of a closed tab whose tooltip shows", async () => {
    const { user } = await renderAt(800);
    openTabs([CART, README, CHANGES]);
    await user.click(tab("cart.ts"));
    await user.keyboard("{ArrowRight}");
    expect(focused()).toBe(tab("README.md"));
    await screen.findByText("/repos/saga/README.md", { ignore: "[hidden]" });

    await user.keyboard("{Delete}");
    await expectFocus(() => tab("Changes"));
    expect(tab("cart.ts").getAttribute("aria-selected")).toBe("true");
  });
});
