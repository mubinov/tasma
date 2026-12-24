import type { AcpObject, ChatEvent } from "@tasma/protocol";
import { describe, expect, it } from "vitest";
import {
  changeCountWords,
  changeTotals,
  chatFileChanges,
  fileCountWords,
  keptFileChanges,
  lastReply,
} from "../../src/lib/chat-changes";
import { CHAT_VIEW_START, foldChatEntries, type ChatMessage } from "../../src/lib/chat-fold";
import {
  BASH_OPTIONS,
  chatEntries,
  EDIT_LOG,
  PARSER_AGENT,
  permissionRequest,
  permissionResolved,
  subagents,
  textChunk,
  toolCall,
  toolCallUpdate,
  turnEnd,
  userMessage,
} from "../chat-fixtures";
import { CODEX_EDIT_LOG, CODEX_FOLDER } from "../codex-fixtures";

const CART = "/work/saga/src/cart.ts";
const ORDER = "/work/saga/src/order.ts";

function messagesOf(events: readonly ChatEvent[]): readonly ChatMessage[] {
  return foldChatEntries(CHAT_VIEW_START, chatEntries(events)).messages;
}

function diffOf(path: string, oldText: string | null, newText: string): AcpObject {
  return { type: "diff", path, oldText, newText };
}

/** An edit of Claude that completes: the call, the result, and the update of the hook with the final diffs. */
function claudeEdit(toolCallId: string, content: readonly AcpObject[], locations: readonly AcpObject[]): ChatEvent[] {
  return [
    toolCall({ toolCallId, title: "Edit", kind: "edit", status: "pending", rawInput: {}, content: [], locations: [] }),
    toolCallUpdate({ toolCallId, status: "completed" }),
    toolCallUpdate({ toolCallId, content, locations }),
  ];
}

/** An edit that changes one line of the file into another one. */
function lineEdit(toolCallId: string, path: string, line = 1): ChatEvent[] {
  return claudeEdit(toolCallId, [diffOf(path, "old", "new")], [{ path, line }]);
}

