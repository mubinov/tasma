import { diffLines } from "diff";
import type { ChatToolContent } from "./chat-fold";

export type ChatDiffLine = { kind: "context" | "added" | "removed"; text: string };

export type ChatDiffSource = Omit<Extract<ChatToolContent, { type: "diff" }>, "type">;

export type ChatDiffLines = { lines: readonly ChatDiffLine[]; additions: number; deletions: number };

/** jsdiff takes time quadratic in the edit distance: 500 lines keep one diff under about 40 ms. */
const DIFF_EDIT_LIMIT = 500;

/** The fold keeps the identity of a diff that did not change, so a new chat event compares only new diffs. */
const DIFF_LINES = new WeakMap<ChatDiffSource, ChatDiffLines>();

/**
 * Every line of a diff, with no marks. A change above `DIFF_EDIT_LIMIT` lines
 * gives the whole old text as removed and the whole new text as added.
 */
export function chatDiffLines(diff: ChatDiffSource): ChatDiffLines {
  const known = DIFF_LINES.get(diff);
  if (known !== undefined) {
    return known;
  }

  const oldText = diff.oldText ?? "";
  const changes = diffLines(oldText, diff.newText, { maxEditLength: DIFF_EDIT_LIMIT }) ?? [
    { removed: true, added: false, value: oldText },
    { removed: false, added: true, value: diff.newText },
  ];
  const lines = changes.flatMap((change) => {
    const kind = change.added ? "added" : change.removed ? "removed" : "context";
    return lineTexts(change.value).map((text): ChatDiffLine => ({ kind, text }));
  });

  const result: ChatDiffLines = {
    lines,
    additions: lines.filter((line) => line.kind === "added").length,
    deletions: lines.filter((line) => line.kind === "removed").length,
  };
  DIFF_LINES.set(diff, result);
  return result;
}

/** The lines of a text, with no empty line after a final line end. */
export function lineTexts(text: string): string[] {
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") {
    lines.pop();
  }
  return lines;
}
