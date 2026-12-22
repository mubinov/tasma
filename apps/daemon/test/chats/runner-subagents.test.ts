import { describe, expect, it } from "vitest";
import type { SessionUpdate } from "@agentclientprotocol/sdk";
import type { AcpObject, ChatEvent, ChatSubagent } from "@tasma/protocol";
import type { AgentAdapter, BackgroundState } from "../../src/agents/adapter.js";
import { holdReason, subagentsReason } from "../../src/chats/idle.js";
import type { LiveChat } from "../../src/chats/registry.js";
import { logOf, requestsOf, until } from "../helpers.js";
import { modeOption, SESSION, text } from "../agents/fake-agent.js";
import {
  CANCEL,
  chatState,
  COMMAND_END,
  endedByRunner,
  fakeAdapter,
  filtered,
  gate,
  JOB,
  MARKER,
  NEXT,
  PLAN,
  START,
  world,
} from "./runner-world.js";
import type { World, WorldOptions } from "./runner-world.js";

const CHILD = "child-1";

const OTHER = "child-2";

const OWN_TURN: ChatEvent = { kind: "background", job: false, ownTurn: true };

const OWN_TURN_END: ChatEvent = { kind: "background", job: false, ownTurn: false };

const NO_SUBAGENTS: ChatEvent = { kind: "subagents", subagents: [] };

const STOPPED: ChatEvent = { ...NO_SUBAGENTS, stopReason: "cancelled" };

/** A wait for the own turn that no test reaches the end of. */
const LONG_WAIT = { subagentWaitMs: 60_000 };

const SHORT_WAIT = { subagentWaitMs: 60 };

function running(sessionId = CHILD, title = "Read the parser"): SessionUpdate {
  return { sessionUpdate: "subagent_update", sessionId, title, description: "Explore", state: { state: "running" } };
}

function idle(sessionId = CHILD): SessionUpdate {
  return { sessionUpdate: "subagent_update", sessionId, state: { state: "idle" } };
}

function listed(id = CHILD, name = "Read the parser"): ChatSubagent {
  return { id, name, role: "Explore", startedAt: expect.any(String) as string };
}

function list(...subagents: ChatSubagent[]): ChatEvent {
  return { kind: "subagents", subagents };
}

type Control = {
  state: BackgroundState;
  /** What each check waits for. */
  hold: Promise<void>;
  checks: number;
  notes: AcpObject[];
  limited: AcpObject[];
};

/** An adapter of an agent that acts as Claude does, or with `codex` as Codex does. */
function subagentAdapter(codex: boolean): { adapter: AgentAdapter; control: Control } {
  const control: Control = {
    state: { running: [], jobsEnded: 0 },
    hold: Promise.resolve(),
    checks: 0,
    notes: [],
    limited: [],
  };
  const adapter: AgentAdapter = {
    ...fakeAdapter().adapter,
    ...(codex ? {} : { subagentRoles: true, continuesAfterSubagents: true }),
    limits: () => ({
      update(update) {
        control.limited.push(update);
        return undefined;
      },
      failure: () => undefined,
    }),
    backgroundCommands: () => ({
      note: (update) => control.notes.push(update),
      async running() {
        control.checks += 1;
        await control.hold;
        return control.state;
      },
      ...(codex
        ? { commandEnded: (update: AcpObject) => update.toolCallId === COMMAND_END.toolCallId }
        : { ownTurnEnded: (update: AcpObject) => update.sessionUpdate === "usage_update" }),
    }),
  };
  return { adapter, control };
}

type Setup = World & { live: LiveChat; control: Control };

