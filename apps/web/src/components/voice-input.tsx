import { Button } from "@base-ui/react/button";
import { useAui, useAuiState } from "@assistant-ui/react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { KIT_INPUT } from "../lib/focus-in-view";
import { CircleNotchIcon, MicrophoneIcon, StopIcon } from "../lib/icons";
import type { ComposerVoice } from "../lib/use-composer-voice";
import { useNow } from "../lib/use-minute";
import { listeningTime, voiceInputSupported } from "../lib/voice-input";
import { chatDraftKey } from "../store/chat-drafts";
import { useVoiceStore, voiceFieldShown, type VoiceTarget } from "../store/voice-input";
import { ComposerNote } from "./composer-note";
import { Tooltip } from "./tooltip";

const FAILURE_ID = "voice-input-failure";

/** The key of the place of the composer. Null until the runtime has the extras: an empty thread mounts first. */
function usePlaceKey(): string | null {
  return useAuiState((s) => {
    const voice = (s.thread.extras as { voice: ComposerVoice } | undefined)?.voice;
    return voice === undefined ? null : chatDraftKey(voice.place);
  });
}

function Listening({ startedAt }: { startedAt: number }): ReactNode {
  const now = useNow(1000);

  return (
    <span aria-hidden="true" className="inline-flex items-center gap-1.5 text-xs-plus text-subtle tabular-nums">
      <span className="size-2 shrink-0 animate-voice-pulse rounded-full bg-text motion-reduce:animate-none" />
      {`Listening ${listeningTime(now - startedAt)}`}
    </span>
  );
}

function VoiceButton({ placeKey }: { placeKey: string }): ReactNode {
  const aui = useAui();
  const ref = useRef<HTMLButtonElement>(null);
  const phase = useVoiceStore((s) => (s.placeKey === placeKey ? s.phase : "idle"));
  const restart = useVoiceStore((s) => s.placeKey === placeKey && s.restart);
  const startedAt = useVoiceStore((s) => (s.placeKey === placeKey ? s.startedAt : null));
  const failed = useVoiceStore((s) => s.placeKey === placeKey && s.failure !== null);
  const text = useAuiState((s) => s.composer.text);
  const starting = phase === "starting" || restart;
  const recording = phase === "recording";
  const target: VoiceTarget = {
    placeKey,
    field: () => ref.current!.closest("form")!.querySelector<HTMLTextAreaElement>(KIT_INPUT)!,
    text: () => aui.composer.getState().text,
    setText: (next) => {
      // From an engine event the field renders the text in a later task, and a key pressed
      // before that task writes over the dictated words.
      // eslint-disable-next-line @eslint-react/dom-no-flush-sync -- the field shows the words at once
      flushSync(() => {
        aui.composer.setText(next);
      });
    },
    canSend: () => aui.composer.getState().canSend,
    send: (steer) => {
      aui.composer.send(steer ? { steer: true } : undefined);
    },
  };

  useLayoutEffect(() => {
    voiceFieldShown();
  }, [text]);

  // A passive cleanup can run after React detaches the ref, and an engine event
  // or the finish timer in between reaches a composer that left.
  useLayoutEffect(() => () => {
    useVoiceStore.getState().leave(placeKey);
  }, [placeKey]);

  return (
    <>
      {recording && startedAt !== null && <Listening startedAt={startedAt} />}
      <Tooltip content="Voice input">
        <Button
          ref={ref}
          type="button"
          aria-label="Voice input"
          aria-pressed={starting || recording}
          aria-describedby={failed ? FAILURE_ID : undefined}
          onClick={() => {
            useVoiceStore.getState().press(target);
          }}
          onKeyDown={(event) => {
            if (
              event.key === "Escape"
              && !event.defaultPrevented
              && !event.nativeEvent.isComposing
              && useVoiceStore.getState().escape(placeKey)
            ) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
          className={`inline-flex size-7 shrink-0 items-center justify-center rounded-full border ${
            recording ? "border-text bg-surface text-text" : "border-transparent text-subtle hover:bg-subtle/15 hover:text-text"
          }`}
        >
          {starting
            ? <CircleNotchIcon size={16} aria-hidden="true" className="animate-spin motion-reduce:animate-none" />
            : recording
              ? <StopIcon size={12} weight="fill" aria-hidden="true" />
              : <MicrophoneIcon size={16} aria-hidden="true" />}
        </Button>
      </Tooltip>
    </>
  );
}

/** The `Listening` status and the voice button, in the action row before Send. Only where the page has the API. */
export function VoiceActions(): ReactNode {
  const [supported] = useState(voiceInputSupported);
  const placeKey = usePlaceKey();

  return supported && placeKey !== null && <VoiceButton placeKey={placeKey} />;
}

/** The failure line under the card, and the live region of the recording. */
export function VoiceBelow(): ReactNode {
  const placeKey = usePlaceKey();
  const live = useVoiceStore((s) => (s.placeKey === placeKey ? s.live : ""));
  const failure = useVoiceStore((s) => (s.placeKey === placeKey ? s.failure?.text : undefined));
  const count = useVoiceStore((s) => s.failure?.count);

  return (
    <>
      {failure !== undefined && (
        <ComposerNote
          key={count}
          textId={FAILURE_ID}
          text={failure}
          onDismiss={() => {
            useVoiceStore.getState().dismiss();
          }}
        />
      )}
      <p role="status" className="sr-only">{live}</p>
    </>
  );
}
