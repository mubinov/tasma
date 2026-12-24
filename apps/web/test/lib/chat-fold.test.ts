import { CHAT_START, foldChat, type AcpObject, type ChatEntry, type ChatEvent, type ChatFile } from "@tasma/protocol";
import { describe, expect, it } from "vitest";
import {
  CHAT_VIEW_START,
  chatCommands,
  foldChatEntries,
  type ChatAgentMessage,
  type ChatCommand,
  type ChatOption,
  type ChatOptionValue,
  type ChatPart,
  type ChatQuestion,
  type ChatQuestionField,
  type ChatTool,
  type ChatView,
} from "../../src/lib/chat-fold";
import {
  agentUpdate,
  atSeq,
  background,
  BASH_OPTIONS,
  BOOLEAN_OPTION,
  CHAT_FIXTURES,
  chatEntries,
  commandsUpdate,
  EDIT_LOG,
  IMAGE_FILE,
  MODEL_OPTION,
  modeOption,
  modeUpdate,
  optionsUpdate,
  PARSER_AGENT,
  PERMISSION_LOG,
  permissionRequest,
  permissionResolved,
  PRINTER_AGENT,
  planUpdate,
  QUESTION_LOG,
  questionRequest,
  questionResolved,
  QUESTIONS_LOG,
  REFUSAL_LOG,
  subagents,
  SUBAGENTS_STOPPED,
  TERMINAL_LOG,
  TEXT_FILE,
  TEXT_LOG,
  textChunk,
  thoughtChunk,
  toolCall,
  toolCallUpdate,
  turnEnd,
  userMessage,
} from "../chat-fixtures";
import { CODEX_FIXTURES } from "../codex-fixtures";

const ALL_FIXTURES = { ...CHAT_FIXTURES, ...CODEX_FIXTURES };

/** Folds the events after the view, with `seq` from the next number up. */
function foldEvents(events: readonly ChatEvent[], view: ChatView = CHAT_VIEW_START): ChatView {
  return foldChatEntries(view, chatEntries(events, view.seq + 1));
}

function agentAt(view: ChatView, index: number): ChatAgentMessage {
  const message = view.messages[index];
  if (message?.role !== "assistant") {
    throw new Error(`message ${index} is not an assistant message`);
  }
  return message;
}

function partsAt(view: ChatView, index: number): readonly ChatPart[] {
  return agentAt(view, index).parts;
}

function toolsOf(view: ChatView): ChatTool[] {
  return view.messages.flatMap((message) =>
    message.role === "assistant" ? message.parts.flatMap((part) => (part.type === "tool" ? [part.tool] : [])) : [],
  );
}

function toolOf(view: ChatView, id: string): ChatTool {
  const found = toolsOf(view).find((each) => each.id === id);
  if (found === undefined) {
    throw new Error(`no tool ${id}`);
  }
  return found;
}

/** The questions of the question parts, in the order of the messages. */
function questionsOf(view: ChatView): ChatQuestion[] {
  return view.messages.flatMap((message) =>
    message.role === "assistant" ? message.parts.flatMap((part) => (part.type === "question" ? [part.question] : [])) : [],
  );
}

function tool(fields: Partial<ChatTool> & Pick<ChatTool, "id" | "startedAt">): ChatTool {
  return { title: "", kind: "other", status: "pending", stopped: false, content: [], terminals: {}, ...fields };
}

function foldOf(entries: readonly ChatEntry[]) {
  return entries.reduce((fold, entry) => foldChat(fold, entry.event), CHAT_START);
}

const NAME_SCHEMA = {
  type: "object",
  properties: { name: { type: "string", title: "Name", enum: ["lexer", "scanner"] } },
};

const NAME_FIELD: ChatQuestionField = {
  name: "name",
  type: "string",
  title: "Name",
  required: false,
  multiple: false,
  choices: [
    { value: "lexer", label: "lexer" },
    { value: "scanner", label: "scanner" },
  ],
};

/** A field of type string with no choices and no limits. */
function textField(fields: Partial<ChatQuestionField> & { name: string }): ChatQuestionField {
  return { type: "string", required: false, multiple: false, choices: [], ...fields };
}

describe("foldChatEntries: user", () => {
  it("adds a user message with the id u<seq>", () => {
    const view = foldEvents([userMessage("Rename the parser.")]);

    expect(view.messages).toEqual([{ role: "user", id: "u1", seq: 1, at: atSeq(1), text: "Rename the parser." }]);
  });

  it("keeps the requests that were open when the message came", () => {
    const view = foldEvents([
      userMessage("Go."),
      permissionRequest("r1", { toolCallId: "t1" }, []),
      questionRequest("q1", { message: "Which name?", requestedSchema: {} }),
      permissionResolved("r1", { outcome: "selected", optionId: "allow-once" }),
      userMessage("Go on."),
    ]);

    expect(view.messages.at(-1)).toEqual({ role: "user", id: "u5", seq: 5, at: atSeq(5), text: "Go on.", openRequests: ["q1"] });
  });

  it("keeps the files of the message in their order, and gives a message with no files no files field", () => {
    const files = [IMAGE_FILE, TEXT_FILE];
    const view = foldEvents([{ kind: "user", text: "See these.", client: "web-1", files }, userMessage("Go on.")]);

    expect(view.messages).toEqual([
      { role: "user", id: "u1", seq: 1, at: atSeq(1), text: "See these.", files },
      { role: "user", id: "u2", seq: 2, at: atSeq(2), text: "Go on." },
    ]);
    expect("files" in view.messages[1]!).toBe(false);
  });

  it("leaves out each file of a hand-edited log that has not the shape of a stored file, and a files value that is no list", () => {
    const good = TEXT_FILE;
    const bad = [
      "checkout.log",
      null,
      { ...good, kind: "pdf" },
      { ...good, mediaType: 7 },
      { ...good, id: 7 },
      { ...good, name: null },
      { ...good, size: "3000" },
      { ...good, size: -1 },
      { ...good, size: 1.5 },
    ];
    const view = foldEvents([
      { kind: "user", text: "See it.", client: "web-1", files: [...bad, good] as unknown as ChatFile[] },
      { kind: "user", text: "Go on.", client: "web-1", files: "checkout.log" as unknown as ChatFile[] },
    ]);

    expect(view.messages[0]).toEqual({ role: "user", id: "u1", seq: 1, at: atSeq(1), text: "See it.", files: [good] });
    expect("files" in view.messages[1]!).toBe(false);
  });

  it("closes the open message before it adds the user message", () => {
    const view = foldEvents([textChunk("Ready."), userMessage("Go on."), textChunk("Working.")]);

    expect(view.messages).toEqual([
      { role: "assistant", id: "a1", seq: 1, at: atSeq(1), lastAt: atSeq(1), parts: [{ type: "text", text: "Ready." }], open: false, running: false },
      { role: "user", id: "u2", seq: 2, at: atSeq(2), text: "Go on." },
      { role: "assistant", id: "a3", seq: 3, at: atSeq(3), lastAt: atSeq(3), parts: [{ type: "text", text: "Working." }], open: true, running: true },
    ]);
  });
});

describe("foldChatEntries: text and thought chunks", () => {
  it("keeps the seq of the entry that started a message when later entries add parts to it", () => {
    const view = foldEvents([userMessage("Hi."), textChunk("Hello, ", "m1"), textChunk("there.", "m1"), turnEnd()]);

    expect(view.messages.map(({ seq }) => seq)).toEqual([1, 2]);
  });

  it("joins chunks with the same message id into one text part", () => {
    const view = foldEvents([userMessage("Hi."), textChunk("Hello, ", "m1"), textChunk("there.", "m1")]);

    expect(partsAt(view, 1)).toEqual([{ type: "text", text: "Hello, there.", messageId: "m1" }]);
  });

  it("starts a new text part for a new message id", () => {
    const view = foldEvents([textChunk("One.", "m1"), textChunk("Two.", "m2")]);

    expect(partsAt(view, 0)).toEqual([
      { type: "text", text: "One.", messageId: "m1" },
      { type: "text", text: "Two.", messageId: "m2" },
    ]);
  });

  it("starts a new text part after a thought, with the same message id", () => {
    const view = foldEvents([textChunk("One.", "m1"), thoughtChunk("Hmm.", "m1"), textChunk("Two.", "m1")]);

    expect(partsAt(view, 0)).toEqual([
      { type: "text", text: "One.", messageId: "m1" },
      { type: "reasoning", text: "Hmm.", messageId: "m1" },
      { type: "text", text: "Two.", messageId: "m1" },
    ]);
  });

  it("joins thought chunks with the same message id into one reasoning part", () => {
    const view = foldEvents([thoughtChunk("Looking ", "m1"), thoughtChunk("around.", "m1")]);

    expect(partsAt(view, 0)).toEqual([{ type: "reasoning", text: "Looking around.", messageId: "m1" }]);
  });

  it("counts a null or a non-string message id as absent", () => {
    const view = foldEvents([
      textChunk("One, ", null),
      textChunk("two, "),
      agentUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "three." }, messageId: 7 }),
    ]);

    expect(partsAt(view, 0)).toEqual([{ type: "text", text: "One, two, three." }]);
  });

  it("skips a chunk whose content is not text, and opens no message for it", () => {
    const image = { type: "image", data: "aGVsbG8=", mimeType: "image/png" };
    const view = foldEvents([
      agentUpdate({ sessionUpdate: "agent_message_chunk", content: image }),
      agentUpdate({ sessionUpdate: "agent_thought_chunk", content: "plain" }),
      agentUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: 3 } }),
    ]);

    expect(view.messages).toEqual([]);
    expect(view.seq).toBe(3);
  });

  it("adds no part to the open message for a chunk that is not text", () => {
    const view = foldEvents([
      textChunk("One."),
      agentUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "audio", data: "", mimeType: "audio/wav" } }),
    ]);

    expect(partsAt(view, 0)).toEqual([{ type: "text", text: "One." }]);
  });
});

