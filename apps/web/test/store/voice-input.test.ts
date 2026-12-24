import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FINISH_WAIT,
  LISTENING_WORDS,
  STOPPED_WORDS,
  useVoiceStore,
  voiceFieldShown,
  type VoiceTarget,
} from "../../src/store/voice-input";
import { FakeRecognition, installSpeech, removeSpeech } from "../voice-fixtures";

const PLACE = "SHOP/SHOP-3/2";

const OTHER_PLACE = "SHOP/SHOP-4/1";

const ENGINE_FAILURE = "Voice input failed because of an error in the speech engine.";

const MICROPHONE_FAILURE
  = "Tasma has no access to the microphone. Allow it in System Settings, in Privacy & Security.";

type FakeTarget = VoiceTarget & { sent: { text: string; steer: boolean }[] };

/** A composer whose field shows each new text at once, as a render would. */
function composer(text = "", placeKey = PLACE): FakeTarget {
  const field = document.createElement("textarea");
  const sent: { text: string; steer: boolean }[] = [];

  field.value = text;
  return {
    placeKey,
    sent,
    field: () => field,
    text: () => field.value,
    setText: (next) => {
      field.value = next;
      voiceFieldShown(placeKey);
    },
    canSend: () => field.value.trim() !== "",
    send: (steer) => {
      sent.push({ text: field.value, steer });
      field.value = "";
    },
  };
}

function state() {
  return useVoiceStore.getState();
}

function recognition(): FakeRecognition {
  return FakeRecognition.last();
}

/** Presses the button at rest and lets the microphone start. */
function record(target: FakeTarget): FakeRecognition {
  state().press(target);
  recognition().audioStart();
  return recognition();
}

beforeEach(() => {
  vi.useFakeTimers();
  installSpeech();
});

afterEach(() => {
  state().leave(PLACE);
  state().leave(OTHER_PLACE);
  removeSpeech();
  vi.useRealTimers();
  Reflect.deleteProperty(document, "visibilityState");
});

