import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ChatFile } from "@tasma/protocol";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AttachmentDialog, type OpenedFile } from "../../src/components/attachment-dialog";
import { CHAT_HEADING_MARK, CHAT_TAB_HEADING_MARK, MISSING_FILE_MARK } from "../../src/lib/focus-in-view";
import { useNoticeStore } from "../../src/store/notices";
import { useUiStore } from "../../src/store/ui";
import { IMAGE_FILE, TEXT_FILE } from "../chat-fixtures";
import { routerWrapper, stubHitTest, testContext } from "../helpers";
import { frame } from "../setup/notice-store";

function opened({ id, name, kind, size }: ChatFile): OpenedFile {
  return { name, kind, size, source: { path: `/daemon/projects/SAGA/tasks/SAGA-3/chats/2/attachments/${id}/${name}` } };
}

const TEXT = opened(TEXT_FILE);

const IMAGE = opened(IMAGE_FILE);

/** The page around the dialog: the chat heading, the opener, and the item of the file. */
function page() {
  const heading = document.createElement("h2");
  heading.tabIndex = -1;
  heading.setAttribute(Object.keys(CHAT_HEADING_MARK)[0]!, "");
  const opener = document.createElement("button");
  opener.textContent = "Open checkout.log";
  const item = document.createElement("li");
  item.append(opener);
  document.body.append(heading, item);
  return { heading, opener, item };
}

function missingChip(): HTMLElement {
  const chip = document.createElement("div");
  chip.tabIndex = -1;
  chip.setAttribute(Object.keys(MISSING_FILE_MARK)[0]!, "");
  return chip;
}

/** Answers each read of a stored file with `answer`, or holds it while `answer` is undefined. */
function stubRead(answer?: () => Response) {
  vi.stubGlobal("fetch", () => (answer === undefined ? new Promise<Response>(() => undefined) : Promise.resolve(answer())));
}

function mount(file: OpenedFile) {
  const { heading, opener, item } = page();
  const onClose = vi.fn();
  opener.focus();
  const view = render(<AttachmentDialog file={file} opener={opener} item={item} onClose={onClose} />, {
    wrapper: routerWrapper(testContext()),
  });
  return { ...view, heading, opener, item, onClose };
}

function dialog(): HTMLElement {
  return screen.getByRole("dialog");
}

function closeButton(): HTMLElement {
  return within(dialog()).getByRole("button", { name: "Close" });
}

function spoken(): string[] {
  return useNoticeStore.getState().announced.map(({ words }) => words);
}

function region(name = "checkout.log"): HTMLElement {
  return within(dialog()).getByRole("region", { name: `Content of ${name}` });
}

beforeEach(() => {
  useUiStore.setState({ modalDialogs: 0 });
  stubHitTest(() => null);
});

afterEach(() => {
  cleanup();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the dialog", () => {
  it("is named by the full name, described by the kind and the size, and puts the focus on Close", async () => {
    stubRead(() => new Response("Build failed.\n"));
    mount(TEXT);

    expect(dialog().getAttribute("aria-labelledby")).not.toBeNull();
    expect(screen.getByRole("dialog", { name: "checkout.log" })).toBe(dialog());
    expect(document.getElementById(dialog().getAttribute("aria-describedby")!)!.textContent).toBe("Text · 3 KB");
    await waitFor(() => {
      expect(document.activeElement).toBe(closeButton());
    });
  });

  it("describes an image by its kind and size", () => {
    mount(IMAGE);

    expect(document.getElementById(dialog().getAttribute("aria-describedby")!)!.textContent).toBe("Image · 420 KB");
  });

  it.each([
    ["Escape", () => userEvent.keyboard("{Escape}")],
    ["Close", () => userEvent.click(closeButton())],
    ["a press outside the panel", () => userEvent.click(dialog().parentElement!)],
  ])("closes on %s", async (_case, press) => {
    stubRead(() => new Response("Build failed.\n"));
    const { onClose } = mount(TEXT);
    await waitFor(() => {
      expect(document.activeElement).toBe(closeButton());
    });

    await press();

    expect(onClose).toHaveBeenCalledOnce();
  });

  it("closes one time for a held Escape", () => {
    stubRead(() => new Response("Build failed.\n"));
    const { onClose } = mount(TEXT);

    fireEvent.keyDown(dialog(), { key: "Escape" });
    fireEvent.keyDown(dialog(), { key: "Escape", repeat: true });

    expect(onClose).toHaveBeenCalledOnce();
  });

  it("counts as a modal dialog while it is open", () => {
    stubRead(() => new Response("Build failed.\n"));
    const { unmount } = mount(TEXT);

    expect(useUiStore.getState().modalDialogs).toBe(1);
    unmount();
    expect(useUiStore.getState().modalDialogs).toBe(0);
  });
});

