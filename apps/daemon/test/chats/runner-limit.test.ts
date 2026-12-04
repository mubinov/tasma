import { describe, expect, it } from "vitest";
import { RequestError } from "@agentclientprotocol/sdk";
import type { SessionUpdate } from "@agentclientprotocol/sdk";
import type { ChatEvent } from "@tasma/protocol";
import type { AgentAdapter, BackgroundCommands } from "../../src/agents/adapter.js";
import { claudeLimits } from "../../src/agents/claude-limit.js";
import { codexAdapter } from "../../src/agents/codex.js";
import { logOf, logUntil, until } from "../helpers.js";
import { actAsAdapter, modelOption, modeOption, text } from "../agents/fake-agent.js";
import type { Script } from "../agents/fake-agent.js";
import { fakeAdapter, filtered, gate, NEXT, PICK, START, USER, world } from "./runner-world.js";

/** 10:30 in Chicago. */
const NOW = Date.parse("2026-01-15T16:30:00.000Z");

const AT_ONE = "You've hit your session limit · resets 1pm (America/Chicago)";

const ONE_PM = "2026-01-15T19:00:00.000Z";

const AT_SIX = "You've hit your session limit · resets 6:20pm (America/Chicago)";

const SIX_TWENTY_PM = "2026-01-16T00:20:00.000Z";

const NO_TIME = "You're out of extra usage";

const CODEX_TEXT = "You've hit your usage limit. Upgrade your plan or try again later.";

/** What Claude sends at the end of an own turn. */
const MARKER: SessionUpdate = { sessionUpdate: "usage_update", used: 1, size: 2 };

const NOTHING_RUNS: BackgroundCommands = {
  note: () => {},
  running: async () => ({ running: [], jobsEnded: 0 }),
  ownTurnEnded: (update) => update.sessionUpdate === "usage_update",
};

function claudeLike(): AgentAdapter {
  return { ...fakeAdapter().adapter, limits: () => claudeLimits(() => NOW) };
}

function limitChunk(chunk: string): SessionUpdate {
  return { sessionUpdate: "agent_message_chunk", messageId: "7e1a9c34-2b5d-4f60-8c17-d3a2b9e0f4c8", content: { type: "text", text: chunk } };
}

function rateLimited(chunk: string): RequestError {
  return new RequestError(-32603, `Internal error: ${chunk}`, { errorKind: "rate_limit" });
}

/** A script whose each prompt sends the updates and then ends its turn. */
function sends(...updates: SessionUpdate[]): Script {
  return {
    async prompt(_params, fake) {
      for (const update of updates) await fake.update(update);
      return { stopReason: "end_turn" };
    },
  };
}

function limits(log: ChatEvent[]): ChatEvent[] {
  return log.filter((event) => event.kind === "limit" || event.kind === "limit-cleared");
}