describe("chatFileChanges", () => {
  it("joins two edits of one file, with the sums of the counts and the start line of each edit", () => {
    const messages = messagesOf([
      userMessage("Change the cart."),
      ...claudeEdit("t1", [diffOf(CART, "a\nb\n", "a\nc\nd\n")], [{ path: CART, line: 4 }]),
      ...claudeEdit("t2", [diffOf(CART, "x\ny\n", "x\n")], [{ path: CART, line: 20 }]),
    ]);

    expect(chatFileChanges(messages)).toEqual([
      {
        path: CART,
        additions: 2,
        deletions: 2,
        edits: [
          {
            startLine: 4,
            additions: 2,
            deletions: 1,
            lines: [
              { kind: "context", text: "a" },
              { kind: "removed", text: "b" },
              { kind: "added", text: "c" },
              { kind: "added", text: "d" },
            ],
          },
          {
            startLine: 20,
            additions: 0,
            deletions: 1,
            lines: [
              { kind: "context", text: "x" },
              { kind: "removed", text: "y" },
            ],
          },
        ],
      },
    ]);
  });

  it("gives each diff of a tool the location at the same position", () => {
    const messages = messagesOf(
      claudeEdit("t1", [diffOf(CART, "a", "b"), diffOf(CART, "c", "d")], [{ path: CART, line: 3 }, { path: CART, line: 40 }]),
    );

    expect(chatFileChanges(messages)).toMatchObject([
      { path: CART, additions: 2, deletions: 2, edits: [{ startLine: 3 }, { startLine: 40 }] },
    ]);
  });

  it("reads the edit and the new file of a Claude chat, whose location has no line", () => {
    const changes = chatFileChanges(foldChatEntries(CHAT_VIEW_START, EDIT_LOG).messages);

    expect(changes).toMatchObject([
      { path: "/work/saga/src/parser.ts", additions: 1, deletions: 1, edits: [{ startLine: 1 }] },
      { path: "/work/saga/src/lexer.ts", additions: 1, deletions: 0, edits: [{ startLine: 1 }] },
    ]);
  });

  it("reads two files of one Codex tool, and gives a start line only to the new file", () => {
    const changes = chatFileChanges(foldChatEntries(CHAT_VIEW_START, CODEX_EDIT_LOG).messages);

    expect(changes).toMatchObject([
      { path: `${CODEX_FOLDER}/notes.txt`, additions: 1, deletions: 1 },
      { path: `${CODEX_FOLDER}/todo.txt`, additions: 1, deletions: 0, edits: [{ startLine: 1 }] },
    ]);
    expect(changes[0]!.edits).toHaveLength(1);
    expect(changes[0]!.edits[0]).not.toHaveProperty("startLine");
  });

  it("gives no start line to a Claude edit whose location has no line", () => {
    const [change] = chatFileChanges(messagesOf(claudeEdit("t1", [diffOf(CART, "a", "b")], [{ path: CART }])));

    expect(change!.edits[0]).not.toHaveProperty("startLine");
  });

  it("starts an edit with a location of line 0 at line 1", () => {
    const messages = messagesOf(claudeEdit("t1", [diffOf(CART, "a", "")], [{ path: CART, line: 0 }]));

    expect(chatFileChanges(messages)).toMatchObject([{ additions: 0, deletions: 1, edits: [{ startLine: 1 }] }]);
  });

  it("leaves out an edit that failed, was refused, is pending, still runs, or was stopped", () => {
    const content = [diffOf(CART, "a", "b")];
    const locations = [{ path: CART, line: 1 }];
    const edit = { title: "Edit", kind: "edit", content, locations };
    const messages = messagesOf([
      userMessage("Change the cart."),
      toolCall({ ...edit, toolCallId: "stopped", status: "in_progress" }),
      turnEnd("cancelled"),
      userMessage("Again."),
      toolCall({ ...edit, toolCallId: "failed", status: "pending" }),
      toolCallUpdate({ toolCallId: "failed", status: "failed" }),
      permissionRequest("r1", { ...edit, toolCallId: "refused", status: "pending" }, BASH_OPTIONS),
      permissionResolved("r1", { outcome: "selected", optionId: "reject-once" }),
      toolCallUpdate({ toolCallId: "refused", status: "failed" }),
      toolCall({ ...edit, toolCallId: "pending", status: "pending" }),
      toolCall({ ...edit, toolCallId: "runs", status: "in_progress" }),
    ]);

    expect(chatFileChanges(messages)).toEqual([]);
  });

  it("counts an edit that completes after its turn ended", () => {
    const messages = messagesOf([
      toolCall({ toolCallId: "t1", kind: "edit", status: "in_progress", content: [diffOf(CART, "a", "b")] }),
      turnEnd(),
      toolCallUpdate({ toolCallId: "t1", status: "completed" }),
    ]);

    expect(chatFileChanges(messages)).toMatchObject([{ path: CART, additions: 1, deletions: 1 }]);
  });

  it("counts an edit of a subagent that asked for permission", () => {
    const content = [diffOf(CART, "a", "b")];
    const edit = { toolCallId: "t1", title: "Edit", kind: "edit", status: "pending", content };
    const messages = messagesOf([
      userMessage("Change the cart."),
      subagents(PARSER_AGENT),
      permissionRequest("r1", edit, BASH_OPTIONS, PARSER_AGENT.id),
      permissionResolved("r1", { outcome: "selected", optionId: "allow-once" }),
      toolCallUpdate({ toolCallId: "t1", status: "completed" }),
      toolCallUpdate({ toolCallId: "t1", content, locations: [{ path: CART, line: 7 }] }),
    ]);

    expect(chatFileChanges(messages)).toMatchObject([
      { path: CART, additions: 1, deletions: 1, edits: [{ startLine: 7 }] },
    ]);
  });

  it("gives an edit with no lines for a file that Codex only renames", () => {
    const messages = messagesOf([
      toolCall({
        toolCallId: "t1",
        title: "Editing files",
        kind: "edit",
        status: "in_progress",
        content: [{ ...diffOf(ORDER, "", ""), _meta: { kind: "update" } }],
      }),
      toolCallUpdate({ toolCallId: "t1", status: "completed" }),
    ]);

    expect(chatFileChanges(messages)).toEqual([
      { path: ORDER, additions: 0, deletions: 0, edits: [{ lines: [], additions: 0, deletions: 0 }] },
    ]);
  });

  it("gives all lines of an edit with more than 300 rows, with no marks", () => {
    const texts = Array.from({ length: 400 }, (_, index) => `line ${String(index)}`);
    const [change] = chatFileChanges(messagesOf(claudeEdit("t1", [diffOf(CART, null, texts.join("\n"))], [{ path: CART }])));

    expect(change!.additions).toBe(400);
    expect(change!.edits[0]!.lines).toEqual(texts.map((text) => ({ kind: "added", text })));
  });

  it("keeps the files in the order of their first edit", () => {
    const messages = messagesOf([...lineEdit("t1", ORDER), ...lineEdit("t2", CART), ...lineEdit("t3", ORDER, 9)]);

    expect(chatFileChanges(messages)).toMatchObject([
      { path: ORDER, edits: [{ startLine: 1 }, { startLine: 9 }] },
      { path: CART, edits: [{ startLine: 1 }] },
    ]);
  });

  it("gives only the edits of one message", () => {
    const messages = messagesOf([
      userMessage("Change the cart."),
      ...lineEdit("t1", CART),
      turnEnd(),
      userMessage("Change the order."),
      ...lineEdit("t2", ORDER),
      turnEnd(),
    ]);

    expect(chatFileChanges([messages[1]!]).map(({ path }) => path)).toEqual([CART]);
    expect(chatFileChanges([messages[3]!]).map(({ path }) => path)).toEqual([ORDER]);
  });
});

