import { ProtocolError, TransportError, type SerializeErrorCode } from "@tasma/protocol";
import { describe, expect, it } from "vitest";
import { failureKind, skillAgentFailureKey, TaskWriteError, WriteError, type FailureKind } from "../../src/api/mutations";
import {
  boardFailureLine,
  BROWSER_OPEN_FAILURE_KEY,
  browserOpenFailure,
  chatClosedNotice,
  chatFailure,
  chatInactiveWords,
  chatMarkingWords,
  chatOptionFailure,
  chatOptionSavedNotice,
  chatRenameFailureLine,
  chatRestartFailure,
  chatRestartingLine,
  chatRestartSkippedNotice,
  chatStartFailure,
  CONFIG_UNCHECKED_WORDS,
  continueAfterLimitFailure,
  COPY_FAILURE_KEY,
  copyFailure,
  DEFAULT_AGENT_UNCHECKED_WORDS,
  defaultAgentFailure,
  FILE_REVEAL_FAILURE_KEY,
  fileRevealFailure,
  FOLDER_DIALOG_FAILURE,
  pageFailureLine,
  projectAddFailure,
  projectChatStartFailure,
  scheduleCreateFailure,
  scheduleDeleteFailure,
  scheduleEditFailure,
  scheduleSwitchFailure,
  skillAgentFailure,
  skillInstallFailure,
  stepMoveFailure,
  stepMoveSkippedNotice,
  workflowAddFailure,
} from "../../src/lib/write-failure";

const CAUSES: Record<FailureKind, { label: string; cause: unknown }> = {
  refused: {
    label: "a refusal",
    cause: new ProtocolError({ kind: "store", code: "status-unknown", message: "status \"Gone\" is not configured" }, 422),
  },
  unanswered: { label: "no answer", cause: new TransportError("PATCH /projects/NOTE/tasks/NOTE-1 reached no daemon") },
  address: { label: "an answer that is not the daemon's", cause: new TransportError("answered with no envelope", 502) },
  unsent: { label: "a write that could not start", cause: new Error("\"..\" is not one path component") },
};

const KINDS = Object.keys(CAUSES) as FailureKind[];

function serialize(code: SerializeErrorCode, field?: string): ProtocolError {
  return new ProtocolError({ kind: "serialize", code, message: `refused: ${code}`, line: 4, field }, 422);
}

it.each(KINDS)("builds a %s cause", (kind) => {
  expect(failureKind(CAUSES[kind].cause)).toBe(kind);
});

describe("boardFailureLine", () => {
  const LINES: Record<FailureKind, { line: string; partial: string }> = {
    refused: {
      line: "The daemon refused the write, and the task is back where it was. Its own words are below.",
      partial: "The daemon refused a write, and the move did not complete. The board shows what the daemon holds. "
        + "Its own words are below.",
    },
    unanswered: {
      line: "No daemon answered, so nothing was written.",
      partial: "The daemon stopped answering, and the move did not complete. "
        + "The board shows what the daemon holds after the next read.",
    },
    address: {
      line: "The daemon did not answer through the address below. Start the daemon there if it is not running. "
        + "The board shows the task where the daemon holds it after the next read.",
      partial: "The daemon did not answer through the address below, and the move did not complete. "
        + "Start the daemon there if it is not running. The board shows what the daemon holds after the next read.",
    },
    unsent: {
      line: "The write did not start, and the task is back where it was.",
      partial: "A write did not start, and the move did not complete. The board shows what the daemon holds.",
    },
  };
  const CASES = KINDS.map((kind) => ({ ...CAUSES[kind], ...LINES[kind] }));

  it.each(CASES)("says the task is back for $label when no write succeeded", ({ cause, line }) => {
    expect(boardFailureLine(new TaskWriteError(cause, 0))).toBe(line);
  });

  it.each(CASES)("says the move did not complete for $label after a write that succeeded", ({ cause, partial }) => {
    expect(boardFailureLine(new TaskWriteError(cause, 2))).toBe(partial);
  });
});

