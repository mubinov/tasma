import type { Menu } from "@base-ui/react/menu";
import { useLayoutEffect, useRef, useState, type FocusEvent, type RefObject } from "react";
import type { Picker } from "./chat-messages";
import { originFocus, registerPickerHandle, shortcutOrigin, type ShortcutOrigin } from "./picker-shortcut";
import { focusDropped } from "./use-focus-lost";

const CHECKED_ITEM = '[role="menuitemradio"][aria-checked="true"]:not([aria-disabled="true"])';

const ENABLED_ITEM = '[role^="menuitem"]:not([aria-disabled="true"])';

/** Where the focus goes when the menu closes: back to the origin, nowhere, or where Base UI moves it. */
type Close = "origin" | "none" | "default";

type PickerMenuInput = {
  picker: Picker;
  /** The values of the menu, in their order. */
  values: readonly string[];
  /** The trigger is `aria-disabled`, and the menu does not open. */
  disabled: boolean;
  loading: boolean;
};

export type PickerMenuPopup = {
  ref: RefObject<HTMLDivElement | null>;
  finalFocus: () => HTMLElement | boolean | null;
  onFocus: (event: FocusEvent<HTMLDivElement>) => void;
};

export type PickerMenuState = {
  triggerRef: RefObject<HTMLButtonElement | null>;
  open: boolean;
  onOpenChange: (open: boolean, details: Menu.Root.ChangeEventDetails) => void;
  /** The props of `Menu.Popup`. */
  popup: PickerMenuPopup;
};

function focusItem(popup: HTMLElement): void {
  const item = popup.querySelector<HTMLElement>(CHECKED_ITEM) ?? popup.querySelector<HTMLElement>(ENABLED_ITEM);
  item?.focus();
}

/**
 * The open state of a picker menu, and its shortcut in the chat view.
 *
 * - The menu closes when the ordered list of its values changes, and the focus
 *   goes to its trigger.
 * - A menu that a key opened gives the focus back to the element that had it
 *   before the key, after a pick, Escape or the key again. A pointer press
 *   outside and Tab move the focus as Base UI does.
 */
export function usePickerMenu({ picker, values, disabled, loading }: PickerMenuInput): PickerMenuState {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const valuesKey = JSON.stringify(values);
  const [shownKey, setShownKey] = useState(valuesKey);
  // Null for a menu that its trigger opened.
  const originRef = useRef<ShortcutOrigin | null>(null);
  // Null until the menu closes, and for a close by a change of the values.
  const closeRef = useRef<Close | null>(null);
  const focusItemRef = useRef(false);

  if (valuesKey !== shownKey) {
    setShownKey(valuesKey);
    setOpen(false);
  }

  function show(origin: ShortcutOrigin | null): void {
    originRef.current = origin;
    closeRef.current = null;
    focusItemRef.current = origin !== null;
    setOpen(true);
  }

  function hide(close: Close): void {
    closeRef.current = close;
    focusItemRef.current = false;
    setOpen(false);
  }

  // A menu that opens again during its close motion has the focus already, and Base UI does not move it.
  // Base UI takes the active item only from a focus event, and only after its own layout effects see the menu open.
  useLayoutEffect(() => {
    const popup = popupRef.current;
    if (!open || !focusItemRef.current || !popup?.contains(document.activeElement)) {
      return;
    }
    focusItemRef.current = false;
    queueMicrotask(() => {
      popup.focus();
      focusItem(popup);
    });
  }, [open]);

  useLayoutEffect(() => {
    const trigger = triggerRef.current!;

    return registerPickerHandle(trigger, {
      picker,
      disabled,
      loading,
      open,
      holds: (node) => popupRef.current?.contains(node) ?? false,
      show,
      hide: () => {
        hide("origin");
      },
      pass: () => {
        const origin = originRef.current ?? shortcutOrigin(trigger);
        hide("none");
        return origin;
      },
    });
  });

  return {
    triggerRef,
    open,
    onOpenChange: (next, { reason }) => {
      if (!next) {
        hide(reason === "item-press" || reason === "escape-key" ? "origin" : "default");
      } else if (!disabled) {
        show(null);
      }
    },
    popup: {
      ref: popupRef,
      finalFocus: () => {
        // Base UI keeps a focus that moved to another element only when `finalFocus` is not a function.
        if (!focusDropped() && !popupRef.current!.contains(document.activeElement)) {
          return false;
        }
        const origin = originRef.current;

        switch (closeRef.current) {
          case null:
            return triggerRef.current;
          case "none":
            return false;
          case "origin":
            return origin === null || originFocus(origin);
          case "default":
            return true;
        }
      },
      // Base UI focuses the popup of a menu that opens with no press of its trigger.
      onFocus: ({ currentTarget }) => {
        if (!focusItemRef.current) {
          return;
        }
        focusItemRef.current = false;
        focusItem(currentTarget);
      },
    },
  };
}