describe("createChatRunner with a usage limit", () => {
  it("writes the limit of a limit text and of the rejection of its prompt one time, before the failure", async () => {
    const { runner } = await world({
      adapter: claudeLike(),
      script: {
        async prompt(_params, fake) {
          await fake.update(limitChunk(AT_ONE));
          throw rateLimited(AT_ONE);
        },
      },
    });

    const live = await runner.start(START);

    expect(await logUntil(live, "failed")).toEqual([
      USER,
      filtered(limitChunk(AT_ONE)),
      { kind: "limit", resetsAt: ONE_PM },
      { kind: "failed", reason: `Internal error: ${AT_ONE}` },
    ]);
    expect(live.chat).toMatchObject({ state: "failed", limit: { resetsAt: ONE_PM } });
  });

  it("gives needs-you with the limit when a turn ends after a limit text", async () => {
    const { runner } = await world({ adapter: claudeLike(), script: sends(limitChunk(AT_ONE)) });

    const live = await runner.start(START);

    expect(await logUntil(live, "turn-end")).toEqual([
      USER,
      filtered(limitChunk(AT_ONE)),
      { kind: "limit", resetsAt: ONE_PM },
      { kind: "turn-end", stopReason: "end_turn" },
    ]);
    expect(live.chat).toMatchObject({ state: "needs-you", limit: { resetsAt: ONE_PM } });
  });

  it("gives needs-you with the limit when an own turn ends after a limit text", async () => {
    const adapter = { ...claudeLike(), backgroundCommands: () => NOTHING_RUNS };
    const { runner, processes } = await world({ adapter });
    const live = await runner.start(START);
    await logUntil(live, "turn-end");

    await processes[0]?.update(limitChunk(AT_ONE));
    await processes[0]?.update(MARKER);

    await until(() => live.fold.limit !== undefined && !live.fold.ownTurn, "the own turn ended");
    expect((await logOf(live)).slice(2)).toEqual([
      { kind: "background", job: false, ownTurn: true },
      filtered(limitChunk(AT_ONE)),
      { kind: "limit", resetsAt: ONE_PM },
      filtered(MARKER),
      { kind: "background", job: false, ownTurn: false },
    ]);
    expect(live.chat).toMatchObject({ state: "needs-you", limit: { resetsAt: ONE_PM } });
  });

  it("writes one limit for two limit texts with the same time, and keeps the time at a later text with none", async () => {
    const { runner } = await world({
      adapter: claudeLike(),
      script: sends(limitChunk(AT_ONE), limitChunk(AT_ONE), limitChunk(NO_TIME)),
    });

    const live = await runner.start(START);

    expect(limits(await logUntil(live, "turn-end"))).toEqual([{ kind: "limit", resetsAt: ONE_PM }]);
    expect(live.chat).toMatchObject({ limit: { resetsAt: ONE_PM } });
  });

  it("writes the limit again for a limit text with another time", async () => {
    const { runner } = await world({
      adapter: claudeLike(),
      script: sends(limitChunk(NO_TIME), limitChunk(AT_ONE), limitChunk(AT_SIX)),
    });

    const live = await runner.start(START);

    expect(limits(await logUntil(live, "turn-end"))).toEqual([
      { kind: "limit" },
      { kind: "limit", resetsAt: ONE_PM },
      { kind: "limit", resetsAt: SIX_TWENTY_PM },
    ]);
    expect(live.chat).toMatchObject({ limit: { resetsAt: SIX_TWENTY_PM } });
  });

  it("clears the limit at the next other output of the agent", async () => {
    const { runner } = await world({
      adapter: claudeLike(),
      script: sends(text("Reading the files"), limitChunk(AT_ONE), text("Back to work"), text("Done")),
    });

    const live = await runner.start(START);

    expect((await logUntil(live, "turn-end")).slice(1)).toEqual([
      filtered(text("Reading the files")),
      filtered(limitChunk(AT_ONE)),
      { kind: "limit", resetsAt: ONE_PM },
      filtered(text("Back to work")),
      { kind: "limit-cleared" },
      filtered(text("Done")),
      { kind: "turn-end", stopReason: "end_turn" },
    ]);
    expect(live.chat).not.toHaveProperty("limit");
  });

  it("writes the limit again in the turn of a message after a limit", async () => {
    const { runner } = await world({ adapter: claudeLike(), script: sends(limitChunk(AT_ONE)) });
    const live = await runner.start(START);
    await logUntil(live, "turn-end");

    await runner.message(live, NEXT);

    expect(live.fold.limit).toBeUndefined();
    await until(() => live.chat.state === "needs-you", "the second turn ended");
    expect(limits(await logOf(live))).toEqual([{ kind: "limit", resetsAt: ONE_PM }, { kind: "limit", resetsAt: ONE_PM }]);
    expect(live.chat).toMatchObject({ limit: { resetsAt: ONE_PM } });
  });

  it("writes the limit again in the turn of a message to a chat that a limit failed", async () => {
    const { runner } = await world({
      adapter: claudeLike(),
      script: {
        async prompt(_params, fake) {
          await fake.update(limitChunk(AT_ONE));
          throw rateLimited(AT_ONE);
        },
      },
    });
    const live = await runner.start(START);
    await logUntil(live, "failed");
    await until(() => runner.running(live) === undefined, "the run ended");

    await runner.message(live, NEXT);

    await logUntil(live, "failed");
    expect(limits(await logOf(live))).toEqual([{ kind: "limit", resetsAt: ONE_PM }, { kind: "limit", resetsAt: ONE_PM }]);
  });

  it("writes the limit again after a message that joins the turn", async () => {
    const { opened, open } = gate();
    const { runner } = await world({
      adapter: claudeLike(),
      script: {
        async prompt(_params, fake) {
          await fake.update(limitChunk(AT_ONE));
          await opened;
          await fake.update(limitChunk(AT_ONE));
          return { stopReason: "end_turn" };
        },
      },
    });
    const live = await runner.start(START);
    await logUntil(live, "limit");

    await runner.message(live, NEXT);
    open();

    await logUntil(live, "turn-end");
    expect(limits(await logOf(live))).toEqual([{ kind: "limit", resetsAt: ONE_PM }, { kind: "limit", resetsAt: ONE_PM }]);
  });

  it("writes the limit again after a pick resumes a chat that a limit failed", async () => {
    const { runner, processes } = await world({
      adapter: claudeLike(),
      script: {
        configOptions: [modeOption()],
        async prompt(_params, fake) {
          await fake.update(limitChunk(AT_ONE));
          throw rateLimited(AT_ONE);
        },
      },
    });
    const live = await runner.start(START);
    await logUntil(live, "failed");
    await until(() => runner.running(live) === undefined, "the run ended");

    await runner.setOption(live, PICK);

    expect(live.chat).toMatchObject({ state: "needs-you" });
    expect(live.chat).not.toHaveProperty("limit");
    await processes[1]?.update(limitChunk(AT_ONE));
    await logUntil(live, "limit");
    expect(live.chat).toMatchObject({ state: "needs-you", limit: { resetsAt: ONE_PM } });
  });

  it("keeps the limit at the notice of an option change", async () => {
    const { runner } = await world({
      adapter: claudeLike(),
      script: {
        ...sends(limitChunk(AT_ONE)),
        configOptions: [modelOption()],
        async setConfigOption(params, fake) {
          await fake.update(text("The mode changed to Accept edits."));
          return actAsAdapter(params, fake);
        },
      },
    });
    const live = await runner.start(START);
    await logUntil(live, "turn-end");

    await runner.setOption(live, { configId: "model", value: "large", client: "web" });
    await live.written();

    expect(limits(await logOf(live))).toEqual([{ kind: "limit", resetsAt: ONE_PM }]);
    expect(live.chat).toMatchObject({ state: "needs-you", limit: { resetsAt: ONE_PM } });
  });

  it("takes the time of the text for a rejection after a rate limit payload with a time out of the range of a date", async () => {
    const { runner } = await world({
      adapter: claudeLike(),
      script: {
        async prompt(_params, fake) {
          await fake.update({ sessionUpdate: "usage_update", used: 1, size: 2, _meta: { "_claude/rateLimit": { status: "rejected", resetsAt: 1e13 } } });
          throw rateLimited(AT_ONE);
        },
      },
    });

    const live = await runner.start(START);

    expect(limits(await logUntil(live, "failed"))).toEqual([{ kind: "limit", resetsAt: ONE_PM }]);
    expect(live.chat).toMatchObject({ state: "failed", limit: { resetsAt: ONE_PM } });
  });

  it("writes a limit with no time before the failure for a rejection of Codex with no limit text", async () => {
    const { runner } = await world({
      adapter: { ...fakeAdapter().adapter, limits: () => codexAdapter.limits!() },
      script: {
        prompt: () => Promise.reject(RequestError.internalError({ message: CODEX_TEXT, codexErrorInfo: "usageLimitExceeded" })),
      },
    });

    const live = await runner.start(START);

    expect(await logUntil(live, "failed")).toEqual([USER, { kind: "limit" }, { kind: "failed", reason: CODEX_TEXT }]);
    expect(live.chat).toMatchObject({ state: "failed", limit: {} });
  });

  it("writes no limit for a failure that is not a limit", async () => {
    const { runner } = await world({
      adapter: claudeLike(),
      script: { prompt: () => Promise.reject(new RequestError(-32603, "Internal error: Overloaded", { errorKind: "overloaded" })) },
    });

    const live = await runner.start(START);

    expect(await logUntil(live, "failed")).toEqual([USER, { kind: "failed", reason: "Internal error: Overloaded" }]);
    expect(live.chat).not.toHaveProperty("limit");
  });
});
