import type { KeyboardEvent } from "react";

const LINK_MENU = "data-link-menu";

/** The attribute of a link with a menu, which the show-menu action of VoiceOver opens too. */
export const LINK_MENU_MARK = { [LINK_MENU]: "" } as const;

export function hasLinkMenu(element: Element | null): element is Element {
  return element?.hasAttribute(LINK_MENU) === true;
}

/** The positioner puts the top of the menu this far above the point of its event. It is the default of Base UI. */
export const MENU_RISE = 5;

/** The `contextmenu` events that `openBelow` sends. */
const sentEvents = new WeakSet<Event>();

export function sentByOpenBelow(event: Event): boolean {
  return sentEvents.has(event);
}

/** Opens the menu of `link` with its top at the bottom of the first line box of the link. */
export function openBelow(link: Element): void {
  // The link has focus, so it has a line box.
  const line = link.getClientRects()[0]!;
  const event = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    clientX: line.left,
    clientY: line.bottom + MENU_RISE,
  });
  sentEvents.add(event);
  link.dispatchEvent(event);
}

/** Control-Return, the key that opens the menu of a link. */
export function isLinkMenuKey(event: KeyboardEvent): boolean {
  return event.key === "Enter" && event.ctrlKey && !event.shiftKey && !event.altKey && !event.metaKey;
}
