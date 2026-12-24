import { useLayoutEffect, type RefObject } from "react";
import type { ChatPlace } from "../api/queries";
import { panelView, useSidePanelStore } from "../store/side-panel";
import { tabPanelOf } from "./focus-in-view";
import { targetKey, type PanelTarget } from "./side-panel-targets";

/**
 * Keeps the scroll position of a tab of the side panel while its content is not
 * on the page. The component that shows the content calls it, so a loading
 * state restores and saves nothing. `contentRef` is an element of the content,
 * and `scrollerOf` gives its scroll container.
 */
export function useKeptScroll(
  main: ChatPlace,
  target: PanelTarget,
  contentRef: RefObject<HTMLElement | null>,
  scrollerOf: (content: HTMLElement) => HTMLElement = tabPanelOf,
): void {
  const { tag, task, chat } = main;
  const key = targetKey(target);

  useLayoutEffect(() => {
    const place: ChatPlace = { tag, task, chat };
    // Found from the content: React sets the ref of the tab panel after the layout effects of its content.
    const scroller = scrollerOf(contentRef.current!);
    scroller.scrollTop = panelView(place, key)?.scrollTop ?? 0;

    return () => {
      useSidePanelStore.getState().saveView(place, key, { scrollTop: scroller.scrollTop });
    };
  }, [tag, task, chat, key, contentRef, scrollerOf]);
}
