import { useEffect, useEffectEvent, useRef } from "react";

/** One key per menu that is open or in its close motion. */
const openMenus = new Set<object>();
const pendingResults: (() => void)[] = [];

function afterMenuClose(show: () => void): void {
  if (openMenus.size === 0) {
    show();
  } else {
    pendingResults.push(show);
  }
}

/**
 * Holds the result of a menu item until every menu that uses this hook has
 * closed: focus then returns to the trigger of the last menu, and the screen
 * reader reading that trigger would cut off an announcement made at the same
 * time. A slow result can land while the same menu or another menu is open,
 * and it waits for their close.
 */
export function useAfterMenuClose() {
  const keyRef = useRef({});

  /**
   * Base UI returns the focus after `onOpenChangeComplete`. A trigger can leave the page with the result, and a host
   * sees the lost focus only when the trigger has it.
   */
  function afterFocusReturn(show: () => void): void {
    afterMenuClose(() => {
      requestAnimationFrame(show);
    });
  }

  /** For `onOpenChange` of the menu. */
  function menuOpened(): void {
    openMenus.add(keyRef.current);
  }

  /** For `onOpenChangeComplete` of the menu, after its close motion. */
  function menuClosed(): void {
    if (!openMenus.delete(keyRef.current) || openMenus.size > 0) {
      return;
    }

    // The React Compiler drops an alias of a module variable that is then reassigned, so the queue empties in place.
    for (const show of pendingResults.splice(0)) {
      show();
    }
  }

  const closedByUnmount = useEffectEvent(menuClosed);

  useEffect(
    () => () => {
      closedByUnmount();
    },
    [],
  );

  return { afterMenuClose, afterFocusReturn, menuOpened, menuClosed };
}