describe("pageFailureLine", () => {
  const LINES: Record<FailureKind, string> = {
    refused: "The daemon refused the write, so nothing changed on disk. Its own words are below.",
    unanswered: "No daemon answered, so nothing was written.",
    address: "The daemon did not answer through the address below. Start the daemon there if it is not running. "
      + "The page shows the task as the daemon holds it after the next read.",
    unsent: "The write did not start, so nothing changed on disk.",
  };
  const CASES = KINDS.map((kind) => ({ ...CAUSES[kind], line: LINES[kind] }));
  const REFUSED = LINES.refused;

  it.each(CASES)("says nothing changed on disk for $label", ({ cause, line }) => {
    expect(pageFailureLine(new WriteError(cause))).toBe(line);
  });

  const BODY_REFUSALS: { code: SerializeErrorCode; correction: string }[] = [
    {
      code: "marker-collision",
      correction: "The body starts a line with a comment marker. Indent that line, or change its first characters.",
    },
    { code: "fence-unterminated", correction: "The body opens a code fence that never closes. Close the fence." },
  ];

  it.each(BODY_REFUSALS)("names the correction for $code at the end of its line", ({ code, correction }) => {
    expect(pageFailureLine(new WriteError(serialize(code)))).toBe(`${REFUSED} ${correction}`);
  });

  it("names the correction where the daemon refused the title for an arrow", () => {
    expect(pageFailureLine(new WriteError(serialize("value-contains-arrow", "title"))))
      .toBe(`${REFUSED} The title contains "-->", which closes the comment marker. Remove it.`);
  });

  it("names no title correction for the same code raised about another field", () => {
    expect(pageFailureLine(new WriteError(serialize("value-contains-arrow", "author")))).toBe(REFUSED);
  });

  it("names the property in front of the line, so the reader is told which control refused", () => {
    expect(pageFailureLine(new TaskWriteError(CAUSES.refused.cause, 0), "Status")).toBe(`Status. ${REFUSED}`);
  });
});

describe("chatFailure", () => {
  const PLACE = { tag: "SAGA", task: "SAGA-3", chat: 2 };
  const LINES: Record<FailureKind, string> = {
    refused: "The daemon refused it, so nothing changed in the chat. Its own words are below.",
    unanswered: "No daemon answered, so nothing was sent.",
    address: "The daemon did not answer through the address below. Start the daemon there if it is not running.",
    unsent: "The write did not start, so nothing was sent.",
  };
  const CASES = KINDS.map((kind) => ({ ...CAUSES[kind], line: LINES[kind] }));
  const turnRunning = new ProtocolError({ kind: "daemon", code: "turn-running", message: "a turn runs" }, 409);

  it.each([
    ["message", "The message to chat 2 of SAGA-3 was not sent."],
    ["cancel", "The turn of chat 2 of SAGA-3 did not stop."],
    ["permission", "The answer to chat 2 of SAGA-3 was not sent."],
    ["question", "The answer to chat 2 of SAGA-3 was not sent."],
  ] as const)("titles the failure of a %s write", (kind, title) => {
    expect(chatFailure(PLACE, kind).title).toBe(title);
  });

  it.each(CASES)("says what was not sent for $label", ({ cause, line }) => {
    expect(chatFailure(PLACE, "message").line(new WriteError(cause))).toBe(line);
  });

  it("gives a message refused with turn-running the restart line", () => {
    expect(chatFailure(PLACE, "message").line(new WriteError(turnRunning))).toBe(chatRestartingLine(PLACE));
  });

  it("gives an answer refused with turn-running the line of a refusal", () => {
    expect(chatFailure(PLACE, "permission").line(new WriteError(turnRunning))).toBe(LINES.refused);
  });

  it("gives the texts of an answer that came after its request closed", () => {
    expect(chatClosedNotice(PLACE)).toEqual({
      title: "Your answer to chat 2 of SAGA-3 was not used.",
      line: "The request was already closed: it was answered, cancelled or ended. "
        + "The chat shows the outcome.",
    });
  });
});