describe("a recording", () => {
  it("starts in starting, and records from audiostart", () => {
    const target = composer();

    state().press(target);

    expect(state()).toMatchObject({ placeKey: PLACE, phase: "starting", live: "" });
    expect(recognition().lang).toBe(navigator.language);

    vi.setSystemTime(10_000);
    recognition().audioStart();

    expect(state()).toMatchObject({ phase: "recording", startedAt: 10_000, live: LISTENING_WORDS });
  });

  it("puts the words in the field at the cursor, and replaces the guess at each result", () => {
    const target = composer("Check the page");
    target.field().setSelectionRange(5, 5);
    const engine = record(target);

    engine.results([{ text: "now", final: true }, { text: "and", final: false }]);

    expect(target.field().value).toBe("Check now and the page");
    expect(target.field().selectionStart).toBe(13);

    engine.results([{ text: "now", final: true }, { text: "and the", final: false }], 1);

    expect(target.field().value).toBe("Check now and the the page");

    engine.results([{ text: "now", final: true }, { text: "and the totals", final: true }], 1);

    expect(target.field().value).toBe("Check now and the totals the page");
    expect(target.field().selectionStart).toBe(24);

    engine.results([{ text: "and the totals", final: true }, { text: "with", final: false }], 1);

    expect(target.field().value).toBe("Check now and the totals with the page");
  });

  it("writes nothing new when the confirmed words are the guess", () => {
    const target = composer();
    const setText = vi.spyOn(target, "setText");
    const engine = record(target);
    engine.results([{ text: "check", final: false }]);

    engine.results([{ text: "check", final: true }]);

    expect(setText).toHaveBeenCalledOnce();
    expect(target.field().value).toBe("check");
    expect(target.field().selectionStart).toBe(5);
  });

  it("moves the guess with an edit before it, and keeps the cursor of the user", () => {
    const target = composer();
    const field = target.field();
    const engine = record(target);
    engine.results([{ text: "check the", final: false }]);

    field.value = "Now check the";
    field.setSelectionRange(4, 4);
    engine.results([{ text: "check the totals", final: false }]);

    expect(field.value).toBe("Now check the totals");
    expect(field.selectionStart).toBe(4);
  });

  it("moves the guess with text typed just before it that starts as the guess starts", () => {
    const target = composer("Check");
    const field = target.field();
    const engine = record(target);
    engine.results([{ text: "now", final: false }]);

    field.value = "Check and now";
    field.setSelectionRange(9, 9);
    engine.results([{ text: "now please", final: false }]);

    expect(field.value).toBe("Check and now please");
    expect(field.selectionStart).toBe(9);
  });

  it("moves the guess with text typed before it that repeats it", () => {
    const target = composer();
    const field = target.field();
    const engine = record(target);
    engine.results([{ text: "check", final: false }]);

    field.value = "check check";
    field.setSelectionRange(6, 6);
    engine.results([{ text: "check the", final: false }]);

    expect(field.value).toBe("check check the");
    expect(field.selectionStart).toBe(6);
  });

  it("keeps the cursor of the user away from the guess, and moves one after it", () => {
    const target = composer();
    const field = target.field();
    const engine = record(target);
    engine.results([{ text: "check", final: false }]);

    field.setSelectionRange(0, 0);
    engine.results([{ text: "check the", final: false }]);

    expect(field.selectionStart).toBe(0);

    field.value = "check the then stop";
    field.setSelectionRange(19, 19);
    engine.results([{ text: "check the totals", final: false }]);

    expect(field.value).toBe("check the totals then stop");
    expect(field.selectionStart).toBe(26);
  });

  it("keeps a cursor that the user moved through the results that follow", () => {
    const target = composer();
    const field = target.field();
    const engine = record(target);
    engine.results([{ text: "check", final: false }]);

    field.setSelectionRange(0, 0);
    engine.results([{ text: "check the", final: false }]);
    engine.results([{ text: "check the totals", final: false }]);
    engine.results([{ text: "check the totals", final: true }]);

    expect(field.value).toBe("check the totals");
    expect(field.selectionStart).toBe(0);
  });

  it("keeps the text of the user in order when the user types, waits for results, and types again", () => {
    const target = composer();
    const field = target.field();
    const engine = record(target);
    engine.results([{ text: "check the totals", final: false }]);

    field.setRangeText(" ok", 16, 16, "end");
    engine.results([{ text: "check the totals and", final: false }]);
    engine.results([{ text: "check the totals and the tax", final: false }]);
    field.setRangeText(" done", field.selectionStart, field.selectionEnd, "end");
    engine.results([{ text: "check the totals and the tax", final: true }]);

    expect(field.value).toBe("check the totals and the tax ok done");
    expect(field.selectionStart).toBe(36);
  });

  it("puts a cursor inside the guess after the new words", () => {
    const target = composer();
    const field = target.field();
    const engine = record(target);
    engine.results([{ text: "check the", final: false }]);

    field.setSelectionRange(3, 7);
    engine.results([{ text: "check the totals", final: false }]);

    expect([field.selectionStart, field.selectionEnd]).toEqual([16, 16]);
  });

  it("keeps the phrase when the user types at the cursor after the guess and the space after it", () => {
    const target = composer("Check,the");
    const field = target.field();
    field.setSelectionRange(6, 6);
    const engine = record(target);
    engine.results([{ text: "now", final: false }]);

    expect(field.value).toBe("Check, now the");
    expect(field.selectionStart).toBe(10);

    field.value = "Check, now, the";
    field.setSelectionRange(11, 11);
    engine.results([{ text: "now then", final: true }]);

    expect(field.value).toBe("Check, now then , the");
    expect(field.selectionStart).toBe(17);
  });

  it("keeps an edit inside the guess, drops the rest of its phrase, and puts the next phrase at the cursor", () => {
    const target = composer();
    const field = target.field();
    const engine = record(target);
    engine.results([{ text: "check the", final: false }]);

    field.value = "chuck the";
    field.setSelectionRange(9, 9);
    engine.results([{ text: "check the totals", final: false }]);

    expect(field.value).toBe("chuck the");

    engine.results([{ text: "check the totals", final: true }]);

    expect(field.value).toBe("chuck the");

    engine.results([{ text: "check the totals", final: true }, { text: "and the tax", final: false }], 1);

    expect(field.value).toBe("chuck the and the tax");
  });

  it("puts the words of the event that ends a touched phrase at the cursor", () => {
    const target = composer();
    const field = target.field();
    const engine = record(target);
    engine.results([{ text: "check the", final: false }]);

    field.value = "chuck the";
    field.setSelectionRange(9, 9);
    engine.results([{ text: "check the totals", final: true }, { text: "and", final: false }]);

    expect(field.value).toBe("chuck the and");
  });

  it("removes the guess when the engine takes it back", () => {
    const target = composer("Check");
    const engine = record(target);
    engine.results([{ text: "the", final: false }]);

    engine.results([{ text: " ", final: false }]);

    expect(target.field().value).toBe("Check");

    engine.results([{ text: " ", final: false }]);

    expect(target.field().value).toBe("Check");
  });

  it("puts the words after a selection and keeps the selected text", () => {
    const target = composer("Check the page");
    target.field().setSelectionRange(6, 9);
    const engine = record(target);

    engine.results([{ text: "order", final: true }]);

    expect(target.field().value).toBe("Check the order page");
  });

  it("writes each phrase after the last one while the field has not shown it yet", () => {
    const target = composer();
    const field = target.field();
    target.setText = (next) => {
      field.value = next;
    };
    const engine = record(target);

    engine.results([{ text: "check", final: true }]);
    field.value = "";
    target.text = () => "";
    engine.results([{ text: "check", final: true }, { text: "the totals", final: true }], 1);
    field.value = "check the totals";
    voiceFieldShown(PLACE);

    expect(field.value).toBe("check the totals");
    expect(field.selectionStart).toBe(16);
  });

  it("leaves the cursor where the user put it when the field shows another text", () => {
    const target = composer();
    const field = target.field();
    target.setText = (next) => {
      field.value = next;
    };
    const engine = record(target);

    engine.results([{ text: "check", final: true }]);
    field.value = "checks";
    field.setSelectionRange(2, 2);
    voiceFieldShown(PLACE);

    expect(field.selectionStart).toBe(2);

    engine.results([{ text: "check", final: true }, { text: "now", final: true }], 1);

    expect(field.value).toBe("ch now ecks");
  });

  it("a press during starting cancels it with no status", () => {
    state().press(composer());
    state().press(composer());

    expect(recognition().aborted).toBe(true);
    expect(state()).toMatchObject({ phase: "idle", live: "" });
  });
});

