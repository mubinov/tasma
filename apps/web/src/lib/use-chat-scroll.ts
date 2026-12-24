import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import type { ChatMessage } from "./chat-fold";
import { findChatItem, topInContent, topOf, type ChatItemPlace } from "./chat-place";
import { KIT_INPUT } from "./focus-in-view";
import { watchInput } from "./watch-input";

export type ChatScrollInput = {
  /** The scroll box of the thread, null before it mounts. */
  viewport: HTMLElement | null;
  /** The message that the chat opens at, undefined for the end. */
  openId: string | undefined;
  /** The place that the chat opens at, which wins over `openId` when the thread holds its message. */
  place: ChatItemPlace | undefined;
  /** The last message of the ready view. The open scroll waits for the thread to hold it. */
  lastId: string | undefined;
  /** The messages that the kit thread holds now. */
  messages: readonly { id: string }[];
  /** The result of `chatUserSeq` for the view. */
  userSeq: number;
  ownTurn: boolean;
  /** The kit last saw the reader at the end. A measure in an effect also holds the new content of its commit. */
  atEnd: boolean;
  scrollToBottom: (config: { behavior: ScrollBehavior }) => void;
  onFollow: (follow: boolean) => void;
};

/** The id of the message that a chat opens at, or undefined for the end. */
export function chatOpenMessageId(
  messages: readonly ChatMessage[],
  seen: number | undefined,
  busy: boolean,
): string | undefined {
  if (busy || seen === undefined) {
    return undefined;
  }
  return messages.find(({ seq }) => seq > seen)?.id;
}

/** The `seq` of the newest message of the user, or 0 with none. */
export function chatUserSeq(messages: readonly ChatMessage[]): number {
  return messages.findLast(({ role }) => role === "user")?.seq ?? 0;
}

function scrollToOpenPlace(
  viewport: HTMLElement,
  openId: string | undefined,
  scrollToBottom: ChatScrollInput["scrollToBottom"],
): void {
  if (openId === undefined) {
    viewport.scrollTo({ top: viewport.scrollHeight, behavior: "instant" });
    return;
  }
  const element = viewport.querySelector<HTMLElement>(`[data-message-id="${openId}"]`);
  if (element === null) {
    scrollToBottom({ behavior: "instant" });
    return;
  }
  viewport.scrollTo({ top: topOf(element, viewport), behavior: "instant" });
}

function focusInMessage(viewport: HTMLElement): Element | null {
  const active = document.activeElement;

  return active !== null && viewport.contains(active) && active.closest("[data-message-id]") !== null
    ? active
    : null;
}

function keyboardFocusInMessage(viewport: HTMLElement): boolean {
  return focusInMessage(viewport)?.matches(":focus-visible") ?? false;
}

type HeldFocus = { element: Element; top: number };

function topInView(element: Element, viewport: HTMLElement): number {
  return element.getBoundingClientRect().top - viewport.getBoundingClientRect().top;
}

/** The box of the thread that holds the composer and no message. It covers the end of the view. */
function footerOf(viewport: HTMLElement, message: Element): Element {
  let footer = viewport.querySelector(KIT_INPUT)!;
  while (!footer.parentElement!.contains(message)) {
    footer = footer.parentElement!;
  }
  return footer;
}

function ringOf(element: Element): number {
  const { outlineWidth, outlineOffset } = getComputedStyle(element);
  return parseFloat(outlineWidth) + parseFloat(outlineOffset);
}

/**
 * The tops in the window between which the element of a message shows whole
 * with its focus ring: from the top of the view to 1 px above the footer,
 * because the hold lets the element move down by less than 1 px. An element
 * that is too tall gets the top of the view.
 */
function shownTops(viewport: HTMLElement, element: Element): { first: number; last: number } {
  const ring = ringOf(element);
  const { top, bottom } = element.getBoundingClientRect();
  const first = viewport.getBoundingClientRect().top + ring;
  const footerTop = footerOf(viewport, element).getBoundingClientRect().top;
  return { first, last: Math.max(first, footerTop - 1 - ring - (bottom - top)) };
}

