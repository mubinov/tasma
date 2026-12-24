import type { AppendMessage } from "@assistant-ui/react";
import { ProtocolError, type ChatAgent, type ChatEntry, type ChatEvent, type ChatFile } from "@tasma/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ChatPlace } from "../../src/api/queries";
import type { ChatRequest } from "../../src/lib/chat-approval";
import { chatDiffLines } from "../../src/lib/chat-diff";
import {
  CHAT_VIEW_START,
  foldChatEntries,
  type ChatAgentMessage,
  type ChatMessage,
  type ChatNotice,
  type ChatPart,
  type ChatPermission,
  type ChatQuestion,
  type ChatTool,
  type ChatView,
} from "../../src/lib/chat-fold";
import {
  AGENT_PICKER,
  chatActivity,
  chatAgentName,
  chatAnnouncements,
  chatAnswerText,
  chatDiff,
  chatMessageActivity,
  chatNoticeText,
  chatOptionValueName,
  chatOptionWords,
  chatOutsideName,
  chatPicker,
  chatPickerOptions,
  chatRequestEnd,
  chatStateText,
  chatTerminalView,
  chatThreadMessage,
  chatToolName,
  chatToolStatus,
  isChatMissing,
  messageFiles,
  messageFilesOf,
  pickerGoneWords,
  pickerLabel,
  pendingUserMessage,
  pickerText,
  PROJECT_PICKER,
  projectPickerLabel,
  stepAgentName,
  withWholeText,
} from "../../src/lib/chat-messages";
import {
  atSeq,
  background,
  chatEntries,
  codexEffortOption,
  effortOption,
  FAST_MODE_OPTION,
  IMAGE_FILE,
  modelOption,
  modeOption,
  modeUpdate,
  optionsUpdate,
  PARSER_AGENT,
  PERMISSION_LOG,
  permissionRequest,
  permissionResolved,
  PRINTER_AGENT,
  QUESTION_LOG,
  questionRequest,
  REFUSAL_LOG,
  subagents,
  SUBAGENTS_STOPPED,
  TEXT_FILE,
  textChunk,
  toolCall,
  turnEnd,
  userMessage,
} from "../chat-fixtures";

const AT = atSeq(2);

const FOLDER = "/work/saga";

const AGENT = "claude";

const FALLBACK: ChatNotice = { kind: "agent-fallback", wanted: "codex", reason: "codex is not installed." };

const PLACE: ChatPlace = { tag: "SAGA", task: "SAGA-3", chat: 2 };

/** A name with a space and a "#", which its path encodes. */
const SPACED_IMAGE: ChatFile = { ...IMAGE_FILE, name: "cart page #2.png" };

function tool(fields: Partial<ChatTool> = {}): ChatTool {
  return {
    id: "toolu_01",
    title: "Run the tests",
    kind: "execute",
    status: "pending",
    stopped: false,
    startedAt: AT,
    content: [],
    terminals: {},
    ...fields,
  };
}

function agentMessage(parts: readonly ChatPart[], fields: Partial<ChatAgentMessage> = {}): ChatAgentMessage {
  return { role: "assistant", id: "a2", seq: 2, at: AT, lastAt: AT, parts, open: false, running: false, ...fields };
}

function fold(entries: readonly ChatEntry[], view: ChatView = CHAT_VIEW_START): ChatView {
  return foldChatEntries(view, entries);
}

/** The view before and after the events, which follow the events of `start` in the log. */
function views(start: readonly ChatEvent[], events: readonly ChatEvent[]): [ChatView, ChatView] {
  const before = fold(chatEntries(start));
  return [before, fold(chatEntries(events, start.length + 1), before)];
}

