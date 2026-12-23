import { useEffectEvent, useLayoutEffect, useRef, type RefObject } from "react";
import { focusActiveTab, focusActiveTabIfDropped } from "./focus-in-view";

/**
 * Moves the focus to the active tab when the side panel starts to cover the
 * main chat with the focus in it, and when a popup closes with the focus in it
 * while the chat is covered: the popups of the chat return the focus to an
 * element of the chat, which is `inert` and refuses it.
 */
export function useCoveredChatFocus(covered: boolean, chatRef: RefObject<HTMLElement | null>): void {
  const heldRef = useRef(false);
  // The element can come and go while `covered` stays, so it is read when the check runs.
  const noteHeld = useEffectEvent(() => {
    heldRef.current = chatRef.current?.contains(document.activeElement) === true;
  });

  useLayoutEffect(() => {
    if (!covered) {
      return () => {
        // A layout cleanup runs before the browser takes the focus away from an `inert` element.
        noteHeld();
      };
    }

    if (heldRef.current) {
      heldRef.current = false;
      focusActiveTab();
    }

    let lastFocused = document.activeElement;
    function noteFocus(event: FocusEvent): void {
      lastFocused = event.target as Element;
    }
    // Each popup renders in a child of <body>.
    const observer = new MutationObserver(() => {
      if (lastFocused?.isConnected === false) {
        focusActiveTabIfDropped();
      }
    });
    document.addEventListener("focusin", noteFocus);
    observer.observe(document.body, { childList: true });

    return () => {
      document.removeEventListener("focusin", noteFocus);
      observer.disconnect();
    };
  }, [covered]);
}
