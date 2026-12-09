import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  chatDraft,
  hydrateChatDrafts,
  NEW_CHAT_DRAFT,
  subscribeChatDraft,
  useChatDraftStore,
} from "../../src/store/chat-drafts";
import { browserPreferenceStorage, setPreferenceStorage } from "../../src/store/storage";

const PLACE = { tag: "SAGA", task: "SAGA-3", chat: 2 };

const OTHER = { ...PLACE, chat: 3 };

const DRAFTS_KEY = "tasma.chats.drafts";

beforeEach(() => {
  window.localStorage.clear();
  setPreferenceStorage(browserPreferenceStorage);
  useChatDraftStore.setState({ drafts: new Map() });
});

function stored(): unknown {
  return JSON.parse(window.localStorage.getItem(DRAFTS_KEY) ?? "null");
}

function store(value: unknown): void {
  window.localStorage.setItem(DRAFTS_KEY, JSON.stringify(value));
}

function draftKeys(): string[] {
  return [...useChatDraftStore.getState().drafts.keys()];
}

function taskChat(chat: number) {
  return { ...PLACE, chat };
}

describe("saved drafts", () => {
  it("writes all drafts as pairs, from the draft changed longest ago to the draft changed last", () => {
    useChatDraftStore.getState().setDraft(NEW_CHAT_DRAFT, "Plan the release.");
    useChatDraftStore.getState().setDraft(PLACE, "Build the app.");
    useChatDraftStore.getState().returnToDraft(OTHER, "Review the parser.");

    expect(stored()).toEqual([
      ["new-chat", "Plan the release."],
      ["SAGA/SAGA-3/2", "Build the app."],
      ["SAGA/SAGA-3/3", "Review the parser."],
    ]);
  });

  it("removes the pair of an empty draft, down to an empty list", () => {
    useChatDraftStore.getState().setDraft(PLACE, "Build");
    useChatDraftStore.getState().setDraft(OTHER, "Review");

    useChatDraftStore.getState().setDraft(PLACE, "");
    expect(stored()).toEqual([["SAGA/SAGA-3/3", "Review"]]);

    useChatDraftStore.getState().setDraft(OTHER, "");
    expect(stored()).toEqual([]);
  });

  it("writes nothing for the text that the draft already has", () => {
    useChatDraftStore.getState().setDraft(PLACE, "Build");
    const written: [string, string][] = [];
    setPreferenceStorage({ read: () => null, write: (key, value) => void written.push([key, value]) });

    useChatDraftStore.getState().setDraft(PLACE, "Build");
    useChatDraftStore.getState().setDraft(OTHER, "");

    expect(written).toEqual([]);
  });

  it("keeps the draft in the store when the write fails", () => {
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("The quota has been exceeded.", "QuotaExceededError");
    });
    onTestFinished(() => {
      setItem.mockRestore();
    });

    expect(() => {
      useChatDraftStore.getState().setDraft(PLACE, "Build the app.");
    }).not.toThrow();
    expect(chatDraft(PLACE)).toBe("Build the app.");
  });
});