describe("foldChatEntries: a user message inside a text of the agent", () => {
  it("continues the text above the user message with a chunk of the same message id", () => {
    const view = foldEvents([userMessage("List."), textChunk("One, ", "m1"), userMessage("And lantern."), textChunk("two.", "m1")]);

    expect(view.messages).toEqual([
      { role: "user", id: "u1", seq: 1, at: atSeq(1), text: "List." },
      {
        role: "assistant",
        id: "a2",
        seq: 2,
        at: atSeq(2),
        lastAt: atSeq(4),
        parts: [{ type: "text", text: "One, two.", messageId: "m1" }],
        open: false,
        running: false,
      },
      { role: "user", id: "u3", seq: 3, at: atSeq(3), text: "And lantern." },
    ]);
  });

  it("continues the text above two user messages", () => {
    const view = foldEvents([textChunk("One, ", "m1"), userMessage("Go on."), userMessage("And lantern."), textChunk("two.", "m1")]);

    expect(view.messages.map(({ id }) => id)).toEqual(["a1", "u2", "u3"]);
    expect(partsAt(view, 0)).toEqual([{ type: "text", text: "One, two.", messageId: "m1" }]);
  });

  it("continues a thought above the user message", () => {
    const view = foldEvents([thoughtChunk("Looking ", "m1"), userMessage("Go on."), thoughtChunk("around.", "m1")]);

    expect(view.messages.map(({ id }) => id)).toEqual(["a1", "u2"]);
    expect(partsAt(view, 0)).toEqual([{ type: "reasoning", text: "Looking around.", messageId: "m1" }]);
  });

  it("shows the next message of the agent below the user message, after the text above it ended", () => {
    const view = foldEvents([
      userMessage("List."),
      textChunk("One, ", "m1"),
      userMessage("And lantern."),
      textChunk("two.", "m1"),
      textChunk("Lantern.", "m2"),
    ]);

    expect(view.messages.map(({ id }) => id)).toEqual(["u1", "a2", "u3", "a5"]);
    expect(partsAt(view, 1)).toEqual([{ type: "text", text: "One, two.", messageId: "m1" }]);
    expect(agentAt(view, 3)).toMatchObject({ parts: [{ type: "text", text: "Lantern.", messageId: "m2" }], open: true, running: true });
  });

  it.each<[string, ChatEvent[], ChatEvent]>([
    ["a chunk with another message id", [textChunk("One, ", "m1")], textChunk("two.", "m2")],
    ["a chunk with no message id", [textChunk("One, ")], textChunk("two.")],
    ["a chunk of another type", [thoughtChunk("Hmm.", "m1")], textChunk("two.", "m1")],
    [
      "a chunk after a tool call",
      [textChunk("One, ", "m1"), toolCall({ toolCallId: "t1", title: "pnpm test", status: "completed" })],
      textChunk("two.", "m1"),
    ],
    ["a chunk with no agent message before it", [], textChunk("two.", "m1")],
  ])("opens a new agent message below the user message for %s", (_case, before, chunk) => {
    const start = foldEvents([...before, userMessage("Go on.")]);
    const view = foldEvents([chunk], start);

    expect(view.messages.slice(0, -1)).toEqual(start.messages);
    expect(view.messages.at(-1)).toMatchObject({
      role: "assistant",
      id: `a${start.seq + 1}`,
      parts: [{ type: "text", text: "two." }],
      open: true,
      running: true,
    });
  });
});

describe("foldChatEntries: plan", () => {
  it("adds a plan part, and replaces its entries at its place on the next plan", () => {
    const view = foldEvents([
      planUpdate(["Read", "in_progress"], ["Write", "pending"]),
      textChunk("Reading."),
      planUpdate(["Read", "completed"], ["Write", "in_progress"]),
    ]);

    expect(partsAt(view, 0)).toEqual([
      {
        type: "plan",
        entries: [
          { content: "Read", status: "completed" },
          { content: "Write", status: "in_progress" },
        ],
      },
      { type: "text", text: "Reading." },
    ]);
  });

  it("skips an entry with no string content, and reads an unknown status as pending", () => {
    const view = foldEvents([
      agentUpdate({
        sessionUpdate: "plan",
        entries: [
          { content: "Read", status: "done" },
          { content: 4, status: "pending" },
          { status: "pending" },
          "Write",
          { content: "Test" },
        ],
      }),
    ]);

    expect(partsAt(view, 0)).toEqual([
      {
        type: "plan",
        entries: [
          { content: "Read", status: "pending" },
          { content: "Test", status: "pending" },
        ],
      },
    ]);
  });

  it("reads a plan with no entry list as an empty plan", () => {
    const view = foldEvents([planUpdate(["Read", "pending"]), agentUpdate({ sessionUpdate: "plan" })]);

    expect(partsAt(view, 0)).toEqual([{ type: "plan", entries: [] }]);
  });
});

describe("foldChatEntries: tool calls", () => {
  it("adds a tool part with the fields of the tool call, and takes the fields of each report of the input", () => {
    const first = foldChatEntries(CHAT_VIEW_START, EDIT_LOG.slice(0, 2));
    const view = foldChatEntries(first, EDIT_LOG.slice(2, 5));

    expect(partsAt(first, 1)).toEqual([
      { type: "tool", tool: tool({ id: "toolu_01EditParser", title: "Edit", kind: "edit", startedAt: atSeq(2), input: {}, locations: [] }) },
    ]);
    expect(partsAt(view, 1)).toEqual([
      {
        type: "tool",
        tool: tool({
          id: "toolu_01EditParser",
          title: "Edit src/parser.ts",
          kind: "edit",
          status: "pending",
          startedAt: atSeq(2),
          input: { file_path: "/work/saga/src/parser.ts", old_string: "parse(", new_string: "parseAll(" },
          content: [{ type: "diff", path: "/work/saga/src/parser.ts", oldText: "parse(", newText: "parseAll(" }],
          locations: [{ path: "/work/saga/src/parser.ts" }],
        }),
      },
    ]);
  });

  it("adds a tool with the defaults for an update of an unknown tool", () => {
    const view = foldEvents([toolCallUpdate({ toolCallId: "t1" })]);

    expect(partsAt(view, 0)).toEqual([{ type: "tool", tool: tool({ id: "t1", startedAt: atSeq(1) }) }]);
  });

  it("replaces the fields that are present, keeps those that are null, and replaces the content whole", () => {
    const first = { type: "content", content: { type: "text", text: "first" } };
    const second = { type: "content", content: { type: "text", text: "second" } };
    const third = { type: "content", content: { type: "text", text: "third" } };
    const view = foldEvents([
      toolCall({ toolCallId: "t1", title: "Read", kind: "read", status: "pending", rawInput: { a: 1 }, content: [first, second] }),
      toolCallUpdate({ toolCallId: "t1", title: null, kind: null, status: null, rawInput: null, rawOutput: null, content: null }),
      toolCallUpdate({ toolCallId: "t1", status: "in_progress", content: [third] }),
      toolCallUpdate({ toolCallId: "t1", title: "Read file", rawOutput: { lines: 3 } }),
    ]);

    expect(toolOf(view, "t1")).toEqual(
      tool({
        id: "t1",
        title: "Read file",
        kind: "read",
        status: "in_progress",
        startedAt: atSeq(1),
        input: { a: 1 },
        output: { lines: 3 },
        content: [{ type: "text", text: "third" }],
      }),
    );
  });

  it("does not apply a status that ACP does not define, or a title or a kind that is not a string", () => {
    const view = foldEvents([
      toolCall({ toolCallId: "t1", title: "Read", kind: "read", status: "in_progress" }),
      toolCallUpdate({ toolCallId: "t1", title: 3, kind: false, status: "done" }),
    ]);

    expect(toolOf(view, "t1")).toEqual(tool({ id: "t1", title: "Read", kind: "read", status: "in_progress", startedAt: atSeq(1) }));
  });

  it("changes a tool of an earlier message, and adds no part", () => {
    const before = foldEvents([
      userMessage("Read it."),
      toolCall({ toolCallId: "t1", title: "Read", status: "in_progress" }),
      turnEnd(),
      textChunk("Later."),
    ]);
    const view = foldEvents([toolCallUpdate({ toolCallId: "t1", status: "completed" })], before);

    expect(partsAt(view, 1)).toEqual([
      { type: "tool", tool: tool({ id: "t1", title: "Read", status: "completed", stopped: true, startedAt: atSeq(2) }) },
    ]);
    expect(view.messages[2]).toBe(before.messages[2]);
  });

  it("skips an update with no tool call id", () => {
    const view = foldEvents([
      toolCall({ title: "Read", status: "pending" }),
      toolCallUpdate({ toolCallId: 5, status: "completed" }),
    ]);

    expect(view.messages).toEqual([]);
  });

  it("maps each kind of tool content, and skips what it cannot show", () => {
    const view = foldEvents([
      toolCall({
        toolCallId: "t1",
        content: [
          { type: "content", content: { type: "text", text: "Found 2 files." } },
          { type: "diff", path: "/work/saga/a.ts", oldText: "a", newText: "b" },
          { type: "diff", path: "/work/saga/new.ts", newText: "new" },
          { type: "diff", path: "/work/saga/null.ts", oldText: null, newText: "c" },
          { type: "terminal", terminalId: "term-1" },
          { type: "content", content: { type: "image", data: "aGVsbG8=", mimeType: "image/png" } },
          { type: "content", content: "text" },
          { type: "content", content: { type: "text", text: 1 } },
          { type: "diff", path: 1, newText: "b" },
          { type: "diff", path: "/work/saga/b.ts" },
          { type: "diff", path: "/work/saga/c.ts", oldText: 1, newText: "b" },
          { type: "terminal" },
          { type: "resource_link", uri: "file:///work/saga/a.ts" },
          "text",
          null,
        ],
      }),
    ]);

    expect(toolOf(view, "t1").content).toEqual([
      { type: "text", text: "Found 2 files." },
      { type: "diff", path: "/work/saga/a.ts", oldText: "a", newText: "b" },
      { type: "diff", path: "/work/saga/new.ts", oldText: null, newText: "new" },
      { type: "diff", path: "/work/saga/null.ts", oldText: null, newText: "c" },
      { type: "terminal", terminal: "term-1" },
    ]);
  });

  it("keeps the locations, replaces them with a new list, and keeps them for an update with no list", () => {
    const first = foldEvents([
      toolCall({ toolCallId: "t1", locations: [{ path: "/work/saga/a.ts" }] }),
      toolCallUpdate({ toolCallId: "t1", status: "in_progress" }),
      toolCallUpdate({ toolCallId: "t1", locations: null }),
    ]);
    const view = foldEvents([toolCallUpdate({ toolCallId: "t1", locations: [{ path: "/work/saga/b.ts", line: 4 }] })], first);

    expect(toolOf(first, "t1").locations).toEqual([{ path: "/work/saga/a.ts" }]);
    expect(toolOf(view, "t1").locations).toEqual([{ path: "/work/saga/b.ts", line: 4 }]);
  });

  it("leaves out a location with no text path, and a line that is not an integer of 0 or more", () => {
    const path = "/work/saga/a.ts";
    const view = foldEvents([
      toolCall({
        toolCallId: "t1",
        locations: [{ line: 1 }, { path: 5 }, "text", null, { path, line: 0 }, { path, line: -1 }, { path, line: 1.5 }, { path, line: "2" }, { path, line: null }],
      }),
    ]);

    expect(toolOf(view, "t1").locations).toStrictEqual([{ path, line: 0 }, { path }, { path }, { path }, { path }]);
  });

  it("keeps the path, the old text and the new text of an edit, of the final diff of its hook, and of a new file", () => {
    const view = foldChatEntries(CHAT_VIEW_START, EDIT_LOG);

    expect(toolOf(view, "toolu_01EditParser")).toMatchObject({
      status: "completed",
      output: "The file /work/saga/src/parser.ts has been updated successfully.",
      content: [
        {
          type: "diff",
          path: "/work/saga/src/parser.ts",
          oldText: 'export function parse(input: string) {\n  return input.split(" ");\n}',
          newText: 'export function parseAll(input: string) {\n  return input.split(" ");\n}',
        },
      ],
    });
    expect(toolOf(view, "toolu_02WriteLexer")).toMatchObject({
      title: "Write src/lexer.ts",
      status: "completed",
      content: [{ type: "diff", path: "/work/saga/src/lexer.ts", oldText: null, newText: "export const lexer = 1;\n" }],
    });
  });

  it("joins the output and then the exit code to the terminal of the tool", () => {
    const running = foldChatEntries(CHAT_VIEW_START, TERMINAL_LOG.slice(0, 6));
    const view = foldChatEntries(running, TERMINAL_LOG.slice(6));
    const runTests = tool({
      id: "toolu_03RunTests",
      title: "pnpm test",
      kind: "execute",
      status: "in_progress",
      startedAt: atSeq(2),
      input: { command: "pnpm test", description: "Run the tests" },
      content: [{ type: "terminal", terminal: "toolu_03RunTests" }],
      terminals: { toolu_03RunTests: { output: "12 passed\n" } },
    });

    expect(toolOf(running, "toolu_03RunTests")).toEqual(runTests);
    expect(toolOf(view, "toolu_03RunTests")).toEqual({
      ...runTests,
      status: "completed",
      terminals: { toolu_03RunTests: { output: "12 passed\n", exitCode: 0 } },
    });
  });

  it("joins the parts of the output of a terminal in order, and keeps each terminal apart", () => {
    const output = (terminal: string, data: string) => ({ terminal_output: { terminal_id: terminal, data } });
    const view = foldEvents([
      toolCallUpdate({ toolCallId: "t1", _meta: output("term-1", "one\n") }),
      toolCallUpdate({ toolCallId: "t1", _meta: output("term-2", "other\n") }),
      toolCallUpdate({ toolCallId: "t1", _meta: output("term-1", "tw") }),
      toolCallUpdate({ toolCallId: "t1", _meta: output("term-1", "o\n") }),
      toolCallUpdate({ toolCallId: "t1", _meta: { terminal_exit: { terminal_id: "term-2", exit_code: null, signal: "SIGTERM" } } }),
    ]);

    expect(toolOf(view, "t1").terminals).toEqual({
      "term-1": { output: "one\ntwo\n" },
      "term-2": { output: "other\n", exitCode: null },
    });
  });

  it("skips terminal meta with no terminal id or no string output, and reads a bad exit code as null", () => {
    const view = foldEvents([
      toolCallUpdate({
        toolCallId: "t1",
        _meta: {
          terminal_output: { terminal_id: "term-1", data: 5 },
          terminal_exit: { terminal_id: "term-1", exit_code: "1" },
        },
      }),
      toolCallUpdate({ toolCallId: "t1", _meta: { terminal_output: { data: "lost" }, terminal_exit: { exit_code: 1 } } }),
      toolCallUpdate({ toolCallId: "t1", _meta: { terminal_output: "lost", terminal_exit: 1 } }),
      toolCallUpdate({ toolCallId: "t1", _meta: "lost" }),
    ]);

    expect(toolOf(view, "t1").terminals).toEqual({ "term-1": { exitCode: null } });
  });

  it("changes nothing for an update that has only a tool response", () => {
    const before = foldChatEntries(CHAT_VIEW_START, EDIT_LOG.slice(0, 11));
    const view = foldChatEntries(before, EDIT_LOG.slice(11, 12));

    expect(view.messages[1]).toBe(before.messages[1]);
    expect(view.seq).toBe(12);
  });
});

