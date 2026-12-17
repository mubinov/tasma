import { useAuiEvent } from "@assistant-ui/react";
import { useLayoutEffect, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { attachmentNotes } from "../lib/attachment-notes";
import { useComposerPlace } from "../lib/use-composer-voice";
import { chatDraftKey, type ChatDraftPlace } from "../store/chat-drafts";
import { useChatFilesStore, type AttachmentRefusal } from "../store/chat-files";
import { useVoiceStore } from "../store/voice-input";
import { ComposerNote } from "./composer-note";
import { VOICE_FAILURE_ID } from "./voice-input";

type Line = { key: string; text: string; textId?: string; onDismiss: () => void };

const NO_REFUSALS: readonly AttachmentRefusal[] = [];

/** The keys of `order` that stay, then the new keys in the order of `keys`. */
function linesInOrder(order: readonly string[], keys: readonly string[]): readonly string[] {
  const kept = order.filter((key) => keys.includes(key));
  const next = [...kept, ...keys.filter((key) => !kept.includes(key))];

  return next.length === order.length && next.every((key, index) => key === order[index]) ? order : next;
}

/** The lines of one place. A new place is a new component, so its lines start in their own order. */
function PlaceLines({ place: firstPlace }: { place: ChatDraftPlace }): ReactNode {
  const [place] = useState(firstPlace);
  const placeKey = chatDraftKey(place);
  const failure = useVoiceStore((s) => (s.placeKey === placeKey ? s.failure?.text : undefined));
  const failureCount = useVoiceStore((s) => s.failure?.count);
  const refusals = useChatFilesStore(useShallow((s) => s.refusals.get(placeKey) ?? NO_REFUSALS));
  const [order, setOrder] = useState<readonly string[]>([]);
  const lines: Line[] = [
    ...(failure === undefined
      ? []
      : [{
          // Each failure is a new alert, also with the same text.
          key: `voice:${String(failureCount)}`,
          text: failure,
          textId: VOICE_FAILURE_ID,
          onDismiss: () => {
            useVoiceStore.getState().dismiss();
          },
        }]),
    ...attachmentNotes(refusals).map(({ key, text, ids }) => ({
      key,
      text,
      onDismiss: () => {
        useChatFilesStore.getState().removeRefusals(place, ids);
      },
    })),
  ];
  const shown = linesInOrder(order, lines.map(({ key }) => key));

  if (shown !== order) {
    setOrder(shown);
  }

  useAuiEvent("composer.send", () => {
    useChatFilesStore.getState().clearRefusals(place);
  });

  useLayoutEffect(() => () => {
    useChatFilesStore.getState().clearRefusals(place);
  }, [place]);

  return shown.map((key) => {
    const { text, textId, onDismiss } = lines.find((line) => line.key === key)!;

    return <ComposerNote key={key} text={text} textId={textId} onDismiss={onDismiss} />;
  });
}

/**
 * The slot under the card: the voice line and the attachment lines, the
 * newest last, and the live region of the recording. A line that changes its
 * text keeps its place and its element.
 */
export function ComposerBelow(): ReactNode {
  const place = useComposerPlace();
  const placeKey = place === null ? null : chatDraftKey(place);
  const live = useVoiceStore((s) => (s.placeKey === placeKey ? s.live : ""));

  return (
    <>
      {place !== null && <PlaceLines key={placeKey} place={place} />}
      <p role="status" className="sr-only">{live}</p>
    </>
  );
}
