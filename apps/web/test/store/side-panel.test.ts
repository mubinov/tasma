import { act, cleanup, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import type { ChatPlace } from "../../src/api/queries";
import type { PanelTarget } from "../../src/lib/side-panel-targets";
import { hydrateSidePanel, panelView, secondChatOf, usePanelOpen, useSidePanelStore } from "../../src/store/side-panel";
import { browserPreferenceStorage, setPreferenceStorage } from "../../src/store/storage";

const MAIN: ChatPlace = { tag: "SAGA", task: "SAGA-3", chat: 2 };
const OTHER: ChatPlace = { tag: "SAGA", task: undefined, chat: 2 };
const FILE: PanelTarget = { kind: "file", tag: "SAGA", path: "/repos/saga/src/cart.ts" };
const CHANGES: PanelTarget = { kind: "changes", chat: MAIN };
const TASK: PanelTarget = { kind: "task", task: "SAGA-4" };
const FILE_KEY = "file:SAGA:/repos/saga/src/cart.ts";
const CHANGES_KEY = "changes:SAGA/SAGA-3/2";
const WIDTH_KEY = "tasma.chats.sidePanelWidth";

const store = () => useSidePanelStore.getState();
const panel = (key = "SAGA/SAGA-3/2") => store().panels.get(key);

let saved: Map<string, string>;

beforeEach(() => {
  saved = new Map();
  setPreferenceStorage({ read: (key) => saved.get(key) ?? null, write: (key, value) => void saved.set(key, value) });
  useSidePanelStore.setState({ panels: new Map(), views: new Map(), width: null });
  return () => {
    setPreferenceStorage(browserPreferenceStorage);
  };
});

function openAll(): void {
  for (const target of [FILE, CHANGES, TASK]) {
    store().openTarget(MAIN, target);
  }
}

describe("openTarget", () => {
  it("adds each new target at the end, and activates it", () => {
    openAll();

    expect(panel()).toEqual({ tabs: [FILE, CHANGES, TASK], active: "task:SAGA-4", open: true });
  });

  it("finds the tab of a known target, activates it and opens a hidden panel", () => {
    openAll();
    store().hidePanel(MAIN);
    store().openTarget(MAIN, { ...FILE });

    expect(panel()).toEqual({ tabs: [FILE, CHANGES, TASK], active: FILE_KEY, open: true });
  });

  it("replaces the stored target for a line, also for the same line, and keeps it without one", () => {
    const lined: PanelTarget = { ...FILE, line: 12 };
    store().openTarget(MAIN, FILE);
    store().openTarget(MAIN, lined);
    const first = panel()!.tabs[0];
    expect(first).toEqual(lined);

    store().openTarget(MAIN, lined);
    const second = panel()!.tabs[0];
    expect(second).toEqual(lined);
    expect(second).not.toBe(first);

    store().openTarget(MAIN, FILE);
    expect(panel()!.tabs).toEqual([lined]);
    expect(panel()!.tabs[0]).toBe(second);
  });

  it("replaces the stored changes for a path, and leaves the other tabs", () => {
    openAll();
    store().openTarget(MAIN, { ...CHANGES, path: "src/cart.ts" });
    store().openTarget(MAIN, CHANGES);

    expect(panel()!.tabs).toEqual([FILE, { ...CHANGES, path: "src/cart.ts" }, TASK]);
  });

  it("keeps the panel of each main chat apart", () => {
    store().openTarget(MAIN, FILE);
    store().openTarget(OTHER, TASK);
    store().hidePanel(OTHER);

    expect(panel()).toEqual({ tabs: [FILE], active: FILE_KEY, open: true });
    expect(panel("SAGA/2")).toEqual({ tabs: [TASK], active: "task:SAGA-4", open: false });
  });
});

describe("closeTab", () => {
  it("activates the next tab after a close of the active one, or the previous one at the end", () => {
    openAll();
    store().activateTab(MAIN, FILE_KEY);
    store().closeTab(MAIN, FILE_KEY);
    expect(panel()).toEqual({ tabs: [CHANGES, TASK], active: CHANGES_KEY, open: true });

    store().activateTab(MAIN, "task:SAGA-4");
    store().closeTab(MAIN, "task:SAGA-4");
    expect(panel()).toEqual({ tabs: [CHANGES], active: CHANGES_KEY, open: true });
  });

  it("keeps the active tab after a close of another one", () => {
    openAll();
    store().closeTab(MAIN, FILE_KEY);

    expect(panel()).toEqual({ tabs: [CHANGES, TASK], active: "task:SAGA-4", open: true });
  });

  it("removes the entry with the last tab", () => {
    store().openTarget(MAIN, FILE);
    store().closeTab(MAIN, FILE_KEY);

    expect(store().panels.size).toBe(0);
  });
});

describe("saveView", () => {
  it("adds to what the tab kept, for its own main chat, and changes no panel", () => {
    openAll();
    store().openTarget(OTHER, FILE);
    const { panels } = store();
    store().saveView(MAIN, FILE_KEY, { scrollTop: 120 });
    store().saveView(MAIN, FILE_KEY, { comments: new Map([[1, false]]) });
    store().saveView(OTHER, FILE_KEY, { scrollTop: 40 });

    expect(panelView(MAIN, FILE_KEY)).toEqual({ scrollTop: 120, comments: new Map([[1, false]]) });
    expect(panelView(MAIN, CHANGES_KEY)).toBeUndefined();
    expect(panelView(OTHER, FILE_KEY)).toEqual({ scrollTop: 40 });
    expect(store().panels).toBe(panels);
  });

  it("does nothing for a tab that is closed, and the close removes what the tab kept", () => {
    openAll();
    store().saveView(MAIN, FILE_KEY, { scrollTop: 120, zoom: 150 });
    store().saveView(MAIN, CHANGES_KEY, { scrollTop: 60 });
    store().closeTab(MAIN, FILE_KEY);
    store().saveView(MAIN, FILE_KEY, { scrollTop: 120 });
    store().saveView(OTHER, FILE_KEY, { scrollTop: 120 });

    expect(panelView(MAIN, FILE_KEY)).toBeUndefined();
    expect(panelView(MAIN, CHANGES_KEY)).toEqual({ scrollTop: 60 });
    expect(store().views.size).toBe(1);
  });
});

it("hides and shows a panel with its tabs, and makes no entry for a chat with none", () => {
  openAll();
  const before = panel()!;
  store().hidePanel(MAIN);
  expect(panel()).toEqual({ ...before, open: false });
  store().showPanel(MAIN);
  expect(panel()).toEqual(before);

  store().showPanel(OTHER);
  expect(store().panels.size).toBe(1);
});

it("tells whether the panel of a main chat shows", () => {
  const { result, rerender } = renderHook((main: ChatPlace | undefined) => usePanelOpen(main), { initialProps: MAIN });
  expect(result.current).toBe(false);
  act(openAll);
  expect(result.current).toBe(true);
  rerender(undefined);
  expect(result.current).toBe(false);
  rerender(MAIN);
  act(() => {
    store().hidePanel(MAIN);
  });
  expect(result.current).toBe(false);
  cleanup();
});

describe("the width", () => {
  it("saves a whole number and restores it", () => {
    store().setWidth(512.6);
    expect(store().width).toBe(513);
    expect(saved.get(WIDTH_KEY)).toBe("513");

    useSidePanelStore.setState({ width: null });
    hydrateSidePanel();
    expect(store().width).toBe(513);
  });

  it("restores the start width", () => {
    store().setWidth(512);
    store().setWidth(null);
    expect(store().width).toBeNull();

    hydrateSidePanel();
    expect(store().width).toBeNull();
  });

  it.each([null, "", "wide", "0", "-400", "512.5", "Infinity"])("reads the stored value %j as the start width", (value) => {
    if (value !== null) {
      saved.set(WIDTH_KEY, value);
    }
    useSidePanelStore.setState({ width: 600 });
    hydrateSidePanel();

    expect(store().width).toBeNull();
  });

  it("is the only thing that the store saves", () => {
    openAll();
    store().hidePanel(MAIN);
    store().closeTab(MAIN, FILE_KEY);

    expect(saved.size).toBe(0);
  });
});

describe("secondChatOf", () => {
  it("is the chat of the active tab of an open panel, and nothing else", () => {
    expect(secondChatOf(undefined)).toBeUndefined();
    store().openTarget(MAIN, { kind: "chat", chat: OTHER });
    expect(secondChatOf(panel())).toEqual(OTHER);

    store().hidePanel(MAIN);
    expect(secondChatOf(panel())).toBeUndefined();

    store().openTarget(MAIN, FILE);
    expect(secondChatOf(panel())).toBeUndefined();
  });
});
