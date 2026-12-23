import { useEffect, useRef } from "react";

type Action = () => void;

// A press that opens the native context menu or starts a drag sends no `pointerup`.
const PRESS_ENDS = ["pointerup", "pointercancel", "contextmenu", "dragend"] as const;

/**
 * Runs an action at once, or after the click when a pointer button is down.
 *
 * It is for an action that moves controls: one that moves away under a press
 * gets no click, and a menu that opened on the press takes the release as a
 * pick of the item that it covers.
 */
export function useAfterPress(): (action: Action) => void {
  const pressedRef = useRef(false);
  const waitingRef = useRef<Action[]>([]);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;

    function start(): void {
      pressedRef.current = true;
    }

    function end(): void {
      pressedRef.current = false;
      // The browser sends the click after `pointerup`.
      timer = setTimeout(() => {
        const { current: actions } = waitingRef;
        waitingRef.current = [];
        for (const action of actions) {
          action();
        }
      });
    }

    window.addEventListener("pointerdown", start, true);
    for (const type of PRESS_ENDS) {
      window.addEventListener(type, end, true);
    }

    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointerdown", start, true);
      for (const type of PRESS_ENDS) {
        window.removeEventListener(type, end, true);
      }
    };
  }, []);

  return (action) => {
    if (pressedRef.current) {
      waitingRef.current.push(action);
    } else {
      action();
    }
  };
}
