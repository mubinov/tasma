// Whether an SVG is simple enough to draw with no question. The draw blocks the
// window, and WebKit has no limit for its time or its memory: less than 1 KB of
// text can take minutes. The cost of all features of SVG and CSS is not
// possible to know, so only what is on the lists here is simple. On an Apple M1
// Pro, the slowest files inside the limits take about 0.8 seconds at 800 × 800
// points, and 0.9 seconds at 1600 × 1600 points.
//
// Each limit is for a value that stands in the file, or for a sum or a product
// of such values. A value that a browser can calculate in another way than this
// check is not on the lists.

import { measurePath, NUMBER, readNumbers } from "./svg-path";

export const SVG = "http://www.w3.org/2000/svg";
const XLINK = "http://www.w3.org/1999/xlink";
const XML = "http://www.w3.org/XML/1998/namespace";

/** The other languages that a browser draws. An element of any other namespace draws nothing. */
const DRAWN_NAMESPACES = ["http://www.w3.org/1999/xhtml", "http://www.w3.org/1998/Math/MathML"];

/**
 * The most of each thing in the file, for all that WebKit does more than one
 * time. Two features that are cheap alone can be slow together, so each limit is
 * near the number that real files need, not near the number that is slow alone.
 */
const LIMITS = {
  elements: 200,
  characters: 150,
  /** Each one can have a font of its own, and a new font blocks the page. */
  texts: 30,
  /** Each has 4 names at most. WebKit tries each name for a character that no font has, for up to 30 milliseconds. */
  fontLists: 5,
  /** The elements with an `opacity`. WebKit draws each one in a buffer. */
  layers: 30,
  clips: 5,
  stops: 50,
  gradientUses: 50,
  /** The lines, curves and moves of all shapes. */
  pathCost: 2000,
};

/**
 * How many times larger than the picture the numbers of a shape can be. The time
 * and the memory of a curve grow with its size, also outside the picture.
 */
const MAX_SHAPE_SIZE = 100;
/**
 * How large a stroke and a font can be, next to the picture. Each segment and
 * each glyph of a larger one covers most of the picture.
 */
const MAX_STROKE_SIZE = 0.5;
const MAX_FONT_SIZE = 1;
/**
 * With the even-odd rule, the time of a path grows with the square of its
 * crossings. The same is true under a clip with round corners or a rotation.
 */
const MAX_SQUARED_CROSSINGS = 400 ** 2;
/** WebKit draws each part of a path that has no length alone, as one cap, so a short text can give many large draws. */
const MAX_CAPS = 100;

const words = (text: string): string[] => text.split(/\s+/);

const SHAPES = new Set(words("circle ellipse line path polygon polyline rect"));

const OTHER_ELEMENTS = new Set(words("clipPath defs desc g linearGradient metadata radialGradient stop text title tspan"));

/** More than one shape, or a shape other than `rect`, can make WebKit draw the clip in a buffer of its own. */
const COSTLY_CLIP = "clipPath > :not(rect), clipPath > * + *, clipPath[clip-path], clipPath[style], clipPath > [clip-path], clipPath > [style]";