describe("chatOptionFailure", () => {
  const PLACE = { tag: "SAGA", task: "SAGA-3", chat: 2 };
  const LINES: Record<FailureKind, string> = {
    refused: "The daemon refused it, so Mode did not change. Its own words are below.",
    unanswered: "No daemon answered, so nothing was sent.",
    address: "The daemon did not answer through the address below. Start the daemon there if it is not running.",
    unsent: "The write did not start, so nothing was sent.",
  };
  const CASES = KINDS.map((kind) => ({ ...CAUSES[kind], line: LINES[kind] }));

  it("titles the failure with the name of the option and the chat", () => {
    expect(chatOptionFailure(PLACE, "Mode").title).toBe("Mode of chat 2 of SAGA-3 did not change.");
  });

  it.each(CASES)("says what did not change for $label", ({ cause, line }) => {
    expect(chatOptionFailure(PLACE, "Mode").line(new WriteError(cause))).toBe(line);
  });

  it("gives the texts of a value that the daemon did not save", () => {
    expect(chatOptionSavedNotice(PLACE, "Mode")).toEqual({
      title: "Mode of chat 2 of SAGA-3 changed, but it is not saved.",
      line: "The chat uses the new value now. The daemon could not write the files below, "
        + "so a new chat or a resumed one can start with the old value.",
    });
  });
});

describe("the texts of a chat of a project", () => {
  const PLACE = { tag: "SAGA", task: undefined, chat: 2 };

  it.each([
    ["message", "The message to chat 2 of SAGA was not sent."],
    ["cancel", "The turn of chat 2 of SAGA did not stop."],
    ["permission", "The answer to chat 2 of SAGA was not sent."],
    ["question", "The answer to chat 2 of SAGA was not sent."],
  ] as const)("name the chat with its project in the failure of a %s write", (kind, title) => {
    expect(chatFailure(PLACE, kind).title).toBe(title);
  });

  it("name the chat with its project in the option texts and the closed notice", () => {
    expect(chatOptionFailure(PLACE, "Mode").title).toBe("Mode of chat 2 of SAGA did not change.");
    expect(chatOptionSavedNotice(PLACE, "Mode").title).toBe("Mode of chat 2 of SAGA changed, but it is not saved.");
    expect(chatClosedNotice(PLACE).title).toBe("Your answer to chat 2 of SAGA was not used.");
  });
});

describe("chatStartFailure", () => {
  const LINES: Record<FailureKind, string> = {
    refused: "The daemon refused to start the chat. Its own words are below.",
    unanswered: "No daemon answered. If the chat started, it shows in the chats of the task.",
    address: "The daemon did not answer through the address below. Start the daemon there if it is not running.",
    unsent: "The request did not start, so no chat started.",
  };
  const CASES = KINDS.map((kind) => ({ ...CAUSES[kind], line: LINES[kind] }));

  it("titles the failure with the step and the task", () => {
    expect(chatStartFailure("research", "SAGA-3").title).toBe("The research chat of SAGA-3 did not start");
  });

  it.each(CASES)("says whether a chat started for $label", ({ cause, line }) => {
    expect(chatStartFailure("research", "SAGA-3").line(new WriteError(cause))).toBe(line);
  });

  it.each(CASES)("keeps the line for $label with a picked agent", ({ cause, line }) => {
    expect(chatStartFailure("research", "SAGA-3", "codex").line(new WriteError(cause))).toBe(line);
  });

  describe("chat-agent-differs", () => {
    const DIFFERS = new ProtocolError(
      { kind: "daemon", code: "chat-agent-differs", message: "the chat of the step runs in claude" },
      409,
    );

    it("says that the chat runs in another agent, with the picked agent", () => {
      expect(chatStartFailure("research", "SAGA-3", "codex").line(new WriteError(DIFFERS))).toBe(
        "The research chat of SAGA-3 already runs in another agent, so no Codex chat started.",
      );
    });

    it("gives the line of a refusal with no picked agent", () => {
      expect(chatStartFailure("research", "SAGA-3").line(new WriteError(DIFFERS))).toBe(LINES.refused);
    });
  });
});

describe("projectChatStartFailure", () => {
  const LINES: Record<FailureKind, string> = {
    refused: "The daemon refused to start the chat. Its own words are below.",
    unanswered: "No daemon answered. If the chat started, it shows in the list of chats.",
    address: "The daemon did not answer through the address below. Start the daemon there if it is not running.",
    unsent: "The request did not start, so no chat started.",
  };
  const CASES = KINDS.map((kind) => ({ ...CAUSES[kind], line: LINES[kind] }));

  it("titles the failure with the project", () => {
    expect(projectChatStartFailure("SAGA").title).toBe("The new chat of SAGA did not start");
  });

  it.each(CASES)("says whether a chat started for $label", ({ cause, line }) => {
    expect(projectChatStartFailure("SAGA").line(new WriteError(cause))).toBe(line);
  });
});

