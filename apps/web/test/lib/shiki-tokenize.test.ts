import { createJavaScriptRegexEngine } from "shiki/engine/javascript";
import { expect, it, vi } from "vitest";
import { splitLines } from "../../src/lib/code-text";
import { createTokenizer, type CodeToken, type Hast } from "../../src/lib/shiki-tokenize";

const scan = vi.hoisted(() => vi.fn());

vi.mock(import("shiki/engine/javascript"), async (importOriginal) => {
  const actual = await importOriginal();
  type Options = Parameters<typeof actual.createJavaScriptRegexEngine>[0];
  return {
    ...actual,
    createJavaScriptRegexEngine: vi.fn((options?: Options) => {
      const engine = actual.createJavaScriptRegexEngine(options);
      return {
        ...engine,
        createScanner: (patterns: Parameters<typeof engine.createScanner>[0]) => {
          scan();
          return engine.createScanner(patterns);
        },
      };
    }),
  };
});

vi.mock(import("shiki/langs"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    bundledLanguages: { ...actual.bundledLanguages, broken: () => Promise.reject(new Error("the chunk failed to load")) },
  };
});

type HastNode = Hast | Hast["children"][number];
type HastElement = Extract<HastNode, { type: "element" }>;

function elementsOf(node: HastNode): HastElement[] {
  const own = node.type === "element" ? [node] : [];
  return "children" in node ? [...own, ...node.children.flatMap(elementsOf)] : own;
}

function textOf(node: HastNode): string {
  if (node.type === "text") return node.value;
  return "children" in node ? node.children.map(textOf).join("") : "";
}

/** The token spans that Shiki gave a colour. */
function colouredSpans(node: HastNode): HastElement[] {
  return elementsOf(node).filter((element) => element.tagName === "span" && /\bcolor:/.test(String(element.properties.style)));
}

const tokenize = createTokenizer();

const CODE = "// sum\nconst total = 1 + 2;";

it("gives the code Shiki colours that follow the theme, in a block that is a tab stop", async () => {
  const { id, hast } = await tokenize({ id: 7, code: CODE, language: "ts" });

  expect(id).toBe(7);
  expect(textOf(hast!)).toBe(CODE);
  expect(colouredSpans(hast!).length).toBeGreaterThan(0);
  expect(colouredSpans(hast!).every((span) => String(span.properties.style).startsWith("color:light-dark("))).toBe(true);
  expect(elementsOf(hast!).find((element) => element.tagName === "pre")!.properties.tabindex).toBe("0");
});

it("tokenizes with one JavaScript regex engine at target ES2018", async () => {
  await tokenize({ id: 1, code: CODE, language: "ts" });

  expect(createJavaScriptRegexEngine).toHaveBeenCalledExactlyOnceWith({ target: "ES2018", forgiving: true });
  expect(scan).toHaveBeenCalled();
});

it("colours a language that is embedded in the code", async () => {
  const code = "# Sum\n\n```py\ndef add(a, b):\n    return a + b\n```";
  const { hast } = await tokenize({ id: 1, code, language: "markdown" });

  expect(colouredSpans(hast!).some((span) => textOf(span) === "def")).toBe(true);
});

it.each(["no-such-language", "", "text"])("gives no colours to the code of the language %j", async (language) => {
  const { hast } = await tokenize({ id: 1, code: CODE, language });

  expect(textOf(hast!)).toBe(CODE);
  expect(colouredSpans(hast!)).toEqual([]);
});

it("gives no colours to a line of 1,000 characters or more, and colours the other lines", async () => {
  const long = `const big = ${"1".repeat(1_000)};`;
  const { hast } = await tokenize({ id: 1, code: `const small = 1;\n${long}`, language: "ts" });

  const [small, big] = elementsOf(hast!).filter((element) => element.properties.class === "line");
  expect(colouredSpans(small!).length).toBeGreaterThan(0);
  expect(textOf(big!)).toBe(long);
  expect(colouredSpans(big!)).toEqual([]);
});

it("gives no HAST when the grammar fails to load", async () => {
  expect(await tokenize({ id: 7, code: CODE, language: "broken" })).toEqual({ id: 7 });
});