/** Only a gradient can be its target, because no other element that paints is on the lists. */
const REFERENCE = /^url\((["']?)#[\w.:-]+\1\)$/;
const COLOR = /^(?:#[\da-f]{3,8}|[a-z]+|(?:color|hsla?|oklch|rgba?)\([\w\s,.%/+-]+\))$/i;
const RATIO = new RegExp(`^-?${NUMBER}%?$`);
const POSITION = new RegExp(`^-?${NUMBER}(?:em|px|%)?$`);
/** Not in percent, which multiplies in nested elements. */
const COVER_SIZE = new RegExp(`^${NUMBER}(?:px)?$`);
const SHAPE_SIZE = new RegExp(`^(?:-?${NUMBER}(?:px)?|(?:100|\\d{1,2}(?:\\.\\d+)?)%)$`);

const TRANSFORM = /^(?:[\s,]*(?:matrix|rotate|scale|translate)\s*\([^()]*\))*\s*$/;
/** In degrees. Not each multiple of 90, because a browser calculates a large angle with a small error. */
const QUARTER_TURNS = [0, 90, 180, 270, 360];
const FONT = "(?:[\\w-]+(?: [\\w-]+)*|'[\\w .-]+'|\"[\\w .-]+\")";

const VIEW_BOX_NUMBER = "(\\d{1,9}(?:\\.\\d+)?|\\.\\d+)";
const VIEW_BOX_GAP = "(?:[ \\t\\r\\n]+|[ \\t\\r\\n]*,[ \\t\\r\\n]*)";
/** No form that a browser ignores, because the size is the base of the limits. */
const VIEW_BOX = new RegExp(`^-?${VIEW_BOX_NUMBER}${VIEW_BOX_GAP}-?${VIEW_BOX_NUMBER}${VIEW_BOX_GAP}${VIEW_BOX_NUMBER}${VIEW_BOX_GAP}${VIEW_BOX_NUMBER}$`);
/** In no other unit: with `vw`, a browser can draw one unit of a shape larger than the panel. */
const OWN_SIZE = /^[1-9]\d{0,8}(?:\.\d+)?(?:px)?$/;
/** One unit of a picture with no `viewBox` is one point at the zoom 100%, so this is a full panel. */
const SIDE_WITH_NO_VIEW_BOX = 1000;

const patterns = (rows: [names: string, pattern: RegExp][]): ReadonlyMap<string, RegExp> =>
  new Map(rows.flatMap(([names, pattern]) => words(names).map((name) => [name, pattern] as const)));

/**
 * What can stand in an attribute or in a `style`: only what the files of common
 * exporters, icon sets and badges need, because each value that a browser reads
 * can have a cost that nobody knows. No pattern accepts a string or a bracket
 * that is open at the end of the value. So the split of a `style` at each `;`
 * finds the same declarations as a browser.
 */
const PROPERTIES = patterns([
  ["color fill stroke stop-color", COLOR],
  ["opacity fill-opacity stroke-opacity stop-opacity", RATIO],
  ["fill-rule clip-rule", /^(?:evenodd|nonzero)$/],
  ["stroke-linecap", /^(?:butt|round|square)$/],
  ["stroke-linejoin", /^(?:bevel|miter|round)$/],
  ["stroke-miterlimit", /^\d{1,2}(?:\.\d+)?$/],
  ["stroke-dasharray -inkscape-stroke", /^none$/],
  ["font-size stroke-width", COVER_SIZE],
  ["font-style", /^(?:italic|normal)$/],
  // Not each number: WebKit makes a font for each weight, which can take 60 milliseconds.
  ["font-weight", /^(?:bold|normal|400|700)$/],
  ["text-anchor", /^(?:end|middle|start)$/],
  ["image-rendering shape-rendering text-rendering", /^(?:auto|crispEdges|geometricPrecision)$/],
  ["font-family", new RegExp(`^${FONT}(?:\\s*,\\s*${FONT}){0,3}$`)],
  ["display", /^(?:block|inline|none)$/],
  ["overflow", /^(?:hidden|visible)$/],
  ["clip-path", new RegExp(`^none$|${REFERENCE.source}`)],
  ["enable-background", /^(?:accumulate|new[\d\s.]*)$/],
]);

/** Not in a `style`, where a size replaces the one that the limits come from. */
const ATTRIBUTES = patterns([
  // One position, not a list, which can put all glyphs on one place.
  ["x y dx dy cx cy r x1 x2 y1 y2 offset textLength", POSITION],
  ["width height", /^(?:auto|[\d.]+(?:%|[a-z]{2,3})?)$/],
  ["gradientUnits", /^(?:objectBoundingBox|userSpaceOnUse)$/],
  // The other value stretches the glyphs with no limit.
  ["lengthAdjust", /^spacing$/],
  ["href", /^#[\w.:-]+$/],
  ["viewBox", VIEW_BOX],
  // Not `none` or `slice`: the limits need one scale for both sides, at which the whole picture is visible.
  ["preserveAspectRatio", /^x(?:Min|Mid|Max)Y(?:Min|Mid|Max)(?: meet)?$/],
]);

/** The attributes that change nothing in the draw, so each value is simple. */
const INERT = /^(?:aria-.+|baseProfile|class|content(?:Script|Style)Type|data-.+|focusable|id|p-id|role|t|tabindex|version|zoomAndPan)$/;

const SHAPE_SIZES = new Set(words("cx cy height r rx ry width x x1 x2 y y1 y2"));

type Transform = {
  /**
   * The most that it can enlarge a shape. Not less than 1, because a browser
   * ignores a transform with a wrong count of numbers.
   */
  scale: number;
  /** It has only quarter turns, and the same scale in each direction. */
  isStraight: boolean;
};

/** What an element gets from its parents. */
type Inherited = Transform & { stroke: number; font: number; hasStroke: boolean; hasClip: boolean };

const DEFAULTS: Inherited = { scale: 1, isStraight: true, stroke: 1, font: 16, hasStroke: false, hasClip: false };

type Value = { name: string; value: string; isAttribute: boolean };

/** The attributes of an element that a browser reads, with the declarations of its `style`. */
function valuesOf(element: Element): Value[] {
  return Array.from(element.attributes).flatMap(({ name, localName, namespaceURI, value }): Value[] => {
    if (namespaceURI !== null) {
      const isRead = (namespaceURI === XLINK && localName === "href") || (namespaceURI === XML && localName !== "space");
      return isRead ? [{ name: localName, value, isAttribute: true }] : [];
    }
    if (name !== "style") {
      return [{ name, value, isAttribute: true }];
    }
    return value.split(";").filter((part) => part.trim() !== "").map((part) => {
      const [property = "", ...rest] = part.split(":");
      return { name: property.trim(), value: rest.join(":").trim(), isAttribute: false };
    });
  });
}

/** Undefined when a browser cannot read it. */
function readTransform(transform: string): Transform | undefined {
  if (!TRANSFORM.test(transform)) {
    return undefined;
  }
  let scale = 1;
  let isStraight = true;
  for (const [, name, list] of transform.matchAll(/([a-z]+)\s*\(([^()]*)/g)) {
    const numbers = readNumbers(list!);
    if (numbers === undefined) {
      return undefined;
    }
    if (name === "matrix" || name === "scale") {
      scale *= Math.max(1, Math.hypot(...numbers.slice(0, 4)));
    }
    const [a, b = a, c, d] = numbers;
    if (name === "matrix") {
      isStraight &&= a === d && b === -c! && (a === 0 || b === 0);
    } else if (name === "scale") {
      isStraight &&= a === b;
    } else if (name === "rotate") {
      isStraight &&= QUARTER_TURNS.includes(Math.abs(a!));
    }
  }
  return { scale, isStraight };
}

/** The shorter side of the picture, in the units of its shapes. */
function sideOf(root: Element): number | undefined {
  const viewBox = root.getAttribute("viewBox");
  if (viewBox === null) {
    const hasOwnSize = ["width", "height"].every((name) => OWN_SIZE.test(root.getAttribute(name) ?? ""));
    return hasOwnSize ? SIDE_WITH_NO_VIEW_BOX : undefined;
  }
  const [, , , width, height] = VIEW_BOX.exec(viewBox) ?? [];
  return width === undefined ? undefined : Math.min(Number(width), Number(height));
}

/** The root of the page must be an `svg` of the namespace `SVG`. */
export function isSimpleSvg(page: XMLDocument): boolean {
  const all = page.querySelectorAll("*");
  const root = page.documentElement;
  const side = sideOf(root);
  if (
    side === undefined
    || all.length > LIMITS.elements
    || page.querySelectorAll("text, tspan").length > LIMITS.texts
    || page.querySelectorAll("stop").length > LIMITS.stops
    || DRAWN_NAMESPACES.some((namespace) => page.getElementsByTagNameNS(namespace, "*").length > 0)
    || page.querySelector(COSTLY_CLIP) !== null
    || Array.from(page.querySelectorAll("text"), (text) => text.textContent).join("").length > LIMITS.characters
  ) {
    return false;
  }

  const inherited = new Map<Element | null, Inherited>([[null, DEFAULTS]]);
  const fontLists = new Set<string>();
  let layers = 0;
  let clips = 0;
  let gradientUses = 0;
  let hasEvenOdd = false;
  let hasCaps = false;
  let crossings = 0;
  let squaredCrossings = 0;
  let caps = 0;
  const addCrossings = (count: number): void => {
    crossings += count;
    squaredCrossings += count ** 2;
  };

  for (const element of all) {
    if (element.namespaceURI !== SVG) {
      continue;
    }
    const isShape = SHAPES.has(element.localName);
    const isText = element.localName === "text" || element.localName === "tspan";
    const isKnown = isShape || OTHER_ELEMENTS.has(element.localName) || element === root;
    const parent = inherited.get(element.parentElement);
    if (!isKnown || parent === undefined) {
      return false;
    }
    const values = valuesOf(element);
    const valuesFor = (property: string): string[] =>
      values.filter(({ name }) => name === property).map(({ value }) => value);
    // The largest sizes, so it does not matter which value a browser uses.
    const largest = (property: string, start: number): number =>
      Math.max(start, ...valuesFor(property).map((value) => Number.parseFloat(value)));
    const transform = readTransform(element.getAttribute("transform") ?? "") ?? DEFAULTS;
    const own: Inherited = {
      scale: parent.scale * transform.scale,
      isStraight: parent.isStraight && transform.isStraight,
      stroke: largest("stroke-width", parent.stroke),
      font: largest("font-size", parent.font),
      hasStroke: parent.hasStroke || valuesFor("stroke").some((value) => value !== "none"),
      hasClip: parent.hasClip || valuesFor("clip-path").some((value) => value !== "none"),
    };
    inherited.set(element, own);

    const fits = (size: number, limit: number): boolean => size * own.scale <= side * limit;
    if (isShape && own.hasStroke && !fits(own.stroke, MAX_STROKE_SIZE)) {
      return false;
    }
    // The outline of one glyph can have thousands of points. With a stroke, a clip, a flat scale or a turn, also of
    // 0.001 degrees, the draw of 150 glyphs can take seconds.
    if (isText && (own.hasStroke || own.hasClip || !own.isStraight || !fits(own.font, MAX_FONT_SIZE))) {
      return false;
    }

    const isSimpleValue = ({ name, value, isAttribute }: Value): boolean => {
      if (isShape && isAttribute) {
        if (name === "d") {
          const path = measurePath(value);
          addCrossings(path?.crossings ?? 0);
          caps += path?.caps ?? 0;
          return path !== undefined && fits(path.size, MAX_SHAPE_SIZE);
        }
        if (name === "points") {
          const numbers = readNumbers(value);
          addCrossings((numbers?.length ?? 0) / 2);
          return numbers?.every((number) => fits(Math.abs(number), MAX_SHAPE_SIZE)) === true;
        }
        if (SHAPE_SIZES.has(name)) {
          // 100% is a whole side of the picture, also when it is the longer one.
          const size = value.endsWith("%") ? side : Math.abs(Number.parseFloat(value));
          return SHAPE_SIZE.test(value) && fits(size, MAX_SHAPE_SIZE);
        }
      }
      if (name === "transform" || name === "gradientTransform") {
        return isAttribute && readTransform(value) !== undefined;
      }
      if (name === "font-family") {
        fontLists.add(value);
      }
      hasEvenOdd ||= name === "fill-rule" && value === "evenodd";
      hasCaps ||= name === "stroke-linecap" && value !== "butt";
      layers += name === "opacity" && value !== "1" ? 1 : 0;
      clips += name === "clip-path" && value !== "none" ? 1 : 0;
      // A gradient on a text needs a buffer for each text, and a group gives its paint to the texts in it.
      const hasGradient = isShape && (name === "fill" || name === "stroke") && REFERENCE.test(value);
      gradientUses += hasGradient ? 1 : 0;
      return hasGradient
        || PROPERTIES.get(name)?.test(value) === true
        || (isAttribute && (INERT.test(name) || ATTRIBUTES.get(name)?.test(value) === true));
    };
    if (!values.every(isSimpleValue)) {
      return false;
    }
  }

  return fontLists.size <= LIMITS.fontLists
    && layers <= LIMITS.layers
    && clips <= LIMITS.clips
    && gradientUses <= LIMITS.gradientUses
    && crossings + caps <= LIMITS.pathCost
    && ((!hasEvenOdd && clips === 0) || squaredCrossings <= MAX_SQUARED_CROSSINGS)
    && (!hasCaps || caps <= MAX_CAPS);
}
