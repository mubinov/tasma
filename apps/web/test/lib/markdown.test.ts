import type { Heading, Paragraph, PhrasingContent, Root, RootContent } from "mdast";
import type { ExtraProps } from "react-markdown";
import { describe, expect, it } from "vitest";
import {
  hiddenHost,
  markdownUrl,
  mermaidSource,
  namesFile,
  rehypeFileLinks,
  rehypeLinkText,
  remarkImagesAsLinks,
  remarkRawAsSource,
  remarkSoftBreaks,
  remarkTaskHeadings,
  showsUrl,
  withMetadataBlock,
  type HeadingBase,
} from "../../src/lib/markdown";

function heading(depth: Heading["depth"], ...children: (PhrasingContent | string)[]): Heading {
  return {
    type: "heading",
    depth,
    children: children.map((child) => (typeof child === "string" ? { type: "text", value: child } : child)),
  };
}

function root(...children: RootContent[]): Root {
  return { type: "root", children };
}

function rankHeadings(options: Parameters<typeof remarkTaskHeadings>[0], ...children: RootContent[]): Root {
  const tree = root(...children);
  remarkTaskHeadings(options)(tree);
  return tree;
}

function tagsOf(tree: Root): unknown[] {
  return tree.children.map((node) => node.data?.hName);
}

type HastElement = NonNullable<ExtraProps["node"]>;

function element(tagName: string, className: string[] | undefined, ...children: HastElement["children"]): HastElement {
  return { type: "element", tagName, properties: className === undefined ? {} : { className }, children };
}

function codeBlock(className: string[] | undefined, value: string): HastElement {
  return element("pre", undefined, element("code", className, { type: "text", value }));
}

describe("the leading heading equal to the title", () => {
  it("is dropped, ignoring case and the spaces at both ends", () => {
    const tree = rankHeadings({ base: 2, title: "Garden: Watering" }, heading(1, "  garden: WATERING "), heading(2, "Goal"));

    expect(tree.children).toEqual([expect.objectContaining({ depth: 2 })]);
  });

  it("is compared by the text of all its children", () => {
    const tree = rankHeadings(
      { base: 2, title: "Garden: watering schedule" },
      heading(1, "Garden: ", { type: "inlineCode", value: "watering" }, { type: "break" }, { type: "emphasis", children: [{ type: "text", value: " schedule" }] }),
    );

    expect(tree.children).toEqual([]);
  });

  it.each([
    { name: "an H1 that is not the first node", children: [heading(2, "Goal"), heading(1, "Title")] },
    { name: "a first H2 equal to the title", children: [heading(2, "Title")] },
    { name: "a first H1 with other text", children: [heading(1, "Other")] },
    {
      name: "a first H1 whose other content is a footnote reference",
      children: [heading(1, "Title", { type: "footnoteReference", identifier: "t" })],
    },
    {
      name: "a first H1 whose other content is an image",
      children: [heading(1, "Title", { type: "image", url: "https://example.com/a.png", alt: "" })],
    },
    {
      name: "a first H1 whose other content is an image reference",
      children: [heading(1, "Title", { type: "imageReference", identifier: "a", referenceType: "full", alt: "" })],
    },
    {
      name: "a first H1 that is a link with the title as its text",
      children: [heading(1, { type: "link", url: "https://example.com/doc", children: [{ type: "text", value: "Title" }] })],
    },
    {
      name: "a first H1 that is a link reference with the title as its text",
      children: [
        heading(1, { type: "linkReference", identifier: "d", referenceType: "full", children: [{ type: "text", value: "Title" }] }),
      ],
    },
    {
      name: "a first H1 whose text is raw HTML",
      children: [heading(1, { type: "html", value: "Title" })],
    },
  ])("keeps $name", ({ children }) => {
    const tree = rankHeadings({ base: 2, title: "Title" }, ...children);

    expect(tree.children).toHaveLength(children.length);
  });

  it("is kept when no title is given", () => {
    const tree = rankHeadings({ base: 2 }, heading(1, "Title"));

    expect(tree.children).toHaveLength(1);
  });
});

