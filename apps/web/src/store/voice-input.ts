import { create } from "zustand";
import {
  createFieldWriter,
  startSpeech,
  voiceFailure,
  type FieldWriter,
  type SpeechSession,
  type VoiceField,
} from "../lib/voice-input";

/** The longest wait for the last words of the engine after a stop. */
export const FINISH_WAIT = 2000;

export const LISTENING_WORDS = "Listening";

export const STOPPED_WORDS = "Voice input stopped";

/** `finishing` is the wait for the last words after a stop; the button is at rest in it. */
export type VoicePhase = "idle" | "starting" | "recording" | "finishing";

/** The composer that a recording writes to. Its component calls `voiceFieldShown` after each render of a new text. */
export type VoiceTarget = VoiceField & {
  placeKey: string;
  canSend: () => boolean;
  send: (steer: boolean) => void;
};

type VoiceState = {
  /** The place of the last recording, until its composer leaves the screen. */
  placeKey: string | null;
  phase: VoicePhase;
  /** A press during finishing: a new recording starts when the old one ends. */
  restart: boolean;
  /** A send waits for the last words. */
  sending: boolean;
  /** The time of `audiostart`. */
  startedAt: number | null;
  /** The text of the live region of the composer. */
  live: string;
  /** `count` makes each failure a new alert, also with the same text. */
  failure: { text: string; count: number } | null;
  /** A press in another composer than that of the recording ends the recording, and starts one in the new composer. */
  press: (target: VoiceTarget) => void;
  /** True when it stopped or cancelled a recording of the place. */
  escape: (placeKey: string) => boolean;
  /** True when it took the send of the place: the caller then does not send. */
  send: (placeKey: string, steer: boolean) => boolean;
  dismiss: () => void;
  /** The composer of the place leaves the screen. */
  leave: (placeKey: string) => void;
};

const AT_REST = { phase: "idle", restart: false, sending: false, startedAt: null } as const;

let session: SpeechSession | null = null;
let target: VoiceTarget | null = null;
/** The writer of the last recording, until the next start or until its composer leaves the screen. */
let writer: FieldWriter | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;
let sendSteers = false;
let failures = 0;

export const useVoiceStore = create<VoiceState>((set, get) => {
  function close(): void {
    clearTimeout(timer);
    session?.abort();
    session = null;
    writer?.keepWords();
  }

  function fail(code: string): void {
    const text = document.visibilityState === "hidden" ? null : voiceFailure(code, navigator.language);

    if (text === null) {
      endByEngine();
      return;
    }
    close();
    failures += 1;
    set({ ...AT_REST, live: "", failure: { text, count: failures } });
  }

  function endByEngine(): void {
    close();
    set({ ...AT_REST, live: STOPPED_WORDS });
  }

  function finish(): void {
    const { sending, restart } = get();

    close();
    set(AT_REST);
    if (sending) {
      target!.send(sendSteers);
    } else if (restart) {
      begin(target!);
    }
  }

  function begin(next: VoiceTarget): void {
    target = next;
    writer = createFieldWriter(next);
    set(({ placeKey, failure }) => ({
      ...AT_REST,
      placeKey: next.placeKey,
      phase: "starting",
      live: "",
      failure: placeKey === next.placeKey ? failure : null,
    }));
    try {
      session = startSpeech(navigator.language, {
        onAudioStart: () => {
          set({ phase: "recording", startedAt: Date.now(), live: LISTENING_WORDS, failure: null });
        },
        onResult: writer.write,
        onError: (code) => {
          if (get().phase !== "finishing") {
            fail(code);
          }
        },
        onEnd: () => {
          if (get().phase === "finishing") {
            finish();
          } else {
            endByEngine();
          }
        },
      });
    } catch {
      fail("start");
    }
  }

  function cancel(): void {
    close();
    set({ ...AT_REST, live: "" });
  }

  function stop(live: string): void {
    session!.stop();
    set({ phase: "finishing", startedAt: null, live });
    timer = setTimeout(finish, FINISH_WAIT);
  }

  return {
    ...AT_REST,
    placeKey: null,
    live: "",
    failure: null,
    press: (next) => {
      const { placeKey, phase, restart, sending } = get();

      if (sending) {
        return;
      }
      if (placeKey !== next.placeKey) {
        close();
        begin(next);
        return;
      }
      switch (phase) {
        case "idle":
          begin(next);
          break;
        case "starting":
          cancel();
          break;
        case "recording":
          stop("");
          break;
        case "finishing":
          set({ restart: !restart });
          break;
      }
    },
    escape: (placeKey) => {
      const state = get();

      if (state.placeKey !== placeKey) {
        return false;
      }
      if (state.phase === "starting") {
        cancel();
        return true;
      }
      if (state.phase === "recording") {
        stop(STOPPED_WORDS);
        return true;
      }
      if (state.restart) {
        set({ restart: false });
        return true;
      }
      return false;
    },
    send: (placeKey, steer) => {
      const state = get();

      if (state.placeKey !== placeKey || state.phase === "idle") {
        return false;
      }
      if (state.sending) {
        return true;
      }
      if (!target!.canSend()) {
        return false;
      }
      if (state.phase === "starting") {
        cancel();
        return false;
      }
      sendSteers = steer;
      if (state.phase === "recording") {
        stop(STOPPED_WORDS);
      }
      set({ sending: true, restart: false });
      return true;
    },
    dismiss: () => {
      set({ failure: null });
    },
    leave: (placeKey) => {
      if (get().placeKey !== placeKey) {
        return;
      }
      close();
      target = null;
      writer = null;
      set({ ...AT_REST, placeKey: null, live: "", failure: null });
    },
  };
});

/** The field of the place shows a new text. */
export function voiceFieldShown(placeKey: string): void {
  if (target?.placeKey === placeKey) {
    writer?.shown();
  }
}