/** A chat whose first prompt runs until `finish`. A cancel of the main session ends it with `cancelled`. */
async function inTurn(
  options: WorldOptions & { codex?: boolean } = {},
): Promise<Setup & { finish: () => Promise<ChatEvent[]> }> {
  const { codex = false, script, ...rest } = options;
  const { adapter, control } = subagentAdapter(codex);
  const turns: ((stopReason: "end_turn" | "cancelled") => void)[] = [];
  const setup = await world({
    adapter,
    ...LONG_WAIT,
    ...rest,
    script: {
      prompt: () => new Promise((resolve) => turns.push((stopReason) => resolve({ stopReason }))),
      cancel: ({ sessionId }) => void (sessionId === SESSION && turns.shift()?.("cancelled")),
      ...script,
    },
  });
  const live = await setup.runner.start(START);
  await until(() => setup.processes[0]?.prompts.length === 1, "the turn ran");
  return {
    ...setup,
    live,
    control,
    async finish() {
      turns.shift()?.("end_turn");
      return endsWith(live, "turn-end");
    },
  };
}

type InTurn = Awaited<ReturnType<typeof inTurn>>;

let plans = 0;

/** Sends the updates and then a plan of the main session, and gives the log without the plan once it holds the plan. */
async function sends(setup: Setup, ...updates: [SessionUpdate, string?][]): Promise<ChatEvent[]> {
  const fake = setup.processes[0]!;
  for (const [update, sessionId] of updates) await fake.update(update, sessionId);
  plans += 1;
  const plan = plans;
  await fake.update({ ...PLAN, _meta: { plan } });
  return eventually(
    setup.live,
    (log) => log.some((event) => event.kind === "update" && (event.update._meta as { plan?: number } | undefined)?.plan === plan),
    "the log has the plan",
  );
}

function withoutPlans(log: ChatEvent[]): ChatEvent[] {
  return log.filter((event) => event.kind !== "update" || event.update.sessionUpdate !== "plan");
}

function subagentEvents(log: ChatEvent[]): ChatEvent[] {
  return log.filter((event) => event.kind === "subagents");
}

/** Reads the log until it holds, and gives it without the plans of `sends`. */
async function eventually(live: LiveChat, holds: (log: ChatEvent[]) => boolean, what: string): Promise<ChatEvent[]> {
  const deadline = Date.now() + 5000;
  let log = await logOf(live);
  while (!holds(log)) {
    if (Date.now() > deadline) throw new Error(`${what} did not happen in time`);
    await sleep(5);
    log = await logOf(live);
  }
  return withoutPlans(log);
}

function endsWith(live: LiveChat, kind: ChatEvent["kind"]): Promise<ChatEvent[]> {
  return eventually(live, (log) => log.at(-1)?.kind === kind, `the log ends with ${kind}`);
}

/** A chat whose first turn ended while one subagent still works. */
async function waiting(options: Parameters<typeof inTurn>[0] = {}): Promise<InTurn & { log: ChatEvent[] }> {
  const setup = await inTurn(options);
  await sends(setup, [running()]);
  return { ...setup, log: await setup.finish() };
}

/** Ends the prompt with `endPrompt`, and holds the check after it until `end`, which gives the log at the turn end. */
async function heldCheck(setup: InTurn, endPrompt: () => unknown): Promise<{ end: () => Promise<ChatEvent[]> }> {
  const { opened, open } = gate();
  setup.control.hold = opened;
  const { checks } = setup.control;
  await endPrompt();
  await until(() => setup.control.checks > checks, "the check started");
  return {
    end() {
      open();
      return endsWith(setup.live, "turn-end");
    },
  };
}

function needsYou(setup: World): number {
  return setup.feed.filter((event) => event.kind === "chat" && event.state === "needs-you").length;
}