describe("the heading tags", () => {
  it.each<{ name: string; base: HeadingBase; depths: Heading["depth"][]; tags: string[] }>([
    { name: "H2 and H3 with base 2", base: 2, depths: [2, 3], tags: ["h2", "h3"] },
    { name: "H1 and H3 with base 2, with no skipped level", base: 2, depths: [1, 3], tags: ["h2", "h3"] },
    { name: "H2 and H3 with base 4", base: 4, depths: [2, 3], tags: ["h4", "h5"] },
    { name: "a repeated depth", base: 2, depths: [2, 3, 2, 3], tags: ["h2", "h3", "h2", "h3"] },
    {
      name: "six distinct depths with base 2, stopping at h6",
      base: 2,
      depths: [1, 2, 3, 4, 5, 6],
      tags: ["h2", "h3", "h4", "h5", "h6", "h6"],
    },
  ])("follow the nesting of the source depths: $name", ({ base, depths, tags }) => {
    const tree = rankHeadings({ base }, ...depths.map((depth) => heading(depth, "Heading")));

    expect(tagsOf(tree)).toEqual(tags);
  });

  it.each<{ name: string; base: HeadingBase; depths: Heading["depth"][]; tags: string[] }>([
    { name: "a first heading deeper than a later one starts at the base", base: 2, depths: [3, 2, 3], tags: ["h2", "h2", "h3"] },
    { name: "a heading two ranks under the one before it", base: 2, depths: [1, 3, 2], tags: ["h2", "h3", "h3"] },
    { name: "a first heading deeper than a later one with base 4", base: 4, depths: [4, 2], tags: ["h4", "h4"] },
    { name: "a later sibling of a heading at the base", base: 2, depths: [3, 4, 3, 2], tags: ["h2", "h3", "h2", "h2"] },
  ])("skip no level: $name", ({ base, depths, tags }) => {
    const tree = rankHeadings({ base }, ...depths.map((depth) => heading(depth, "Heading")));

    expect(tagsOf(tree)).toEqual(tags);
  });

  it("carry the source depth as data-level", () => {
    const tree = rankHeadings({ base: 4 }, heading(1, "One"), heading(3, "Three"));

    expect(tree.children.map((node) => node.data?.hProperties)).toEqual([{ dataLevel: 1 }, { dataLevel: 3 }]);
  });

  it("rank a heading inside a block with the others", () => {
    const quoted = heading(4, "Quoted");
    rankHeadings({ base: 2 }, heading(2, "Goal"), { type: "blockquote", children: [quoted] });

    expect(quoted.data).toEqual({ hName: "h3", hProperties: { dataLevel: 4 } });
  });

  it("start again at the base in each footnote, and continue the text after it", () => {
    const noteHeading = heading(4, "Note");
    const noteSubheading = heading(5, "Detail");
    const secondNoteHeading = heading(3, "Other note");
    const tree = rankHeadings(
      { base: 2 },
      heading(2, "Goal"),
      heading(3, "Part"),
      { type: "footnoteDefinition", identifier: "1", children: [noteHeading, noteSubheading] },
      heading(4, "Detail of the part"),
      { type: "blockquote", children: [{ type: "footnoteDefinition", identifier: "2", children: [secondNoteHeading] }] },
    );

    expect(tagsOf(tree)).toEqual(["h2", "h3", undefined, "h4", undefined]);
    expect([noteHeading, noteSubheading, secondNoteHeading].map((node) => node.data?.hName)).toEqual(["h2", "h3", "h2"]);
  });

  it("of the text do not change for the depths in a footnote", () => {
    const tree = rankHeadings(
      { base: 2 },
      heading(1, "A"),
      heading(3, "B"),
      heading(4, "C"),
      { type: "footnoteDefinition", identifier: "x", children: [heading(2, "X")] },
      heading(3, "D"),
    );

    expect(tagsOf(tree)).toEqual(["h2", "h3", "h4", undefined, "h3"]);
  });
});

describe("raw HTML", () => {
  function showRawAsSource(...children: RootContent[]): Root {
    const tree = root(...children);
    remarkRawAsSource()(tree);
    return tree;
  }

  it("in flow becomes a code block with the same text", () => {
    const tree = showRawAsSource({ type: "html", value: "<div>hi</div>" });

    expect(tree.children).toEqual([{ type: "code", value: "<div>hi</div>" }]);
  });

  it("in a phrase becomes inline code with the same text", () => {
    const tree = showRawAsSource({ type: "paragraph", children: [{ type: "text", value: "a " }, { type: "html", value: "<b>" }] });

    expect(tree.children).toEqual([
      { type: "paragraph", children: [{ type: "text", value: "a " }, { type: "inlineCode", value: "<b>" }] },
    ]);
  });

  it("is found inside nested blocks, in flow and in a phrase", () => {
    const tree = showRawAsSource({
      type: "blockquote",
      children: [
        { type: "html", value: "<img src=x onerror=alert(1)>" },
        { type: "paragraph", children: [{ type: "emphasis", children: [{ type: "html", value: "<i>" }] }] },
      ],
    });

    expect(tree.children).toEqual([
      {
        type: "blockquote",
        children: [
          { type: "code", value: "<img src=x onerror=alert(1)>" },
          { type: "paragraph", children: [{ type: "emphasis", children: [{ type: "inlineCode", value: "<i>" }] }] },
        ],
      },
    ]);
  });

  it("keeps the source position of the node it replaces", () => {
    const position = { start: { line: 1, column: 1 }, end: { line: 1, column: 6 } };
    const tree = showRawAsSource({ type: "html", value: "<hr/>", position });

    expect(tree.children[0]?.position).toEqual(position);
  });
});

