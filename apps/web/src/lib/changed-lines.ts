import type { ChatEdit } from "./chat-changes";
import type { ChatDiffLine } from "./chat-diff";
import { columnsOf, type TextPosition } from "./code-text";
import type { CodeToken, ColoredLines } from "./use-code-colors";

/** The lines of one edit. The array names the edit: it stays the same while the edit does. */
export type EditLines = readonly ChatDiffLine[];

/** A line of the changes of a file. */
export type ChangedLine = ChatDiffLine & {
  edit: EditLines;
  /** From 0, in the edit. */
  place: number;
  number: number | undefined;
  /** What a screen reader says before the text. */
  words: string;
  /** The line starts an edit that follows another one. */
  separated: boolean;
};

const KIND_WORDS: Record<ChatDiffLine["kind"], string> = { context: "", added: "Added: ", removed: "Removed: " };

/** The lines of the edits, in order. An edit with no lines does not show, so it does not count. */
export function changedLines(edits: readonly ChatEdit[]): ChangedLine[] {
  const shown = edits.filter(({ lines }) => lines.length > 0);

  return shown.flatMap(({ lines, startLine }, index) => {
    const line = startLine === undefined ? "" : `, line ${String(startLine)}`;
    const cue = `Edit ${String(index + 1)} of ${String(shown.length)}${line}: `;
    let next = startLine;

    return lines.map(({ kind, text }, place): ChangedLine => {
      const number = next;
      // A removed line is not in the file, so the next line has the same number.
      if (next !== undefined && kind !== "removed") {
        next += 1;
      }
      return {
        kind,
        text,
        edit: lines,
        place,
        number,
        words: `${place === 0 ? cue : ""}${KIND_WORDS[kind]}`,
        separated: place === 0 && index > 0,
      };
    });
  });
}

/** The columns of the longest line of the files, and the largest line number, 0 for none. */
export function changesSize(files: readonly (readonly ChangedLine[])[]): { columns: number; lastNumber: number } {
  let columns = 0;
  let lastNumber = 0;
  for (const { text, number = 0 } of files.flat()) {
    columns = Math.max(columns, columnsOf(text));
    lastNumber = Math.max(lastNumber, number);
  }
  return { columns, lastNumber };
}

/** `next` has the lines of `previous` at the same places, and can have more edits after them. */
export function keepsChangedLines(previous: readonly ChatEdit[], next: readonly ChatEdit[]): boolean {
  return previous.every(({ lines }, index) => lines === next[index]?.lines);
}

/** The text of an edit before it and after it. */
export function editTexts(lines: EditLines): { before: string; after: string } {
  const textWithout = (kind: ChatDiffLine["kind"]): string => (
    // With `\n` alone, a `\r` at the end of a line becomes a part of the line ending.
    lines.filter((line) => line.kind !== kind).map(({ text }) => text).join("\r\n")
  );
  return { before: textWithout("added"), after: textWithout("removed") };
}

/** The tokens of each line of an edit, from the colors of its two texts. */
export function editTokens(
  lines: EditLines,
  before: ColoredLines,
  after: ColoredLines,
): (readonly CodeToken[] | undefined)[] {
  let old = 0;
  let now = 0;

  return lines.map(({ kind }) => {
    const tokens = kind === "removed" ? before[old] : after[now];
    old += kind === "added" ? 0 : 1;
    now += kind === "removed" ? 0 : 1;
    return tokens;
  });
}

/** A place in the changes: the index of the file, and the place in its lines. */
export type ChangesPosition = TextPosition & { file: number };

/** The text between two places, in either order, with only the lines of the files. */
export function changesTextBetween(
  files: readonly (readonly ChangedLine[])[],
  one: ChangesPosition,
  other: ChangesPosition,
): string {
  const forward = (one.file - other.file || one.line - other.line || one.column - other.column) <= 0;
  const [start, end] = forward ? [one, other] : [other, one];
  const texts: string[] = [];

  for (let file = start.file; file <= end.file; file += 1) {
    const lines = files[file]!;
    const first = file === start.file ? start.line : 0;
    const last = file === end.file ? end.line : lines.length - 1;
    for (let line = first; line <= last; line += 1) {
      const { text } = lines[line]!;
      const from = file === start.file && line === start.line ? start.column : 0;
      const to = file === end.file && line === end.line ? end.column : text.length;
      texts.push(text.slice(from, to));
    }
  }
  return texts.join("\n");
}