/** The colored lines of each part, in the order of the replies. */
async function partsOf(text: string, language: string): Promise<CodeToken[][][]> {
  const tokenizeParts = createTokenizer();
  const parts: CodeToken[][][] = [];
  let reply = await tokenizeParts({ id: 1, text, language });
  parts.push(reply.lines);
  while (!reply.done) {
    reply = await tokenizeParts({ id: parts.length + 1 });
    expect(reply.id).toBe(parts.length + 1);
    parts.push(reply.lines);
  }
  return parts;
}

/** The text and the color of each token of each line, from the HAST of the full text. */
async function linesOfHast(code: string, language: string): Promise<CodeToken[][]> {
  const { hast } = await tokenize({ id: 1, code, language });
  return elementsOf(hast!)
    .filter((element) => element.properties.class === "line")
    .map((line) =>
      line.children.map((span) => ({
        text: textOf(span),
        style: { color: /(?:^|;)color:([^;]+)/.exec(String((span as HastElement).properties.style))![1]! },
      })),
    );
}

/** The color of each character except the spaces, which the HAST puts in the token after them. */
function colorsOf(lines: CodeToken[][]): string[][] {
  return lines.map((line) =>
    line.flatMap(({ text, style }) => [...text.replaceAll(" ", "")].map((char) => `${char} ${String(style?.color)}`)),
  );
}

it("colors a text in parts of 200 lines, with the colors of the full text over each border", async () => {
  const text = [
    ...Array.from({ length: 198 }, (_, index) => `const a${String(index)} = ${String(index)};`),
    "const text = `first",
    "${1 + 2} second",
    "third`;",
    "const b = 1;",
    ...Array.from({ length: 196 }, () => ""),
    "/* a comment",
    "",
    "over the border",
    "*/ const c = 2;",
  ].join("\n");

  const parts = await partsOf(text, "ts");

  expect(parts.map((part) => part.length)).toEqual([200, 200, 2]);
  expect(colorsOf(parts.flat())).toEqual(colorsOf(await linesOfHast(text, "ts")));
});

it("colors an embedded language that first occurs in a later part", async () => {
  const text = `${"# Sum\n".repeat(250)}\`\`\`py\ndef add(a, b):\n    return a + b\n\`\`\``;

  const lines = (await partsOf(text, "markdown")).flat();

  expect(lines[251]![0]).toEqual({ text: "def", style: { color: expect.stringMatching(/^light-dark\(#/) as string } });
  expect(colorsOf(lines)).toEqual(colorsOf(await linesOfHast(text, "markdown")));
});

it.each(["no-such-language", "", "text", "ansi"])("replies one time, with no lines, to a text of the language %j", async (language) => {
  expect(await partsOf("a\n".repeat(500), language)).toEqual([[]]);
});

it("splits the lines of a part at \\r\\n as at \\n", async () => {
  const [lines] = await partsOf("const a = 1;\r\n\r\nconst b = 2;", "ts");

  expect(lines!.map((line) => line.map(({ text }) => text).join(""))).toEqual(["const a = 1;", "", "const b = 2;"]);
});

it("keeps each character of the lines of a part, also a \\r before the line ending", async () => {
  const text = "// a\r\r\nconst b = 2;\r\r\r\n\r\r\n/* c\rd\r\n*/ const e = 3;\n\nf();\r";
  const [lines] = await partsOf(text, "ts");

  expect(lines!.map((line) => line.map((token) => token.text).join(""))).toEqual(splitLines(text));
  expect(colorsOf([lines![1]!.slice(0, 1)])).toEqual(colorsOf([(await linesOfHast("const b = 2;", "ts"))[0]!.slice(0, 1)]));
});

it("gives no color to a line of 1,000 characters or more of a part", async () => {
  const long = "1".repeat(1_000);
  const [lines] = await partsOf(`const a = 1;\n${long}\nconst b = 2;`, "ts");

  expect(lines![1]).toEqual([{ text: long }]);
  expect(lines![2]![0]!.style?.color).toMatch(/^light-dark\(#/);
});

it("ends a text with no lines when its grammar fails to load, and colors the next text", async () => {
  expect(await tokenize({ id: 7, text: CODE, language: "broken" })).toEqual({ id: 7, lines: [], done: true });
  expect((await tokenize({ id: 8, text: CODE, language: "ts" })).lines).toHaveLength(2);
});
