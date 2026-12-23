import { act } from "@testing-library/react";
import { beforeEach, vi } from "vitest";

const MIN_WIDTH = /^\(min-width: calc\((\d+)rem \+ (\d+)px\)\)$/;

const DEFAULT_WIDTH = 1680;

/**
 * Replaces matchMedia with one that answers the width queries of the Chats
 * screen alone, and returns a setter that changes the width in px and tells the
 * listeners. jsdom has no matchMedia.
 */
export function stubWindowWidth(initial: number) {
  let width = initial;
  const listeners = new Set<() => void>();

  vi.stubGlobal("matchMedia", (media: string) => {
    const limit = MIN_WIDTH.exec(media);

    return {
      media,
      get matches() {
        return limit !== null && width >= Number(limit[1]) * 16 + Number(limit[2]);
      },
      addEventListener(_type: string, listener: () => void) {
        listeners.add(listener);
      },
      removeEventListener(_type: string, listener: () => void) {
        listeners.delete(listener);
      },
    };
  });

  return {
    set(next: number) {
      act(() => {
        width = next;
        for (const listener of listeners) {
          listener();
        }
      });
    },
  };
}

// Many test files unstub all globals after each test, so the default is set again before each.
beforeEach(() => {
  stubWindowWidth(DEFAULT_WIDTH);
});