describe("skillInstallFailure", () => {
  const NO_ANSWER = "Tasma did not get an answer from the daemon. The install can still run. "
    + "Select \"Install in Codex\" to see its result.";
  const LINES: Record<FailureKind, string> = {
    refused: "The daemon refused the request.",
    unanswered: NO_ANSWER,
    address: NO_ANSWER,
    unsent: "Tasma could not send the request to the daemon.",
  };
  const CASES = KINDS.map((kind) => ({ ...CAUSES[kind], line: LINES[kind] }));

  it("titles the failure", () => {
    expect(skillInstallFailure("Install in Codex").title).toBe("Cannot install the skill");
  });

  it.each(CASES)("says what happened to the request for $label, and names the button", ({ cause, line }) => {
    expect(skillInstallFailure("Install in Codex").line(new WriteError(cause))).toBe(line);
  });
});

describe("skillAgentFailure", () => {
  it("names the agent whose install failed and the agents that have the skill, under a key of its own", () => {
    expect(skillAgentFailure("codex", ["claude"])).toEqual({
      key: skillAgentFailureKey("codex"),
      form: "failure",
      title: "Cannot install the skill for Codex",
      line: "The skill is installed for Claude. Codex needs it to run workflow steps.",
      words: [],
    });
    expect(skillAgentFailureKey("codex")).not.toBe(skillAgentFailureKey("claude"));
  });
});

describe("defaultAgentFailure", () => {
  const LINES: Record<FailureKind, string> = {
    refused: "The daemon refused the change, so the default agent did not change. Its own words are below.",
    unanswered: "No daemon answered. If the daemon saved the change, the Agents tab shows it after the next check.",
    address: "The daemon did not answer through the address below. Start the daemon there if it is not running.",
    unsent: "The request did not start, so nothing changed.",
  };
  const CASES = KINDS.map((kind) => ({ ...CAUSES[kind], line: LINES[kind] }));

  it("names the agent in the title", () => {
    expect(defaultAgentFailure("codex").title).toBe("Cannot make Codex the default agent");
    expect(defaultAgentFailure("claude").title).toBe("Cannot make Claude the default agent");
  });

  it.each(CASES)("says what happened to the change for $label", ({ cause, line }) => {
    expect(defaultAgentFailure("codex").line(new WriteError(cause))).toBe(line);
  });

  it("has the words of a saved change whose check failed", () => {
    expect(DEFAULT_AGENT_UNCHECKED_WORDS).toBe("The default agent is saved, but Tasma cannot check it now.");
  });
});

describe("continueAfterLimitFailure", () => {
  const LINES: Record<FailureKind, string> = {
    refused: "The daemon refused the change, so the setting did not change. Its own words are below.",
    unanswered: "No daemon answered. If the daemon saved the change, the Agents tab shows it after the next read.",
    address: "The daemon did not answer through the address below. Start the daemon there if it is not running.",
    unsent: "The request did not start, so nothing changed.",
  };
  const CASES = KINDS.map((kind) => ({ ...CAUSES[kind], line: LINES[kind] }));

  it("names the value of the change in the title", () => {
    expect(continueAfterLimitFailure(true).title).toBe("Cannot turn on Auto-continue chats after a usage limit resets");
    expect(continueAfterLimitFailure(false).title).toBe("Cannot turn off Auto-continue chats after a usage limit resets");
  });

  it.each(CASES)("says what happened to the change for $label", ({ cause, line }) => {
    expect(continueAfterLimitFailure(true).line(new WriteError(cause))).toBe(line);
  });

  it("has the words of a saved change whose read failed", () => {
    expect(CONFIG_UNCHECKED_WORDS).toBe("The setting is saved, but Tasma cannot read it now.");
  });
});

