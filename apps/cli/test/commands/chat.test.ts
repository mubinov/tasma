import { describe, expect, it, vi } from "vitest";
// Relative: this package declares no exports, so its own name does not resolve.
import { chat } from "../../src/commands/chat.js";
import { createDaemonClient } from "../../src/daemon/transport.js";
import type * as Transport from "../../src/daemon/transport.js";
import { at, capture, CWD, HEALTH, HINT, ok, runCommand } from "../helpers.js";
import type { Ran } from "../helpers.js";

vi.mock("../../src/daemon/transport.js", async (importOriginal) => {
  const actual = await importOriginal<typeof Transport>();

  return { ...actual, createDaemonClient: vi.fn(actual.createDaemonClient) };
});

const START = "POST /projects/SAGA/tasks/SAGA-1/chats";

const EVENTS = "GET /projects/SAGA/tasks/SAGA-1/chats/3/events?after=0";

const START_ARGS = ["start", "SAGA-1"];

/** Runs a verb of this noun against a server answering the table, and reports what it wrote. */
function runChat(args: string[], table: Record<string, unknown> = {}): Promise<Ran> {
  return runCommand(chat, args, table);
}

/** Chat 3 of SAGA-1 in the given state, as the route answers it. */
function chatIn(state: string, fields: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    task: "SAGA-1",
    chat: 3,
    step: "plan:review",
    agent: "claude",
    folder: "/srv/repo",
    created: "2026-01-02T03:04:05.000Z",
    seq: 1,
    stateSeq: 1,
    state,
    ...fields,
  };
}

/** A start answer: the chat, and whether the call started it. */
function startAnswer(state: string, started: boolean, fields: Record<string, unknown> = {}): unknown {
  return ok({ chat: chatIn(state, fields), started });
}

/** One entry of a chat log. */
function entry(seq: number, event: unknown): unknown {
  return { seq, at: "2026-01-02T03:04:05.000Z", event };
}

/** A log read that answers the given entries. */
function logOf(...entries: unknown[]): unknown {
  return ok({ cursor: entries.length, entries });
}

/** Asserts that an invocation was refused from argv alone, with the line it names and no call made. */
async function refuses(args: string[], line: string): Promise<void> {
  const { code, out, err, seen } = await runChat(args);

  expect(code, args.join(" ")).toBe(2);
  expect(out, args.join(" ")).toBe("");
  expect(err, args.join(" ")).toBe(`tasma: ${line}\n${HINT}`);
  expect(seen, args.join(" ")).toEqual([]);
}

