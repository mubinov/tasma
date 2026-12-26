import { describe, expect, it } from "vitest";
import { isSimpleSvg } from "../../src/lib/simple-svg";

const NS = "xmlns=\"http://www.w3.org/2000/svg\" xmlns:xlink=\"http://www.w3.org/1999/xlink\"";
const XHTML = "xmlns=\"http://www.w3.org/1999/xhtml\"";

function isSimple(content: string, attributes = "viewBox=\"0 0 24 24\""): boolean {
  const page = new DOMParser().parseFromString(`<svg ${NS} ${attributes}>${content}</svg>`, "image/svg+xml");
  expect(page.querySelector("parsererror")).toBeNull();
  return isSimpleSvg(page);
}

const path = (d: string, more = "") => `<path d="${d}" ${more}/>`;
const gradient = (content = "<stop offset=\"5%\" stop-color=\"#fff\" stop-opacity=\".5\"/>", more = "") =>
  `<linearGradient id="a" gradientUnits="userSpaceOnUse" x1="0" x2="24" gradientTransform="rotate(90)" ${more}>${content}</linearGradient>`;

describe("an SVG is simple with", () => {
  it.each([
    ["an icon", path("M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10-1.5.5-3 .5z", "fill-rule=\"evenodd\" clip-rule=\"evenodd\" fill=\"currentColor\""), "width=\"1em\" height=\"1em\" viewBox=\"0 0 24 24\" fill=\"none\" class=\"icon\" role=\"img\" aria-hidden=\"true\" data-name=\"cart\""],
    ["each shape", "<circle cx=\"50%\" cy=\"9\" r=\"5\"/><ellipse rx=\"1e-3\" ry=\"50%\"/><line x1=\"1\" x2=\"100%\" stroke=\"#000\"/><polyline points=\"1,2 3,4\"/><polygon points=\" 1 2-3 4.5.5e-1 \"/><rect x=\".5\" y=\"-2px\" width=\"100%\" height=\"9\" rx=\"2\"/>"],
    ["the colors", `${"red #abc #aabbccdd rgb(1,2,3) rgba(1,2,3,.5) hsl(9,50%,50%)".split(" ").map((color) => `<g fill="${color}"/>`).join("")}<g fill="oklch(0.6 0.2 25 / 50%)"/>`],
    ["a gradient", `${gradient()}<radialGradient id="b" cx="50%" cy="99999" r="99999" xlink:href="#a"/>${path("M0 0h9", "fill=\"url(#a)\" stroke=\"url('#b')\"")}`],
    ["a clip of one rectangle", "<g clip-path=\"url(#c)\"><path/></g><defs><clipPath id=\"c\"><rect width=\"24\" height=\"24\" fill=\"white\" transform=\"translate(0 .5)\"/></clipPath></defs>"],
    ["translucent groups", "<g opacity=\"0.5\"><g opacity=\".5\"/></g>"],
    ["a badge", "<title>build: passing</title><linearGradient id=\"s\" x2=\"0\" y2=\"100%\"><stop offset=\"0\" stop-color=\"#bbb\" stop-opacity=\".1\"/></linearGradient><clipPath id=\"r\"><rect width=\"90\" height=\"20\" rx=\"3\" fill=\"#fff\"/></clipPath><g clip-path=\"url(#r)\"><rect width=\"90\" height=\"20\" fill=\"#555\"/><rect width=\"90\" height=\"20\" fill=\"url(#s)\"/></g><g text-anchor=\"middle\" font-family=\"Verdana,Geneva,DejaVu Sans,sans-serif\" text-rendering=\"geometricPrecision\" font-size=\"110\"><text aria-hidden=\"true\" x=\"195\" y=\"150\" fill=\"#010101\" fill-opacity=\".3\" transform=\"scale(.1)\" textLength=\"270\" lengthAdjust=\"spacing\">build</text><text font-weight=\"bold\">passing</text></g><g shape-rendering=\"crispEdges\"/>", "width=\"90\" height=\"20\" role=\"img\" aria-label=\"build: passing\""],
    ["the longest list of fonts, with each form of a name", "<g font-family=\"a-b,'b c' , &quot;d-e.f&quot;,G H I\"/>"],
    ["the style of an exporter", "<g style=\"fill:#d40000;fill-opacity:1;stroke:none;stroke-width:2px;stroke-dasharray:none;-inkscape-stroke:none;\"/>", "viewBox=\"0 0 24 24\" style=\"enable-background:new 0 0 24 24;\" enable-background=\"new    \" preserveAspectRatio=\"xMidYMid meet\" xml:space=\"preserve\""],
    ["the metadata of an exporter", "<title>Cart</title><desc>Icon</desc><metadata><rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\"><rdf:li rdf:resource=\"x\" onclick=\"y\"/></rdf:RDF></metadata><nv:view xmlns:nv=\"http://example.com/nv\" zoom=\"2\"/>"],
    ["texts and a gradient on a shape", `${gradient()}<rect width="9" height="9" fill="url(#a)"/><g fill="#fff" text-anchor="middle" font-family="'DejaVu Sans',Verdana" font-size="11"><text x="42" y="15">Orders<tspan font-weight="700" font-style="italic">12</tspan></text></g>`],
    ["an emoji", "<text y=\".9em\" font-size=\"90\">🛒</text>", "viewBox=\"0 0 100 100\""],
    ["the axis of a chart", "<g fill=\"none\" font-size=\"10\" font-family=\"sans-serif\" text-anchor=\"middle\"><path class=\"domain\" stroke=\"currentColor\" d=\"M0.5,6V0.5H620.5V6\"/><g class=\"tick\" opacity=\"1\" transform=\"translate(0.5,0)\"><line stroke=\"currentColor\" y2=\"6\"/><text fill=\"currentColor\" y=\"9\" dy=\"0.71em\">0.0</text></g></g>", "width=\"640\" height=\"40\" viewBox=\"0 0 640 40\""],
    ["the transforms", "<g transform=\" translate(0,24) scale(0.1,-0.1) \"><g transform=\"matrix(1 0 0 1 99999 5)\"><g transform=\"rotate(45 5 5)\"><path d=\"M99 99\"/></g></g></g>"],
  ])("%s", (_name, content, attributes?: string) => {
    expect(isSimple(content, attributes)).toBe(true);
  });
});