describe("an image", () => {
  function replaceImages(...children: PhrasingContent[]): Root {
    const tree = root({ type: "paragraph", children });
    remarkImagesAsLinks()(tree);
    return tree;
  }

  function paragraphChildren(tree: Root): unknown {
    return tree.children[0]?.type === "paragraph" ? tree.children[0].children : undefined;
  }

  it("with an http or https source becomes a link named by its alt text", () => {
    const tree = replaceImages(
      { type: "image", url: "https://example.com/a.png", alt: "a chart" },
      { type: "image", url: "http://example.com/b.png", alt: "" },
      { type: "image", url: "http://example.com/c.png" },
    );

    expect(paragraphChildren(tree)).toEqual([
      { type: "link", url: "https://example.com/a.png", children: [{ type: "text", value: "a chart" }] },
      { type: "link", url: "http://example.com/b.png", children: [{ type: "text", value: "http://example.com/b.png" }] },
      { type: "link", url: "http://example.com/c.png", children: [{ type: "text", value: "http://example.com/c.png" }] },
    ]);
  });

  it.each(["chart.png", "http:/chart.png", "data:image/png;base64,AAAA", "mailto:someone@example.com"])(
    "from %s becomes its alt text",
    (url) => {
      const tree = replaceImages({ type: "image", url, alt: "a chart" }, { type: "image", url });

      expect(paragraphChildren(tree)).toEqual([
        { type: "text", value: "a chart" },
        { type: "text", value: "" },
      ]);
    },
  );

  it("inside a link or a link reference becomes its alt text, at any depth", () => {
    const tree = replaceImages(
      {
        type: "link",
        url: "https://example.com/report",
        children: [
          { type: "strong", children: [{ type: "image", url: "https://example.com/a.png", alt: "a chart" }] },
          { type: "image", url: "https://example.com/b.png", alt: "" },
          { type: "image", url: "chart.png", alt: "local" },
          { type: "image", url: "chart.png" },
        ],
      },
      {
        type: "linkReference",
        identifier: "report",
        referenceType: "full",
        children: [{ type: "image", url: "https://example.com/c.png", alt: "another" }],
      },
    );

    expect(paragraphChildren(tree)).toEqual([
      {
        type: "link",
        url: "https://example.com/report",
        children: [
          { type: "strong", children: [{ type: "text", value: "a chart" }] },
          { type: "text", value: "" },
          { type: "text", value: "local" },
          { type: "text", value: "" },
        ],
      },
      { type: "linkReference", identifier: "report", referenceType: "full", children: [{ type: "text", value: "another" }] },
    ]);
  });

  it("reference takes the source of its first definition, found anywhere in the text", () => {
    const tree = root(
      {
        type: "paragraph",
        children: [
          { type: "imageReference", identifier: "chart", referenceType: "full", alt: "a chart" },
          { type: "imageReference", identifier: "missing", referenceType: "full", alt: "lost" },
        ],
      },
      { type: "blockquote", children: [{ type: "definition", identifier: "chart", url: "https://example.com/a.png" }] },
      { type: "definition", identifier: "chart", url: "https://example.com/b.png" },
    );
    remarkImagesAsLinks()(tree);

    expect(paragraphChildren(tree)).toEqual([
      { type: "link", url: "https://example.com/a.png", children: [{ type: "text", value: "a chart" }] },
      { type: "imageReference", identifier: "missing", referenceType: "full", alt: "lost" },
    ]);
  });
});

