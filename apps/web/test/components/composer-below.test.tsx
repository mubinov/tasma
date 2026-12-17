import { act, cleanup, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useChatFilesStore, type AttachmentRefusal, type RefusalReason } from "../../src/store/chat-files";
import { useVoiceStore } from "../../src/store/voice-input";
import { pasteFiles, textFile, rowItems } from "../composer-files";
import { HOST_PLACE, HOST_PLACE_KEY, renderComposer } from "../composer-host";
import { stubThreadDom } from "../helpers";
import { fileOf } from "../image-fixtures";

const PDF_BYTES = [...new TextEncoder().encode("%PDF-1.7\n"), 0x00];

const VOICE_FAILURE = "Tasma has no access to the microphone. Allow it in System Settings, in Privacy & Security.";

const KIND_LINE = "report.pdf was not added. Tasma accepts images and text files.";

let serial = 0;

function refusal(name: string, reason: RefusalReason, batch: number): AttachmentRefusal {
  serial += 1;
  return { id: `refused-${String(serial)}`, name, reason, size: 10, batch };
}

function refuse(...refusals: AttachmentRefusal[]): void {
  act(() => {
    for (const one of refusals) {
      useChatFilesStore.getState().addRefusal(HOST_PLACE, one);
    }
  });
}

function failVoice(count: number): void {
  act(() => {
    useVoiceStore.setState({ placeKey: HOST_PLACE_KEY, failure: { text: VOICE_FAILURE, count } });
  });
}

function lines(): string[] {
  return screen.queryAllByRole("alert").map((line) => line.querySelector("span[id]")!.textContent);
}

function dismissOf(text: string): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name: "Dismiss", description: text });
}

function pdf(name = "report.pdf"): File {
  return fileOf(name, PDF_BYTES);
}

beforeEach(() => {
  stubThreadDom();
  useChatFilesStore.setState({ held: new Map(), returned: new Map(), restored: new Map(), refusals: new Map() });
  useVoiceStore.setState({ placeKey: null, failure: null, live: "" });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the lines under the card", () => {
  it("stand in the order in which each one showed, the newest last, with the voice line among them", async () => {
    const { field } = await renderComposer();

    pasteFiles(field, [pdf()]);
    await waitFor(() => {
      expect(lines()).toEqual([KIND_LINE]);
    });
    failVoice(1);
    pasteFiles(field, [pdf("slides.pdf")]);

    await waitFor(() => {
      expect(lines()).toEqual([KIND_LINE, VOICE_FAILURE, "slides.pdf was not added. Tasma accepts images and text files."]);
    });
    expect(screen.getAllByRole("alert")).toHaveLength(3);
  });

  it("stand in group order when they show together", async () => {
    await renderComposer();

    refuse(refusal("cart-page.png", "unreadable", 4), refusal("notes.txt", "count", 4), refusal("report.pdf", "kind", 4));

    expect(lines()).toEqual([
      KIND_LINE,
      "notes.txt was not added. One message can have 100 files at most.",
      "cart-page.png was not added. Tasma could not read it.",
    ]);
  });

  it("puts a new voice failure last, as a new line", async () => {
    await renderComposer();
    failVoice(1);
    refuse(refusal("report.pdf", "kind", 4));

    failVoice(2);

    expect(lines()).toEqual([KIND_LINE, VOICE_FAILURE]);
  });

  it("keeps the element of a line and the focus on its Dismiss when the line gets one more file", async () => {
    await renderComposer();
    refuse(refusal("report.pdf", "kind", 4));
    const line = screen.getByRole("alert");
    act(() => {
      dismissOf(KIND_LINE).focus();
    });

    refuse(refusal("slides.pdf", "kind", 4));

    const more = "2 files were not added. Tasma accepts images, and text files of 5 MB at most.";
    expect(lines()).toEqual([more]);
    expect(screen.getByRole("alert")).toBe(line);
    expect(document.activeElement).toBe(dismissOf(more));
  });

  it("describes each Dismiss with the text of its line", async () => {
    await renderComposer();
    failVoice(1);
    refuse(refusal("report.pdf", "kind", 4));

    expect(screen.getAllByRole("button", { name: "Dismiss" })).toHaveLength(2);
    expect(dismissOf(VOICE_FAILURE)).toBeTruthy();
    expect(dismissOf(KIND_LINE)).toBeTruthy();
  });

  it("removes one line on its Dismiss, and gives the focus to the message field", async () => {
    const { field, user } = await renderComposer();
    refuse(refusal("report.pdf", "kind", 4), refusal("cart-page.png", "unreadable", 4));

    await user.click(dismissOf(KIND_LINE));

    expect(lines()).toEqual(["cart-page.png was not added. Tasma could not read it."]);
    expect(useChatFilesStore.getState().refusals.get(HOST_PLACE_KEY)?.map(({ name }) => name)).toEqual(["cart-page.png"]);
    await waitFor(() => {
      expect(document.activeElement).toBe(field);
    });
  });

  it("removes the voice line on its Dismiss", async () => {
    const { user } = await renderComposer();
    failVoice(1);

    await user.click(dismissOf(VOICE_FAILURE));

    expect(lines()).toEqual([]);
    expect(useVoiceStore.getState().failure).toBeNull();
  });

  it("go when a file of a later add is ready, and stay for a file of the same add", async () => {
    const { field } = await renderComposer();

    pasteFiles(field, [pdf(), textFile("notes.txt")]);
    await waitFor(() => {
      expect(rowItems()).toEqual(["notes.txt Text · 6 bytes"]);
    });
    expect(lines()).toEqual([KIND_LINE]);

    pasteFiles(field, [textFile("plan.txt")]);
    await waitFor(() => {
      expect(lines()).toEqual([]);
    });
  });

  it("go when the message is sent", async () => {
    const { field, user, sent } = await renderComposer();
    pasteFiles(field, [pdf()]);
    await waitFor(() => {
      expect(lines()).toEqual([KIND_LINE]);
    });

    await user.type(field, "Read the report.{Enter}");

    await waitFor(() => {
      expect(lines()).toEqual([]);
    });
    expect(sent).toEqual([{ text: "Read the report.", files: [], steer: false }]);
  });

  it("go when the composer leaves the screen", async () => {
    const { view } = await renderComposer();
    refuse(refusal("report.pdf", "kind", 4));

    view.unmount();

    expect(useChatFilesStore.getState().refusals.has(HOST_PLACE_KEY)).toBe(false);
  });

  it("keeps the live region of the recording after the lines", async () => {
    await renderComposer();
    refuse(refusal("report.pdf", "kind", 4));

    act(() => {
      useVoiceStore.setState({ placeKey: HOST_PLACE_KEY, live: "Listening" });
    });

    const live = screen.getAllByRole("status").find((element) => element.tagName === "P")!;
    expect(live.textContent).toBe("Listening");
    expect(screen.getByRole("alert").compareDocumentPosition(live) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
