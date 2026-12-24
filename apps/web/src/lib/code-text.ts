const TAB_WIDTH = 4;

export type TextPosition = {
  /** From 0. */
  line: number;
  column: number;
};

/** The lines of a text without their endings. A `\r` with no `\n` after it is a character of its line. */
export function splitLines(text: string): string[] {
  return text.split(/\r?\n/);
}

/**
 * The lines of a text, and the columns of the longest one: a tab goes to its
 * next stop, and a character outside ASCII takes 2.
 */
export function measureLines(text: string): { lines: string[]; columns: number } {
  const lines = splitLines(text);
  return { lines, columns: lines.reduce((longest, line) => Math.max(longest, columnsOf(line)), 0) };
}

export function columnsOf(line: string): number {
  let columns = 0;
  for (let index = 0; index < line.length; index += 1) {
    const code = line.charCodeAt(index);
    if (code === 9) {
      columns += TAB_WIDTH - (columns % TAB_WIDTH);
    } else if (code < 0x80) {
      columns += 1;
    } else if (code < 0xdc00 || code > 0xdfff) {
      // The second half of a surrogate pair is not a character of its own.
      columns += 2;
    }
  }
  return columns;
}

/** The part of `text` between two positions, in either order, with the line endings of `text`. */
export function textBetween(text: string, one: TextPosition, other: TextPosition): string {
  const offsets = [offsetOf(text, one), offsetOf(text, other)];
  return text.slice(Math.min(...offsets), Math.max(...offsets));
}

function offsetOf(text: string, { line, column }: TextPosition): number {
  let start = 0;
  for (let index = 0; index < line; index += 1) {
    start = text.indexOf("\n", start) + 1;
  }
  return start + column;
}
