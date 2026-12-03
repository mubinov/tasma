import { useEffect, useEffectEvent, useRef, useState, type ReactNode, type RefObject } from "react";
import { openStepMoveSkipped } from "../api/mutations";
import type { TaskWrite } from "../lib/board";
import type { FinalFocus } from "../lib/final-focus";
import type { StepMove } from "../lib/step-action";
import { stepMoveSkippedNotice, type StepMoveSkip } from "../lib/write-failure";
import { ConfirmDialog } from "./confirm-dialog";

/** A move that the Chat menu gives now, with the writes that carry it out. */
export type StepMoveRead = { move: StepMove; writes: () => TaskWrite[] };

type StepMoveDialogProps = {
  open: boolean;
  id: string;
  chat: number;
  /** The move of the item that the user clicked. */
  asked: StepMove;
  /** The move that the menu of the chat gives now. */
  live: StepMoveRead | null;
  /** The live `busy` of the chat, null while it is not known. */
  busy: boolean | null;
  /** Also runs when the dialog closes itself because the move does not apply anymore. */
  onCancel: () => void;
  /** Runs once for each open of the dialog, with `live`, and only while `live` is `asked` and `busy` is false. */
  onConfirm: (live: StepMoveRead) => void;
  finalFocus: RefObject<FinalFocus>;
};

function moveTarget(move: StepMove): string {
  return move.kind === "move" ? move.step : move.status;
}

function sameMove(asked: StepMove, live: StepMove): boolean {
  return live.kind === asked.kind && moveTarget(live) === moveTarget(asked);
}

function StepMoveDialogBody(
  { open, id, chat, asked, live, busy, onCancel, onConfirm, finalFocus }: StepMoveDialogProps,
): ReactNode {
  const sentRef = useRef(false);
  const skippedRef = useRef<StepMoveSkip | null>(null);
  const sendable = busy === false && live !== null && sameMove(asked, live.move) ? live : null;
  const stale = sendable === null;

  // The warning waits for the commit of the close: a notice store update renders before a state update of an effect.
  const skip = useEffectEvent(() => {
    if (open && stale) {
      skippedRef.current = busy === true ? "busy" : "changed";
      onCancel();
    } else if (!open && skippedRef.current !== null) {
      openStepMoveSkipped(id, stepMoveSkippedNotice(id, chat, skippedRef.current));
      skippedRef.current = null;
    }
  });

  useEffect(() => {
    skip();
  }, [open, stale]);

  const words = asked.kind === "move"
    ? {
        title: `Move ${id} to ${asked.step}?`,
        description: (
          <>
            The step changes to
            {" "}
            <span className="font-mono">{asked.step}</span>
            . The status does not change, and no chat starts.
          </>
        ),
        confirmLabel: "Move",
      }
    : {
        title: `Complete ${id}?`,
        description: (
          <>
            The status changes to
            {" "}
            <span className="font-mono">{asked.status}</span>
            . The step does not change.
          </>
        ),
        confirmLabel: "Complete",
      };

  return (
    <ConfirmDialog
      open={open}
      {...words}
      onCancel={onCancel}
      onConfirm={() => {
        if (sendable !== null && !sentRef.current) {
          sentRef.current = true;
          onConfirm(sendable);
        }
      }}
      finalFocus={finalFocus}
    />
  );
}

/**
 * Asks before the Chat menu moves a task to its next step or completes it. It
 * sends nothing and opens a warning when, while it is open, the move does not
 * apply anymore or the agent of the chat is not known to be idle. Each open
 * mounts it again.
 */
export function StepMoveDialog(props: StepMoveDialogProps): ReactNode {
  const [opened, setOpened] = useState({ open: props.open, count: 0 });

  if (props.open !== opened.open) {
    setOpened({ open: props.open, count: props.open ? opened.count + 1 : opened.count });
  }

  return <StepMoveDialogBody key={opened.count} {...props} />;
}
