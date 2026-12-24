import type { Heading, Nodes, Parents, PhrasingContent, Root, RootContent, Text } from "mdast";
import type { ExtraProps } from "react-markdown";
import type {} from "remark-parse";
import type { Processor, Transformer } from "unified";
import { splitLines } from "./code-text";
import { EDITOR_SCHEMES, fileLinkPath, LINK_SCHEMES, linkKind } from "./link-kind";

const MAX_TREE_DEPTH = 100;

const FLOW_PARENTS = new Set<Parents["type"]>(["root", "blockquote", "listItem", "footnoteDefinition"]);

const KEPT_SCHEMES = new Set([...LINK_SCHEMES, ...EDITOR_SCHEMES, "tasma:"]);

const IMAGE_SCHEMES = new Set(["http:", "https:"]);

const WEB_SCHEMES = new Set(["http:", "https:"]);

// The bidi embeddings, overrides and isolates: every bidi control except the LRM, RLM and ALM marks.
const BIDI_OVERRIDES = /[‪-‮⁦-⁩]/;

// Leading punctuation and symbols, except a slash, which can start a protocol-relative URL.
const LEADING_MARKS = /^(?:(?!\/)[\p{P}\p{S}])+/u;

// One punctuation mark or symbol, except a slash, which can end a path.
const TRAILING_MARK = /^(?!\/)[\p{P}\p{S}]$/u;

type HastContent = NonNullable<ExtraProps["node"]>["children"][number];

const TITLE_NODES = new Set<Nodes["type"]>(["heading", "text", "inlineCode", "emphasis", "strong", "delete", "break"]);

const cutTrees = new WeakSet<Root>();

/**
 * Shows a text whose tree is deeper than `MAX_TREE_DEPTH` levels, the root
 * being level 1, as one code block of its source. Its cut is the first parse
 * transform, before those of the other plugins, which recurse and overflow the
 * stack on a deep tree.
 */
export function remarkDepthLimit(this: Processor): Transformer<Root> {
  (this.data().fromMarkdownExtensions ??= []).unshift({ transforms: [cutDeepTree] });
  return (tree, file) => {
    if (cutTrees.has(tree)) {
      tree.children = [{ type: "code", lang: null, meta: null, value: String(file.value) }];
    }
  };
}

function cutDeepTree(tree: Root): void {
  const stack: { node: Nodes; depth: number }[] = [{ node: tree, depth: 1 }];
  for (let entry = stack.pop(); entry !== undefined; entry = stack.pop()) {
    if (entry.depth > MAX_TREE_DEPTH) {
      tree.children = [];
      cutTrees.add(tree);
      return;
    }
    if ("children" in entry.node) {
      for (const node of entry.node.children) {
        stack.push({ node, depth: entry.depth + 1 });
      }
    }
  }
}

/**
 * Turns raw HTML into code with the same text, so the reader sees the source
 * and no HTML element reaches the DOM.
 */
export function remarkRawAsSource(): (tree: Root) => void {
  return (tree) => {
    showHtmlAsSource(tree);
  };
}

function showHtmlAsSource(parent: Parents): void {
  const children = parent.children as RootContent[];
  children.forEach((node, index) => {
    if (node.type === "html") {
      children[index] = FLOW_PARENTS.has(parent.type)
        ? { type: "code", value: node.value, position: node.position }
        : { type: "inlineCode", value: node.value, position: node.position };
    } else if ("children" in node) {
      showHtmlAsSource(node);
    }
  });
}

/** The tag level of the top heading rank: 2 for a task body, 4 for a comment body. */
export type HeadingBase = 2 | 3 | 4 | 5 | 6;

export type TaskHeadingsOptions = {
  base: HeadingBase;
  /** A leading H1 equal to it is dropped. */
  title?: string | undefined;
};

/**
 * Gives each heading the tag one level under the nearest heading before it with
 * a smaller source depth, or `h{base}` when there is none, down to `h6`, and
 * keeps its source depth as `data-level`. Each footnote starts again at
 * `h{base}`, because the footnotes render after the text.
 */
export function remarkTaskHeadings({ base, title }: TaskHeadingsOptions): (tree: Root) => void {
  return (tree) => {
    const first = tree.children[0];
    if (title !== undefined && first?.type === "heading" && first.depth === 1 && sameText(textOf(first), title)) {
      tree.children.shift();
    }

    const textOutline: Heading[] = [];
    const outlines = [textOutline];
    collectHeadings(tree, textOutline, outlines);
    for (const outline of outlines) {
      const parents: { depth: number; level: number }[] = [];
      for (const heading of outline) {
        while ((parents.at(-1)?.depth ?? 0) >= heading.depth) {
          parents.pop();
        }
        const level = Math.min((parents.at(-1)?.level ?? base - 1) + 1, 6);
        heading.data = { hName: `h${String(level)}`, hProperties: { dataLevel: heading.depth } };
        parents.push({ depth: heading.depth, level });
      }
    }
  };
}