describe("an SVG is not simple with", () => {
  it.each([
    ["a style sheet", "<style>path{fill:red}</style>"],
    ["a copy", "<use href=\"#a\"/>"],
    ["an image", "<image href=\"a.png\"/>"],
    ["an SVG inside", "<svg/>"],
    ["an animation", "<path><animate attributeName=\"d\"/></path>"],
    ["HTML", `<foreignObject><p ${XHTML}/></foreignObject>`],
    ["HTML in the metadata", `<metadata><style ${XHTML}>*{filter:blur(9px)}</style></metadata>`],
    ["HTML that hides its own namespace", `<metadata><form ${XHTML}><input name="namespaceURI"/></form></metadata>`],
    ["MathML", "<math xmlns=\"http://www.w3.org/1998/Math/MathML\"/>"],
    ["an attribute that is not on the lists", "<g pathLength=\"9\"/>"],
    ["a stretch of the glyphs", "<text textLength=\"9\" lengthAdjust=\"spacingAndGlyphs\">a</text>"],
    ["a size of more than 100 percent", "<rect width=\"101%\"/>"],
    ["a size in a unit that depends on the font", "<rect width=\"1em\"/>"],
    ["a number that gets larger by its exponent", "<circle r=\"1e1\"/>"],
    ["points with a number that gets larger by its exponent", "<polygon points=\"1e1 1\"/>"],
    ["a transform with a number that gets larger by its exponent", "<g transform=\"scale(1e1)\"/>"],
    ["a transform in a style", "<g style=\"transform:scale(2)\"/>"],
    ["the size of a shape in a style", "<circle style=\"r:9\"/>"],
    ["a clip in the units of its target", "<clipPath clipPathUnits=\"objectBoundingBox\"><rect/></clipPath>"],
    ["an SVG element in an element of another language", "<metadata><x:a xmlns:x=\"http://example.com/x\"><g/></x:a></metadata>"],
    ["a stroke on a text", "<text stroke=\"red\">a</text>"],
    ["a stroke on a text from the parent", "<g style=\"stroke:red\"><text stroke=\"none\">a</text></g>"],
    ["a stroke on a part of a text", "<text>a<tspan stroke=\"#000\">b</tspan></text>"],
    ["a stroke in percent", "<path stroke-width=\"9%\"/>"],
    ["a list of fonts with no end of a string", "<text font-family=\"'a\"/>"],
    ["a list of fonts in a string that is cut", "<text style=\"font-family:'a;data-x:',b,c\"/>"],
    ["a list of more than 4 fonts", "<text font-family=\"a,b,c,d,e\"/>"],
    ["a part of a style that is an attribute only", "<g style=\"data-x:1\"/>"],
    ["a property that is not on the lists", "<g style=\"mix-blend-mode:multiply\"/>"],
    ["a part of a style with no name", "<g style=\"fill\"/>"],
    ["a filter", "<g filter=\"url(#a)\"/>"],
    ["a filter by a function", "<g style=\"filter:blur(9px)\"/>"],
    ["a mask from the parent", "<g mask=\"inherit\"/>"],
    ["dashes", "<path stroke-dasharray=\"1\"/>"],
    ["a reference with an escape", "<path fill=\"\\75 rl(#a)\"/>"],
    ["a reference with a quote in its id", "<path fill=\"url(&quot;#a'b&quot;)\"/>"],
    ["a reference with a space in its id", "<path fill=\"url(&quot;#a &quot;)\"/>"],
    ["a reference to other data", "<path fill=\"url(data:image/svg+xml,x)\"/>"],
    ["a gradient of another file", gradient("", "xlink:href=\"a.svg#a\"")],
    ["a gradient of another file, with another prefix", gradient("", "xmlns:b=\"http://www.w3.org/1999/xlink\" b:href=\"a.svg#a\"")],
    ["a gradient that repeats", gradient("", "spreadMethod=\"repeat\"")],
    ["a gradient on a text", `${gradient()}<text fill="url(#a)">a</text>`],
    ["a gradient on a group", `${gradient()}<g fill="url(#a)"><text>a</text></g>`],
    ["a clip of a path", "<clipPath><path/></clipPath>"],
    ["a clip of two shapes", "<clipPath><rect/><rect/></clipPath>"],
    ["a clip that is clipped", "<clipPath clip-path=\"url(#a)\"><rect/></clipPath>"],
    ["a clip of a rectangle that is clipped", "<clipPath><rect style=\"clip-path:url(#a)\"/></clipPath>"],
    ["a text with a clip", "<text clip-path=\"url(#a)\">a</text>"],
    ["a text in a clip of its parent", "<g style=\"clip-path:url(#a)\"><g clip-path=\"none\"><text>a</text></g></g>"],
    ["a clip on a part of a text", "<text>a<tspan clip-path=\"url(#a)\">b</tspan></text>"],
    ["a list of positions", "<text x=\"0 0 0\">abc</text>"],
    ["a language, which changes the fonts", "<text lang=\"ja\">abc</text>"],
    ["a language in the attribute of XML", "<text xml:lang=\"ja\">abc</text>"],
    ["a gradient in the linear color space", gradient("", "color-interpolation=\"linearRGB\"")],
    ["a cap that comes from another place", "<path stroke-linecap=\"inherit\"/>"],
    ["a long miter", "<path stroke-miterlimit=\"100\"/>"],
    ["a font size that multiplies", "<g font-size=\"900%\"/>"],
    ["the even-odd rule in another case", "<g fill-rule=\"EVENODD\"/>"],
    ["a skew, which can enlarge without limit", "<g transform=\"skewX(89.9)\"/>"],
    ["a weight of a font that is not bold or normal", "<text font-weight=\"650\">a</text>"],
    ["a path with an error", path("M0 0L")],
    ["a long run of smooth curves", path(`M0 0q0 9 0 0t${"0 9 0-9 ".repeat(150)}`)],
  ])("%s", (_name, content) => {
    expect(isSimple(content)).toBe(false);
  });
});

