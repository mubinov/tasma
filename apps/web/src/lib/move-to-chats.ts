import type { RegisteredRouter } from "@tanstack/react-router";
import type { ChatPlace } from "../api/queries";
import { useUiStore } from "../store/ui";
import type { ChatItemPlace } from "./chat-place";
import type { TaskPageChat } from "./main-chat";
import { openClickedFile } from "./open-file-in-panel";
import type { FileTarget, PanelTarget } from "./side-panel-targets";
import { latestOnTask } from "./step-action";
import { watchInput } from "./watch-input";

declare module "@tanstack/react-router" {
  // Declaration merging works on an interface only.
  // eslint-disable-next-line @typescript-eslint/consistent-type-definitions
  interface HistoryState {
    /** The id of the `ChatMove` that made the entry. */
    chatMove?: string;
  }
}

/** A move from the task page to the Chats screen, which opens the target in the side panel of the chat. */
export type ChatMove = {
  /** Random: a history entry keeps its id after a reload of the app, which takes the move away. */
  id: string;
  chat: ChatPlace;
  target: PanelTarget;
  /** The place of the clicked item, undefined when the item was gone at the move. */
  place: ChatItemPlace | undefined;
};

/** Gives the place of the clicked item at the time of the call. */
type Measure = () => ChatItemPlace | undefined;

/**
 * Opens the chat of the task page on the Chats screen, with the target in its
 * side panel and the clicked item at its height. The filter of the last Chats
 * screen stays. Does nothing when the task page no longer shows the chat.
 */
export function moveToChats(router: RegisteredRouter, chat: TaskPageChat, target: PanelTarget, measure: Measure): void {
  const { tag, task } = chat;
  const number = String(chat.chat);
  if (!latestOnTask(router, tag, task) || router.latestLocation.search.chat !== number) {
    return;
  }

  const { lastDashboard, setChatMove } = useUiStore.getState();
  const id = String(crypto.getRandomValues(new BigUint64Array(1))[0]);

  setChatMove({ id, chat, target, place: measure() });
  void router.navigate({
    to: "/",
    search: { project: lastDashboard?.project, q: lastDashboard?.q, task, chat: number },
    state: { chatMove: id },
  });
}

/**
 * The move of a file link, after the checks of `openClickedFile`. A page that
 * opens in the browser makes no move. A key press or a pointer press during the
 * checks stops the move, and so does a click with neither, which a screen reader
 * makes. It never rejects.
 */
export async function moveFileToChats(
  router: RegisteredRouter,
  chat: TaskPageChat,
  target: FileTarget,
  measure: Measure,
): Promise<void> {
  let stopped = false;
  const endWatch = watchInput(window, ["pointerdown", "click"], () => {
    stopped = true;
  });

  await openClickedFile(router.options.context, target, (checked) => {
    if (!stopped) {
      moveToChats(router, chat, checked, measure);
    }
  });
  endWatch();
}
