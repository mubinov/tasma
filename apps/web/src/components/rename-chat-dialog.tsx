import { Dialog } from "@base-ui/react/dialog";
import { Field } from "@base-ui/react/field";
import { useMutation, type QueryClient } from "@tanstack/react-query";
import type { Client } from "@tasma/protocol";
import { useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { chatRenameOptions, refusalWords, type WriteError } from "../api/mutations";
import { BLANK_CHAT_NAME, isBlankTitle } from "../lib/text-draft";
import { useFocusEmptiedWhileOpening } from "../lib/use-focus-emptied-while-opening";
import { chatRenameFailureLine } from "../lib/write-failure";
import { asSentences, useNoticeStore } from "../store/notices";
import { useModalDialog } from "../store/ui";
import {
  BUTTON_CLASS,
  BUTTON_FILLED_CLASS,
  DIALOG_ACTIONS_CLASS,
  DIALOG_PANEL_CLASS,
  DIALOG_SCRIM_CLASS,
  DIALOG_VIEWPORT_CLASS,
  FIELD_BORDER_CLASS,
  FIELD_ERROR_CLASS,
  LABEL_CLASS,
  NOTICE_WORDS_CLASS,
} from "./control-classes";

const CANNOT_CANCEL = "The chat is being renamed and cannot be cancelled now.";

/** The most code points that the daemon takes in a title. */
const MAX_LENGTH = 200;

// The border of a field with an error keeps the `signal` colour while it has the focus, so the ring shows the focus.
const NAME_CLASS = `mt-1.5 h-8 w-full rounded-control bg-surface px-2.5 text-sm text-text data-invalid:focus:ring-2 data-invalid:focus:ring-focus ${FIELD_BORDER_CLASS}`;

type NameError = { line: string; words?: string };

export type RenameChatDialogProps = {
  queryClient: QueryClient;
  client: Client;
  tag: string;
  chat: number;
  /** The title at the open. */
  title: string;
  /** Read when the dialog closes: where the focus goes. */
  finalFocus: () => HTMLElement | null;
  onClose: () => void;
};

function announce(words: string): void {
  useNoticeStore.getState().announce(words);
}

/** The rename of a chat of a project. Mounted only while open. It stays open while the write runs. */
export function RenameChatDialog(
  { queryClient, client, tag, chat, title, finalFocus, onClose }: RenameChatDialogProps,
): ReactNode {
  const { mutateAsync: rename, isPending } = useMutation(chatRenameOptions(queryClient, client, { tag, chat }));
  const [name, setName] = useState(title);
  const [error, setError] = useState<NameError | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const sendingRef = useRef(false);
  // A write whose answer is lost can be done, so the title at the open can differ from the stored one after it.
  const sentRef = useRef(false);

  useFocusEmptiedWhileOpening(true);
  useModalDialog(true);

  function requestClose(): void {
    if (sendingRef.current) {
      announce(CANNOT_CANCEL);
      return;
    }
    onClose();
  }

  // `Field.Error` is not a live region: a move of the focus to the field reads it, and a focus already there does not.
  function showError(shown: NameError): void {
    const inName = document.activeElement === nameRef.current;

    // eslint-disable-next-line @eslint-react/dom-no-flush-sync -- the focus move reads the error this update renders
    flushSync(() => {
      setError(shown);
    });
    nameRef.current?.focus();
    if (inName) {
      announce(asSentences(shown.words === undefined ? [shown.line] : [shown.line, shown.words]));
    }
  }

  async function submit(): Promise<void> {
    if (sendingRef.current) {
      return;
    }
    if (isBlankTitle(name)) {
      showError({ line: BLANK_CHAT_NAME });
      return;
    }

    const next = name.trim();
    if (next === title && !sentRef.current) {
      onClose();
      return;
    }

    sendingRef.current = true;
    sentRef.current = true;
    setError(null);
    try {
      await rename(next);
    } catch (failure) {
      sendingRef.current = false;
      showError({ line: chatRenameFailureLine(failure as WriteError), words: refusalWords(failure) });
      return;
    }
    onClose();
  }

  return (
    <Dialog.Root
      open
      disablePointerDismissal
      onOpenChange={(_open, details) => {
        details.cancel();
        // A held Esc acts on its first press alone, so the wait is said once.
        if (details.reason !== "escape-key" || !details.event.repeat) {
          requestClose();
        }
      }}
    >
      <Dialog.Portal>
        {/* The viewport draws above the scrim by DOM order alone, so it must stay after it. */}
        <Dialog.Backdrop className={DIALOG_SCRIM_CLASS} />
        <Dialog.Viewport className={DIALOG_VIEWPORT_CLASS}>
          <Dialog.Popup
            initialFocus={() => {
              nameRef.current?.select();
              return nameRef.current;
            }}
            finalFocus={finalFocus}
            className={DIALOG_PANEL_CLASS}
          >
            <Dialog.Title className="font-chrome text-lg font-semibold">Rename chat</Dialog.Title>
            <form
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
            >
              <Field.Root name="name" invalid={error !== null} className="mt-4">
                <Field.Label className={LABEL_CLASS}>Name</Field.Label>
                <Field.Control
                  ref={nameRef}
                  // Required to a screen reader alone: the native attribute would put the browser's own bubble in place
                  // of the error.
                  aria-required="true"
                  autoComplete="off"
                  maxLength={MAX_LENGTH}
                  readOnly={isPending}
                  value={name}
                  onValueChange={(next) => {
                    setName(next);
                    setError(null);
                  }}
                  className={NAME_CLASS}
                />
                {error !== null && (
                  <Field.Error match className={FIELD_ERROR_CLASS}>
                    <p>{error.line}</p>
                    {error.words !== undefined && <p className={NOTICE_WORDS_CLASS}>{error.words}</p>}
                  </Field.Error>
                )}
              </Field.Root>
              <div className={DIALOG_ACTIONS_CLASS}>
                <button type="button" onClick={requestClose} className={BUTTON_CLASS}>Cancel</button>
                {/* The wait shows in the label, never in `disabled`. */}
                <button type="submit" className={BUTTON_FILLED_CLASS}>{isPending ? "Renaming…" : "Rename"}</button>
              </div>
            </form>
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
