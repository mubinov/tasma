import { afterEach, describe, expect, it, vi } from "vitest";
import { svgPicture } from "../../src/lib/svg-picture";
import { svgAddress } from "../picture-fixtures";

afterEach(() => {
  vi.restoreAllMocks();
});

const svg = (content: string, attributes = "") => `<svg xmlns="http://www.w3.org/2000/svg"${attributes}>${content}</svg>`;
const size = (attributes: string) => {
  const picture = svgPicture(svg("", ` ${attributes}`), true);
  return typeof picture === "string" ? picture : picture.size;
};

const COMPLEX = svg("<style>path{fill:red}</style>");

it("gives the address of a simple SVG, with no size when the SVG has its own", () => {
  const text = svg("<rect fill=\"#fff\"/>", " width=\"24\" height=\"12\" viewBox=\"0 0 48 24\"");

  expect(svgPicture(text, false)).toEqual({ src: svgAddress(text), size: undefined });
});

it.each([
  ["a declaration with another encoding", "<?xml version=\"1.0\" encoding=\"GBK\"?>", "\n"],
  ["a mark of the byte order", "\uFEFF", ""],
  ["both", "\uFEFF<?xml version='1.0' encoding='UTF-16' standalone='no'?>", "\n"],
  ["another instruction, from which a browser also reads an encoding", "", "<?xml-model encoding=\"GBK\"?>"],
])("draws each SVG as UTF-8, also with %s at its start", (_name, removed, kept) => {
  const simple = kept + svg("<rect/>", " viewBox=\"0 0 24 24\"");
  const complex = kept + COMPLEX;

  expect(svgPicture(removed + simple, false)).toHaveProperty("src", svgAddress(simple));
  expect(svgPicture(removed + complex, true)).toHaveProperty("src", svgAddress(complex));
});

it("checks exactly the text that it draws", () => {
  const parse = vi.spyOn(DOMParser.prototype, "parseFromString");
  const names = "xmlns:x=\"foo\" xmlns:a=\"n\" xmlns:z=\"a\" xmlns:n=\"xmlns\"";
  const text = svg("<g a:x=\"http://www.w3.org/2000/svg\"><x:use/></g>", ` ${names} viewBox="0 0 24 24"`);

  expect(svgPicture(text, false)).toHaveProperty("src", svgAddress(text));
  expect(parse.mock.calls.map(([checked]) => `data:image/svg+xml,${encodeURIComponent(checked)}`)).toEqual([svgAddress(text)]);
});

it("draws a complex SVG at any cost only", () => {
  const text = `<?xml-stylesheet href="a.css"?>${COMPLEX}`;

  expect(svgPicture(text, false)).toBe("complex");
  expect(svgPicture(text, true)).toEqual({ src: svgAddress(text), size: undefined });
});

it("finds a text that is not well-formed, also at any cost", () => {
  expect(svgPicture(svg("<g>"), false)).toBe("broken");
  expect(svgPicture(svg("<g>"), true)).toBe("broken");
});

it.each([
  ["an element with no namespace", "<svg/>"],
  ["an element of another language, with an SVG in it", `<a xmlns="http://example.com/a">${svg("")}</a>`],
  ["HTML", "<svg xmlns=\"http://www.w3.org/1999/xhtml\"/>"],
  ["another SVG element", "<symbol xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 24\"/>"],
])("finds a root that a browser does not draw, also at any cost: %s", (_name, text) => {
  expect(svgPicture(text, false)).toBe("broken");
  expect(svgPicture(text, true)).toBe("broken");
});

it.each([
  ["entities", `<!DOCTYPE svg [<!ENTITY a "x">]>${svg("&a;")}`],
  ["default attributes", `<!DOCTYPE svg [<!ATTLIST g class CDATA "x">]>${svg("<g/>")}`],
  ["a style sheet of the document", `<?xml-stylesheet href="data:text/css,x"?>${svg("")}`],
  ["more than 15,000 characters", svg(`<desc>${"a".repeat(15_000)}</desc>`)],
])("finds that an SVG with %s is complex before the parse, which can take long", (_name, text) => {
  const parse = vi.spyOn(DOMParser.prototype, "parseFromString");

  expect(svgPicture(text, false)).toBe("complex");
  expect(parse).not.toHaveBeenCalled();
});

describe("the size of the viewBox", () => {
  it.each([
    ["with no width and no height", "viewBox=\"0 0 1200 600\""],
    ["with commas", "viewBox=\" 5,5 1200, 600 \""],
    ["with a width and a height in percent", "width=\"100%\" height=\"100%\" viewBox=\"0 0 1200 600\""],
    ["with a width in percent only", "width=\"100%\" viewBox=\"0 0 1200 600\""],
    ["with an automatic size", "width=\"auto\" height=\"auto\" viewBox=\"0 0 1200 600\""],
  ])("is the size %s", (_name, attributes) => {
    expect(size(attributes)).toEqual({ width: 1200, height: 600 });
  });

  it.each([
    ["with a width", "width=\"200\" viewBox=\"0 0 1200 600\""],
    ["with a height", "height=\"2em\" viewBox=\"0 0 1200 600\""],
    ["with no viewBox", ""],
    ["when the viewBox is empty", "viewBox=\"0 0 0 0\""],
    ["when the viewBox is no list of numbers", "viewBox=\"none\""],
  ])("is not the size %s", (_name, attributes) => {
    expect(size(attributes)).toBeUndefined();
  });

  it("is the size of a simple SVG too", () => {
    expect(svgPicture(svg("", " viewBox=\"0 0 24 12\""), false)).toHaveProperty("size", { width: 24, height: 12 });
  });
});
