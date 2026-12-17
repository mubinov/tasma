import { beforeEach, describe, expect, it } from "vitest";
import { NEW_CHAT_DRAFT } from "../../src/store/chat-drafts";
import { heldFiles, NO_FILES, useChatFilesStore, type AttachmentRefusal } from "../../src/store/chat-files";

const PLACE = { tag: "SAGA", task: "SAGA-3", chat: 2 };

const OTHER = { ...PLACE, chat: 3 };

const NOTES = new File(["Build the app."], "notes.txt");

const PLAN = new File(["Plan the release."], "plan.txt");

const SHOT = new File([new Uint8Array([0x89, 0x50])], "image.png");

function files() {
  return useChatFilesStore.getState();
}

function refusal(name: string): AttachmentRefusal {
  return { id: `id-${name}`, name, reason: "kind", size: 12, batch: 1 };
}

beforeEach(() => {
  window.localStorage.clear();
  useChatFilesStore.setState({ held: new Map(), returned: new Map(), restored: new Map(), refusals: new Map() });
});

describe("held", () => {
  it("keeps the files of each place apart, and an empty list removes the place", () => {
    files().setHeld(PLACE, [NOTES, SHOT]);
    files().setHeld(NEW_CHAT_DRAFT, [PLAN]);

    expect(heldFiles(PLACE)).toEqual([NOTES, SHOT]);
    expect(heldFiles(NEW_CHAT_DRAFT)).toEqual([PLAN]);
    expect(heldFiles(OTHER)).toBe(NO_FILES);

    files().setHeld(PLACE, []);
    expect([...files().held.keys()]).toEqual([NEW_CHAT_DRAFT]);
  });

  it("changes nothing for the same files in the same order", () => {
    files().setHeld(PLACE, [NOTES, SHOT]);
    const before = files().held;

    files().setHeld(PLACE, [NOTES, SHOT]);
    expect(files().held).toBe(before);

    files().setHeld(PLACE, [SHOT, NOTES]);
    expect(heldFiles(PLACE)).toEqual([SHOT, NOTES]);
    files().setHeld(PLACE, [SHOT]);
    expect(heldFiles(PLACE)).toEqual([SHOT]);
  });
});

describe("returned", () => {
  it("adds the files of each place after the files that wait there, and a take gives them once", () => {
    files().returnFiles(PLACE, [NOTES]);
    files().returnFiles(PLACE, [SHOT]);
    files().returnFiles(OTHER, [PLAN]);

    expect(files().takeReturned(PLACE)).toEqual([NOTES, SHOT]);
    expect(files().takeReturned(PLACE)).toEqual([]);
    expect([...files().returned.keys()]).toEqual(["SAGA/SAGA-3/3"]);
  });

  it("changes nothing for no files", () => {
    const before = files().returned;

    files().returnFiles(PLACE, []);

    expect(files().returned).toBe(before);
  });

  it("moves the held files of one place to the returned files of another, and empties the first", () => {
    files().setHeld(NEW_CHAT_DRAFT, [NOTES, SHOT]);
    files().returnFiles(PLACE, [PLAN]);

    files().moveHeld(NEW_CHAT_DRAFT, PLACE);

    expect(heldFiles(NEW_CHAT_DRAFT)).toBe(NO_FILES);
    expect(files().takeReturned(PLACE)).toEqual([PLAN, NOTES, SHOT]);
  });
});

describe("restored and refusals", () => {
  it("keeps the restored ids and the refusals of each place in order", () => {
    files().addRestored(PLACE, "a1");
    files().addRestored(PLACE, "a2");
    files().addRestored(NEW_CHAT_DRAFT, "a3");
    files().addRefusal(PLACE, refusal("report.pdf"));
    files().addRefusal(PLACE, refusal("big.txt"));

    expect(files().restored.get("SAGA/SAGA-3/2")).toEqual(["a1", "a2"]);
    expect(files().restored.get(NEW_CHAT_DRAFT)).toEqual(["a3"]);
    expect(files().refusals.get("SAGA/SAGA-3/2")).toEqual([refusal("report.pdf"), refusal("big.txt")]);
    expect(files().refusals.get("SAGA/SAGA-3/3")).toBeUndefined();
  });

  describe("the removal of refusals", () => {
    const FIRST = { ...refusal("report.pdf"), id: "a1", batch: 1 };

    const SECOND = { ...refusal("slides.pdf"), id: "a2", batch: 2 };

    const THIRD = { ...refusal("big.txt"), id: "a3", batch: 3 };

    beforeEach(() => {
      for (const one of [FIRST, SECOND, THIRD]) {
        files().addRefusal(PLACE, one);
      }
      files().addRefusal(OTHER, FIRST);
    });

    it("removes the refusals with the ids of one line, of one place only", () => {
      files().removeRefusals(PLACE, ["a1", "a3"]);

      expect(files().refusals.get("SAGA/SAGA-3/2")).toEqual([SECOND]);
      expect(files().refusals.get("SAGA/SAGA-3/3")).toEqual([FIRST]);
    });

    it("removes the refusals of the adds before a given add", () => {
      files().removeRefusalsBefore(PLACE, 3);

      expect(files().refusals.get("SAGA/SAGA-3/2")).toEqual([THIRD]);
      expect(files().refusals.get("SAGA/SAGA-3/3")).toEqual([FIRST]);
    });

    it("removes all refusals of a place", () => {
      files().clearRefusals(PLACE);

      expect(files().refusals.has("SAGA/SAGA-3/2")).toBe(false);
      expect(files().refusals.get("SAGA/SAGA-3/3")).toEqual([FIRST]);
    });

    it("changes nothing when no refusal leaves", () => {
      const before = files().refusals;

      files().removeRefusals(PLACE, ["b1"]);
      files().removeRefusalsBefore(PLACE, 1);
      files().clearRefusals(NEW_CHAT_DRAFT);

      expect(files().refusals).toBe(before);
    });
  });
});

it("writes nothing to storage", () => {
  files().setHeld(PLACE, [NOTES]);
  files().returnFiles(PLACE, [SHOT]);
  files().addRestored(PLACE, "a1");
  files().addRefusal(PLACE, refusal("report.pdf"));

  expect(window.localStorage.length).toBe(0);
});
