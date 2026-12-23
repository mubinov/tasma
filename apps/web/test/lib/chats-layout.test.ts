import { act, cleanup, renderHook } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatsLayout } from "../../src/lib/chats-layout";
import { useUiStore, type AutoShrink } from "../../src/store/ui";
import { stubWindowWidth } from "../setup/match-media";

beforeEach(() => {
  window.localStorage.clear();
  useUiStore.setState({ sidebarCollapsed: false, autoShrink: "ready" });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

type Given = { width: number; open?: boolean; collapsed?: boolean; shrink?: AutoShrink };

function layoutAt({ width, open = true, collapsed = false, shrink = "ready" }: Given) {
  stubWindowWidth(width);
  useUiStore.setState({ sidebarCollapsed: collapsed, autoShrink: shrink });
  return renderHook((panelOpen: boolean) => useChatsLayout(panelOpen), { initialProps: open });
}

const autoShrink = () => useUiStore.getState().autoShrink;

describe("the columns with an open panel", () => {
  it.each([
    ["icons", 1113, { listBeside: true, covered: false }],
    ["icons", 1112, { listBeside: false, covered: false }],
    ["icons", 825, { listBeside: false, covered: false }],
    ["icons", 824, { listBeside: false, covered: true }],
    ["wide", 1289, { listBeside: true, covered: false }],
    ["wide", 1288, { listBeside: false, covered: false }],
    ["wide", 1001, { listBeside: false, covered: false }],
    ["wide", 1000, { listBeside: false, covered: true }],
  ])("beside the navigation (%s) at %i px", (navigation, width, columns) => {
    const collapsed = navigation === "icons";
    // "Expand sidebar" keeps the navigation wide.
    const { result } = layoutAt({ width, collapsed, shrink: "stopped" });

    expect(result.current).toEqual({ collapsed, ...columns });
  });
});

it.each([[1024, true], [1023, false]])("with no open panel, shows the list at %i px: %s", (width, listBeside) => {
  const { result } = layoutAt({ width, open: false });

  expect(result.current).toEqual({ collapsed: false, listBeside, covered: false });
});

describe("the automatic shrink", () => {
  it.each<[AutoShrink, boolean, number, boolean, AutoShrink]>([
    ["ready", false, 1288, true, "shrunk"],
    ["ready", true, 1288, true, "shrunk"],
    ["ready", false, 1289, false, "ready"],
    ["ready", true, 1289, true, "ready"],
    ["shrunk", false, 1680, true, "shrunk"],
    ["shrunk", true, 1680, true, "shrunk"],
    ["stopped", false, 1288, false, "stopped"],
    ["stopped", true, 1288, true, "stopped"],
  ])("from %s, with the saved collapsed state %s, at %i px: icons %s, then %s", (shrink, collapsed, width, icons, next) => {
    const { result } = layoutAt({ width, collapsed, shrink });

    expect(result.current.collapsed).toBe(icons);
    expect(autoShrink()).toBe(next);
    expect(useUiStore.getState().sidebarCollapsed).toBe(collapsed);
    expect(window.localStorage).toHaveLength(0);
  });

  it("does not come with no open panel", () => {
    layoutAt({ width: 1024, open: false });

    expect(autoShrink()).toBe("ready");
  });

  it("stays after the panel hides and the window gets wider, and ends with the screen", () => {
    const width = stubWindowWidth(1280);
    const { result, rerender, unmount } = renderHook((open: boolean) => useChatsLayout(open), { initialProps: true });
    rerender(false);
    expect(result.current).toEqual({ collapsed: true, listBeside: true, covered: false });
    width.set(1680);
    expect(result.current.collapsed).toBe(true);

    unmount();
    expect(autoShrink()).toBe("ready");
  });

  it("gives the wide navigation in no render of an open panel that shrinks it", () => {
    stubWindowWidth(1280);
    const lists: boolean[] = [];
    const { rerender } = renderHook((open: boolean) => {
      lists.push(useChatsLayout(open).listBeside);
    }, { initialProps: false });
    rerender(true);

    expect(new Set(lists)).toEqual(new Set([true]));
  });

  it("comes in StrictMode, which runs the effects again", () => {
    stubWindowWidth(1280);
    const { result } = renderHook(() => useChatsLayout(true), { wrapper: StrictMode });

    expect(autoShrink()).toBe("shrunk");
    act(() => {
      useUiStore.getState().setAutoShrink("stopped");
    });
    expect(result.current).toEqual({ collapsed: false, listBeside: false, covered: false });
  });
});
