import type { ComposerFiles } from "@kit/components/assistant-ui/elements/thread.aui";
import { useNoticeStore } from "../store/notices";

const WAITING_FOR_FILES = "Waiting for attachments";

/** The `files` of the runtime extras of a composer. */
export const COMPOSER_FILES: ComposerFiles = {
  waitingText: WAITING_FOR_FILES,
  onHeld: () => {
    useNoticeStore.getState().announce(WAITING_FOR_FILES);
  },
};
