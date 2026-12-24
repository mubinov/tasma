import { useEffectEvent, useLayoutEffect, type RefObject } from "react";

export type ScrollPlace = { scrollTop: number; scrollLeft: number };

/** Moves the scroll region to `start` when it mounts. Another `start` later moves nothing. */
export function useStartScroll(regionRef: RefObject<HTMLElement | null>, start: ScrollPlace | undefined): void {
  const moveToStart = useEffectEvent(() => {
    if (start !== undefined) {
      const region = regionRef.current!;
      region.scrollTop = start.scrollTop;
      region.scrollLeft = start.scrollLeft;
    }
  });

  useLayoutEffect(() => {
    moveToStart();
  }, []);
}