describe("a soft line break", () => {
  function text(value: string): PhrasingContent {
    return { type: "text", value };
  }

  const lineBreak: PhrasingContent = { type: "break" };

  function breakLines(...children: RootContent[]): Root {
    const tree = root(...children);
    remarkSoftBreaks()(tree);
    return tree;
  }

  it.each(["\n", "\r\n", "\r"])("%j becomes a break between the two parts of the text", (ending) => {
    const tree = breakLines({ type: "paragraph", children: [text(`a${ending}b`)] });

    expect(tree.children).toEqual([{ type: "paragraph", children: [text("a"), lineBreak, text("b")] }]);
  });

  it("at the start or the end of a text gives no empty text", () => {
    const tree = breakLines({ type: "paragraph", children: [text("\nb"), { type: "strong", children: [text("a\n")] }] });

    expect(tree.children).toEqual([
      { type: "paragraph", children: [lineBreak, text("b"), { type: "strong", children: [text("a"), lineBreak] }] },
    ]);
  });

  it("becomes a break at each line ending of one text", () => {
    const tree = breakLines({ type: "paragraph", children: [text("a\nb\r\n\rc")] });

    expect(tree.children).toEqual([
      { type: "paragraph", children: [text("a"), lineBreak, text("b"), lineBreak, lineBreak, text("c")] },
    ]);
  });

  it("becomes a break inside a strong, a link, a list item and a block quote", () => {
    const tree = breakLines(
      {
        type: "paragraph",
        children: [
          { type: "strong", children: [text("a\nb")] },
          { type: "link", url: "https://example.com", children: [text("c\nd")] },
        ],
      },
      {
        type: "list",
        children: [{ type: "listItem", children: [{ type: "paragraph", children: [text("e\nf")] }] }],
      },
      { type: "blockquote", children: [{ type: "paragraph", children: [text("g\nh")] }] },
    );

    expect(tree.children).toEqual([
      {
        type: "paragraph",
        children: [
          { type: "strong", children: [text("a"), lineBreak, text("b")] },
          { type: "link", url: "https://example.com", children: [text("c"), lineBreak, text("d")] },
        ],
      },
      {
        type: "list",
        children: [{ type: "listItem", children: [{ type: "paragraph", children: [text("e"), lineBreak, text("f")] }] }],
      },
      { type: "blockquote", children: [{ type: "paragraph", children: [text("g"), lineBreak, text("h")] }] },
    ]);
  });

  it("becomes a break in a text and in the strong that follows it", () => {
    const tree = breakLines({
      type: "paragraph",
      children: [text("a\n"), { type: "strong", children: [text("b\nc")] }, text("d")],
    });

    expect(tree.children).toEqual([
      {
        type: "paragraph",
        children: [text("a"), lineBreak, { type: "strong", children: [text("b"), lineBreak, text("c")] }, text("d")],
      },
    ]);
  });

  it("stays in code, inline code and raw HTML", () => {
    const tree = breakLines(
      { type: "code", value: "a\nb" },
      { type: "html", value: "<div>\n</div>" },
      { type: "paragraph", children: [{ type: "inlineCode", value: "c\nd" }, { type: "html", value: "<b\n>" }] },
    );

    expect(tree.children).toEqual([
      { type: "code", value: "a\nb" },
      { type: "html", value: "<div>\n</div>" },
      { type: "paragraph", children: [{ type: "inlineCode", value: "c\nd" }, { type: "html", value: "<b\n>" }] },
    ]);
  });

  it("leaves a text with no line ending as the same node", () => {
    const plain = text("a b");
    const paragraph: Paragraph = { type: "paragraph", children: [plain] };

    breakLines(paragraph);

    expect(paragraph.children[0]).toBe(plain);
  });
});