describe("the failures of a schedule write", () => {
  const ADDRESS = "The daemon did not answer through the address below. Start the daemon there if it is not running.";
  const UNSENT = "The request did not start, so nothing changed.";
  const SWITCH_LINES: Record<FailureKind, string> = {
    refused: "The daemon refused the change, so nothing changed. Its own words are below.",
    unanswered: "No daemon answered. If the daemon saved the change, the list shows it after the next read.",
    address: ADDRESS,
    unsent: UNSENT,
  };
  const DELETE_LINES: Record<FailureKind, string> = {
    refused: "The daemon refused the delete, so nothing changed. Its own words are below.",
    unanswered: "No daemon answered. If the daemon deleted it, it leaves the list after the next read.",
    address: ADDRESS,
    unsent: UNSENT,
  };
  const CASES = KINDS.map((kind) => ({ ...CAUSES[kind], switched: SWITCH_LINES[kind], deleted: DELETE_LINES[kind] }));

  it("name the schedule and the change in the title", () => {
    expect(scheduleSwitchFailure("Water the plants", false).title).toBe("“Water the plants” was not turned off.");
    expect(scheduleSwitchFailure("Water the plants", true).title).toBe("“Water the plants” was not turned on.");
    expect(scheduleDeleteFailure("Water the plants").title).toBe("“Water the plants” was not deleted.");
  });

  it.each(CASES)("say what happened for $label", ({ cause, switched, deleted }) => {
    expect(scheduleSwitchFailure("Water the plants", true).line(new WriteError(cause))).toBe(switched);
    expect(scheduleDeleteFailure("Water the plants").line(new WriteError(cause))).toBe(deleted);
  });
});

describe("the failures that the schedule dialog shows", () => {
  const UNSENT = "The request did not start, so nothing changed.";
  const CREATED = "No daemon answered. If the daemon saved it, it is in the list. Look there before you create it again.";
  const EDITED = "No daemon answered. If the daemon saved the changes, the list shows them after the next read.";

  it.each([
    { ...CAUSES.unanswered, created: CREATED, edited: EDITED },
    { ...CAUSES.address, created: CREATED, edited: EDITED },
    { ...CAUSES.unsent, created: UNSENT, edited: UNSENT },
  ])("have a line and no words for $label", ({ cause, created, edited }) => {
    const error = new WriteError(cause);

    expect(scheduleCreateFailure(error)).toEqual({ title: "The scheduled task was not created", line: created });
    expect(scheduleEditFailure(error)).toEqual({ title: "The changes were not saved", line: edited });
  });

  it("have the words of the daemon and no line for a refusal", () => {
    const error = new WriteError(CAUSES.refused.cause);
    const words = "store/status-unknown · status \"Gone\" is not configured";

    expect(scheduleCreateFailure(error)).toEqual({ title: "The scheduled task was not created", words });
    expect(scheduleEditFailure(error)).toEqual({ title: "The changes were not saved", words });
  });
});

describe.each([
  { name: "projectAddFailure", failure: projectAddFailure, title: "Tasma cannot add the project.", added: "the project" },
  { name: "workflowAddFailure", failure: workflowAddFailure, title: "Tasma cannot add the workflow.", added: "the workflow" },
])("$name", ({ failure, title, added }) => {
  it("gives the words of the daemon and the path of a refusal", () => {
    const cause = new ProtocolError({
      kind: "store",
      code: "path-taken",
      message: "this path is not free",
      path: "/Users/sample/tasma-workflows/dev",
    }, 409);

    expect(failure(new WriteError(cause))).toEqual({
      title,
      line: "store/path-taken · this path is not free",
      box: { text: "/Users/sample/tasma-workflows/dev", noun: "path" },
    });
  });

  it("gives no box for a refusal with no path", () => {
    expect(failure(new WriteError(CAUSES.refused.cause))).toEqual({
      title,
      line: "store/status-unknown · status \"Gone\" is not configured",
    });
  });

  it("says that the write can have succeeded when no daemon answered", () => {
    expect(failure(new WriteError(CAUSES.unanswered.cause))).toEqual({
      title,
      line: `The daemon did not answer. If ${added} was added, this step changes to Done.`,
    });
  });

  it("gives the address and the HTTP words in the box for an answer that is not the daemon's", () => {
    expect(failure(new WriteError(CAUSES.address.cause))).toEqual({
      title,
      line: "The daemon did not answer through the address below. Start the daemon there if it is not running.",
      box: { text: expect.stringContaining("HTTP 502 · answered with no envelope") as unknown, noun: "address" },
    });
  });

  it("says that nothing changed for a request that did not start", () => {
    expect(failure(new WriteError(CAUSES.unsent.cause))).toEqual({
      title,
      line: "The request did not start, so nothing changed.",
    });
  });
});

