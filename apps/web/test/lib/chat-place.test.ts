import { afterEach, beforeEach, expect, it } from "vitest";
import { chatItemMark, chatItemOf, chatItemPlace, findChatItem, toolGroupMark, topInContent } from "../../src/lib/chat-place";

const VIEW_TOP = 100;
const CART = chatItemMark("file", "/repos/saga/src/cart.ts", 2);
const DIFF = chatItemMark("diff", "/repos/saga/src/cart.ts");

let viewport: HTMLElement;
let scrollTop: number;

/** Adds an element with the attributes, whose top is at `top` px in the content of the viewport. */
function add(parent: HTMLElement, attributes: Record<string, string>, top: () => number): HTMLElement {
  const element = document.createElement("div");
  for (const [name, value] of Object.entries(attributes)) {
    element.setAttribute(name, value);
  }
  element.getBoundingClientRect = () => ({ top: VIEW_TOP + top() - scrollTop }) as DOMRect;
  parent.append(element);
  return element;
}

/** A message at 700 px. `lift` is the transform of its enter animation. */
function addMessage(id: string, lift = 0): HTMLElement {
  const message = add(viewport, { "data-message-id": id }, () => 700 + lift);
  Object.defineProperties(message, { offsetTop: { value: 700 }, offsetParent: { value: viewport } });
  return message;
}

beforeEach(() => {
  scrollTop = 600;
  viewport = document.createElement("div");
  viewport.getBoundingClientRect = () => ({ top: VIEW_TOP }) as DOMRect;
  Object.defineProperty(viewport, "scrollTop", { get: () => scrollTop });
  document.body.append(viewport);
});

afterEach(() => {
  viewport.remove();
});

it("tells the keys of two lines, two files and two kinds apart", () => {
  const marks = [
    CART,
    chatItemMark("file", "/repos/saga/src/cart.ts", 3),
    chatItemMark("file", "/repos/saga/src/cart.ts"),
    chatItemMark("file", "/repos/saga/src/order.ts", 2),
    DIFF,
    chatItemMark("changes"),
  ];

  expect(new Set(marks.map((mark) => JSON.stringify(mark))).size).toBe(marks.length);
});

it("tells two equal items of a message apart by their order", () => {
  add(addMessage("a1"), CART, () => 710);
  const message = addMessage("a2");
  const [first, , second] = [CART, DIFF, CART].map((mark) => add(message, mark, () => 710));

  expect(chatItemOf(first!)).toMatchObject({ message: "a2", order: 0, group: undefined });
  expect(chatItemOf(second!)).toMatchObject({ message: "a2", order: 1, group: undefined });
  expect(findChatItem(viewport, chatItemOf(first!))).toEqual({ message, item: first, group: undefined });
  expect(findChatItem(viewport, chatItemOf(second!))).toEqual({ message, item: second, group: undefined });
});

it("counts the order in a group of tools from the items of the group", () => {
  const message = addMessage("a2");
  const other = add(message, toolGroupMark("t1"), () => 710);
  add(other, DIFF, () => 720);
  const group = add(message, toolGroupMark("t2"), () => 800);
  const item = chatItemOf(add(group, DIFF, () => 820));

  expect(item).toMatchObject({ order: 0, group: "t2" });

  group.replaceChildren();
  expect(findChatItem(viewport, item)).toEqual({ message, item: undefined, group });

  group.remove();
  expect(findChatItem(viewport, item)).toEqual({ message, item: undefined, group: undefined });

  message.remove();
  expect(findChatItem(viewport, item)).toBeUndefined();
});

it("measures the top without the enter animation of the message", () => {
  const message = addMessage("a2", 4);
  const item = add(message, CART, () => 754);

  expect(topInContent(item, message, viewport)).toBe(750);
});

it("records the height from the top of the view", () => {
  const item = chatItemOf(add(addMessage("a2"), CART, () => 750));

  expect(chatItemPlace(viewport, item)).toEqual({ ...item, top: 150 });
});

it("records no place for an item, a message or a scroll box that is gone", () => {
  const message = addMessage("a2");
  const element = add(message, CART, () => 750);
  const item = chatItemOf(element);

  element.remove();
  expect(chatItemPlace(viewport, item)).toBeUndefined();

  message.remove();
  expect(chatItemPlace(viewport, item)).toBeUndefined();
  expect(chatItemPlace(null, item)).toBeUndefined();
});
