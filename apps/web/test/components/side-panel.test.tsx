import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatPlace } from "../../src/api/queries";
import { useSidePanelStore } from "../../src/store/side-panel";
import { chatPath, chatRecord, projectChatPath, projectChatRecord } from "../chat-daemon";
import { chatHeading, itemLink, missing, NOW, OPEN_PATH, recordFocus, renderDashboard, stubDashboard, stubLayout } from "../dashboard-fixtures";
import { descriptionOf, stubScrollIntoView, stubThreadDom, successReply } from "../helpers";
import { frame } from "../setup/notice-store";
import {
  CART,
  CHANGES,
  closeButton,
  edge,
  MAIN,
  noPanel,
  openTabs,
  panel,
  README,
  tab,
  tabNames,
  TASK,
} from "../side-panel-fixtures";
import { spoken } from "../update-fixtures";

vi.mock("../../src/components/side-panel-kinds", async () => ({
  PANEL_KINDS: (await import("../side-panel-fixtures")).TEST_KINDS,
}));

const OTHER: ChatPlace = { tag: "SAGA", task: "SAGA-3", chat: 1 };

let scrollIntoView: ReturnType<typeof stubScrollIntoView>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  stubThreadDom();
  stubLayout();
  scrollIntoView = stubScrollIntoView();
  useSidePanelStore.setState({ panels: new Map(), width: null });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function renderChat(options?: { strict: boolean }) {
  const stub = stubDashboard({ [chatPath(1)]: successReply(chatRecord({ chat: 1 })) });
  return await renderDashboard(stub, OPEN_PATH, options);
}

function showButton(): HTMLElement | null {
  return screen.queryByRole("button", { name: "Show side panel" });
}

function hideButton(): HTMLElement {
  return within(panel()).getByRole("button", { name: "Hide side panel" });
}

const focused = () => document.activeElement;

type Router = Awaited<ReturnType<typeof renderChat>>;

async function goTo(router: Router, search: { task?: string; chat?: string; new?: "1" }): Promise<void> {
  await act(async () => {
    await router.navigate({ to: "/", search });
  });
}

describe("the panel of a main chat", () => {
  it("shows a tab that opens, says it, and keeps the main chat mounted and the focus in place", async () => {
    await renderChat();
    const chat = chatHeading().closest("section");
    chatHeading().focus();
    expect(noPanel()).toBe(true);
    expect(showButton()).toBeNull();

    openTabs([CART]);
    expect(tabNames()).toEqual(["cart.ts"]);
    expect(within(panel()).getByRole("tabpanel", { name: "cart.ts" }).textContent).toContain("Content of cart.ts");
    expect(focused()).toBe(chatHeading());
    await frame();
    expect(spoken()).toContain("cart.ts opened in the side panel");

    fireEvent.click(closeButton("cart.ts"));
    expect(noPanel()).toBe(true);
    expect(chatHeading().closest("section")).toBe(chat);
  });

  it("shows only with its own chat, and again after a visit to another chat and to Settings", async () => {
    const router = await renderChat();
    openTabs([CART, CHANGES]);

    await goTo(router, { task: "SAGA-3", chat: "1" });
    expect(noPanel()).toBe(true);
    expect(showButton()).toBeNull();
    await goTo(router, { task: "SAGA-3", chat: "2" });
    expect(tabNames()).toEqual(["cart.ts", "Changes"]);
    expect(tab("Changes").getAttribute("aria-selected")).toBe("true");

    await act(async () => {
      await router.navigate({ to: "/settings" });
    });
    expect(noPanel()).toBe(true);
    await goTo(router, { task: "SAGA-3", chat: "2" });
    expect(tabNames()).toEqual(["cart.ts", "Changes"]);
  });

  it("names the chat of the changes of a second chat, and says the name", async () => {
    await renderChat();
    openTabs([CHANGES, { kind: "changes", chat: OTHER }]);

    expect(tabNames()).toEqual(["Changes", "SAGA-3 chat 1 changes"]);
    expect(within(panel()).getByRole("tabpanel", { name: "SAGA-3 chat 1 changes" })).toBeTruthy();
    await frame();
    expect(spoken()).toContain("SAGA-3 chat 1 changes opened in the side panel");
  });

  it("does not show in the New chat view or with no open chat", async () => {
    const router = await renderChat();
    openTabs([CART]);
    await goTo(router, { new: "1" });
    expect(noPanel()).toBe(true);
    await goTo(router, {});
    expect(noPanel()).toBe(true);
  });

  it("shows beside a chat of a project", async () => {
    const stub = stubDashboard({ [projectChatPath(5)]: successReply(projectChatRecord({ chat: 5 })) });
    await renderDashboard(stub, "/?tag=SAGA&chat=5");
    openTabs([CART], { tag: "SAGA", task: undefined, chat: 5 });

    expect(tabNames()).toEqual(["cart.ts"]);
  });

  it("limits its width in CSS, with the saved width or a half", async () => {
    await renderChat();
    openTabs([CART]);
    expect(panel().getAttribute("style")).toContain("clamp(360px, 50%, 100% - 400px)");
    act(() => {
      useSidePanelStore.getState().setWidth(512);
    });
    expect(panel().getAttribute("style")).toContain("clamp(360px, 512px, 100% - 400px)");
    expect(panel().classList).toContain("max-w-full");
    expect(edge().getAttribute("aria-controls")).toBe(panel().id);
  });
});