describe("chatThreadMessage", () => {
  /** The thread part of a message with one tool. */
  const partOf = (fields: Partial<ChatTool>) => {
    const [part] = chatThreadMessage(agentMessage([{ type: "tool", tool: tool(fields) }]), FOLDER, AGENT, PLACE)
      .content as readonly Record<string, unknown>[];
    return part;
  };

  it("gives a user message its id, its time and its text", () => {
    expect(chatThreadMessage({ role: "user", id: "u1", seq: 1, at: AT, text: "Run the tests." }, FOLDER, AGENT, PLACE)).toEqual({
      role: "user",
      id: "u1",
      createdAt: new Date(AT),
      content: [{ type: "text", text: "Run the tests." }],
    });
  });

  describe("the part of the edits", () => {
    const edits = (id: string, status: ChatTool["status"], ...paths: string[]): ChatPart => ({
      type: "tool",
      tool: tool({ id, status, content: paths.map((path) => ({ type: "diff", path, oldText: "a", newText: "b\nc" })) }),
    });
    const partsOf = (message: ChatAgentMessage) => (
      chatThreadMessage(message, FOLDER, AGENT, PLACE).content as readonly { type: string; data?: unknown }[]
    ).filter(({ type }) => type === "data-changes");

    it("comes last, with the place of the chat, the first file and the sums", () => {
      const message = agentMessage([
        edits("t1", "completed", "/work/saga/b.ts", "/work/saga/a.ts"),
        edits("t2", "completed", "/work/saga/b.ts"),
        { type: "text", text: "Done." },
      ]);

      expect((chatThreadMessage(message, FOLDER, AGENT, PLACE).content as readonly unknown[]).at(-1)).toEqual({
        type: "data-changes",
        data: { chat: PLACE, path: "/work/saga/b.ts", files: 2, additions: 6, deletions: 3 },
      });
    });

    it("is absent with no edits, with only failed edits, and while the message runs", () => {
      expect(partsOf(agentMessage([{ type: "text", text: "Done." }]))).toEqual([]);
      expect(partsOf(agentMessage([edits("t1", "failed", "/work/saga/a.ts")]))).toEqual([]);
      expect(partsOf(agentMessage([edits("t1", "completed", "/work/saga/a.ts")], { running: true }))).toEqual([]);
    });

    it("holds the edits of its own message when a user message divides the turn", () => {
      const changes = (toolCallId: string, path: string) => toolCall({
        toolCallId,
        status: "completed",
        content: [{ type: "diff", path, oldText: "a", newText: "b" }],
      });
      const { messages } = fold(chatEntries([
        userMessage("Change a."),
        changes("t1", "/work/saga/a.ts"),
        userMessage("And b."),
        changes("t2", "/work/saga/b.ts"),
        turnEnd(),
      ]));
      const replies = messages.filter((message) => message.role === "assistant");

      expect(replies.flatMap(partsOf)).toMatchObject([
        { data: { path: "/work/saga/a.ts", files: 1 } },
        { data: { path: "/work/saga/b.ts", files: 1 } },
      ]);
    });
  });

  it("maps each part of an assistant message in order", () => {
    const entries = [{ content: "Read the file", status: "completed" as const }];
    const notice: ChatNotice = { kind: "resumed" };
    const question = {
      request: "r1",
      message: "Which name?",
      fields: [],
      state: "accepted" as const,
    };
    const message = agentMessage([
      { type: "text", text: "I read it.", messageId: "msg_01" },
      { type: "reasoning", text: "Looking at the file." },
      { type: "plan", entries },
      { type: "notice", notice },
      { type: "question", question },
    ]);

    expect(chatThreadMessage(message, FOLDER, AGENT, PLACE)).toEqual({
      role: "assistant",
      id: "a2",
      createdAt: new Date(AT),
      content: [
        { type: "text", text: "I read it." },
        { type: "reasoning", text: "Looking at the file." },
        { type: "data-plan", data: entries },
        { type: "data-notice", data: { notice, agent: AGENT } },
        { type: "data-question", data: question },
      ],
      status: { type: "complete", reason: "stop" },
      metadata: { custom: { folder: FOLDER, tag: PLACE.tag } },
    });
  });

  it("marks only the text of a running message complete with its whole text, and keeps the message running", () => {
    const parts: ChatPart[] = [{ type: "text", text: "I read it." }, { type: "reasoning", text: "Looking at the file." }];
    const ended = agentMessage(parts);
    const user: ChatMessage = { role: "user", id: "u1", seq: 1, at: AT, text: "Run the tests." };
    const [first, second, running] = withWholeText([user, ended, agentMessage(parts, { running: true, open: true })]);

    expect(first).toBe(user);
    expect(second).toBe(ended);
    expect(chatThreadMessage(running!, FOLDER, AGENT, PLACE)).toMatchObject({
      content: [
        { type: "text", text: "I read it.", status: { type: "complete" } },
        { type: "reasoning", text: "Looking at the file." },
      ],
      status: { type: "running" },
    });
    expect((chatThreadMessage(running!, FOLDER, AGENT, PLACE).content as readonly unknown[])[1]).not.toHaveProperty("status");
  });

  it("gives a notice part the notice and the agent of the chat", () => {
    const content = chatThreadMessage(agentMessage([{ type: "notice", notice: FALLBACK }]), FOLDER, "codex", PLACE).content;

    expect(content).toEqual([{ type: "data-notice", data: { notice: FALLBACK, agent: "codex" } }]);
  });

  it("gives an assistant message the folder and the tag of its chat, and a user message no metadata", () => {
    const user = chatThreadMessage({ role: "user", id: "u1", seq: 1, at: AT, text: "Run the tests." }, FOLDER, AGENT, PLACE);

    expect(chatThreadMessage(agentMessage([]), FOLDER, AGENT, PLACE).metadata)
      .toEqual({ custom: { folder: FOLDER, tag: PLACE.tag } });
    expect(user).not.toHaveProperty("metadata");
  });

  it("gives a user message its files in order, each with the path of its stored file in a task chat and in a project chat", () => {
    const files = [SPACED_IMAGE, TEXT_FILE];
    const message: ChatMessage = { role: "user", id: "u1", seq: 1, at: AT, text: "See these.", files };
    const filesIn = (place: ChatPlace) => messageFilesOf(
      chatThreadMessage(message, FOLDER, AGENT, place).metadata!.custom!,
    );

    expect(filesIn(PLACE)).toEqual([
      {
        name: "cart page #2.png",
        kind: "image",
        size: 420_000,
        source: { path: `/daemon/projects/SAGA/tasks/SAGA-3/chats/2/attachments/${IMAGE_FILE.id}/cart%20page%20%232.png` },
      },
      {
        name: "checkout.log",
        kind: "text",
        size: 3_000,
        source: { path: `/daemon/projects/SAGA/tasks/SAGA-3/chats/2/attachments/${TEXT_FILE.id}/checkout.log` },
      },
    ]);
    expect(filesIn({ tag: "SAGA", task: undefined, chat: 4 }).map(({ source }) => source)).toEqual([
      { path: `/daemon/projects/SAGA/chats/4/attachments/${IMAGE_FILE.id}/cart%20page%20%232.png` },
      { path: `/daemon/projects/SAGA/chats/4/attachments/${TEXT_FILE.id}/checkout.log` },
    ]);
  });

  it("gives a user message with files and an empty text no content, so the bubble does not show", () => {
    const message: ChatMessage = { role: "user", id: "u1", seq: 1, at: AT, text: "", files: [IMAGE_FILE] };

    expect(chatThreadMessage(message, FOLDER, AGENT, PLACE).content).toEqual([]);
  });

  it("gives a file that no route can name no path", () => {
    const files = [{ ...TEXT_FILE, name: ".." }];
    const message: ChatMessage = { role: "user", id: "u1", seq: 1, at: AT, text: "See it.", files };

    const [file] = messageFilesOf(chatThreadMessage(message, FOLDER, AGENT, PLACE).metadata!.custom!);

    expect(file!.source).toEqual({ path: undefined });
  });

  it("reads no files from the metadata of a message with none", () => {
    expect(messageFilesOf({})).toEqual([]);
    expect(messageFilesOf(chatThreadMessage(agentMessage([]), FOLDER, AGENT, PLACE).metadata!.custom!)).toEqual([]);
  });

  it("gives a running assistant message its activity, and no activity after its turn ends", () => {
    const view = fold(chatEntries([userMessage("Test it."), toolCall({ toolCallId: "t1", title: "pnpm test", status: "in_progress" })]));
    const ended = fold(chatEntries([turnEnd()], 3), view);

    expect(chatThreadMessage(view.messages[1]!, FOLDER, AGENT, PLACE).metadata).toEqual({
      custom: {
        folder: FOLDER,
        tag: PLACE.tag,
        activity: { tools: { count: 1, title: "pnpm test", startedAt: atSeq(2) }, lastAt: atSeq(2), reasoning: false },
      },
    });
    expect(chatThreadMessage(ended.messages[1]!, FOLDER, AGENT, PLACE).metadata)
      .toEqual({ custom: { folder: FOLDER, tag: PLACE.tag } });
  });

  it("gives a tool part its id, its name, its input and the tool with the folder", () => {
    const running = tool({ input: { command: "pnpm test" } });

    expect(chatThreadMessage(agentMessage([{ type: "tool", tool: running }]), FOLDER, AGENT, PLACE).content).toEqual([
      {
        type: "tool-call",
        toolCallId: "toolu_01",
        toolName: "Run the tests",
        args: { command: "pnpm test" },
        argsText: '{\n  "command": "pnpm test"\n}',
        isError: false,
        artifact: { tool: running, folder: FOLDER, chat: PLACE },
      },
    ]);
  });

  it("names a tool with no title by its kind, and gives empty arguments for an input that is not an object", () => {
    const [part] = chatThreadMessage(agentMessage([{ type: "tool", tool: tool({ title: "", input: ["a"] }) }]), FOLDER, AGENT, PLACE)
      .content as readonly Record<string, unknown>[];

    expect(part).toMatchObject({ toolName: "execute", args: {}, argsText: '[\n  "a"\n]' });
  });

  it("gives a tool with no input no arguments", () => {
    const [part] = chatThreadMessage(agentMessage([{ type: "tool", tool: tool() }]), FOLDER, AGENT, PLACE)
      .content as readonly Record<string, unknown>[];

    expect(part).toMatchObject({ args: {}, argsText: "" });
  });

  it("gives a result only to a completed or a failed tool", () => {
    const resultOf = (fields: Partial<ChatTool>) => partOf(fields)?.result;
    const texts = [
      { type: "text" as const, text: "12 passed" },
      { type: "diff" as const, path: "/work/saga/a.ts", oldText: null, newText: "a" },
      { type: "text" as const, text: "0 failed" },
    ];

    expect(resultOf({ status: "in_progress", output: "partial" })).toBeUndefined();
    expect(resultOf({ status: "pending", content: texts })).toBeUndefined();
    expect(resultOf({ status: "completed", content: texts, output: "ignored" })).toBe("12 passed\n\n0 failed");
    expect(resultOf({ status: "failed", output: "exit 1" })).toBe("exit 1");
    expect(resultOf({ status: "completed", output: { code: 1 } })).toBe('{\n  "code": 1\n}');
    expect(resultOf({ status: "completed" })).toBe("");
  });

  it.each<[string, unknown, string]>([
    [
      "the texts of an MCP result",
      { result: { content: [{ type: "text", text: "3 issues" }, { type: "image", data: "" }, { type: "text", text: "1 closed" }] }, error: null },
      "3 issues\n\n1 closed",
    ],
    ["the message of an MCP error", { result: { content: [{ type: "text", text: "partial" }] }, error: { message: "The server stopped." } }, "The server stopped."],
    ["no text for an exit code alone", { exit_code: 0 }, ""],
    ["the JSON of an exit code with other keys", { exit_code: 1, stderr: "x" }, '{\n  "exit_code": 1,\n  "stderr": "x"\n}'],
    ["the JSON of an error with no string message", { error: { message: 3 } }, '{\n  "error": {\n    "message": 3\n  }\n}'],
    ["the JSON of a result with no text", { result: { content: [{ type: "image", data: "" }] } }, '{\n  "result": {\n    "content": [\n      {\n        "type": "image",\n        "data": ""\n      }\n    ]\n  }\n}'],
    ["the JSON of a result with no content list", { result: { content: "text" } }, '{\n  "result": {\n    "content": "text"\n  }\n}'],
    ["the JSON of an output that is not an object", [{ exit_code: 0 }], '[\n  {\n    "exit_code": 0\n  }\n]'],
  ])("gives a tool with no content text %s", (_name, output, result) => {
    expect(partOf({ status: "completed", output })?.result).toBe(result);
  });

  it("gives the content text before the rules of the output", () => {
    expect(partOf({ status: "completed", content: [{ type: "text", text: "done" }], output: { exit_code: 0 } })?.result).toBe("done");
  });

  it("gives a tool part with an open permission or an open question no approval", () => {
    const options = [{ id: "allow", name: "Yes", kind: "allow_once" }];
    const fields = [{ name: "name", type: "string", required: false, multiple: false, choices: [] }];
    const question = { request: "r2", message: "Which name?", fields, state: "open" } as const;

    expect(partOf({ permission: { request: "r1", options, state: "open" } })).not.toHaveProperty("approval");
    expect(partOf({ permission: { request: "r1", options, state: "selected" }, question })).not.toHaveProperty("approval");
  });

  it("marks a failed tool as an error", () => {
    const [part] = chatThreadMessage(agentMessage([{ type: "tool", tool: tool({ status: "failed" }) }]), FOLDER, AGENT, PLACE)
      .content as readonly Record<string, unknown>[];

    expect(part?.isError).toBe(true);
  });

  it.each<[string, Partial<ChatAgentMessage>, readonly ChatPart[], unknown]>([
    [
      "running with an open permission",
      { running: true, open: true },
      [{ type: "tool", tool: tool({ permission: { request: "r1", options: [], state: "open" } }) }],
      { type: "requires-action", reason: "tool-calls" },
    ],
    [
      "running with an open question of a tool",
      { running: true, open: true },
      [{ type: "tool", tool: tool({ question: { request: "r1", message: "?", fields: [], state: "open" } }) }],
      { type: "requires-action", reason: "tool-calls" },
    ],
    [
      "running with an open question",
      { running: true, open: true },
      [{ type: "question", question: { request: "r1", message: "?", fields: [], state: "open" } }],
      { type: "requires-action", reason: "tool-calls" },
    ],
    [
      "running with a resolved permission",
      { running: true, open: true },
      [{ type: "tool", tool: tool({ permission: { request: "r1", options: [], state: "selected" } }) }],
      { type: "running" },
    ],
    ["cancelled", {}, [{ type: "notice", notice: { kind: "stopped", stopReason: "cancelled" } }], { type: "incomplete", reason: "cancelled" }],
    ["too long", {}, [{ type: "notice", notice: { kind: "stopped", stopReason: "max_tokens" } }], { type: "incomplete", reason: "length" }],
    ["refused", {}, [{ type: "notice", notice: { kind: "stopped", stopReason: "refusal" } }], { type: "incomplete", reason: "content-filter" }],
    [
      "stopped for another reason",
      {},
      [{ type: "notice", notice: { kind: "stopped", stopReason: "max_turn_requests" } }],
      { type: "incomplete", reason: "other" },
    ],
    ["failed", {}, [{ type: "notice", notice: { kind: "failed", reason: "boom" } }], { type: "incomplete", reason: "cancelled" }],
    ["interrupted", {}, [{ type: "notice", notice: { kind: "interrupted" } }], { type: "incomplete", reason: "cancelled" }],
    [
      "continued outside",
      {},
      [{ type: "notice", notice: { kind: "continued-outside", where: "vscode" } }],
      { type: "incomplete", reason: "cancelled" },
    ],
    ["resumed", {}, [{ type: "notice", notice: { kind: "resumed" } }], { type: "complete", reason: "stop" }],
    ["after an agent fallback", {}, [{ type: "notice", notice: FALLBACK }], { type: "complete", reason: "stop" }],
    ["done", {}, [{ type: "text", text: "Done." }], { type: "complete", reason: "stop" }],
  ])("gives a message that is %s its status", (_name, fields, parts, status) => {
    expect(chatThreadMessage(agentMessage(parts, fields), FOLDER, AGENT, PLACE).status).toEqual(status);
  });

  it("gives an equal result for the same message", () => {
    const message = agentMessage([{ type: "tool", tool: tool({ input: { a: 1 } }) }, { type: "text", text: "Done." }]);

    expect(chatThreadMessage(message, FOLDER, AGENT, PLACE)).toEqual(chatThreadMessage(message, FOLDER, AGENT, PLACE));
  });
});