describe("foldChatEntries: other updates", () => {
  it("skips the update kinds it does not show, an update with no kind, and an update that is not an object", () => {
    const view = foldEvents([
      agentUpdate({ sessionUpdate: "user_message_chunk", content: { type: "text", text: "Hi." } }),
      agentUpdate({ sessionUpdate: "available_commands_update", availableCommands: [] }),
      agentUpdate({ sessionUpdate: "current_mode_update", currentModeId: "plan" }),
      agentUpdate({ sessionUpdate: "config_option_update", configOptions: [] }),
      agentUpdate({ sessionUpdate: "session_info_update", title: "Rename" }),
      agentUpdate({ sessionUpdate: "usage_update", used: 10, size: 100 }),
      agentUpdate({ sessionUpdate: "something_new" }),
      agentUpdate({ content: { type: "text", text: "Hi." } }),
      { kind: "update", update: null } as unknown as ChatEvent,
    ]);

    expect(view.messages).toEqual([]);
    expect(view.seq).toBe(9);
  });
});

describe("foldChatEntries: permission", () => {
  const buildApp = tool({
    id: "toolu_04BuildApp",
    title: "pnpm build",
    kind: "execute",
    startedAt: atSeq(2),
    input: { command: "pnpm build", description: "Build the app" },
    content: [{ type: "terminal", terminal: "toolu_04BuildApp" }],
    permission: {
      request: "r1",
      options: [
        { id: "allow-once", name: "Yes", kind: "allow_once" },
        { id: "allow-with-updates", name: "Yes, and don't ask again for pnpm build commands", kind: "allow_always" },
        { id: "reject", name: "No", kind: "reject_once" },
      ],
      state: "open",
    },
  });

  it("attaches the permission to its tool", () => {
    const view = foldChatEntries(CHAT_VIEW_START, PERMISSION_LOG.slice(0, 5));

    expect(partsAt(view, 1)).toEqual([{ type: "tool", tool: buildApp }]);
    expect(view.fold.status).toEqual({ state: "needs-you" });
  });

  it("merges the tool call of the request into a tool that has only the empty input", () => {
    const beforeInput = PERMISSION_LOG.filter((entry) => [1, 2, 5].includes(entry.seq));
    const view = foldChatEntries(CHAT_VIEW_START, beforeInput);

    expect(partsAt(view, 1)).toEqual([{ type: "tool", tool: buildApp }]);
  });

  it("gives the tool the id of the request when the tool call has no id, and takes its fields", () => {
    const view = foldEvents([
      permissionRequest("r1", { title: "Fetch", content: [{ type: "terminal", terminalId: "term-1" }] }, BASH_OPTIONS.slice(0, 1)),
    ]);

    expect(toolsOf(view)).toEqual([
      tool({
        id: "r1",
        title: "Fetch",
        startedAt: atSeq(1),
        content: [{ type: "terminal", terminal: "term-1" }],
        permission: { request: "r1", options: [{ id: "allow-once", name: "Yes", kind: "allow_once" }], state: "open" },
      }),
    ]);
  });

  it("adds a tool for a permission with no tool call or no option list", () => {
    const view = foldEvents([
      { kind: "permission", request: "r1", permission: { sessionId: "s" } },
      { kind: "permission", request: "r2", permission: null } as unknown as ChatEvent,
    ]);

    expect(toolsOf(view)).toEqual([
      tool({ id: "r1", startedAt: atSeq(1), permission: { request: "r1", options: [], state: "open" } }),
      tool({ id: "r2", startedAt: atSeq(2), permission: { request: "r2", options: [], state: "open" } }),
    ]);
  });

  it("skips an option with no string id, names an option by its id, and reads a bad kind as empty", () => {
    const options = [{ name: "Yes", kind: "allow_once" }, { optionId: 3, name: "No" }, { optionId: "allow", kind: 1 }, "reject"];
    const view = foldEvents([{ kind: "permission", request: "r1", permission: { toolCall: { toolCallId: "t1" }, options } }]);

    expect(toolOf(view, "t1").permission?.options).toEqual([{ id: "allow", name: "allow", kind: "" }]);
  });

  it("marks the permission selected with the chosen option", () => {
    const view = foldChatEntries(CHAT_VIEW_START, PERMISSION_LOG);

    expect(toolOf(view, "toolu_04BuildApp")).toMatchObject({
      status: "completed",
      permission: { state: "selected", option: "allow-once" },
      terminals: { toolu_04BuildApp: { output: "built in 2.1s\n", exitCode: 0 } },
    });
    expect(view.fold.status).toEqual({ state: "needs-you" });
  });

  it("marks the permission selected with no option when the option id is not a string", () => {
    const view = foldEvents([
      permissionRequest("r1", { toolCallId: "t1" }, BASH_OPTIONS),
      permissionResolved("r1", { outcome: "selected", optionId: 2 }),
    ]);

    expect(toolOf(view, "t1").permission).toEqual({
      request: "r1",
      options: toolOf(view, "t1").permission?.options,
      state: "selected",
    });
  });

  it("marks the permission cancelled for any outcome other than selected", () => {
    const events = (outcome: unknown) => [
      permissionRequest("r1", { toolCallId: "t1" }, BASH_OPTIONS),
      permissionResolved("r1", { outcome: "selected", optionId: "reject" }),
      { kind: "permission-resolved", request: "r1", outcome } as ChatEvent,
    ];

    for (const outcome of [{ outcome: "cancelled" }, { outcome: "dismissed" }, null]) {
      const permission = toolOf(foldEvents(events(outcome)), "t1").permission;
      expect(permission?.state).toBe("cancelled");
      expect(permission).not.toHaveProperty("option");
    }
  });

  it("skips a resolution of a request that no tool holds", () => {
    const before = foldEvents([toolCall({ toolCallId: "t1", title: "Read" })]);
    const view = foldEvents([permissionResolved("r9", { outcome: "cancelled" })], before);

    expect(view.messages).toEqual(before.messages);
    expect(view.messages[0]).toBe(before.messages[0]);
  });

  it("marks an open permission ended when the turn ends", () => {
    const view = foldEvents([
      userMessage("Clean."),
      permissionRequest("r1", { toolCallId: "t1" }, BASH_OPTIONS),
      turnEnd("cancelled"),
    ]);

    expect(toolOf(view, "t1").permission?.state).toBe("ended");
  });
});

