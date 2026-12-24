import { act, cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { createRef, useLayoutEffect, type ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CodeLine, CodeLines } from "../../src/components/code-lines";
import { measureLines } from "../../src/lib/code-text";
import { createTokenizer } from "../../src/lib/shiki-tokenize";
import type { CodeToken } from "../../src/lib/use-code-colors";
import {
  announced,
  EDGE,
  isBar,
  isColored,
  LINE,
  lineElement,
  numbered,
  stubCodeLayout,
} from "../file-view-fixtures";

vi.mock(import("../../src/lib/code-text"), { spy: true });

type Props = {
  text: string;
  colors?: CodeToken[][];
  target?: { line: number };
  start?: { scrollTop: number; scrollLeft: number };
};

function setUp(initial: Props, { strict = false } = {}) {
  const stubs = stubCodeLayout();
  const regionRef = createRef<HTMLDivElement>();
  /** The scroll position at the end of each first commit, which is before a paint. */
  const firstTops: number[] = [];
  function Host({ text, colors = [], target, start }: Props): ReactNode {
    useLayoutEffect(() => {
      firstTops.push(regionRef.current!.scrollTop);
    }, []);
    return <CodeLines name="cart.ts" text={text} colors={colors} target={target} start={start} regionRef={regionRef} />;
  }
  const view = (props: Props) => <Host {...props} />;
  const { rerender } = render(view(initial), { reactStrictMode: strict });
  const region = screen.getByRole("group", { name: "cart.ts, source" });
  return {
    ...stubs,
    region,
    firstTops,
    update: (props: Props) => {
      rerender(view(props));
    },
    scroll: (top: number) => {
      region.scrollTop = top;
      fireEvent.scroll(region);
    },
  };
}

/** The numbers of the lines in the document, from 1. */
function drawn(region: HTMLElement): number[] {
  return [...region.querySelectorAll<HTMLElement>("[data-line]")].map((line) => Number(line.dataset.line) + 1);
}

function range(first: number, last: number): number[] {
  return Array.from({ length: last - first + 1 }, (_, index) => first + index);
}

function codeOf(region: HTMLElement, number: number): HTMLElement {
  return lineElement(region, number).querySelector<HTMLElement>("[data-code-text]")!;
}

function textNode(region: HTMLElement, number: number): Node {
  return document.createTreeWalker(codeOf(region, number), NodeFilter.SHOW_TEXT).nextNode()!;
}

function select(anchor: Node, anchorOffset: number, focus: Node, focusOffset: number): void {
  act(() => {
    document.getSelection()!.setBaseAndExtent(anchor, anchorOffset, focus, focusOffset);
    document.dispatchEvent(new Event("selectionchange"));
  });
}

/** What a copy puts on the clipboard, or `null` when the browser does the copy. */
function copied(region: HTMLElement): string | null {
  const setData = vi.fn<(type: string, text: string) => void>();
  const event = createEvent.copy(region, { clipboardData: { setData } });
  fireEvent(region, event);
  if (!event.defaultPrevented) {
    expect(setData).not.toHaveBeenCalled();
    return null;
  }
  expect(setData).toHaveBeenCalledOnce();
  const [type, text] = setData.mock.calls[0]!;
  expect(type).toBe("text/plain");
  return text;
}

afterEach(() => {
  cleanup();
  vi.mocked(measureLines).mockClear();
  vi.useRealTimers();
});

it("draws the visible lines and 20 lines on each side, at their places in the height of the file", () => {
  const { region, scroll } = setUp({ text: numbered(10_000) });
  expect(drawn(region)).toEqual(range(1, 40));

  scroll(EDGE + 5_000 * LINE);

  expect(drawn(region)).toEqual(range(4_981, 5_040));
  expect(lineElement(region, 5_000).style.top).toBe("6249.125rem");
  expect((region.firstElementChild as HTMLElement).style.height).toBe("12500.75rem");
});

it("draws more lines when the region gets higher", () => {
  const { region, layout, resizes } = setUp({ text: numbered(100) });

  layout.height = 800;
  resizes.report(region);

  expect(drawn(region)).toEqual(range(1, 60));
});

it("takes its width from the longest line of the file, also while that line is not drawn", () => {
  const { region } = setUp({ text: `${numbered(12_345)}\n${"x".repeat(300)}` });

  expect((region.firstElementChild as HTMLElement).style.width).toBe("calc(305ch + 2.375rem)");
});

it("is one tab stop that takes no focus, with the numbers hidden from the screen reader", () => {
  const { region } = setUp({ text: "a\nb", target: { line: 2 } });

  expect(region.tabIndex).toBe(0);
  expect(region.querySelectorAll("[tabindex]")).toHaveLength(0);
  expect(document.activeElement).toBe(document.body);
  const number = screen.getByText("1");
  expect(number.getAttribute("aria-hidden")).toBe("true");
  expect(number.classList.contains("select-none")).toBe(true);
  expect(lineElement(region, 1).firstElementChild!.getAttribute("dir")).toBe("ltr");
});

it("draws the colors of a line, and a line with no colors as plain text", () => {
  const { region } = setUp({ text: "let a\nb", colors: [[{ text: "let", style: { color: "red" } }, { text: " a" }]] });

  expect(codeOf(region, 1).textContent).toBe("let a");
  expect(screen.getByText("let").style.color).toBe("red");
  expect(codeOf(region, 2).innerHTML).toBe("b");
});

it("draws no number for a line that has none", () => {
  const { container } = render(<CodeLine text="a" />);

  expect(container.querySelector("[aria-hidden]")!.textContent).toBe("");
});

it.each([
  ["added", "+", "bg-added", "Added: "],
  ["removed", "−", "bg-removed", "Removed: "],
  ["context", "", "bg-surface", ""],
] as const)("draws the mark, the fill and the hidden words of a line of a diff that is %s", (change, mark, fill, words) => {
  const { container } = render(<CodeLine number={7} text="a" change={change} words={words} />);
  const column = container.querySelector("[aria-hidden]")!;
  const hidden = container.querySelector(".sr-only");

  expect(column.textContent).toBe(`7${mark}`);
  expect([...column.classList]).toEqual(expect.arrayContaining([fill, "sticky", "select-none"]));
  expect(container.querySelector("[data-code-text]")!.className).not.toContain("bg-");
  expect(hidden?.textContent ?? "").toBe(words);
  expect(hidden?.classList.contains("select-none") ?? true).toBe(true);
});

it("moves the line of a target to the middle, fully left, with the bar and 3 seconds of the jump color", () => {
  vi.useFakeTimers();
  const text = numbered(100);
  const colors = range(1, 100).map((number) => [{ text: `line ${String(number)}`, style: { color: "red" } }]);
  const { region, update } = setUp({ text, colors });
  const tokenColor = () => (codeOf(region, 42).firstElementChild as HTMLElement).style.color;
  region.scrollLeft = 70;

  update({ text, colors, target: { line: 42 } });

  expect(region.scrollTop).toBe(EDGE + 41.5 * LINE - 200);
  expect(region.scrollLeft).toBe(0);
  expect(isBar(lineElement(region, 42))).toBe(true);
  expect(isColored(lineElement(region, 42))).toBe(true);
  expect(tokenColor()).toBe("");
  expect(screen.getByText("42").classList.contains("text-text")).toBe(true);
  const hidden = screen.getByText("Line 42");
  expect(hidden.classList.contains("sr-only")).toBe(true);
  expect(hidden.classList.contains("select-none")).toBe(true);
  expect(isBar(lineElement(region, 41))).toBe(false);

  act(() => {
    vi.advanceTimersByTime(2_999);
  });
  expect(isColored(lineElement(region, 42))).toBe(true);
  act(() => {
    vi.advanceTimersByTime(1);
  });

  expect(isColored(lineElement(region, 42))).toBe(false);
  expect(isBar(lineElement(region, 42))).toBe(true);
  expect(tokenColor()).toBe("red");
  expect(screen.getByText("42").classList.contains("text-dim")).toBe(true);
});

it("starts the color again for a second jump to the same line, and says the line again", async () => {
  const text = numbered(100);
  const { region, update, scroll } = setUp({ text, target: { line: 42 } });
  const place = region.scrollTop;
  const first = lineElement(region, 42);
  expect(await announced()).toEqual(["Line 42 of 100: line 42"]);
  scroll(0);

  update({ text, target: { line: 42 } });

  expect(region.scrollTop).toBe(place);
  expect(lineElement(region, 42)).not.toBe(first);
  expect(isColored(lineElement(region, 42))).toBe(true);
  expect(await announced()).toEqual(["Line 42 of 100: line 42", "Line 42 of 100: line 42"]);
});

it("moves the bar with the next jump, and keeps it on its number in a new text and with no target", async () => {
  const text = numbered(100);
  const { region, update } = setUp({ text, target: { line: 5 } });
  update({ text, target: { line: 7 } });
  expect(isBar(lineElement(region, 5))).toBe(false);
  expect(await announced()).toHaveLength(2);

  update({ text: `new\n${text}` });

  expect(isBar(lineElement(region, 7))).toBe(true);
  expect(await announced()).toHaveLength(2);
});

describe.each([false, true])("with a start position (strict: %s)", (strict) => {
  const text = numbered(1_000);
  const start = { scrollTop: EDGE + 500 * LINE, scrollLeft: 70 };

  it("draws the lines of that position before the first paint, and shows only the bar of the target", async () => {
    const { region, firstTops } = setUp({ text, target: { line: 510 }, start }, { strict });

    expect(firstTops[0]).toBe(start.scrollTop);
    expect([region.scrollTop, region.scrollLeft]).toEqual([start.scrollTop, start.scrollLeft]);
    expect(drawn(region)).toEqual(range(481, 540));
    expect(isBar(lineElement(region, 510))).toBe(true);
    expect(isColored(lineElement(region, 510))).toBe(false);
    expect(await announced()).toEqual([]);
  });

  it("jumps to a later target, also to the same line, and never goes back to the start", async () => {
    const { region, update } = setUp({ text, target: { line: 510 }, start }, { strict });

    update({ text, target: { line: 510 }, start });

    expect([region.scrollTop, region.scrollLeft]).toEqual([EDGE + 509.5 * LINE - 200, 0]);
    expect(isColored(lineElement(region, 510))).toBe(true);
    expect(await announced()).toEqual(["Line 510 of 1000: line 510"]);

    update({ text, target: { line: 42 }, start: { ...start } });
    expect(region.scrollTop).toBe(EDGE + 41.5 * LINE - 200);
  });

  it("shows the bar again when the file has the line of the target again", () => {
    const target = { line: 510 };
    const { region, update } = setUp({ text: numbered(300), target, start }, { strict });
    expect(region.querySelector(".sr-only")).toBeNull();

    update({ text, target, start });

    expect(isBar(lineElement(region, 510))).toBe(true);
  });
});

it.each([[240, "The file has 240 lines."], [1, "The file has 1 line."]])(
  "scrolls a file of %i lines to its end for a line after it, with no color and no bar",
  async (count, words) => {
    const { region, update, scroll } = setUp({ text: numbered(count), target: { line: 500 } });

    expect(region.scrollTop).toBe(count * LINE);
    expect(await announced()).toEqual([`Line 500 is after the end. ${words}`]);

    update({ text: numbered(600) });
    scroll(490 * LINE);
    expect(isBar(lineElement(region, 500))).toBe(false);
  },
);

it.each([["  ", "empty"], ["", "empty"], [`  ${"x".repeat(300)}`, "x".repeat(200)]])(
  "says the line %j without its indent, cut at 200 characters",
  async (line, spoken) => {
    setUp({ text: `a\n${line}`, target: { line: 2 } });

    expect(await announced()).toEqual([`Line 2 of 2: ${spoken}`]);
  },
);

it("copies the exact text between the ends of the selection, also of lines that are not drawn", () => {
  const text = numbered(500).replaceAll("\n", "\r\n");
  const { region, scroll } = setUp({ text });
  const start = textNode(region, 2);
  select(start, 3, start, 5);
  scroll(300 * LINE);
  expect(drawn(region)[0]).toBe(2);
  expect(start.isConnected).toBe(true);

  select(textNode(region, 300), 4, start, 3);
  scroll(150 * LINE);

  expect(drawn(region)).toContain(300);
  expect(drawn(region)).not.toContain(200);
  expect(copied(region)).toBe(text.slice(text.indexOf("line 2\r") + 3, text.indexOf("line 300") + 4));
});

it("copies the marked line without its number and its hidden text", () => {
  const { region } = setUp({ text: "one\ntwo\nthree", target: { line: 2 } });

  select(lineElement(region, 2), 0, lineElement(region, 2), 1);
  expect(copied(region)).toBe("two");
  select(screen.getByText("Line 2").firstChild!, 3, codeOf(region, 3), 0);
  expect(copied(region)).toBe("two\n");
});

it("takes an end between two lines, and one after the last line, as the place in the file", () => {
  const { region } = setUp({ text: "one\ntwo\nthree" });
  const content = region.firstElementChild!;

  select(content, 1, content, 2);
  expect(copied(region)).toBe("two\n");
  select(content, 1, content, 3);
  expect(copied(region)).toBe("two\nthree");
});

it("leaves the copy to the browser with no selection, and with an end outside the region", () => {
  const { region } = setUp({ text: "one\ntwo" });
  expect(copied(region)).toBeNull();

  select(textNode(region, 1), 1, document.body, 0);
  expect(copied(region)).toBeNull();
  select(textNode(region, 1), 1, textNode(region, 1), 1);
  expect(copied(region)).toBeNull();
});

it.each([numbered(1_000), "\na\n"])("selects the whole file and nothing else with ⌘A", (text) => {
  const { region } = setUp({ text });

  // A Cyrillic layout gives another letter for the A key.
  expect(fireEvent.keyDown(region, { key: "ф", code: "KeyA", metaKey: true })).toBe(false);

  expect(copied(region)).toBe(text);
  const { anchorNode, focusNode } = document.getSelection()!;
  expect(region.contains(anchorNode)).toBe(true);
  expect(region.contains(focusNode)).toBe(true);
});

it("selects the whole file with ⌘A when a line that is not in view has the selection", () => {
  const text = numbered(1_000);
  const { region, scroll } = setUp({ text });
  select(textNode(region, 2), 0, textNode(region, 3), 1);
  scroll(500 * LINE);

  fireEvent.keyDown(region, { key: "a", code: "KeyA", metaKey: true });

  expect(copied(region)).toBe(text);
});

it.each([
  { key: "a", code: "KeyA" },
  { key: "c", code: "KeyC", metaKey: true },
  { key: "a", code: "KeyA", metaKey: true, shiftKey: true },
])("leaves the key press %j to the browser", (press) => {
  const { region } = setUp({ text: "a" });

  expect(fireEvent.keyDown(region, press)).toBe(true);
  expect(document.getSelection()!.rangeCount).toBe(0);
});

const COLORED: CodeToken[][] = [
  [{ text: "on", style: { color: "red" } }, { text: "e" }],
  [{ text: "t" }, { text: "wo", style: { color: "red" } }],
];

it("keeps the selection when colors arrive for the lines of its ends", () => {
  const { region, update } = setUp({ text: "one\ntwo" });
  select(textNode(region, 2), 2, textNode(region, 1), 1);

  update({ text: "one\ntwo", colors: COLORED });

  const { anchorNode, anchorOffset, focusNode, focusOffset } = document.getSelection()!;
  expect([anchorNode!.textContent, anchorOffset]).toEqual(["wo", 1]);
  expect([focusNode!.textContent, focusOffset]).toEqual(["on", 1]);
  expect(copied(region)).toBe("ne\ntw");
});

it("keeps the selection and its copy when colors arrive for a line that ends with \\r\\r\\n", async () => {
  const text = "const a = 1;\r\r\nconst b = 2;";
  const { region, update } = setUp({ text });
  select(textNode(region, 1), 6, textNode(region, 1), 13);
  expect(copied(region)).toBe("a = 1;\r");

  const { lines } = await createTokenizer()({ id: 1, text, language: "ts" });
  update({ text, colors: lines });

  expect(codeOf(region, 1).textContent).toBe("const a = 1;\uFFFD");
  expect(codeOf(region, 1).childElementCount).toBeGreaterThan(1);
  expect(copied(region)).toBe("a = 1;\r");
});

it("keeps the end of the selection that is outside the region when colors arrive", () => {
  const { region, update } = setUp({ text: "one\ntwo" });
  const outside = document.body.appendChild(document.createElement("p"));
  outside.textContent = "outside";

  select(textNode(region, 1), 1, outside.firstChild!, 3);
  update({ text: "one\ntwo", colors: COLORED });
  let selection = document.getSelection()!;
  expect(selection.anchorNode!.textContent).toBe("on");
  expect([selection.focusNode, selection.focusOffset]).toEqual([outside.firstChild, 3]);

  select(outside.firstChild!, 3, textNode(region, 1), 1);
  update({ text: "one\ntwo" });
  selection = document.getSelection()!;
  expect([selection.anchorNode, selection.anchorOffset]).toEqual([outside.firstChild, 3]);
  expect(selection.focusNode!.textContent).toBe("one");
  outside.remove();
});

it("removes the selection when the text changes, and keeps a selection outside the region", () => {
  const { region, update } = setUp({ text: "one\ntwo" });
  select(textNode(region, 1), 1, textNode(region, 2), 1);

  update({ text: "one\ntwo\nthree" });
  expect(document.getSelection()!.rangeCount).toBe(0);

  select(document.body, 0, document.body, 1);
  update({ text: "one" });
  expect(document.getSelection()!.rangeCount).toBe(1);
});

it("keeps the scroll position for a new text, and draws the end of a shorter one", () => {
  const { region, update, scroll } = setUp({ text: numbered(1_000) });
  scroll(500 * LINE);

  update({ text: numbered(900) });
  expect(region.scrollTop).toBe(500 * LINE);
  expect(drawn(region)).toContain(510);

  // The browser moves the scroll to the end of a shorter text; jsdom does not.
  Object.defineProperty(region, "scrollTop", { value: 30 * LINE });
  update({ text: numbered(50) });
  expect(drawn(region)).toEqual(range(10, 50));
});

it("measures the text one time for all scrolls and color parts", () => {
  const text = numbered(1_000);
  const { update, scroll } = setUp({ text });
  scroll(300 * LINE);
  update({ text, colors: [[{ text: "line 1" }]] });

  expect(vi.mocked(measureLines).mock.calls).toEqual([[text]]);
});

it.each([
  ...["\u061C", "\u200E", "\u200F", "\u202A", "\u202B", "\u202C", "\u202D", "\u202E", "\u2066", "\u2067", "\u2068", "\u2069"],
  ...["\r", "\u2028", "\u2029"],
])(
  "draws %j, which can move code, as a visible character, and copies it as it is",
  (control) => {
    const text = `a${control}b${control}c\nd${control}e`;
    const { region } = setUp({ text, colors: [[{ text: `a${control}` }, { text: `b${control}c` }]] });

    expect(codeOf(region, 1).textContent).toBe("a\uFFFDb\uFFFDc");
    expect(codeOf(region, 2).textContent).toBe("d\uFFFDe");
    select(textNode(region, 1), 1, textNode(region, 2), 2);
    expect(copied(region)).toBe(`${control}b${control}c\nd${control}`);
  },
);
