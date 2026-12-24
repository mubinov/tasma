import { useLayoutEffect, type RefObject } from "react";
import { tabPanelOf } from "./focus-in-view";
import { focusDropped } from "./use-focus-lost";

/**
 * Moves the focus to the tab panel around `contentRef` when the focused element
 * of the content leaves the page and the content stays. The element can be a
 * link of a Markdown text, which has no hook of its own.
 */
export function useRemovedFocus(contentRef: RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const content = contentRef.current!;
    let last: Element | null = null;

    function noteFocus(event: FocusEvent): void {
      const target = event.target as Element;
      if (content.contains(target)) {
        last = target;
      } else if (target.closest('[role="menu"]') === null) {
        // The menu of a link renders outside the content, and gives the focus back to the link.
        last = null;
      }
    }

    // An engine can send this event during a removal, so the check waits for the end of the commit.
    function noteBlur(): void {
      queueMicrotask(() => {
        if (last?.isConnected === true && focusDropped()) {
          last = null;
        }
      });
    }

    const observer = new MutationObserver(() => {
      // The menu of a link stays open, with the focus, when a change of the text gives the link another element.
      // The focus then drops when the menu leaves.
      if (last?.isConnected === false && focusDropped()) {
        last = null;
        tabPanelOf(content).focus({ preventScroll: true });
      }
    });
    observer.observe(content, { childList: true, subtree: true });
    // The portal of a menu is a child of the body.
    observer.observe(document.body, { childList: true });
    document.addEventListener("focusin", noteFocus);
    document.addEventListener("focusout", noteBlur);

    return () => {
      observer.disconnect();
      document.removeEventListener("focusin", noteFocus);
      document.removeEventListener("focusout", noteBlur);
    };
  }, [contentRef]);
}
