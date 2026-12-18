import { AssistantRuntimeProvider, useExternalStoreRuntime, type ThreadMessageLike } from "@assistant-ui/react";
import { Thread, type ThreadComponents } from "@kit/components/assistant-ui/elements/thread.aui";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ChatFile } from "@tasma/protocol";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { attachmentPresenceQuery } from "../../src/api/attachments";
import { SentFiles } from "../../src/components/sent-files";
import { chatThreadMessage, pendingUserMessage } from "../../src/lib/chat-messages";
import type { ChatUserMessage } from "../../src/lib/chat-fold";
import { CHAT_HEADING_MARK } from "../../src/lib/focus-in-view";
import { IMAGE_FILE, TEXT_FILE } from "../chat-fixtures";
import { itemWords } from "../composer-files";
import { descriptionOf, routerWrapper, stubThreadDom, testContext } from "../helpers";

const PLACE = { tag: "SAGA", task: "SAGA-3", chat: 2 };

const COMPONENTS: ThreadComponents = { UserMessageFiles: SentFiles };

const IMAGE_PATH = `/daemon/projects/SAGA/tasks/SAGA-3/chats/2/attachments/${IMAGE_FILE.id}/cart-page.png`;

const TEXT_PATH = `/daemon/projects/SAGA/tasks/SAGA-3/chats/2/attachments/${TEXT_FILE.id}/checkout.log`;

let requests: { path: string; method: string }[];

/** Answers a HEAD of a path in `present` with 200, any other HEAD with 404, and a GET with the text of the file. */
function stubDaemon(present: readonly string[]): void {
  vi.stubGlobal("fetch", (path: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    requests.push({ path, method });
    if (method === "HEAD") {
      return Promise.resolve(new Response(null, { status: present.includes(path) ? 200 : 404 }));
    }
    return Promise.resolve(new Response("Build failed.\n"));
  });
}

function userMessage(text: string, files: readonly ChatFile[]): ThreadMessageLike {
  const message: ChatUserMessage = { role: "user", id: "u1", seq: 1, at: "2026-09-01T10:00:00.000Z", text, files };
  return chatThreadMessage(message, "/work/saga", "claude", PLACE);
}

function renderThread(message: ThreadMessageLike) {
  const context = testContext();
  const messages = [message];

  function Host(): ReactNode {
    const runtime = useExternalStoreRuntime({
      messages,
      convertMessage: (one: ThreadMessageLike) => one,
      onNew: () => Promise.resolve(),
    });
    return (
      <AssistantRuntimeProvider runtime={runtime}>
        <Thread autoFocus={false} components={COMPONENTS} />
      </AssistantRuntimeProvider>
    );
  }

  const view = render(<Host />, { wrapper: routerWrapper(context) });
  return {
    ...view,
    queryClient: context.queryClient,
    user: userEvent.setup(),
    /** Replaces the whole thread in one commit, as a reset of the chat log does. */
    remount: () => {
      view.rerender(<Host key="remounted" />);
    },
  };
}

function list(): HTMLElement {
  return screen.getByRole("list");
}

function items(): string[] {
  return within(list()).getAllByRole("listitem").map(itemWords);
}

function tile(): HTMLElement {
  return list().querySelector("li > span")!;
}

function tileImage(): HTMLImageElement {
  return tile().querySelector("img")!;
}

function bubble(): HTMLElement {
  return document.querySelector(".aui-user-message-content")!;
}

beforeEach(() => {
  stubThreadDom();
  requests = [];
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the row", () => {
  it("shows one image as a tile of 96px, above the bubble of the text", async () => {
    stubDaemon([]);
    renderThread(userMessage("See it.", [IMAGE_FILE]));

    await screen.findByRole("list");
    expect(tile().classList.contains("size-24")).toBe(true);
    expect(list().classList.contains("row-start-1")).toBe(true);
    expect(list().classList.contains("justify-end")).toBe(true);
    expect(list().hasAttribute("aria-label")).toBe(false);
    expect(bubble().textContent).toBe("See it.");
  });

  it("shows an image and a text file as a tile of 56px and a chip with its kind and size", async () => {
    stubDaemon([]);
    renderThread(userMessage("See these.", [IMAGE_FILE, TEXT_FILE]));

    await screen.findByRole("list");
    expect(tile().classList.contains("size-14")).toBe(true);
    expect(items()[1]).toBe("checkout.log Text · 3 KB");
  });

  it("shows no bubble for a message with files and no text", async () => {
    stubDaemon([]);
    renderThread(userMessage("", [IMAGE_FILE]));

    await screen.findByRole("list");
    expect(bubble().childElementCount).toBe(0);
    expect(bubble().textContent).toBe("");
  });

  it("shows nothing for a message with no files", async () => {
    renderThread(userMessage("Go on.", []));

    await waitFor(() => {
      expect(bubble().textContent).toBe("Go on.");
    });
    expect(screen.queryByRole("list")).toBeNull();
  });
});