/**
 * The scroll position that shows the item of a place whole, as near as possible
 * to its height. A closed group stands for its items. With neither, the top of
 * the message is at the top of the view. Undefined when the thread does not
 * hold the message.
 */
function placeScrollTop(viewport: HTMLElement, place: ChatItemPlace): number | undefined {
  const found = findChatItem(viewport, place);
  if (found === undefined) {
    return undefined;
  }
  const element = found.item ?? found.group;
  if (element === undefined) {
    return topOf(found.message, viewport);
  }
  const { first, last } = shownTops(viewport, element);
  const view = viewport.getBoundingClientRect().top;
  const top = Math.min(Math.max(view + place.top, first), last) - view;
  return topInContent(element, found.message, viewport) - top;
}

/** False when the thread does not hold the message of the place. */
function scrollToPlace(viewport: HTMLElement, place: ChatItemPlace): boolean {
  const top = placeScrollTop(viewport, place);
  if (top === undefined) {
    return false;
  }
  viewport.scrollTo({ top, behavior: "instant" });
  return true;
}

/**
 * Scrolls a new keyboard focus in a message into the tops of `shownTops` at
 * once. In WebKit, content that grows above the element ends the smooth scroll
 * of the focus before the element shows. A scroll event follows, as after a
 * scroll of the hold.
 */
function showFocus(viewport: HTMLElement, element: Element): void {
  const { first, last } = shownTops(viewport, element);
  const { top } = element.getBoundingClientRect();
  const shift = top - Math.min(Math.max(top, first), last);
  if (Math.abs(shift) >= 1) {
    viewport.scrollTo({ top: viewport.scrollTop + shift, behavior: "instant" });
    viewport.dispatchEvent(new Event("scroll"));
  }
}

/**
 * The focused element of a message and the top in the view to hold it at, or
 * undefined when it is out of view. With `lifts`, an element below the tops of
 * `shownTops` moves up to the last one: WebKit does not scroll to a focused
 * element that the footer covers.
 */
function focusToHold(viewport: HTMLElement, lifts: boolean): HeldFocus | undefined {
  const element = focusInMessage(viewport);
  if (element === null) {
    return undefined;
  }
  const { top, bottom } = element.getBoundingClientRect();
  const view = viewport.getBoundingClientRect();
  if (bottom <= view.top || top >= view.bottom) {
    return undefined;
  }
  return { element, top: (lifts ? Math.min(top, shownTops(viewport, element).last) : top) - view.top };
}

const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"]);

/** Space, also with Shift, scrolls the view unless it presses a button. A message holds no text field. */
function scrollsView({ key, target }: KeyboardEvent): boolean {
  return SCROLL_KEYS.has(key) || (key === " " && !(target instanceof HTMLButtonElement));
}

/**
 * Keeps the focused element of a message at its place in the view while the
 * content changes size. An element out of view is not held, so a reader who
 * scrolled away keeps their text. Only a focus change and a scroll of the reader
 * measure the place again: the browser rounds each scroll, and a measure after
 * it adds up the errors. A scroll event at the place of its own last scroll, or
 * at the place of the last event, is skipped, because content that came after
 * that scroll is not held yet. WebKit can send two events for one scroll, and
 * the scroll of `showFocus` sends its own event before the one of the browser.
 *
 * A scroll gesture of the reader ends the hold until the next focus change: in
 * WebKit each scroll of the hold cancels the scroll of the reader in progress.
 * For the same reason only a scroll toward the end lifts the element, as the
 * scroll of the kit to the end after a message does.
 *
 * The kit reads the end of the view in its mutation observer, before this one,
 * and asks for its button to the end when the content grew. A scroll event
 * directly after the scroll of the hold makes it read the end again in the
 * same microtask, before React renders the button. A button that renders even
 * for one frame stays visible for its whole transition.
 */
