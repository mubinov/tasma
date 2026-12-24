import type { ChatMessage, ChatTool, ChatToolLocation } from "./chat-fold";
import { chatDiffLines, type ChatDiffLines, type ChatDiffSource } from "./chat-messages";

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