function collectHeadings(parent: Parents, outline: Heading[], outlines: Heading[][]): void {
  for (const node of parent.children) {
    if (node.type === "heading") {
      outline.push(node);
    } else if (node.type === "footnoteDefinition") {
      const footnote: Heading[] = [];
      outlines.push(footnote);
      collectHeadings(node, footnote, outlines);
    } else if ("children" in node) {
      collectHeadings(node, outline, outlines);
    }
  }
}

/**
 * The text of a node, or `undefined` when it holds anything but text and its
 * formatting, such as a link, an image or a footnote reference, whose content
 * the title does not hold.
 */
function textOf(node: Nodes): string | undefined {
  if (!TITLE_NODES.has(node.type)) {
    return undefined;
  }
  if ("children" in node) {
    const parts = node.children.map(textOf);
    return parts.includes(undefined) ? undefined : parts.join("");
  }
  return "value" in node ? node.value : "";
}

function sameText(a: string | undefined, b: string): boolean {
  return a?.trim().toLowerCase() === b.trim().toLowerCase();
}

/**
 * Turns each image into a link to its source, named by its alt text or else
 * its source, so no image loads. An image with a source other than `http:` or
 * `https:` becomes its alt text, and so does an image inside a link.
 */
export function remarkImagesAsLinks(): (tree: Root) => void {
  return (tree) => {
    const definitions = new Map<string, string>();
    collectDefinitions(tree, definitions);
    replaceImages(tree, false, definitions);
  };
}

function collectDefinitions(parent: Parents, definitions: Map<string, string>): void {
  for (const node of parent.children) {
    if (node.type === "definition") {
      // The first definition of an identifier wins, as it does for a link reference.
      const id = node.identifier.toUpperCase();
      if (!definitions.has(id)) {
        definitions.set(id, node.url);
      }
    } else if ("children" in node) {
      collectDefinitions(node, definitions);
    }
  }
}

function replaceImages(parent: Parents, inLink: boolean, definitions: Map<string, string>): void {
  const children = parent.children as RootContent[];
  children.forEach((node, index) => {
    if (node.type === "image" || node.type === "imageReference") {
      const url = node.type === "image" ? node.url : definitions.get(node.identifier.toUpperCase());
      // An image reference with no definition renders as its source text.
      if (url !== undefined) {
        children[index] = imageAsPhrase(node.alt ?? "", inLink ? undefined : allowedUrl(url, IMAGE_SCHEMES));
      }
    } else if ("children" in node) {
      replaceImages(node, inLink || node.type === "link" || node.type === "linkReference", definitions);
    }
  });
}

function imageAsPhrase(alt: string, source: string | undefined): PhrasingContent {
  if (source === undefined) {
    return { type: "text", value: alt };
  }
  return { type: "link", url: source, children: [{ type: "text", value: alt === "" ? source : alt }] };
}

/**
 * Turns each line ending in a text into a line break, so a single newline
 * shows as a new line. Code, inline code and raw HTML keep their line endings.
 */
export function remarkSoftBreaks(): (tree: Root) => void {
  return (tree) => {
    breakLines(tree);
  };
}

function breakLines(parent: Parents): void {
  const node = parent as { children: RootContent[] };
  node.children = node.children.flatMap<RootContent>((child) => {
    if (child.type === "text") {
      return textWithBreaks(child);
    }
    if ("children" in child) {
      breakLines(child);
    }
    return [child];
  });
}

function textWithBreaks(node: Text): PhrasingContent[] {
  const lines = node.value.split(/\r\n?|\n/);
  if (lines.length === 1) {
    return [node];
  }
  return lines.flatMap((line, index) => {
    const parts: PhrasingContent[] = index === 0 ? [] : [{ type: "break" }];
    return line === "" ? parts : [...parts, { type: "text", value: line }];
  });
}

/**
 * The source of a ```` ```mermaid ```` block, from its `pre` element, or `null`
 * for any other `pre`. The language is case-sensitive, and a block that holds
 * only whitespace is not a diagram.
 */