describe("chatActivity", () => {
  function toolPart(fields: Partial<ChatTool> & Pick<ChatTool, "id" | "title">): ChatPart {
    return { type: "tool", tool: tool({ status: "in_progress", ...fields }) };
  }

  function running(parts: readonly ChatPart[]): ChatAgentMessage {
    return agentMessage(parts, { lastAt: atSeq(9), open: true, running: true });
  }

  const TEXT: ChatPart = { type: "text", text: "The tests pass." };

  const REASONING: ChatPart = { type: "reasoning", text: "Looking at the parser." };

  it("gives the count, the name and the start of one running tool", () => {
    const message = running([TEXT, toolPart({ id: "t1", title: "pnpm test", startedAt: atSeq(5) })]);

    expect(chatActivity(message)).toEqual({
      tools: { count: 1, title: "pnpm test", startedAt: atSeq(5) },
      lastAt: atSeq(9),
      reasoning: false,
    });
  });

  it("gives the count of several running tools, and the name and the start of the newest", () => {
    const message = running([
      toolPart({ id: "t1", title: "pnpm lint", startedAt: atSeq(3) }),
      toolPart({ id: "t2", title: "pnpm test", startedAt: atSeq(4) }),
      toolPart({ id: "t3", title: "", kind: "read", status: "pending", startedAt: atSeq(5) }),
    ]);

    expect(chatActivity(message).tools).toEqual({ count: 3, title: "read", startedAt: atSeq(5) });
  });

  it("does not count a tool with an open request, or a tool that ended", () => {
    const message = running([
      toolPart({ id: "t1", title: "pnpm build", permission: { request: "r1", options: [], state: "open" } }),
      toolPart({ id: "t2", title: "Ask the user", question: { request: "q1", message: "Which name?", fields: [], state: "open" } }),
      toolPart({ id: "t3", title: "pnpm lint", status: "completed" }),
      toolPart({ id: "t4", title: "pnpm test", status: "failed" }),
      toolPart({ id: "t5", title: "pnpm dev", stopped: true }),
    ]);

    expect(chatActivity(message).tools).toBeUndefined();
  });

  it.each([
    ["reasoning", REASONING, true],
    ["text", TEXT, false],
    ["a tool that ended", toolPart({ id: "t1", title: "pnpm lint", status: "completed" }), false],
  ])("tells whether the last part is reasoning when it is %s", (_kind, last, reasoning) => {
    expect(chatActivity(running([REASONING, TEXT, last])).reasoning).toBe(reasoning);
  });
});

describe("chatMessageActivity", () => {
  it("reads the activity that chatThreadMessage gives a running message, and none after its turn ends", () => {
    const view = fold(chatEntries([userMessage("Test it."), toolCall({ toolCallId: "t1", title: "pnpm test", status: "in_progress" })]));
    const ended = fold(chatEntries([turnEnd()], 3), view);
    const custom = (message: ChatMessage) => chatThreadMessage(message, FOLDER, AGENT, PLACE).metadata?.custom ?? {};

    expect(chatMessageActivity(custom(view.messages[1]!))).toEqual(chatActivity(view.messages[1] as ChatAgentMessage));
    expect(chatMessageActivity(custom(ended.messages[1]!))).toBeUndefined();
  });
});

describe("pendingUserMessage", () => {
  it("gives each file its kind by its type, its size and the file itself", () => {
    const image = new File(["png"], "cart-page.png", { type: "image/png" });
    const text = new File(["Build failed."], "checkout.log", { type: "text/plain" });
    const message = pendingUserMessage("first", "See these.", [image, text]);

    expect(message).toMatchObject({ id: "first", role: "user", content: [{ type: "text", text: "See these." }] });
    expect(messageFilesOf(message.metadata!.custom!)).toEqual([
      { name: "cart-page.png", kind: "image", size: 3, source: { file: image } },
      { name: "checkout.log", kind: "text", size: 13, source: { file: text } },
    ]);
  });

  it("gives a message with no text no content, and a message with no files no metadata", () => {
    expect(pendingUserMessage("first", "", [new File(["png"], "a.png", { type: "image/png" })]).content).toEqual([]);
    expect(pendingUserMessage("first", "Go on.", [])).not.toHaveProperty("metadata");
  });
});