describe("foldChatEntries: question", () => {
  it("sets the question on its tool, with the message as the question of one item", () => {
    const view = foldChatEntries(CHAT_VIEW_START, QUESTION_LOG.slice(0, 4));

    expect(toolOf(view, "toolu_05AskName").question).toEqual({
      request: "r2",
      message: "Which name should the module take?",
      fields: [
        {
          name: "question_0",
          type: "string",
          title: "Name",
          required: false,
          multiple: false,
          choices: [
            { value: "lexer", label: "lexer", description: "A short name for the new module" },
            { value: "scanner", label: "scanner", description: "The name of the old module" },
          ],
        },
        textField({
          name: "question_0_custom",
          title: "Other",
          description: "Type your own answer, or add a note to the option you chose above (optional).",
        }),
      ],
      state: "open",
    } satisfies ChatQuestion);
    expect(partsAt(view, 1)).toHaveLength(1);
  });

  it("gives each item of a question with two items its header, its question, its choices and its kind", () => {
    const view = foldChatEntries(CHAT_VIEW_START, QUESTIONS_LOG.slice(0, 4));
    const question = toolOf(view, "toolu_06AskRelease").question;

    expect(question?.message).toBe("Please answer the following questions.");
    expect(question?.fields).toEqual([
      {
        name: "question_0",
        type: "string",
        title: "Version",
        description: "Which version should the release take?",
        required: false,
        multiple: false,
        choices: [
          { value: "2.0.0", label: "2.0.0", description: "A major release" },
          { value: "1.4.0", label: "1.4.0", description: "A minor release" },
        ],
      },
      textField({
        name: "question_0_custom",
        title: "Other",
        description: "Type your own answer, or add a note to the option you chose above (optional).",
      }),
      {
        name: "question_1",
        type: "array",
        title: "Checks",
        description: "Which checks should run first?",
        required: false,
        multiple: true,
        choices: [
          { value: "lint", label: "lint", description: "The static checks" },
          { value: "test", label: "test", description: "The unit tests" },
        ],
      },
      textField({
        name: "question_1_custom",
        title: "Other",
        description: "Type your own answer to add to your selection above (optional).",
      }),
    ]);
  });

  it("adds a question part to the open message when the question names no tool, with the value of each choice", () => {
    const view = foldChatEntries(CHAT_VIEW_START, REFUSAL_LOG.slice(0, 2));

    expect(partsAt(view, 1)).toEqual([
      {
        type: "question",
        question: {
          request: "r4",
          message: "Model A declined this request. Retry with Model B?",
          fields: [
            {
              name: "choice",
              type: "string",
              required: false,
              multiple: false,
              choices: [
                { value: "retry_fallback", label: "Retry with Model B", description: "The session continues on Model B." },
                { value: "cancelled", label: "Keep the refusal", description: "You can send a new message." },
              ],
            },
          ],
          state: "open",
        },
      },
    ]);
  });

  it("adds a question part when its tool call id names no tool, and its answer resolves it", () => {
    const view = foldEvents([
      userMessage("Pick a host."),
      toolCall({ toolCallId: "t1", title: "Read" }),
      questionRequest("r1", { toolCallId: "item_7", message: "Pick one." }),
      questionResolved("r1", { action: "accept", content: {} }),
    ]);

    expect(partsAt(view, 1)).toEqual([
      { type: "tool", tool: tool({ id: "t1", title: "Read", startedAt: atSeq(2) }) },
      { type: "question", question: { request: "r1", message: "Pick one.", fields: [], state: "accepted", answer: {} } },
    ]);
  });

  it("sets the question on its tool in an earlier message", () => {
    const view = foldEvents([
      toolCall({ toolCallId: "t1", title: "Ask", status: "in_progress" }),
      userMessage("Go on."),
      questionRequest("r1", { toolCallId: "t1", message: "Ready?" }),
    ]);

    expect(toolOf(view, "t1").question).toEqual({ request: "r1", message: "Ready?", fields: [], state: "open" });
    expect(view.messages).toHaveLength(2);
  });

  it("gives a Codex question the header as the title and the question text as the description, a note field, and an Other choice", () => {
    const view = foldEvents([
      questionRequest("r1", {
        message: "Codex needs your input to continue.",
        requestedSchema: {
          type: "object",
          properties: {
            host: {
              title: "Which host should the deploy use?",
              description: "Host",
              type: "string",
              oneOf: [
                { const: "preview", title: "preview", description: "The preview host" },
                { const: "staging", title: "staging" },
                { const: "None of the above", title: "None of the above", description: "Provide a different answer in the note field." },
              ],
              _meta: { codex: { isOther: true, isSecret: false } },
            },
            host_note: {
              type: "string",
              title: "Additional answer or note",
              _meta: { codex: { questionId: "host", role: "user_note", isSecret: false } },
            },
            reason: { title: "Why now?", type: "string", _meta: { codex: { isOther: false, isSecret: false } } },
          },
          required: ["host", "reason"],
        },
      }),
    ]);

    expect(questionsOf(view)[0]?.fields).toEqual([
      {
        name: "host",
        type: "string",
        title: "Host",
        description: "Which host should the deploy use?",
        required: true,
        multiple: false,
        choices: [
          { value: "preview", label: "preview", description: "The preview host" },
          { value: "staging", label: "staging" },
        ],
        otherChoice: "None of the above",
      },
      textField({ name: "host_note", description: "Additional answer or note", noteOf: "host" }),
      textField({ name: "reason", description: "Why now?", required: true }),
    ] satisfies ChatQuestionField[]);
  });

  it("links a Codex note by its question id alone, and keeps the Other choice of a field that no note names", () => {
    const other = { const: "None of the above", title: "None of the above" };
    const view = foldEvents([
      questionRequest("r1", {
        requestedSchema: {
          properties: {
            host_note: { title: "Which host?", type: "string", _meta: { codex: {} } },
            host: { title: "Which host?", type: "string", oneOf: [{ const: "preview" }, other], _meta: { codex: {} } },
            host_note1: { title: "Note", type: "string", _meta: { codex: { questionId: "host", role: "user_note" } } },
            size: { title: "Which size?", type: "string", oneOf: [{ const: "s" }, other], _meta: { codex: {} } },
            size_note: { title: "Note", type: "string", _meta: { codex: { questionId: 3, role: "user_note" } } },
            mode: { title: "Which mode?", type: "string", oneOf: [{ const: "fast" }], _meta: { codex: {} } },
            mode_note: { title: "Note", type: "string", _meta: { codex: { questionId: "mode", role: "hint" } } },
            plain: { title: "Plain", description: "Text", type: "string", _meta: { codex: true } },
          },
        },
      }),
    ]);

    expect(questionsOf(view)[0]?.fields).toEqual([
      textField({ name: "host_note", description: "Which host?" }),
      textField({ name: "host", description: "Which host?", choices: [{ value: "preview", label: "preview" }], otherChoice: "None of the above" }),
      textField({ name: "host_note1", description: "Note", noteOf: "host" }),
      textField({
        name: "size",
        description: "Which size?",
        choices: [
          { value: "s", label: "s" },
          { value: "None of the above", label: "None of the above" },
        ],
      }),
      textField({ name: "size_note", description: "Note" }),
      textField({ name: "mode", description: "Which mode?", choices: [{ value: "fast", label: "fast" }] }),
      textField({ name: "mode_note", description: "Note" }),
      textField({ name: "plain", title: "Plain", description: "Text" }),
    ] satisfies ChatQuestionField[]);
  });

  it("reads the choices from oneOf, anyOf, the items and enum, in that order of preference", () => {
    const view = foldEvents([
      questionRequest("r1", {
        requestedSchema: {
          properties: {
            titles: { oneOf: [{ const: "a", title: "A" }, { const: "b" }, { const: 3, title: "C" }, "c", { title: "D" }] },
            any: { anyOf: [{ const: "d", title: "D", description: "The fourth" }], enum: ["skipped"] },
            items: { type: "array", items: { anyOf: [{ const: "e", description: null }] } },
            itemsOneOf: { type: "array", items: { oneOf: [{ const: "f", title: 6, description: 7 }] } },
            empty: { oneOf: [], enum: ["g", 7, "h"] },
            itemsEnum: { type: "array", items: { enum: ["i", null] } },
            none: { type: "string" },
            bad: "not a property",
          },
        },
      }),
    ]);
    const field = (name: string, choices: ChatQuestionField["choices"], type?: string): ChatQuestionField => ({
      name,
      ...(type === undefined ? {} : { type }),
      required: false,
      multiple: type === "array",
      choices,
    });

    expect(partsAt(view, 0)).toEqual([
      {
        type: "question",
        question: {
          request: "r1",
          message: "",
          fields: [
            field("titles", [
              { value: "a", label: "A" },
              { value: "b", label: "b" },
            ]),
            field("any", [{ value: "d", label: "D", description: "The fourth" }]),
            field("items", [{ value: "e", label: "e" }], "array"),
            field("itemsOneOf", [{ value: "f", label: "f" }], "array"),
            field("empty", [
              { value: "g", label: "g" },
              { value: "h", label: "h" },
            ]),
            field("itemsEnum", [{ value: "i", label: "i" }], "array"),
            field("none", [], "string"),
            field("bad", []),
          ],
          state: "open",
        },
      },
    ]);
  });

  it("marks the fields that the required list of the schema names", () => {
    const properties = { name: { type: "string" }, note: { type: "string" } };
    const view = foldEvents([
      questionRequest("r1", { requestedSchema: { required: ["name", 3, "missing"], properties } }),
      questionRequest("r2", { requestedSchema: { required: "name", properties } }),
    ]);
    expect(questionsOf(view).map((question) => question.fields.map(({ name, required }) => [name, required]))).toEqual([
      [
        ["name", true],
        ["note", false],
      ],
      [
        ["name", false],
        ["note", false],
      ],
    ]);
  });

  it("keeps the type, the default and the limits of each field", () => {
    const view = foldEvents([
      questionRequest("r1", {
        requestedSchema: {
          properties: {
            text: { type: "string", default: "lexer", minLength: 1, maxLength: 40, pattern: "^[a-z]+$", format: "email" },
            count: { type: "integer", default: 3, minimum: 1, maximum: 9 },
            ratio: { type: "number", default: 0.5 },
            flag: { type: "boolean", default: false },
            checks: { type: "array", default: ["lint"], minItems: 1, maxItems: 2, items: { enum: ["lint", "test"] } },
            color: { type: "_saga/color", default: "red" },
          },
        },
      }),
    ]);

    expect(questionsOf(view)[0]?.fields).toEqual([
      textField({ name: "text", default: "lexer", minLength: 1, maxLength: 40, pattern: "^[a-z]+$", format: "email" }),
      textField({ name: "count", type: "integer", default: 3, minimum: 1, maximum: 9 }),
      textField({ name: "ratio", type: "number", default: 0.5 }),
      textField({ name: "flag", type: "boolean", default: false }),
      {
        name: "checks",
        type: "array",
        required: false,
        multiple: true,
        choices: [
          { value: "lint", label: "lint" },
          { value: "test", label: "test" },
        ],
        default: ["lint"],
        minItems: 1,
        maxItems: 2,
      },
      textField({ name: "color", type: "_saga/color" }),
    ]);
  });

  it("drops a type, a title, a default or a limit whose value does not fit", () => {
    const view = foldEvents([
      questionRequest("r1", {
        requestedSchema: {
          properties: {
            text: { type: "string", default: 4, minLength: "1", maxLength: null, pattern: 5, format: null, title: null, description: 2 },
            count: { type: "number", default: "3", minimum: null, maximum: "9" },
            flag: { type: "boolean", default: "false" },
            checks: { type: "array", default: ["lint", 2], minItems: "1", maxItems: null },
            list: { type: "array", default: "lint" },
            none: { type: 5, default: "x" },
          },
        },
      }),
    ]);
    expect(questionsOf(view)[0]?.fields).toEqual([
      textField({ name: "text" }),
      textField({ name: "count", type: "number" }),
      textField({ name: "flag", type: "boolean" }),
      textField({ name: "checks", type: "array", multiple: true }),
      textField({ name: "list", type: "array", multiple: true }),
      { name: "none", required: false, multiple: false, choices: [] },
    ]);
  });

  it("keeps the title and the description of the schema, also when the question is answered", () => {
    const view = foldEvents([
      questionRequest("r1", {
        message: "Set up the deploy.",
        requestedSchema: { title: "Deploy", description: "The settings of the deploy.", properties: {} },
      }),
      questionRequest("r2", { message: "Ready?", requestedSchema: { title: 3, description: null } }),
      questionResolved("r1", { action: "accept", content: {} }),
    ]);

    expect(partsAt(view, 0)).toEqual([
      {
        type: "question",
        question: {
          request: "r1",
          message: "Set up the deploy.",
          title: "Deploy",
          description: "The settings of the deploy.",
          fields: [],
          state: "accepted",
          answer: {},
        },
      },
      { type: "question", question: { request: "r2", message: "Ready?", fields: [], state: "open" } },
    ]);
  });

  it("reads a question with no schema, no properties or no object as a question with no fields", () => {
    const view = foldEvents([
      questionRequest("r1", { message: "Ready?" }),
      questionRequest("r2", { message: 4, requestedSchema: { properties: [] } }),
      { kind: "question", request: "r3", question: null } as unknown as ChatEvent,
    ]);

    expect(partsAt(view, 0)).toEqual([
      { type: "question", question: { request: "r1", message: "Ready?", fields: [], state: "open" } },
      { type: "question", question: { request: "r2", message: "", fields: [], state: "open" } },
      { type: "question", question: { request: "r3", message: "", fields: [], state: "open" } },
    ]);
  });

  it("marks the question accepted with the answer", () => {
    const view = foldChatEntries(CHAT_VIEW_START, QUESTIONS_LOG);

    expect(toolOf(view, "toolu_06AskRelease").question).toMatchObject({
      state: "accepted",
      answer: { question_0: "2.0.0", question_1: ["lint", "test"] },
    });
    expect(questionsOf(foldChatEntries(CHAT_VIEW_START, REFUSAL_LOG))[0]).toMatchObject({
      state: "accepted",
      answer: { choice: "retry_fallback" },
    });
  });

  it("marks the question declined or cancelled, and keeps no earlier answer", () => {
    const states = [
      [{ action: "decline" }, "declined"],
      [{ action: "cancel" }, "cancelled"],
      [{ action: "close" }, "cancelled"],
      [null, "cancelled"],
    ] as const;

    for (const [answer, state] of states) {
      const view = foldEvents([
        userMessage("Name it."),
        questionRequest("r1", { message: "Which name?", requestedSchema: NAME_SCHEMA }),
        questionResolved("r1", { action: "accept", content: { name: "lexer" } }),
        { kind: "question-resolved", request: "r1", answer } as ChatEvent,
      ]);

      expect(partsAt(view, 1)).toEqual([
        {
          type: "question",
          question: {
            request: "r1",
            message: "Which name?",
            fields: [NAME_FIELD],
            state,
          },
        },
      ]);
    }
  });

  it("marks the question accepted with no answer when the answer has no content", () => {
    const view = foldEvents([
      toolCall({ toolCallId: "t1", title: "Ask" }),
      questionRequest("r1", { toolCallId: "t1", message: "Ready?" }),
      questionResolved("r1", { action: "accept", content: "yes" }),
    ]);

    expect(toolOf(view, "t1").question).toEqual({ request: "r1", message: "Ready?", fields: [], state: "accepted" });
  });

  it("skips a resolution of a question that no message holds", () => {
    const before = foldEvents([textChunk("One question."), questionRequest("r1", { message: "Ready?" })]);
    const view = foldEvents([questionResolved("r9", { action: "accept" })], before);

    expect(view.messages[0]).toBe(before.messages[0]);
  });

  it("marks an open question ended when the turn ends, on a tool and as a part", () => {
    const view = foldEvents([
      userMessage("Name it."),
      toolCall({ toolCallId: "t1", title: "Ask" }),
      questionRequest("r1", { toolCallId: "t1", message: "Which name?" }),
      questionRequest("r2", { message: "Which folder?" }),
      questionRequest("r3", { message: "Which test?" }),
      questionResolved("r3", { action: "decline" }),
      turnEnd(),
    ]);

    expect(toolOf(view, "t1").question?.state).toBe("ended");
    expect(partsAt(view, 1).flatMap((part) => (part.type === "question" ? [part.question.state] : []))).toEqual([
      "ended",
      "declined",
    ]);
  });
});

