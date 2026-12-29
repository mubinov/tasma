import { useAui, useThreadViewportStore } from "@assistant-ui/react";
import { useRouter } from "@tanstack/react-router";
import { chatItemOf, chatItemPlace, type ChatItemPlace } from "./chat-place";
import { useMainChat, useTaskPageChat } from "./main-chat";
import { moveFileToChats, moveToChats } from "./move-to-chats";
import { openClickedFile } from "./open-file-in-panel";
import { openInSidePanel } from "./open-in-side-panel";
import type { FileTarget, PanelTarget } from "./side-panel-targets";

/** Opens a target from an element with a `chatItemMark`. */
export type TargetOpener = {
  open: (target: PanelTarget, element: HTMLElement) => void;
  /** For a click on a file link, which can open an HTML page in the browser. */
  openFile: (target: FileTarget, element: HTMLElement) => void;
};

/**
 * Opens a target in the side panel of the main chat. In a message of the chat
 * of the task page, the chat first moves to the Chats screen. Undefined where
 * no side panel can open.
 */
export function useTargetOpener(): TargetOpener | undefined {
  const router = useRouter();
  const main = useMainChat();
  const taskChat = useTaskPageChat();
  const inMessage = useAui().optional.message !== undefined;
  const thread = useThreadViewportStore({ optional: true });

  if (main !== undefined) {
    return {
      open: (target) => {
        openInSidePanel(main, target);
      },
      openFile: (target) => {
        void openClickedFile(router.options.context, target, (checked) => {
          openInSidePanel(main, checked);
        });
      },
    };
  }
  if (taskChat === undefined || !inMessage) {
    return undefined;
  }
  // The message of the element can render again before the measure, so the item is read at once and found again then.
  function measureOf(element: HTMLElement): () => ChatItemPlace | undefined {
    const item = chatItemOf(element);
    return () => chatItemPlace(thread!.getState().element.viewport, item);
  }
  return {
    open: (target, element) => {
      moveToChats(router, taskChat, target, measureOf(element));
    },
    openFile: (target, element) => {
      void moveFileToChats(router, taskChat, target, measureOf(element));
    },
  };
}