describe("lastReply", () => {
  it("gives the messages after the last user message", () => {
    const messages = messagesOf([
      userMessage("Change the cart."),
      ...lineEdit("t1", CART),
      turnEnd(),
      userMessage("Change the order."),
      ...lineEdit("t2", ORDER),
      turnEnd(),
    ]);

    expect(lastReply(messages)).toEqual([messages[3]]);
    expect(chatFileChanges(lastReply(messages)).map(({ path }) => path)).toEqual([ORDER]);
  });

  it("gives no message when the user message is the last one", () => {
    expect(lastReply(messagesOf([textChunk("Hello."), userMessage("Change the cart.")]))).toEqual([]);
  });

  it("leaves out an edit of an earlier message that completes after the last user message", () => {
    const messages = messagesOf([
      userMessage("Change the cart."),
      toolCall({ toolCallId: "t1", kind: "edit", status: "in_progress", content: [diffOf(CART, "a", "b")] }),
      userMessage("Then the order."),
      toolCallUpdate({ toolCallId: "t1", status: "completed" }),
      ...lineEdit("t2", ORDER),
    ]);

    expect(chatFileChanges(messages).map(({ path }) => path)).toEqual([CART, ORDER]);
    expect(chatFileChanges(lastReply(messages)).map(({ path }) => path)).toEqual([ORDER]);
  });

  it("gives all messages when there is no user message", () => {
    const messages = messagesOf(lineEdit("t1", CART));

    expect(messages).toHaveLength(1);
    expect(lastReply(messages)).toEqual(messages);
  });
});

describe("the counts", () => {
  it("adds the lines of all files", () => {
    const files = chatFileChanges(messagesOf([
      ...claudeEdit("t1", [diffOf(CART, "a", "b\nc")], []),
      ...claudeEdit("t2", [diffOf(ORDER, "a", "b")], []),
    ]));

    expect(changeTotals(files)).toEqual({ additions: 3, deletions: 2 });
    expect(changeTotals([])).toEqual({ additions: 0, deletions: 0 });
  });

  it("uses the singular for one", () => {
    expect(changeCountWords({ additions: 1, deletions: 2 })).toBe("1 line added, 2 lines removed");
    expect(changeCountWords({ additions: 0, deletions: 1 })).toBe("0 lines added, 1 line removed");
    expect([fileCountWords(1), fileCountWords(2)]).toEqual(["1 file", "2 files"]);
  });
});

describe("keptFileChanges", () => {
  const entries = chatEntries([
    ...lineEdit("t1", CART),
    ...lineEdit("t2", ORDER),
    ...lineEdit("t3", CART, 9),
    toolCallUpdate({ toolCallId: "t2", locations: [{ path: ORDER, line: 5 }] }),
  ]);
  /** The files after each of the first `count` events of one log. */
  const filesAt = (() => {
    const views = entries.reduce(
      (all, entry) => [...all, foldChatEntries(all.at(-1)!, [entry])],
      [CHAT_VIEW_START],
    );
    return (count: number) => chatFileChanges(views[count]!.messages);
  })();

  it("gives the same list when no file changed", () => {
    const before = filesAt(6);

    expect(filesAt(6)).not.toBe(before);
    expect(keptFileChanges(before, filesAt(6))).toBe(before);
  });

  it("keeps the identity of a file that did not change beside one that did", () => {
    const before = filesAt(6);
    const added = keptFileChanges(before, filesAt(9));
    expect(added[0]).not.toBe(before[0]);
    expect(added[0]!.edits).toHaveLength(2);
    expect(added[1]).toBe(before[1]);

    const moved = keptFileChanges(added, filesAt(10));
    expect(moved[0]).toBe(added[0]);
    expect(moved[1]!.edits[0]!.startLine).toBe(5);
  });

  it("gives a new list for a new file, and for a file that left", () => {
    const one = filesAt(3);
    const two = keptFileChanges(one, filesAt(6));

    expect(two.map(({ path }) => path)).toEqual([CART, ORDER]);
    expect(two[0]).toBe(one[0]);
    expect(keptFileChanges(two, filesAt(3))).toEqual(one);
  });
});
