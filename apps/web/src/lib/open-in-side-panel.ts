import type { ChatPlace } from "../api/queries";
import { useNoticeStore } from "../store/notices";
import { useSidePanelStore } from "../store/side-panel";
import { targetTitle, type PanelTarget } from "./side-panel-targets";

/** The one way to open a tab in the side panel of a main chat. */
export function openInSidePanel(main: ChatPlace, target: PanelTarget): void {
  useSidePanelStore.getState().openTarget(main, target);
  useNoticeStore.getState().announce(`${targetTitle(target, main)} opened in the side panel`);
}
