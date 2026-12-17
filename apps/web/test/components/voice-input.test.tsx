import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type AppendMessage,
  type QueueItemState,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { Thread, type ComposerPopoverProps, type ThreadComponents } from "@kit/components/assistant-ui/elements/thread.aui";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLayoutEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ComposerBelow } from "../../src/components/composer-below";
import { SlashCommandMenu } from "../../src/components/slash-command-menu";
import { VoiceActions } from "../../src/components/voice-input";
import type { ChatCommand } from "../../src/lib/chat-fold";
import { messageText } from "../../src/lib/chat-messages";
import { useComposerVoice } from "../../src/lib/use-composer-voice";
import { NEW_CHAT_DRAFT } from "../../src/store/chat-drafts";
import { useChatFilesStore } from "../../src/store/chat-files";
import { useNoticeStore } from "../../src/store/notices";
import { useVoiceStore } from "../../src/store/voice-input";
import { pasteFiles, textFile, rowItems, waitingRead } from "../composer-files";
import { onFirstShow, renderComposer } from "../composer-host";
import { stubThreadDom } from "../helpers";
import { FakeRecognition, installSpeech, removeSpeech } from "../voice-fixtures";

const COMPONENTS: ThreadComponents = { ComposerActionEnd: VoiceActions, ComposerBelow };

const COMMANDS: readonly ChatCommand[] = [{ name: "review", description: "Review the changes of the current branch" }];

function CommandMenu(props: ComposerPopoverProps): ReactNode {
  return <SlashCommandMenu {...props} agent="claude" commands={COMMANDS} running={false} />;
}

const WITH_MENU: ThreadComponents = { ...COMPONENTS, ComposerPopover: CommandMenu };

type ComposerOptions = { canSend?: boolean; components?: ThreadComponents };

const NO_MESSAGES: readonly ThreadMessageLike[] = [];

const NO_ITEMS: readonly QueueItemState[] = [];

const MICROPHONE_FAILURE
  = "Tasma has no access to the microphone. Allow it in System Settings, in Privacy & Security.";

// Above the 600 ms open delay of a hover.
const PAST_HOVER_DELAY = { timeout: 1500 };

type Sent = { text: string; steer: boolean };

let sent: Sent[] = [];

function Composer({ canSend = true, components = COMPONENTS }: ComposerOptions): ReactNode {
  const voice = useComposerVoice(NEW_CHAT_DRAFT);
  const runtime = useExternalStoreRuntime({
    messages: NO_MESSAGES,
    convertMessage: (message: ThreadMessageLike) => message,
    isSendDisabled: !canSend,
    queue: {
      items: NO_ITEMS,
      steerItems: NO_ITEMS,
      enqueue: (message: AppendMessage) => {
        sent.push({ text: messageText(message), steer: false });
      },
      steer: (message: AppendMessage) => {
        sent.push({ text: messageText(message), steer: true });
      },
      move: () => undefined,
      edit: () => undefined,
      remove: () => undefined,
    },
    onNew: async () => undefined,
    extras: { voice },
  });

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <Thread components={components} />
    </AssistantRuntimeProvider>
  );
}

function field(): HTMLTextAreaElement {
  return screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message input" });
}

function voiceButton(): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name: "Voice input" });
}

function sendButton(): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
}

function liveRegion(): HTMLElement {
  return screen.getAllByRole("status").find((element) => element.tagName === "P")!;
}

function engine(): FakeRecognition {
  return FakeRecognition.last();
}

async function open(options: ComposerOptions = {}) {
  const view = render(<Composer {...options} />);
  await screen.findByRole("textbox", { name: "Message input" });
  return { view, user: userEvent.setup() };
}

/** Presses the voice button and lets the microphone start. */
function record(): void {
  fireEvent.click(voiceButton());
  act(() => {
    engine().audioStart();
  });
}

beforeEach(() => {
  stubThreadDom();
  installSpeech();
  sent = [];
});

afterEach(() => {
  cleanup();
  removeSpeech();
  vi.unstubAllGlobals();
});