describe("a stored image", () => {
  it("shows from its route, and is a button only after it loads, named by its file and described by its kind and size", async () => {
    stubDaemon([]);
    renderThread(userMessage("See it.", [IMAGE_FILE]));
    await screen.findByRole("list");

    expect(tileImage().getAttribute("src")).toBe(IMAGE_PATH);
    expect(tileImage().alt).toBe("");
    expect(tileImage().getAttribute("loading")).toBeNull();
    expect(tileImage().classList.contains("opacity-0")).toBe(true);
    expect(screen.queryByRole("button", { name: "Open cart-page.png" })).toBeNull();

    const image = tileImage();
    fireEvent.load(image);

    const button = screen.getByRole("button", { name: "Open cart-page.png" });
    expect(descriptionOf(button)).toBe("Image · 420 KB");
    expect(tileImage()).toBe(image);
    expect(image.classList.contains("opacity-0")).toBe(false);
    expect(button.classList.contains("hover:bg-text/10")).toBe(true);
    expect(requests).toEqual([]);
  });

  it("becomes the chip of a missing image when it does not load", async () => {
    stubDaemon([]);
    renderThread(userMessage("See it.", [IMAGE_FILE]));
    await screen.findByRole("list");

    fireEvent.error(tileImage());

    expect(items()).toEqual(["cart-page.png Image · not available"]);
    expect(within(list()).queryByRole("button")).toBeNull();
  });

  it("opens the dialog on a press", async () => {
    stubDaemon([]);
    const { user } = renderThread(userMessage("See it.", [IMAGE_FILE]));
    await screen.findByRole("list");
    fireEvent.load(tileImage());

    await user.click(screen.getByRole("button", { name: "Open cart-page.png" }));

    expect(await screen.findByRole("dialog", { name: "cart-page.png" })).toBeTruthy();
  });

  it("gives the focus of its button to its missing chip, which takes it by script only", async () => {
    stubDaemon([]);
    renderThread(userMessage("See it.", [IMAGE_FILE]));
    await screen.findByRole("list");
    fireEvent.load(tileImage());
    act(() => {
      screen.getByRole("button", { name: "Open cart-page.png" }).focus();
    });

    fireEvent.error(tileImage());

    const chip = within(list()).getByText("cart-page.png").closest("div")!;
    await waitFor(() => {
      expect(document.activeElement).toBe(chip);
    });
    expect(chip.tabIndex).toBe(-1);
  });

  it("keeps its dialog open when the item becomes a missing chip, and gives the chip the focus at the close", async () => {
    stubDaemon([]);
    const { user } = renderThread(userMessage("See it.", [IMAGE_FILE]));
    await screen.findByRole("list");
    fireEvent.load(tileImage());
    await user.click(screen.getByRole("button", { name: "Open cart-page.png" }));
    const dialog = await screen.findByRole("dialog", { name: "cart-page.png" });

    fireEvent.error(tileImage());

    expect(items()).toEqual(["cart-page.png Image · not available"]);
    expect(dialog.isConnected).toBe(true);
    await user.click(within(dialog).getByRole("button", { name: "Close" }));
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(within(list()).getByText("cart-page.png").closest("div"));
    });
  });

  it("gives the focus to the chat heading when the thread leaves with its open dialog", async () => {
    stubDaemon([]);
    const heading = document.createElement("h2");
    heading.tabIndex = -1;
    heading.setAttribute(Object.keys(CHAT_HEADING_MARK)[0]!, "");
    document.body.append(heading);
    onTestFinished(() => {
      heading.remove();
    });
    const { user, remount } = renderThread(userMessage("See it.", [IMAGE_FILE]));
    await screen.findByRole("list");
    fireEvent.load(tileImage());
    await user.click(screen.getByRole("button", { name: "Open cart-page.png" }));
    const dialog = await screen.findByRole("dialog", { name: "cart-page.png" });
    await waitFor(() => {
      expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Close" }));
    });

    remount();

    expect(dialog.isConnected).toBe(false);
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
  });
});