describe("chatAnnouncements", () => {
  it("announces nothing for a view that did not change", () => {
    const view = fold(PERMISSION_LOG);

    expect(chatAnnouncements(view, view, "claude")).toEqual([]);
  });

  it("announces a new permission request with the title of its tool", () => {
    const before = fold(PERMISSION_LOG.slice(0, 4));
    const after = fold(PERMISSION_LOG.slice(4, 5), before);

    expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude asks for permission: pnpm build"]);
  });

  it("announces a new question", () => {
    const before = fold(QUESTION_LOG.slice(0, 3));
    const after = fold(QUESTION_LOG.slice(3, 4), before);

    expect(chatAnnouncements(before, after, "codex")).toEqual(["Codex asks a question"]);
  });

  it("announces a new question with no tool", () => {
    const before = fold(REFUSAL_LOG.slice(0, 1));
    const after = fold(REFUSAL_LOG.slice(1, 2), before);

    expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude asks a question"]);
  });

  it("announces a new question that follows text in its message", () => {
    const [before, after] = views([userMessage("Pick a colour."), textChunk("Let me ask.")], [
      questionRequest("q1", { message: "Which colour?", requestedSchema: {} }),
    ]);

    expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude asks a question"]);
  });

  it("tells that the agent reads a message sent while a permission request is open after the answer", () => {
    const [before, after] = views([userMessage("Build."), permissionRequest("r1", { toolCallId: "t1", title: "pnpm build" }, [])], [
      userMessage("Use the other script."),
    ]);

    expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude reads the message after you answer the request"]);
  });

  it("tells that the agent reads a message sent while a question is open after the answer", () => {
    const [before, after] = views([userMessage("Pick a colour."), questionRequest("q1", { message: "Which colour?", requestedSchema: {} })], [
      userMessage("Blue is fine."),
    ]);

    expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude reads the message after you answer the question"]);
  });

  it("tells that the agent reads a message after the answer when a permission request and the message come in one change", () => {
    const [before, after] = views([userMessage("Build.")], [
      permissionRequest("r1", { toolCallId: "t1", title: "pnpm build" }, []),
      userMessage("Use the other script."),
    ]);

    expect(chatAnnouncements(before, after, "claude")).toEqual([
      "Claude asks for permission: pnpm build",
      "Claude reads the message after you answer the request",
    ]);
  });

  it("tells that the agent reads a message after the answer when a question and the message come in one change", () => {
    const [before, after] = views([userMessage("Pick a colour.")], [
      questionRequest("q1", { message: "Which colour?", requestedSchema: {} }),
      userMessage("Blue is fine."),
    ]);

    expect(chatAnnouncements(before, after, "claude")).toEqual([
      "Claude asks a question",
      "Claude reads the message after you answer the question",
    ]);
  });

  it("tells nothing of a message when the request that was open when it came closed in the same change", () => {
    const [before, after] = views([userMessage("Build."), permissionRequest("r1", { toolCallId: "t1", title: "pnpm build" }, [])], [
      userMessage("Use the other script."),
      permissionResolved("r1", { outcome: "selected", optionId: "allow-once" }),
    ]);

    expect(chatAnnouncements(before, after, "claude")).toEqual([]);
  });

  it("tells nothing again of a message that came before the change", () => {
    const [before, after] = views([
      userMessage("Build."),
      permissionRequest("r1", { toolCallId: "t1", title: "pnpm build" }, []),
      userMessage("Use the other script."),
    ], [textChunk("Waiting.")]);

    expect(chatAnnouncements(before, after, "claude")).toEqual([]);
  });

  it("tells nothing of a message sent while no request is open", () => {
    const [before, after] = views([userMessage("Build."), textChunk("Building.")], [userMessage("Use the other script.")]);

    expect(chatAnnouncements(before, after, "claude")).toEqual([]);
  });

  it("announces nothing for a chunk that continues the text above a user message", () => {
    const [before, after] = views(
      [userMessage("Build."), textChunk("Building", "m1"), userMessage("Use the other script.")],
      [textChunk(" the app.", "m1")],
    );

    expect(chatAnnouncements(before, after, "claude")).toEqual([]);
  });

  it("tells nothing of a message for a request that opened after it", () => {
    const [before, after] = views([userMessage("Build.")], [
      userMessage("Use the other script."),
      permissionRequest("r1", { toolCallId: "t1", title: "pnpm build" }, []),
    ]);

    expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude asks for permission: pnpm build"]);
  });

  it("tells nothing of a message for a request of a tool that started before it", () => {
    const [before, after] = views([userMessage("Build."), toolCall({ toolCallId: "t1", title: "pnpm build", status: "pending" })], [
      userMessage("Use the other script."),
      permissionRequest("r1", { toolCallId: "t1" }, []),
    ]);

    expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude asks for permission: pnpm build"]);
  });

  it("tells nothing of a message when the request that was open closed and a new one opened after it", () => {
    const [before, after] = views([userMessage("Build."), permissionRequest("r1", { toolCallId: "t1", title: "pnpm build" }, [])], [
      userMessage("Use the other script."),
      permissionResolved("r1", { outcome: "selected", optionId: "allow-once" }),
      permissionRequest("r2", { toolCallId: "t2", title: "pnpm test" }, []),
    ]);

    expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude asks for permission: pnpm test"]);
  });

  it("does not announce a request that was open before", () => {
    const before = fold(PERMISSION_LOG.slice(0, 5));
    const after = fold([{ seq: 6, at: atSeq(6), event: textChunk("Waiting.") }], before);

    expect(chatAnnouncements(before, after, "claude")).toEqual([]);
  });

  it("announces only the request that a tool holds when a second request of the tool replaced the first", () => {
    const [before, after] = views([userMessage("Build.")], [
      permissionRequest("r1", { toolCallId: "t1", title: "pnpm build" }, []),
      permissionRequest("r2", { toolCallId: "t1" }, []),
    ]);

    expect(after.fold.open).toEqual(["r1", "r2"]);
    expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude asks for permission: pnpm build"]);
  });

  it("names a tool with no title by its kind", () => {
    const [before, after] = views([userMessage("Build.")], [
      permissionRequest("r1", { toolCallId: "t1", kind: "execute" }, []),
    ]);

    expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude asks for permission: execute"]);
  });

  it("cuts a title longer than 120 characters to 120, the last of them an ellipsis", () => {
    const title = "x".repeat(200);
    const [before, after] = views([userMessage("Build.")], [permissionRequest("r1", { toolCallId: "t1", title }, [])]);

    expect(chatAnnouncements(before, after, "claude")).toEqual([`Claude asks for permission: ${"x".repeat(119)}…`]);
  });

  it("keeps a title of 120 characters whole", () => {
    const title = "x".repeat(120);
    const [before, after] = views([userMessage("Build.")], [permissionRequest("r1", { toolCallId: "t1", title }, [])]);

    expect(chatAnnouncements(before, after, "claude")).toEqual([`Claude asks for permission: ${title}`]);
  });

  it("announces a failure with the reason of the last failed notice, and not the end of the turn", () => {
    const [before, after] = views([userMessage("Build.")], [{ kind: "failed", reason: `The agent ${"y".repeat(200)}` }]);

    expect(chatAnnouncements(before, after, "claude")).toEqual([`The chat failed: The agent ${"y".repeat(109)}…`]);
  });

  describe("with a usage limit", () => {
    const LIMIT: ChatEvent = { kind: "limit", resetsAt: "2026-10-22T18:20:00.000Z" };

    it("announces a failure with a limit as a stop on the limit, with no failure notice", () => {
      const [before, after] = views([userMessage("Build.")], [LIMIT, { kind: "failed", reason: "Usage limit reached." }]);

      expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude stopped on a usage limit"]);
    });

    it("announces the end of a turn with a limit as a stop on the limit, in place of the end of the turn", () => {
      const [before, after] = views([userMessage("Build."), textChunk("Building."), LIMIT], [turnEnd()]);

      expect(chatAnnouncements(before, after, "codex")).toEqual(["Codex stopped on a usage limit"]);
    });

    it("announces a limit with no reset time that comes after the turn ended", () => {
      const [before, after] = views([userMessage("Build."), turnEnd()], [{ kind: "limit" }]);

      expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude stopped on a usage limit"]);
    });

    it("keeps the other words of the change", () => {
      const [before, after] = views([userMessage("Build.")], [
        permissionRequest("r1", { toolCallId: "t1", title: "pnpm build" }, []),
        LIMIT,
      ]);

      expect(chatAnnouncements(before, after, "claude")).toEqual([
        "Claude asks for permission: pnpm build",
        "Claude stopped on a usage limit",
      ]);
    });

    it("announces nothing more for a chat that keeps its limit", () => {
      const [before, after] = views([userMessage("Build."), LIMIT, turnEnd()], [{ kind: "limit", resetsAt: "2026-10-22T19:00:00.000Z" }]);

      expect(chatAnnouncements(before, after, "claude")).toEqual([]);
    });
  });

  it.each([
    ["vscode", "The chat continued in VS Code"],
    ["terminal", "The chat continued in terminal"],
  ] as const)("announces a chat that continued in %s", (where, words) => {
    const [before, after] = views([userMessage("Build.")], [{ kind: "continued-outside", where }]);

    expect(chatAnnouncements(before, after, "claude")).toEqual([words]);
  });

  it.each([
    ["end_turn", "Claude finished the turn"],
    ["cancelled", "The turn was cancelled."],
    ["max_tokens", "The agent stopped: the answer was too long."],
    ["max_turn_requests", "The agent stopped: the turn made too many requests."],
    ["refusal", "The agent refused to continue."],
    ["pause", "The turn stopped: pause."],
  ])("announces the end of a turn with the stop reason %s", (stopReason, words) => {
    const [before, after] = views([userMessage("Build."), textChunk("Building.")], [turnEnd(stopReason)]);

    expect(chatAnnouncements(before, after, "claude")).toEqual([words]);
  });

  it("announces an interrupted turn", () => {
    const [before, after] = views([userMessage("Build.")], [{ kind: "interrupted" }]);

    expect(chatAnnouncements(before, after, "claude")).toEqual(["The turn was interrupted."]);
  });

  it("cuts a stop reason longer than 120 characters", () => {
    const [before, after] = views([userMessage("Build.")], [turnEnd("z".repeat(200))]);

    expect(chatAnnouncements(before, after, "claude")).toEqual([`The turn stopped: ${"z".repeat(119)}….`]);
  });

  it("announces nothing about an agent fallback that comes with the first user message", () => {
    const [before, after] = views([], [userMessage("Start."), { kind: "agent-fallback", wanted: "codex", reason: "codex is not installed." }]);

    expect(chatAnnouncements(before, after, "claude")).toEqual([]);
  });

  it("announces the end of a turn after an agent fallback", () => {
    const [before, after] = views(
      [userMessage("Start."), { kind: "agent-fallback", wanted: "codex", reason: "codex is not installed." }, textChunk("Done.")],
      [turnEnd()],
    );

    expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude finished the turn"]);
  });

  it("takes the notice of the turn that ended, not of an earlier turn", () => {
    const [before, after] = views(
      [userMessage("Build."), turnEnd("cancelled"), userMessage("Build again.")],
      [turnEnd()],
    );

    expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude finished the turn"]);
  });

  describe("with subagents", () => {
    const USER = userMessage("Build.");
    const REPLY = textChunk("Two agents read the files.");

    it("says that the agent waits for its agents when its turn ends while they work", () => {
      const [before, after] = views([USER, subagents(PARSER_AGENT)], [turnEnd()]);

      expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude waits for its agents"]);
    });

    it("says that the agent waits for its agents when its own turn ends while they work", () => {
      const [before, after] = views(
        [USER, subagents(PARSER_AGENT), turnEnd(), background({ ownTurn: true })],
        [background()],
      );

      expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude waits for its agents"]);
    });

    it("says only that the agent waits for its agents when a job runs too", () => {
      const [before, after] = views([USER, subagents(PARSER_AGENT)], [background({ job: true }), turnEnd()]);

      expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude waits for its agents"]);
    });

    it("says no wait when the turn ended as cancelled", () => {
      const [before, after] = views([USER, subagents(PARSER_AGENT)], [turnEnd("cancelled")]);

      expect(chatAnnouncements(before, after, "claude")).toEqual(["The turn was cancelled."]);
    });

    it("says no wait while a request is open", () => {
      const request = questionRequest("r1", { message: "Which one?" });
      const [before, after] = views(
        [USER, subagents(PARSER_AGENT), request],
        [turnEnd("end_turn", undefined, ["r1"])],
      );

      expect(chatAnnouncements(before, after, "claude")).toEqual([]);
    });

    it("says no wait for a job while a request is open", () => {
      const [before, after] = views(
        [USER, subagents(PARSER_AGENT), questionRequest("r1", { message: "Which one?" })],
        [background({ job: true }), turnEnd("end_turn", undefined, ["r1"])],
      );

      expect(chatAnnouncements(before, after, "claude")).toEqual([]);
    });

    it("does not say that a message waits for the answer to a request that outlived the turn", () => {
      const [before, after] = views(
        [USER, subagents(PARSER_AGENT), questionRequest("r1", { message: "Which one?" }), turnEnd("end_turn", undefined, ["r1"])],
        [userMessage("Read the printer too.")],
      );

      expect(chatAnnouncements(before, after, "claude")).toEqual([]);
    });

    it.each<[string, ChatEvent]>([
      ["permission request", permissionRequest("r1", { toolCallId: "t1", title: "Build" }, [], PARSER_AGENT.id)],
      ["question", questionRequest("r1", { sessionId: PARSER_AGENT.id, message: "Which one?" })],
    ])("does not say that a message waits for the answer to a %s of a subagent while a turn runs", (_case, request) => {
      const during = [USER, subagents(PARSER_AGENT), request];
      const logs: ChatEvent[][] = [
        during,
        [...during, turnEnd("end_turn", undefined, ["r1"]), userMessage("Read the printer too.")],
        [USER, subagents(PARSER_AGENT), turnEnd(), background({ ownTurn: true }), request, background(), userMessage("Read the printer too.")],
      ];

      for (const log of logs) {
        const [before, after] = views(log, [userMessage("And the scanner.")]);
        expect(chatAnnouncements(before, after, "claude")).toEqual([]);
      }
    });

    it("says that a message waits for the answer to a request of the main agent while a subagent works", () => {
      const [before, after] = views(
        [USER, subagents(PARSER_AGENT), permissionRequest("r1", { toolCallId: "t1", title: "Build" }, [])],
        [userMessage("Read the printer too.")],
      );

      expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude reads the message after you answer the request"]);
    });

    it("says nothing at a change of the count", () => {
      const log = [USER, subagents(PARSER_AGENT), turnEnd()];
      const [before, after] = views(log, [subagents(PARSER_AGENT, PRINTER_AGENT)]);

      expect(chatAnnouncements(before, after, "claude")).toEqual([]);
    });

    it("says that the agent finished when the last subagent ends", () => {
      const [before, after] = views([USER, REPLY, subagents(PARSER_AGENT), turnEnd()], [subagents()]);

      expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude finished the turn"]);
    });

    it("says the notice alone after a stop with only subagents", () => {
      const [before, after] = views([USER, REPLY, subagents(PARSER_AGENT), turnEnd()], [SUBAGENTS_STOPPED]);

      expect(chatAnnouncements(before, after, "claude")).toEqual(["The turn was cancelled."]);
    });

    it.each<[string, readonly ChatEvent[], ChatEvent]>([
      ["a turn", [USER, REPLY, subagents(PARSER_AGENT)], turnEnd("cancelled")],
      ["an own turn", [USER, subagents(PARSER_AGENT), turnEnd(), background({ ownTurn: true }), REPLY], background({ stopReason: "cancelled" })],
    ])("says one thing for a stop of %s whose empty list comes later", (_case, running, stop) => {
      const before = fold(chatEntries(running));
      const stopped = fold(chatEntries([stop], before.seq + 1), before);
      const ended = fold(chatEntries([subagents()], stopped.seq + 1), stopped);

      expect(chatAnnouncements(before, stopped, "claude")).toEqual(["The turn was cancelled."]);
      expect(chatAnnouncements(stopped, ended, "claude")).toEqual([]);
    });

    it("says that the agent finished after a later turn that no stop ended", () => {
      const [before, after] = views(
        [USER, turnEnd("cancelled"), USER, REPLY, subagents(PARSER_AGENT), turnEnd()],
        [subagents()],
      );

      expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude finished the turn"]);
    });
  });

  describe("with a background job and an own turn", () => {
    const USER = userMessage("Build.");
    const JOB_AND_OWN_TURN = background({ job: true, ownTurn: true });

    it("says that the agent waits when its turn ends with a job, and not that it finished", () => {
      const [before, after] = views([USER], [background({ job: true }), turnEnd()]);

      expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude waits for a background job"]);
    });

    it("says that the agent continues when an own turn starts", () => {
      const [before, after] = views([USER, background({ job: true }), turnEnd()], [JOB_AND_OWN_TURN]);

      expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude continues by itself"]);
    });

    it("says that the agent waits when an own turn ends with a job", () => {
      const [before, after] = views([USER, turnEnd(), JOB_AND_OWN_TURN], [background({ job: true })]);

      expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude waits for a background job"]);
    });

    it("says that the agent finished when an own turn ends with no job", () => {
      const [before, after] = views([USER, turnEnd(), background({ ownTurn: true })], [background()]);

      expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude finished the turn"]);
    });

    it("says that the agent finished when a job wait ends", () => {
      const [before, after] = views([USER, background({ job: true }), turnEnd()], [background()]);

      expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude finished the turn"]);
    });

    it("says nothing at a change of the job in an own turn", () => {
      const [before, after] = views([USER, turnEnd(), JOB_AND_OWN_TURN], [background({ ownTurn: true })]);

      expect(chatAnnouncements(before, after, "claude")).toEqual([]);
    });

    it("says the notice and then that the agent waits, at a stop of a turn of a message with a job", () => {
      const [before, after] = views([USER], [background({ job: true }), turnEnd("cancelled")]);

      expect(chatAnnouncements(before, after, "claude")).toEqual(["The turn was cancelled.", "Claude waits for a background job"]);
    });

    it("says the notice alone at a stop of an own turn with no job", () => {
      const [before, after] = views([USER, turnEnd(), background({ ownTurn: true })], [background({ stopReason: "cancelled" })]);

      expect(chatAnnouncements(before, after, "claude")).toEqual(["The turn was cancelled."]);
    });

    it("says the notice of a later stop although its text is the same as the earlier one", () => {
      const [before, after] = views([USER, turnEnd("cancelled"), background({ ownTurn: true })], [background({ stopReason: "cancelled" })]);

      expect(chatAnnouncements(before, after, "claude")).toEqual(["The turn was cancelled."]);
    });

    it("does not say the notice of an earlier change again", () => {
      const [before, after] = views([USER, background({ job: true }), turnEnd("cancelled")], [background()]);

      expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude finished the turn"]);
    });

    it("gives the notice before the start of an own turn, when one change holds both", () => {
      const [before, after] = views([USER], [turnEnd("cancelled"), background({ ownTurn: true })]);

      expect(chatAnnouncements(before, after, "claude")).toEqual(["The turn was cancelled.", "Claude continues by itself"]);
    });

    it("says that the agent continues in one change with its start from a job wait", () => {
      const [before, after] = views([USER], [background({ job: true }), turnEnd(), JOB_AND_OWN_TURN]);

      expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude continues by itself"]);
    });
  });

  it("announces a new request before the end of a turn", () => {
    const [before, after] = views([userMessage("Build.")], [
      turnEnd(),
      permissionRequest("r1", { toolCallId: "t1", title: "pnpm build" }, []),
    ]);

    expect(chatAnnouncements(before, after, "claude")).toEqual([
      "Claude asks for permission: pnpm build",
      "Claude finished the turn",
    ]);
  });

  it("does not announce a turn that started", () => {
    const [before, after] = views([], [userMessage("Build.")]);

    expect(chatAnnouncements(before, after, "claude")).toEqual([]);
  });

  it("announces a change of the mode", () => {
    const [before, after] = views([optionsUpdate(modeOption("default"))], [modeUpdate("acceptEdits")]);

    expect(chatAnnouncements(before, after, "claude")).toEqual(["Mode: Accept edits"]);
  });

  it("announces a mode that a new list changes, after a turn that ended", () => {
    const [before, after] = views(
      [optionsUpdate(modeOption("default")), userMessage("Build.")],
      [turnEnd(), optionsUpdate(modeOption("auto"))],
    );

    expect(chatAnnouncements(before, after, "claude")).toEqual(["Claude finished the turn", "Mode: Auto"]);
  });

  it("does not announce the first list of a chat", () => {
    const [before, after] = views([], [optionsUpdate(modeOption("auto"))]);

    expect(chatAnnouncements(before, after, "claude")).toEqual([]);
  });

  it("does not announce a list with no mode option", () => {
    const [before, after] = views([optionsUpdate(modeOption("auto"))], [optionsUpdate()]);

    expect(chatAnnouncements(before, after, "claude")).toEqual([]);
  });

  it("does not announce a list with the same mode", () => {
    const [before, after] = views([optionsUpdate(modeOption("auto"))], [optionsUpdate(modeOption("auto"))]);

    expect(chatAnnouncements(before, after, "claude")).toEqual([]);
  });

  it("does not announce a change of the mode when its flag turns the case off", () => {
    const [before, after] = views([optionsUpdate(modeOption("default"))], [modeUpdate("acceptEdits")]);

    expect(chatAnnouncements(before, after, "claude", false)).toEqual([]);
  });

  it("announces a change of the model", () => {
    const [before, after] = views([optionsUpdate(modelOption("default"))], [optionsUpdate(modelOption("model-b"))]);

    expect(chatAnnouncements(before, after, "claude")).toEqual(["Model: Model B"]);
  });

  it("announces the mode, then the model, when both change", () => {
    const [before, after] = views(
      [optionsUpdate(modelOption("default"), modeOption("auto"))],
      [optionsUpdate(modelOption("model-b"), modeOption("acceptEdits"))],
    );

    expect(chatAnnouncements(before, after, "claude")).toEqual(["Mode: Accept edits", "Model: Model B"]);
  });

  it("compares the options of one category, also when the list gets another option", () => {
    const [before, after] = views([optionsUpdate(modelOption("default"))], [optionsUpdate(modeOption("auto"), modelOption("default"))]);

    expect(chatAnnouncements(before, after, "claude")).toEqual([]);
  });

  it("does not announce the first list of a chat with a model", () => {
    const [before, after] = views([], [optionsUpdate(modeOption("auto"), modelOption("default"))]);

    expect(chatAnnouncements(before, after, "claude")).toEqual([]);
  });

  it("announces the model, then the effort, with the name of the picker for a Codex list", () => {
    const [before, after] = views(
      [optionsUpdate(modelOption("default"), codexEffortOption("low"))],
      [optionsUpdate(modelOption("model-b"), codexEffortOption("high"))],
    );

    expect(chatAnnouncements(before, after, "codex")).toEqual(["Model: Model B", "Effort: High"]);
  });

  it("does not announce a change of an option outside the picker line", () => {
    const [before, after] = views(
      [optionsUpdate(modelOption("default"), FAST_MODE_OPTION)],
      [optionsUpdate(modelOption("default"), { ...FAST_MODE_OPTION, currentValue: "on" })],
    );

    expect(chatAnnouncements(before, after, "claude")).toEqual([]);
  });

  it("does not announce a change of the model when its flag turns the case off", () => {
    const [before, after] = views([optionsUpdate(modelOption("default"))], [optionsUpdate(modelOption("model-b"))]);

    expect(chatAnnouncements(before, after, "claude", false)).toEqual([]);
  });
});

