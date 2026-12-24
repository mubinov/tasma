import { act } from "@testing-library/react";
import { onTestFinished, vi } from "vitest";
import type { CodeColorClient } from "../src/lib/shiki-client";
import type { CodeToken } from "../src/lib/shiki-tokenize";
import { useNoticeStore } from "../src/store/notices";
import { stubResizeObservers } from "./helpers";
import { frame } from "./setup/notice-store";

/** The height of a line, with a root font size of 16px. */
export const LINE = 20;

/** The space above the first line. */
export const EDGE = 6;

/** Gives jsdom the layout that the source view reads: a root font size, and a view of 400px, which is 20 lines. */
export function stubCodeLayout() {
  document.documentElement.style.fontSize = "16px";
  const layout = { height: 400 };
  Object.defineProperty(HTMLElement.prototype, "clientHeight", { configurable: true, get: () => layout.height });
  const resizes = stubResizeObservers();
  onTestFinished(() => {
    document.documentElement.style.fontSize = "";
    Reflect.deleteProperty(HTMLElement.prototype, "clientHeight");
    document.getSelection()!.removeAllRanges();
  });
  return { layout, resizes };
}

/** Replaces `color` of the client for files, so a test sends each part itself. */
export function stubColors(client: CodeColorClient) {
  const jobs: { text: string; language: string; cancelled: boolean; send: (lines: CodeToken[][]) => void }[] = [];
  const color = vi.spyOn(client, "color").mockImplementation((text, language, onPart) => {
    const job = {
      text,
      language,
      cancelled: false,
      send(lines: CodeToken[][]) {
        act(() => {
          onPart(lines);
        });
      },
    };
    jobs.push(job);
    return () => {
      job.cancelled = true;
    };
  });
  onTestFinished(() => {
    color.mockRestore();
  });
  return jobs;
}

/** The messages for the screen reader, after the frame that they wait for. */
export async function announced(): Promise<string[]> {
  await frame();
  return useNoticeStore.getState().announced.map(({ words }) => words);
}

export function numbered(count: number): string {
  return Array.from({ length: count }, (_, index) => `line ${String(index + 1)}`).join("\n");
}

/** The element of a line that is drawn. `number` starts at 1. */
export function lineElement(region: HTMLElement, number: number): HTMLElement {
  return region.querySelector<HTMLElement>(`[data-line="${String(number - 1)}"]`)!;
}

export function isBar(line: HTMLElement): boolean {
  return line.firstElementChild!.className.includes("after:bg-text");
}

export function isColored(line: HTMLElement): boolean {
  return line.firstElementChild!.className.includes("before:bg-jump");
}
