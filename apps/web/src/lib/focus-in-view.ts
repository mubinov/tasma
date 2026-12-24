import { focusDropped } from "./use-focus-lost";

const COVERED_CHAT = "data-covered-chat";

/** The attribute of the main chat while the side panel covers it. */
export const COVERED_CHAT_MARK = { [COVERED_CHAT]: "" };

const COVERED_CHAT_SELECTOR = `[${COVERED_CHAT}]`;

const TAB_PANEL_SELECTOR = '[role="tabpanel"]';

const SIDE_PANEL = "data-side-panel";

export const SIDE_PANEL_MARK = { [SIDE_PANEL]: "" };

/** The main chat around the element, when the side panel covers it. */
export function coveredChatOf(element: Element): Element | null {
  return element.closest(COVERED_CHAT_SELECTOR);
}

/**
 * Focuses the element, and scrolls the page only when the element does not
 * show whole. A focus scroll keeps its target clear of the page's scroll
 * padding also where no top bar covers the target, so a plain focus can move
 * the page for an element in a sticky column that shows.
 *
 * An element of a covered chat gives its place to the active tab of the side
 * panel, and a focus that is already outside the chat stays there.
 */
export function focusInView(element: HTMLElement | null): void {
  if (element === null) {
    return;
  }

  const covered = coveredChatOf(element);
  if (covered === null) {
    element.focus({ preventScroll: showsWhole(element) });
  } else if (focusDropped() || covered.contains(document.activeElement)) {
    focusActiveTab();
  }
}

const CHAT_HEADING = "data-chat-heading";

/**
 * The attribute of the heading of an open chat, which `focusChatHeading` finds.
 * A chat in the side panel does not have it.
 */
export const CHAT_HEADING_MARK = { [CHAT_HEADING]: "" };

export const CHAT_HEADING_SELECTOR = `[${CHAT_HEADING}]`;

const CHAT_TAB_HEADING = "data-chat-tab-heading";

/** The attribute of the heading of a chat in a tab of the side panel. */
export const CHAT_TAB_HEADING_MARK = { [CHAT_TAB_HEADING]: "" };

/** The heading of the chat around an element of its transcript. */
export function chatHeadingOf(element: Element): HTMLElement | null {
  const tabPanel = element.closest(TAB_PANEL_SELECTOR);

  return tabPanel === null
    ? document.querySelector<HTMLElement>(CHAT_HEADING_SELECTOR)
    : tabPanel.querySelector<HTMLElement>(`[${CHAT_TAB_HEADING}]`);
}

const NEW_CHAT = "data-new-chat";

export const NEW_CHAT_MARK = { [NEW_CHAT]: "" };

export const NEW_CHAT_SELECTOR = `[${NEW_CHAT}]`;

export const KIT_INPUT = 'textarea[aria-label="Message input"]';

const ATTACHMENT_REMOVE = "data-attachment-remove";

/** The attribute of a remove button of the row of attachments, which moves its own focus when it leaves. */
export const ATTACHMENT_REMOVE_MARK = { [ATTACHMENT_REMOVE]: "" };

export const ATTACHMENT_REMOVE_SELECTOR = `[${ATTACHMENT_REMOVE}]`;

const MISSING_FILE = "data-missing-file";

/** The attribute of the chip of a missing file of a sent message, which takes the focus of its item. */
export const MISSING_FILE_MARK = { [MISSING_FILE]: "" };

export const MISSING_FILE_SELECTOR = `[${MISSING_FILE}]`;

export function focusNewChatField(): void {
  focusInView(document.querySelector<HTMLElement>(`${NEW_CHAT_SELECTOR} ${KIT_INPUT}`));
}

export function focusChatHeading(): void {
  focusInView(document.querySelector<HTMLElement>(CHAT_HEADING_SELECTOR));
}

/** The active tab of the side panel. */
export function activeTab(panel: HTMLElement): HTMLElement {
  return panel.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')!;
}

/**
 * Focuses a tab after a commit that changes the tabs. Base UI numbers the tabs
 * in an update that follows the commit, and a tab that takes the focus before
 * it gives the tab stop of the list to a wrong number.
 */
export function focusTab(tab: HTMLElement): void {
  queueMicrotask(() => {
    focusInView(tab);
  });
}

/** The active tab of the side panel on the page. */
function shownActiveTab(): HTMLElement {
  return activeTab(document.querySelector<HTMLElement>(`[${SIDE_PANEL}]`)!);
}

/** Focuses the active tab of the side panel on the page. */
export function focusActiveTab(): void {
  focusTab(shownActiveTab());
}

/**
 * Focuses the active tab of the side panel on the page when no other move takes
 * the focus. The moves of a commit wait in microtasks, so the check waits for them.
 */
export function focusActiveTabIfDropped(): void {
  const tab = shownActiveTab();
  queueMicrotask(() => {
    if (focusDropped()) {
      focusInView(tab);
    }
  });
}

/**
 * The focus is on the heading of a chat, or on the active tab of the side
 * panel that covers the chat, where a move to the heading goes.
 */
export function chatHeadingFocused(): boolean {
  const active = document.activeElement!;

  return active.matches(CHAT_HEADING_SELECTOR)
    || (chatCovered() && active === shownActiveTab());
}

/** Inside the window, with no other element, such as a sticky bar, over its corners. */
function showsWhole(element: HTMLElement): boolean {
  const { left, top, right, bottom } = element.getBoundingClientRect();
  const hits = (x: number, y: number) => element.contains(document.elementFromPoint(x, y));

  return hits(left + 1, top + 1) && hits(right - 1, bottom - 1);
}

/** The tab panel around an element of its content. It is the scroll container of the content. */
export function tabPanelOf(element: Element): HTMLElement {
  return element.closest<HTMLElement>(TAB_PANEL_SELECTOR)!;
}

/** The side panel covers the main chat. */
export function chatCovered(): boolean {
  return document.querySelector(COVERED_CHAT_SELECTOR) !== null;
}