describe("the tabs", () => {
  it("mounts only the active content, and shares no state between two targets of one kind", async () => {
    const user = userEvent.setup();
    await renderChat();
    openTabs([README, CART]);
    fireEvent.change(within(panel()).getByRole("textbox"), { target: { value: "note" } });
    await user.click(tab("README.md"));

    expect(within(panel()).getAllByRole("tabpanel")).toHaveLength(1);
    expect(panel().textContent).toContain("Content of README.md");
    expect(within(panel()).getByRole<HTMLInputElement>("textbox").value).toBe("");
  });

  it("describe the Delete key, a file after its full path", async () => {
    await renderChat();
    openTabs([CART, CHANGES]);

    expect(screen.getByRole("tablist", { name: "Side panel tabs" })).toBeTruthy();
    expect(descriptionOf(tab("cart.ts"))).toBe("/repos/saga/src/cart.ts. Press Delete to close");
    expect(descriptionOf(tab("Changes"))).toBe("Press Delete to close");
    expect(tab("Changes").getAttribute("aria-keyshortcuts")).toBe("Delete");
  });

  it("gives its name to the content also for a path with a space", async () => {
    await renderChat();
    openTabs([{ kind: "file", tag: "SAGA", path: "/repos/saga web/src/cart.ts" }]);

    expect(within(panel()).getByRole("tabpanel", { name: "cart.ts" })).toBeTruthy();
  });

  it("shows the full path of a file and the Delete key in a tooltip", async () => {
    const user = userEvent.setup();
    await renderChat();
    openTabs([CART]);
    await user.hover(tab("cart.ts"));

    expect(await screen.findByText("/repos/saga/src/cart.ts", { ignore: "[hidden]" })).toBeTruthy();
    expect(screen.getByText("Press Delete to close", { ignore: "[hidden]" })).toBeTruthy();
  });

  it("shows the title and the Delete key in a tooltip on keyboard focus", async () => {
    const user = userEvent.setup();
    await renderChat();
    openTabs([CHANGES]);
    edge().focus();
    await user.tab();

    expect(focused()).toBe(tab("Changes"));
    const hint = await screen.findByText("Press Delete to close", { ignore: "[hidden]" });
    expect(hint.parentElement!.textContent).toBe("ChangesPress Delete to close");
  });

  it("scrolls each new active tab into view with its close button", async () => {
    await renderChat();
    openTabs([CART]);
    openTabs([CHANGES]);

    expect(scrollIntoView.mock.contexts.at(-1)).toBe(tab("Changes").parentElement);
  });

  it("moves with the arrows, and activates only with Enter or Space", async () => {
    const user = userEvent.setup();
    await renderChat();
    openTabs([CART, CHANGES, README]);
    tab("README.md").focus();
    await user.keyboard("{ArrowLeft}");
    expect(focused()).toBe(tab("Changes"));
    expect(tab("README.md").getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{Enter}");
    expect(tab("Changes").getAttribute("aria-selected")).toBe("true");
    await user.keyboard("{ArrowRight}");
    await user.keyboard(" ");
    expect(tab("README.md").getAttribute("aria-selected")).toBe("true");
  });

  it("has the order edge, tabs, Hide, content, without the close buttons", async () => {
    const user = userEvent.setup();
    await renderChat();
    openTabs([CART, CHANGES]);
    edge().focus();
    const order: (Element | null)[] = [];
    for (let step = 0; step < 3; step += 1) {
      await user.tab();
      order.push(focused());
    }

    expect(order).toEqual([tab("Changes"), hideButton(), within(panel()).getByRole("tabpanel")]);
  });
});

describe("the focus", () => {
  it.each(["{Delete}", "{Backspace}"])("goes to the tab after the one that %s closes, and the arrows go on from there", async (key) => {
    const user = userEvent.setup();
    await renderChat();
    openTabs([CART, CHANGES, README, { kind: "file", tag: "SAGA", path: "/repos/saga/a.ts" }]);
    act(() => {
      tab("Changes").focus();
    });
    await user.keyboard(key);
    expect(tabNames()).toEqual(["cart.ts", "README.md", "a.ts"]);
    expect(focused()).toBe(tab("README.md"));
    expect(tab("README.md").tabIndex).toBe(0);
    expect(tab("a.ts").getAttribute("aria-selected")).toBe("true");

    await user.keyboard("{ArrowRight}");
    expect(focused()).toBe(tab("a.ts"));
    await user.keyboard(key);
    expect(focused()).toBe(tab("README.md"));
    await user.keyboard("{ArrowLeft}");
    expect(focused()).toBe(tab("cart.ts"));
  });

  it("goes to the next tab after a close with the pointer", async () => {
    const user = userEvent.setup();
    await renderChat();
    openTabs([CART, CHANGES]);
    await user.click(closeButton("cart.ts"));

    expect(focused()).toBe(tab("Changes"));
  });

  it("goes to the heading of the main chat with the last tab", async () => {
    const user = userEvent.setup();
    await renderChat();
    openTabs([CART]);
    tab("cart.ts").focus();
    await user.keyboard("{Delete}");

    expect(noPanel()).toBe(true);
    expect(focused()).toBe(chatHeading());
  });

  it("goes to Show after Hide, and to the active tab after Show", async () => {
    const user = userEvent.setup();
    await renderChat();
    openTabs([CART, CHANGES]);
    await user.click(tab("cart.ts"));
    await user.click(hideButton());
    expect(noPanel()).toBe(true);
    expect(focused()).toBe(showButton());

    const moves = recordFocus();
    await user.keyboard("{Enter}");
    expect(focused()).toBe(tab("cart.ts"));
    expect(tab("cart.ts").tabIndex).toBe(0);
    expect(moves).toEqual([tab("cart.ts")]);
    expect(showButton()).toBeNull();
  });

  it("goes to Show after a Hide while it is not in the panel", async () => {
    await renderChat();
    openTabs([CART]);
    chatHeading().focus();
    fireEvent.click(hideButton());

    expect(focused()).toBe(showButton());
  });

  it("goes to the active tab after a Show that did not take it", async () => {
    await renderChat();
    openTabs([CART]);
    fireEvent.click(hideButton());
    chatHeading().focus();
    fireEvent.click(showButton()!);
    await waitFor(() => {
      expect(focused()).toBe(tab("cart.ts"));
    });
  });

  it("goes to the active tab when code opens a tab while it is on Show", async () => {
    await renderChat();
    openTabs([CART]);
    fireEvent.click(hideButton());
    openTabs([CHANGES]);
    await waitFor(() => {
      expect(focused()).toBe(tab("Changes"));
    });
  });

  it("stays on Show through a later render in StrictMode", async () => {
    const router = await renderChat({ strict: true });
    openTabs([CART]);
    fireEvent.click(hideButton());
    expect(focused()).toBe(showButton());
    await act(async () => {
      await router.navigate({ to: "/", search: (previous) => ({ ...previous, q: "parser" }) });
    });

    expect(focused()).toBe(showButton());
  });

  it("goes to the new active tab when content opens a tab and leaves", async () => {
    const user = userEvent.setup();
    await renderChat();
    openTabs([CART]);
    await user.click(within(panel()).getByRole("button", { name: "Open README" }));

    expect(focused()).toBe(tab("README.md"));
    expect(tab("README.md").tabIndex).toBe(0);
  });

  it.each([["with a panel", true], ["with none", false]])(
    "goes to the heading when the address moves to a chat %s",
    async (_name, withPanel) => {
      const router = await renderChat();
      openTabs([CART]);
      if (withPanel) {
        openTabs([CHANGES], OTHER);
      }
      tab("cart.ts").focus();
      await goTo(router, { task: "SAGA-3", chat: "1" });

      expect(noPanel()).toBe(!withPanel);
      expect(focused()).toBe(chatHeading());
    },
  );

  it("goes to the heading when Show leaves with it for the panel of another chat", async () => {
    const router = await renderChat();
    openTabs([CART]);
    openTabs([{ kind: "changes", chat: OTHER }], OTHER);
    fireEvent.click(hideButton());
    expect(focused()).toBe(showButton());
    await goTo(router, { task: "SAGA-3", chat: "1" });

    expect(tabNames()).toEqual(["Changes"]);
    expect(focused()).toBe(chatHeading());
  });

  it("stays where it is when the panel leaves without it", async () => {
    const router = await renderChat();
    openTabs([CART]);
    itemLink("SAGA-3", 1).focus();
    await goTo(router, { task: "SAGA-3", chat: "1" });

    expect(focused()).toBe(itemLink("SAGA-3", 1));
  });

  it("stays in content that takes it at the mount, in StrictMode too", async () => {
    await renderChat({ strict: true });
    openTabs([TASK]);
    const field = within(panel()).getByRole("textbox", { name: "Field of SAGA-4" });
    expect(focused()).toBe(field);
    act(() => {
      useSidePanelStore.getState().openTarget(MAIN, { ...CART });
      useSidePanelStore.getState().activateTab(MAIN, "task:SAGA-4");
    });

    expect(focused()).toBe(field);
  });
});

it("shows Show side panel while the item of the chat is missing", async () => {
  await renderDashboard(stubDashboard({ [chatPath(9)]: missing("chat-not-found") }), "/?task=SAGA-3&chat=9");
  const main: ChatPlace = { ...MAIN, chat: 9 };
  openTabs([CART], main);
  act(() => {
    useSidePanelStore.getState().hidePanel(main);
  });

  await waitFor(() => {
    expect(showButton()).not.toBeNull();
  });
});
