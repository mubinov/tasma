// The picture of an SVG text.

import { isSimpleSvg, SVG } from "./simple-svg";

export type Size = { width: number; height: number };

/** `size` is the own size of the picture when that is the size of its `viewBox`. */
export type SvgPicture = { src: string; size: Size | undefined };

/** A long path takes long to draw, and many attributes take long to parse. */
const MAX_SIMPLE_LENGTH = 15_000;

/**
 * The parse expands the declarations of a DOCTYPE, so a short text can get
 * long. A style sheet of the document is not in its elements, which the check
 * reads.
 */
const NOT_SIMPLE = /<!(?:ENTITY|ATTLIST)|<\?xml-stylesheet/;

const DECLARATION = /^\uFEFF?(?:<\?xml\s[^>]*>)?/;
/**
 * Always at the start of the text. Without it, a browser takes the encoding of
 * an address from the first instruction of the file, whatever its name, and can
 * then find other elements in the picture than the parser finds in the text.
 */
const UTF_8 = "<?xml version=\"1.0\" encoding=\"UTF-8\"?>";

/** Some versions of WebKit give 300 × 150 or less for an SVG that has only a `viewBox`. */
function viewBoxSize(root: Element): Size | undefined {
  const hasLength = ["width", "height"].some((name) => {
    const value = root.getAttribute(name) ?? "";
    return Number.parseFloat(value) > 0 && !value.includes("%");
  });
  const [, , width = 0, height = 0] = (root.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
  return !hasLength && width > 0 && height > 0 ? { width, height } : undefined;
}

/**
 * The picture, or why there is none: a `complex` SVG can block the window for
 * an unknown time, and a browser cannot draw a `broken` one. With `anyCost`, no
 * SVG is `complex`.
 */
export function svgPicture(text: string, anyCost: boolean): SvgPicture | "complex" | "broken" {
  if (!anyCost && (text.length > MAX_SIMPLE_LENGTH || NOT_SIMPLE.test(text))) {
    return "complex";
  }
  // The check reads exactly the text that is drawn, never an output of `XMLSerializer`: WebKit can write an element
  // there with another namespace.
  const drawn = text.replace(DECLARATION, UTF_8);
  const page = new DOMParser().parseFromString(drawn, "image/svg+xml");
  const root = page.documentElement;
  // WebKit draws no other root, but it first lays out all the text in it, which can block the window.
  const hasSvgRoot = root.namespaceURI === SVG && root.localName === "svg";
  if (!hasSvgRoot || page.querySelector("parsererror") !== null) {
    return "broken";
  }
  return anyCost || isSimpleSvg(page)
    ? { src: `data:image/svg+xml,${encodeURIComponent(drawn)}`, size: viewBoxSize(root) }
    : "complex";
}
