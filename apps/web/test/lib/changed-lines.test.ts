import { describe, expect, it } from "vitest";
import {
  changedLines,
  changesSize,
  changesTextBetween,
  editTexts,
  editTokens,
  keepsChangedLines,
} from "../../src/lib/changed-lines";
import type { ChatEdit } from "../../src/lib/chat-changes";
import { chatDiffLines } from "../../src/lib/chat-diff";

function edit(oldText: string | null, newText: string, startLine?: number): ChatEdit {
  return {
    ...chatDiffLines({ path: "/work/saga/src/cart.ts", oldText, newText }),
    ...(startLine === undefined ? {} : { startLine }),
  };
}

const MIXED = edit("a\nb\nc\n", "a\nx\ny\nc\n", 41);

describe("changedLines", () => {
  it("counts context and added lines, and gives a removed line the number of the next line", () => {
    expect(changedLines([MIXED]).map(({ kind, text, number }) => [kind, text, number])).toEqual([
      ["context", "a", 41],
      ["removed", "b", 42],
      ["added", "x", 42],
      ["added", "y", 43],
      ["context", "c", 44],
    ]);
  });

  it("gives no numbers to an edit with no start line", () => {
    const lines = changedLines([edit("a", "b")]);

    expect(lines.map(({ number }) => number)).toEqual([undefined, undefined]);
    expect(lines.map(({ words }) => words)).toEqual(["Edit 1 of 1: Removed: ", "Added: "]);
  });

  it("names each edit at its first line, and separates it from the edit before it", () => {
    const lines = changedLines([MIXED, edit("k\n", "k\nm\n", 3)]);

    expect(lines.map(({ words }) => words)).toEqual([
      "Edit 1 of 2, line 41: ",
      "Removed: ",
      "Added: ",
      "Added: ",
      "",
      "Edit 2 of 2, line 3: ",
      "Added: ",
    ]);
    expect(lines.map(({ separated }) => separated)).toEqual([false, false, false, false, false, true, false]);
    expect(lines.map(({ place }) => place)).toEqual([0, 1, 2, 3, 4, 0, 1]);
    expect(lines[5]!.edit).not.toBe(lines[4]!.edit);
  });

  it("does not count an edit with no lines", () => {
    expect(changedLines([edit("", ""), MIXED])[0]).toMatchObject({ words: "Edit 1 of 1, line 41: ", separated: false });
    expect(changedLines([edit("", "")])).toEqual([]);
  });
});

it("measures the longest line and the largest number of all files", () => {
  const files = [changedLines([MIXED]), [], changedLines([edit("a", "\tlong", 120)])];

  expect(changesSize(files)).toEqual({ columns: 8, lastNumber: 120 });
  expect(changesSize([changedLines([edit("a", "b")])])).toEqual({ columns: 1, lastNumber: 0 });
});

it("keeps the lines only when each earlier edit stays at its place", () => {
  const next = edit("k", "m");

  expect(keepsChangedLines([MIXED], [MIXED, next])).toBe(true);
  expect(keepsChangedLines([MIXED], [{ ...MIXED, startLine: 7 }])).toBe(true);
  expect(keepsChangedLines([MIXED], [next, MIXED])).toBe(false);
  expect(keepsChangedLines([MIXED, next], [MIXED])).toBe(false);
});

describe("the colors of an edit", () => {
  it("takes the text before the edit and the text after it", () => {
    expect(editTexts(MIXED.lines)).toEqual({ before: "a\r\nb\r\nc", after: "a\r\nx\r\ny\r\nc" });
  });

  it("gives each line the tokens of its text, and none to a line with no color yet", () => {
    const before = [[{ text: "a", style: { color: "red" } }], [{ text: "b" }], [{ text: "c", style: { color: "red" } }]];
    const after = [[{ text: "a" }], [{ text: "x" }], [{ text: "y" }]];

    expect(editTokens(MIXED.lines, before, after)).toEqual([after[0], before[1], after[1], after[2], undefined]);
  });
});

describe("changesTextBetween", () => {
  const files = [changedLines([MIXED]), [], changedLines([edit("one", "two")])];

  it("cuts the first and the last line, in either order", () => {
    const start = { file: 0, line: 1, column: 0 };
    const end = { file: 0, line: 3, column: 1 };

    expect(changesTextBetween(files, start, end)).toBe("b\nx\ny");
    expect(changesTextBetween(files, end, start)).toBe("b\nx\ny");
    expect(changesTextBetween(files, { file: 2, line: 0, column: 2 }, { file: 2, line: 0, column: 1 })).toBe("n");
  });

  it("joins the lines of several files, with nothing for a file with no lines", () => {
    expect(changesTextBetween(files, { file: 2, line: 1, column: 2 }, { file: 0, line: 4, column: 0 })).toBe("c\none\ntw");
  });
});