describe("hydrateChatDrafts", () => {
  it("restores the drafts with their keys, texts and order", () => {
    store([
      ["SAGA/SAGA-3/3", "Review the parser."],
      ["new-chat", "Plan the release."],
      ["SAGA/SAGA-3/2", "Build the app."],
    ]);

    hydrateChatDrafts();

    expect(chatDraft(PLACE)).toBe("Build the app.");
    expect(chatDraft(OTHER)).toBe("Review the parser.");
    expect(chatDraft(NEW_CHAT_DRAFT)).toBe("Plan the release.");
    expect(draftKeys()).toEqual(["SAGA/SAGA-3/3", "new-chat", "SAGA/SAGA-3/2"]);
  });

  it.each([
    ["an absent value", null],
    ["a value that is not JSON", "[[\"SAGA/SAGA-3/2\", \"Build"],
    ["a JSON value that is not an array", JSON.stringify({ "SAGA/SAGA-3/2": "Build the app." })],
  ])("gives no drafts for %s", (_name, value) => {
    useChatDraftStore.getState().setDraft(PLACE, "Build the app.");
    window.localStorage.clear();
    if (value !== null) {
      window.localStorage.setItem(DRAFTS_KEY, value);
    }

    hydrateChatDrafts();

    expect(useChatDraftStore.getState().drafts.size).toBe(0);
  });

  it("skips an item that is not a pair of strings or has an empty text, and keeps the others", () => {
    store([
      ["SAGA/1", "Plan the release."],
      "SAGA/2",
      ["SAGA/3"],
      ["SAGA/4", 4],
      [5, "Fix the lexer."],
      ["SAGA/6", ""],
      ["SAGA/7", "Fix the lexer.", "Test it."],
      null,
      ["SAGA/8", "Test the parser."],
    ]);

    hydrateChatDrafts();

    expect([...useChatDraftStore.getState().drafts]).toEqual([
      ["SAGA/1", "Plan the release."],
      ["SAGA/8", "Test the parser."],
    ]);
  });

  it("keeps the last 50 items", () => {
    store(Array.from({ length: 60 }, (_, index) => [`SAGA/SAGA-3/${index + 1}`, `Draft ${index + 1}.`]));

    hydrateChatDrafts();

    expect(draftKeys()).toEqual(Array.from({ length: 50 }, (_, index) => `SAGA/SAGA-3/${index + 11}`));
  });

  it("skips the invalid items before it keeps the last 50", () => {
    store(Array.from({ length: 55 }, (_, index) => [
      [`SAGA/SAGA-3/${index + 1}`, `Draft ${index + 1}.`],
      [`SAGA/SAGA-4/${index + 1}`, ""],
    ]).flat());

    hydrateChatDrafts();

    expect(draftKeys()).toEqual(Array.from({ length: 50 }, (_, index) => `SAGA/SAGA-3/${index + 6}`));
  });
});

describe("the limit of 50 drafts", () => {
  it("removes the draft changed longest ago for the 51st draft", () => {
    for (let chat = 1; chat <= 51; chat += 1) {
      useChatDraftStore.getState().setDraft(taskChat(chat), `Draft ${chat}.`);
    }

    expect(useChatDraftStore.getState().drafts.size).toBe(50);
    expect(chatDraft(taskChat(1))).toBe("");
    expect(chatDraft(taskChat(2))).toBe("Draft 2.");
    expect(chatDraft(taskChat(51))).toBe("Draft 51.");
    expect(stored()).toHaveLength(50);
    expect((stored() as unknown[])[0]).toEqual(["SAGA/SAGA-3/2", "Draft 2."]);
  });

  it("makes a changed draft the newest, so the next draft over the limit removes another draft", () => {
    for (let chat = 1; chat <= 50; chat += 1) {
      useChatDraftStore.getState().setDraft(taskChat(chat), `Draft ${chat}.`);
    }

    useChatDraftStore.getState().setDraft(taskChat(1), "Draft 1, changed.");
    useChatDraftStore.getState().setDraft(taskChat(51), "Draft 51.");

    expect(chatDraft(taskChat(1))).toBe("Draft 1, changed.");
    expect(chatDraft(taskChat(2))).toBe("");
    expect(draftKeys().slice(-2)).toEqual(["SAGA/SAGA-3/1", "SAGA/SAGA-3/51"]);
  });
});