describe("chatPickerOptions", () => {
  function pickerIds(...configOptions: readonly unknown[]): string[] {
    return chatPickerOptions(fold(chatEntries([optionsUpdate(...configOptions)]))).map(({ id }) => id);
  }

  it("gives the mode, the model, then the effort, in that order whatever the order of the log", () => {
    expect(pickerIds(modeOption("auto"), modelOption("default"), effortOption("low"))).toEqual(["mode", "model", "effort"]);
    expect(pickerIds(effortOption("low"), modelOption("default"), modeOption("auto"))).toEqual(["mode", "model", "effort"]);
  });

  it("gives the effort option of Codex", () => {
    expect(pickerIds(modelOption("default"), codexEffortOption("medium"))).toEqual(["model", "reasoning_effort"]);
  });

  it("leaves out an option that is not there", () => {
    expect(pickerIds(modelOption("default"))).toEqual(["model"]);
    expect(pickerIds(modeOption("auto"))).toEqual(["mode"]);
    expect(pickerIds(effortOption("low"))).toEqual(["effort"]);
    expect(chatPickerOptions(CHAT_VIEW_START)).toEqual([]);
  });

  it("leaves out the other categories and a second option of the same category", () => {
    const view = fold(chatEntries([
      optionsUpdate(
        FAST_MODE_OPTION,
        modeOption("plan"),
        { ...modeOption("auto"), id: "mode-2" },
        modelOption("default"),
        effortOption("low"),
        { ...effortOption("high"), id: "effort-2" },
      ),
    ]));

    expect(chatPickerOptions(view)).toEqual([
      expect.objectContaining({ id: "mode", current: "plan" }),
      expect.objectContaining({ id: "model", current: "default" }),
      expect.objectContaining({ id: "effort", current: "low" }),
    ]);
  });
});