describe("a URL", () => {
  it.each([
    { url: "https://example.com/a?b#c", href: "https://example.com/a?b#c" },
    { url: "http://%5B::1%5D:8080/a", href: "http://[::1]:8080/a" },
    { url: "https://someone@%5b2001:db8::1%5d/a", href: "https://someone@[2001:db8::1]/a" },
    { url: "https://example.com/%5Bx%5D", href: "https://example.com/%5Bx%5D" },
    { url: "http://example.com", href: "http://example.com/" },
    { url: "HTTPS://EXAMPLE.COM", href: "https://example.com/" },
    { url: "https:\\\\example.com/a", href: "https://example.com/a" },
    { url: "http:\\/example.com/a", href: "http://example.com/a" },
    { url: "mailto:someone@example.com", href: "mailto:someone@example.com" },
    { url: "vscode://file/Users/x/proj/a.ts:3", href: "vscode://file/Users/x/proj/a.ts:3" },
    { url: "zed://file/Users/x/proj/a.ts", href: "zed://file/Users/x/proj/a.ts" },
    { url: "tasma://task/AB-1", href: "tasma://task/AB-1" },
    { url: "http://%5B::1%5D:8278/task/AB-1", href: "http://[::1]:8278/task/AB-1" },
  ])("of a link is kept as its absolute form when its scheme is allowed: $url", ({ url, href }) => {
    expect(markdownUrl(url)).toBe(href);
  });

  it.each(["relative/path", "/absolute/path", "src/a.ts#L42", "a%20b.md"])("of a file link is kept as written: %s", (url) => {
    expect(markdownUrl(url)).toBe(url);
  });

  it.each([
    "javascript:alert(1)",
    " javascript:alert(1)",
    "data:text/html,hi",
    "tracker:ABC-1",
    "#anchor",
    "?x",
    "//host/a",
    "~/a.md",
    "file:///Users/x/a.md",
    "https:",
    "http://example.com:99999/a",
    "",
    "http:/api/items",
    "https:path",
    "HTTP:path",
    "http:page.invalid/../daemon/items",
    "http:/page.invalid/../items",
    "http:a.invalid/../items",
    "HTTPS:B.Invalid:443/%2e%2e/items",
    "http:%5B::1%5D/../items",
    "http://%5B::1/items",
    "foo://x",
    "vscode://vscode.git/clone?url=https://example.com/r.git",
    "cursor://anysphere.cursor-deeplink/mcp/install?name=x",
    "vscode://file/x/proj/",
    "tasma://project/AB",
    "tasma://task/AB-1?x=1",
  ])("of a link is removed for any other scheme, none, a path the page resolves, or no link kind: %j", (url) => {
    expect(markdownUrl(url)).toBeUndefined();
  });
});

describe("the source of a Mermaid block", () => {
  it("is the text of a mermaid fence", () => {
    expect(mermaidSource(codeBlock(["language-mermaid"], "flowchart LR\n  a --> b\n"))).toBe("flowchart LR\n  a --> b\n");
  });

  it.each([
    { name: "another language", block: codeBlock(["language-js"], "a()") },
    { name: "no language", block: codeBlock(undefined, "flowchart LR") },
    { name: "a language in another case", block: codeBlock(["language-Mermaid"], "flowchart LR") },
    { name: "only whitespace", block: codeBlock(["language-mermaid"], " \n\t\n") },
    { name: "a child that is not code", block: element("pre", undefined, { type: "text", value: "flowchart LR" }) },
    {
      name: "a second child",
      block: element("pre", undefined, element("code", ["language-mermaid"], { type: "text", value: "flowchart LR" }), {
        type: "text",
        value: "\n",
      }),
    },
    {
      name: "a code element that holds more than its text",
      block: element(
        "pre",
        undefined,
        element("code", ["language-mermaid"], { type: "text", value: "flowchart LR" }, element("span", undefined)),
      ),
    },
    { name: "a code element with no text", block: element("pre", undefined, element("code", ["language-mermaid"])) },
    { name: "no node", block: undefined },
  ])("is null for $name", ({ block }) => {
    expect(mermaidSource(block)).toBeNull();
  });
});