describe("foldChatEntries: the end of a turn and the notices", () => {
  it("closes the open message at turn-end with end_turn, and adds no notice", () => {
    const view = foldEvents([userMessage("Hi."), textChunk("Hello."), turnEnd()]);

    expect(agentAt(view, 1)).toMatchObject({ parts: [{ type: "text", text: "Hello." }], open: false, running: false });
  });

  it("adds a stopped notice for a turn that ends with another stop reason", () => {
    const view = foldEvents([userMessage("Hi."), textChunk("Hello."), turnEnd("cancelled")]);

    expect(partsAt(view, 1)).toEqual([
      { type: "text", text: "Hello." },
      { type: "notice", notice: { kind: "stopped", stopReason: "cancelled" } },
    ]);
  });

  it("adds a notice with no open message as a new closed message", () => {
    const view = foldEvents([userMessage("Hi."), textChunk("Hello."), turnEnd(), { kind: "failed", reason: "The agent exited." }]);

    expect(view.messages[2]).toEqual({
      role: "assistant",
      id: "a4",
      seq: 4,
      at: atSeq(4),
      lastAt: atSeq(4),
      parts: [{ type: "notice", notice: { kind: "failed", reason: "The agent exited." } }],
      open: false,
      running: false,
    });
    expect(view.fold.status).toEqual({ state: "failed" });
  });

  it("puts a failure during a turn in the open message, and stops each running tool of every message", () => {
    const view = foldEvents([
      toolCall({ toolCallId: "t1", status: "in_progress" }),
      userMessage("Go on."),
      toolCall({ toolCallId: "t2", status: "pending" }),
      toolCall({ toolCallId: "t3", status: "completed" }),
      toolCall({ toolCallId: "t4", status: "failed" }),
      { kind: "failed", reason: "The agent exited." },
    ]);

    expect(toolsOf(view).map(({ id, stopped }) => [id, stopped])).toEqual([
      ["t1", true],
      ["t2", true],
      ["t3", false],
      ["t4", false],
    ]);
    expect(agentAt(view, 2)).toMatchObject({ open: false, running: false });
    expect(partsAt(view, 2).at(-1)).toEqual({ type: "notice", notice: { kind: "failed", reason: "The agent exited." } });
  });

  it("keeps a stopped tool as it is at the next end of a turn", () => {
    const before = foldEvents([userMessage("Go."), toolCall({ toolCallId: "t1", status: "in_progress" }), turnEnd()]);
    const view = foldEvents([userMessage("Again."), turnEnd()], before);

    expect(view.messages[1]).toBe(before.messages[1]);
  });

  it("adds an interrupted notice and ends the turn", () => {
    const view = foldEvents([userMessage("Hi."), textChunk("Hello."), { kind: "interrupted" }]);

    expect(agentAt(view, 1)).toMatchObject({
      parts: [{ type: "text", text: "Hello." }, { type: "notice", notice: { kind: "interrupted" } }],
      open: false,
      running: false,
    });
  });

  it("adds a continued-outside notice with the place, and ends the turn", () => {
    const view = foldEvents([userMessage("Hi."), textChunk("Hello."), { kind: "continued-outside", where: "terminal" }]);

    expect(agentAt(view, 1)).toMatchObject({
      parts: [{ type: "text", text: "Hello." }, { type: "notice", notice: { kind: "continued-outside", where: "terminal" } }],
      open: false,
    });
    expect(view.fold.status).toEqual({ state: "continued-outside", where: "terminal" });
  });

  it("adds a resumed notice and keeps the turn running", () => {
    const view = foldEvents([userMessage("Hi."), textChunk("Hello."), { kind: "resumed" }, textChunk(" Again.")]);

    expect(agentAt(view, 1)).toEqual({
      role: "assistant",
      id: "a2",
      seq: 2,
      at: atSeq(2),
      lastAt: atSeq(4),
      parts: [
        { type: "text", text: "Hello." },
        { type: "notice", notice: { kind: "resumed" } },
        { type: "text", text: " Again." },
      ],
      open: true,
      running: true,
    });
  });

  describe("an agent-fallback after the first user message", () => {
    const FALLBACK = { kind: "agent-fallback", wanted: "codex", reason: "codex is not installed." } as const;

    it("opens a running agent message with the fallback notice as its first part", () => {
      const view = foldEvents([userMessage("Start."), FALLBACK]);

      expect(agentAt(view, 1)).toEqual({
        role: "assistant",
        id: "a2",
        seq: 2,
        at: atSeq(2),
        lastAt: atSeq(2),
        parts: [{ type: "notice", notice: { kind: "agent-fallback", wanted: "codex", reason: "codex is not installed." } }],
        open: true,
        running: true,
      });
      expect(view.fold).toEqual(foldEvents([userMessage("Start.")]).fold);
    });

    it("joins the first output of the agent to the same message, after the notice", () => {
      const view = foldEvents([userMessage("Start."), FALLBACK, textChunk("Hello.")]);

      expect(view.messages).toHaveLength(2);
      expect(partsAt(view, 1)).toEqual([
        { type: "notice", notice: { kind: "agent-fallback", wanted: "codex", reason: "codex is not installed." } },
        { type: "text", text: "Hello." },
      ]);
      expect(agentAt(view, 1)).toMatchObject({ open: true, running: true });
    });

    it("joins a failure to the same message, and ends the turn", () => {
      const view = foldEvents([userMessage("Start."), FALLBACK, { kind: "failed", reason: "The agent exited." }]);

      expect(view.messages).toHaveLength(2);
      expect(agentAt(view, 1)).toMatchObject({
        parts: [
          { type: "notice", notice: { kind: "agent-fallback", wanted: "codex", reason: "codex is not installed." } },
          { type: "notice", notice: { kind: "failed", reason: "The agent exited." } },
        ],
        open: false,
        running: false,
      });
      expect(view.fold.status).toEqual({ state: "failed" });
    });
  });
});

describe("foldChatEntries: running", () => {
  it("runs a message added during a turn until the turn ends", () => {
    const running = foldEvents([userMessage("Hi."), textChunk("Hello.")]);
    const ended = foldEvents([turnEnd()], running);

    expect(agentAt(running, 1)).toMatchObject({ open: true, running: true });
    expect(agentAt(ended, 1)).toMatchObject({ open: false, running: false });
  });

  it("opens a new message for updates after turn-end, which does not run", () => {
    const view = foldEvents([userMessage("Hi."), textChunk("Hello."), turnEnd(), textChunk("Late.")]);

    expect(agentAt(view, 1)).toMatchObject({ id: "a2", open: false, running: false });
    expect(agentAt(view, 2)).toMatchObject({ id: "a4", parts: [{ type: "text", text: "Late." }], open: true, running: false });
  });
});