describe("chatPicker", () => {
  it("names the picker of each category", () => {
    expect(chatPicker("mode").name).toBe("Mode");
    expect(chatPicker("model").name).toBe("Model");
    expect(chatPicker("thought_level").name).toBe("Effort");
  });
});

describe("pickerText", () => {
  it("adds the word of the mode and of the effort picker after the value", () => {
    expect(pickerText(chatPicker("mode"), "Auto")).toBe("Auto mode");
    expect(pickerText(chatPicker("thought_level"), "High")).toBe("High effort");
  });

  it("shows the value alone on the pickers with no word", () => {
    expect(pickerText(chatPicker("model"), "Opus 5.5")).toBe("Opus 5.5");
    expect(pickerText(PROJECT_PICKER, "Sample shop SHOP")).toBe("Sample shop SHOP");
    expect(pickerText(AGENT_PICKER, "Claude")).toBe("Claude");
  });

  it("adds no second word when the value already ends with it, with no regard to case", () => {
    expect(pickerText(chatPicker("mode"), "Auto review mode")).toBe("Auto review mode");
    expect(pickerText(chatPicker("mode"), "Plan Mode")).toBe("Plan Mode");
    expect(pickerText(chatPicker("mode"), "Mode")).toBe("Mode");
    expect(pickerText(chatPicker("thought_level"), "Max EFFORT")).toBe("Max EFFORT");
  });

  it("adds no word to a value that ends with it inside a longer name", () => {
    expect(pickerText(chatPicker("mode"), "readonly-mode")).toBe("readonly-mode");
  });
});

describe("pickerLabel", () => {
  it("names a trigger of the mode and of the effort picker by its text alone", () => {
    expect(pickerLabel(chatPicker("mode"), "Auto mode")).toBe("Auto mode");
    expect(pickerLabel(chatPicker("thought_level"), "Max effort…")).toBe("Max effort…");
  });

  it("puts the name of the picker before the text of the model, the project and the agent pickers", () => {
    expect(pickerLabel(chatPicker("model"), "Opus 5.5")).toBe("Model: Opus 5.5");
    expect(pickerLabel(AGENT_PICKER, "Claude")).toBe("Agent: Claude");
  });
});

describe("projectPickerLabel", () => {
  it("names the trigger by the name and the tag of the project, or by the tag of a project with no name", () => {
    expect(projectPickerLabel({ name: "Sample shop", tag: "SHOP" })).toBe("Project: Sample shop SHOP");
    expect(projectPickerLabel({ tag: "SHOP" })).toBe("Project: SHOP");
  });

  it("names the trigger with no project Select a project alone", () => {
    expect(projectPickerLabel(undefined)).toBe("Select a project");
  });
});

describe("chatOptionWords", () => {
  const view = fold(chatEntries([optionsUpdate(modeOption("auto"))]));
  const mode = chatPickerOptions(view)[0]!;

  it("names the option and the value", () => {
    expect(chatOptionWords(mode, "bypassPermissions")).toBe("Mode: Bypass permissions");
  });

  it("names a value that the option does not offer by its id", () => {
    expect(chatOptionWords(mode, "dontAsk")).toBe("Mode: dontAsk");
  });

  it("names the option by the name of the picker, not by the name that the agent sends", () => {
    const effort = chatPickerOptions(fold(chatEntries([optionsUpdate(codexEffortOption("medium"))])))[0]!;

    expect(chatOptionWords(effort, "high")).toBe("Effort: High");
  });
});

describe("pickerGoneWords", () => {
  it("says that the picker is not offered anymore", () => {
    expect(pickerGoneWords("Effort")).toBe("Effort is not offered anymore.");
  });
});

describe("chatOptionValueName", () => {
  const view = fold(chatEntries([optionsUpdate(modeOption("auto"))]));
  const mode = chatPickerOptions(view)[0]!;

  it("gives the name of a value, and the id of a value that the option does not offer", () => {
    expect(chatOptionValueName(mode, "acceptEdits")).toBe("Accept edits");
    expect(chatOptionValueName(mode, "dontAsk")).toBe("dontAsk");
  });
});

describe("chatAgentName", () => {
  it("names the agents", () => {
    expect(chatAgentName("claude")).toBe("Claude");
    expect(chatAgentName("codex")).toBe("Codex");
  });
});

describe("stepAgentName", () => {
  it.each([
    ["claude", "Claude"],
    ["codex", "Codex"],
    ["gemini", "gemini"],
  ])("names the step agent %s", (agent, name) => {
    expect(stepAgentName(agent)).toBe(name);
  });
});

describe("chatOutsideName", () => {
  it("names the places", () => {
    expect(chatOutsideName("vscode")).toBe("VS Code");
    expect(chatOutsideName("terminal")).toBe("terminal");
  });
});

describe("chatStateText", () => {
  const NOW = Date.UTC(2026, 9, 22, 12, 0, 0);

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("gives the text of each state", () => {
    expect(chatStateText({ state: "working" }, NOW)).toBe("Agent works");
    expect(chatStateText({ state: "needs-you" }, NOW)).toBe("Needs you");
    expect(chatStateText({ state: "failed" }, NOW)).toBe("Failed");
    expect(chatStateText({ state: "continued-outside", where: "vscode" }, NOW)).toBe("Continued in VS Code");
  });

  it.each(["needs-you", "failed"] as const)("gives the text of a usage limit to a %s status with a limit", (state) => {
    vi.stubEnv("TZ", "UTC");
    const resetsAt = "2026-10-22T18:20:00.000Z";

    expect(chatStateText({ state, limit: { resetsAt } }, NOW)).toBe("Limit until 18:20");
    expect(chatStateText({ state, limit: { resetsAt: "2026-11-10T05:00:00.000Z" } }, NOW)).toBe("Limit until 10 Nov 05:00");
    expect(chatStateText({ state, limit: { resetsAt } }, Date.parse(resetsAt))).toBe("Limit ended");
    expect(chatStateText({ state, limit: { resetsAt } }, Date.parse(resetsAt) + 60_000)).toBe("Limit ended");
    expect(chatStateText({ state, limit: {} }, NOW)).toBe("Limit reached");
  });
});

describe("isChatMissing", () => {
  it("is true for a refusal that says the chat, its task or its project does not exist", () => {
    for (const code of ["chat-not-found", "task-not-found", "project-not-found"] as const) {
      expect(isChatMissing(new ProtocolError({ kind: "store", code, message: "gone" }, 404))).toBe(true);
    }
  });

  it("is false for another refusal, another error and no error", () => {
    expect(isChatMissing(new ProtocolError({ kind: "store", code: "chat-unreadable", message: "broken" }, 500))).toBe(false);
    expect(isChatMissing(new Error("chat-not-found"))).toBe(false);
    expect(isChatMissing(null)).toBe(false);
  });
});