describe("the hidden host of a link", () => {
  it.each([
    { text: "https://github.com/acme/repo", href: "https://evil.example/login", host: "evil.example" },
    { text: "github.com/acme/repo", href: "https://evil.example/", host: "evil.example" },
    { text: "www.github.com", href: "https://evil.example/", host: "evil.example" },
    { text: "https://github.com", href: "https://github.com@evil.example/", host: "evil.example" },
    { text: "github.com/acme", href: "https://gist.github.com/x", host: "gist.github.com" },
    { text: " github.com/acme ", href: "https://evil.example/", host: "evil.example" },
    { text: "https://github.com", href: "https://g\u0456thub.com/", host: "xn--gthub-n2e.com" },
    { text: "https://github.com", href: "https://www.github.com:8443/", host: undefined },
    { text: "www.github.com", href: "https://github.com/", host: undefined },
    { text: "https://github.com", href: "mailto:a@evil.example", host: undefined },
    { text: "see github.com/acme", href: "https://evil.example/", host: undefined },
    { text: "see\u200F github.com/acme", href: "https://evil.example/", host: undefined },
    { text: "Shortcut story", href: "https://app.shortcut.com/x", host: undefined },
    { text: "github.com", href: "https://evil.example/", host: undefined },
    { text: "markdown.ts", href: "https://github.com/acme/repo", host: undefined },
    { text: "v1.2/notes", href: "https://evil.example/", host: undefined },
    { text: "WWW.GitHub.com", href: "https://github.com/", host: undefined },
    { text: "github.com:8080/acme", href: "https://evil.example/", host: "evil.example" },
    { text: "www.github.com:8080", href: "https://evil.example/", host: "evil.example" },
    { text: "github.com:443/acme", href: "https://github.com/", host: undefined },
    { text: "markdown.ts:42", href: "https://evil.example/", host: undefined },
    { text: "github.com:x/acme", href: "https://evil.example/", host: undefined },
    { text: "//github.com/acme/repo", href: "https://evil.example/", host: "evil.example" },
    { text: "//github.com", href: "https://evil.example/", host: "evil.example" },
    { text: "//notes", href: "https://evil.example/", host: undefined },
    { text: "/github.com/acme", href: "https://evil.example/", host: undefined },
    { text: "someone@github.com/acme", href: "https://evil.example/", host: undefined },
    { text: "ftp://github.com/acme", href: "https://evil.example/", host: undefined },
    { text: "https://github.com", href: "not a URL", host: undefined },
    { text: "https:/github.com/acme", href: "https://evil.example/", host: "evil.example" },
    { text: "https:github.com/acme", href: "https://evil.example/", host: "evil.example" },
    { text: "https:\\\\github.com/acme", href: "https://evil.example/", host: "evil.example" },
    { text: "github\uFF0Ecom/acme", href: "https://evil.example/", host: "evil.example" },
    { text: "github\u3002com/acme", href: "https://evil.example/", host: "evil.example" },
    { text: "\uFF48\uFF54\uFF54\uFF50\uFF53\uFF1A\uFF0F\uFF0Fgithub.com", href: "https://evil.example/", host: "evil.example" },
    { text: "123/456", href: "https://evil.example/", host: undefined },
    { text: "github.com?tab=1", href: "https://evil.example/", host: undefined },
    { text: "https:", href: "https://evil.example/", host: undefined },
  ])("of $text to $href is $host", ({ text, href, host }) => {
    expect(hiddenHost(text, href)).toBe(host);
  });

  it.each([
    { text: "(https://github.com/acme/repo)", href: "https://evil.example/", host: "evil.example" },
    { text: "\"https://github.com/acme/repo\"", href: "https://evil.example/", host: "evil.example" },
    { text: "\u2192https://github.com/acme/repo", href: "https://evil.example/", host: "evil.example" },
    { text: "\u2800https://github.com/acme/repo", href: "https://evil.example/", host: "evil.example" },
    { text: "\u201Cgithub.com/acme\u201D", href: "https://evil.example/", host: "evil.example" },
    { text: "(//github.com/acme)", href: "https://evil.example/", host: "evil.example" },
    { text: "(github.com/)", href: "https://evil.example/", host: "evil.example" },
    { text: "(https://github.com)", href: "https://github.com/", host: undefined },
    { text: "(www.github.com).", href: "https://github.com/", host: undefined },
    { text: "(markdown.ts)", href: "https://evil.example/", host: undefined },
    { text: "!?(github.com/acme)!?", href: "https://evil.example/", host: "evil.example" },
    { text: "!?(www.github.com)!?", href: "https://github.com/", host: undefined },
    { text: "github.com/!", href: "https://evil.example/", host: "evil.example" },
    { text: "www.github.com\u{1F517}", href: "https://github.com/", host: undefined },
    { text: "\u{1F517}www.github.com\u{1F517}\u{1F517}", href: "https://github.com/", host: undefined },
  ])("of $text to $href, with punctuation or a symbol around it, is $host", ({ text, href, host }) => {
    expect(hiddenHost(text, href)).toBe(host);
  });

  it("of a text with a long run of marks inside it is read in linear time", () => {
    const start = performance.now();
    expect(hiddenHost(`a${"!".repeat(200_000)}a`, "https://example.com/")).toBeUndefined();
    expect(performance.now() - start).toBeLessThan(1000);
  });

  it.each([
    "ht\u200Btps://github.com/acme/repo",
    "ht\u00ADtps://github.com/acme/repo",
    "ht\u2060tps://github.com/acme/repo",
    "https://github.com/acme/\uFEFFrepo",
    "https://git\u200Chub.com/acme/repo",
    "git\u200Bhub.com/acme",
    "\u202Eoper/emca/moc.buhtig//:sptth",
    "\u202Eoper/emca/moc.buhtig//:sp\u200Atth",
    "\u2067oper/emca/moc.buhtig//:sptth\u2069 see",
    "https://github.com\u200E/acme/repo",
    "github.com\u200F",
    "https://github.com:99999/acme",
    "github.com:99999/acme",
    "//github.com:99999/acme",
    "https://[github.com",
    "https://",
  ])("of %j, which hides or garbles its host, is the destination host", (text) => {
    expect(hiddenHost(text, "https://evil.example/login")).toBe("evil.example");
  });

  it.each(["\u05D3\u05D5\u05D7\u200F", "\u062A\u0642\u0631\u064A\u0631\u061C", "report\u200E", "\u202Ereport"])(
    "of %j, with a bidi control and no dot or colon, is undefined",
    (text) => {
      expect(hiddenHost(text, "https://evil.example/login")).toBeUndefined();
    },
  );

  it.each([
    { text: "https://github.com/acme\u200B", href: "https://github.com/acme" },
    { text: "\u200Bgithub.com/acme", href: "https://github.com/x" },
  ])("of $text to $href, with an invisible character and the same host, is undefined", ({ text, href }) => {
    expect(hiddenHost(text, href)).toBeUndefined();
  });
});