describe("foldChatEntries: times", () => {
  it("starts a tool at the entry that added it, and keeps that time on its updates", () => {
    const view = foldEvents([
      userMessage("Test it."),
      toolCall({ toolCallId: "t1", title: "pnpm test", status: "pending" }),
      toolCallUpdate({ toolCallId: "t1", status: "in_progress" }),
    ]);

    expect(toolOf(view, "t1").startedAt).toBe(atSeq(2));
  });

  it("starts a tool that a permission request added at that request", () => {
    const view = foldEvents([userMessage("Build it."), permissionRequest("r1", { toolCallId: "t1", title: "pnpm build" }, BASH_OPTIONS)]);

    expect(toolOf(view, "t1").startedAt).toBe(atSeq(2));
  });

  it.each([
    ["selected", { outcome: "selected", optionId: "allow-once" }],
    ["cancelled", { outcome: "cancelled" }],
  ])("starts a tool again at the resolution of its permission, %s", (_outcome, outcome) => {
    const view = foldEvents([
      userMessage("Build it."),
      toolCall({ toolCallId: "t1", title: "pnpm build" }),
      permissionRequest("r1", { toolCallId: "t1" }, BASH_OPTIONS),
      permissionResolved("r1", outcome),
    ]);

    expect(toolOf(view, "t1").startedAt).toBe(atSeq(4));
  });

  it("starts a tool again at the answer to its question", () => {
    const view = foldEvents([
      userMessage("Name it."),
      toolCall({ toolCallId: "t1", title: "Ask the user" }),
      questionRequest("q1", { message: "Which name?", requestedSchema: NAME_SCHEMA, toolCallId: "t1" }),
      questionResolved("q1", { action: "accept", content: { name: "lexer" } }),
    ]);

    expect(toolOf(view, "t1").startedAt).toBe(atSeq(4));
  });

  it.each([
    ["a text chunk", textChunk("Done.")],
    ["a thought chunk", thoughtChunk("Next.")],
    ["a tool call", toolCall({ toolCallId: "t2", title: "Read src/a.ts" })],
    ["a tool update", toolCallUpdate({ toolCallId: "t1", status: "completed" })],
    ["a plan", planUpdate(["Read the code", "in_progress"])],
  ])("sets the last time of a message to the entry of %s", (_kind, event) => {
    const view = foldEvents([userMessage("Test it."), toolCall({ toolCallId: "t1", title: "pnpm test" }), event]);

    expect(agentAt(view, 1)).toMatchObject({ at: atSeq(2), lastAt: atSeq(3) });
  });

  it("gives a new message the time of the entry that created it as its last time", () => {
    const view = foldEvents([userMessage("Hi."), textChunk("Hello.")]);

    expect(agentAt(view, 1).lastAt).toBe(atSeq(2));
  });

  it("keeps the last time and the identity of a message at an entry that changes no part, and at the end of the turn", () => {
    const before = foldEvents([userMessage("Hi."), textChunk("Hello.")]);
    const options = foldEvents([optionsUpdate(modeOption("default"))], before);
    const ended = foldEvents([turnEnd()], options);

    expect(agentAt(options, 1)).toBe(agentAt(before, 1));
    expect(agentAt(ended, 1).lastAt).toBe(atSeq(2));
  });
});

describe("foldChatEntries: the view", () => {
  it.each(Object.entries(ALL_FIXTURES))("keeps the fold of foldChat over the %s log", (_name, entries) => {
    expect(foldChatEntries(CHAT_VIEW_START, entries).fold).toEqual(foldOf(entries));
  });

  it.each(Object.entries(ALL_FIXTURES))("gives the same view for the %s log in one call and one entry at a time", (_name, entries) => {
    const whole = foldChatEntries(CHAT_VIEW_START, entries);
    const single = entries.reduce((view, entry) => foldChatEntries(view, [entry]), CHAT_VIEW_START);

    expect(single).toEqual(whole);
    expect(whole.seq).toBe(entries.length);
  });

  it("skips an entry with a seq at or below the seq of the view", () => {
    const view = foldChatEntries(CHAT_VIEW_START, TEXT_LOG.slice(0, 5));
    const again = foldChatEntries(view, TEXT_LOG.slice(3, 6));

    expect(again.seq).toBe(6);
    expect(partsAt(again, 1).at(-1)).toEqual({ type: "text", text: "I renamed the module.", messageId: "msg_02" });
  });

  it("gives the same view object for a list with no new entry", () => {
    const view = foldChatEntries(CHAT_VIEW_START, TEXT_LOG);

    expect(foldChatEntries(view, [])).toBe(view);
    expect(foldChatEntries(view, TEXT_LOG.slice(2))).toBe(view);
  });

  it("keeps the identity of each message and part that one more chunk does not change", () => {
    const before = foldChatEntries(CHAT_VIEW_START, [
      ...TEXT_LOG,
      ...chatEntries([userMessage("Run it."), toolCall({ toolCallId: "t1", title: "Run" }), textChunk("Running")], TEXT_LOG.length + 1),
    ]);
    const view = foldEvents([textChunk(".")], before);

    expect(view.messages.slice(0, -1)).toEqual(before.messages.slice(0, -1));
    view.messages.slice(0, -1).forEach((message, index) => {
      expect(message).toBe(before.messages[index]);
    });
    expect(view.messages.at(-1)).not.toBe(before.messages.at(-1));
    expect(partsAt(view, 3)[0]).toBe(partsAt(before, 3)[0]);
    expect(partsAt(view, 3)[1]).toEqual({ type: "text", text: "Running." });
  });

  it("skips an event of a kind it does not know", () => {
    const before = foldEvents([userMessage("Hi.")]);
    const view = foldEvents([{ kind: "renamed", title: "New" } as unknown as ChatEvent], before);

    expect(view.messages).toEqual(before.messages);
    expect(view.fold).toBe(before.fold);
    expect(view.seq).toBe(2);
  });
});

describe("foldChatEntries: commands", () => {
  const REVIEW = { name: "review", description: "Review the open changes.", input: { hint: "optional instructions" } };
  const INIT = { name: "init", description: "Write a file of instructions for this project.", input: null };

  it("starts with no commands", () => {
    expect(CHAT_VIEW_START.commands).toEqual([]);
  });

  it("gives no commands for a log with no command events", () => {
    const view = foldChatEntries(CHAT_VIEW_START, TEXT_LOG);

    expect(view.commands).toBe(CHAT_VIEW_START.commands);
  });

  it("takes the commands of an available_commands_update, with the hint of each input", () => {
    const view = foldEvents([commandsUpdate(REVIEW, INIT, { name: "mcp:docs:search", description: "Search the docs." })]);

    expect(view.commands).toEqual<ChatCommand[]>([
      { name: "review", description: "Review the open changes.", hint: "optional instructions" },
      { name: "init", description: "Write a file of instructions for this project." },
      { name: "mcp:docs:search", description: "Search the docs." },
    ]);
  });

  it("replaces the commands with each later list", () => {
    const view = foldEvents([commandsUpdate(REVIEW, INIT), userMessage("Hi."), commandsUpdate(INIT)]);

    expect(view.commands.map(({ name }) => name)).toEqual(["init"]);
  });

  it("keeps the commands for an update with no list, and keeps their identity for other entries", () => {
    const before = foldEvents([commandsUpdate(REVIEW)]);
    const view = foldEvents([
      agentUpdate({ sessionUpdate: "available_commands_update" }),
      agentUpdate({ sessionUpdate: "available_commands_update", availableCommands: "review" }),
      textChunk("Hi."),
    ], before);

    expect(view.commands).toBe(before.commands);
  });

  it("skips an item with no name of text or no description of text", () => {
    const view = foldEvents([commandsUpdate(
      { name: 3, description: "A number." },
      { name: "", description: "No name." },
      { description: "No name at all." },
      { name: "plain" },
      { name: "nulled", description: null },
      "init",
      null,
      INIT,
    )]);

    expect(view.commands).toEqual<ChatCommand[]>([{ name: "init", description: "Write a file of instructions for this project." }]);
  });

  it("keeps the first item of a name that the list holds more than once", () => {
    const view = foldEvents([commandsUpdate(REVIEW, INIT, { name: "review", description: "Another review." })]);

    expect(view.commands.map(({ description }) => description)).toEqual([
      "Review the open changes.",
      "Write a file of instructions for this project.",
    ]);
  });

  it("takes a hint only from a hint of text that is not empty", () => {
    const view = foldEvents([commandsUpdate(
      { name: "a", description: "A.", input: { hint: "" } },
      { name: "b", description: "B.", input: { hint: 4 } },
      { name: "c", description: "C.", input: "hint" },
      { name: "d", description: "D.", input: {} },
      { name: "e", description: "", input: { hint: "<page>" } },
    )]);

    expect(view.commands).toEqual<ChatCommand[]>([
      { name: "a", description: "A." },
      { name: "b", description: "B." },
      { name: "c", description: "C." },
      { name: "d", description: "D." },
      { name: "e", description: "", hint: "<page>" },
    ]);
  });

  it("adds no message", () => {
    const view = foldEvents([commandsUpdate(REVIEW)]);

    expect(view.messages).toEqual([]);
  });
});

describe("foldChatEntries: usage", () => {
  function usageUpdate(fields: AcpObject): ChatEvent {
    return agentUpdate({ sessionUpdate: "usage_update", ...fields });
  }

  const CODEX_LAST_USED: Readonly<Record<string, number>> = {
    "Codex command": 20_588,
    "Codex read": 20_838,
    "Codex edit": 20_996,
    "Codex permission": 22_338,
    "Codex question": 22_520,
    "Codex async question": 23_104,
  };

  it("starts with no usage", () => {
    expect(CHAT_VIEW_START.usage).toBeNull();
  });

  it("takes the used and the size of the usage_update of the Claude log, with no other field", () => {
    expect(foldChatEntries(CHAT_VIEW_START, TEXT_LOG).usage).toStrictEqual({ used: 18342, size: 200000 });
  });

  it.each(Object.entries(CODEX_FIXTURES))("takes the last usage_update of the %s log", (name, entries) => {
    const used = CODEX_LAST_USED[name];

    expect(foldChatEntries(CHAT_VIEW_START, entries).usage).toStrictEqual({ used, size: 258_400 });
  });

  it("replaces the value with each later update, also with a smaller used after a compaction", () => {
    const view = foldEvents([usageUpdate({ used: 150_000, size: 200_000 }), usageUpdate({ used: 0, size: 200_000 })]);
    const later = foldEvents([usageUpdate({ used: 30_000, size: 1_000_000 })], view);

    expect(view.usage).toStrictEqual({ used: 0, size: 200_000 });
    expect(later.usage).toStrictEqual({ used: 30_000, size: 1_000_000 });
  });

  it("ignores the cost and the _meta of an update", () => {
    const view = foldEvents([
      usageUpdate({ used: 9000, size: 200_000, cost: { amount: 0.12, currency: "USD" }, _meta: { model: "model-a" } }),
    ]);

    expect(view.usage).toStrictEqual({ used: 9000, size: 200_000 });
  });

  it.each([
    ["no size", { used: 10 }],
    ["no used", { size: 100 }],
    ["a size of 0", { used: 10, size: 0 }],
    ["a negative size", { used: 10, size: -100 }],
    ["a negative used", { used: -1, size: 100 }],
    ["a used that is not a whole number", { used: 1.5, size: 100 }],
    ["a size that is not a whole number", { used: 10, size: 100.5 }],
    ["a used that is a string", { used: "10", size: 100 }],
    ["a size that is a string", { used: 10, size: "100" }],
    ["a used that is null", { used: null, size: 100 }],
  ] satisfies [string, AcpObject][])("changes nothing for an update with %s", (_name, fields) => {
    const before = foldEvents([usageUpdate({ used: 5, size: 50 })]);

    expect(foldEvents([usageUpdate(fields)]).usage).toBeNull();
    expect(foldEvents([usageUpdate(fields)], before).usage).toBe(before.usage);
  });

  it("keeps the value through the entries that are not a usage_update", () => {
    const before = foldEvents([usageUpdate({ used: 5, size: 50 })]);
    const view = foldEvents([
      userMessage("Go on."),
      textChunk("Done."),
      agentUpdate({ sessionUpdate: "session_info_update", title: "Rename" }),
      agentUpdate({ used: 7, size: 70 }),
      turnEnd(),
    ], before);

    expect(view.usage).toBe(before.usage);
  });
});

