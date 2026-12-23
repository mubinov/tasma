import type { AcpObject } from "@tasma/protocol";

export const TITLE_LENGTH = 200;
const PROMPT_PREFIX_LENGTH = 300;

/** The first line with text, cut at `TITLE_LENGTH` code points so a cut never splits a surrogate pair. */
export function titleOf(text: string): string {
  const line = text.trimStart().split(/[\r\n]/, 1)[0]!.trimEnd();
  // A code point takes one or two code units, so the slice holds the first `TITLE_LENGTH` code points.
  return Array.from(line.slice(0, 2 * TITLE_LENGTH)).slice(0, TITLE_LENGTH).join("");
}

const collapse = (text: string): string => text.replace(/\s+/g, " ").trim();

/**
 * A prompt can hold megabytes, so the head alone is collapsed when it gives
 * more than `PROMPT_PREFIX_LENGTH` code points. The last point of the head can
 * be half of a surrogate pair that the cut split.
 */
export function normalTitleText(text: string): string {
  const head = Array.from(collapse(text.slice(0, 4 * PROMPT_PREFIX_LENGTH)));
  const points = head.length > PROMPT_PREFIX_LENGTH
    ? head
    : Array.from(collapse(text).slice(0, 2 * PROMPT_PREFIX_LENGTH));
  return points.slice(0, PROMPT_PREFIX_LENGTH).join("");
}

export function agentTitle(update: AcpObject): string | undefined {
  return update.sessionUpdate === "session_info_update" && typeof update.title === "string" ? update.title : undefined;
}

export function isFallbackTitle(raw: string, sent: readonly string[]): boolean {
  const title = normalTitleText(raw);
  if (title.includes("file://")) return true;
  if (title.endsWith("…")) {
    const prefix = title.slice(0, -1).trimEnd();
    return prefix !== "" && sent.some((prompt) => prompt.startsWith(prefix));
  }
  return sent.includes(title);
}
