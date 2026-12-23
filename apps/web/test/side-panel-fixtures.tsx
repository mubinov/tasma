import { act, screen, within } from "@testing-library/react";
import { useEffect, useRef, type ReactNode } from "react";
import { onTestFinished } from "vitest";
import type { ChatPlace } from "../src/api/queries";
import type { PanelContentProps } from "../src/components/side-panel-kinds";
import { openInSidePanel } from "../src/lib/open-in-side-panel";
import { targetTitle, type PanelTarget } from "../src/lib/side-panel-targets";

export const MAIN: ChatPlace = { tag: "SAGA", task: "SAGA-3", chat: 2 };
export const CART: PanelTarget = { kind: "file", tag: "SAGA", path: "/repos/saga/src/cart.ts" };
export const README: PanelTarget = { kind: "file", tag: "SAGA", path: "/repos/saga/README.md" };
export const CHANGES: PanelTarget = { kind: "changes", chat: MAIN };
export const TASK: PanelTarget = { kind: "task", task: "SAGA-4" };

/** Content with a field, which keeps its text while it stays mounted, and a button that opens the README tab. */
function Content({ main, target }: PanelContentProps): ReactNode {
  return (
    <>
      <p>{`Content of ${targetTitle(target)}`}</p>
      <input aria-label="Note" />
      <button
        type="button"
        onClick={() => {
          openInSidePanel(main, README);
        }}
      >
        Open README
      </button>
    </>
  );
}

/** Content that takes the focus when it mounts. */
function FocusedContent({ target }: PanelContentProps): ReactNode {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current!.focus();
  }, []);
  return <input ref={ref} aria-label={`Field of ${targetTitle(target)}`} />;
}

export const TEST_KINDS = { file: Content, changes: Content, task: FocusedContent };

export function openTabs(targets: readonly PanelTarget[], main: ChatPlace = MAIN): void {
  act(() => {
    for (const target of targets) {
      openInSidePanel(main, target);
    }
  });
}

export function panel(): HTMLElement {
  return screen.getByRole("region", { name: "Side panel" });
}

export function noPanel(): boolean {
  return screen.queryByRole("region", { name: "Side panel" }) === null;
}

export function tab(name: string): HTMLElement {
  return within(panel()).getByRole("tab", { name });
}

export function tabNames(): string[] {
  return within(panel()).getAllByRole("tab").map((one) => one.textContent);
}

export function closeButton(name: string): HTMLElement {
  return tab(name).parentElement!.querySelector<HTMLElement>("button[aria-hidden]")!;
}

export function edge(): HTMLElement {
  return screen.getByRole("separator", { name: "Side panel width" });
}

/** Gives the panel and its container a width, which jsdom does not have. */
export function setWidths(widths: { panel: number; container: number }): void {
  Object.defineProperty(panel(), "offsetWidth", { configurable: true, get: () => widths.panel });
  Object.defineProperty(panel().parentElement!, "offsetWidth", { configurable: true, get: () => widths.container });
}

/** jsdom gives the focus to an element that is `inert`, and a browser does not. */
export function stubInert(): void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "focus")!;
  const focus = descriptor.value as (this: HTMLElement, options?: FocusOptions) => void;
  Object.defineProperty(HTMLElement.prototype, "focus", {
    ...descriptor,
    value(this: HTMLElement, options?: FocusOptions) {
      if (this.closest("[inert]") === null) {
        focus.call(this, options);
      }
    },
  });
  onTestFinished(() => {
    Object.defineProperty(HTMLElement.prototype, "focus", descriptor);
  });
}
