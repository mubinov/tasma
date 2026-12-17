import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { heldFiles, useChatFilesStore } from "../../src/store/chat-files";
import { useNoticeStore } from "../../src/store/notices";
import { attachmentList, pasteFiles, stubObjectUrls, textFile, rowItems, waitingRead } from "../composer-files";
import { HOST_PLACE, renderComposer } from "../composer-host";
import { stubFocusVisible, stubThreadDom } from "../helpers";
import { fakeCodec, fileOf, HEIC_BYTES, PNG_BYTES } from "../image-fixtures";
import { frame } from "../setup/notice-store";

// Above the 600 ms open delay of a hover.
const PAST_HOVER_DELAY = { timeout: 1500 };

const OTHER_PLACE = { ...HOST_PLACE, chat: 3 };

beforeEach(() => {
  stubThreadDom();
  stubObjectUrls();
  useChatFilesStore.setState({ held: new Map(), returned: new Map(), restored: new Map(), refusals: new Map() });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function list(): HTMLElement {
  return screen.getByRole("list", { name: "Attachments" });
}

function removeButton(name: string): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name: `Remove ${name}` });
}

function item(name: string): HTMLElement {
  return removeButton(name).closest("li")!;
}

function spoken(): string[] {
  return useNoticeStore.getState().announced.map(({ words }) => words);
}

/** Lets the announcements of the last actions land. */
async function settleWords(): Promise<void> {
  await frame();
  await frame();
}

async function threeFiles() {
  const host = await renderComposer();
  pasteFiles(host.field, [textFile("a.txt"), textFile("b.txt"), textFile("c.txt")]);
  await waitFor(() => {
    expect(rowItems()).toEqual(["a.txt Text · 6 bytes", "b.txt Text · 6 bytes", "c.txt Text · 6 bytes"]);
  });
  return host;
}

