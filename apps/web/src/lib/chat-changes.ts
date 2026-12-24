import { chatDiffLines, type ChatDiffLines, type ChatDiffSource } from "./chat-diff";
import type { ChatMessage, ChatTool, ChatToolLocation } from "./chat-fold";

export type ChatEdit = ChatDiffLines & {
  /** The line of the file, after the edit, at which the first line of the diff is. */
  startLine?: number;
};

export type ChatFileChange = {
  /** The path as the agent sent it. */
  path: string;
  additions: number;
  deletions: number;
  edits: readonly ChatEdit[];
};

/** The files that the completed tools of the messages changed, in the order of their first edit. */
export function chatFileChanges(messages: readonly ChatMessage[]): ChatFileChange[] {
  const files = new Map<string, ChatEdit[]>();
  for (const message of messages) {
    for (const part of message.role === "assistant" ? message.parts : []) {
      if (part.type === "tool" && part.tool.status === "completed") {
        addEdits(files, part.tool);
      }
    }
  }

  return [...files].map(([path, edits]) => ({
    path,
    additions: edits.reduce((sum, edit) => sum + edit.additions, 0),
    deletions: edits.reduce((sum, edit) => sum + edit.deletions, 0),
    edits,
  }));
}

export type ChangeTotals = Pick<ChatFileChange, "additions" | "deletions">;

export function changeTotals(files: readonly ChatFileChange[]): ChangeTotals {
  return {
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0),
  };
}

function counted(count: number, word: string): string {
  return `${String(count)} ${word}${count === 1 ? "" : "s"}`;
}

export function fileCountWords(count: number): string {
  return counted(count, "file");
}

export function changeCountWords({ additions, deletions }: ChangeTotals): string {
  return `${counted(additions, "line")} added, ${counted(deletions, "line")} removed`;
}

function sameEdits(one: ChatFileChange, other: ChatFileChange): boolean {
  return one.edits.length === other.edits.length
    && one.edits.every(({ lines, startLine }, index) => {
      const edit = other.edits[index]!;
      return lines === edit.lines && startLine === edit.startLine;
    });
}

/** `next` with the identity of each file of `previous` that did not change, or `previous` when no file changed. */
export function keptFileChanges(
  previous: readonly ChatFileChange[],
  next: readonly ChatFileChange[],
): readonly ChatFileChange[] {
  const known = new Map(previous.map((file) => [file.path, file]));
  const kept = next.map((file) => {
    const before = known.get(file.path);
    return before !== undefined && sameEdits(before, file) ? before : file;
  });
  return kept.length === previous.length && kept.every((file, index) => file === previous[index]) ? previous : kept;
}

/** The messages after the last user message, or all messages when there is no user message. */
export function lastReply(messages: readonly ChatMessage[]): readonly ChatMessage[] {
  return messages.slice(messages.findLastIndex((message) => message.role === "user") + 1);
}

function addEdits(files: Map<string, ChatEdit[]>, tool: ChatTool): void {
  const diffs = tool.content.filter((item) => item.type === "diff");

  diffs.forEach((diff, index) => {
    const startLine = startLineOf(diff, tool.locations?.[index]);
    const edit: ChatEdit = { ...chatDiffLines(diff), ...(startLine === undefined ? {} : { startLine }) };
    const edits = files.get(diff.path);
    if (edits === undefined) {
      files.set(diff.path, [edit]);
    } else {
      edits.push(edit);
    }
  });
}

/** Claude sends one location for each diff, in the same order, and line 0 for an edit that empties the file. */
function startLineOf(diff: ChatDiffSource, location: ChatToolLocation | undefined): number | undefined {
  if (location?.line !== undefined) {
    return Math.max(location.line, 1);
  }
  return diff.oldText === null ? 1 : undefined;
}