function holdFocus(viewport: HTMLElement): () => void {
  let held: HeldFocus | undefined;
  let released = false;
  let ownScrollTop: number | undefined;
  let lastScrollTop = viewport.scrollTop;
  const hold = (): void => {
    if (held === undefined) {
      return;
    }
    const shift = topInView(held.element, viewport) - held.top;
    if (Math.abs(shift) >= 1) {
      viewport.scrollTo({ top: viewport.scrollTop + shift, behavior: "instant" });
      ownScrollTop = viewport.scrollTop;
      viewport.dispatchEvent(new Event("scroll"));
    }
  };
  const take = (lifts = true): void => {
    held = released ? undefined : focusToHold(viewport, lifts);
    hold();
  };
  // A focus that is not keyboard focus ends the pause, and with it the hold.
  const onFocusIn = (): void => {
    released = focusInMessage(viewport)?.matches(":focus-visible") !== true;
    take();
  };
  const release = (): void => {
    released = true;
    held = undefined;
  };
  const onKeyDown = (event: KeyboardEvent): void => {
    if (scrollsView(event)) {
      release();
    }
  };
  // In WebKit the held element can leave the page with no `focusout`.
  const keep = (): void => {
    if (held?.element === document.activeElement) {
      hold();
    } else {
      take();
    }
  };
  const onScroll = (): void => {
    const { scrollTop } = viewport;
    if (scrollTop !== ownScrollTop && scrollTop !== lastScrollTop) {
      ownScrollTop = undefined;
      take(scrollTop > lastScrollTop);
    }
    lastScrollTop = viewport.scrollTop;
  };
  const resizes = new ResizeObserver(keep);
  const mutations = new MutationObserver(keep);

  for (const child of viewport.children) {
    resizes.observe(child);
  }
  mutations.observe(viewport, { childList: true, subtree: true, attributes: true, characterData: true });
  viewport.addEventListener("focusin", onFocusIn);
  viewport.addEventListener("scroll", onScroll);
  viewport.addEventListener("wheel", release, { passive: true });
  viewport.addEventListener("pointerdown", release);
  viewport.addEventListener("keydown", onKeyDown);
  take();
  return () => {
    resizes.disconnect();
    mutations.disconnect();
    viewport.removeEventListener("focusin", onFocusIn);
    viewport.removeEventListener("scroll", onScroll);
    viewport.removeEventListener("wheel", release);
    viewport.removeEventListener("pointerdown", release);
    viewport.removeEventListener("keydown", onKeyDown);
  };
}

/**
 * A window that lost focus keeps `activeElement`, but `:focus-visible` stops
 * matching, so a check without focus keeps the pause as it is.
 */
function checkFocus(viewport: HTMLElement | null, setPaused: (paused: boolean) => void): void {
  if (viewport !== null && document.hasFocus()) {
    setPaused(keyboardFocusInMessage(viewport));
  }
}

/**
 * Scrolls to the place again at each change of the width of the thread, until
 * the first input of the user or another scroll of the thread. A new width can
 * change the scroll position before the resize observer runs, so a scroll event
 * at a new width does not end it.
 */
function keepPlace(viewport: HTMLElement, place: ChatItemPlace): () => void {
  let width = viewport.clientWidth;
  let ownScrollTop = viewport.scrollTop;
  const resizes = new ResizeObserver(() => {
    if (viewport.clientWidth !== width) {
      width = viewport.clientWidth;
      scrollToPlace(viewport, place);
      ownScrollTop = viewport.scrollTop;
    }
  });
  const onScroll = (): void => {
    if (viewport.clientWidth === width && Math.abs(viewport.scrollTop - ownScrollTop) >= 1) {
      end();
    }
  };
  // A screen reader can press a control with a click alone.
  const stopWatch = watchInput(window, ["click", "pointerdown", "wheel"], end);

  function end(): void {
    resizes.disconnect();
    stopWatch();
    viewport.removeEventListener("scroll", onScroll);
  }

  resizes.observe(viewport);
  viewport.addEventListener("scroll", onScroll);
  return end;
}

