import { act, cleanup, fireEvent, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatMessage } from "../../src/lib/chat-fold";
import { chatItemMark, toolGroupMark, type ChatItemPlace } from "../../src/lib/chat-place";
import { chatOpenMessageId, chatUserSeq, useChatScroll } from "../../src/lib/use-chat-scroll";
import { atSeq } from "../chat-fixtures";
import { stubFocusVisible, stubResizeObservers } from "../helpers";

function userAt(seq: number): ChatMessage {
  return { role: "user", id: `u${seq}`, seq, at: atSeq(seq), text: "Rename the parser." };
}

function agentAt(seq: number): ChatMessage {
  return { role: "assistant", id: `a${seq}`, seq, at: atSeq(seq), lastAt: atSeq(seq), parts: [], open: false, running: false };
}

describe("chatOpenMessageId", () => {
  const MESSAGES = [userAt(1), agentAt(2), userAt(5), agentAt(6)];

  it("opens a busy chat at its end, also with messages after seen", () => {
    expect(chatOpenMessageId(MESSAGES, 2, true)).toBeUndefined();
  });

  it("opens a chat with no seen at its end", () => {
    expect(chatOpenMessageId(MESSAGES, undefined, false)).toBeUndefined();
  });

  it("opens a chat with no messages at its end", () => {
    expect(chatOpenMessageId([], 2, false)).toBeUndefined();
  });

  it("opens a chat seen to its last message at its end", () => {
    expect(chatOpenMessageId(MESSAGES, 6, false)).toBeUndefined();
  });

  it("opens a chat seen past the seq of its last message at its end", () => {
    expect(chatOpenMessageId(MESSAGES, 9, false)).toBeUndefined();
  });

  it("opens at the first agent message after seen", () => {
    expect(chatOpenMessageId(MESSAGES, 5, false)).toBe("a6");
  });

  it("opens at the first user message after seen", () => {
    expect(chatOpenMessageId(MESSAGES, 2, false)).toBe("u5");
  });

  it("opens at the first message when seen is below all of them", () => {
    expect(chatOpenMessageId(MESSAGES, 0, false)).toBe("u1");
  });
});

describe("chatUserSeq", () => {
  it("gives the seq of the newest message of the user, also with agent messages after it", () => {
    expect(chatUserSeq([userAt(1), agentAt(2), userAt(5), agentAt(6)])).toBe(5);
  });

  it.each<[string, readonly ChatMessage[]]>([
    ["no messages", []],
    ["only agent messages", [agentAt(2)]],
  ])("gives 0 with %s", (_case, messages) => {
    expect(chatUserSeq(messages)).toBe(0);
  });
});