function cancelled(setup: World): string[] {
  return setup.processes[0]!.cancels.map(({ sessionId }) => sessionId);
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

describe("the list of the subagents in the log", () => {
  it("writes the full list at each change, and no subagent update", async () => {
    const setup = await inTurn();

    const log = await sends(
      setup,
      [running()],
      [running(OTHER, "Read the printer"), CHILD],
      [{ sessionUpdate: "subagent_update", sessionId: CHILD, state: { state: "requires_action" } }],
      [idle()],
      [idle(OTHER)],
    );

    expect(log.slice(1)).toEqual([
      list(listed()),
      list(listed(), listed(OTHER, "Read the printer")),
      list(listed(OTHER, "Read the printer")),
      NO_SUBAGENTS,
    ]);
  });

  it("gives no role with an agent whose descriptions can be prompts", async () => {
    const setup = await inTurn({ codex: true });

    const log = await sends(setup, [running()]);

    expect(subagentEvents(log)).toEqual([list({ id: CHILD, name: "Read the parser", startedAt: expect.any(String) as string })]);
  });

  it("keeps the chat working after the turn while a subagent works", async () => {
    const setup = await waiting();

    expect(setup.log.slice(-2)).toEqual([list(listed()), { kind: "turn-end", stopReason: "end_turn" }]);
    expect(setup.live.chat.state).toBe("working");
    expect(needsYou(setup)).toBe(0);
  });
});

describe("the updates of a subagent", () => {
  it("go to no log, option list, command list, limit watch and own turn", async () => {
    const setup = await waiting({ script: { configOptions: [modeOption()] } });
    const { length } = setup.control.limited;

    const log = await sends(
      setup,
      [text("The parser reads"), CHILD],
      [{ sessionUpdate: "tool_call", toolCallId: "call-2", title: "Read a file" }, CHILD],
      [{ sessionUpdate: "current_mode_update", currentModeId: "acceptEdits" }, CHILD],
      [{ sessionUpdate: "available_commands_update", availableCommands: [{ name: "child", description: "" }] }, CHILD],
      [MARKER, CHILD],
    );

    expect(log).toEqual(setup.log);
    expect(setup.runner.running(setup.live)?.options).toEqual([modeOption("auto")]);
    expect(setup.control.limited.slice(length).map(({ sessionUpdate }) => sessionUpdate)).toEqual(["plan"]);
  });

  it("go to the background commands, so the end of a job of a subagent ends the wait of the chat", async () => {
    const setup = await inTurn({ codex: true });
    await sends(setup, [running()]);
    setup.control.state = { running: [JOB], jobsEnded: 0 };
    await setup.finish();
    setup.control.state = { running: [], jobsEnded: 1 };

    await setup.processes[0]!.update(COMMAND_END, CHILD);
    const log = await endsWith(setup.live, "background");

    expect(log.at(-1)).toEqual({ kind: "background", job: false, ownTurn: false });
    expect(setup.control.notes).toContainEqual(COMMAND_END);
    expect(log).not.toContainEqual(filtered(COMMAND_END));
  });

  it("drops the messages between the sessions, also those of the main session", async () => {
    const setup = await inTurn();
    const content = { type: "text", text: "Read the whole parser" } as const;
    const before = await sends(setup, [running()]);

    const log = await sends(
      setup,
      [{ sessionUpdate: "session_message", messageId: "m1", content: [content] } as unknown as SessionUpdate],
      [{ sessionUpdate: "session_message_chunk", messageId: "m1", content } as unknown as SessionUpdate, CHILD],
    );

    expect(log).toEqual(before);
  });

  it("are in the log for a tool call from its permission request on", async () => {
    const setup = await inTurn();
    const call = { sessionUpdate: "tool_call", toolCallId: "call-3", title: "Run the build" } as const;
    const end = { sessionUpdate: "tool_call_update", toolCallId: "call-3", status: "completed" } as const;
    await sends(setup, [running()], [call, CHILD]);

    void setup.processes[0]!.permission({ sessionId: CHILD, toolCall: { toolCallId: "call-3", title: "Run the build" } });
    const log = await sends(setup, [end, CHILD], [{ ...end, toolCallId: "call-4" }, CHILD]);

    expect(log.slice(2)).toEqual([expect.objectContaining({ kind: "permission" }), filtered(end)]);
  });

  it("count as activity for the idle stop", async () => {
    const setup = await waiting({ idleLimit: async () => 100, jobHoldMs: 800 });

    for (let sent = 0; sent < 24; sent += 1) {
      await setup.processes[0]!.update(text("Reading"), CHILD);
      await sleep(50);
    }

    expect(setup.live.chat.state).toBe("working");
  });
});

describe("a request of a subagent", () => {
  it("outlives the turn, and its answer reaches the agent", async () => {
    const setup = await inTurn();
    await sends(setup, [running()]);
    const answered = setup.processes[0]!.permission({ sessionId: CHILD });
    const own = setup.processes[0]!.question();
    await eventually(setup.live, (log) => requestsOf(log).length === 2, "both requests are open");

    const log = await setup.finish();
    const [request, question] = requestsOf(log);

    expect(log.at(-1)).toEqual({ kind: "turn-end", stopReason: "end_turn", requests: [request] });
    expect(log.at(-2)).toEqual({ kind: "question-resolved", request: question, answer: { action: "cancel" } });
    expect(await own).toEqual({ action: "cancel" });
    expect(setup.live.chat.state).toBe("needs-you");

    await setup.runner.answerPermission(setup.live, request!, { optionId: "allow", client: "web" });
    expect(await answered).toEqual({ outcome: { outcome: "selected", optionId: "allow" } });
    expect(setup.live.chat.state).toBe("working");
  });

  it("closes at a turn that ends as cancelled", async () => {
    const setup = await inTurn();
    await sends(setup, [running()]);
    void setup.processes[0]!.question({ sessionId: CHILD });
    await eventually(setup.live, (log) => requestsOf(log).length === 1, "the request is open");

    await setup.runner.cancel(setup.live, CANCEL);
    const log = await endsWith(setup.live, "turn-end");

    expect(log.at(-1)).toEqual({ kind: "turn-end", stopReason: "cancelled" });
    expect(setup.live.fold.open).toEqual([]);
  });
});

describe("the end of the last subagent", () => {
  it("writes the empty list at once during a turn", async () => {
    const setup = await inTurn();

    expect(subagentEvents(await sends(setup, [running()], [idle()]))).toEqual([list(listed()), NO_SUBAGENTS]);
  });

  it("writes the empty list at once with an agent that does not continue by itself", async () => {
    const setup = await waiting({ codex: true });

    await setup.processes[0]!.update(idle());

    expect((await endsWith(setup.live, "subagents")).at(-1)).toEqual(NO_SUBAGENTS);
    expect(setup.live.chat.state).toBe("needs-you");
  });

  it("writes the empty list right after the start of the own turn that follows", async () => {
    const setup = await waiting();

    expect(await sends(setup, [idle()])).toEqual(setup.log);
    const log = await sends(setup, [text("Both files are read")]);

    expect(log.slice(setup.log.length)).toEqual([OWN_TURN, NO_SUBAGENTS, filtered(text("Both files are read"))]);
    expect(needsYou(setup)).toBe(0);
  });

  it("writes the empty list after the wait with no own turn", async () => {
    const setup = await waiting(SHORT_WAIT);

    expect(await sends(setup, [idle()])).toEqual(setup.log);
    const log = await endsWith(setup.live, "subagents");

    expect(log.slice(setup.log.length)).toEqual([NO_SUBAGENTS]);
    expect(setup.live.chat.state).toBe("needs-you");
  });

  it("writes the new list when a subagent starts during the wait, and no empty list", async () => {
    const setup = await waiting(SHORT_WAIT);

    const log = await sends(setup, [idle()], [running(OTHER, "Read the printer")]);
    await sleep(120);

    expect(log.slice(setup.log.length)).toEqual([list(listed(OTHER, "Read the printer"))]);
    expect(withoutPlans(await logOf(setup.live))).toEqual(log);
  });

  it("writes the empty list after a message that comes during the wait", async () => {
    const setup = await waiting();
    await sends(setup, [idle()]);

    await setup.runner.message(setup.live, NEXT);
    const log = await endsWith(setup.live, "subagents");

    expect(log.slice(setup.log.length)).toEqual([{ kind: "user", ...NEXT }, NO_SUBAGENTS]);
    expect(needsYou(setup)).toBe(0);
  });

  it("writes the empty list at a stop that comes during the wait", async () => {
    const setup = await waiting();
    await sends(setup, [idle()]);

    await setup.runner.cancel(setup.live, CANCEL);

    expect(withoutPlans(await logOf(setup.live)).slice(setup.log.length)).toEqual([STOPPED]);
    expect(cancelled(setup)).toEqual([]);
  });

  it("writes the empty list at a clean exit during the wait, one time", async () => {
    const setup = await waiting(SHORT_WAIT);
    await sends(setup, [idle()]);

    setup.processes[0]!.exit({ code: 0, signal: null });
    await until(() => setup.runner.running(setup.live) === undefined, "the chat stopped running");
    await sleep(120);

    expect(withoutPlans(await logOf(setup.live)).slice(setup.log.length)).toEqual([NO_SUBAGENTS]);
  });
});

describe("the idle stop with subagents", () => {
  it("keeps the agent while a subagent works, and fails the chat at the hold limit", async () => {
    const setup = await waiting({ idleLimit: async () => 40, jobHoldMs: 400 });

    const log = await endsWith(setup.live, "failed");
    await endedByRunner(setup.processes[0]);

    expect(log.at(-1)).toEqual({ kind: "failed", reason: subagentsReason([listed()], 400) });
    expect(setup.live.fold.subagents).toEqual([]);
  });

  it("keeps an agent with no tracker of background commands too", async () => {
    const adapter = { ...subagentAdapter(false).adapter, backgroundCommands: undefined };
    const setup = await waiting({ adapter, idleLimit: async () => 40, jobHoldMs: 400 });

    expect((await endsWith(setup.live, "failed")).at(-1)).toEqual({ kind: "failed", reason: subagentsReason([listed()], 400) });
  });

  it("gives the reason of a job when a job holds the agent too", async () => {
    const setup = await inTurn({ idleLimit: async () => 40, jobHoldMs: 400 });
    setup.control.state = { running: [JOB], jobsEnded: 0 };
    await sends(setup, [running()]);
    await setup.finish();

    expect((await endsWith(setup.live, "failed")).at(-1)).toEqual({ kind: "failed", reason: holdReason([JOB], [], 400) });
  });

  it("does not stop the agent during the wait for the own turn", async () => {
    const setup = await waiting({ idleLimit: async () => 40, subagentWaitMs: 200 });
    await sends(setup, [idle()]);

    await endedByRunner(setup.processes[0]);
    await setup.live.written();

    expect((await logOf(setup.live)).at(-1)).toEqual(NO_SUBAGENTS);
    expect(setup.live.chat.state).toBe("needs-you");
  });
});

describe("a stop with subagents", () => {
  it("cancels the turn and then each subagent, and the list stays until the agent reports the end", async () => {
    const setup = await inTurn();
    await sends(setup, [running()], [running(OTHER, "Read the printer")]);

    await setup.runner.cancel(setup.live, CANCEL);
    const log = await endsWith(setup.live, "turn-end");

    expect(cancelled(setup)).toEqual([SESSION, CHILD, OTHER]);
    expect(log.at(-1)).toEqual({ kind: "turn-end", stopReason: "cancelled" });
    expect(setup.live.fold.subagents).toEqual([listed(), listed(OTHER, "Read the printer")]);

    const ended = await sends(setup, [idle()], [idle(OTHER)]);
    expect(ended.slice(-2)).toEqual([list(listed(OTHER, "Read the printer")), NO_SUBAGENTS]);
  });

  it("cancels the own turn and then each subagent, with no wait and no second stop reason", async () => {
    const setup = await waiting();
    await sends(setup, [text("Still reading")]);

    await setup.runner.cancel(setup.live, CANCEL);
    const log = await sends(setup, [idle()]);

    expect(cancelled(setup)).toEqual([SESSION, CHILD]);
    expect(log.slice(-2)).toEqual([{ ...OWN_TURN_END, stopReason: "cancelled" }, NO_SUBAGENTS]);
  });

  it("cancels only the subagents and their requests when no turn runs, and marks the empty list", async () => {
    const setup = await inTurn();
    await sends(setup, [running()]);
    const answered = setup.processes[0]!.permission({ sessionId: CHILD });
    await eventually(setup.live, (log) => requestsOf(log).length === 1, "the request is open");
    const log = await setup.finish();

    await setup.runner.cancel(setup.live, CANCEL);
    expect(await answered).toEqual({ outcome: { outcome: "cancelled" } });
    expect(cancelled(setup)).toEqual([CHILD]);
    expect(setup.live.chat.state).toBe("working");

    const ended = await sends(setup, [idle()]);
    expect(ended.slice(log.length)).toEqual([
      { kind: "permission-resolved", request: requestsOf(log)[0], outcome: { outcome: "cancelled" }, client: "web" },
      STOPPED,
    ]);
  });

  it("stops the subagents and their requests during the check after the prompt returned, and marks the empty list", async () => {
    const setup = await inTurn();
    await sends(setup, [running()]);
    const answered = setup.processes[0]!.permission({ sessionId: CHILD });
    await eventually(setup.live, (log) => requestsOf(log).length === 1, "the request is open");
    const check = await heldCheck(setup, () => void setup.finish());

    await setup.runner.cancel(setup.live, CANCEL);
    const log = await check.end();

    expect(await answered).toEqual({ outcome: { outcome: "cancelled" } });
    expect(log.slice(-2)).toEqual([
      { kind: "permission-resolved", request: requestsOf(log)[0], outcome: { outcome: "cancelled" }, client: "web" },
      { kind: "turn-end", stopReason: "end_turn" },
    ]);
    expect(cancelled(setup)).toEqual([CHILD]);
    expect(subagentEvents(await sends(setup, [idle()])).at(-1)).toEqual(STOPPED);
  });

  it("gives one stop reason for a second stop during the check of the cancelled turn", async () => {
    const setup = await inTurn();
    await sends(setup, [running()]);
    const check = await heldCheck(setup, () => setup.runner.cancel(setup.live, CANCEL));

    await setup.runner.cancel(setup.live, CANCEL);

    expect((await check.end()).at(-1)).toEqual({ kind: "turn-end", stopReason: "cancelled" });
    expect(subagentEvents(await sends(setup, [idle()])).at(-1)).toEqual(NO_SUBAGENTS);
  });

  it("gives one stop reason for a stop during the check of a cancelled turn that a message joined", async () => {
    const setup = await inTurn();
    await sends(setup, [running()]);
    const check = await heldCheck(setup, () => setup.runner.cancel(setup.live, CANCEL));
    await setup.runner.message(setup.live, NEXT);

    await setup.runner.cancel(setup.live, CANCEL);

    expect((await check.end()).at(-1)).toEqual({ kind: "turn-end", stopReason: "cancelled" });
    expect(subagentEvents(await sends(setup, [idle()])).at(-1)).toEqual(NO_SUBAGENTS);
  });

  it.each<[string, () => Promise<Setup>, "turn-end" | "background"]>([
    ["a turn", async () => {
      const setup = await inTurn();
      await sends(setup, [running()]);
      return setup;
    }, "turn-end"],
    ["an own turn", async () => {
      const setup = await waiting();
      await sends(setup, [text("Still reading")]);
      return setup;
    }, "background"],
  ])("gives one stop reason for a second stop after %s was stopped", async (_case, start, end) => {
    const setup = await start();
    await setup.runner.cancel(setup.live, CANCEL);
    await endsWith(setup.live, end);

    await setup.runner.cancel(setup.live, CANCEL);

    expect(subagentEvents(await sends(setup, [idle()])).at(-1)).toEqual(NO_SUBAGENTS);
  });

  it("marks the empty list when the turn ended by itself after its stop", async () => {
    const setup = await inTurn({ script: { cancel: () => undefined } });
    await sends(setup, [running()]);
    await setup.runner.cancel(setup.live, CANCEL);

    expect((await setup.finish()).at(-1)).toEqual({ kind: "turn-end", stopReason: "end_turn" });
    expect(subagentEvents(await sends(setup, [idle()])).at(-1)).toEqual(STOPPED);
  });

  it("cancels a subagent that starts after the stop, and one that then gets the capability", async () => {
    const setup = await waiting({ codex: true });
    await setup.runner.cancel(setup.live, CANCEL);

    await sends(
      setup,
      [idle()],
      [running(OTHER)],
      [{ sessionUpdate: "subagent_update", sessionId: OTHER, capabilities: { cancel: {} } }],
      [idle(OTHER)],
    );
    await until(() => cancelled(setup).length === 3, "the agent got each cancel");

    expect(cancelled(setup)).toEqual([CHILD, OTHER, OTHER]);
    expect(subagentEvents(await logOf(setup.live)).slice(1)).toEqual([
      STOPPED,
      list({ id: OTHER, name: "Read the parser", startedAt: expect.any(String) as string }),
      NO_SUBAGENTS,
    ]);
  });

  it("does not cancel a subagent that starts after a later message", async () => {
    const setup = await waiting();
    await setup.runner.cancel(setup.live, CANCEL);
    await sends(setup, [idle()]);

    await setup.runner.message(setup.live, NEXT);
    await sends(setup, [running(OTHER)]);

    expect(cancelled(setup)).toEqual([CHILD]);
  });

  it("does not cancel a subagent that starts after a message that joins the stopped turn", async () => {
    const setup = await inTurn({ script: { cancel: () => undefined } });
    await setup.runner.cancel(setup.live, CANCEL);

    await setup.runner.message(setup.live, NEXT);
    await sends(setup, [running()]);

    expect(cancelled(setup)).toEqual([SESSION]);
  });

  it("does not cancel a subagent that starts after a later own turn", async () => {
    const setup = await waiting();
    await setup.runner.cancel(setup.live, CANCEL);

    const log = await sends(setup, [text("The subagent was stopped")], [idle()], [running(OTHER)]);

    expect(cancelled(setup)).toEqual([CHILD]);
    expect(log.slice(setup.log.length, setup.log.length + 3))
      .toEqual([OWN_TURN, filtered(text("The subagent was stopped")), NO_SUBAGENTS]);
  });
});

describe("the end of the agent with subagents", () => {
  it("writes the empty list at a clean exit with no turn", async () => {
    const setup = await waiting();

    setup.processes[0]!.exit({ code: 0, signal: null });

    expect((await endsWith(setup.live, "subagents")).slice(-1)).toEqual([NO_SUBAGENTS]);
    expect(setup.live.chat.state).toBe("needs-you");
  });

  it("writes the empty list at a stop of the agent", async () => {
    const setup = await waiting();

    await setup.runner.stop(setup.live);

    expect((await logOf(setup.live)).slice(-1)).toEqual([NO_SUBAGENTS]);
  });

  it("writes the empty list at an end for a restart", async () => {
    const setup = await waiting();

    await setup.runner.end(setup.live, CANCEL);

    expect((await logOf(setup.live)).slice(-1)).toEqual([NO_SUBAGENTS]);
  });

  it("clears the list with the failure alone when the agent fails", async () => {
    const setup = await waiting();

    setup.processes[0]!.exit({ code: 1, signal: null });
    const log = await endsWith(setup.live, "failed");

    expect(subagentEvents(log)).toEqual([list(listed())]);
    expect(setup.live.fold.subagents).toEqual([]);
  });

  it("interrupts the chat at the stop of the daemon", async () => {
    const setup = await waiting();

    await setup.runner.close();

    expect((await logOf(setup.live)).at(-1)).toEqual({ kind: "interrupted" });
    expect(setup.feed.filter((event) => event.kind === "chat").at(-1)).toEqual(chatState("needs-you"));
  });
});
