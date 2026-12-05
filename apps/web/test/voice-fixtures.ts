type FakeResult = { text: string; final: boolean };

/** A stand-in for `webkitSpeechRecognition`, which jsdom does not have. The test fires its events. */
export class FakeRecognition {
  static instances: FakeRecognition[] = [];
  static failStart = false;

  continuous = false;
  interimResults = false;
  maxAlternatives = 0;
  lang = "";
  started = false;
  stopped = false;
  aborted = false;
  onaudiostart: (() => void) | null = null;
  onresult: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onend: (() => void) | null = null;

  constructor() {
    FakeRecognition.instances.push(this);
  }

  static last(): FakeRecognition {
    return FakeRecognition.instances.at(-1)!;
  }

  start(): void {
    if (FakeRecognition.failStart) {
      throw new DOMException("The recognition has already started.", "InvalidStateError");
    }
    this.started = true;
  }

  stop(): void {
    this.stopped = true;
  }

  abort(): void {
    this.aborted = true;
  }

  audioStart(): void {
    this.onaudiostart?.();
  }

  /** The results of the session, as the engine lists them. */
  results(list: readonly FakeResult[], resultIndex = 0): void {
    const results = list.map(({ text, final }) => Object.assign([{ transcript: text }], { isFinal: final }));
    this.onresult?.({ resultIndex, results });
  }

  error(code: string): void {
    this.onerror?.({ error: code });
  }

  end(): void {
    this.onend?.();
  }
}

type SpeechName = "webkitSpeechRecognition" | "SpeechRecognition";

const NAMES: readonly SpeechName[] = ["webkitSpeechRecognition", "SpeechRecognition"];

export function installSpeech(name: SpeechName = "webkitSpeechRecognition"): void {
  Object.assign(window, { [name]: FakeRecognition });
}

export function removeSpeech(): void {
  for (const name of NAMES) {
    Reflect.deleteProperty(window, name);
  }
  FakeRecognition.instances = [];
  FakeRecognition.failStart = false;
}
