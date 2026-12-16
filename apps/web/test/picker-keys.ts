import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect } from "vitest";

/** Presses Command, Shift and the letter on the focused element. False when the page took the press. */
export function pressPickerKey(letter: string, init: KeyboardEventInit = {}): boolean {
  return fireEvent.keyDown(document.activeElement!, { key: letter, code: `Key${letter}`, metaKey: true, shiftKey: true, ...init });
}

export function focusOn(element: HTMLElement): void {
  act(() => {
    element.focus();
  });
}

/** Waits for the one menu of the page, named `name`, with the focus on its item named `item`. */
export async function focusedInMenu(name: string, item: string): Promise<HTMLElement> {
  const menu = await screen.findByRole("menu", { name });
  await waitFor(() => {
    expect(document.activeElement).toBe(within(menu).getByRole("menuitemradio", { name: item }));
  });
  expect(screen.getAllByRole("menu")).toEqual([menu]);
  return menu;
}

export async function menuClosed(): Promise<void> {
  await waitFor(() => {
    expect(screen.queryByRole("menu")).toBeNull();
  });
}