describe("a transform of a text", () => {
  const forms: [name: string, form: (transform: string) => string][] = [
    ["on the text", (transform) => `<text transform="${transform}">a</text>`],
    ["on a part of the text", (transform) => `<text>a<tspan transform="${transform}">b</tspan></text>`],
    ["on a parent", (transform) => `<g transform="${transform}"><g transform="scale(1)"><text>a</text></g></g>`],
  ];

  it.each(forms)("is simple with quarter turns and the same scale in each direction, %s", (_name, form) => {
    for (const transform of ["matrix(1 0 0 1 9 9)", "matrix(0,.5,-.5,0,9,9)", "scale(.1)", "scale(1 1) rotate(0) translate(4 40)", "rotate(-90)", "rotate(180 9 9) rotate(270)"]) {
      expect(isSimple(form(transform))).toBe(true);
    }
  });

  it.each(forms)("is not simple when it makes the text flat, %s", (_name, form) => {
    for (const transform of ["scale(1 .001)", "rotate(-40) scale(1 .001) rotate(23)", "scale(1) scale(.5,1)", "matrix(1 0 0 .5 0 0)", "matrix(1 .5 0 1 0 0)", "matrix(0 1 1 0 0 0)"]) {
      expect(isSimple(form(transform))).toBe(false);
    }
  });

  it.each(forms)("is not simple with any other turn, %s", (_name, form) => {
    for (const transform of ["rotate(45)", "rotate(90.001)", "rotate(-1e-3)", "rotate(999999990)", "matrix(0.6,0.8,-0.8,0.6,0,0)"]) {
      expect(isSimple(form(transform))).toBe(false);
    }
  });

  it("does not matter where no text is in it", () => {
    expect(isSimple("<g transform=\"rotate(45) scale(1 .001)\"><rect/></g><text>a</text>")).toBe(true);
  });
});

