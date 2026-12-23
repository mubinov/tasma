import { fireEvent, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAfterPress } from "../../src/lib/use-after-press";

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

it("runs an action at once when no button is down", () => {
  const { result } = renderHook(() => useAfterPress());
  const action = vi.fn();

  result.current(action);

  expect(action).toHaveBeenCalledOnce();
});

it.each(["pointerUp", "pointerCancel", "contextMenu", "dragEnd"] as const)(
  "runs the actions of a press one time, in their order, after the click that %s sends",
  (end) => {
    const { result } = renderHook(() => useAfterPress());
    const ran: string[] = [];

    fireEvent.pointerDown(document.body);
    result.current(() => ran.push("first"));
    result.current(() => ran.push("second"));
    vi.runAllTimers();
    fireEvent[end](document.body);
    expect(ran).toEqual([]);

    vi.runAllTimers();
    expect(ran).toEqual(["first", "second"]);

    fireEvent.pointerDown(document.body);
    fireEvent.pointerUp(document.body);
    vi.runAllTimers();
    expect(ran).toEqual(["first", "second"]);

    result.current(() => ran.push("third"));
    expect(ran).toEqual(["first", "second", "third"]);
  },
);

it("drops the actions when it unmounts between the release and their run", () => {
  const { result, unmount } = renderHook(() => useAfterPress());
  const action = vi.fn();

  fireEvent.pointerDown(document.body);
  result.current(action);
  fireEvent.pointerUp(document.body);
  unmount();
  vi.runAllTimers();

  expect(action).not.toHaveBeenCalled();
});