describe("chat start", () => {
  it("prints the number of a chat it started, and sends the start once", async () => {
    const { code, out, err, seen, bodies } = await runChat(START_ARGS, { [START]: startAnswer("working", true) });

    expect(code).toBe(0);
    expect(out).toBe("3\n");
    expect(err).toBe("tasma: started chat 3 of SAGA-1 for step plan:review\n");
    expect(seen).toEqual([HEALTH, START]);
    expect(bodies[1]).toEqual({ client: "cli" });
  });

  it("sends a restart once with --restart, and prints the chat it started", async () => {
    const { code, out, err, seen, bodies } = await runChat([...START_ARGS, "--restart"], {
      [START]: startAnswer("working", true),
    });

    expect(code).toBe(0);
    expect(out).toBe("3\n");
    expect(err).toBe("tasma: started chat 3 of SAGA-1 for step plan:review\n");
    expect(seen).toEqual([HEALTH, START]);
    expect(bodies[1]).toEqual({ client: "cli", restart: true });
  });

  it.each([
    [["--agent", "codex"], { client: "cli", agent: "codex" }],
    [["--restart", "--agent", "claude"], { client: "cli", restart: true, agent: "claude" }],
    [["--agent", "other"], { client: "cli", agent: "other" }],
  ])("sends the agent of %j as given", async (flags, body) => {
    const { code, seen, bodies } = await runChat([...START_ARGS, ...flags], { [START]: startAnswer("working", true) });

    expect(code).toBe(0);
    expect(seen).toEqual([HEALTH, START]);
    expect(bodies[1]).toStrictEqual(body);
  });

  it("sends no agent without --agent", async () => {
    const { bodies } = await runChat(START_ARGS, { [START]: startAnswer("working", true) });

    expect(bodies[1]).toStrictEqual({ client: "cli" });
  });

  it("reports chat-agent-differs with a line that names --restart, at exit 1, and reads no log", async () => {
    const { code, out, err, seen } = await runChat([...START_ARGS, "--agent", "codex"], {
      [START]: {
        ok: false,
        error: {
          kind: "daemon",
          code: "chat-agent-differs",
          message: "chat 3 of SAGA-1 continues in claude, so no codex chat started. Restart the step to start a chat in codex",
        },
      },
    });

    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toBe(
      "tasma: daemon/chat-agent-differs: chat 3 of SAGA-1 continues in claude, so no codex chat started."
      + " Restart the step to start a chat in codex\n"
      + "tasma: to start a codex chat for the step, run tasma chat start SAGA-1 --restart --agent codex\n",
    );
    expect(seen).toEqual([HEALTH, START]);
  });

  it("escapes the agent in the line that names --restart", async () => {
    const { err } = await runChat([...START_ARGS, "--agent", "co\u001bdex"], {
      [START]: { ok: false, error: { kind: "daemon", code: "chat-agent-differs", message: "differs" } },
    });

    expect(err).toBe(
      "tasma: daemon/chat-agent-differs: differs\n"
      + "tasma: to start a co\\u001bdex chat for the step, run tasma chat start SAGA-1 --restart --agent co\\u001bdex\n",
    );
  });

  it("reports a refusal of the agent with the refusal line alone, at exit 1", async () => {
    const { code, out, err, seen } = await runChat([...START_ARGS, "--agent", "other"], {
      [START]: {
        ok: false,
        error: { kind: "daemon", code: "malformed-request", message: "\"agent\" takes the name of an agent that Tasma knows" },
      },
    });

    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toBe("tasma: daemon/malformed-request: \"agent\" takes the name of an agent that Tasma knows\n");
    expect(seen).toEqual([HEALTH, START]);
  });

  it("reports a refusal of a restart at exit 1, and reads no log", async () => {
    const { code, out, err, seen } = await runChat([...START_ARGS, "--restart"], {
      [START]: {
        ok: false,
        error: { kind: "daemon", code: "chat-not-current", message: "SAGA-1 moved to the step \"plan:draft\"" },
      },
    });

    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toBe("tasma: daemon/chat-not-current: SAGA-1 moved to the step \"plan:draft\"\n");
    expect(seen).toEqual([HEALTH, START]);
  });

  it("gives its requests a budget of 30 seconds", async () => {
    vi.mocked(createDaemonClient).mockClear();

    await runChat(START_ARGS, {
      [START]: startAnswer("failed", true),
      [EVENTS]: logOf(entry(1, { kind: "failed", reason: "claude was not found" })),
    });

    expect(vi.mocked(createDaemonClient).mock.calls.map((call) => call[2])).toEqual([30_000]);
  });

  it("prints the number of a chat that was already open, and says so", async () => {
    const { code, out, err, seen } = await runChat(START_ARGS, { [START]: startAnswer("needs-you", false) });

    expect(code).toBe(0);
    expect(out).toBe("3\n");
    expect(err).toBe("tasma: chat 3 of SAGA-1 is already open for step plan:review\n");
    expect(seen).toEqual([HEALTH, START]);
  });

  it("escapes the step name it prints", async () => {
    const { err } = await runChat(START_ARGS, {
      [START]: startAnswer("working", true, { step: "plan\u001b[2J" }),
    });

    expect(err).toBe("tasma: started chat 3 of SAGA-1 for step plan\\u001b[2J\n");
  });

  it("writes the notes of the answer after the line about the chat", async () => {
    const { out, err } = await runChat(START_ARGS, {
      [START]: ok({ chat: chatIn("working"), started: true }, [{ code: "index-rebuilt", message: "the index was rebuilt" }]),
    });

    expect(out).toBe("3\n");
    expect(err).toBe(
      "tasma: started chat 3 of SAGA-1 for step plan:review\ntasma: note: index-rebuilt: the index was rebuilt\n",
    );
  });

  it("refuses an answer that is not a chat start, at exit 3, and reads no log", async () => {
    const answers = [
      null,
      "3",
      { chat: 3, started: true },
      { chat: chatIn("working"), started: "yes" },
      { chat: chatIn("working", { chat: "3" }), started: true },
      { chat: chatIn("working", { step: 7 }), started: true },
      { chat: chatIn("working", { state: undefined }), started: true },
    ];

    for (const answer of answers) {
      const { code, out, err, seen } = await runChat(START_ARGS, { [START]: ok(answer) });

      expect(code, JSON.stringify(answer)).toBe(3);
      expect(out).toBe("");
      expect(err).toMatch(/^tasma: http:\/\/127\.0\.0\.1:\d+ answered, but not with a chat start\n$/);
      expect(seen).toEqual([HEALTH, START]);
    }
  });

  it("reports a chat that failed at its start with the reason of its last failure, at exit 1", async () => {
    const { code, out, err, seen } = await runChat(START_ARGS, {
      [START]: startAnswer("failed", true),
      [EVENTS]: logOf(
        entry(1, { kind: "failed", reason: "an earlier failure" }),
        entry(2, { kind: "resumed" }),
        entry(3, { kind: "failed", reason: "claude was not found" }),
        entry(4, { kind: "interrupted" }),
      ),
    });

    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toBe("tasma: chat 3 of SAGA-1 failed at its start: claude was not found\n");
    expect(seen).toEqual([HEALTH, START, EVENTS]);
  });

  it("escapes a line break in the reason", async () => {
    const { err } = await runChat(START_ARGS, {
      [START]: startAnswer("failed", true),
      [EVENTS]: logOf(entry(1, { kind: "failed", reason: "line one\nline two" })),
    });

    expect(err).toBe("tasma: chat 3 of SAGA-1 failed at its start: line one\\u000aline two\n");
  });

  describe("with a fallback in the answer", () => {
    const FALLBACK = { wanted: "codex", reason: "Codex is not installed" };

    const NOTE = "tasma: chat 3 of SAGA-1 runs in claude, not in codex that its step names: Codex is not installed\n";

    /** A start answer of a chat that it started, with `fallback`, and the fields of the chat. */
    function fellBack(state: string, fallback: unknown, fields: Record<string, unknown> = {}): unknown {
      return ok({ chat: chatIn(state, fields), started: true, fallback });
    }

    it("writes the note before the line of the chat it started", async () => {
      const { code, out, err } = await runChat(START_ARGS, { [START]: fellBack("working", FALLBACK) });

      expect(code).toBe(0);
      expect(out).toBe("3\n");
      expect(err).toBe(`${NOTE}tasma: started chat 3 of SAGA-1 for step plan:review\n`);
    });

    it("writes the note before the line of a chat that failed at its start, at exit 1", async () => {
      const { code, out, err } = await runChat(START_ARGS, {
        [START]: fellBack("failed", FALLBACK),
        [EVENTS]: logOf(entry(1, { kind: "failed", reason: "Log in first" })),
      });

      expect(code).toBe(1);
      expect(out).toBe("");
      expect(err).toBe(`${NOTE}tasma: chat 3 of SAGA-1 failed at its start: Log in first\n`);
    });

    it.each<[string, unknown, Record<string, unknown>]>([
      ["a fallback that is not an object", "codex", {}],
      ["a fallback with no reason", { wanted: "codex" }, {}],
      ["a wanted that is not a string", { wanted: 7, reason: "Codex is not installed" }, {}],
      ["a reason that is not a string", { wanted: "codex", reason: null }, {}],
      ["an agent of the chat that is not a string", FALLBACK, { agent: 7 }],
    ])("writes no note for %s, and the line of the chat as before", async (_case, fallback, fields) => {
      const { code, err } = await runChat(START_ARGS, { [START]: fellBack("working", fallback, fields) });

      expect(code).toBe(0);
      expect(err).toBe("tasma: started chat 3 of SAGA-1 for step plan:review\n");
    });

    it("escapes the agents and the reason of the note", async () => {
      const { err } = await runChat(START_ARGS, {
        [START]: fellBack("working", { wanted: "co\u001bdex", reason: "line one\nline two" }, { agent: "cla\u0007ude" }),
      });

      expect(err).toBe(
        "tasma: chat 3 of SAGA-1 runs in cla\\u0007ude, not in co\\u001bdex that its step names: line one\\u000aline two\n"
        + "tasma: started chat 3 of SAGA-1 for step plan:review\n",
      );
    });
  });

  it("reports a failed chat with no reason where the log gives none, at exit 1", async () => {
    const logs: [string, unknown][] = [
      ["a refusal of the read", { ok: false, error: { kind: "store", code: "chat-not-found", message: "no chat 3" } }],
      ["a reply that is not an envelope", "not an envelope"],
      ["a reply with no entries", ok({ reset: true, cursor: 0 })],
      ["entries that are not an array", ok({ cursor: 1, entries: "failed" })],
      ["no failed event", logOf(entry(1, { kind: "user", text: "Go", client: "daemon" }))],
      ["a reason that is not a string", logOf(entry(1, { kind: "failed", reason: 7 }))],
      ["entries that are not objects", logOf(null, "failed", entry(2, null))],
    ];

    for (const [description, log] of logs) {
      const { code, out, err, seen } = await runChat(START_ARGS, { [START]: startAnswer("failed", true), [EVENTS]: log });

      expect(code, description).toBe(1);
      expect(out, description).toBe("");
      expect(err, description).toBe("tasma: chat 3 of SAGA-1 failed at its start\n");
      expect(seen, description).toEqual([HEALTH, START, EVENTS]);
    }
  });

  it("reports a refusal of the start at exit 1, and reads no log", async () => {
    const { code, out, err, seen } = await runChat(START_ARGS, {
      [START]: {
        ok: false,
        error: { kind: "daemon", code: "task-has-no-workflow", message: "SAGA-1 has no workflow" },
      },
    });

    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toBe("tasma: daemon/task-has-no-workflow: SAGA-1 has no workflow\n");
    expect(seen).toEqual([HEALTH, START]);
  });

  it("refuses every fault visible from argv alone, before it reaches a daemon", async () => {
    await refuses(["start"], "chat start needs a task id");
    await refuses(["start", "a/b"], "not a task id: a/b");
    await refuses(["start", "SAGA-1", "SAGA-2"], "chat start takes one argument: SAGA-2");
    await refuses(["start", "SAGA-1", "--restart=yes"], "Option '--restart' does not take an argument");
    await refuses(["start", "SAGA-1", "--agent"], "Option '--agent <value>' argument missing");
  });
});

describe("the chat noun", () => {
  it("lists its verb for a bare noun", async () => {
    const { io, out } = capture();

    expect(await chat.run([], io, at("http://127.0.0.1:8278"), CWD)).toBe(0);
    expect(out.join("")).toContain("  start");
  });

  it("prints the usage block of start, reaching no daemon", async () => {
    for (const flag of ["--help", "-h"]) {
      const { code, out, err, seen } = await runChat(["start", flag]);

      expect(code, flag).toBe(0);
      expect(out).toBe(
        "Usage: tasma chat start <task-id> [options]\n\n"
        + "      --restart        Stop the chat of the current step and start a new chat\n"
        + "      --agent <agent>  The agent of the new chat: claude or codex\n"
        + "  -h, --help           Print this help\n",
      );
      expect(err).toBe("");
      expect(seen).toEqual([]);
    }
  });
});