describe("chatNoticeText", () => {
  it.each<[ChatNotice, string]>([
    [{ kind: "failed", reason: "x".repeat(200) }, `The chat failed: ${"x".repeat(200)}`],
    [{ kind: "stopped", stopReason: "cancelled" }, "The turn was cancelled."],
    [{ kind: "stopped", stopReason: "max_tokens" }, "The agent stopped: the answer was too long."],
    [{ kind: "stopped", stopReason: "max_turn_requests" }, "The agent stopped: the turn made too many requests."],
    [{ kind: "stopped", stopReason: "refusal" }, "The agent refused to continue."],
    [{ kind: "stopped", stopReason: "y".repeat(200) }, `The turn stopped: ${"y".repeat(200)}.`],
    [{ kind: "interrupted" }, "The turn was interrupted."],
    [{ kind: "resumed" }, "Continued in Tasma."],
    [{ kind: "continued-outside", where: "vscode" }, "Continued in VS Code."],
    [{ kind: "continued-outside", where: "terminal" }, "Continued in terminal."],
  ])("gives the notice %j its whole text", (notice, text) => {
    expect(chatNoticeText(notice, AGENT)).toBe(text);
  });

  it.each<[ChatAgent, ChatNotice, string]>([
    ["claude", FALLBACK, "This chat runs in Claude, not in Codex, the agent of its step: codex is not installed."],
    [
      "codex",
      { kind: "agent-fallback", wanted: "gemini", reason: "Tasma cannot run gemini yet" },
      "This chat runs in Codex, not in gemini, the agent of its step: Tasma cannot run gemini yet",
    ],
  ])("names the chat agent %s and the step agent in the text of an agent fallback", (agent, notice, text) => {
    expect(chatNoticeText(notice, agent)).toBe(text);
  });
});

describe("chatToolName", () => {
  it("is the title, else the kind", () => {
    expect(chatToolName(tool())).toBe("Run the tests");
    expect(chatToolName(tool({ title: "" }))).toBe("execute");
  });
});

describe("chatToolStatus", () => {
  it.each<[string, Partial<ChatTool>, unknown]>([
    [
      "has an open permission",
      { status: "completed", permission: { request: "r1", options: [], state: "open" } },
      { type: "requires-action", reason: "tool-calls" },
    ],
    [
      "has an open question",
      { stopped: true, question: { request: "r1", message: "?", fields: [], state: "open" } },
      { type: "requires-action", reason: "tool-calls" },
    ],
    ["was stopped", { stopped: true, status: "in_progress" }, { type: "incomplete", reason: "cancelled" }],
    ["failed", { status: "failed" }, { type: "incomplete", reason: "error" }],
    [
      "is completed with an answered permission",
      { status: "completed", permission: { request: "r1", options: [], state: "selected" } },
      { type: "complete" },
    ],
    ["is pending", { status: "pending" }, { type: "running" }],
    ["is in progress", { status: "in_progress" }, { type: "running" }],
  ])("gives a tool that %s its own status", (_name, fields, status) => {
    expect(chatToolStatus(tool(fields))).toEqual(status);
  });
});

describe("chatRequestEnd", () => {
  const options = [{ id: "allow", name: "Yes", kind: "allow_once" }];

  function permission(state: ChatPermission["state"], option?: string): ChatRequest {
    return { kind: "permission", permission: { request: "r1", options, state, ...(option === undefined ? {} : { option }) } };
  }

  function question(state: ChatQuestion["state"], answer?: ChatQuestion["answer"]): ChatRequest {
    return { kind: "question", question: { request: "r2", message: "Which name?", fields: [], state, ...(answer === undefined ? {} : { answer }) } };
  }

  it.each<[string, ChatRequest, string]>([
    ["a permission request answered with an option", permission("selected", "allow"), "Answered: Yes."],
    ["a permission request answered with an option it does not offer", permission("selected", "other"), "Answered: other."],
    ["a permission request answered with no option", permission("selected"), "Answered."],
    ["a cancelled permission request", permission("cancelled"), "The request was cancelled."],
    ["a permission request that ended", permission("ended"), "The request ended with no answer."],
    ["an answered question", question("accepted", { name: "lexer" }), "Answered: lexer."],
    ["a question answered with no values", question("accepted", {}), "Answered."],
    ["a declined question", question("declined"), "Declined."],
    ["a cancelled question", question("cancelled"), "The question was cancelled."],
    ["a question that ended", question("ended"), "The question ended with no answer."],
  ])("gives the result of %s", (_name, request, text) => {
    expect(chatRequestEnd(request)).toBe(text);
  });

  it("gives nothing for an open request", () => {
    expect(chatRequestEnd(permission("open"))).toBeUndefined();
    expect(chatRequestEnd(question("open"))).toBeUndefined();
  });
});

describe("chatDiffLines", () => {
  it("gives the same object for the same diff", () => {
    const diff = { path: "/work/saga/a.ts", oldText: "a", newText: "b" };

    expect(chatDiffLines(diff)).toBe(chatDiffLines(diff));
    expect(chatDiffLines({ ...diff })).not.toBe(chatDiffLines(diff));
    expect(chatDiffLines(diff)).toEqual({
      lines: [{ kind: "removed", text: "a" }, { kind: "added", text: "b" }],
      additions: 1,
      deletions: 1,
    });
  });
});

describe("chatDiff", () => {
  it("names a file inside the folder by its path in the folder, and counts the lines", () => {
    expect(chatDiff({ path: "/work/saga/src/a.ts", oldText: "one\ntwo\nthree\n", newText: "one\n2\nthree\nfour\n" }, FOLDER))
      .toEqual({
        filename: "src/a.ts",
        additions: 2,
        deletions: 1,
        lines: [
          { kind: "context", text: "one" },
          { kind: "removed", text: "two" },
          { kind: "added", text: "2" },
          { kind: "context", text: "three" },
          { kind: "added", text: "four" },
        ],
      });
  });

  it("names a file outside the folder by its full path", () => {
    expect(chatDiff({ path: "/work/sagas/a.ts", oldText: "a", newText: "a" }, FOLDER).filename).toBe("/work/sagas/a.ts");
    expect(chatDiff({ path: "/work/saga", oldText: "a", newText: "a" }, FOLDER).filename).toBe("/work/saga");
  });

  it("reads a folder with a trailing slash", () => {
    expect(chatDiff({ path: "/work/saga/a.ts", oldText: "a", newText: "a" }, "/work/saga/").filename).toBe("a.ts");
  });

  it("shows each line of a new file as added, the last line with no line end too", () => {
    expect(chatDiff({ path: "/work/saga/a.ts", oldText: null, newText: "one\ntwo" }, FOLDER)).toMatchObject({
      additions: 2,
      deletions: 0,
      lines: [
        { kind: "added", text: "one" },
        { kind: "added", text: "two" },
      ],
    });
  });

  /** `length` lines, of which the first `changed` differ between the two texts. */
  function changedFile(changed: number, length = 1_000): { path: string; oldText: string; newText: string } {
    const text = (first: number) => Array.from({ length }, (_, index) => `${index < first ? "new" : "line"} ${String(index)}\n`).join("");
    return { path: "/work/saga/a.ts", oldText: text(0), newText: text(changed) };
  }

  function numbered(prefix: string, from: number, to: number): string[] {
    return Array.from({ length: to - from }, (_, index) => `${prefix} ${String(from + index)}`);
  }

  it("compares the texts of a change of 500 lines, and shows the first 100 lines of a longer run of changes", () => {
    const diff = chatDiff(changedFile(250), FOLDER);

    expect(diff).toMatchObject({ additions: 250, deletions: 250 });
    expect(diff.lines).toEqual([
      ...numbered("line", 0, 100).map((text) => ({ kind: "removed", text })),
      { kind: "removed", text: "⋯ 150 more removed lines" },
      ...numbered("new", 0, 100).map((text) => ({ kind: "added", text })),
      { kind: "added", text: "⋯ 150 more added lines" },
      ...numbered("line", 250, 253).map((text) => ({ kind: "context", text })),
      { kind: "context", text: "⋯ 747 unchanged lines" },
    ]);
  });

  it("shows the start of the whole old text as removed and of the whole new text as added for a larger change", () => {
    const diff = chatDiff(changedFile(251), FOLDER);

    expect(diff).toMatchObject({ additions: 1_000, deletions: 1_000 });
    expect(diff.lines).toEqual([
      ...numbered("line", 0, 100).map((text) => ({ kind: "removed", text })),
      { kind: "removed", text: "⋯ 900 more removed lines" },
      ...numbered("new", 0, 100).map((text) => ({ kind: "added", text })),
      { kind: "added", text: "⋯ 900 more added lines" },
    ]);
  });

  it("shows 101 changed lines whole: a mark stands for 2 lines or more", () => {
    const diff = chatDiff(changedFile(101, 101), FOLDER);

    expect(diff.lines.filter((line) => line.kind === "added")).toHaveLength(101);
    expect(diff.lines.some((line) => line.text.startsWith("⋯"))).toBe(false);
  });

  it("shows 3 unchanged lines on each side of a change, and a mark for the unchanged lines between", () => {
    const oldLines = numbered("line", 0, 30);
    const newLines = oldLines.map((line, index) => (index === 10 || index === 24 ? `new ${String(index)}` : line));
    const diff = chatDiff({ path: "/work/saga/a.ts", oldText: oldLines.join("\n"), newText: newLines.join("\n") }, FOLDER);

    expect(diff).toMatchObject({ additions: 2, deletions: 2 });
    expect(diff.lines).toEqual([
      { kind: "context", text: "⋯ 7 unchanged lines" },
      ...numbered("line", 7, 10).map((text) => ({ kind: "context", text })),
      { kind: "removed", text: "line 10" },
      { kind: "added", text: "new 10" },
      ...numbered("line", 11, 14).map((text) => ({ kind: "context", text })),
      { kind: "context", text: "⋯ 7 unchanged lines" },
      ...numbered("line", 21, 24).map((text) => ({ kind: "context", text })),
      { kind: "removed", text: "line 24" },
      { kind: "added", text: "new 24" },
      ...numbered("line", 25, 28).map((text) => ({ kind: "context", text })),
      { kind: "context", text: "⋯ 2 unchanged lines" },
    ]);
  });

  it("shows 7 unchanged lines between two changes whole", () => {
    const oldLines = numbered("line", 0, 9);
    const newLines = oldLines.map((line, index) => (index === 0 || index === 8 ? `new ${String(index)}` : line));
    const diff = chatDiff({ path: "/work/saga/a.ts", oldText: oldLines.join("\n"), newText: newLines.join("\n") }, FOLDER);

    expect(diff.lines.filter((line) => line.kind === "context")).toEqual(
      numbered("line", 1, 8).map((text) => ({ kind: "context", text })),
    );
  });

  it("shows a mark for a text with no change of 2 lines or more", () => {
    expect(chatDiff({ path: "/work/saga/a.ts", oldText: "a\nb\n", newText: "a\nb\n" }, FOLDER).lines).toEqual([
      { kind: "context", text: "⋯ 2 unchanged lines" },
    ]);
  });

  it("shows the first 299 lines of a longer diff, and a mark for the lines after them", () => {
    // Every second line changes, so no unchanged line is left out.
    const oldLines = numbered("line", 0, 400);
    const newLines = oldLines.map((line, index) => (index % 2 === 0 ? `new ${String(index)}` : line));
    const diff = chatDiff({ path: "/work/saga/a.ts", oldText: oldLines.join("\n"), newText: newLines.join("\n") }, FOLDER);

    expect(diff).toMatchObject({ additions: 200, deletions: 200 });
    expect(diff.lines).toHaveLength(300);
    expect(diff.lines.slice(0, 3)).toEqual([
      { kind: "removed", text: "line 0" },
      { kind: "added", text: "new 0" },
      { kind: "context", text: "line 1" },
    ]);
    expect(diff.lines.at(-1)).toEqual({ kind: "context", text: "⋯ 301 more lines" });
  });

  it("counts the lines that a mark stands for in the lines after the first 299", () => {
    // A change and its 10 unchanged lines give 9 rows for 12 lines: 299 rows hold 33 of them, then 2 lines.
    const oldLines = numbered("line", 0, 1_100);
    const newLines = oldLines.map((line, index) => (index % 11 === 0 ? `new ${String(index)}` : line));
    const diff = chatDiff({ path: "/work/saga/a.ts", oldText: oldLines.join("\n"), newText: newLines.join("\n") }, FOLDER);

    expect(diff.lines).toHaveLength(300);
    expect(diff.lines.at(-2)).toEqual({ kind: "added", text: "new 363" });
    expect(diff.lines.at(-1)).toEqual({ kind: "context", text: `⋯ ${String(1_100 + 100 - 398)} more lines` });
  });

  it("gives no lines for two empty texts", () => {
    expect(chatDiff({ path: "/work/saga/a.ts", oldText: "", newText: "" }, FOLDER)).toMatchObject({
      additions: 0,
      deletions: 0,
      lines: [],
    });
  });
});