describe("FOLDER_DIALOG_FAILURE", () => {
  it("gives the texts of a folder dialog that did not open", () => {
    expect(FOLDER_DIALOG_FAILURE).toEqual({
      title: "Tasma cannot open the folder dialog.",
      line: "Select \"Choose folder\" to try again. If the dialog does not open, restart Tasma.",
    });
  });
});

describe("the notices of the link menu", () => {
  it.each([
    { what: "link", value: "https://example.com/a", title: "Tasma cannot copy the link." },
    { what: "path", value: "/work/saga/a.md", title: "Tasma cannot copy the path." },
  ] as const)("asks to try a copy of a $what again, and shows the $what", ({ what, value, title }) => {
    expect(copyFailure(what, value)).toEqual({
      key: COPY_FAILURE_KEY,
      form: "failure",
      title,
      line: "Try again.",
      words: [value],
    });
  });

  it("tells how to copy selected text that did not copy, and shows no words", () => {
    expect(copyFailure("text", "the selected words")).toEqual({
      key: COPY_FAILURE_KEY,
      form: "failure",
      title: "Tasma cannot copy the text.",
      line: "Press Command-C to copy the selected text.",
      words: [],
    });
  });

  it("says that a file to show in Finder does not exist on 404", () => {
    expect(fileRevealFailure("/work/saga/a.md", 404)).toEqual({
      key: FILE_REVEAL_FAILURE_KEY,
      form: "failure",
      title: "Tasma cannot show the file in Finder.",
      line: "The file does not exist.",
      words: ["/work/saga/a.md"],
    });
  });

  it.each([500, null])("asks to try a show in Finder again on %s", (status) => {
    expect(fileRevealFailure("/work/saga/a.md", status).line).toBe(
      "Try again. If the file does not show, restart Tasma.",
    );
  });

  it("names the browser that did not open the link, and shows the URL", () => {
    expect(browserOpenFailure("Firefox", "https://example.com/a")).toEqual({
      key: BROWSER_OPEN_FAILURE_KEY,
      form: "failure",
      title: "Tasma cannot open the link in Firefox.",
      line: "Try again. If the link does not open, restart Tasma.",
      words: ["https://example.com/a"],
    });
  });
});

describe("chatRestartFailure", () => {
  const LINES: Record<FailureKind, string> = {
    refused: "The daemon refused the restart. Its own words are below.",
    unanswered: "No daemon answered. If the restart ran, the new chat shows in the chats of the task.",
    address: "The daemon did not answer through the address below. Start the daemon there if it is not running.",
    unsent: "The request did not start, so nothing changed.",
  };
  const CASES = KINDS.map((kind) => ({ ...CAUSES[kind], line: LINES[kind] }));

  it("titles the failure with the step and the task", () => {
    expect(chatRestartFailure("research", "SAGA-3", 2).title).toBe("The research chat of SAGA-3 did not restart");
  });

  it.each(CASES)("says whether the restart ran for $label", ({ cause, line }) => {
    expect(chatRestartFailure("research", "SAGA-3", 2).line(new WriteError(cause))).toBe(line);
  });

  it("says that the old chat stopped and no new chat started when the task moved to another step", () => {
    const moved = new ProtocolError({ kind: "daemon", code: "chat-not-current", message: "SAGA-3 moved" }, 409);

    expect(chatRestartFailure("research", "SAGA-3", 2).line(new WriteError(moved))).toBe(
      "The task moved to another step while the agent of chat 2 stopped. Chat 2 stopped, and no new chat started.",
    );
  });

  it("gives the texts of a restart that was not sent", () => {
    expect(chatRestartSkippedNotice("SAGA-3", 2)).toEqual({
      title: "Nothing restarted",
      line: "Chat 2 of SAGA-3 is no longer the chat of its step.",
    });
  });

  it("tells to write to the new chat after a message to the chat that a restart replaces", () => {
    expect(chatRestartingLine({ tag: "SAGA", task: "SAGA-3", chat: 2 }))
      .toBe("Chat 2 stops for a restart. Write to the new chat when it opens.");
  });
});

