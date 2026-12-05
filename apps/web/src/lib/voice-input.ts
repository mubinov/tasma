/** The part of the Web Speech API that Tasma uses. */
type SpeechResultList = {
  readonly length: number;
  readonly [index: number]: { readonly isFinal: boolean; readonly [index: number]: { readonly transcript: string } };
};

type SpeechRecognition = {
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  lang: string;
  onaudiostart: (() => void) | null;
  onresult: ((event: { readonly resultIndex: number; readonly results: SpeechResultList }) => void) | null;
  onerror: ((event: { readonly error: string }) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
};

type SpeechWindow = {
  SpeechRecognition?: new () => SpeechRecognition;
  webkitSpeechRecognition?: new () => SpeechRecognition;
};

function recognitionClass(): (new () => SpeechRecognition) | undefined {
  const speech = window as SpeechWindow;

  return speech.SpeechRecognition ?? speech.webkitSpeechRecognition;
}

export function voiceInputSupported(): boolean {
  return recognitionClass() !== undefined;
}

export type SpeechCallbacks = {
  onAudioStart: () => void;
  /** The confirmed words of one event, and the words that the engine can still change. */
  onResult: (confirmed: string, unconfirmed: string) => void;
  onError: (code: string) => void;
  onEnd: () => void;
};

export type SpeechSession = {
  stop: () => void;
  /** After it, the session calls no callback. */
  abort: () => void;
};

/** Starts one recognition. It throws what `start` of the engine throws. */
export function startSpeech(lang: string, callbacks: SpeechCallbacks): SpeechSession {
  const Recognition = recognitionClass()!;
  const recognition = new Recognition();
  let open = true;

  recognition.continuous = true;
  recognition.interimResults = true;
  recognition.maxAlternatives = 1;
  recognition.lang = lang;
  recognition.onaudiostart = () => {
    if (open) {
      callbacks.onAudioStart();
    }
  };
  recognition.onresult = ({ resultIndex, results }) => {
    if (!open) {
      return;
    }
    const confirmed: string[] = [];
    const unconfirmed: string[] = [];
    for (let index = resultIndex; index < results.length; index++) {
      const result = results[index]!;
      (result.isFinal ? confirmed : unconfirmed).push(result[0]!.transcript.trim());
    }
    callbacks.onResult(confirmed.filter(Boolean).join(" "), unconfirmed.filter(Boolean).join(" "));
  };
  recognition.onerror = ({ error }) => {
    if (open) {
      callbacks.onError(error);
    }
  };
  recognition.onend = () => {
    if (open) {
      callbacks.onEnd();
    }
  };
  recognition.start();
  return {
    stop: () => {
      recognition.stop();
    },
    abort: () => {
      open = false;
      recognition.abort();
    },
  };
}

/** A part of a text, from `start` to before `end`. */
export type Span = { start: number; end: number };

/**
 * The text with the words in place of `span`, with a space on each side where
 * the text has none. `span` of the result holds the words and their spaces,
 * and `cursor` stands after the words.
 */
export function placeWords(
  text: string,
  { start, end }: Span,
  words: string,
): { text: string; span: Span; cursor: number } {
  const trimmed = words.trim();
  const before = text.slice(0, start);
  const after = text.slice(end);
  if (trimmed === "") {
    return { text: before + after, span: { start, end: start }, cursor: start };
  }
  const lead = before === "" || /\s$/.test(before) ? "" : " ";
  const trail = after === "" || /^\s/.test(after) ? "" : " ";
  const cursor = start + lead.length + trimmed.length;

  return { text: `${before}${lead}${trimmed}${trail}${after}`, span: { start, end: cursor + trail.length }, cursor };
}

/**
 * Where `span` stands after one edit changed `before` into `after`, or null
 * when the edit touched it. When the text fits an edit on either side, the
 * cursor after the edit tells the side.
 */
export function spanAfterEdit(span: Span, before: string, after: string, cursor: number): Span | null {
  const shift = after.length - before.length;
  const editAfter = after.startsWith(before.slice(0, span.end));
  const editBefore = after.endsWith(before.slice(span.start));

  if (editBefore && (!editAfter || cursor <= span.start + shift)) {
    return { start: span.start + shift, end: span.end + shift };
  }
  return editAfter ? span : null;
}

/** Where a position stands after `span` became `placed`: a position inside it goes to `cursor`. */
export function positionAfter(position: number, span: Span, placed: Span, cursor: number): number {
  if (position <= span.start) {
    return position;
  }
  return position >= span.end ? position + placed.end - span.end : cursor;
}

/** The message field of a composer. The field shows a text of `setText` only after a render. */
export type VoiceField = {
  field: () => HTMLTextAreaElement;
  text: () => string;
  setText: (text: string) => void;
};

/** Writes the words of one recording into the field. */
export type FieldWriter = {
  /** The confirmed words of one event, and the guess: the words that the engine can still change. */
  write: (confirmed: string, unconfirmed: string) => void;
  /** The guess stays in the field as typed text. */
  keepWords: () => void;
  /**
   * The field shows a new text. A new value puts the cursor at the end, so the
   * selection of the last write waits for this call after each render.
   */
  shown: () => void;
};

export function createFieldWriter(target: VoiceField): FieldWriter {
  /**
   * The last write. Its guess ends before the space that `placeWords` adds
   * after the words, so typing at the cursor is an edit after the guess.
   * `cursor` stands after its words; a selection anywhere else is the user's.
   */
  let written: { text: string; selection: Span; cursor: number; guess: Span | null } | null = null;
  /** The field does not show the last write yet, and the composer state can still hold the text before it. */
  let pending = false;
  /** An edit touched the guess, so the rest of its phrase is dropped. */
  let dropPhrase = false;

  return {
    write: (confirmed, unconfirmed) => {
      const field = target.field();
      const shown = pending ? written!.text : target.text();
      const selection = pending ? written!.selection : { start: field.selectionStart, end: field.selectionEnd };
      let guess = written?.guess ?? null;
      let kept = confirmed;

      if (guess !== null && shown !== written!.text) {
        guess = spanAfterEdit(guess, written!.text, shown, selection.end);
        if (guess === null) {
          dropPhrase = true;
          written = { ...written!, guess: null };
        }
      }
      if (dropPhrase) {
        if (confirmed === "") {
          return;
        }
        dropPhrase = false;
        kept = "";
      }

      const words = [kept, unconfirmed].filter(Boolean).join(" ");
      if (words === "" && guess === null) {
        return;
      }
      const span = guess ?? { start: selection.end, end: selection.end };
      const placed = placeWords(shown, span, words);
      const follows = guess === null
        || (shown === written!.text && selection.start === written!.cursor && selection.end === written!.cursor);
      const next = follows
        ? { start: placed.cursor, end: placed.cursor }
        : {
            start: positionAfter(selection.start, span, placed.span, placed.cursor),
            end: positionAfter(selection.end, span, placed.span, placed.cursor),
          };

      written = {
        text: placed.text,
        selection: next,
        cursor: placed.cursor,
        guess: unconfirmed === ""
          ? null
          : { start: kept === "" ? placed.span.start : placed.cursor - unconfirmed.length, end: placed.cursor },
      };
      if (placed.text === shown && !pending) {
        field.setSelectionRange(next.start, next.end);
      } else {
        pending = true;
        target.setText(placed.text);
      }
    },
    keepWords: () => {
      if (written !== null) {
        written = { ...written, guess: null };
      }
      dropPhrase = false;
    },
    shown: () => {
      const field = target.field();

      if (pending && field.value === written?.text) {
        field.setSelectionRange(written.selection.start, written.selection.end);
      }
      pending = false;
    },
  };
}

export function listeningTime(ms: number): string {
  const seconds = Math.floor(ms / 1000);

  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, "0")}`;
}

/** The reason line of an error code of the engine, or null for a normal end. */
export function voiceFailure(code: string, lang: string): string | null {
  switch (code) {
    case "no-speech":
      return null;
    case "not-allowed":
      return "Tasma has no access to the microphone. Allow it in System Settings, in Privacy & Security.";
    case "service-not-allowed": {
      const language = new Intl.DisplayNames(["en"], { type: "language", languageDisplay: "standard" }).of(lang);
      return `Speech recognition is not available for ${language!}. Allow Tasma in System Settings, in Privacy & Security, and turn on Dictation in System Settings, in Keyboard.`;
    }
    case "audio-capture":
      return "The microphone is not available. Check the input device in System Settings, in Sound.";
    default:
      return "Voice input failed because of an error in the speech engine.";
  }
}