describe("chatTerminalView", () => {
  const TERMINAL = "term_1";

  it("shows a running tool as a running terminal, with the command of the input and the lines of the output", () => {
    const running = tool({
      status: "in_progress",
      input: { command: "pnpm test" },
      terminals: { [TERMINAL]: { output: "one\r\ntwo\n" } },
    });

    expect(chatTerminalView(running, TERMINAL)).toEqual({
      kind: "block",
      command: "pnpm test",
      lines: ["one", "two"],
      done: false,
    });
  });

  it("gives a terminal with no output no lines, and the name of the tool as the command", () => {
    expect(chatTerminalView(tool({ title: "", status: "pending", input: { command: 3 } }), TERMINAL)).toEqual({
      kind: "block",
      command: "execute",
      lines: [],
      done: false,
    });
  });

  it.each<[string, Partial<ChatTool>]>([
    ["completed", { status: "completed" }],
    ["failed", { status: "failed" }],
    ["stopped", { status: "in_progress", stopped: true }],
    ["in progress", { status: "in_progress" }],
  ])("shows a %s tool with an exit code as a done terminal with that code", (_name, fields) => {
    const view = chatTerminalView(tool({ ...fields, terminals: { [TERMINAL]: { output: "x\n", exitCode: 2 } } }), TERMINAL);

    expect(view).toEqual({ kind: "block", command: "Run the tests", lines: ["x"], done: true, exitCode: 2 });
  });

  it("shows an ended tool with no exit code as the lines of its output", () => {
    const ended = tool({ status: "failed", terminals: { [TERMINAL]: { output: "error\r\nat line 2\n", exitCode: null } } });

    expect(chatTerminalView(ended, TERMINAL)).toEqual({ kind: "result", output: "error\nat line 2" });
  });

  const EARLIER = "⋯ The start of the output is not shown.";

  function linesOf(output: string, fields: Partial<ChatTool> = {}): string[] {
    const view = chatTerminalView(tool({ status: "in_progress", ...fields, terminals: { [TERMINAL]: { output } } }), TERMINAL);
    return view.kind === "block" ? view.lines : [];
  }

  it("shows the last 200 lines of a longer output, after a line that says that the start is not shown", () => {
    const lines = Array.from({ length: 250 }, (_, index) => `line ${String(index)}`);

    expect(linesOf(`${lines.join("\n")}\n`)).toEqual([EARLIER, ...lines.slice(50)]);
    expect(linesOf(`${lines.slice(50).join("\n")}\n`)).toEqual(lines.slice(50));
  });

  it("cuts a line longer than 1,000 characters to 1,000, the last of them an ellipsis", () => {
    expect(linesOf(`${"x".repeat(1_000)}\n${"y".repeat(1_001)}\n`)).toEqual(["x".repeat(1_000), `${"y".repeat(999)}…`]);
  });

  it("does not cut a character in two", () => {
    expect(linesOf(`${"x".repeat(998)}😀z\n`)).toEqual([`${"x".repeat(998)}…`]);
  });

  it("reads only the end of a long output, with no part of the line that the end starts in", () => {
    expect(linesOf(`${"x".repeat(300_000)}\nlast line\n`)).toEqual([EARLIER, "last line"]);
  });

  it("shows the end of a long output that has no line end", () => {
    expect(linesOf("z".repeat(300_000))).toEqual([EARLIER, `${"z".repeat(999)}…`]);
  });

  it("gives an ended tool with no exit code the same lines as a terminal", () => {
    const output = `${Array.from({ length: 201 }, (_, index) => `line ${String(index)}`).join("\n")}\n`;
    const view = chatTerminalView(tool({ status: "failed", terminals: { [TERMINAL]: { output } } }), TERMINAL);

    expect(linesOf(output).slice(0, 2)).toEqual([EARLIER, "line 1"]);
    expect(view).toEqual({ kind: "result", output: linesOf(output).join("\n") });
  });

  it("shows a stopped tool with no terminal output as the output of the tool", () => {
    const stopped = tool({ status: "in_progress", stopped: true, output: { stdout: "partial" } });

    expect(chatTerminalView(stopped, TERMINAL)).toEqual({ kind: "result", output: { stdout: "partial" } });
  });
});

describe("chatAnswerText", () => {
  function answered(answer: ChatQuestion["answer"], fields: ChatQuestion["fields"] = []): ChatQuestion {
    return { request: "q1", message: "Answer.", fields, state: "accepted", ...(answer === undefined ? {} : { answer }) };
  }

  it("joins the values with commas, the items of a list too", () => {
    expect(chatAnswerText(answered({ question_0: "2.0.0", question_1: ["lint", "test"], count: 3, ok: true, extra: { a: 1 } })))
      .toBe('2.0.0, lint, test, 3, true, {"a":1}');
  });

  it("is empty for no answer", () => {
    expect(chatAnswerText(answered(undefined))).toBe("");
  });

  it("leaves out the Other choice of the field that a value answers", () => {
    const fields = [
      { name: "host", required: true, multiple: false, choices: [], otherChoice: "None of the above" },
      { name: "host_note", required: false, multiple: false, choices: [] },
      { name: "size", required: true, multiple: false, choices: [] },
    ];

    expect(chatAnswerText(answered({ host: "None of the above", host_note: "my host", size: "None of the above" }, fields)))
      .toBe("my host, None of the above");
    expect(chatAnswerText(answered({ host: "staging", host_note: "after noon" }, fields))).toBe("staging, after noon");
  });
});

describe("messageFiles", () => {
  function message(attachments?: AppendMessage["attachments"]): AppendMessage {
    return {
      role: "user",
      content: [{ type: "text", text: "Read these." }],
      parentId: null,
      sourceId: null,
      runConfig: undefined,
      metadata: { custom: {} },
      createdAt: new Date(0),
      ...(attachments === undefined ? {} : { attachments }),
    };
  }

  it("gives the file of each attachment, in order", () => {
    const notes = new File(["Build."], "notes.txt");
    const shot = new File([new Uint8Array([0x89])], "image.png");
    const attachments = [notes, shot].map((file, index) => ({
      id: `a${String(index)}`,
      type: "document",
      name: file.name,
      file,
      content: [],
      status: { type: "complete" } as const,
    }));

    expect(messageFiles(message(attachments))).toEqual([notes, shot]);
  });

  it("gives no files for a message with no attachments", () => {
    expect(messageFiles(message())).toEqual([]);
  });
});
