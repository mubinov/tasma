import { Button } from "@base-ui/react/button";
import { useId, useRef, type ReactNode } from "react";
import { focusInView, KIT_INPUT } from "../lib/focus-in-view";
import { WarningIcon } from "../lib/icons";
import { useFocusLost } from "../lib/use-focus-lost";

type ComposerNoteProps = {
  /** The id of the reason, for a control that the note describes. */
  textId?: string;
  text: string;
  onDismiss: () => void;
};

/**
 * A line under the card of the composer: a warning, the reason and Dismiss,
 * which the reason describes. It is an alert, and the focus does not move to
 * it. It stands inside the composer form; when it leaves with the focus on
 * Dismiss, the focus goes to the message field of that form.
 */
export function ComposerNote({ textId, text, onDismiss }: ComposerNoteProps): ReactNode {
  const dismissRef = useRef<HTMLButtonElement>(null);
  const ownId = useId();
  const reasonId = textId ?? ownId;

  useFocusLost(dismissRef, (dismiss) => {
    focusInView(dismiss.closest("form")!.querySelector<HTMLElement>(KIT_INPUT));
  });

  return (
    <div role="alert" className="flex items-start gap-1.5 px-2.5 pt-1.5 text-sm text-signal">
      <WarningIcon size={16} aria-hidden="true" className="mt-0.5 shrink-0" />
      <span id={reasonId} className="min-w-0 flex-1 wrap-anywhere">{text}</span>
      <Button
        ref={dismissRef}
        type="button"
        aria-describedby={reasonId}
        onClick={onDismiss}
        className="min-h-6 shrink-0 rounded-control text-subtle underline underline-offset-2 hover:text-text"
      >
        Dismiss
      </Button>
    </div>
  );
}