describe("the limits", () => {
  it("accept what is as large as the limit", () => {
    expect(isSimple(`<text>a</text><desc>${"a".repeat(5000)}</desc>`)).toBe(true);
  });

  const lines = (count: number) => path(`M0 0h${"1 ".repeat(count - 1)}`);

  it.each<[name: string, limit: number, content: (count: number) => string]>([
    ["elements", 200, (count) => "<g/>".repeat(count - 1)],
    ["characters of text", 150, (count) => `<text>${"a".repeat(100)}</text><text>${"a".repeat(count - 100)}</text>`],
    ["texts and parts of a text", 30, (count) => `<text>${"<tspan>a</tspan>".repeat(9)}</text>${"<text>a</text>".repeat(count - 10)}`],
    ["lists of fonts", 5, (count) => Array.from({ length: count }, (_, index) => `<g font-family="F${String(index)}"/>`).join("")],
    ["translucent groups", 30, (count) => `<g opacity="1"/><g style="opacity:.5"/>${"<g opacity=\"50%\"/>".repeat(count - 1)}`],
    ["clips", 5, (count) => `<g clip-path="none"/><g style="clip-path:url(#a)"/>${"<g clip-path=\"url(#a)\"/>".repeat(count - 1)}`],
    ["colors of a gradient", 50, (count) => gradient("<stop/>".repeat(count))],
    ["uses of a gradient", 50, (count) => `<rect fill="url(#a)" stroke="url(#a)"/>${"<rect style=\"fill:url(#a)\"/>".repeat(count - 2)}`],
    ["lines in all shapes", 2000, (count) => `${lines(count - 900)}<polygon points="${"1 1 ".repeat(900)}"/>`],
    ["lines of curves", 2000, (count) => `${path(`M0 0${"c0 1 1 1 1 0".repeat(600)}`)}${lines(count - 1801)}`],
    ["moves with nothing after them", 2000, (count) => path("m0 0".repeat(count))],
    ["lines in one path with the even-odd rule of its parent", 400, (count) => `<g style="fill-rule:evenodd">${lines(count + 1)}</g>`],
    ["lines in one path under a clip", 400, (count) => `<g clip-path="url(#a)">${lines(count + 1)}</g>`],
  ])("allow as many %s as the limit: %i", (_name, limit, content) => {
    expect(isSimple(content(limit))).toBe(true);
    expect(isSimple(content(limit + 1))).toBe(false);
  });

  it("allow more lines in many paths than in one, with the even-odd rule or under a clip", () => {
    for (const more of ["fill-rule=\"evenodd\"", "clip-path=\"url(#a)\""]) {
      expect(isSimple(`<g ${more}/>${lines(101).repeat(16)}`)).toBe(true);
      expect(isSimple(`<g ${more}/>${lines(101).repeat(17)}`)).toBe(false);
    }
    expect(isSimple(`<g fill-rule="nonzero" clip-path="none"/>${lines(401)}`)).toBe(true);
  });

  it.each([
    ["100 times the shorter side of the viewBox", "viewBox=\"0, 0 , 900 24\"", 2400],
    ["100,000 with no viewBox", "width=\"9\" height=\"9\"", 100_000],
  ])("allow a number of a shape of %s", (_name, attributes, limit) => {
    const shapes: ((size: string) => string)[] = [
      (size) => path(`M0 0h${size}`),
      (size) => path(`M0 0a${size} ${size} 0 0 1 1 1`),
      (size) => `<polygon points="0 0 9-${size}"/>`,
      ...["cx", "cy", "height", "r", "rx", "ry", "width", "x", "x1", "x2", "y", "y1", "y2"].map((name) => (size: string) => `<rect ${name}="-${size}"/>`),
    ];

    for (const shape of shapes) {
      expect(isSimple(shape(String(limit)), attributes)).toBe(true);
      expect(isSimple(shape(`${String(limit)}.5`), attributes)).toBe(false);
    }
  });

  it("count 100 percent as the whole picture", () => {
    const rect = (scale: number) => `<rect width="100%" transform="scale(${String(scale)})"/>`;

    expect(isSimple(rect(100), "viewBox=\"0 0 900 900\"")).toBe(true);
    expect(isSimple(rect(101), "viewBox=\"0 0 900 900\"")).toBe(false);
  });

  it("are not for the positions of a text", () => {
    expect(isSimple("<text x=\"99999\" dy=\"99em\">a</text>")).toBe(true);
  });

  it("include the transforms of the shape and of its parents", () => {
    const shape = (size: number, transform: string) => `<g transform="scale(2)"><g/><circle r="${String(size)}" transform="${transform}"/></g>`;

    expect(isSimple(shape(400, "matrix(0 3 0 0 0 0)"))).toBe(true);
    expect(isSimple(shape(401, "matrix(0 3 0 0 0 0)"))).toBe(false);
    expect(isSimple(shape(401, "scale(1 3)"))).toBe(false);
    expect(isSimple(shape(1200, "scale(.001)"))).toBe(true);
    // A browser ignores a transform that is wrong.
    expect(isSimple(shape(1201, "scale(.001) scale()"))).toBe(false);
    expect(isSimple(shape(400, "scale(3.5.5)"))).toBe(false);
  });

  it.each([
    ["the width of a stroke", "<path stroke=\"red\" stroke-width=\"12\"/>", "<path stroke=\"red\" stroke-width=\"12.5\"/>"],
    ["the size of a font", "<text style=\"font-size:24px\"/>", "<text style=\"font-size:24.5px\"/>"],
    ["the font of a part of a text", "<text><tspan font-size=\"24\"/></text>", "<text><tspan font-size=\"24.5\"/></text>"],
    ["a stroke of the parent, with the scale of the shape", "<g stroke=\"red\" stroke-width=\"2\"><path transform=\"scale(6)\"/></g>", "<g stroke=\"red\" stroke-width=\"2.5\"><path transform=\"scale(6)\"/></g>"],
    ["a font of the parent, with the scale of the text", "<g font-size=\"20\"><text transform=\"scale(1.2)\"/></g>", "<g font-size=\"20\"><text transform=\"scale(1.3)\"/></g>"],
    ["the default width of a stroke", "<path stroke=\"red\" transform=\"scale(12)\"/>", "<path stroke=\"red\" transform=\"scale(12.5)\"/>"],
    ["the default size of a font", "<text transform=\"scale(1.5)\"/>", "<text transform=\"scale(1.6)\"/>"],
    ["a size of the parent, when the own one is smaller", "<g font-size=\"24\"><text font-size=\"9\"/></g>", "<g font-size=\"25\"><text font-size=\"9\"/></g>"],
  ])("allow a stroke of half the shorter side, and a font of all of it: %s", (_name, atLimit, overLimit) => {
    expect(isSimple(atLimit)).toBe(true);
    expect(isSimple(overLimit)).toBe(false);
  });

  it("do not count the size of a stroke or a font where nothing is drawn with it", () => {
    expect(isSimple("<g font-size=\"900\" stroke-width=\"900\"><g transform=\"scale(9)\"/></g><path font-size=\"900\" stroke-width=\"900\"/><text stroke-width=\"900\">a</text>")).toBe(true);
  });

  it("need the size of a picture with no viewBox in points, so that one unit is one point at the zoom 100%", () => {
    expect(isSimple("", "width=\"24\" height=\"1.5px\"")).toBe(true);
    for (const attributes of ["", "width=\"24\"", "width=\"1vw\" height=\"24\"", "width=\"24\" height=\"100%\"", "width=\"24\" height=\".5\""]) {
      expect(isSimple("", attributes)).toBe(false);
    }
  });

  it("do not accept a size in the style of the picture, which replaces its own size", () => {
    expect(isSimple("", "width=\"1\" height=\"1\" style=\"width:800px;height:800px\"")).toBe(false);
  });

  it.each([
    ["with two commas", "0,,0 999999999 999999999"],
    ["with another kind of space", "0\u00a00 999999999 999999999"],
    ["with five numbers", "1.2.3 4 999999999 999999999"],
    ["with a negative size", "0 0 -999999999 -999999999"],
    ["with three numbers", "0 0 999999999"],
    ["with a space at its start", "\u00a00 0 9999 9999"],
  ])("do not take the size of a viewBox that a browser ignores: %s", (_name, viewBox) => {
    expect(isSimple("", `viewBox="${viewBox}"`)).toBe(false);
  });

  it("do not accept a viewBox with a space around it, whose size is not read", () => {
    expect(isSimple("", "viewBox=\" 0 0 1 1\"")).toBe(false);
    expect(isSimple("", "viewBox=\"0 0 1 1\n\"")).toBe(false);
  });

  it.each(["none", "xMinYMin slice"])("do not accept a picture whose sides can have a larger scale: %s", (value) => {
    expect(isSimple("", `viewBox="0 0 24 24" preserveAspectRatio="${value}"`)).toBe(false);
  });

  it("allow 100 starts and ends of a shape in all paths together, when a cap can be drawn at each one", () => {
    const paths = (count: number, more: string) => `${path(`M0 0${"h0z".repeat(49)}`)}<g ${more}/>${path(`M0 0${"m0 0h1e-9".repeat(count - 51)}`)}`;

    for (const cap of ["stroke-linecap=\"round\"", "style=\"stroke-linecap:square\""]) {
      expect(isSimple(paths(100, cap))).toBe(true);
      expect(isSimple(paths(101, cap))).toBe(false);
    }
    expect(isSimple(paths(400, "stroke-linecap=\"butt\""))).toBe(true);
  });
});
