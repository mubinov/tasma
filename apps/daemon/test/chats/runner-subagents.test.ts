import { describe, expect, it } from "vitest";
import type { SessionUpdate } from "@agentclientprotocol/sdk";
import type { AcpObject, ChatEvent, ChatSubagent } from "@tasma/protocol";
import type { AgentAdapter, BackgroundState, RunningCommand } from "../../src/agents/adapter.js";
import { holdReason, subagentsReason } from "../../src/chats/idle.js";
import type { LiveChat } from "../../src/chats/registry.js";
import { logOf, requestsOf, storeFile, until } from "../helpers.js";
import { modeOption, SESSION, text } from "../agents/fake-agent.js";
import {
  CANCEL,
  chatState,
  COMMAND_END,
  endedByRunner,
  fakeAdapter,
  filtered,
  gate,
  heldReads,
  JOB,
  MARKER,
  NEXT,
  PLAN,
  PNG,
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

const JOB_WAIT: ChatEvent = { kind: "background", job: true, ownTurn: false };

/** The call with which a subagent starts `JOB` in the background. */
const CHILD_JOB = { sessionUpdate: "tool_call", toolCallId: "call-8", title: "Test loop" } as const satisfies SessionUpdate;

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
  /** What each check gives, with `subagentJobs`. */
  state: BackgroundState;
  /** The jobs that the subagents started and that no stop dropped. */
  subagentJobs: RunningCommand[];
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
    subagentJobs: [],
    hold: Promise.resolve(),
    checks: 0,
    notes: [],
    limited: [],
  };
  const adapter: AgentAdapter = {
    ...fakeAdapter().adapter,
    ...(codex ? {} : { subagentRoles: true, continuesAfterSubagents: true, cancelStopsSubagents: true }),
    limits: () => ({
      update(update) {
        control.limited.push(update);
        return undefined;
      },
      failure: () => undefined,
    }),
    backgroundCommands: () => ({
      note(update, subagent) {
        control.notes.push(update);
        if (subagent === true && update.toolCallId === CHILD_JOB.toolCallId) control.subagentJobs.push(JOB);
      },
      async running() {
        control.checks += 1;
        await control.hold;
        return { ...control.state, running: [...control.state.running, ...control.subagentJobs] };
      },
      ...(codex
        ? { commandEnded: (update: AcpObject) => update.toolCallId === COMMAND_END.toolCallId }
        : {
            ownTurnEnded: (update: AcpObject) => update.sessionUpdate === "usage_update",
            dropSubagentCommands: () => void (control.subagentJobs = []),
          }),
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

/** Sends a message whose prompt waits for the read of its image, and gives the function that ends the wait. */
async function heldBuild(setup: Setup, reads: ReturnType<typeof heldReads>): Promise<() => void> {
  await setup.runner.message(setup.live, { ...NEXT, files: [await storeFile(setup.root, "square.png", PNG)] });
  await until(() => reads.started() === 1, "the build of the prompt started");
  return reads.release;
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
  it("cancels the main session one time during a turn, and the list stays until the agent reports the end", async () => {
    const setup = await inTurn();
    await sends(setup, [running()], [running(OTHER, "Read the printer")]);

    await setup.runner.cancel(setup.live, CANCEL);
    const log = await endsWith(setup.live, "turn-end");

    expect(log.at(-1)).toEqual({ kind: "turn-end", stopReason: "cancelled" });
    expect(setup.live.fold.subagents).toEqual([listed(), listed(OTHER, "Read the printer")]);

    const ended = await sends(setup, [idle()], [idle(OTHER)]);
    expect(ended.slice(-2)).toEqual([list(listed(OTHER, "Read the printer")), NO_SUBAGENTS]);
    expect(cancelled(setup)).toEqual([SESSION]);
  });

  it("cancels the main session one time during an own turn, with no wait and no second stop reason", async () => {
    const setup = await waiting();
    await sends(setup, [text("Still reading")]);

    await setup.runner.cancel(setup.live, CANCEL);
    const log = await sends(setup, [idle()]);

    expect(cancelled(setup)).toEqual([SESSION]);
    expect(log.slice(-2)).toEqual([{ ...OWN_TURN_END, stopReason: "cancelled" }, NO_SUBAGENTS]);
  });

  it("cancels the main session and the requests of the subagents when no turn runs, and marks the empty list", async () => {
    const setup = await inTurn();
    await sends(setup, [running()]);
    const answered = setup.processes[0]!.permission({ sessionId: CHILD });
    await eventually(setup.live, (log) => requestsOf(log).length === 1, "the request is open");
    const log = await setup.finish();

    await setup.runner.cancel(setup.live, CANCEL);
    expect(await answered).toEqual({ outcome: { outcome: "cancelled" } });
    expect(cancelled(setup)).toEqual([SESSION]);
    expect(setup.live.chat.state).toBe("working");

    const ended = await sends(setup, [idle()]);
    expect(ended.slice(log.length)).toEqual([
      { kind: "permission-resolved", request: requestsOf(log)[0], outcome: { outcome: "cancelled" }, client: "web" },
      STOPPED,
    ]);
  });

  it("cancels the main session and the requests of the subagents during the check after the prompt returned, and marks the empty list", async () => {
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
    expect(cancelled(setup)).toEqual([SESSION]);
    expect(subagentEvents(await sends(setup, [idle()])).at(-1)).toEqual(STOPPED);
  });

  it("sends no cancel during the check after the prompt returned when no subagent works", async () => {
    const setup = await inTurn();
    await sends(setup, [running()], [idle()]);
    const check = await heldCheck(setup, () => void setup.finish());

    await setup.runner.cancel(setup.live, CANCEL);
    await check.end();

    await sends(setup);
    expect(cancelled(setup)).toEqual([]);
  });

  it("cancels the main session while a prompt is built, and sends no prompt", async () => {
    const reads = heldReads();
    const setup = await waiting({ readAttachment: reads.read });
    const release = await heldBuild(setup, reads);

    await setup.runner.cancel(setup.live, CANCEL);
    release();
    const log = await endsWith(setup.live, "turn-end");

    expect(log.at(-1)).toEqual({ kind: "turn-end", stopReason: "cancelled" });
    expect(subagentEvents(await sends(setup, [idle()])).at(-1)).toEqual(NO_SUBAGENTS);
    expect(cancelled(setup)).toEqual([SESSION]);
    expect(setup.processes[0]!.prompts).toHaveLength(1);
  });

  it.each<[string, string[], (setup: InTurn, reads: ReturnType<typeof heldReads>) => Promise<() => unknown>]>([
    ["the turn and then each subagent during a turn", [SESSION, CHILD, OTHER], async () => () => undefined],
    ["each subagent alone while a prompt is built", [CHILD, OTHER], async (setup, reads) => {
      await setup.finish();
      return heldBuild(setup, reads);
    }],
    ["each subagent alone during the check after the prompt returned", [CHILD, OTHER], async (setup) => {
      const check = await heldCheck(setup, () => void setup.finish());
      return () => check.end();
    }],
    ["each subagent alone when no turn runs", [CHILD, OTHER], async (setup) => {
      await setup.finish();
      return () => undefined;
    }],
  ])("cancels %s with an agent whose cancel does not stop its subagents", async (_case, cancels, reach) => {
    const reads = heldReads();
    const setup = await inTurn({ codex: true, readAttachment: reads.read });
    await sends(setup, [running()], [running(OTHER, "Read the printer")]);
    const release = await reach(setup, reads);

    await setup.runner.cancel(setup.live, CANCEL);
    await release();
    await endsWith(setup.live, "turn-end");

    await sends(setup);
    expect(cancelled(setup)).toEqual(cancels);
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

  it("sends no second cancel when a subagent that worked at the stop works on, or works again after its end", async () => {
    const setup = await waiting();
    await setup.runner.cancel(setup.live, CANCEL);

    const log = await sends(setup, [running()], [idle()], [running()]);

    expect(cancelled(setup)).toEqual([SESSION]);
    expect(log.slice(setup.log.length)).toEqual([STOPPED, list(listed())]);
  });

  it("does not cancel an own turn after the stop that starts a subagent before its first output", async () => {
    const setup = await inTurn();
    await setup.runner.cancel(setup.live, CANCEL);
    const { length } = await endsWith(setup.live, "turn-end");

    const log = await sends(setup, [running()], [text("The tests passed")]);

    expect(cancelled(setup)).toEqual([SESSION]);
    expect(log.slice(length)).toEqual([list(listed()), OWN_TURN, filtered(text("The tests passed"))]);
  });

  it.each<[string, (setup: InTurn, reads: ReturnType<typeof heldReads>) => Promise<() => unknown>]>([
    ["after the end of the stopped turn", async (setup) => {
      await setup.runner.cancel(setup.live, CANCEL);
      await endsWith(setup.live, "turn-end");
      return () => undefined;
    }],
    ["after a stop during the check of a returned prompt", async (setup) => {
      const check = await heldCheck(setup, () => void setup.finish());
      await setup.runner.cancel(setup.live, CANCEL);
      await check.end();
      return () => undefined;
    }],
    ["after a stop during the check of a returned prompt, before the check ends", async (setup) => {
      const check = await heldCheck(setup, () => void setup.finish());
      await setup.runner.cancel(setup.live, CANCEL);
      return () => check.end();
    }],
    ["after a stop during the build of a prompt, before the build ends", async (setup, reads) => {
      await setup.finish();
      const release = await heldBuild(setup, reads);
      await setup.runner.cancel(setup.live, CANCEL);
      return async () => {
        release();
        await endsWith(setup.live, "turn-end");
      };
    }],
    ["after the end of a stopped own turn", async (setup) => {
      await setup.finish();
      await sends(setup, [text("Still reading")]);
      await setup.runner.cancel(setup.live, CANCEL);
      await sends(setup, [MARKER]);
      return () => undefined;
    }],
  ])("does not take a subagent for a stopped one when it starts an own turn %s", async (_case, stop) => {
    const reads = heldReads();
    const setup = await inTurn({ readAttachment: reads.read });
    const release = await stop(setup, reads);
    await sends(setup, [running()]);
    await release();
    const log = await sends(setup);

    expect(await sends(setup, [idle()])).toEqual(log);
    expect(setup.live.chat.state).toBe("working");
    expect((await sends(setup, [text("The tests passed")])).slice(log.length))
      .toEqual([OWN_TURN, NO_SUBAGENTS, filtered(text("The tests passed"))]);
  });

  it("marks the empty list of a subagent that starts between the stop and the end of a turn that ended by itself", async () => {
    const setup = await inTurn({ script: { cancel: () => undefined } });
    await setup.runner.cancel(setup.live, CANCEL);
    await sends(setup, [running()]);

    expect((await setup.finish()).at(-1)).toEqual({ kind: "turn-end", stopReason: "end_turn" });
    expect(subagentEvents(await sends(setup, [idle()])).at(-1)).toEqual(STOPPED);
  });

  it("writes the empty list at once for a subagent that a stopped own turn starts before its end", async () => {
    const setup = await waiting();
    await sends(setup, [text("Still reading")]);
    await setup.runner.cancel(setup.live, CANCEL);
    const { length } = await sends(setup, [idle()]);

    const log = await sends(setup, [running(OTHER)], [idle(OTHER)]);

    expect(log.slice(length)).toEqual([list(listed(OTHER)), NO_SUBAGENTS]);
  });

  it("cancels a subagent that starts after the stop, and one that then gets the capability, with an agent whose cancel does not stop its subagents", async () => {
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

    expect(cancelled(setup)).toEqual([SESSION]);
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

    expect(cancelled(setup)).toEqual([SESSION]);
    expect(log.slice(setup.log.length, setup.log.length + 3))
      .toEqual([OWN_TURN, filtered(text("The subagent was stopped")), NO_SUBAGENTS]);
  });
});

describe("a stop with a job of a subagent that ended its turn, while another subagent works", () => {
  /** Runs `stop` in a chat in a turn, with the job of the first subagent. */
  async function stopped(
    options: Parameters<typeof inTurn>[0],
    stop: (setup: InTurn) => Promise<unknown>,
  ): Promise<InTurn> {
    const setup = await inTurn(options);
    await sends(setup, [running()], [CHILD_JOB, CHILD], [idle()], [running(OTHER, "Read the printer")]);
    await stop(setup);
    return setup;
  }

  function backgroundEvents(log: ChatEvent[]): ChatEvent[] {
    return log.filter((event) => event.kind === "background");
  }

  it.each<[string, ChatEvent[], (setup: InTurn, steer: ReturnType<typeof gate>) => Promise<unknown>]>([
    ["with no turn", [JOB_WAIT, OWN_TURN_END], async (setup) => {
      await setup.finish();
      await setup.runner.cancel(setup.live, CANCEL);
    }],
    ["during an own turn", [JOB_WAIT, { ...OWN_TURN, job: true }, { ...OWN_TURN_END, stopReason: "cancelled" }], async (setup) => {
      await setup.finish();
      await sends(setup, [text("Still reading")]);
      await setup.runner.cancel(setup.live, CANCEL);
    }],
    ["during a turn", [], async (setup) => {
      await setup.runner.cancel(setup.live, CANCEL);
      await endsWith(setup.live, "turn-end");
    }],
    ["during the check after the prompt returned", [], async (setup) => {
      const check = await heldCheck(setup, () => void setup.finish());
      await setup.runner.cancel(setup.live, CANCEL);
      await check.end();
    }],
    ["while the turn waits for the answer of a steer after its prompt returned", [], async (setup, steer) => {
      await setup.runner.message(setup.live, NEXT);
      await until(() => setup.processes[0]!.steers.length === 1, "the agent got the steer");
      const ended = setup.finish();
      await sleep(20);
      await setup.runner.cancel(setup.live, CANCEL);
      steer.open();
      await ended;
    }],
  ])("needs the user after the last subagent ended, %s", async (_case, background, stop) => {
    const steer = gate();
    const script = { steer: () => steer.opened.then(() => ({ outcome: "injected" as const })) };
    const setup = await stopped({ script }, (started) => stop(started, steer));

    const log = await sends(setup, [idle(OTHER)]);

    expect(cancelled(setup)).toEqual([SESSION]);
    expect(backgroundEvents(log)).toEqual(background);
    expect(log.at(-1)).toMatchObject(NO_SUBAGENTS);
    expect(setup.live.chat.state).toBe("needs-you");
  });

  it("keeps the chat working for a job of the main agent", async () => {
    const setup = await stopped({}, async ({ control, finish, runner, live }) => {
      control.state = { running: [JOB], jobsEnded: 0 };
      await finish();
      await runner.cancel(live, CANCEL);
    });

    const log = await sends(setup, [idle(OTHER)]);

    expect(backgroundEvents(log)).toEqual([JOB_WAIT]);
    expect(log.at(-1)).toEqual(STOPPED);
    expect(setup.live.chat.state).toBe("working");
  });

  it("runs no check with an agent whose cancel does not stop its subagents", async () => {
    const setup = await stopped({ codex: true }, ({ finish }) => finish());
    const { checks } = setup.control;

    await setup.runner.cancel(setup.live, CANCEL);

    expect(backgroundEvents(await sends(setup, [idle(OTHER)]))).toEqual([JOB_WAIT]);
    expect(setup.control.checks).toBe(checks);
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