describe("a stored text file", () => {
  it("is a chip with no button until the check answers, then a button named by its file and described by its kind and size", async () => {
    let answer!: (response: Response) => void;
    vi.stubGlobal("fetch", (path: string, init?: RequestInit) => {
      requests.push({ path, method: init?.method ?? "GET" });
      return new Promise<Response>((resolve) => {
        answer = resolve;
      });
    });
    renderThread(userMessage("See it.", [TEXT_FILE]));
    await screen.findByRole("list");

    expect(items()).toEqual(["checkout.log Text · 3 KB"]);
    expect(within(list()).queryByRole("button")).toBeNull();
    await waitFor(() => {
      expect(requests).toEqual([{ path: TEXT_PATH, method: "HEAD" }]);
    });

    answer(new Response(null, { status: 200 }));

    const button = await screen.findByRole("button", { name: "Open checkout.log" });
    expect(descriptionOf(button)).toBe("Text · 3 KB");
  });

  it("is the chip of a missing text file when the check answers 404", async () => {
    stubDaemon([]);
    renderThread(userMessage("See it.", [TEXT_FILE]));

    await waitFor(() => {
      expect(items()).toEqual(["checkout.log Text · not available"]);
    });
    expect(within(list()).queryByRole("button")).toBeNull();
  });

  it("opens the dialog on a press", async () => {
    stubDaemon([TEXT_PATH]);
    const { user } = renderThread(userMessage("See it.", [TEXT_FILE]));

    await user.click(await screen.findByRole("button", { name: "Open checkout.log" }));

    expect(await screen.findByRole("dialog", { name: "checkout.log" })).toBeTruthy();
  });

  it("moves the focus from its button to its missing chip and back when the answer of the check changes", async () => {
    stubDaemon([TEXT_PATH]);
    const { queryClient } = renderThread(userMessage("See it.", [TEXT_FILE]));
    const button = await screen.findByRole("button", { name: "Open checkout.log" });
    act(() => {
      button.focus();
    });
    const { queryKey } = attachmentPresenceQuery(TEXT_PATH);

    act(() => {
      queryClient.setQueryData(queryKey, false);
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(within(list()).getByText("checkout.log").closest("div"));
    });

    act(() => {
      queryClient.setQueryData(queryKey, true);
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Open checkout.log" }));
    });
  });
});

describe("a file that no route can name", () => {
  it("is a missing chip, with no request", async () => {
    stubDaemon([]);
    renderThread(userMessage("See them.", [{ ...TEXT_FILE, name: ".." }, { ...IMAGE_FILE, name: "." }]));
    await screen.findByRole("list");

    expect(items()).toEqual([".. Text · not available", ". Image · not available"]);
    expect(list().querySelector("img")).toBeNull();
    expect(requests).toEqual([]);
  });
});

describe("a file that is not stored yet", () => {
  it("shows an image from an object URL and a text file as a chip, with no button and no request, and revokes the URL", async () => {
    stubDaemon([]);
    const revoked: string[] = [];
    vi.stubGlobal("URL", Object.assign(class extends URL {}, {
      createObjectURL: () => "blob:first",
      revokeObjectURL: (url: string) => {
        revoked.push(url);
      },
    }));
    const image = new File(["png"], "cart-page.png", { type: "image/png" });
    const text = new File(["Build failed."], "checkout.log", { type: "text/plain" });
    const { unmount } = renderThread(pendingUserMessage("first", "See these.", [image, text]));
    await screen.findByRole("list");

    expect(tileImage().getAttribute("src")).toBe("blob:first");
    expect(tileImage().alt).toBe("cart-page.png");
    expect(tile().classList.contains("size-14")).toBe(true);
    expect(items()).toEqual(["cart-page.png", "checkout.log Text · 13 bytes"]);
    fireEvent.load(tileImage());
    expect(within(list()).queryByRole("button")).toBeNull();
    expect(requests).toEqual([]);

    unmount();
    expect(revoked).toEqual(["blob:first"]);
  });
});
