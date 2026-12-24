import { RouterContextProvider } from "@tanstack/react-router";
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { ChatPlace } from "../../src/api/queries";
import { useMainChat, useTaskPageChat } from "../../src/lib/main-chat";
import { chatPath, chatRecord, projectChatPath, projectChatRecord } from "../chat-daemon";
import { NOW, renderDashboard, stubDashboard, stubLayout } from "../dashboard-fixtures";
import { stubThreadDom, successReply } from "../helpers";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  stubThreadDom();
  stubLayout();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The values that the hook gives beside the app at `path`, one for each render. */
async function readAt(path: string, useChat: () => ChatPlace | undefined = useMainChat) {
  const router = await renderDashboard(stubDashboard({
    [chatPath()]: successReply(chatRecord()),
    [projectChatPath(5)]: successReply(projectChatRecord({ chat: 5 })),
  }), path);
  const values: (ChatPlace | undefined)[] = [];
  function Probe() {
    values.push(useChat());
    return null;
  }
  render(<RouterContextProvider router={router}><Probe /></RouterContextProvider>);
  return { router, values };
}

it.each<[string, ChatPlace | undefined]>([
  ["/?task=SAGA-3&chat=2", { tag: "SAGA", task: "SAGA-3", chat: 2 }],
  ["/?tag=SAGA&chat=5", { tag: "SAGA", task: undefined, chat: 5 }],
  ["/?new=1", undefined],
  ["/", undefined],
  ["/?task=SAGA-3&tag=SAGA&chat=2", undefined],
  ["/settings", undefined],
  ["/tasks/SAGA/SAGA-3?chat=2", undefined],
])("reads the main chat of %s", async (path, main) => {
  const { values } = await readAt(path);

  expect(values.at(-1)).toEqual(main);
});

it.each<[string, ChatPlace | undefined]>([
  ["/tasks/SAGA/SAGA-3?chat=2", { tag: "SAGA", task: "SAGA-3", chat: 2 }],
  ["/tasks/SAGA/SAGA-3", undefined],
  ["/tasks/SAGA/SAGA-3?chat=02", undefined],
  ["/?task=SAGA-3&chat=2", undefined],
])("reads the chat of the task page of %s", async (path, chat) => {
  const { values } = await readAt(path, useTaskPageChat);

  expect(values.at(-1)).toEqual(chat);
});

it("keeps one value while the chat stays, and follows the address", async () => {
  const { router, values } = await readAt("/?task=SAGA-3&chat=2");
  const first = values.at(-1);
  await act(async () => {
    await router.navigate({ to: "/", search: (previous) => ({ ...previous, q: "parser" }) });
  });
  expect(values.at(-1)).toBe(first);

  await act(async () => {
    await router.navigate({ to: "/settings" });
  });
  expect(values.at(-1)).toBeUndefined();
});
