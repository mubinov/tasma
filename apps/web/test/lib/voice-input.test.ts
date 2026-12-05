import { afterEach, describe, expect, it, vi } from "vitest";
import {
  listeningTime,
  placeWords,
  positionAfter,
  spanAfterEdit,
  startSpeech,
  voiceFailure,
  voiceInputSupported,
  type Span,
} from "../../src/lib/voice-input";
import { FakeRecognition, installSpeech, removeSpeech } from "../voice-fixtures";

afterEach(() => {
  removeSpeech();
});

function at(position: number): Span {
  return { start: position, end: position };
}

describe("placeWords", () => {
  it("puts the words in an empty field", () => {
    expect(placeWords("", at(0), "check the totals")).toEqual({ text: "check the totals", span: { start: 0, end: 16 }, cursor: 16 });
  });

  it("puts the words at the start, with a space after them", () => {
    expect(placeWords("the totals", at(0), "check")).toEqual({ text: "check the totals", span: { start: 0, end: 6 }, cursor: 5 });
  });

  it("puts the words in the middle, with a space on each side", () => {
    expect(placeWords("check totals", at(5), "the")).toEqual({ text: "check the totals", span: { start: 5, end: 9 }, cursor: 9 });
    expect(placeWords("check,totals", at(6), "the")).toEqual({ text: "check, the totals", span: { start: 6, end: 11 }, cursor: 10 });
  });

  it("puts the words at the end, with a space before them", () => {
    expect(placeWords("check the", at(9), "totals")).toEqual({ text: "check the totals", span: { start: 9, end: 16 }, cursor: 16 });
  });

  it("adds no space next to a space or a line break", () => {
    expect(placeWords("check \nthe totals", at(6), "now")).toEqual({ text: "check now\nthe totals", span: { start: 6, end: 9 }, cursor: 9 });
  });

  it("trims the words", () => {
    expect(placeWords("check", at(5), "  the totals ")).toEqual({ text: "check the totals", span: { start: 5, end: 16 }, cursor: 16 });
  });

  it("puts the words in place of the span, with its spaces", () => {
    expect(placeWords("check the tot page", { start: 9, end: 14 }, "totals of the")).toEqual({
      text: "check the totals of the page",
      span: { start: 9, end: 24 },
      cursor: 23,
    });
  });

  it("removes the span for words that are only spaces", () => {
    expect(placeWords("check the page", { start: 5, end: 9 }, "  ")).toEqual({ text: "check page", span: at(5), cursor: 5 });
  });
});

describe("spanAfterEdit", () => {
  const span = { start: 6, end: 11 };

  it("keeps the span for an edit after it", () => {
    expect(spanAfterEdit(span, "Hello check", "Hello check!", 12)).toEqual(span);
  });

  it("moves the span for an edit before it", () => {
    expect(spanAfterEdit(span, "Hello check", "Hello you check", 10)).toEqual({ start: 10, end: 15 });
    expect(spanAfterEdit(span, "Hello check", "Hi check", 2)).toEqual({ start: 3, end: 8 });
  });

  it("moves the span for a space typed just before it", () => {
    expect(spanAfterEdit(span, "Hello check", "Hello  check", 7)).toEqual({ start: 7, end: 12 });
  });

  it("moves the span for text typed just before it that starts as the span starts", () => {
    expect(spanAfterEdit(span, "Hello check", "Hello chat check", 11)).toEqual({ start: 11, end: 16 });
    expect(spanAfterEdit({ start: 5, end: 11 }, "Hello check", "Hello and check", 9)).toEqual({ start: 9, end: 15 });
  });

  it("keeps the span for text typed just after it that ends as the span ends", () => {
    expect(spanAfterEdit(span, "Hello check", "Hello check recheck", 19)).toEqual(span);
  });

  it("tells the side of the edit by the cursor when the text fits both sides", () => {
    expect(spanAfterEdit({ start: 0, end: 5 }, "check", "check check", 6)).toEqual({ start: 6, end: 11 });
    expect(spanAfterEdit({ start: 0, end: 5 }, "check", "check check", 11)).toEqual({ start: 0, end: 5 });
  });

  it("gives null for an edit inside the span", () => {
    expect(spanAfterEdit(span, "Hello check", "Hello cheque", 12)).toBeNull();
    expect(spanAfterEdit(span, "Hello check", "Hell", 4)).toBeNull();
  });
});

describe("positionAfter", () => {
  const span = { start: 6, end: 11 };
  const placed = { start: 6, end: 16 };

  it("keeps a position before the span", () => {
    expect(positionAfter(6, span, placed, 15)).toBe(6);
  });

  it("moves a position after the span by the change of its length", () => {
    expect(positionAfter(11, span, placed, 15)).toBe(16);
  });

  it("puts a position inside the span at the cursor", () => {
    expect(positionAfter(8, span, placed, 15)).toBe(15);
  });
});