describe("the row", () => {
  it("is a list named Attachments, which shows only with a file", async () => {
    const { field } = await renderComposer();
    expect(attachmentList()).toBeNull();

    pasteFiles(field, [textFile("notes.txt")]);

    await waitFor(() => {
      expect(list()).toBeTruthy();
    });
    expect(list().getAttribute("role")).toBe("list");
  });

  it("shows an image as a tile with its name as its text alternative, and a text file as a chip with its kind and size", async () => {
    const fake = fakeCodec();
    const { field } = await renderComposer({ codec: fake.codec });

    pasteFiles(field, [fake.image("cart-page.png", PNG_BYTES, { width: 10, height: 10 }), textFile("checkout.log", "x".repeat(14_001))]);

    await waitFor(() => {
      expect(rowItems()).toEqual(["cart-page.png", "checkout.log Text · 15 KB"]);
    });
    expect(within(item("cart-page.png")).getByRole("img", { name: "cart-page.png" })).toBeTruthy();
    expect(within(item("checkout.log")).queryByRole("img")).toBeNull();
  });

  it("puts the remove button of a tile at its top end corner, 2px in, with the colours of a mark over an image", async () => {
    const fake = fakeCodec();
    const { field } = await renderComposer({ codec: fake.codec });

    pasteFiles(field, [fake.image("cart-page.png", PNG_BYTES, { width: 10, height: 10 }), textFile("checkout.log")]);

    await waitFor(() => {
      expect(rowItems()).toEqual(["cart-page.png", "checkout.log Text · 6 bytes"]);
    });
    const tileButton = removeButton("cart-page.png");
    expect(tileButton.parentElement!.className).toBe("absolute end-0.5 top-0.5 flex");
    expect(tileButton.className).not.toMatch(/absolute|end-|top-/);
    expect(tileButton.firstElementChild!.classList.contains("bg-text")).toBe(true);
    expect(removeButton("checkout.log").firstElementChild!.classList.contains("bg-text")).toBe(false);
  });

  it("keeps the text alternative of an image that the browser does not show, and shows the image once it loads", async () => {
    const fake = fakeCodec();
    const { field } = await renderComposer({ codec: fake.codec });
    pasteFiles(field, [fake.image("cart-page.png", PNG_BYTES, { width: 10, height: 10 })]);
    const image = await within(await screen.findByRole("list", { name: "Attachments" })).findByRole("img", { name: "cart-page.png" });
    await waitFor(() => {
      expect(image.getAttribute("src")).toBe("blob:tile");
    });

    fireEvent.error(image);
    expect(image.classList.contains("opacity-0")).toBe(true);
    expect(screen.getByRole("img", { name: "cart-page.png" })).toBe(image);

    fireEvent.load(image);
    expect(image.classList.contains("opacity-0")).toBe(false);
  });

  it("hides the image again until the prepared file loads", async () => {
    let urls = 0;
    vi.stubGlobal("URL", Object.assign(class extends URL {}, {
      createObjectURL: () => {
        urls += 1;
        return `blob:tile-${String(urls)}`;
      },
      revokeObjectURL: () => undefined,
    }));
    const fake = fakeCodec();
    const release = fake.holdDecodes();
    const { field } = await renderComposer({ codec: fake.codec });
    pasteFiles(field, [fake.image("IMG_0042.heic", HEIC_BYTES, { width: 4000, height: 3000, type: "image/heic" })]);
    const shown = () => within(list()).getByRole<HTMLImageElement>("img");
    await waitFor(() => {
      expect(shown().getAttribute("src")).toBe("blob:tile-1");
    });
    expect(shown().alt).toBe("IMG_0042.heic");
    fireEvent.load(shown());
    expect(shown().classList.contains("opacity-0")).toBe(false);

    release();

    await waitFor(() => {
      expect(shown().getAttribute("src")).toBe("blob:tile-2");
    });
    expect(shown().alt).toBe("IMG_0042.jpg");
    expect(shown().classList.contains("opacity-0")).toBe(true);
    fireEvent.load(shown());
    expect(shown().classList.contains("opacity-0")).toBe(false);
  });

  it("gives the full name of a cut chip in its words, and shows it in a tooltip on hover of the chip and on keyboard focus of its remove button", async () => {
    const name = "order-summary-delivery-date-of-the-checkout-page.test.tsx";
    const { field, user } = await renderComposer();
    pasteFiles(field, [textFile(name)]);
    await waitFor(() => {
      expect(rowItems()).toEqual([`${name} Text · 6 bytes`]);
    });
    const chipName = within(list()).getByText(name);
    expect(chipName.classList.contains("truncate")).toBe(true);

    await user.hover(chipName);
    await waitFor(() => {
      expect(screen.getAllByText(name)).toHaveLength(2);
    }, PAST_HOVER_DELAY);
    await user.unhover(chipName);
    await waitFor(() => {
      expect(screen.getAllByText(name)).toHaveLength(1);
    }, PAST_HOVER_DELAY);

    stubFocusVisible(true);
    act(() => {
      removeButton(name).focus();
    });
    await waitFor(() => {
      expect(screen.getAllByText(name)).toHaveLength(2);
    });
  });

  it("names a file that is not ready, shows its spinner, and drops both when it is ready", async () => {
    const { field } = await renderComposer();
    const slow = waitingRead(textFile("notes.txt"), "whole");

    pasteFiles(field, [slow.file]);

    await waitFor(() => {
      expect(rowItems()).toEqual(["notes.txt Text · 6 bytes, preparing"]);
    });
    expect(screen.getByRole("button", { name: "Remove notes.txt", description: "preparing" })).toBeTruthy();
    const spinner = item("notes.txt").querySelector("svg.animate-spin");
    expect(spinner?.classList.contains("motion-reduce:animate-none")).toBe(true);

    slow.release();
    await waitFor(() => {
      expect(rowItems()).toEqual(["notes.txt Text · 6 bytes"]);
    });
    expect(screen.getByRole("button", { name: "Remove notes.txt", description: "" })).toBeTruthy();
    expect(item("notes.txt").querySelector("svg.animate-spin")).toBeNull();
  });

  it("covers an image that is not ready with a spinner under its remove button", async () => {
    const fake = fakeCodec();
    const release = fake.holdDecodes();
    const { field } = await renderComposer({ codec: fake.codec });

    pasteFiles(field, [fake.image("cart-page.png", PNG_BYTES, { width: 10, height: 10 })]);

    await waitFor(() => {
      expect(rowItems()).toEqual(["cart-page.png, preparing"]);
    });
    const cover = item("cart-page.png").querySelector("svg.animate-spin")!.parentElement!;
    expect(cover.getAttribute("aria-hidden")).toBe("true");
    expect(cover.compareDocumentPosition(removeButton("cart-page.png")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    release();
    await waitFor(() => {
      expect(rowItems()).toEqual(["cart-page.png"]);
    });
  });

  it("opens nothing on a click of a tile or a chip, and only the remove buttons take the focus in it", async () => {
    const fake = fakeCodec();
    const { field, user } = await renderComposer({ codec: fake.codec });
    pasteFiles(field, [fake.image("cart-page.png", PNG_BYTES, { width: 10, height: 10 }), textFile("notes.txt")]);
    await waitFor(() => {
      expect(rowItems()).toEqual(["cart-page.png", "notes.txt Text · 6 bytes"]);
    });

    await user.click(screen.getByRole("img", { name: "cart-page.png" }));
    await user.click(within(list()).getByText("notes.txt"));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(rowItems()).toEqual(["cart-page.png", "notes.txt Text · 6 bytes"]);
    const focusable = [...list().querySelectorAll("button, a, input, [tabindex]")];
    expect(focusable.map((element) => element.getAttribute("aria-label"))).toEqual(["Remove cart-page.png", "Remove notes.txt"]);
  });
});

describe("the focus when a file leaves the row", () => {
  it("goes to the next remove button, else the previous one, else the message field", async () => {
    const { field, user } = await threeFiles();

    act(() => {
      removeButton("b.txt").focus();
    });
    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(document.activeElement).toBe(removeButton("c.txt"));
    });

    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(document.activeElement).toBe(removeButton("a.txt"));
    });

    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(document.activeElement).toBe(field);
    });
    expect(attachmentList()).toBeNull();
  });

  it("goes to the next remove button when a file fails while it prepares", async () => {
    const fake = fakeCodec();
    const release = fake.holdDecodes();
    const { field } = await renderComposer({ codec: fake.codec });
    pasteFiles(field, [fileOf("broken.png", PNG_BYTES), textFile("notes.txt")]);
    await waitFor(() => {
      expect(rowItems()).toEqual(["broken.png, preparing", "notes.txt Text · 6 bytes"]);
    });

    act(() => {
      removeButton("broken.png").focus();
    });
    release();

    await waitFor(() => {
      expect(rowItems()).toEqual(["notes.txt Text · 6 bytes"]);
    });
    expect(document.activeElement).toBe(removeButton("notes.txt"));
  });

  it("goes to the message field when the files move to another place", async () => {
    const { field } = await threeFiles();

    act(() => {
      removeButton("b.txt").focus();
    });
    act(() => {
      useChatFilesStore.getState().moveHeld(HOST_PLACE, OTHER_PLACE);
    });

    await waitFor(() => {
      expect(attachmentList()).toBeNull();
    });
    expect(document.activeElement).toBe(field);
  });

  it("removes one file for a held Enter", async () => {
    const { user } = await threeFiles();

    act(() => {
      removeButton("a.txt").focus();
    });
    await user.keyboard("{Enter>4/}");

    await waitFor(() => {
      expect(rowItems()).toEqual(["b.txt Text · 6 bytes", "c.txt Text · 6 bytes"]);
    });
    expect(document.activeElement).toBe(removeButton("b.txt"));
  });
});

