import { useEffect, useState } from "react";
import { splitLines } from "./code-text";
import { codeColorClient } from "./shiki-client";
import type { CodeToken } from "./shiki-tokenize";

export type { CodeToken };

export type ColoredLines = readonly (readonly CodeToken[])[];

type Colors = { text: string; language: string; lines: ColoredLines };

/** The colours of the lines from the top that are the same in both texts. */
function keptLines(colors: Colors, text: string): ColoredLines {
  const before = splitLines(colors.text);
  const after = splitLines(text);
  const changed = colors.lines.findIndex((_, index) => before[index] !== after[index]);
  return changed < 0 ? colors.lines : colors.lines.slice(0, changed);
}

/** The coloured lines from the top. A line with no entry is plain. */
export function useCodeColors(text: string, language: string): ColoredLines {
  const [colors, setColors] = useState<Colors>({ text, language, lines: [] });

  if (colors.text !== text || colors.language !== language) {
    setColors({ text, language, lines: colors.language === language ? keptLines(colors, text) : [] });
  }

  useEffect(() => {
    let next = 0;
    return codeColorClient.color(text, language, (part) => {
      const start = next;
      next += part.length;
      setColors((current) => {
        // A part can come after the commit of a new text, and before the cleanup that cancels this job.
        if (current.text !== text || current.language !== language) {
          return current;
        }
        return {
          ...current,
          lines: [...current.lines.slice(0, start), ...part, ...current.lines.slice(start + part.length)],
        };
      });
    });
  }, [text, language]);

  return colors.lines;
}
