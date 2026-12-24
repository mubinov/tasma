import type { ChatEvent } from "@tasma/protocol";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChatPlace } from "../../src/api/queries";
import { codeColorClient } from "../../src/lib/shiki-client";
import { useSidePanelStore } from "../../src/store/side-panel";
import { chatPath, chatRecord } from "../chat-daemon";
import { BASH_OPTIONS, chatEntries, permissionRequest, toolCall, turnEnd, userMessage } from "../chat-fixtures";
import { logOf, renderPanel } from "../chat-panel-fixtures";
import { ITEMS, NOW, OPEN_PATH, renderDashboard, stubDashboard, stubLayout } from "../dashboard-fixtures";
import { stubColors } from "../file-view-fixtures";
import { stubScrollIntoView, stubThreadDom, successReply } from "../helpers";
import { MAIN, openTabs, panel, stubInert, tab, tabNames } from "../side-panel-fixtures";

const CART = "/work/saga/src/cart.ts";
const ORDER = "/work/saga/src/order.ts";
const SECOND: ChatPlace = { ...MAIN, chat: 1 };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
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

function edits(status: string, ...paths: string[]): ChatEvent {
  return toolCall({
    toolCallId: "t1",
    title: "Edit",
    kind: "edit",
    status,
    content: paths.map((path) => ({ type: "diff", path, oldText: "a", newText: "b\nc" })),
  });
}

const reply = (...paths: string[]) => [userMessage("Change it."), edits("completed", ...paths), turnEnd()];

async function renderChat(events: readonly ChatEvent[]) {
  const stub = stubDashboard({
    [chatPath()]: successReply(chatRecord({ seq: events.length })),
    [chatPath(1)]: successReply(chatRecord({ chat: 1, seq: events.length })),
    "/chats/SAGA-3/1": successReply(ITEMS[2]!),
  });
  const data = { cursor: events.length, entries: chatEntries(events) };
  stub.serve(0, data);
  stub.serve(0, data, 1);
  await renderDashboard(stub, OPEN_PATH);
  await screen.findByRole("textbox", { name: "Message input" });
  return userEvent.setup();
}

const targets = () => useSidePanelStore.getState().panels.get("SAGA/SAGA-3/2")?.tabs;
const row = (name: string | RegExp = /^Edited/) => screen.queryByRole("button", { name });
const controls = () => screen.queryAllByRole("button", { name: /^Show in Changes/ });

it("opens the changes at the first file of the reply from the row, which keeps the focus", async () => {
  const user = await renderChat(reply(ORDER, CART));
  const button = row("Edited 2 files, 4 lines added, 2 lines removed")!;
  expect(button.textContent).toContain("Edited 2 files+4−2");

  await user.click(button);

  expect(targets()).toEqual([{ kind: "changes", chat: MAIN, path: ORDER }]);
  expect(document.activeElement).toBe(button);
});

it("names one file in the singular", async () => {
  await renderChat(reply(CART));

  expect(row("Edited 1 file, 2 lines added, 1 line removed")).not.toBeNull();
});

it("opens the changes at the file of a small diff", async () => {
  const user = await renderChat(reply(ORDER, CART));
  await user.click(screen.getByRole("button", { name: /1 tool call/ }));
  expect(controls().map((one) => one.getAttribute("aria-label")))
    .toEqual(["Show in Changes: order.ts", "Show in Changes: cart.ts"]);

  await user.click(controls()[1]!);

  expect(targets()).toEqual([{ kind: "changes", chat: MAIN, path: CART }]);
  expect(document.activeElement).toBe(controls()[1]);
});

it("opens the changes of the second chat from its own row, in the panel of the main chat", async () => {
  const user = await renderChat(reply(CART));
  openTabs([{ kind: "chat", chat: SECOND }]);
  await waitFor(() => {
    expect(within(panel()).queryByRole("button", { name: /^Edited/ })).not.toBeNull();
  });

  await user.click(within(panel()).getByRole("button", { name: /^Edited/ }));

  expect(targets()!.at(-1)).toEqual({ kind: "changes", chat: SECOND, path: CART });
  expect(tabNames()).toEqual(["SAGA-3 chat 1", "SAGA-3 chat 1 changes"]);
  await waitFor(() => {
    expect(document.activeElement).toBe(tab("SAGA-3 chat 1 changes"));
  });
});

it("shows no row and no control with no main chat", async () => {
  await renderPanel(logOf(chatEntries(reply(CART))));
  const user = userEvent.setup();
  await user.click(await screen.findByRole("button", { name: /1 tool call/ }));

  expect(screen.getByText("src/cart.ts")).toBeTruthy();
  expect(row()).toBeNull();
  expect(controls()).toEqual([]);
});

it("shows no control for an edit that is not completed, also in the request panel", async () => {
  await renderChat([
    userMessage("Change it."),
    edits("pending", CART),
    permissionRequest("r1", { toolCallId: "t1", title: "Edit" }, BASH_OPTIONS),
  ]);
  await act(async () => {});

  expect(await screen.findByRole("region", { name: /asks for permission/ })).toBeTruthy();
  expect(screen.getAllByText("src/cart.ts").length).toBeGreaterThan(1);
  expect(controls()).toEqual([]);
  expect(row()).toBeNull();
});
