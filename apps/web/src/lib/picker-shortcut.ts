import type { KeyboardEvent } from "react";
import { useNoticeStore } from "../store/notices";
import type { Picker } from "./chat-messages";
import {
  PICKER_LINE_SELECTOR,
  PICKER_TRIGGER_SELECTOR,
  pickerPlace,
  pickerPlaceFocus,
  pickerTriggers,
  type PickerPlace,
} from "./picker-line";
import { pressedLetter } from "./pressed-letter";

const DIALOG = '[role="dialog"], [role="alertdialog"]';

/** The key caps of a picker shortcut before its letter. */
export const SHORTCUT_MODIFIER_CAPS = ["⇧", "⌘"] as const;

/** The value of `aria-keyshortcuts` for the shortcut of the picker. */
export function pickerKeyShortcuts({ key }: Picker): string | undefined {
  return key === undefined ? undefined : `Meta+Shift+${key}`;
}

/** The letter of a picker shortcut that the press holds: Command and Shift with a letter, and no Control or Option. */
export function shortcutLetter(
  press: Pick<KeyboardEvent, "key" | "code" | "metaKey" | "shiftKey" | "altKey" | "ctrlKey">,
): string | null {
  const { metaKey, shiftKey, altKey, ctrlKey } = press;

  return metaKey && shiftKey && !altKey && !ctrlKey ? pressedLetter(press) : null;
}

/** The element that had the focus before a key opened a menu, and its place when it is a picker trigger. */
export type ShortcutOrigin = { element: HTMLElement; place: PickerPlace | null };

export function shortcutOrigin(element: HTMLElement): ShortcutOrigin {
  return { element, place: element.matches(PICKER_TRIGGER_SELECTOR) ? pickerPlace(element) : null };
}

/**
 * The element for the focus when a menu that a key opened closes: the origin,
 * else by `pickerPlaceFocus` from the place of a trigger that left, else true,
 * the default of the menu.
 */
export function originFocus({ element, place }: ShortcutOrigin): HTMLElement | true {
  if (element.isConnected) {
    return element;
  }
  return (place === null ? null : pickerPlaceFocus(place)) ?? true;
}

/** What the shortcuts of a chat view use of a picker of its line. */
export type PickerHandle = {
  picker: Picker;
  /** The trigger is `aria-disabled`, and the menu does not open. */
  disabled: boolean;
  loading: boolean;
  open: boolean;
  /** The node is in the menu, also while the menu closes and stays in the page for its motion. */
  holds: (node: Node) => boolean;
  /** Opens the menu with the focus on its checked item, else its first item. The focus goes back to `origin` after. */
  show: (origin: ShortcutOrigin) => void;
  /** Closes the menu and gives the focus back. */
  hide: () => void;
  /** Closes the menu with no move of the focus, and gives where the focus goes back to after the next menu. */
  pass: () => ShortcutOrigin;
};

const HANDLES = new WeakMap<Element, PickerHandle>();

/** Gives the shortcuts of the view the picker of a trigger of its picker line, until the returned cleanup runs. */
export function registerPickerHandle(trigger: Element, handle: PickerHandle): () => void {
  HANDLES.set(trigger, handle);

  return () => {
    HANDLES.delete(trigger);
  };
}

/** The key presses that a handler took: a press in a menu can reach the handler of its view a second time. */
const TAKEN = new WeakSet<Event>();

/**
 * The `onKeyDown` of a chat view, around the thread of its composer. The keys
 * of the menus of its picker line reach it through the React tree. Cmd+Shift
 * with the letter of a picker opens its menu, closes it when it is open, and
 * takes the place of another menu of the line that is open, or that closes
 * with the focus still in it.
 */
export function pickerShortcutKeyDown(event: KeyboardEvent<HTMLElement>): void {
  const letter = shortcutLetter(event);
  if (letter === null || event.repeat || TAKEN.has(event.nativeEvent)) {
    return;
  }
  TAKEN.add(event.nativeEvent);
  const target = event.target as HTMLElement;
  const line = event.currentTarget.querySelector(PICKER_LINE_SELECTOR);
  if (target.closest(DIALOG) !== null || line === null) {
    return;
  }
  const handles = pickerTriggers(line).map((trigger) => HANDLES.get(trigger)!);
  const wanted = handles.find(({ picker }) => picker.key === letter);
  if (wanted === undefined) {
    return;
  }
  if (wanted.disabled) {
    if (wanted.loading) {
      useNoticeStore.getState().announce(`${wanted.picker.name} is loading`);
    }
    return;
  }

  event.preventDefault();
  const shown = handles.find(({ open }) => open) ?? handles.find(({ holds }) => holds(target));
  if (shown === wanted && wanted.open) {
    wanted.hide();
    return;
  }
  wanted.show(shown === undefined ? shortcutOrigin(target) : shown.pass());
}