/**
 * Puts the thread at its open place one time, and tells the host when the kit
 * may follow new content. A chat that opens at a message or at the place of an
 * item may follow after its open scroll, and a chat that opens at its end from
 * the mount. None may while keyboard focus is in a message: the focused element
 * then keeps its place in the view until the reader scrolls. The kit then
 * follows only from the end.
 * A message of the user scrolls to the end. An own turn does not, because it
 * starts with no action of the user, who can be reading older messages. The kit
 * ends its pause for an opened disclosure at each run start, so an own turn that
 * finds the reader away from the end stops the follow for one commit: the kit
 * reads the place of the reader when the follow starts again.
 */
export function useChatScroll(
  { viewport, openId, place, lastId, messages, userSeq, ownTurn, atEnd, scrollToBottom, onFollow }: ChatScrollInput,
): void {
  const [opened, setOpened] = useState(false);
  const [paused, setPaused] = useState(false);
  const [refollow, setRefollow] = useState(false);
  const follow = ((openId === undefined && place === undefined) || opened) && !paused;
  const report = useEffectEvent(onFollow);
  const holdsLast = messages.some(({ id }) => id === lastId);
  const lastUserSeqRef = useRef(userSeq);
  const lastOwnTurnRef = useRef(ownTurn);

  useEffect(() => {
    if (userSeq > lastUserSeqRef.current) {
      scrollToBottom({ behavior: "auto" });
    }
    lastUserSeqRef.current = userSeq;
  }, [userSeq, scrollToBottom]);

  // Layout effects, so the follow stops before the kit reports the size of the new content.
  useLayoutEffect(() => {
    if (ownTurn && !lastOwnTurnRef.current && follow && !atEnd) {
      report(false);
      setRefollow(true);
    }
    lastOwnTurnRef.current = ownTurn;
  }, [ownTurn, follow, atEnd]);

  useLayoutEffect(() => {
    if (refollow) {
      report(follow);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the follow starts again after one commit
      setRefollow(false);
    }
  }, [refollow, follow]);

  useLayoutEffect(() => {
    if (opened || viewport === null || !holdsLast) {
      return;
    }
    if (place === undefined || !scrollToPlace(viewport, place)) {
      scrollToOpenPlace(viewport, openId, scrollToBottom);
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the follow starts from the place after this scroll
    setOpened(true);
  }, [opened, viewport, openId, place, holdsLast, scrollToBottom]);

  useLayoutEffect(
    () => (opened && viewport !== null && place !== undefined ? keepPlace(viewport, place) : undefined),
    [opened, viewport, place],
  );

  // WebKit sends no `focusout` when the focused element leaves the page.
  useLayoutEffect(() => {
    checkFocus(viewport, setPaused);
  }, [viewport, messages]);

  useEffect(() => {
    if (viewport === null) {
      return undefined;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A window that gets focus back focuses the same element again, which stays where the reader left it.
    let shown: Element | null = null;
    const check = (): void => {
      checkFocus(viewport, setPaused);
    };
    const onFocusIn = (): void => {
      const focused = focusInMessage(viewport);
      if (focused !== null && focused !== shown && focused.matches(":focus-visible")) {
        showFocus(viewport, focused);
      }
      shown = focused;
      check();
    };
    // `activeElement` holds the new focus only in the next task. A window that loses focus gives no `relatedTarget`.
    const onFocusOut = ({ relatedTarget }: FocusEvent): void => {
      if (relatedTarget !== null) {
        shown = null;
      }
      clearTimeout(timer);
      timer = setTimeout(check, 0);
    };

    viewport.addEventListener("focusin", onFocusIn);
    viewport.addEventListener("focusout", onFocusOut);
    viewport.addEventListener("scroll", check);
    return () => {
      clearTimeout(timer);
      viewport.removeEventListener("focusin", onFocusIn);
      viewport.removeEventListener("focusout", onFocusOut);
      viewport.removeEventListener("scroll", check);
    };
  }, [viewport]);

  useEffect(() => {
    if (!paused || viewport === null) {
      return undefined;
    }
    return holdFocus(viewport);
  }, [paused, viewport]);

  useEffect(() => {
    report(follow);
  }, [follow]);
}
