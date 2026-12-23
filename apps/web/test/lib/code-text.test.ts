import { expect, it } from "vitest";
import { measureLines, splitLines, textBetween } from "../../src/lib/code-text";

it("splits a text into lines at \\n and \\r\\n, and not at a single \\r", () => {
  expect(splitLines("a\nb\r\n\r\nc\rd\n")).toEqual(["a", "b", "", "c\rd", ""]);
  expect(splitLines("")).toEqual([""]);
});

it.each([
  ["abc\nabcde\n", 5],
  ["\ta", 5],
  ["abc\td", 5],
  ["abcd\te", 9],
  ["é日", 4],
  ["😀a", 3],
  ["é\ta", 5],
  ["", 0],
])("counts the columns of the longest line of %j", (text, columns) => {
  expect(measureLines(text)).toEqual({ lines: splitLines(text), columns });
});

it("gives the text between two positions in each order, with the original line endings", () => {
  const text = "one\r\ntwo\nthree\r\n";
  const start = { line: 0, column: 1 };
  const end = { line: 2, column: 2 };

  expect(textBetween(text, start, end)).toBe("ne\r\ntwo\nth");
  expect(textBetween(text, end, start)).toBe("ne\r\ntwo\nth");
  expect(textBetween(text, { line: 0, column: 0 }, { line: 3, column: 0 })).toBe(text);
});
