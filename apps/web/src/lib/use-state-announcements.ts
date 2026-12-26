import { useEffect, useRef } from "react";
import { useNoticeStore } from "../store/notices";

/**
 * Announces each new state of the file `name`, also that of the mount, and the
 * end of a state. An empty `state` is no state. The end of a question is not
 * announced.
 */
export function useStateAnnouncements(name: string, state: string, isQuestion = false): void {
  const failureRef = useRef("");

  useEffect(() => {
    const { announce } = useNoticeStore.getState();
    if (state !== "") {
      announce(state);
    } else if (failureRef.current !== "") {
      announce(`${name} can be read again.`);
    }
    failureRef.current = isQuestion ? "" : state;
  }, [name, state, isQuestion]);
}