describe("a stop by the button", () => {
  it("ends the visible recording at once and empties the live region", () => {
    const target = composer();
    const engine = record(target);

    state().press(target);

    expect(engine.stopped).toBe(true);
    expect(state()).toMatchObject({ phase: "finishing", live: "", startedAt: null });
  });

  it("writes the last words until the end, and keeps the last guess as text", () => {
    const target = composer();
    const engine = record(target);
    engine.results([{ text: "check the", final: false }]);

    state().press(target);
    engine.results([{ text: "check the totals", final: true }, { text: "and the", final: false }]);
    engine.end();

    expect(target.field().value).toBe("check the totals and the");
    expect(state()).toMatchObject({ phase: "idle", live: "" });
    expect(engine.aborted).toBe(true);

    state().press(target);
    recognition().audioStart();
    recognition().results([{ text: "tax", final: false }]);

    expect(target.field().value).toBe("check the totals and the tax");
  });

  it("after 2 seconds with no end keeps the guess as text and aborts", () => {
    const target = composer();
    const engine = record(target);
    engine.results([{ text: "check the", final: false }]);

    state().press(target);
    vi.advanceTimersByTime(FINISH_WAIT - 1);

    expect(state().phase).toBe("finishing");
    expect(engine.aborted).toBe(false);

    vi.advanceTimersByTime(1);

    expect(target.field().value).toBe("check the");
    expect(engine.aborted).toBe(true);
    expect(state().phase).toBe("idle");
  });

  it("ignores an error during finishing", () => {
    const target = composer();
    const engine = record(target);
    state().press(target);

    engine.error("no-speech");

    expect(state()).toMatchObject({ phase: "finishing", failure: null });
  });

  it("starts a new recording after the old one ends on a press during finishing", () => {
    const target = composer();
    const engine = record(target);
    state().press(target);

    state().press(target);

    expect(state()).toMatchObject({ phase: "finishing", restart: true });

    engine.end();

    expect(FakeRecognition.instances).toHaveLength(2);
    expect(state()).toMatchObject({ phase: "starting", restart: false, live: "" });

    recognition().audioStart();

    expect(state().live).toBe(LISTENING_WORDS);
  });

  it("drops the new recording on a second press during finishing", () => {
    const target = composer();
    const engine = record(target);
    state().press(target);
    state().press(target);

    state().press(target);
    engine.end();

    expect(FakeRecognition.instances).toHaveLength(1);
    expect(state()).toMatchObject({ phase: "idle", restart: false });
  });
});