describe("useChatScroll", () => {
  type Box = { clientHeight: number; scrollHeight: number; scrollTop: number };

  type Input = Parameters<typeof useChatScroll>[0];

  const OPEN_TOP = 700;

  let focused: boolean;
  let box: Box;
  let viewport: HTMLElement;
  /** The footer of the thread, with the composer input. */
  let footer: HTMLElement;
  let resize: ReturnType<typeof stubResizeObservers>;
  let scrollTo: ReturnType<typeof vi.fn<(options: ScrollToOptions) => void>>;
  const scrollToBottom = vi.fn<(config: { behavior: ScrollBehavior }) => void>();
  const onFollow = vi.fn<(follow: boolean) => void>();

  /** A message of the viewport, with a control, at `top` in the content of the viewport. */
  function addMessage(
    id: string,
    top = OPEN_TOP,
    control: HTMLElement = document.createElement("button"),
  ): { message: HTMLElement; control: HTMLElement } {
    const message = document.createElement("div");
    message.dataset.messageId = id;
    message.append(control);
    Object.defineProperties(message, {
      offsetTop: { value: top },
      offsetParent: { configurable: true, value: viewport },
    });
    viewport.append(message);
    return { message, control };
  }

  /** A control of the composer: inside the viewport, outside each message. */
  function addComposerControl(): HTMLButtonElement {
    const control = document.createElement("button");
    viewport.append(control);
    return control;
  }

  function mount(input: Partial<Input> = {}) {
    const initialProps: Input = {
      viewport,
      place: undefined,
      openId: undefined,
      lastId: "a2",
      messages: [{ id: "u1" }, { id: "a2" }],
      userSeq: 1,
      ownTurn: false,
      atEnd: true,
      scrollToBottom,
      onFollow,
      ...input,
    };
    const hook = renderHook((props: Input) => useChatScroll(props), { initialProps });

    return {
      ...hook,
      rerender: (next: Partial<Input>) => {
        hook.rerender({ ...initialProps, ...next });
      },
    };
  }

  function fire(type: "scroll" | "focusin" | "focusout"): void {
    act(() => {
      viewport.dispatchEvent(new Event(type));
    });
  }

  function focus(control: HTMLElement): void {
    act(() => {
      control.focus();
    });
  }

  function runTimers(): void {
    act(() => {
      vi.runOnlyPendingTimers();
    });
  }

  /** `stubFocusVisible` wraps the `matches` that it finds, so a second stub starts from the real one. */
  function changeFocusVisible(visible: boolean): void {
    vi.restoreAllMocks();
    vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
    stubFocusVisible(visible);
  }

  beforeEach(() => {
    vi.useFakeTimers();
    resize = stubResizeObservers();
    focused = true;
    vi.spyOn(document, "hasFocus").mockImplementation(() => focused);
    box = { clientHeight: 600, scrollHeight: 2000, scrollTop: 0 };
    viewport = document.createElement("div");
    scrollTo = vi.fn<(options: ScrollToOptions) => void>((options) => {
      box.scrollTop = options.top ?? box.scrollTop;
    });
    Object.defineProperties(viewport, {
      clientHeight: { get: () => box.clientHeight },
      scrollHeight: { get: () => box.scrollHeight },
      scrollTop: { get: () => box.scrollTop },
      scrollTo: { value: scrollTo },
    });
    footer = document.createElement("div");
    const card = document.createElement("div");
    const input = document.createElement("textarea");
    input.setAttribute("aria-label", "Message input");
    card.append(input);
    footer.append(card);
    viewport.append(footer);
    document.body.append(viewport);
    scrollToBottom.mockClear();
    onFollow.mockClear();
  });

  afterEach(() => {
    cleanup();
    viewport.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  describe("open scroll to the end", () => {
    it("waits for the last message, also when the thread holds earlier messages", () => {
      const { rerender } = mount({ messages: [] });

      rerender({ messages: [{ id: "u1" }] });

      expect(scrollTo).not.toHaveBeenCalled();
    });

    it("scrolls one time to the height of the content when the thread holds the last message", () => {
      const { rerender } = mount({ messages: [{ id: "u1" }] });

      rerender({ messages: [{ id: "u1" }, { id: "a2" }] });
      rerender({ messages: [{ id: "u1" }, { id: "a2" }, { id: "u3" }] });

      expect(scrollTo.mock.calls).toEqual([[{ top: 2000, behavior: "instant" }]]);
    });

    it("waits for the viewport", () => {
      const { rerender } = mount({ viewport: null });

      expect(scrollTo).not.toHaveBeenCalled();

      rerender({ viewport });

      expect(scrollTo).toHaveBeenCalledTimes(1);
    });

    it("does not scroll a chat that had no messages when it was ready", () => {
      const { rerender } = mount({ lastId: undefined, messages: [] });

      rerender({ messages: [{ id: "u1" }] });

      expect(scrollTo).not.toHaveBeenCalled();
    });
  });

  describe("open scroll to a message", () => {
    it("waits for the last message, also when the thread holds the open message", () => {
      addMessage("a2");
      const { rerender } = mount({ openId: "a2", lastId: "a4", messages: [{ id: "a2" }] });

      rerender({ messages: [{ id: "a2" }, { id: "u3" }] });

      expect(scrollTo).not.toHaveBeenCalled();
    });

    it("scrolls one time to the top of the message when the thread holds the last message", () => {
      addMessage("a2");
      const { rerender } = mount({ openId: "a2", lastId: "a4", messages: [{ id: "a2" }] });

      rerender({ messages: [{ id: "a2" }, { id: "a4" }] });
      rerender({ messages: [{ id: "a2" }, { id: "a4" }, { id: "u5" }] });

      expect(scrollTo.mock.calls).toEqual([[{ top: OPEN_TOP, behavior: "instant" }]]);
    });

    it("measures from the view when the viewport is not the offset parent of the message", () => {
      const { message } = addMessage("a2");
      Object.defineProperty(message, "offsetParent", { value: document.body });
      message.getBoundingClientRect = () => ({ top: 450 }) as DOMRect;
      viewport.getBoundingClientRect = () => ({ top: 100 }) as DOMRect;
      box.scrollTop = 50;

      mount({ openId: "a2" });

      expect(scrollTo.mock.calls).toEqual([[{ top: 400, behavior: "instant" }]]);
    });

    it("scrolls to the end through the kit when the message has no element", () => {
      mount({ openId: "a2" });

      expect(scrollTo).not.toHaveBeenCalled();
      expect(scrollToBottom.mock.calls).toEqual([[{ behavior: "instant" }]]);
    });
  });

  describe("open scroll to a place", () => {
    /** The viewport shows from 100 px to 700 px of the window, and the footer starts at 600 px. */
    const VIEW = { top: 100, bottom: 700 };
    const FOOTER_TOP = 600;
    const CART = chatItemMark("file", "/repos/saga/src/cart.ts", 2);
    const DIFF = chatItemMark("diff", "/repos/saga/src/cart.ts");
    const PLACE: ChatItemPlace = { message: "a2", key: Object.values(CART)[0]!, order: 0, group: undefined, top: 250 };
    const IN_GROUP: ChatItemPlace = { ...PLACE, key: Object.values(DIFF)[0]!, group: "t1" };

    let width: number;

    /** An element with the attributes, `height` px high, whose top is at `top()` in the content of the viewport. */
    function addPart(
      parent: HTMLElement,
      attributes: Record<string, string>,
      top: () => number,
      height = 20,
    ): HTMLElement {
      const part = document.createElement("div");
      for (const [name, value] of Object.entries(attributes)) {
        part.setAttribute(name, value);
      }
      part.style.outlineWidth = "0px";
      part.style.outlineOffset = "0px";
      part.getBoundingClientRect = () => {
        const y = VIEW.top + top() - box.scrollTop;
        return { top: y, bottom: y + height } as DOMRect;
      };
      parent.append(part);
      return part;
    }

    /** The message of the place, at `OPEN_TOP`. */
    function addPlaceMessage(id = "a2"): HTMLElement {
      const { message } = addMessage(id);
      message.getBoundingClientRect = () => ({ top: VIEW.top + OPEN_TOP - box.scrollTop }) as DOMRect;
      return message;
    }

    function openedAt(): unknown[] {
      return scrollTo.mock.calls.map(([{ top }]) => top);
    }

    beforeEach(() => {
      width = 800;
      Object.defineProperty(viewport, "clientWidth", { get: () => width });
      viewport.getBoundingClientRect = () => VIEW as DOMRect;
      footer.getBoundingClientRect = () => ({ top: FOOTER_TOP }) as DOMRect;
    });

    it("puts the item at the height of the place, one time", () => {
      addPart(addPlaceMessage(), CART, () => 1000);
      const { rerender } = mount({ place: PLACE });

      rerender({ place: PLACE, messages: [{ id: "u1" }, { id: "a2" }, { id: "u3" }] });

      expect(scrollTo.mock.calls).toEqual([[{ top: 750, behavior: "instant" }]]);
    });

    it("waits for the last message", () => {
      addPart(addPlaceMessage(), CART, () => 1000);
      const { rerender } = mount({ place: PLACE, lastId: "a4" });
      expect(scrollTo).not.toHaveBeenCalled();

      rerender({ place: PLACE, lastId: "a4", messages: [{ id: "a2" }, { id: "a4" }] });

      expect(openedAt()).toEqual([750]);
    });

    it("finds the second of two equal links", () => {
      const message = addPlaceMessage();
      addPart(message, CART, () => 800);
      addPart(message, CART, () => 1200);

      mount({ place: { ...PLACE, order: 1 } });

      expect(openedAt()).toEqual([950]);
    });

    it("finds an item in an open group", () => {
      const group = addPart(addPlaceMessage(), toolGroupMark("t1"), () => 800, 400);
      addPart(group, DIFF, () => 1000);

      mount({ place: IN_GROUP });

      expect(openedAt()).toEqual([750]);
    });

    it("puts a closed group at the height of its item", () => {
      addPart(addPlaceMessage(), toolGroupMark("t1"), () => 900);

      mount({ place: IN_GROUP });

      expect(openedAt()).toEqual([650]);
    });

    it("puts the top of the message at the top of the view when the message has only its text", () => {
      addPlaceMessage();

      mount({ place: PLACE });

      expect(openedAt()).toEqual([OPEN_TOP]);
    });

    it("opens as with no place when the thread does not hold the message", () => {
      addPlaceMessage("u1");

      mount({ place: PLACE, openId: "u1" });
      expect(openedAt()).toEqual([OPEN_TOP]);
    });

    it("opens at the end when the thread holds neither the message nor an open message", () => {
      mount({ place: PLACE });

      expect(openedAt()).toEqual([2000]);
    });

    it.each([
      ["above the view", -40, 1000],
      ["under the footer", 550, 1000 - (FOOTER_TOP - 1 - 20 - VIEW.top)],
    ])("moves a height %s to the nearest one that shows the item whole", (_case, top, scrolled) => {
      addPart(addPlaceMessage(), CART, () => 1000);

      mount({ place: { ...PLACE, top } });

      expect(openedAt()).toEqual([scrolled]);
    });

    it("wins over a message that is not seen", () => {
      addPart(addPlaceMessage(), CART, () => 1000);
      addPlaceMessage("u1");

      mount({ place: PLACE, openId: "u1" });

      expect(openedAt()).toEqual([750]);
    });

    it("wins over the end of a chat with a working agent, and follows only after the scroll", () => {
      addPart(addPlaceMessage(), CART, () => 1000);
      const { rerender } = mount({ place: PLACE, ownTurn: true, lastId: "a4" });
      expect(onFollow.mock.calls).toEqual([[false]]);

      rerender({ place: PLACE, ownTurn: true, lastId: "a4", messages: [{ id: "a2" }, { id: "a4" }] });

      expect(openedAt()).toEqual([750]);
      expect(onFollow.mock.calls).toEqual([[false], [true]]);
    });

    describe("after the scroll", () => {
      let itemTop: number;

      function mountAtPlace() {
        itemTop = 1000;
        addPart(addPlaceMessage(), CART, () => itemTop);
        const hook = mount({ place: PLACE });
        scrollTo.mockClear();
        return hook;
      }

      function changeWidth(next: number, top: number): void {
        width = next;
        itemTop = top;
        resize.report(viewport);
      }

      it("puts the item at its height again at each change of the width", () => {
        mountAtPlace();

        changeWidth(700, 1100);
        changeWidth(600, 1240);

        expect(openedAt()).toEqual([850, 990]);
      });

      it("does not move for a report with the same width", () => {
        mountAtPlace();

        changeWidth(800, 1100);

        expect(scrollTo).not.toHaveBeenCalled();
      });

      it("does not move when the message is gone", () => {
        mountAtPlace();
        viewport.querySelector("[data-message-id]")!.remove();

        changeWidth(700, 1100);

        expect(scrollTo).not.toHaveBeenCalled();
      });

      it.each<[string, () => void]>([
        ["a wheel", () => fireEvent.wheel(document.body)],
        ["a key press", () => fireEvent.keyDown(document.body, { key: "Tab" })],
        ["a pointer press", () => fireEvent.pointerDown(document.body)],
        // A screen reader can press a control with no pointer event.
        ["a click", () => fireEvent.click(document.body)],
      ])("does not move after %s of the user", (_name, input) => {
        mountAtPlace();

        input();
        changeWidth(700, 1100);

        expect(scrollTo).not.toHaveBeenCalled();
      });

      it("does not move after another scroll of the chat", () => {
        mountAtPlace();

        box.scrollTop = 900;
        fire("scroll");
        changeWidth(700, 1100);

        expect(scrollTo).not.toHaveBeenCalled();
      });

      it("still moves after the scroll events of its own scrolls", () => {
        mountAtPlace();

        fire("scroll");
        changeWidth(700, 1100);
        fire("scroll");
        changeWidth(600, 1240);

        expect(openedAt()).toEqual([850, 990]);
      });

      it("still moves when the new width itself changed the scroll position", () => {
        mountAtPlace();

        width = 700;
        box.scrollTop = 600;
        fire("scroll");
        changeWidth(700, 1100);

        expect(openedAt()).toEqual([850]);
      });

      it("still moves after a modifier key alone and the repeat of a held key", () => {
        mountAtPlace();

        fireEvent.keyDown(document.body, { key: "Control" });
        fireEvent.keyDown(document.body, { key: "Enter", repeat: true });
        changeWidth(700, 1100);

        expect(openedAt()).toEqual([850]);
      });

      it("ends with the chat", () => {
        const { unmount } = mountAtPlace();

        unmount();

        expect(resize.observed(viewport)).toBe(false);
      });
    });

    it("does not watch the width of a chat with no place", () => {
      mount();
      width = 700;
      resize.report(viewport);

      expect(openedAt()).toEqual([2000]);
    });
  });

  describe("the scroll at a message of the user", () => {
    const AT_MESSAGE = { behavior: "auto" };

    function messageScrolls(): number {
      return scrollToBottom.mock.calls.filter(([config]) => config.behavior === AT_MESSAGE.behavior).length;
    }

    it("scrolls to the end one time for a new message", () => {
      const { rerender } = mount();

      rerender({ userSeq: 3 });
      rerender({ userSeq: 3, messages: [{ id: "u1" }, { id: "a2" }, { id: "u3" }] });

      expect(messageScrolls()).toBe(1);
    });

    it("scrolls again for each later message", () => {
      const { rerender } = mount();

      rerender({ userSeq: 3 });
      rerender({ userSeq: 5 });

      expect(messageScrolls()).toBe(2);
    });

    it("scrolls for the first message of a chat with none", () => {
      const { rerender } = mount({ userSeq: 0, lastId: undefined, messages: [] });

      rerender({ userSeq: 1, lastId: undefined, messages: [{ id: "u1" }] });

      expect(messageScrolls()).toBe(1);
    });

    it("does not scroll for the message of the mount", () => {
      const { rerender } = mount({ userSeq: 3 });

      rerender({ userSeq: 3, messages: [{ id: "u1" }, { id: "a2" }, { id: "u3" }] });

      expect(messageScrolls()).toBe(0);
    });

    it("does not scroll when a reset of the log takes the messages away", () => {
      const { rerender } = mount({ userSeq: 3 });

      rerender({ userSeq: 0, messages: [] });

      expect(messageScrolls()).toBe(0);
    });
  });

  describe("the follow at the start of an own turn", () => {
    const AWAY = { atEnd: false };

    it("stops for one commit when the reader is away from the end", () => {
      const { rerender } = mount(AWAY);
      onFollow.mockClear();

      rerender({ ...AWAY, ownTurn: true });
      rerender({ ...AWAY, ownTurn: true, messages: [{ id: "u1" }, { id: "a2" }, { id: "a3" }] });

      expect(onFollow.mock.calls).toEqual([[false], [true]]);
    });

    it.each<[string, Partial<Input>, Partial<Input>]>([
      ["the reader is at the end", {}, { ownTurn: true }],
      ["the own turn runs at the mount", { ...AWAY, ownTurn: true }, { ...AWAY, ownTurn: true, messages: [] }],
      ["the own turn ends", { ...AWAY, ownTurn: true }, AWAY],
      ["the reader leaves the end during the own turn", { ownTurn: true }, { ...AWAY, ownTurn: true }],
    ])("reports nothing when %s", (_case, first, next) => {
      const { rerender } = mount(first);
      onFollow.mockClear();

      rerender(next);

      expect(onFollow).not.toHaveBeenCalled();
    });

    it("reports nothing while the follow has not started", () => {
      addMessage("a2");
      const { rerender } = mount({ ...AWAY, openId: "a2", lastId: "a4", messages: [{ id: "a2" }] });
      onFollow.mockClear();

      rerender({ ...AWAY, openId: "a2", lastId: "a4", messages: [{ id: "a2" }], ownTurn: true });

      expect(onFollow).not.toHaveBeenCalled();
    });
  });

  describe("the follow", () => {
    it("reports the follow of a chat that opens at its end on mount, one time", () => {
      const { rerender } = mount();

      rerender({ messages: [{ id: "u1" }, { id: "a2" }, { id: "u3" }] });

      expect(onFollow.mock.calls).toEqual([[true]]);
    });

    it("reports the follow of a chat that opens at its end also before the open scroll", () => {
      mount({ messages: [] });

      expect(scrollTo).not.toHaveBeenCalled();
      expect(onFollow.mock.calls).toEqual([[true]]);
    });

    it("reports no follow of a chat that opens at a message until the open scroll", () => {
      addMessage("a2");
      const { rerender } = mount({ openId: "a2", lastId: "a4", messages: [{ id: "a2" }] });

      fire("scroll");
      expect(onFollow.mock.calls).toEqual([[false]]);

      rerender({ messages: [{ id: "a2" }, { id: "a4" }] });
      expect(onFollow.mock.calls).toEqual([[false], [true]]);
    });

    it("reports the follow after the fallback to the end", () => {
      mount({ openId: "a2" });

      expect(onFollow).toHaveBeenLastCalledWith(true);
    });
  });

  describe("the focus pause", () => {
    /** A mount that clears the record of the first report of the follow. */
    function mountFollowing(input: Partial<Input> = {}) {
      const hook = mount(input);
      onFollow.mockClear();
      return hook;
    }

    it("stops the follow on keyboard focus in a message", () => {
      const { control } = addMessage("a2");
      stubFocusVisible(true);
      mountFollowing();

      focus(control);

      expect(onFollow.mock.calls).toEqual([[false]]);
    });

    it("ends the pause when the document has no active element", () => {
      const { control } = addMessage("a2");
      stubFocusVisible(true);
      mountFollowing();
      focus(control);
      onFollow.mockClear();

      vi.spyOn(document, "activeElement", "get").mockReturnValue(null);
      fire("scroll");

      expect(onFollow.mock.calls).toEqual([[true]]);
    });

    it("keeps the follow on focus in a message that is not keyboard focus", () => {
      const { control } = addMessage("a2");
      stubFocusVisible(false);
      mountFollowing();

      focus(control);

      expect(onFollow).not.toHaveBeenCalled();
    });

    it("keeps the follow on keyboard focus in the composer", () => {
      const control = addComposerControl();
      stubFocusVisible(true);
      mountFollowing();

      focus(control);

      expect(onFollow).not.toHaveBeenCalled();
    });

    it("keeps the follow on keyboard focus in a message of another viewport", () => {
      const other = document.createElement("div");
      other.dataset.messageId = "a9";
      const control = document.createElement("button");
      other.append(control);
      document.body.append(other);
      stubFocusVisible(true);
      mountFollowing();

      focus(control);
      fire("scroll");

      expect(onFollow).not.toHaveBeenCalled();
      other.remove();
    });

    it("starts the follow again when focus moves to the composer", () => {
      const { control } = addMessage("a2");
      const composer = addComposerControl();
      stubFocusVisible(true);
      mountFollowing();

      focus(control);
      focus(composer);

      expect(onFollow.mock.calls).toEqual([[false], [true]]);
    });

    it("waits for the next task after a focusout, when the new focus is known", () => {
      const { control } = addMessage("a2");
      stubFocusVisible(true);
      mountFollowing();
      focus(control);
      onFollow.mockClear();

      act(() => {
        control.blur();
      });
      expect(onFollow).not.toHaveBeenCalled();

      runTimers();
      expect(onFollow.mock.calls).toEqual([[true]]);
    });

    it("sets one timer for focusout events in a row", () => {
      mountFollowing();

      fire("focusout");
      fire("focusout");

      expect(vi.getTimerCount()).toBe(1);
    });

    it("keeps the pause while the window has no focus", () => {
      const { control } = addMessage("a2");
      stubFocusVisible(true);
      const { rerender } = mountFollowing();
      focus(control);
      onFollow.mockClear();

      focused = false;
      changeFocusVisible(false);
      fire("focusout");
      runTimers();
      fire("scroll");
      rerender({ messages: [{ id: "u1" }, { id: "a2" }, { id: "u3" }] });

      expect(document.activeElement).toBe(control);
      expect(onFollow).not.toHaveBeenCalled();
    });

    it("computes the pause again when the window gets focus back", () => {
      const { control } = addMessage("a2");
      stubFocusVisible(true);
      mountFollowing();
      focus(control);
      focused = false;
      fire("focusout");
      runTimers();
      onFollow.mockClear();

      focused = true;
      changeFocusVisible(false);
      fire("focusin");

      expect(onFollow.mock.calls).toEqual([[true]]);
    });

    it("ends the pause on a change of messages when the focused element went away with no focusout", () => {
      const { message, control } = addMessage("a2");
      stubFocusVisible(true);
      const { rerender } = mountFollowing();
      focus(control);
      onFollow.mockClear();

      message.remove();
      expect(document.activeElement).toBe(document.body);
      rerender({ messages: [{ id: "u1" }, { id: "u3" }] });

      expect(onFollow.mock.calls).toEqual([[true]]);
    });

    it("ends the pause on a scroll event when the focused element went away", () => {
      const { message, control } = addMessage("a2");
      stubFocusVisible(true);
      mountFollowing();
      focus(control);
      onFollow.mockClear();

      message.remove();
      fire("scroll");

      expect(onFollow.mock.calls).toEqual([[true]]);
    });

    it("holds the follow of a chat that opened at a message while focus is in it", () => {
      const { control } = addMessage("a2");
      stubFocusVisible(true);
      mountFollowing({ openId: "a2" });

      focus(control);
      expect(onFollow.mock.calls).toEqual([[false]]);

      act(() => {
        control.blur();
      });
      runTimers();
      expect(onFollow.mock.calls).toEqual([[false], [true]]);
    });
  });

  describe("the hold of the focused element in view", () => {
    /** The viewport shows from 100 px to 700 px of the window. */
    const VIEW = { top: 100, bottom: 700 };

    /** The focus ring reaches 4 px outside each control. */
    const RING = 4;

    let controlTop: number;
    let footerTop: number;

    /** A message whose control of `height` px is at `top()` in the content of the viewport. */
    function placed(
      id: string,
      top: () => number,
      height = 20,
      control?: HTMLElement,
    ): { message: HTMLElement; control: HTMLElement } {
      const added = addMessage(id, OPEN_TOP, control);
      added.control.getBoundingClientRect = () => {
        const y = VIEW.top + top() - box.scrollTop;
        return { top: y, bottom: y + height } as DOMRect;
      };
      added.control.style.outlineWidth = "2px";
      added.control.style.outlineOffset = "2px";
      return added;
    }

    /** A mount scrolled to 700 px, with keyboard focus on a control at `controlTop`. */
    function mountHolding(height?: number, control?: HTMLElement) {
      const added = placed("u3", () => controlTop, height, control);
      const hook = mount();
      box.scrollTop = 700;
      scrollTo.mockClear();
      focus(added.control);
      const atFocus = scrollTo.mock.calls.slice();
      scrollTo.mockClear();
      return { ...hook, ...added, atFocus };
    }

    function grow(above: number, target: Element): void {
      controlTop += above;
      resize.report(target);
    }

    function viewTop(element: Element): number {
      return element.getBoundingClientRect().top;
    }

    beforeEach(() => {
      viewport.getBoundingClientRect = () => VIEW as DOMRect;
      controlTop = 1000;
      footerTop = VIEW.bottom;
      footer.getBoundingClientRect = () => ({ top: footerTop }) as DOMRect;
      footer.firstElementChild!.getBoundingClientRect = () => ({ top: footerTop + 16 }) as DOMRect;
      stubFocusVisible(true);
    });

    describe("under the footer of the thread", () => {
      beforeEach(() => {
        footerTop = 650;
      });

      it.each([
        ["whole", 1260, 735],
        ["in part", 1240, 715],
        ["with only its focus ring", 1228, 703],
      ])("lifts an element under the footer %s to 1 px above it at the focus, then holds it there", (_case, top, lifted) => {
        controlTop = top;
        const { message, control, atFocus } = mountHolding();

        expect(atFocus).toEqual([[{ top: lifted, behavior: "instant" }]]);
        expect(viewTop(control) + 20 + RING).toBe(footerTop - 1);

        grow(300, message);

        expect(scrollTo.mock.calls).toEqual([[{ top: lifted + 300, behavior: "instant" }]]);
        expect(viewTop(control) + 20 + RING).toBe(footerTop - 1);
      });

      it("keeps the focus ring above the footer after the late scroll event of a show that the browser rounds", () => {
        controlTop = 1300.6;
        scrollTo.mockImplementation((options) => {
          box.scrollTop = Math.floor(options.top ?? box.scrollTop);
        });
        const { message, control } = mountHolding();
        expect(box.scrollTop).toBe(775);

        fire("scroll");
        grow(0.9, message);

        expect(viewTop(control) + 20 + RING).toBeLessThan(footerTop);
      });

      it("does not move an element whose focus ring ends 1 px above the footer", () => {
        controlTop = 1225;
        const { message, atFocus } = mountHolding();

        grow(300, message);

        expect(atFocus).toEqual([]);
        expect(scrollTo.mock.calls).toEqual([[{ top: 1000, behavior: "instant" }]]);
      });

      it("keeps the focus ring of a lifted element above the footer while the element moves down by less than 1 px", () => {
        controlTop = 1260;
        const { message, control } = mountHolding();

        grow(0.9, message);

        expect(scrollTo).not.toHaveBeenCalled();
        expect(viewTop(control) + 20 + RING).toBeLessThan(footerTop);
      });

      it("sends a scroll event directly after the lift, so a listener sees the new place", () => {
        controlTop = 1260;
        const tops: number[] = [];
        viewport.addEventListener("scroll", () => {
          tops.push(box.scrollTop);
        });

        mountHolding();

        expect(tops).toEqual([735]);
      });

      it("lifts a tall element no higher than its focus ring at the top of the view", () => {
        controlTop = 730;
        const { control, atFocus } = mountHolding(560);

        expect(atFocus).toEqual([[{ top: 726, behavior: "instant" }]]);
        expect(viewTop(control) - RING).toBe(VIEW.top);
      });

      it("shows the top of a tall element that the top of the view cuts, with its focus ring", () => {
        controlTop = 690;
        const { control, atFocus } = mountHolding(600);

        expect(atFocus).toEqual([[{ top: 686, behavior: "instant" }]]);
        expect(viewTop(control) - RING).toBe(VIEW.top);
      });

      it("lifts the element that the focus moves to", () => {
        const { message } = mountHolding();
        const other = placed("a4", () => 1280);

        focus(other.control);

        expect(scrollTo.mock.calls).toEqual([[{ top: 755, behavior: "instant" }]]);
        expect(viewTop(other.control) + 20 + RING).toBe(footerTop - 1);
        grow(0, message);
        expect(scrollTo).toHaveBeenCalledTimes(1);
      });

      it("lifts the element that a scroll toward the end brings in under the footer", () => {
        controlTop = 1300;
        const { message, control } = mountHolding();
        box.scrollTop = 300;
        fire("scroll");

        box.scrollTop = 750;
        fire("scroll");

        expect(scrollTo.mock.calls).toEqual([[{ top: 775, behavior: "instant" }]]);
        expect(viewTop(control) + 20 + RING).toBe(footerTop - 1);
        grow(300, message);
        expect(scrollTo.mock.calls.at(-1)).toEqual([{ top: 1075, behavior: "instant" }]);
      });

      it("does not lift the element that a scroll toward the start puts under the footer, and holds it there", () => {
        const { message, control } = mountHolding();

        box.scrollTop = 450;
        fire("scroll");

        expect(scrollTo).not.toHaveBeenCalled();
        grow(300, message);
        expect(scrollTo.mock.calls).toEqual([[{ top: 750, behavior: "instant" }]]);
        expect(viewTop(control)).toBe(650);
      });

      it("lifts nothing at each step of a scroll toward the start", () => {
        const { control } = mountHolding();

        for (const top of [600, 500, 450, 400]) {
          box.scrollTop = top;
          fire("scroll");
        }

        expect(scrollTo).not.toHaveBeenCalled();
        expect(viewTop(control)).toBe(700);
      });

      it("does not lift an element that gets focus that is not keyboard focus", () => {
        const { message } = mountHolding();
        const other = placed("a4", () => 1260);
        changeFocusVisible(false);

        focus(other.control);
        grow(300, message);

        expect(scrollTo).not.toHaveBeenCalled();
      });

      it("does not lift the element after a scroll gesture of the reader", () => {
        controlTop = 1300;
        const { message } = mountHolding();

        message.dispatchEvent(new WheelEvent("wheel", { deltaY: 100, bubbles: true }));
        box.scrollTop = 750;
        fire("scroll");

        expect(scrollTo).not.toHaveBeenCalled();
      });

      it("shows an element below the view 1 px above the footer at the focus, then holds it there", () => {
        controlTop = 1300;
        const { message, control, atFocus } = mountHolding();

        expect(atFocus).toEqual([[{ top: 775, behavior: "instant" }]]);
        expect(viewTop(control) + 20 + RING).toBe(footerTop - 1);

        grow(300, message);

        expect(scrollTo.mock.calls).toEqual([[{ top: 1075, behavior: "instant" }]]);
        expect(viewTop(control) + 20 + RING).toBe(footerTop - 1);
      });
    });

    describe("out of view at the focus", () => {
      it.each([
        ["below the view", 1700, 1125, 675],
        ["above the view", 200, 196, 104],
        ["that the top of the view cuts", 690, 686, 104],
        ["whose focus ring the top of the view cuts", 702, 698, 104],
      ])("shows an element %s at once, then holds it there", (_case, top, shown, place) => {
        controlTop = top;
        const { message, control, atFocus } = mountHolding();

        expect(atFocus).toEqual([[{ top: shown, behavior: "instant" }]]);
        expect(viewTop(control)).toBe(place);

        grow(300, message);

        expect(scrollTo.mock.calls).toEqual([[{ top: shown + 300, behavior: "instant" }]]);
        expect(viewTop(control)).toBe(place);
      });

      it("does not move an element whose focus ring starts at the top of the view", () => {
        controlTop = 704;
        const { atFocus } = mountHolding();

        expect(atFocus).toEqual([]);
      });

      it("sends a scroll event directly after the scroll that shows the element", () => {
        controlTop = 200;
        const tops: number[] = [];
        viewport.addEventListener("scroll", () => {
          tops.push(box.scrollTop);
        });

        mountHolding();

        expect(tops).toEqual([196]);
      });

      it("shows the element that the focus moves to, then holds it there", () => {
        let otherTop = 200;
        const { message } = mountHolding();
        const other = placed("a1", () => otherTop);

        focus(other.control);
        expect(scrollTo.mock.calls).toEqual([[{ top: 196, behavior: "instant" }]]);

        otherTop += 300;
        resize.report(message);
        expect(scrollTo.mock.calls.at(-1)).toEqual([{ top: 496, behavior: "instant" }]);
        expect(viewTop(other.control)).toBe(104);
      });

      it("does not show an element that gets focus that is not keyboard focus", () => {
        controlTop = 200;
        const { control } = placed("u3", () => controlTop);
        mount();
        box.scrollTop = 700;
        scrollTo.mockClear();
        changeFocusVisible(false);

        focus(control);

        expect(scrollTo).not.toHaveBeenCalled();
      });

      it("does not show the element again when the window gets focus back", () => {
        const { message } = mountHolding();
        message.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
        box.scrollTop = 0;
        fire("scroll");

        act(() => {
          viewport.dispatchEvent(new FocusEvent("focusout", { relatedTarget: null }));
        });
        fire("focusin");

        expect(scrollTo).not.toHaveBeenCalled();
      });

      it.each<[string, () => HTMLElement]>([
        ["the composer", addComposerControl],
        ["an element outside the viewport", () => document.body.appendChild(document.createElement("button"))],
      ])("shows the element again when the focus comes back to it from %s", (_case, create) => {
        const { control } = mountHolding();
        const other = create();
        box.scrollTop = 0;
        fire("scroll");

        focus(other);
        focus(control);

        expect(scrollTo.mock.calls).toEqual([[{ top: 425, behavior: "instant" }]]);
        other.remove();
      });
    });

    it("scrolls by the growth above the element, so the element keeps its place in the view", () => {
      const { message, control } = mountHolding();

      grow(300, message);
      grow(50, message);

      expect(scrollTo.mock.calls).toEqual([[{ top: 1000, behavior: "instant" }], [{ top: 1050, behavior: "instant" }]]);
      expect(viewTop(control)).toBe(400);
    });

    it("keeps the first place when the browser rounds each scroll", () => {
      const { message, control } = mountHolding();
      scrollTo.mockImplementation((options) => {
        box.scrollTop = Math.floor(options.top ?? box.scrollTop);
      });

      for (let growth = 0; growth < 5; growth += 1) {
        grow(300.6, message);
      }

      expect(Math.abs(viewTop(control) - 400)).toBeLessThan(1);
    });

    describe("at a change of the content", () => {
      /** Adds text above the control, `above` px high, and waits for the mutation observers. */
      async function write(message: HTMLElement, above: number): Promise<void> {
        controlTop += above;
        await act(async () => {
          message.prepend("More text.");
          await Promise.resolve();
        });
      }

      it("scrolls by the growth above the element, with no report of the resize", async () => {
        const { message, control } = mountHolding();

        await write(message, 300);

        expect(scrollTo.mock.calls).toEqual([[{ top: 1000, behavior: "instant" }]]);
        expect(viewTop(control)).toBe(400);
      });

      it("sends a scroll event after its own scroll, before a microtask that an earlier observer queued", async () => {
        const events: string[] = [];
        new MutationObserver(() => {
          events.push("mutation");
          queueMicrotask(() => {
            events.push("microtask");
          });
        }).observe(viewport, { childList: true, subtree: true });
        const { message } = mountHolding();
        await act(async () => {});
        events.length = 0;
        box.scrollHeight = box.scrollTop + box.clientHeight;
        viewport.addEventListener("scroll", () => {
          events.push(`scroll ${box.scrollHeight - box.scrollTop - box.clientHeight}`);
        });

        box.scrollHeight += 300;
        await write(message, 300);

        expect(events).toEqual(["mutation", "scroll 0", "microtask"]);
      });

      it("does not scroll again at the report of the same resize", async () => {
        const { message } = mountHolding();

        await write(message, 300);
        resize.report(message);

        expect(scrollTo.mock.calls).toEqual([[{ top: 1000, behavior: "instant" }]]);
      });

      it("does not scroll after the hold ended", async () => {
        const { message } = mountHolding();
        const composer = addComposerControl();

        focus(composer);
        await write(message, 300);

        expect(scrollTo).not.toHaveBeenCalled();
      });
    });

    it("sends a scroll event directly after its own scroll at a resize, so a listener sees the view at the end", () => {
      const { message } = mountHolding();
      box.scrollHeight = box.scrollTop + box.clientHeight;
      const distancesToEnd: number[] = [];
      viewport.addEventListener("scroll", () => {
        distancesToEnd.push(box.scrollHeight - box.scrollTop - box.clientHeight);
      });

      box.scrollHeight += 300;
      grow(300, message);

      expect(distancesToEnd).toEqual([0]);
    });

    it("does not scroll when the content grows below the element", () => {
      const { message } = mountHolding();

      grow(0, message);

      expect(scrollTo).not.toHaveBeenCalled();
    });

    it("holds the place that a scroll of the reader gives", () => {
      const { message } = mountHolding();

      box.scrollTop = 600;
      fire("scroll");
      grow(300, message);

      expect(scrollTo.mock.calls).toEqual([[{ top: 900, behavior: "instant" }]]);
    });

    it("stops the hold when the reader scrolls the element out of view", () => {
      const { message } = mountHolding();

      box.scrollTop = 0;
      fire("scroll");
      grow(300, message);

      expect(scrollTo).not.toHaveBeenCalled();
    });

    describe("at a scroll gesture of the reader", () => {
      function press(control: HTMLElement, key: string): void {
        control.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
      }

      it.each<[string, (message: HTMLElement, control: HTMLElement) => void]>([
        ["a wheel", (message) => message.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }))],
        ["a pointerdown", (message) => message.dispatchEvent(new Event("pointerdown", { bubbles: true }))],
        ...["PageUp", "PageDown", "ArrowUp", "ArrowDown", "Home", "End"].map(
          (key): [string, (message: HTMLElement, control: HTMLElement) => void] => [
            `the key ${key}`,
            (_message, control) => {
              press(control, key);
            },
          ],
        ),
      ])("ends the hold at %s, also for the scroll that follows", (_case, gesture) => {
        const { message, control } = mountHolding();

        gesture(message, control);
        box.scrollTop = 600;
        fire("scroll");
        grow(300, message);

        expect(scrollTo).not.toHaveBeenCalled();
      });

      describe.each<[string, () => HTMLElement]>([
        ["a link", () => Object.assign(document.createElement("a"), { href: "#seeds" })],
        ["a scroll region", () => Object.assign(document.createElement("pre"), { tabIndex: 0 })],
      ])("on %s", (_case, create) => {
        it.each([false, true])("ends the hold at Space with shiftKey %s, also for the scroll that follows", (shiftKey) => {
          const { message, control } = mountHolding(undefined, create());

          control.dispatchEvent(new KeyboardEvent("keydown", { key: " ", shiftKey, bubbles: true }));
          box.scrollTop = 600;
          fire("scroll");
          grow(300, message);

          expect(scrollTo).not.toHaveBeenCalled();
        });
      });

      it.each(["Enter", " ", "a"])("keeps the hold at the key %j on a button", (key) => {
        const { message, control } = mountHolding();

        press(control, key);
        grow(300, message);

        expect(scrollTo.mock.calls).toEqual([[{ top: 1000, behavior: "instant" }]]);
      });

      it("holds again at the next focus change", () => {
        const { message } = mountHolding();
        const other = placed("a4", () => controlTop + 200);
        message.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, bubbles: true }));
        box.scrollTop = 900;
        fire("scroll");

        focus(other.control);
        grow(300, message);

        expect(scrollTo.mock.calls).toEqual([[{ top: 1200, behavior: "instant" }]]);
        expect(viewTop(other.control)).toBe(400);
      });
    });

    it("measures nothing at the scroll event of its own scroll", () => {
      const { message, control } = mountHolding();
      grow(300, message);

      controlTop += 100;
      fire("scroll");
      resize.report(message);

      expect(scrollTo.mock.calls).toEqual([[{ top: 1000, behavior: "instant" }], [{ top: 1100, behavior: "instant" }]]);
      expect(viewTop(control)).toBe(400);
    });

    it("measures nothing at a second scroll event of its own scroll", () => {
      const { message, control } = mountHolding();
      grow(300, message);
      fire("scroll");

      controlTop += 100;
      fire("scroll");
      resize.report(message);

      expect(scrollTo.mock.calls).toEqual([[{ top: 1000, behavior: "instant" }], [{ top: 1100, behavior: "instant" }]]);
      expect(viewTop(control)).toBe(400);
    });

    it("measures at a scroll of the reader back to the place of its own scroll", () => {
      const { message } = mountHolding();
      grow(300, message);
      fire("scroll");
      box.scrollTop = 900;
      fire("scroll");

      box.scrollTop = 1000;
      fire("scroll");
      grow(100, message);

      expect(scrollTo.mock.calls).toEqual([[{ top: 1000, behavior: "instant" }], [{ top: 1100, behavior: "instant" }]]);
    });

    it("measures at a scroll of the reader after the event of its own scroll", () => {
      const { message } = mountHolding();
      grow(300, message);
      fire("scroll");

      box.scrollTop = 900;
      fire("scroll");
      grow(100, message);

      expect(scrollTo.mock.calls).toEqual([[{ top: 1000, behavior: "instant" }], [{ top: 1000, behavior: "instant" }]]);
    });

    it("holds the element of another message that the focus moves to", () => {
      let otherTop = 1200;
      const { message } = mountHolding();
      const other = placed("a4", () => otherTop);

      focus(other.control);
      otherTop += 300;
      resize.report(message);

      expect(scrollTo.mock.calls).toEqual([[{ top: 1000, behavior: "instant" }]]);
      expect(viewTop(other.control)).toBe(600);
    });

    it("does not hold an element that left the page with no focusout", () => {
      const { message } = mountHolding();

      message.remove();
      grow(300, message);

      expect(scrollTo).not.toHaveBeenCalled();
    });

    it("ends the hold when the focus moves to the composer", () => {
      const { message } = mountHolding();
      const composer = addComposerControl();

      focus(composer);
      grow(300, message);

      expect(scrollTo).not.toHaveBeenCalled();
      expect(resize.observed(message)).toBe(false);
    });

    it("ends the hold when the viewport goes away", () => {
      const { message, rerender } = mountHolding();

      rerender({ viewport: null });

      expect(resize.observed(message)).toBe(false);
    });
  });

  describe("unmount", () => {
    it("removes its listeners, its timer and its observer", () => {
      const { message, control } = addMessage("a2");
      stubFocusVisible(true);
      const { unmount } = mount();
      focus(control);
      onFollow.mockClear();
      const timers = vi.getTimerCount();
      fire("focusout");
      expect(vi.getTimerCount()).toBe(timers + 1);
      expect(resize.observed(message)).toBe(true);

      unmount();

      expect(vi.getTimerCount()).toBe(timers);
      expect(resize.observed(message)).toBe(false);
      fire("scroll");
      fire("focusout");
      expect(vi.getTimerCount()).toBe(timers);
      expect(onFollow).not.toHaveBeenCalled();
    });
  });
});
