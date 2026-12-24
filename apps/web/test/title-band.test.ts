// @vitest-environment node
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import ts from "typescript";
import { expect, it } from "vitest";
import { utilityOf } from "./kit/class-words";
import { SRC, tasmaSourceFiles } from "./source-files";

const REACHES_THE_TOP = /^sticky$|^(?:max-)?h-(?:screen|[dsl]vh|\[.*100[dsl]?vh.*\])$/;

/** The outermost string and template literals of `source`. Comments and JSX text are not among them. */
function literals(source: string, fileName: string): string[] {
  const file = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const found: string[] = [];

  const visit = (node: ts.Node) => {
    if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) found.push(node.getText(file));
    else ts.forEachChild(node, visit);
  };
  visit(file);

  return found;
}

/**
 * The literals of `source` with a class that reaches the top of the window, and
 * no word about the band. The extension of `fileName` selects how to parse it.
 */
function withoutBand(source: string, fileName = "source.tsx"): string[] {
  return literals(source, fileName).filter((literal) =>
    !literal.includes("--title-band")
    && literal.split(/[\s"'`${}]+/).some((word) => REACHES_THE_TOP.test(utilityOf(word))));
}

it("finds each class that reaches the top of the window, with its variants", () => {
  for (const name of ["sticky", "lg:sticky", "h-screen", "xl:h-screen", "h-dvh", "max-h-screen", "h-[calc(100vh-1rem)]"]) {
    expect(withoutBand(`const a = "flex ${name}";`), name).toEqual([`"flex ${name}"`]);
  }
});

it("finds such a class in a JSX attribute and in an expression of a template literal", () => {
  expect(withoutBand("<div className=\"sticky top-0\" />")).toEqual(["\"sticky top-0\""]);
  expect(withoutBand("const a = `p-2 ${open ? \"sticky\" : \"\"}`;")).toEqual(["`p-2 ${open ? \"sticky\" : \"\"}`"]);
});

it("accepts a literal that names the band", () => {
  expect(withoutBand("const a = \"sticky top-(--title-band)\";")).toEqual([]);
  expect(withoutBand("const a = `h-screen ${open ? \"sticky\" : \"\"} pt-(--title-band)`;")).toEqual([]);
});

it("leaves a minimum height, comments and text alone", () => {
  expect(withoutBand("const a = \"flex min-h-screen\";")).toEqual([]);
  expect(withoutBand("// \"sticky\"\n/* \"h-screen\" */\nconst a = <p>sticky {/* \"sticky\" */}</p>;")).toEqual([]);
});

it("reads a .ts file as TypeScript, where angle brackets open no JSX", () => {
  for (const head of ["const pick = <T>(value: T): T => value;", "const size = <number>sample;"]) {
    expect(withoutBand(`${head}\nexport const BOX = "sticky top-0";`, "source.ts"), head).toEqual(["\"sticky top-0\""]);
  }
});

/** Boxes that stick to the top of a scroll region of their own, which sits below the band, and not of the window. */
const STICKY_IN_A_REGION = new Set([
  "components/changed-files.tsx: \"sticky top-0 left-0 z-3 flex w-[100cqw] items-baseline gap-2.5 border-b border-line bg-surface-2 px-3.5 py-1.5\"",
  "components/virtual-list.tsx: \"sticky top-2 z-(--layer-scroll-to-top) flex h-0 items-start justify-center\"",
  "components/task-tab.tsx: \"sticky top-0 z-(--layer-top-bar) flex h-12 items-center justify-between gap-3 border-b border-line bg-surface px-5 text-sm text-dim [[role=tabpanel]:has(&:focus-within)]:min-h-px [[role=tabpanel]:has(&:not(:focus-within))]:scroll-pt-14\"",
]);

/** Boxes that stick to the left of the page or of a scroll region and never to the top. */
const STICKY_SIDEWAYS = new Set([
  "components/code-lines.tsx: `sticky left-0 z-1 mr-2.5 flex shrink-0 px-2 text-right select-none ${look.className}`",
  "components/top-row.tsx: \"sticky left-(--sidebar-width) w-[min(100%,calc(100vw-var(--sidebar-width)))]\"",
]);

it("names the band in each class string that reaches the top of the window", () => {
  const files = tasmaSourceFiles();
  const offenders = files.flatMap((file) =>
    withoutBand(readFileSync(file, "utf8"), file).map((literal) => `${relative(SRC, file)}: ${literal}`))
    .filter((offender) => !STICKY_IN_A_REGION.has(offender) && !STICKY_SIDEWAYS.has(offender));

  expect(files.length).toBeGreaterThan(0);
  expect(offenders).toEqual([]);
});