describe("the focus after the close", () => {
  it("goes back to the opener", async () => {
    stubRead(() => new Response("Build failed.\n"));
    const { opener, unmount } = mount(TEXT);
    await waitFor(() => {
      expect(document.activeElement).toBe(closeButton());
    });

    unmount();

    await waitFor(() => {
      expect(document.activeElement).toBe(opener);
    });
  });

  it("goes to the missing chip of the item when the opener left", async () => {
    stubRead(() => new Response("Build failed.\n"));
    const { opener, item, unmount } = mount(TEXT);
    await waitFor(() => {
      expect(document.activeElement).toBe(closeButton());
    });
    const chip = missingChip();
    opener.replaceWith(chip);

    unmount();

    await waitFor(() => {
      expect(document.activeElement).toBe(chip);
    });
    expect(item.contains(chip)).toBe(true);
  });

  it.each([
    ["the heading of its chat in the side panel when the file left", true],
    ["the heading of the main chat when that chat left too", false],
  ])("goes to %s", async (_name, chatStays) => {
    stubRead(() => new Response("Build failed.\n"));
    const { heading, opener, item } = page();
    const tabPanel = document.createElement("div");
    tabPanel.setAttribute("role", "tabpanel");
    const tabHeading = document.createElement("h2");
    tabHeading.tabIndex = -1;
    tabHeading.setAttribute(Object.keys(CHAT_TAB_HEADING_MARK)[0]!, "");
    tabPanel.append(tabHeading, item);
    document.body.append(tabPanel);
    const { unmount } = render(<AttachmentDialog file={TEXT} opener={opener} item={item} onClose={vi.fn()} />, {
      wrapper: routerWrapper(testContext()),
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(closeButton());
    });
    (chatStays ? item : tabPanel).remove();

    unmount();

    await waitFor(() => {
      expect(document.activeElement).toBe(chatStays ? tabHeading : heading);
    });
  });
});

describe("an image", () => {
  it("shows from its route with the name as its text alternative", () => {
    mount(IMAGE);

    const image = within(dialog()).getByRole("img", { name: "cart-page.png" });
    expect(image.getAttribute("src")).toBe(IMAGE.source.path);
    expect(image.classList.contains("object-contain")).toBe(true);
  });

  it("shows and announces that it is not available when it does not load", async () => {
    mount(IMAGE);

    fireEvent.error(within(dialog()).getByRole("img", { name: "cart-page.png" }));

    expect(within(dialog()).getByText("cart-page.png is not available.")).toBeTruthy();
    expect(within(dialog()).queryByRole("img")).toBeNull();
    await frame();
    expect(spoken()).toContain("cart-page.png is not available.");
  });
});

describe("a text file", () => {
  it("shows its content in a region that takes the focus after Close", async () => {
    stubRead(() => new Response("Build failed.\n"));
    mount(TEXT);
    await waitFor(() => {
      expect(document.activeElement).toBe(closeButton());
    });

    await userEvent.tab();

    expect(document.activeElement).toBe(region());
    expect(region().tabIndex).toBe(0);
  });

  it("is busy and holds the hidden word Loading while the content loads", () => {
    stubRead();
    mount(TEXT);

    expect(region().getAttribute("aria-busy")).toBe("true");
    expect(within(region()).getByText("Loading").classList.contains("sr-only")).toBe(true);
  });

  it("shows the lines in blocks of 500 with their numbers, which a screen reader does not read", async () => {
    const lines = Array.from({ length: 1_201 }, (_line, index) => `line ${String(index + 1)}`);
    stubRead(() => new Response(`${lines.join("\n")}\n`));
    mount(TEXT);

    await waitFor(() => {
      expect(region().getAttribute("aria-busy")).toBeNull();
    });
    const numbers = [...region().querySelectorAll("pre[aria-hidden='true']")].map(({ textContent }) => textContent.split("\n"));
    const texts = [...region().querySelectorAll("pre:not([aria-hidden])")].map(({ textContent }) => textContent.split("\n"));

    expect(numbers.map((block) => [block[0], block.at(-1), block.length])).toEqual([
      ["1", "500", 500],
      ["501", "1000", 500],
      ["1001", "1201", 201],
    ]);
    expect(texts.flat()).toEqual(lines);
  });

  it("shows an empty file as one empty line", async () => {
    stubRead(() => new Response(""));
    mount(TEXT);

    await waitFor(() => {
      expect(region().getAttribute("aria-busy")).toBeNull();
    });
    expect(region().querySelector("pre[aria-hidden='true']")!.textContent).toBe("1");
  });

  it("gives the content the width of its longest line, with a tab as 8 columns", async () => {
    stubRead(() => new Response("ab\tc\nabc"));
    mount(TEXT);

    await waitFor(() => {
      expect(region().getAttribute("aria-busy")).toBeNull();
    });
    expect(region().querySelector<HTMLElement>("pre:not([aria-hidden])")!.style.minWidth).toBe("9ch");
    expect(region().querySelector<HTMLElement>("pre[aria-hidden='true']")!.style.width).toBe("1ch");
  });

  it("shows and announces that it is not available when the read is refused", async () => {
    stubRead(() => new Response(null, { status: 404 }));
    mount(TEXT);

    expect(await within(region()).findByText("checkout.log is not available.")).toBeTruthy();
    expect(region().getAttribute("aria-busy")).toBeNull();
    await frame();
    expect(spoken()).toContain("checkout.log is not available.");
  });
});
