import { selectionEnds } from "./code-selection";

/** The height of a line of code. */
export const LINE_REM = 1.25;

/** The lines drawn past each edge of the view. */
export const OVERSCAN = 20;

/** The narrowest column of line numbers, in characters. */
export const MIN_NUMBER_WIDTH = 4;

/** The lines to draw: from `first` to before `last`, and the lines with an end of the selection. */
export type Drawn = { first: number; last: number; ends: readonly number[] };

export function drawnLines({ first, last, ends }: Drawn, count: number): number[] {
  const lines = new Set(ends.filter((line) => line < count));
  for (let line = first; line < Math.min(last, count); line += 1) {
    lines.add(line);
  }
  return [...lines].sort((a, b) => a - b);
}

export function sameDrawn(one: Drawn, other: Drawn): boolean {
  return one.first === other.first && one.last === other.last && one.ends.join() === other.ends.join();
}

/** The lines of `content` that hold an end of the selection. */
export function selectedLines(content: Element): number[] {
  const { anchor, focus } = selectionEnds(content);
  return [anchor, focus].flatMap((end) => (end === undefined ? [] : [end.line]));
}

export function remInPixels(): number {
  return Number.parseFloat(getComputedStyle(document.documentElement).fontSize);
}