describe("listeningTime", () => {
  it("gives minutes and seconds", () => {
    expect(listeningTime(0)).toBe("0:00");
    expect(listeningTime(7_900)).toBe("0:07");
    expect(listeningTime(65_000)).toBe("1:05");
  });
});

describe("voiceFailure", () => {
  it("names the microphone access for not-allowed", () => {
    expect(voiceFailure("not-allowed", "en-US")).toBe(
      "Tasma has no access to the microphone. Allow it in System Settings, in Privacy & Security.",
    );
  });

  it("names the language for service-not-allowed", () => {
    expect(voiceFailure("service-not-allowed", "en-US")).toBe(
      "Speech recognition is not available for English (United States). Allow Tasma in System Settings, in Privacy & Security, and turn on Dictation in System Settings, in Keyboard.",
    );
  });

  it("names the input device for audio-capture", () => {
    expect(voiceFailure("audio-capture", "en-US")).toBe(
      "The microphone is not available. Check the input device in System Settings, in Sound.",
    );
  });

  it("gives no line for no-speech", () => {
    expect(voiceFailure("no-speech", "en-US")).toBeNull();
  });

  it("names the engine for each other code", () => {
    for (const code of ["aborted", "network", "language-not-supported", "start"]) {
      expect(voiceFailure(code, "en-US")).toBe("Voice input failed because of an error in the speech engine.");
    }
  });
});

describe("voiceInputSupported", () => {
  it("is false with no speech API", () => {
    expect(voiceInputSupported()).toBe(false);
  });

  it("is true with the prefixed API", () => {
    installSpeech("webkitSpeechRecognition");

    expect(voiceInputSupported()).toBe(true);
  });

  it("is true with the unprefixed API", () => {
    installSpeech("SpeechRecognition");

    expect(voiceInputSupported()).toBe(true);
  });
});

function callbacks() {
  return { onAudioStart: vi.fn(), onResult: vi.fn(), onError: vi.fn(), onEnd: vi.fn() };
}

describe("startSpeech", () => {
  it("starts one continuous recognition with interim results in the language", () => {
    installSpeech();
    startSpeech("de-DE", callbacks());
    const recognition = FakeRecognition.last();

    expect(recognition).toMatchObject({ continuous: true, interimResults: true, maxAlternatives: 1, lang: "de-DE", started: true });
  });

  it("gives the confirmed and the unconfirmed words of each result from resultIndex on", () => {
    installSpeech();
    const on = callbacks();
    startSpeech("en-US", on);
    const recognition = FakeRecognition.last();

    recognition.results([
      { text: "old words", final: true },
      { text: " check the", final: true },
      { text: " ", final: true },
      { text: " totals", final: true },
      { text: " and the", final: false },
      { text: "", final: false },
      { text: " tax ", final: false },
    ], 1);

    expect(on.onResult).toHaveBeenCalledWith("check the totals", "and the tax");
  });

  it("maps the other events to their callbacks", () => {
    installSpeech();
    const on = callbacks();
    startSpeech("en-US", on);
    const recognition = FakeRecognition.last();

    recognition.audioStart();
    recognition.error("audio-capture");
    recognition.end();

    expect(on.onAudioStart).toHaveBeenCalledOnce();
    expect(on.onError).toHaveBeenCalledWith("audio-capture");
    expect(on.onEnd).toHaveBeenCalledOnce();
  });

  it("stops the engine on stop and keeps its events", () => {
    installSpeech();
    const on = callbacks();
    const session = startSpeech("en-US", on);
    const recognition = FakeRecognition.last();

    session.stop();
    recognition.end();

    expect(recognition.stopped).toBe(true);
    expect(on.onEnd).toHaveBeenCalledOnce();
  });

  it("calls nothing after abort", () => {
    installSpeech();
    const on = callbacks();
    const session = startSpeech("en-US", on);
    const recognition = FakeRecognition.last();

    session.abort();
    recognition.audioStart();
    recognition.results([{ text: "late", final: true }]);
    recognition.error("aborted");
    recognition.end();

    expect(recognition.aborted).toBe(true);
    expect(on.onAudioStart).not.toHaveBeenCalled();
    expect(on.onResult).not.toHaveBeenCalled();
    expect(on.onError).not.toHaveBeenCalled();
    expect(on.onEnd).not.toHaveBeenCalled();
  });

  it("throws what start of the engine throws", () => {
    installSpeech();
    FakeRecognition.failStart = true;

    expect(() => startSpeech("en-US", callbacks())).toThrow();
  });
});
