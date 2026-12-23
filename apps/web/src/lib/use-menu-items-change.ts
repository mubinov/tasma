import { useEffectEvent, useLayoutEffect, type RefObject } from "react";
import { focusDropped } from "./use-focus-lost";

/**
 * Keeps the highlight of an open Base UI radio menu on its focused item when
 * the items change. When that item left the menu, focus goes to the checked
 * item, or to the first one, so that Enter never picks an item by its place.
 *
 * @param itemKeys The React keys of the items, in order. A key that follows the
 *   value of its item keeps focus on the same value. An item whose place changes
 *   needs a new `label` too, or Base UI gives it its new index too late.
 */
export function useMenuItemsChange(
  popupRef: RefObject<HTMLElement | null>,
  open: boolean,
  itemKeys: readonly string[],
): void {
  const sync = useEffectEvent(() => {
    const popup = popupRef.current;
    if (!open || popup === null) {
      return;
    }
    const itemLeft = focusDropped();

    // Base UI gives the items that registered in this commit their new indexes in a render right after it.
    queueMicrotask(() => {
      if (itemLeft) {
        const item = popup.querySelector<HTMLElement>("[role=menuitemradio][aria-checked=true]")
          ?? popup.querySelector<HTMLElement>("[role=menuitemradio]");
        item!.focus();
      } else if (popup.contains(document.activeElement)) {
        // Base UI highlights by index, and reads the index of an item again only when the item gets focus.
        document.activeElement!.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
      }
    });
  });

  const keys = JSON.stringify(itemKeys);
  useLayoutEffect(() => {
    sync();
  }, [keys]);
}