describe("Escape", () => {
  it("cancels a start with no status", () => {
    state().press(composer());

    expect(state().escape(PLACE)).toBe(true);
    expect(recognition().aborted).toBe(true);
    expect(state()).toMatchObject({ phase: "idle", live: "" });
  });

  it("stops a recording and says so", () => {
    const engine = record(composer());

    expect(state().escape(PLACE)).toBe(true);
    expect(engine.stopped).toBe(true);
    expect(state()).toMatchObject({ phase: "finishing", live: STOPPED_WORDS });
  });

  it("drops a new recording that waits for the end of the old one", () => {
    const target = composer();
    record(target);
    state().press(target);
    state().press(target);

    expect(state().escape(PLACE)).toBe(true);
    expect(state().restart).toBe(false);
  });

  it("does nothing at rest, during finishing, or in another place", () => {
    expect(state().escape(PLACE)).toBe(false);

    const target = composer();
    record(target);

    expect(state().escape("new-chat")).toBe(false);

    state().press(target);

    expect(state().escape(PLACE)).toBe(false);
  });
});

describe("Send during a recording", () => {
  it("waits for the last words and sends them", () => {
    const target = composer("Check the page.");
    const engine = record(target);
    engine.results([{ text: "And the", final: false }]);

    expect(state().send(PLACE, false)).toBe(true);
    expect(engine.stopped).toBe(true);
    expect(state()).toMatchObject({ phase: "finishing", sending: true, live: STOPPED_WORDS });
    expect(target.sent).toEqual([]);

    engine.results([{ text: "And the totals", final: true }]);
    engine.end();

    expect(target.sent).toEqual([{ text: "Check the page. And the totals", steer: false }]);
    expect(state()).toMatchObject({ phase: "idle", sending: false, live: STOPPED_WORDS });
  });

  it("sends after 2 seconds with the unconfirmed words, by the path of the key", () => {
    const target = composer("Check the page.");
    const engine = record(target);
    engine.results([{ text: "And the", final: false }]);

    state().send(PLACE, true);
    vi.advanceTimersByTime(FINISH_WAIT);

    expect(target.sent).toEqual([{ text: "Check the page. And the", steer: true }]);
    expect(engine.aborted).toBe(true);
  });

  it("ignores a second send and a press of the button during the wait", () => {
    const target = composer("Check the page.");
    const engine = record(target);
    state().send(PLACE, false);

    expect(state().send(PLACE, false)).toBe(true);

    state().press(target);
    engine.end();

    expect(target.sent).toHaveLength(1);
    expect(FakeRecognition.instances).toHaveLength(1);
  });

  it("cancels a start and lets the caller send at once", () => {
    const target = composer("Check the page.");
    state().press(target);

    expect(state().send(PLACE, false)).toBe(false);
    expect(recognition().aborted).toBe(true);
    expect(state()).toMatchObject({ phase: "idle", live: "" });
  });

  it("waits during finishing with no second status, and drops a new recording that waits", () => {
    const target = composer("Check the page.");
    const engine = record(target);
    state().press(target);
    state().press(target);

    expect(state().send(PLACE, false)).toBe(true);
    expect(state()).toMatchObject({ sending: true, restart: false, live: "" });

    engine.end();

    expect(target.sent).toHaveLength(1);
    expect(FakeRecognition.instances).toHaveLength(1);
  });

  it("does nothing when the composer cannot send", () => {
    const target = composer();
    target.canSend = () => false;
    const engine = record(target);
    engine.results([{ text: "check the", final: false }]);

    expect(state().send(PLACE, false)).toBe(false);
    expect(state().phase).toBe("recording");

    state().leave(PLACE);
    state().press(target);

    expect(state().send(PLACE, false)).toBe(false);
    expect(state().phase).toBe("starting");
  });

  it("leaves a send at rest and a send of another place to the caller", () => {
    expect(state().send(PLACE, false)).toBe(false);

    record(composer("Check the page."));

    expect(state().send("new-chat", false)).toBe(false);
    expect(state().phase).toBe("recording");
  });

  it("sends nothing when the composer leaves the screen during the wait", () => {
    const target = composer("Check the page.");
    const engine = record(target);
    state().send(PLACE, false);

    state().leave(PLACE);
    vi.advanceTimersByTime(FINISH_WAIT);
    engine.end();

    expect(target.sent).toEqual([]);
  });
});