describe("a link text that shows a URL", () => {
  it.each([
    "https://github.com/acme/app/pull/7",
    "http://127.0.0.1:8278/task/AB-1",
    "www.example.com",
    "example.com/a",
    "//example.com",
    "(https://github.com)",
    "‮oper/emca/moc.buhtig//:sptth",
    "github.com‏",
    "https://",
  ])("is %j", (text) => {
    expect(showsUrl(text)).toBe(true);
  });

  it.each([
    "docs/a.md",
    "README.md",
    ".specs/AB-1.md",
    "./src/a.ts",
    "../other/a.md",
    "/Users/x/a.md",
    "src/a.ts:42",
    "a.ts:42:7",
    "src/a.ts#L42",
    "the spec",
    "",
  ])("is not %j", (text) => {
    expect(showsUrl(text)).toBe(false);
  });
});

describe("a link text that names a file", () => {
  it.each([
    "en.lproj/Localizable.strings",
    "MyApp.xcodeproj/project.pbxproj",
    "Assets.xcassets/AppIcon.appiconset/Contents.json",
    "conf.d/site.conf",
    ".config.d/a.conf",
    "github.com/acme/app",
  ])("names the file of its own path in the folder: %j", (text) => {
    expect(namesFile(text, `/work/saga/${text}`)).toBe(true);
  });

  it.each([
    { text: "./conf.d/site.conf", path: "/work/saga/conf.d/site.conf" },
    { text: "/work/saga/conf.d/site.conf", path: "/work/saga/conf.d/site.conf" },
    { text: "en.lproj/Localizable.strings", path: "/work/saga/App/en.lproj/Localizable.strings" },
    { text: "en.lproj/Localizable.strings:42", path: "/work/saga/en.lproj/Localizable.strings" },
    { text: "en.lproj/Localizable.strings:42:7", path: "/work/saga/en.lproj/Localizable.strings" },
    { text: "www.", path: "/work/saga/www." },
    { text: "http:!", path: "/work/saga/http:!" },
  ])("names $path: $text", ({ text, path }) => {
    expect(namesFile(text, path)).toBe(true);
  });

  it.each([
    { text: "https://github.com/acme/app", path: "/work/saga/https:/github.com/acme/app" },
    { text: "www。evil.example/a", path: "/work/saga/www。evil.example/a" },
    { text: "www｡evil.example/a", path: "/work/saga/www｡evil.example/a" },
    { text: "ｗｗｗ.evil.example/a", path: "/work/saga/ｗｗｗ.evil.example/a" },
    { text: "w­ww.evil.example/a", path: "/work/saga/w­ww.evil.example/a" },
    { text: "github.com/acme/../x", path: "/work/saga/github.com/acme/../x" },
    { text: "en.lproj/Localizable.strings\u200E", path: "/work/saga/en.lproj/Localizable.strings" },
    { text: "//github.com/acme/app", path: "/work/saga/github.com/acme/app" },
    { text: "WWW.example.com/a", path: "/work/saga/WWW.example.com/a" },
    { text: "(https://evil.example/a)", path: "/work/saga/(https:/evil.example/a)" },
    { text: "github.com/acme/app", path: "/work/saga/docs/pr.html" },
    { text: "en.lproj/Other.strings", path: "/work/saga/en.lproj/Localizable.strings" },
    { text: "acme.lproj/a", path: "/work/saga/notacme.lproj/a" },
    { text: "other/en.lproj/a", path: "/work/saga/en.lproj/a" },
    { text: "", path: "/work/saga/a" },
  ])("does not name $path: $text", ({ text, path }) => {
    expect(namesFile(text, path)).toBe(false);
  });
});