describe("useChatDraftStore", () => {
  it("keeps one draft for each chat", () => {
    useChatDraftStore.getState().setDraft(PLACE, "Build the app.");
    useChatDraftStore.getState().setDraft(OTHER, "Review the parser.");
    useChatDraftStore.getState().setDraft({ ...PLACE, task: "SAGA-4" }, "Fix the lexer.");

    expect(chatDraft(PLACE)).toBe("Build the app.");
    expect(chatDraft(OTHER)).toBe("Review the parser.");
    expect(chatDraft({ ...PLACE, task: "SAGA-4" })).toBe("Fix the lexer.");
  });

  it("keeps the draft of a chat of a project apart from the draft of the task chat with the same number", () => {
    const project = { ...PLACE, task: undefined };

    useChatDraftStore.getState().setDraft(PLACE, "Build the app.");
    useChatDraftStore.getState().setDraft(project, "Plan the release.");

    expect(chatDraft(PLACE)).toBe("Build the app.");
    expect(chatDraft(project)).toBe("Plan the release.");
    expect([...useChatDraftStore.getState().drafts.keys()]).toEqual(["SAGA/SAGA-3/2", "SAGA/2"]);
  });

  it("gives an empty draft for a chat with none", () => {
    expect(chatDraft(PLACE)).toBe("");
  });

  it("removes the key of an empty draft", () => {
    useChatDraftStore.getState().setDraft(PLACE, "Build");
    useChatDraftStore.getState().setDraft(PLACE, "");

    expect(useChatDraftStore.getState().drafts.size).toBe(0);
  });

  it("changes no state for the same text", () => {
    useChatDraftStore.getState().setDraft(PLACE, "Build");
    const before = useChatDraftStore.getState();

    useChatDraftStore.getState().setDraft(PLACE, "Build");
    useChatDraftStore.getState().setDraft(OTHER, "");

    expect(useChatDraftStore.getState()).toBe(before);
  });

  it("puts a returned text in front of the draft, on a line of its own", () => {
    useChatDraftStore.getState().returnToDraft(PLACE, "Build the app.");
    expect(chatDraft(PLACE)).toBe("Build the app.");

    useChatDraftStore.getState().setDraft(OTHER, "Then test it.");
    useChatDraftStore.getState().returnToDraft(OTHER, "Build the app.");
    expect(chatDraft(OTHER)).toBe("Build the app.\nThen test it.");
  });

  it("keeps the New chat draft apart from the draft of each chat", () => {
    useChatDraftStore.getState().setDraft(NEW_CHAT_DRAFT, "Plan the release.");
    useChatDraftStore.getState().setDraft(PLACE, "Build the app.");

    expect(chatDraft(NEW_CHAT_DRAFT)).toBe("Plan the release.");
    expect(chatDraft(PLACE)).toBe("Build the app.");
    expect([...useChatDraftStore.getState().drafts.keys()]).toEqual(["new-chat", "SAGA/SAGA-3/2"]);
  });

  it("puts a returned text in front of the New chat draft", () => {
    useChatDraftStore.getState().setDraft(NEW_CHAT_DRAFT, "Then test it.");

    useChatDraftStore.getState().returnToDraft(NEW_CHAT_DRAFT, "Build the app.");

    expect(chatDraft(NEW_CHAT_DRAFT)).toBe("Build the app.\nThen test it.");
  });
});

describe("subscribeChatDraft", () => {
  it("gives each new draft of its chat, and nothing for another chat or the same text", () => {
    const listener = vi.fn<(text: string) => void>();
    const stop = subscribeChatDraft(PLACE, listener);

    useChatDraftStore.getState().setDraft(PLACE, "Build");
    useChatDraftStore.getState().setDraft(OTHER, "Review");
    useChatDraftStore.getState().setDraft(PLACE, "Build");
    useChatDraftStore.getState().setDraft(PLACE, "");
    stop();
    useChatDraftStore.getState().setDraft(PLACE, "Test");

    expect(listener.mock.calls).toEqual([["Build"], [""]]);
  });

  it("gives each new New chat draft, and nothing for a chat", () => {
    const listener = vi.fn<(text: string) => void>();
    const stop = subscribeChatDraft(NEW_CHAT_DRAFT, listener);

    useChatDraftStore.getState().setDraft(NEW_CHAT_DRAFT, "Plan");
    useChatDraftStore.getState().setDraft(PLACE, "Build");
    stop();

    expect(listener.mock.calls).toEqual([["Plan"]]);
  });
});
