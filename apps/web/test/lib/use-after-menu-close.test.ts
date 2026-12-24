import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAfterMenuClose } from "../../src/lib/use-after-menu-close";

function menu() {
  const { result, unmount } = renderHook(() => useAfterMenuClose());

  return { ...result.current, unmount };
}

afterEach(() => {
  cleanup();
});

describe("a result held until the menus close", () => {
  it("shows at once when no menu is open", () => {
    const show = vi.fn();

    menu().afterMenuClose(show);

    expect(show).toHaveBeenCalledOnce();
  });

  it("waits for the close of the last open menu", () => {
    const first = menu();
    const second = menu();
    const show = vi.fn();
    first.menuOpened();
    second.menuOpened();

    first.afterMenuClose(show);
    first.menuClosed();
    expect(show).not.toHaveBeenCalled();

    second.menuClosed();
    expect(show).toHaveBeenCalledOnce();
  });

  it("waits for another menu that opened after the menu of the result closed", () => {
    const first = menu();
    const second = menu();
    const show = vi.fn();
    first.menuOpened();
    first.menuClosed();
    second.menuOpened();

    first.afterMenuClose(show);
    expect(show).not.toHaveBeenCalled();

    second.menuClosed();
    expect(show).toHaveBeenCalledOnce();
  });

  it("shows when the last open menu leaves the page", () => {
    const first = menu();
    const show = vi.fn();
    first.menuOpened();
    first.afterMenuClose(show);

    first.unmount();

    expect(show).toHaveBeenCalledOnce();
  });

  it("counts a menu that closes and then leaves the page as closed once", () => {
    const first = menu();
    const second = menu();
    const show = vi.fn();
    first.menuOpened();
    second.menuOpened();
    first.menuClosed();
    first.unmount();

    first.afterMenuClose(show);
    expect(show).not.toHaveBeenCalled();

    second.menuClosed();
    expect(show).toHaveBeenCalledOnce();
  });

  it("counts a menu that opens again before the end of its close as open once", () => {
    const first = menu();
    const show = vi.fn();
    first.menuOpened();
    first.menuOpened();
    first.afterMenuClose(show);

    first.menuClosed();

    expect(show).toHaveBeenCalledOnce();
  });
});

describe("a result held until the focus returns", () => {
  it("shows in the frame after the close of the menu", () => {
    const frames: FrameRequestCallback[] = [];
    vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => frames.push(callback));
    const only = menu();
    const show = vi.fn();
    only.menuOpened();
    only.afterFocusReturn(show);
    expect(frames).toEqual([]);

    only.menuClosed();
    expect(show).not.toHaveBeenCalled();
    frames[0]!(0);
    vi.unstubAllGlobals();

    expect(show).toHaveBeenCalledOnce();
  });
});