describe("chatCommands", () => {
  it("reads a stored list as the fold of a chat reads the same list", () => {
    const items = [
      { name: "review", description: "Review the open changes.", input: { hint: "optional instructions" } },
      { name: "", description: "No name." },
      null,
      { name: "review", description: "Another review." },
      { name: "init", description: "Write a file of instructions for this project.", input: null },
    ];

    expect(chatCommands(items)).toEqual<ChatCommand[]>([
      { name: "review", description: "Review the open changes.", hint: "optional instructions" },
      { name: "init", description: "Write a file of instructions for this project." },
    ]);
    expect(chatCommands(items)).toEqual(foldEvents([commandsUpdate(...items)]).commands);
  });
});

describe("foldChatEntries: options", () => {
  const MODES: ChatOptionValue[] = [
    { value: "default", name: "Manual", description: "Always ask before making changes" },
    { value: "acceptEdits", name: "Accept edits", description: "Automatically accept all file edits" },
    { value: "plan", name: "Plan", description: "Create a plan before making changes" },
    { value: "auto", name: "Auto", description: "Claude handles permission decisions" },
    { value: "bypassPermissions", name: "Bypass permissions", description: "Accepts all permissions" },
  ];

  function mode(current: string): ChatOption {
    return { id: "mode", name: "Mode", description: "Session permission mode", category: "mode", current, values: MODES };
  }

  it("starts with no options", () => {
    expect(CHAT_VIEW_START.options).toEqual([]);
  });

  it("gives no options for a log with no option events", () => {
    const view = foldChatEntries(CHAT_VIEW_START, TEXT_LOG);

    expect(view.options).toEqual([]);
    expect(view.options).toBe(CHAT_VIEW_START.options);
  });

  it("takes the options of a config_option_update", () => {
    const view = foldEvents([optionsUpdate(modeOption("default"))]);

    expect(view.options).toEqual([mode("default")]);
  });

  it("replaces the whole list with the last config_option_update", () => {
    const view = foldEvents([optionsUpdate(modeOption("default"), MODEL_OPTION), optionsUpdate(modeOption("auto"))]);

    expect(view.options).toEqual([mode("auto")]);
  });

  it("takes the values of groups in their order, with no group names", () => {
    const view = foldEvents([optionsUpdate(MODEL_OPTION)]);

    expect(view.options).toEqual([
      {
        id: "model",
        name: "Model",
        category: "model",
        current: "model-a",
        values: [
          { value: "model-a", name: "Model A" },
          { value: "model-b", name: "Model B", description: "The larger model" },
          { value: "model-c", name: "Model C" },
        ],
      },
    ]);
  });

  it("sets the current value of the mode option with a current_mode_update", () => {
    const view = foldEvents([optionsUpdate(MODEL_OPTION, modeOption("default")), modeUpdate("acceptEdits")]);

    expect(view.options).toEqual([expect.objectContaining({ id: "model", current: "model-a" }), mode("acceptEdits")]);
  });

  it("keeps the options of a current_mode_update with no mode option", () => {
    const before = foldEvents([optionsUpdate(MODEL_OPTION)]);
    const view = foldEvents([modeUpdate("auto")], before);

    expect(view.options).toBe(before.options);
  });

  it("keeps the options of a current_mode_update to the current value", () => {
    const before = foldEvents([optionsUpdate(modeOption("auto"))]);
    const view = foldEvents([modeUpdate("auto")], before);

    expect(view.options).toBe(before.options);
  });

  it("keeps the options of a current_mode_update with no list", () => {
    expect(foldEvents([modeUpdate("auto")]).options).toEqual([]);
  });

  it("keeps the options of a current_mode_update whose id is not a string", () => {
    const before = foldEvents([optionsUpdate(modeOption("default"))]);
    const view = foldEvents([agentUpdate({ sessionUpdate: "current_mode_update", currentModeId: 3 })], before);

    expect(view.options).toBe(before.options);
  });

  it("keeps the options of a config_option_update with no list", () => {
    const before = foldEvents([optionsUpdate(modeOption("default"))]);
    const view = foldEvents([agentUpdate({ sessionUpdate: "config_option_update", configOptions: "mode" })], before);

    expect(view.options).toBe(before.options);
  });

  it("drops an item that is not a select", () => {
    const view = foldEvents([optionsUpdate(BOOLEAN_OPTION, modeOption("default"))]);

    expect(view.options).toEqual([mode("default")]);
  });

  it("drops an item with a field of a wrong type or an empty name", () => {
    const view = foldEvents([
      optionsUpdate(
        { ...modeOption("default"), id: 1 },
        { ...modeOption("default"), name: "" },
        { ...modeOption("default"), name: 2 },
        { ...modeOption("default"), currentValue: null },
        "mode",
        { ...modeOption("default"), options: "all" },
      ),
    ]);

    expect(view.options).toEqual([{ ...mode("default"), values: [] }]);
  });

  it("drops a value with a field of a wrong type or an empty name, and a description that is not a string", () => {
    const view = foldEvents([
      optionsUpdate(
        modeOption("default", [
          { value: 1, name: "One" },
          { value: "two", name: "" },
          { value: "three" },
          "four",
          { value: "five", name: "Five", description: 5 },
          { group: "more", name: "More", options: "six" },
        ]),
      ),
    ]);

    expect(view.options).toEqual([{ ...mode("default"), values: [{ value: "five", name: "Five" }] }]);
  });

  it("drops a description and a category of an option that are not strings", () => {
    const view = foldEvents([optionsUpdate({ ...modeOption("default"), description: 1, category: null })]);

    expect(view.options).toEqual([{ id: "mode", name: "Mode", current: "default", values: MODES }]);
  });

  it("keeps the same options array for an entry that does not change the options", () => {
    const before = foldEvents([optionsUpdate(modeOption("default"))]);
    const view = foldEvents([userMessage("Go on."), textChunk("Working.")], before);

    expect(view.options).toBe(before.options);
  });

  it("adds and changes no message", () => {
    const before = foldEvents([userMessage("Go on."), textChunk("Working.")]);
    const view = foldEvents([optionsUpdate(modeOption("default")), modeUpdate("auto")], before);

    expect(view.messages).toEqual(before.messages);
  });
});

describe("foldChatEntries with subagents", () => {
  it("keeps the requests that the turn end names open, with their tools running, and ends the others", () => {
    const view = foldEvents([
      userMessage("Go"),
      subagents(PARSER_AGENT),
      permissionRequest("r1", { toolCallId: "t1", title: "Fetch", status: "in_progress" }, BASH_OPTIONS),
      permissionRequest("r2", { toolCallId: "t2", title: "Build", status: "in_progress" }, BASH_OPTIONS),
      questionRequest("r3", { message: "Which one?" }),
      questionRequest("r4", { message: "Which other one?" }),
      toolCall({ toolCallId: "t5", title: "Ask", status: "in_progress" }),
      questionRequest("r5", { message: "Which tool?", toolCallId: "t5" }),
      turnEnd("end_turn", undefined, ["r1", "r3", "r5"]),
    ]);

    expect(toolOf(view, "t1")).toMatchObject({ stopped: false, permission: { state: "open" } });
    expect(toolOf(view, "t2")).toMatchObject({ stopped: true, permission: { state: "ended" } });
    expect(toolOf(view, "t5")).toMatchObject({ stopped: false, question: { state: "open" } });
    expect(questionsOf(view).map(({ state }) => state)).toEqual(["open", "ended"]);
    expect(view.messages.at(-1)).toMatchObject({ open: false, running: false });

    const answered = foldEvents([permissionResolved("r1", { outcome: "selected", optionId: "allow-once" })], view);
    expect(toolOf(answered, "t1").permission?.state).toBe("selected");
  });

  it("adds the notice of a stopped turn for a list with a stop reason, and nothing for another list", () => {
    const view = foldEvents([userMessage("Go"), textChunk("Both read."), subagents(PARSER_AGENT), turnEnd()]);

    expect(foldEvents([subagents()], view).messages).toEqual(view.messages);
    expect(foldEvents([SUBAGENTS_STOPPED], view).messages.at(-1)).toMatchObject({
      open: false,
      parts: [{ type: "notice", notice: { kind: "stopped", stopReason: "cancelled" } }],
    });
  });

  describe("with a tool that a subagent asked permission for", () => {
    const ASK = permissionRequest("r1", { toolCallId: "t1", title: "Build", status: "in_progress" }, BASH_OPTIONS, PARSER_AGENT.id);
    const ALLOW = permissionResolved("r1", { outcome: "selected", optionId: "allow-once" });
    const DONE = toolCallUpdate({ toolCallId: "t1", status: "completed" });
    const TURN = [userMessage("Go"), subagents(PARSER_AGENT)];
    const ALLOWED_AFTER_TURN = [...TURN, ASK, turnEnd("end_turn", undefined, ["r1"]), ALLOW];

    it.each<[string, readonly ChatEvent[]]>([
      ["a turn", [...TURN, ASK, ALLOW, turnEnd()]],
      ["an own turn", [...TURN, turnEnd(), background({ ownTurn: true }), ASK, ALLOW, background()]],
      ["a job", [...TURN, ASK, ALLOW, background({ job: true }), turnEnd(), background()]],
    ])("keeps the tool running at the end of %s, and its last update completes it", (_case, events) => {
      const view = foldEvents(events);
      expect(toolOf(view, "t1")).toMatchObject({ status: "in_progress", stopped: false });

      expect(toolOf(foldEvents([DONE], view), "t1")).toMatchObject({ status: "completed", stopped: false });
    });

    it("stops the tool when its subagent leaves the list with no turn, and not when another one does", () => {
      const view = foldEvents([...ALLOWED_AFTER_TURN, subagents(PARSER_AGENT, PRINTER_AGENT), subagents(PARSER_AGENT)]);
      expect(toolOf(view, "t1").stopped).toBe(false);

      expect(toolOf(foldEvents([subagents()], view), "t1").stopped).toBe(true);
      expect(toolOf(foldEvents([SUBAGENTS_STOPPED], view), "t1").stopped).toBe(true);
    });

    it.each<[string, ChatEvent, ChatEvent]>([
      ["a turn", userMessage("Next"), turnEnd()],
      ["an own turn", background({ ownTurn: true }), background()],
      ["a job", background({ job: true }), background()],
    ])("stops the tool of an ended subagent only at the end of %s that runs", (_case, start, end) => {
      const view = foldEvents([...ALLOWED_AFTER_TURN, start, subagents()]);
      expect(toolOf(view, "t1").stopped).toBe(false);

      expect(toolOf(foldEvents([end], view), "t1").stopped).toBe(true);
    });

    it("stops the tool when the chat is interrupted", () => {
      expect(toolOf(foldEvents([...ALLOWED_AFTER_TURN, { kind: "interrupted" }]), "t1").stopped).toBe(true);
    });
  });

  describe("with an own turn after a request that came after the turn end", () => {
    const AFTER_TURN = [userMessage("Go"), textChunk("Started."), subagents(PARSER_AGENT), turnEnd()];
    const PERMISSION = permissionRequest("r1", { toolCallId: "t1", title: "Build", status: "in_progress" }, BASH_OPTIONS, PARSER_AGENT.id);
    const QUESTION = questionRequest("r1", { message: "Which one?", sessionId: PARSER_AGENT.id });
    const OWN_TURN = [background({ ownTurn: true }), subagents(), textChunk("The build passed.")];

    it.each<[string, readonly ChatEvent[]]>([
      ["an answered permission request", [
        PERMISSION,
        permissionResolved("r1", { outcome: "selected", optionId: "allow-once" }),
        toolCallUpdate({ toolCallId: "t1", status: "completed" }),
      ]],
      ["an answered question", [QUESTION, questionResolved("r1", { action: "accept", content: {} })]],
      ["an open permission request", [PERMISSION]],
    ])("shows the own turn in its own running message after %s", (_case, request) => {
      const view = foldEvents([...AFTER_TURN, ...request, ...OWN_TURN]);

      expect(view.messages).toHaveLength(4);
      expect(agentAt(view, 2)).toMatchObject({ open: false, running: false });
      expect(agentAt(view, 3)).toMatchObject({ open: true, running: true, parts: [{ type: "text", text: "The build passed." }] });
    });

    it("shows the report of the own turn below the message with the notice of a stop", () => {
      const view = foldEvents([
        ...AFTER_TURN,
        PERMISSION,
        permissionResolved("r1", { outcome: "cancelled" }),
        SUBAGENTS_STOPPED,
        background({ ownTurn: true }),
        textChunk("The agent was stopped."),
      ]);

      expect(view.messages).toHaveLength(4);
      expect(partsAt(view, 2).map((part) => part.type)).toEqual(["tool", "notice"]);
      expect(agentAt(view, 3)).toMatchObject({ running: true, parts: [{ type: "text", text: "The agent was stopped." }] });
    });
  });

  it("gives the list of the protocol fold", () => {
    expect(foldEvents([userMessage("Go"), subagents(PARSER_AGENT)]).fold.subagents).toEqual([PARSER_AGENT]);
  });
});