export function mermaidSource(node: ExtraProps["node"]): string | null {
  const [code, ...others] = node?.children ?? [];
  if (code?.type !== "element" || code.tagName !== "code" || others.length > 0) {
    return null;
  }
  const classes = code.properties.className;
  const [text, ...rest] = code.children;
  if (!Array.isArray(classes) || !classes.includes("language-mermaid") || text?.type !== "text" || rest.length > 0) {
    return null;
  }
  return text.value.trim() === "" ? null : text.value;
}

/**
 * Removes the bidi embeddings, overrides and isolates from the text of each
 * link, and keeps the text as it was in `dataText`. A PDI in the text of a link
 * closes the nearest open isolate, also one that the link renders around it.
 */
export function rehypeLinkText(): (tree: { children: HastContent[] }) => void {
  return (tree) => {
    withLinkTexts(tree.children);
  };
}

function withLinkTexts(nodes: HastContent[]): void {
  for (const node of nodes) {
    if (node.type !== "element") {
      continue;
    }
    if (node.tagName === "a") {
      node.properties.dataText = hastText(node);
      removeBidiOverrides(node);
    } else {
      withLinkTexts(node.children);
    }
  }
}

function hastText(node: HastContent): string {
  if (node.type === "text") {
    return node.value;
  }
  return node.type === "element" ? node.children.map(hastText).join("") : "";
}

function removeBidiOverrides(node: HastContent): void {
  if (node.type === "text") {
    node.value = node.value.replaceAll(new RegExp(BIDI_OVERRIDES, "g"), "");
  } else if (node.type === "element") {
    node.children.forEach(removeBidiOverrides);
  }
}

export type FileLinksOptions = {
  folder: string | undefined;
  /** The tag of the project of the text. */
  tag?: string | undefined;
};

/**
 * Gives each file link the absolute path of its file in `dataPath`, against
 * `folder` for a relative path, and `tag` in `dataTag`. It reads the href as
 * the parser gives it, before `urlTransform`.
 */
export function rehypeFileLinks({ folder, tag }: FileLinksOptions): (tree: { children: HastContent[] }) => void {
  return (tree) => {
    withFilePaths(tree.children, folder, tag);
  };
}

function withFilePaths(nodes: HastContent[], folder: string | undefined, tag: string | undefined): void {
  for (const node of nodes) {
    if (node.type !== "element") {
      continue;
    }
    if (node.tagName !== "a") {
      withFilePaths(node.children, folder, tag);
      continue;
    }
    const { href } = node.properties;
    const link = typeof href === "string" ? linkKind(href) : undefined;
    const path = link?.kind === "file" ? fileLinkPath(link.path, folder) : undefined;
    if (path !== undefined) {
      node.properties.dataPath = path;
      node.properties.dataTag = tag;
    }
  }
}

/**
 * The URL a link keeps, or `undefined` to drop it: only a URL that `linkKind`
 * gives a kind is kept, and a file path stays as written. A `#…` URL is
 * dropped, because the URL hash holds the route.
 */