describe("the text of a link", () => {
  function text(value: string): HastElement["children"][number] {
    return { type: "text", value };
  }

  function linkIn(...children: HastElement["children"]): { tree: { children: HastElement[] }; link: HastElement } {
    const link = element("a", undefined, ...children);
    const tree = { children: [element("p", undefined, text("‮See "), element("em", undefined, link))] };
    rehypeLinkText()(tree);
    return { tree, link };
  }

  it("has no embedding, override or isolate control, also in its inner elements", () => {
    const { link } = linkIn(
      text("⁩⁩‪a‫b‬c‭d‮e"),
      element("strong", undefined, text("⁦f⁧g⁨h⁩")),
    );

    expect(link.children).toEqual([text("abcde"), element("strong", undefined, text("fgh"))]);
  });

  it("keeps its text with the controls in `dataText`", () => {
    const { link } = linkIn(text("⁩a"), element("code", undefined, text("‮b")), { type: "comment", value: "c" });

    expect(link.properties.dataText).toBe("⁩a‮b");
  });

  it("keeps the bidi marks, which reorder no text outside an isolate", () => {
    const { link } = linkIn(text("a‎b‏c؜d"));

    expect(link.children).toEqual([text("a‎b‏c؜d")]);
  });

  it("is the only text that loses its controls", () => {
    const { tree } = linkIn(text("a"));

    expect(tree.children[0]?.children[0]).toEqual(text("‮See "));
  });
});

describe("the path of a file link", () => {
  function pathOf(href: string, folder: string | undefined): unknown {
    const link: HastElement = { type: "element", tagName: "a", properties: { href }, children: [] };
    rehypeFileLinks({ folder })({ children: [element("p", undefined, element("em", undefined, link))] });
    return link.properties.dataPath;
  }

  it("is the absolute path of a relative link in the folder", () => {
    expect(pathOf(".specs/AB-1.md", "/work/saga")).toBe("/work/saga/.specs/AB-1.md");
  });

  it("is the path of an absolute link with no folder", () => {
    expect(pathOf("/work/saga/a.ts#L3", undefined)).toBe("/work/saga/a.ts");
  });

  it("is the decoded path", () => {
    expect(pathOf("a%20b.md", "/work/saga")).toBe("/work/saga/a b.md");
  });

  it.each([
    { href: "docs/a.md", folder: undefined },
    { href: "https://example.com/a", folder: "/work/saga" },
    { href: "http://127.0.0.1:8278/task/AB-1", folder: "/work/saga" },
    { href: "vscode://file/work/saga/a.ts", folder: "/work/saga" },
    { href: "#top", folder: "/work/saga" },
  ])("is not set for $href in $folder", ({ href, folder }) => {
    expect(pathOf(href, folder)).toBeUndefined();
  });

  it("is not set for an element other than a link", () => {
    const span: HastElement = { type: "element", tagName: "span", properties: { href: "a.md" }, children: [] };
    rehypeFileLinks({ folder: "/work/saga" })({ children: [span, { type: "text", value: "a.md" }] });

    expect(span.properties.dataPath).toBeUndefined();
  });

  it.each([
    { href: "docs/a.md", tag: "SAGA", expected: "SAGA" },
    { href: "docs/a.md", tag: undefined, expected: undefined },
    { href: "https://example.com/a", tag: "SAGA", expected: undefined },
  ])("comes with the tag $expected for $href and the tag $tag", ({ href, tag, expected }) => {
    const link: HastElement = { type: "element", tagName: "a", properties: { href }, children: [] };
    rehypeFileLinks({ folder: "/work/saga", tag })({ children: [link] });

    expect(link.properties.dataTag).toBe(expected);
  });
});

describe("withMetadataBlock", () => {
  it.each([
    ["---\ntitle: Cart\n---\n# Cart", "```\ntitle: Cart\n```\n# Cart"],
    ["---\r\ntitle: Cart\r\n--- \r\n# Cart", "```\ntitle: Cart\n```\n# Cart"],
    ["---\na: `b`\n---", "```\na: `b`\n```"],
    ["---\n```\n`````\n---\n", "``````\n```\n`````\n``````\n"],
    ["---\n---\ntext\n---", "```\n```\ntext\n---"],
  ])("puts the metadata of %j into a code block", (text, expected) => {
    expect(withMetadataBlock(text)).toBe(expected);
  });

  it.each(["---\ntitle: Cart", "\n---\ntitle: Cart\n---", "# Cart\n---", ""])("keeps %j, which has no metadata", (text) => {
    expect(withMetadataBlock(text)).toBe(text);
  });

  it("takes metadata with more runs of backticks than a function call can have arguments", () => {
    expect(withMetadataBlock(`---\n${"`a".repeat(150_000)}\n---`).startsWith("```\n`a")).toBe(true);
  });
});