describe("foldChatEntries with a background event", () => {
  const ENDED = [userMessage("Go"), turnEnd()];

  it("shows a message of an own turn as running, and a background event with no turn closes it", () => {
    const running = foldEvents([...ENDED, background({ ownTurn: true }), textChunk("The tests passed.")]);

    expect(running.messages.at(-1)).toMatchObject({ role: "assistant", open: true, running: true });

    const closed = foldEvents([background()], running);

    expect(closed.messages.at(-1)).toMatchObject({ role: "assistant", open: false, running: false });
  });

  it("stops a running tool at the end of an own turn", () => {
    const view = foldEvents([
      ...ENDED,
      background({ ownTurn: true }),
      toolCall({ toolCallId: "t1", title: "Read", status: "in_progress" }),
      background(),
    ]);

    expect(toolOf(view, "t1").stopped).toBe(true);
  });

  it("keeps a permission open at the end of an own turn, with its tool running, and the answer resolves it", () => {
    const view = foldEvents([
      ...ENDED,
      background({ ownTurn: true }),
      permissionRequest("r1", { toolCallId: "t1", title: "Fetch", status: "in_progress" }, BASH_OPTIONS),
      background(),
    ]);

    expect(toolOf(view, "t1").permission?.state).toBe("open");
    expect(toolOf(view, "t1").stopped).toBeFalsy();
    expect(view.messages.at(-1)).toMatchObject({ open: false, running: false });
    expect(view.fold.open).toEqual(["r1"]);
    expect(view.fold.status).toEqual({ state: "needs-you" });

    const answered = foldEvents([permissionResolved("r1", { outcome: "selected", optionId: "allow-once" })], view);

    expect(toolOf(answered, "t1").permission).toMatchObject({ state: "selected", option: "allow-once" });
    expect(answered.fold.open).toEqual([]);
  });

  it("keeps a question of a tool open at the end of an own turn, and the answer resolves it", () => {
    const view = foldEvents([
      ...ENDED,
      background({ ownTurn: true }),
      toolCall({ toolCallId: "t1", title: "Ask", status: "in_progress" }),
      questionRequest("r1", { message: "Ready?", toolCallId: "t1", requestedSchema: { properties: {} } }),
      background(),
    ]);

    expect(toolOf(view, "t1").question?.state).toBe("open");

    const answered = foldEvents([questionResolved("r1", { action: "accept", content: {} })], view);

    expect(toolOf(answered, "t1").question?.state).toBe("accepted");
  });

  it("keeps a question with no tool open at the end of an own turn, and the answer resolves it", () => {
    const view = foldEvents([
      ...ENDED,
      background({ ownTurn: true }),
      questionRequest("r1", { message: "Ready?", requestedSchema: { properties: {} } }),
      background(),
    ]);

    expect(questionsOf(view).map((question) => question.state)).toEqual(["open"]);

    const answered = foldEvents([questionResolved("r1", { action: "accept", content: {} })], view);

    expect(questionsOf(answered).map((question) => question.state)).toEqual(["accepted"]);
  });

  it("adds the stopped notice of a stop, and closes the message", () => {
    const view = foldEvents([...ENDED, background({ job: true, ownTurn: true }), textChunk("Reading."), background({ job: true, stopReason: "cancelled" })]);

    expect(view.messages.at(-1)).toMatchObject({ open: false, running: false });
    expect(partsAt(view, view.messages.length - 1).at(-1)).toEqual({ type: "notice", notice: { kind: "stopped", stopReason: "cancelled" } });
    expect(view.fold.status).toEqual({ state: "working" });
  });

  it("adds no notice with no stop reason", () => {
    const view = foldEvents([...ENDED, background({ ownTurn: true }), textChunk("Reading."), background()]);

    expect(partsAt(view, view.messages.length - 1).map((part) => part.type)).toEqual(["text"]);
  });

  it("leaves the message of a turn of a message open at the event before its turn end", () => {
    const view = foldEvents([userMessage("Go"), textChunk("Started."), background({ job: true })]);

    expect(view.messages.at(-1)).toMatchObject({ open: true, running: true });
  });

  it("keeps the notice of a cancelled turn in the message of the turn, after the event before its turn end", () => {
    const view = foldEvents([userMessage("Go"), textChunk("Started."), background({ job: true }), turnEnd("cancelled")]);

    expect(view.messages).toHaveLength(2);
    expect(partsAt(view, 1).map((part) => part.type)).toEqual(["text", "notice"]);
  });

  it("keeps a running message at a change of the job in an own turn", () => {
    const view = foldEvents([...ENDED, background({ job: true, ownTurn: true }), textChunk("Reading."), background({ ownTurn: true })]);

    expect(view.messages.at(-1)).toMatchObject({ open: true, running: true });
  });

  it("shows no message at a job wait", () => {
    const view = foldEvents([...ENDED, background({ job: true })]);

    expect(view.messages).toHaveLength(1);
    expect(view.fold.status).toEqual({ state: "working" });
  });

  describe("a tool that the turn end lists as a job", () => {
    const OPEN_TOOLS = [
      userMessage("Run the tests."),
      toolCall({ toolCallId: "t1", kind: "execute", title: "npm test # [job]", status: "in_progress" }),
      toolCall({ toolCallId: "t2", kind: "execute", title: "npm run dev # [service]", status: "in_progress" }),
      background({ job: true }),
    ];

    const JOB_TURN = [...OPEN_TOOLS, turnEnd("end_turn", ["t1"])];

    it("keeps its status, while the other open tools stop and the message of the turn closes", () => {
      const view = foldEvents(JOB_TURN);

      expect(toolsOf(view).map(({ id, status, stopped }) => [id, status, stopped])).toEqual([
        ["t1", "in_progress", false],
        ["t2", "in_progress", true],
      ]);
      expect(agentAt(view, 1)).toMatchObject({ open: false, running: false });
      expect(view.fold.status).toEqual({ state: "working" });
    });

    it.each(["cancelled", "max_tokens"])("keeps its status at a turn end with %s", (stopReason) => {
      const view = foldEvents([...OPEN_TOOLS, turnEnd(stopReason, ["t1"])]);

      expect(toolsOf(view).map(({ id, stopped }) => [id, stopped])).toEqual([
        ["t1", false],
        ["t2", true],
      ]);
    });

    it.each(["completed", "failed"] as const)("shows a later update with %s as its end", (status) => {
      const view = foldEvents([...JOB_TURN, toolCallUpdate({ toolCallId: "t1", status }), background()]);

      expect(toolOf(view, "t1")).toMatchObject({ status, stopped: false });
      expect(view.messages).toHaveLength(2);
    });

    it("stops at the end of the job wait with no end of the tool", () => {
      const view = foldEvents([...JOB_TURN, background()]);

      expect(toolOf(view, "t1").stopped).toBe(true);
    });

    it.each<[string, ChatEvent]>([
      ["a failure", { kind: "failed", reason: "The agent exited." }],
      ["an interrupt", { kind: "interrupted" }],
      ["a move outside", { kind: "continued-outside", where: "terminal" }],
    ])("stops at %s", (_name, event) => {
      const view = foldEvents([...JOB_TURN, event]);

      expect(toolOf(view, "t1").stopped).toBe(true);
    });

    it("keeps its status through a next turn whose end lists it again", () => {
      const view = foldEvents([
        ...JOB_TURN,
        userMessage("Status?"),
        textChunk("Still running."),
        background({ job: true }),
        turnEnd("cancelled", ["t1"]),
      ]);

      expect(toolOf(view, "t1").stopped).toBe(false);
    });

    it("stops at the end of a next turn that does not list it", () => {
      const view = foldEvents([...JOB_TURN, userMessage("Status?"), turnEnd()]);

      expect(toolOf(view, "t1").stopped).toBe(true);
    });

    it("keeps its message as it is when a job wait with no open tool ends", () => {
      const before = foldEvents([userMessage("Go."), toolCall({ toolCallId: "t1", status: "completed" }), background({ job: true }), turnEnd()]);
      const view = foldEvents([background()], before);

      expect(view.messages[1]).toBe(before.messages[1]);
    });
  });

  it.each(["end_turn", "cancelled"])("stops each open tool at a turn end with %s that lists no job, also while a job runs", (stopReason) => {
    const view = foldEvents([
      userMessage("Run the tests."),
      toolCall({ toolCallId: "t1", kind: "execute", title: "npm test", status: "in_progress" }),
      background({ job: true }),
      turnEnd(stopReason),
    ]);

    expect(toolOf(view, "t1").stopped).toBe(true);
  });

  it("keeps a running tool of an own turn when the job ends during the own turn", () => {
    const view = foldEvents([
      ...ENDED,
      background({ job: true, ownTurn: true }),
      toolCall({ toolCallId: "t1", title: "Read", status: "in_progress" }),
      background({ ownTurn: true }),
    ]);

    expect(toolOf(view, "t1").stopped).toBe(false);
  });
});