describe("the texts of a mark as not active", () => {
  const PLACE = { tag: "ALPHA", task: "ALPHA-12", chat: 3 };
  const PROJECT_PLACE = { tag: "ALPHA", task: undefined, chat: 3 };
  const LINES: Record<FailureKind, string> = {
    refused: "The daemon refused it, so the chat stays in Active. Its own words are below.",
    unanswered: "No daemon answered. If the daemon marked the chat, it moves to Other chats.",
    address: "The daemon did not answer through the address below. Start the daemon there if it is not running.",
    unsent: "The request did not start, so nothing changed.",
  };
  const CASES = KINDS.map((kind) => ({ ...CAUSES[kind], line: LINES[kind] }));
  const turnRunning = new ProtocolError({ kind: "daemon", code: "turn-running", message: "a turn runs" }, 409);

  it("titles the failure with the chat", () => {
    expect(chatFailure(PLACE, "inactive").title).toBe("Chat 3 of ALPHA-12 did not move to Other chats.");
    expect(chatFailure(PROJECT_PLACE, "inactive").title).toBe("Chat 3 of ALPHA did not move to Other chats.");
  });

  it.each(CASES)("says where the chat is for $label", ({ cause, line }) => {
    expect(chatFailure(PLACE, "inactive").line(new WriteError(cause))).toBe(line);
  });

  it("says that the agent works or waits for a refusal with turn-running", () => {
    const line = "The agent of chat 3 works or waits for an answer, so the chat stays in Active. "
      + "Mark it again when the agent stops.";

    expect(chatFailure(PLACE, "inactive").line(new WriteError(turnRunning))).toBe(line);
    expect(chatFailure(PROJECT_PLACE, "inactive").line(new WriteError(turnRunning))).toBe(line);
  });

  it("announces the start and the end of the mark", () => {
    expect(chatMarkingWords(PLACE)).toBe("Marking chat 3 of ALPHA-12 as not active");
    expect(chatInactiveWords(PLACE)).toBe("Chat 3 of ALPHA-12 is in Other chats.");
    expect(chatMarkingWords(PROJECT_PLACE)).toBe("Marking chat 3 of ALPHA as not active");
    expect(chatInactiveWords(PROJECT_PLACE)).toBe("Chat 3 of ALPHA is in Other chats.");
  });
});

describe("stepMoveFailure", () => {
  it("names the step of a move that failed", () => {
    expect(stepMoveFailure("SAGA-3", { kind: "move", step: "review" }).title).toBe("SAGA-3 was not moved to review");
  });

  it("says the task was not completed for a complete that failed", () => {
    expect(stepMoveFailure("SAGA-3", { kind: "complete", status: "Done" }).title).toBe("SAGA-3 was not completed");
  });

  it.each(KINDS)("gives the line of a page write for %s", (kind) => {
    const error = new TaskWriteError(CAUSES[kind].cause, 0);

    expect(stepMoveFailure("SAGA-3", { kind: "move", step: "review" }).line(error)).toBe(pageFailureLine(error));
  });
});

describe("stepMoveSkippedNotice", () => {
  it("tells to try again when the agent stops", () => {
    expect(stepMoveSkippedNotice("SAGA-3", 2, "busy")).toEqual({
      title: "Nothing moved",
      line: "The agent in chat 2 is working now. Try again when it stops.",
    });
  });

  it("tells to open the Chat menu again when the task or the chat changed", () => {
    expect(stepMoveSkippedNotice("SAGA-3", 2, "changed")).toEqual({
      title: "Nothing moved",
      line: "SAGA-3 or chat 2 changed. Open the Chat menu again to see the current item.",
    });
  });
});

describe("chatRenameFailureLine", () => {
  const LINES: Record<FailureKind, string> = {
    refused: "The daemon refused it, so the name did not change. Its own words are below.",
    unanswered: "No daemon answered. If the daemon renamed the chat, the list shows the new name.",
    address: "The daemon did not answer through the address below. Start the daemon there if it is not running.",
    unsent: "The request did not start, so the name did not change.",
  };

  it.each(KINDS.map((kind) => ({ ...CAUSES[kind], line: LINES[kind] })))("says what the name is for $label", ({ cause, line }) => {
    expect(chatRenameFailureLine(new WriteError(cause))).toBe(line);
  });
});
