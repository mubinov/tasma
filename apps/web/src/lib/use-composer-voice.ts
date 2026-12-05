import type { ComposerVoice as KitComposerVoice } from "@kit/components/assistant-ui/elements/thread.aui";
import { chatDraftKey, type ChatDraftPlace } from "../store/chat-drafts";
import { useVoiceStore } from "../store/voice-input";

/** The voice input of a composer, which a host gives the kit through `voice` of the runtime extras. */
export type ComposerVoice = KitComposerVoice & { place: ChatDraftPlace };

export function useComposerVoice(place: ChatDraftPlace): ComposerVoice {
  const placeKey = chatDraftKey(place);
  const recording = useVoiceStore((s) => s.placeKey === placeKey && s.phase === "recording");
  const sendBusy = useVoiceStore((s) => s.placeKey === placeKey && s.sending);

  return {
    place,
    placeholder: recording ? "Speak now..." : undefined,
    sendBusy,
    onSend: (steer) => useVoiceStore.getState().send(placeKey, steer),
    onEscape: () => useVoiceStore.getState().escape(placeKey),
  };
}
