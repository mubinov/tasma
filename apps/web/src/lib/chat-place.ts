const MESSAGE = "data-message-id";
const ITEM = "data-chat-item";
const TOOL_GROUP = "data-tool-group";

/** An item of a message that opens a target. Each screen that shows the chat finds it by these values. */
export type ChatItem = {
  /** The id of the message. */
  message: string;
  key: string;
  /** Its place among the items with the same key, in its group of tools or else in its message. */
  order: number;
  /** The key of the group of tools around it. */
  group: string | undefined;
};

/** An item, and the height of its top from the top of the scroll box of its chat. */
export type ChatItemPlace = ChatItem & { top: number };

/** The attribute with the key of an item. */
export function chatItemMark(kind: string, path?: string, line?: number): Record<string, string> {
  return { [ITEM]: [kind, line, path].join(" ") };
}

/** The attribute with the key of a group of tools, the id of its first tool. */
export function toolGroupMark(firstTool: string): Record<string, string> {
  return { [TOOL_GROUP]: firstTool };
}

// A path can hold any character, and a selector would need it escaped.
function withValue(root: Element, name: string, value: string): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(`[${name}]`)].filter((element) => element.getAttribute(name) === value);
}

/** The item of an element of a message that has a `chatItemMark`. */
export function chatItemOf(element: HTMLElement): ChatItem {
  const message = element.closest(`[${MESSAGE}]`)!;
  const group = element.closest(`[${TOOL_GROUP}]`);
  const key = element.getAttribute(ITEM)!;

  return {
    message: message.getAttribute(MESSAGE)!,
    key,
    order: withValue(group ?? message, ITEM, key).indexOf(element),
    group: group?.getAttribute(TOOL_GROUP) ?? undefined,
  };
}

/** What a chat holds of an item now. A closed group does not hold its items. */
type FoundItem = { message: HTMLElement; item: HTMLElement | undefined; group: HTMLElement | undefined };

/** Undefined when the root holds no such message. */
export function findChatItem(
  root: Element,
  { message: id, key, order, group: groupKey }: ChatItem,
): FoundItem | undefined {
  const message = withValue(root, MESSAGE, id)[0];
  if (message === undefined) {
    return undefined;
  }
  const group = groupKey === undefined ? undefined : withValue(message, TOOL_GROUP, groupKey)[0];
  const scope = groupKey === undefined ? message : group;

  return { message, item: scope && withValue(scope, ITEM, key)[order], group };
}

/** `offsetTop` leaves out the transform of the enter animation of a message, which `getBoundingClientRect` holds. */
export function topOf(element: HTMLElement, viewport: HTMLElement): number {
  return element.offsetParent === viewport
    ? element.offsetTop
    : element.getBoundingClientRect().top - viewport.getBoundingClientRect().top + viewport.scrollTop;
}

/** The top of an element of the message in the content of the viewport, without the enter animation of the message. */
export function topInContent(element: HTMLElement, message: HTMLElement, viewport: HTMLElement): number {
  return topOf(message, viewport) + element.getBoundingClientRect().top - message.getBoundingClientRect().top;
}

/** Where the item shows now in the scroll box of its chat, or undefined when the item or the box is gone. */
export function chatItemPlace(viewport: HTMLElement | null, item: ChatItem): ChatItemPlace | undefined {
  if (viewport === null) {
    return undefined;
  }
  const found = findChatItem(viewport, item);

  return found?.item && { ...item, top: topInContent(found.item, found.message, viewport) - viewport.scrollTop };
}
