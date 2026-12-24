import type { TextPosition } from "./code-text";

function lineOf(element: Element): number {
  return Number((element as HTMLElement).dataset.line);
}

function textElement(line: Element): Element {
  return line.querySelector("[data-code-text]")!;
}

/** The place in the file of a point of the selection, or `undefined` for a point outside `content`. */
export function positionAt(content: Element, node: Node | null, offset: number): TextPosition | undefined {
  if (node === null || !content.contains(node)) {
    return undefined;
  }
  if (node === content) {
    const line = content.children[offset];
    if (line !== undefined) {
      return { line: lineOf(line), column: 0 };
    }
    // A text out of view has no drawn line.
    const last = content.lastElementChild;
    return last === null ? undefined : { line: lineOf(last), column: textElement(last).textContent.length };
  }

  const line = (node instanceof Element ? node : node.parentElement!).closest("[data-line]")!;
  const range = document.createRange();
  range.selectNodeContents(textElement(line));
  const side = range.comparePoint(node, offset);
  if (side < 0) {
    return { line: lineOf(line), column: 0 };
  }
  if (side === 0) {
    range.setEnd(node, offset);
  }
  return { line: lineOf(line), column: range.toString().length };
}

export type SelectionEnds = { anchor: TextPosition | undefined; focus: TextPosition | undefined };

export function selectionEnds(content: Element): SelectionEnds {
  const { anchorNode, anchorOffset, focusNode, focusOffset } = document.getSelection()!;
  return {
    anchor: positionAt(content, anchorNode, anchorOffset),
    focus: positionAt(content, focusNode, focusOffset),
  };
}

/** The point of the DOM at a place in the file, or `undefined` for a line that is not drawn. */
export function pointAt(content: Element, { line, column }: TextPosition): [Node, number] | undefined {
  const drawnLine = content.querySelector(`[data-line="${String(line)}"]`);
  if (drawnLine === null) {
    return undefined;
  }
  const element = textElement(drawnLine);
  const texts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  let left = column;
  for (let node = texts.nextNode() as Text | null; node !== null; node = texts.nextNode() as Text | null) {
    if (left <= node.length) {
      return [node, left];
    }
    left -= node.length;
  }
  return [element, 0];
}

export function samePosition(one: TextPosition | undefined, other: TextPosition | undefined): boolean {
  return one?.line === other?.line && one?.column === other?.column;
}