describe("an end by the engine", () => {
  it("is a normal end that says so and keeps the guess as text", () => {
    const target = composer();
    const engine = record(target);
    engine.results([{ text: "check the", final: false }]);

    engine.end();

    expect(target.field().value).toBe("check the");
    expect(state()).toMatchObject({ phase: "idle", live: STOPPED_WORDS, failure: null });
  });

  it("counts no-speech as a normal end", () => {
    const engine = record(composer());

    engine.error("no-speech");

    expect(engine.aborted).toBe(true);
    expect(state()).toMatchObject({ phase: "idle", live: STOPPED_WORDS, failure: null });
  });

  it("counts an error while the page is hidden as a normal end", () => {
    const engine = record(composer());
    Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });

    engine.error("aborted");

    expect(state()).toMatchObject({ phase: "idle", live: STOPPED_WORDS, failure: null });
  });
});

describe("a failure", () => {
  it("shows the reason line, ends the recording and empties the live region", () => {
    const target = composer("Check");
    const engine = record(target);
    engine.results([{ text: "the page", final: true }, { text: "and the", final: false }]);

    engine.error("not-allowed");

    expect(engine.aborted).toBe(true);
    expect(target.field().value).toBe("Check the page and the");
    expect(state()).toMatchObject({
      phase: "idle",
      live: "",
      failure: { text: MICROPHONE_FAILURE },
    });
  });

  it("gives each code its line", () => {
    for (const [code, line] of [
      ["service-not-allowed", /^Speech recognition is not available for /],
      ["audio-capture", /^The microphone is not available\./],
      ["aborted", ENGINE_FAILURE],
      ["network", ENGINE_FAILURE],
    ] as const) {
      state().press(composer());
      recognition().error(code);

      expect(state().failure?.text).toMatch(line);
    }
  });

  it("shows the engine line when start of the engine throws", () => {
    FakeRecognition.failStart = true;

    state().press(composer());

    expect(state()).toMatchObject({ phase: "idle", failure: { text: ENGINE_FAILURE } });
  });

  it("is a new alert at each failure, and goes away at the next start that works", () => {
    state().press(composer());
    recognition().error("not-allowed");
    const first = state().failure!.count;

    state().press(composer());

    expect(state().failure?.count).toBe(first);

    recognition().error("not-allowed");

    expect(state().failure?.count).toBe(first + 1);

    state().press(composer());
    recognition().audioStart();

    expect(state().failure).toBeNull();
  });

  it("goes away on dismiss", () => {
    state().press(composer());
    recognition().error("not-allowed");

    state().dismiss();

    expect(state().failure).toBeNull();
  });
});