describe("the statuses", () => {
  it("says Attached with the name when the one file is ready", async () => {
    const { field } = await renderComposer();

    pasteFiles(field, [textFile("notes.txt")]);

    await waitFor(() => {
      expect(spoken()).toEqual(["Attached notes.txt"]);
    });
  });

  it("says Attached with the count once, when the last file that prepares is ready", async () => {
    const { field } = await renderComposer();
    const first = waitingRead(textFile("a.txt"), "whole");
    const second = waitingRead(textFile("b.txt"), "whole");
    pasteFiles(field, [first.file, second.file]);
    await waitFor(() => {
      expect(rowItems()).toEqual(["a.txt Text · 6 bytes, preparing", "b.txt Text · 6 bytes, preparing"]);
    });

    first.release();
    await waitFor(() => {
      expect(rowItems()).toEqual(["a.txt Text · 6 bytes", "b.txt Text · 6 bytes, preparing"]);
    });
    await settleWords();
    expect(spoken()).toEqual([]);

    second.release();
    await waitFor(() => {
      expect(spoken()).toEqual(["Attached 2 files"]);
    });
  });

  it("says nothing for a file that goes back into the composer", async () => {
    useChatFilesStore.getState().setHeld(HOST_PLACE, [textFile("notes.txt")]);
    await renderComposer();

    await waitFor(() => {
      expect(rowItems()).toEqual(["notes.txt Text · 6 bytes"]);
    });
    await settleWords();

    expect(spoken()).toEqual([]);
  });

  it("leaves out a file that the user removes before the status", async () => {
    const { field, user } = await renderComposer();
    const slow = waitingRead(textFile("b.txt"), "whole");
    pasteFiles(field, [textFile("a.txt"), slow.file]);
    await waitFor(() => {
      expect(rowItems()).toEqual(["a.txt Text · 6 bytes", "b.txt Text · 6 bytes, preparing"]);
    });

    await user.click(removeButton("a.txt"));
    slow.release();

    await waitFor(() => {
      expect(spoken()).toEqual(["Removed a.txt", "Attached b.txt"]);
    });
  });

  it("says Removed with the name after a press of a remove button, and nothing when the files leave for a send or a move", async () => {
    const { field, user } = await threeFiles();
    await settleWords();
    useNoticeStore.setState({ announced: [] });

    await user.click(removeButton("a.txt"));
    await waitFor(() => {
      expect(spoken()).toEqual(["Removed a.txt"]);
    });

    await user.click(screen.getByRole("button", { name: "Send message" }));
    await waitFor(() => {
      expect(attachmentList()).toBeNull();
    });
    pasteFiles(field, [textFile("c.txt")]);
    await waitFor(() => {
      expect(rowItems()).toEqual(["c.txt Text · 6 bytes"]);
    });
    act(() => {
      useChatFilesStore.getState().moveHeld(HOST_PLACE, OTHER_PLACE);
    });
    await waitFor(() => {
      expect(attachmentList()).toBeNull();
    });
    await settleWords();

    expect(spoken()).toEqual(["Removed a.txt", "Attached c.txt"]);
    expect(heldFiles(HOST_PLACE)).toEqual([]);
  });
});