describe("the voice button", () => {
  it("does not show without the speech API", async () => {
    removeSpeech();
    await open();

    expect(screen.queryByRole("button", { name: "Voice input" })).toBeNull();
  });

  it("stands before Send, with the name Voice input and the tooltip Voice input", async () => {
    const { user } = await open();
    const buttons = screen.getAllByRole("button").map((button) => button.getAttribute("aria-label"));

    expect(buttons.indexOf("Voice input")).toBe(buttons.indexOf("Send message") - 1);
    expect(voiceButton().getAttribute("aria-pressed")).toBe("false");

    await user.hover(voiceButton());

    expect(await screen.findByText("Voice input", undefined, PAST_HOVER_DELAY)).toBeTruthy();
  });

  it("is pressed while it starts and while it records, and does not move the focus", async () => {
    await open();
    const focused = document.activeElement;

    fireEvent.click(voiceButton());

    expect(voiceButton().getAttribute("aria-pressed")).toBe("true");
    expect(document.activeElement).toBe(focused);

    act(() => {
      engine().audioStart();
    });

    expect(voiceButton().getAttribute("aria-pressed")).toBe("true");

    fireEvent.click(voiceButton());

    expect(voiceButton().getAttribute("aria-pressed")).toBe("false");
    expect(engine().stopped).toBe(true);
  });

  it("cancels a start on a second press", async () => {
    await open();

    fireEvent.click(voiceButton());
    fireEvent.click(voiceButton());

    expect(engine().aborted).toBe(true);
    expect(voiceButton().getAttribute("aria-pressed")).toBe("false");
  });

  it("says Listening in the live region and hides the visible time from a screen reader", async () => {
    await open();

    fireEvent.click(voiceButton());

    expect(liveRegion().textContent).toBe("");

    act(() => {
      engine().audioStart();
    });

    expect(liveRegion().textContent).toBe("Listening");
    expect(screen.getByText(/^Listening \d:\d\d$/).closest("[aria-hidden='true']")).not.toBeNull();
  });

  it("counts the time of the recording", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      await open();
      record();

      expect(screen.getByText("Listening 0:00")).toBeTruthy();

      act(() => {
        vi.advanceTimersByTime(7000);
      });

      expect(screen.getByText("Listening 0:07")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("asks for speech in an empty field while it records", async () => {
    await open();

    expect(field().placeholder).toBe("Send a message...");

    record();

    expect(field().placeholder).toBe("Speak now...");
  });

  it("puts the words in the field at the cursor, and the cursor after them", async () => {
    const { user } = await open();
    await user.type(field(), "Check the page");
    field().setSelectionRange(5, 5);
    record();

    act(() => {
      engine().results([{ text: "now", final: false }]);
    });

    expect(field().value).toBe("Check now the page");
    expect(field().selectionStart).toBe(9);

    act(() => {
      engine().results([{ text: "now and", final: true }]);
    });

    expect(field().value).toBe("Check now and the page");
    expect(field().selectionStart).toBe(13);
  });

  it("shows the words in the field before the engine event ends, so that a key pressed next keeps them", async () => {
    const { user } = await open();
    await user.type(field(), "Check");
    record();
    let shown: [string, number] | undefined;

    act(() => {
      engine().results([{ text: "now", final: false }]);
      shown = [field().value, field().selectionStart];
    });

    expect(shown).toEqual(["Check now", 9]);
  });

  it("aborts the recording when the composer leaves the screen", async () => {
    const { view } = await open();
    record();

    view.unmount();

    expect(engine().aborted).toBe(true);
    expect(useVoiceStore.getState().placeKey).toBeNull();
  });

  it("aborts the recording in the commit in which the composer leaves the screen", async () => {
    const { view } = await open();
    record();
    let abortedInCommit: boolean | undefined;
    function Next(): ReactNode {
      useLayoutEffect(() => {
        abortedInCommit = engine().aborted;
      }, []);
      return null;
    }

    view.rerender(<Next />);

    expect(abortedInCommit).toBe(true);
  });
});

describe("Escape", () => {
  it("stops a recording in the field and on the button, and reaches no other handler", async () => {
    await open();
    const other = vi.fn();
    document.addEventListener("keydown", other);
    try {
      record();
      fireEvent.keyDown(field(), { key: "Escape" });

      expect(engine().stopped).toBe(true);
      expect(liveRegion().textContent).toBe("Voice input stopped");

      act(() => {
        engine().end();
      });
      record();
      fireEvent.keyDown(voiceButton(), { key: "Escape" });

      expect(engine().stopped).toBe(true);
      expect(other).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener("keydown", other);
    }
  });

  it("does not stop a recording when a handler took it first, or when it ends a composition", async () => {
    await open();
    record();
    const takeFirst = (event: Event) => {
      event.preventDefault();
    };
    document.addEventListener("keydown", takeFirst, { capture: true });
    fireEvent.keyDown(field(), { key: "Escape" });
    fireEvent.keyDown(voiceButton(), { key: "Escape" });
    document.removeEventListener("keydown", takeFirst, { capture: true });

    fireEvent.keyDown(field(), { key: "Escape", isComposing: true });
    fireEvent.keyDown(voiceButton(), { key: "Escape", isComposing: true });

    expect(engine().stopped).toBe(false);
  });

  it("closes an open / menu first, and stops the recording at the second press", async () => {
    const { user } = await open({ components: WITH_MENU });
    record();
    await user.type(field(), "/");
    expect(screen.getByRole("listbox", { name: "Commands" })).toBeTruthy();

    fireEvent.keyDown(field(), { key: "Escape" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(engine().stopped).toBe(false);

    fireEvent.keyDown(field(), { key: "Escape" });
    expect(engine().stopped).toBe(true);
    expect(field().value).toBe("/");
  });

  it("goes on to other handlers at rest", async () => {
    await open();
    const other = vi.fn();
    document.addEventListener("keydown", other);
    try {
      fireEvent.keyDown(field(), { key: "Escape" });
      fireEvent.keyDown(voiceButton(), { key: "Escape" });
      fireEvent.keyDown(field(), { key: "a" });

      expect(other).toHaveBeenCalledTimes(3);
    } finally {
      document.removeEventListener("keydown", other);
    }
  });
});

describe("Send during a recording", () => {
  it("waits for the last words with a busy Send that stays enabled, and then sends them", async () => {
    const { user } = await open();
    await user.type(field(), "Check the page.");
    record();
    act(() => {
      engine().results([{ text: "And the", final: false }]);
    });

    fireEvent.click(sendButton());

    expect(sendButton().getAttribute("aria-busy")).toBe("true");
    expect(sendButton().hasAttribute("disabled")).toBe(false);
    expect(liveRegion().textContent).toBe("Voice input stopped");
    expect(sent).toEqual([]);

    fireEvent.click(sendButton());
    act(() => {
      engine().results([{ text: "And the totals", final: true }]);
      engine().end();
    });

    await waitFor(() => {
      expect(sent).toEqual([{ text: "Check the page. And the totals", steer: false }]);
    });
    expect(sendButton().hasAttribute("aria-busy")).toBe(false);
  });

  it("takes Enter in the field the same way", async () => {
    const { user } = await open();
    await user.type(field(), "Check the page.");
    record();

    await user.keyboard("{Enter}");

    expect(sendButton().getAttribute("aria-busy")).toBe("true");
    expect(sent).toEqual([]);

    act(() => {
      engine().end();
    });

    await waitFor(() => {
      expect(sent).toEqual([{ text: "Check the page.", steer: false }]);
    });
  });

  it("takes the steer key the same way, and steers", async () => {
    const { user } = await open();
    await user.type(field(), "Check the page.");
    record();

    await user.keyboard("{Meta>}{Shift>}{Enter}{/Shift}{/Meta}");

    expect(sent).toEqual([]);

    act(() => {
      engine().end();
    });

    await waitFor(() => {
      expect(sent).toEqual([{ text: "Check the page.", steer: true }]);
    });
  });

  it("sends at once at rest", async () => {
    const { user } = await open();
    await user.type(field(), "Check the page.");

    await user.keyboard("{Meta>}{Shift>}{Enter}{/Shift}{/Meta}");
    await user.type(field(), "Then stop.");
    fireEvent.click(sendButton());

    await waitFor(() => {
      expect(sent).toEqual([{ text: "Check the page.", steer: true }, { text: "Then stop.", steer: false }]);
    });
  });

  it("sends nothing after the last words while a file is not ready, and says Waiting for attachments", async () => {
    useChatFilesStore.setState({ held: new Map(), returned: new Map(), restored: new Map(), refusals: new Map() });
    const host = await renderComposer();
    const slow = waitingRead(textFile("notes.txt"), "whole");
    await host.user.type(host.field, "Check the page.");
    pasteFiles(host.field, [slow.file]);
    await waitFor(() => {
      expect(rowItems()).toEqual(["notes.txt Text · 6 bytes, preparing"]);
    });
    record();

    fireEvent.click(sendButton());
    expect(host.sent).toEqual([]);
    act(() => {
      engine().results([{ text: "And the totals", final: true }]);
      engine().end();
    });

    await waitFor(() => {
      expect(useNoticeStore.getState().announced.map(({ words }) => words)).toEqual(["Waiting for attachments"]);
    });
    expect(host.sent).toEqual([]);
    expect(field().value).toBe("Check the page. And the totals");
  });

  it("sends nothing when the last words come in the same task as the first file that shows, and says Waiting for attachments", async () => {
    useChatFilesStore.setState({ held: new Map(), returned: new Map(), restored: new Map(), refusals: new Map() });
    const host = await renderComposer();
    const slow = waitingRead(textFile("notes.txt"), "whole");
    await host.user.type(host.field, "Check the page.");
    record();
    fireEvent.click(sendButton());

    const shown = onFirstShow(host.runtime, () => {
      act(() => {
        engine().end();
      });
    });
    pasteFiles(host.field, [slow.file]);
    await shown;

    await waitFor(() => {
      expect(useNoticeStore.getState().announced.map(({ words }) => words)).toEqual(["Waiting for attachments"]);
    });
    expect(field().value).toBe("Check the page.");
    slow.release();
    await waitFor(() => {
      expect(rowItems()).toEqual(["notes.txt Text · 6 bytes"]);
    });
    expect(host.sent).toEqual([]);
  });

  it("leaves the recording on when the composer cannot send", async () => {
    const { user } = await open({ canSend: false });
    await user.type(field(), "Check the page.");
    record();

    await user.keyboard("{Enter}");
    await user.keyboard("{Meta>}{Shift>}{Enter}{/Shift}{/Meta}");

    expect(engine().stopped).toBe(false);
    expect(voiceButton().getAttribute("aria-pressed")).toBe("true");
  });
});

describe("a failure", () => {
  it("shows the reason as an alert under the card, and the button names it", async () => {
    await open();
    fireEvent.click(voiceButton());

    act(() => {
      engine().error("not-allowed");
    });

    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain(MICROPHONE_FAILURE);
    expect(voiceButton().getAttribute("aria-pressed")).toBe("false");
    expect(document.getElementById(voiceButton().getAttribute("aria-describedby")!)?.textContent).toBe(MICROPHONE_FAILURE);
    expect(liveRegion().textContent).toBe("");
  });

  it("mounts the alert again at a repeated failure", async () => {
    await open();
    fireEvent.click(voiceButton());
    act(() => {
      engine().error("not-allowed");
    });
    const first = screen.getByRole("alert");

    fireEvent.click(voiceButton());
    act(() => {
      engine().error("not-allowed");
    });

    expect(screen.getByRole("alert")).not.toBe(first);
  });

  it("goes away on Dismiss and on the next start that works, and the button names nothing", async () => {
    const { user } = await open();
    fireEvent.click(voiceButton());
    act(() => {
      engine().error("not-allowed");
    });

    await user.click(screen.getByRole("button", { name: "Dismiss" }));

    expect(screen.queryByRole("alert")).toBeNull();
    expect(voiceButton().hasAttribute("aria-describedby")).toBe(false);

    fireEvent.click(voiceButton());
    act(() => {
      engine().error("not-allowed");
    });
    record();

    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("moves the focus to the message field when the line goes away under a focused Dismiss", async () => {
    await open();
    fireEvent.click(voiceButton());
    act(() => {
      engine().error("not-allowed");
    });
    const dismiss = screen.getByRole("button", { name: "Dismiss" });
    dismiss.focus();

    fireEvent.click(voiceButton());
    act(() => {
      engine().error("not-allowed");
    });

    expect(document.activeElement).toBe(field());

    screen.getByRole("button", { name: "Dismiss" }).focus();
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    fireEvent.click(document.activeElement!);

    expect(screen.queryByRole("alert")).toBeNull();
    expect(document.activeElement).toBe(field());
  });
});