describe("the composer leaves the screen", () => {
  it("aborts a recording, keeps its words as text, and clears the place and the failure line", () => {
    const target = composer();
    const engine = record(target);
    engine.results([{ text: "check", final: true }, { text: "the", final: false }]);

    state().leave(PLACE);

    expect(engine.aborted).toBe(true);
    expect(target.field().value).toBe("check the");
    expect(state()).toMatchObject({ placeKey: null, phase: "idle", live: "", failure: null });
  });

  it("clears the failure line", () => {
    state().press(composer());
    recognition().error("not-allowed");

    state().leave(PLACE);

    expect(state().failure).toBeNull();
  });

  it("leaves the recording of another place", () => {
    record(composer());

    state().leave("new-chat");

    expect(state().phase).toBe("recording");
  });
});

describe("the live region", () => {
  it("empties at each start, also after a stop by the button", () => {
    const target = composer();
    record(target);
    state().escape(PLACE);
    recognition().end();

    expect(state().live).toBe(STOPPED_WORDS);

    state().press(target);

    expect(state().live).toBe("");

    recognition().audioStart();
    state().press(target);
    recognition().end();

    expect(state().live).toBe("");

    state().press(target);

    expect(state().live).toBe("");

    recognition().audioStart();

    expect(state().live).toBe(LISTENING_WORDS);
  });
});

describe("a press in another composer", () => {
  it.each<[string, (first: FakeTarget) => void, string]>([
    ["starting", (first) => {
      state().press(first);
    }, "Check"],
    ["recording", (first) => {
      record(first).results([{ text: "the totals", final: false }]);
    }, "Check the totals"],
    ["the wait for the last words", (first) => {
      record(first).results([{ text: "the totals", final: false }]);
      state().press(first);
    }, "Check the totals"],
    ["the wait for a new recording", (first) => {
      record(first).results([{ text: "the totals", final: false }]);
      state().press(first);
      state().press(first);
    }, "Check the totals"],
  ])("ends the first recording in %s, keeps its words, and records in the second", (_phase, begin, words) => {
    const first = composer("Check");
    first.field().setSelectionRange(5, 5);
    const second = composer("Also", OTHER_PLACE);
    second.field().setSelectionRange(4, 4);
    begin(first);
    const engine = recognition();

    state().press(second);

    expect(engine.aborted).toBe(true);
    expect(recognition()).not.toBe(engine);
    expect(state()).toMatchObject({ placeKey: OTHER_PLACE, phase: "starting", restart: false, live: "" });

    engine.results([{ text: "late words", final: true }]);
    engine.end();
    recognition().audioStart();
    recognition().results([{ text: "the header", final: true }]);
    vi.advanceTimersByTime(FINISH_WAIT);

    expect(state()).toMatchObject({ placeKey: OTHER_PLACE, phase: "recording", live: LISTENING_WORDS });
    expect(first.field().value).toBe(words);
    expect(second.field().value).toBe("Also the header");
  });

  it("does nothing while the first one waits to send", () => {
    const first = composer("Check");
    const second = composer("", OTHER_PLACE);
    const engine = record(first);
    state().send(PLACE, false);

    state().press(second);

    expect(engine.aborted).toBe(false);
    expect(state()).toMatchObject({ placeKey: PLACE, sending: true });
    engine.end();
    expect(first.sent).toEqual([{ text: "Check", steer: false }]);
  });

  it("removes the failure line of the first one", () => {
    record(composer()).error("network");
    expect(state().failure?.text).toBe(ENGINE_FAILURE);

    state().press(composer("", OTHER_PLACE));

    expect(state()).toMatchObject({ placeKey: OTHER_PLACE, phase: "starting", failure: null });
  });
});

describe("a text of another composer", () => {
  it("does not take the cursor of the last words from the recording", () => {
    const target = composer();
    const setText = vi.fn();
    record({ ...target, setText });
    recognition().results([{ text: "check", final: false }]);

    voiceFieldShown(OTHER_PLACE);
    recognition().results([{ text: "check the", final: false }]);

    expect(setText).toHaveBeenLastCalledWith("check the");
  });
});