export function markdownUrl(url: string): string | undefined {
  // The markdown parser percent-encodes the brackets of an IPv6 host.
  const kept = allowedUrl(url.replace(/^([a-z][\d+.a-z-]*:\/\/(?:[^/?#@]*@)?)%5B([^/?#]*?)%5D/i, "$1[$2]"), KEPT_SCHEMES);
  if (kept !== undefined && linkKind(kept) !== undefined) {
    return kept;
  }
  return linkKind(url)?.kind === "file" ? url : undefined;
}

/**
 * The host a link goes to, when its text shows a URL or a domain with another
 * host, or `undefined`. A bare host with no path and no `www.` is not taken as
 * a domain, so a file name such as `notes.md` is not one.
 */
export function hiddenHost(text: string, href: string): string | undefined {
  const destination = URL.parse(href);
  if (destination === null || !WEB_SCHEMES.has(destination.protocol)) {
    return undefined;
  }
  const shown = shownHost(text);
  if (shown === undefined || (shown !== null && withoutWww(shown) === withoutWww(destination.hostname))) {
    return undefined;
  }
  return destination.hostname;
}

/** Whether the text of a link shows a URL or a domain, by the rules of `hiddenHost`. */
export function showsUrl(text: string): boolean {
  return shownHost(text) !== undefined;
}

/**
 * Whether the text of a file link names the file at the absolute `path`: its
 * segments are the last segments of `path`, with a `:<line>` or
 * `:<line>:<column>` suffix allowed. A text that starts as a web URL, read as
 * `showsUrl` reads it, names no file. Nor does a text with a `..` segment: the
 * file it opens can be outside the folders that it shows.
 */
export function namesFile(text: string, path: string): boolean {
  if (/^(?:https?:|\/\/|www[.。])/i.test(withoutEdgeMarks(visibleText(text)))) {
    return false;
  }
  // The segments read the raw text: `withoutEdgeMarks` drops a leading `.` or `_` of a folder name, and an invisible
  // character must break the match.
  const named = pathSegments(text.trim().replace(/:\d+(?::\d+)?$/, ""));
  return (
    named.length > 0 && !named.includes("..") && named.join("/") === pathSegments(path).slice(-named.length).join("/")
  );
}

function pathSegments(path: string): string[] {
  return path.split("/").filter((segment) => segment !== "" && segment !== ".");
}

/** The text as it shows: NFKC, with no default-ignorable character, trimmed. */
function visibleText(text: string): string {
  return text.normalize("NFKC").replace(/\p{Default_Ignorable_Code_Point}/gu, "").trim();
}

/**
 * The host that the text of a link shows, `null` when the text can show a URL
 * whose host cannot be read, or `undefined` when the text shows no URL and no
 * domain.
 */
function shownHost(text: string): string | null | undefined {
  const visible = visibleText(text);
  // A bidi control can show the characters in an order other than the order the parser reads. Every bidi control is
  // default-ignorable, so the checks read `text`, not `visible`. Reordering adds no character, so a text with no dot
  // and no colon cannot show a URL or a domain.
  const reorderable = /[.。:]/.test(visible);
  if (reorderable && BIDI_OVERRIDES.test(text)) {
    return null;
  }
  if (/\s/.test(visible)) {
    return undefined;
  }
  if (reorderable && /\p{Bidi_Control}/u.test(text)) {
    return null;
  }
  const token = withoutEdgeMarks(visible);
  // The parser takes any number of slashes and backslashes after a web scheme.
  if (/^https?:/i.test(token)) {
    return URL.parse(token)?.hostname ?? null;
  }
  const relative = token.startsWith("//");
  const domain = relative ? token.slice(2) : token;
  const slash = domain.indexOf("/");
  const hostPart = slash === -1 ? domain : domain.slice(0, slash);
  const host = hostPart.replace(/:\d+$/, "");
  // The parser takes U+3002 as a dot. A number with no dot is an IPv4 address to it.
  if (!/[.。]/.test(host) || /[:@]/.test(host)) {
    return undefined;
  }
  const hasPath = slash !== -1;
  if (!relative && !hasPath && !/^www\./i.test(host)) {
    return undefined;
  }
  const hasPort = host !== hostPart;
  return URL.parse(`https://${domain}`)?.hostname ?? (relative || hasPort ? null : undefined);
}

/**
 * The text with no leading and no trailing punctuation or symbol, except a
 * slash. A `$`-anchored regex is quadratic on a run of marks that does not end
 * the text, so the trailing marks are removed one code point at a time.
 */
function withoutEdgeMarks(text: string): string {
  const points = [...text.replace(LEADING_MARKS, "")];
  while (TRAILING_MARK.test(points.at(-1) ?? "")) {
    points.pop();
  }
  return points.join("");
}

function withoutWww(host: string): string {
  return host.replace(/^www\./, "");
}

function allowedUrl(url: string, schemes: ReadonlySet<string>): string | undefined {
  const parsed = URL.parse(url);
  if (parsed === null || !schemes.has(parsed.protocol)) {
    return undefined;
  }
  // A page with the same scheme resolves `http:/path` or `https:path` against its
  // own host, so such a URL resolves differently against two bases.
  const absolute = ["a.invalid", "b.invalid"].every(
    (host) => URL.parse(url, `${parsed.protocol}//${host}/`)?.href === parsed.href,
  );
  return absolute ? parsed.href : undefined;
}

/** Puts the metadata at the top of a text into a code block. Markdown reads it as a line and a heading. */
export function withMetadataBlock(text: string): string {
  const lines = splitLines(text);
  const end = lines.findIndex((line, index) => index > 0 && line.trimEnd() === "---");
  if (end < 0 || lines[0]!.trimEnd() !== "---") {
    return text;
  }
  const metadata = lines.slice(1, end);
  const runs = metadata.join("\n").match(/`+/g) ?? [];
  // Not a spread into `Math.max`: a text can have more runs than a call can have arguments.
  const fence = "`".repeat(runs.reduce((length, run) => Math.max(length, run.length + 1), 3));
  return [fence, ...metadata, fence, ...lines.slice(end + 1)].join("\n");
}
