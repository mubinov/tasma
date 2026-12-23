/**
 * Focuses the element, and scrolls the page only when the element does not
 * show whole. A focus scroll keeps its target clear of the page's scroll
 * padding also where no top bar covers the target, so a plain focus can move
 * the page for an element in a sticky column that shows.
 */
export function focusInView(element: HTMLElement | null): void {
  if (element !== null) {
    element.focus({ preventScroll: showsWhole(element) });
  }
}

const CHAT_HEADING = "data-chat-heading";

/** The attribute of the heading of an open chat, which `focusChatHeading` finds. */
export const CHAT_HEADING_MARK = { [CHAT_HEADING]: "" };

export const CHAT_HEADING_SELECTOR = `[${CHAT_HEADING}]`;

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

/** Inside the window, with no other element, such as a sticky bar, over its corners. */
function showsWhole(element: HTMLElement): boolean {
  const { left, top, right, bottom } = element.getBoundingClientRect();
  const hits = (x: number, y: number) => element.contains(document.elementFromPoint(x, y));

  return hits(left + 1, top + 1) && hits(right - 1, bottom - 1);
}
