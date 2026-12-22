import { describe, expect, it } from "vitest";
import { RequestError } from "@agentclientprotocol/sdk";
import type { AcpObject } from "@tasma/protocol";
import { claudeLimits, USAGE_LIMIT_PREFIXES } from "../../src/agents/claude-limit.js";
import type { LimitWatch } from "../../src/agents/adapter.js";

/** 10:30 in Chicago, 01:30 of the next day in Tokyo. */
const NOW = Date.parse("2026-01-15T16:30:00.000Z");

const MESSAGE_ID = "5d2c3f0a-8b1e-4c6d-9a7f-2e4b6c8d0f13";

const LIMIT_TEXT = "You've hit your session limit · resets 1pm (America/Chicago)";

const TEXT_TIME = "2026-01-15T19:00:00.000Z";

function watch(now = NOW): LimitWatch {
  return claudeLimits(() => now);
}

function chunk(text: string, fields: AcpObject = { messageId: MESSAGE_ID }): AcpObject {
  return { sessionUpdate: "agent_message_chunk", content: { type: "text", text }, ...fields };
}

function rateLimit(info: AcpObject): AcpObject {
  return { sessionUpdate: "usage_update", used: 1200, size: 200_000, _meta: { "_claude/rateLimit": info } };
}

function rejection(message: string, data: unknown = { errorKind: "rate_limit" }): RequestError {
  return new RequestError(-32603, message, data);
}

/** The limit of the text with no payload before it. */
function limitOf(text: string, now = NOW): unknown {
  return watch(now).update?.(chunk(text));
}

describe("claudeLimits: updates", () => {
  it("gives a limit for a chunk with a message id that is not a model id and a limit text", () => {
    expect(limitOf(LIMIT_TEXT)).toEqual({ resetsAt: TEXT_TIME });
  });

  it.each(USAGE_LIMIT_PREFIXES)("gives a limit for the prefix %s", (prefix) => {
    expect(limitOf(`${prefix} for this period`)).toEqual({});
  });

  it.each<[string, AcpObject]>([
    ["a chunk with a model id and a limit text", chunk(LIMIT_TEXT, { messageId: "msg_01AbCdEf" })],
    ["a chunk with no message id and a limit text", chunk(LIMIT_TEXT, {})],
    ["a network error text", chunk("API Error: Can't reach the API server. Check your connection.")],
    ["a chunk that is not text", { sessionUpdate: "agent_message_chunk", content: { type: "image", data: "", mimeType: "image/png" }, messageId: MESSAGE_ID }],
    ["a thought", { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: LIMIT_TEXT } }],
    ["a tool call", { sessionUpdate: "tool_call", toolCallId: "call-1", title: "Read the file" }],
  ])("gives output for %s", (_case, update) => {
    expect(watch().update?.(update)).toBe("output");
  });

  it.each<[string, AcpObject]>([
    ["a chunk of a subagent", chunk(LIMIT_TEXT, { messageId: MESSAGE_ID, _meta: { claudeCode: { parentToolUseId: "toolu_01" } } })],
    ["a tool call of a subagent", { sessionUpdate: "tool_call", toolCallId: "call-2", _meta: { claudeCode: { parentToolUseId: "toolu_01" } } }],
    ["a usage update", { sessionUpdate: "usage_update", used: 1200, size: 200_000 }],
    ["a usage update with a payload", rateLimit({ status: "rejected", resetsAt: NOW / 1000 + 600 })],
    ["a tool call update", { sessionUpdate: "tool_call_update", toolCallId: "call-1", status: "completed" }],
    ["a plan", { sessionUpdate: "plan", entries: [] }],
  ])("gives nothing for %s", (_case, update) => {
    expect(watch().update?.(update)).toBeUndefined();
  });

  it("gives output for a chunk of the main agent whose meta has no parent", () => {
    expect(watch().update?.(chunk("Done.", { messageId: "msg_01AbCdEf", _meta: { claudeCode: {} } }))).toBe("output");
  });
});

describe("claudeLimits: the reset time", () => {
  it("takes the time of a rejected payload with a later time", () => {
    const limits = watch();
    limits.update?.(rateLimit({ status: "rejected", resetsAt: NOW / 1000 + 3600, rateLimitType: "five_hour" }));

    expect(limits.update?.(chunk(LIMIT_TEXT))).toEqual({ resetsAt: "2026-01-15T17:30:00.000Z" });
  });

  it.each<[string, AcpObject]>([
    ["a payload that is not rejected", { status: "allowed", resetsAt: NOW / 1000 + 3600 }],
    ["a rejected payload with an earlier time", { status: "rejected", resetsAt: NOW / 1000 - 60 }],
    ["a rejected payload at the current time", { status: "rejected", resetsAt: NOW / 1000 }],
    ["a rejected payload with no time", { status: "rejected" }],
  ])("takes the time of the text after %s", (_case, info) => {
    const limits = watch();
    limits.update?.(rateLimit(info));

    expect(limits.update?.(chunk(LIMIT_TEXT))).toEqual({ resetsAt: TEXT_TIME });
  });

  it("reads only the latest payload", () => {
    const limits = watch();
    limits.update?.(rateLimit({ status: "rejected", resetsAt: NOW / 1000 + 3600 }));
    limits.update?.(rateLimit({ status: "allowed_warning", resetsAt: NOW / 1000 + 7200 }));

    expect(limits.update?.(chunk(LIMIT_TEXT))).toEqual({ resetsAt: TEXT_TIME });
  });

  it("keeps the payload at a usage update with no payload", () => {
    const limits = watch();
    limits.update?.(rateLimit({ status: "rejected", resetsAt: NOW / 1000 + 3600 }));
    limits.update?.({ sessionUpdate: "usage_update", used: 1300, size: 200_000, _meta: { claudeCode: {} } });

    expect(limits.update?.(chunk(LIMIT_TEXT))).toEqual({ resetsAt: "2026-01-15T17:30:00.000Z" });
  });

  it.each<[string, string]>([
    ["resets 1pm (America/Chicago)", TEXT_TIME],
    ["resets 12pm (America/Chicago)", "2026-01-15T18:00:00.000Z"],
    ["resets 6:20pm (America/Chicago)", "2026-01-16T00:20:00.000Z"],
    ["resets 12:40am (America/Chicago)", "2026-01-16T06:40:00.000Z"],
    ["resets 10:30am (America/Chicago)", "2026-01-16T16:30:00.000Z"],
    ["resets Nov 10 at 5am (America/Chicago)", "2026-11-10T11:00:00.000Z"],
    ["resets Jan 3 at 5am (America/Chicago)", "2027-01-03T11:00:00.000Z"],
    ["resets 1pm (Asia/Tokyo)", "2026-01-16T04:00:00.000Z"],
  ])("reads the text form %s", (form, resetsAt) => {
    expect(limitOf(`You've hit your 5-hour limit · ${form}`)).toEqual({ resetsAt });
  });

  it.each<[string, string]>([
    ["resets Mar 8 at 5am (America/Chicago)", "2026-03-08T10:00:00.000Z"],
    ["resets 9am (America/Chicago)", "2026-03-08T14:00:00.000Z"],
  ])("reads %s across the start of summer time", (form, resetsAt) => {
    expect(limitOf(`You've hit your weekly limit · ${form}`, Date.parse("2026-03-07T20:00:00.000Z"))).toEqual({ resetsAt });
  });

  it.each<[string, string, string, string]>([
    ["the second 1:30am of Chicago, after the clocks go back", "resets 1:30am (America/Chicago)", "2026-11-01T07:10:00.000Z", "2026-11-01T07:30:00.000Z"],
    ["the second 1:05am of Chicago, from the first pass", "resets 1:05am (America/Chicago)", "2026-11-01T06:10:00.000Z", "2026-11-01T07:05:00.000Z"],
    ["the first 2:30am of Sydney", "resets 2:30am (Australia/Sydney)", "2026-04-04T15:10:00.000Z", "2026-04-04T15:30:00.000Z"],
    ["the second 2:30am of Sydney", "resets 2:30am (Australia/Sydney)", "2026-04-04T15:40:00.000Z", "2026-04-04T16:30:00.000Z"],
    ["the dated 1:30am of Chicago, after the clocks go back", "resets Nov 1 at 1:30am (America/Chicago)", "2026-11-01T07:10:00.000Z", "2026-11-01T07:30:00.000Z"],
  ])("takes %s in the hour that the end of summer time repeats", (_case, form, now, resetsAt) => {
    expect(limitOf(`You've hit your 5-hour limit · ${form}`, Date.parse(now))).toEqual({ resetsAt });
  });

  it("takes the moment after the hour that the start of summer time skips, for a time in it", () => {
    const text = "You've hit your 5-hour limit · resets 2:30am (America/Chicago)";

    expect(limitOf(text, Date.parse("2026-03-08T07:00:00.000Z"))).toEqual({ resetsAt: "2026-03-08T08:30:00.000Z" });
  });

  it.each([
    "You've hit your session limit · resets 1pm (Mars/Olympus_Mons)",
    "You've hit your weekly limit · resets in 3 days",
    "You're out of extra usage",
  ])("gives no time for %s", (text) => {
    expect(limitOf(text)).toEqual({});
  });

  it("reads a long text with no closing parenthesis in linear time", () => {
    const text = `You've hit your session limit${" · resets 1pm (".repeat(20_000)}`;
    const start = performance.now();

    expect(limitOf(text)).toEqual({});
    expect(performance.now() - start).toBeLessThan(500);
  });

  it.each([1e13, -1e13, Number.MAX_VALUE])("takes the time of the text after a rejected payload with the time %d out of the range of a date", (resetsAt) => {
    const limits = watch();
    limits.update?.(rateLimit({ status: "rejected", resetsAt }));

    expect(limits.update?.(chunk(LIMIT_TEXT))).toEqual({ resetsAt: TEXT_TIME });
    expect(limits.failure(rejection(`Internal error: ${LIMIT_TEXT}`))).toEqual({ resetsAt: TEXT_TIME });
  });
});

describe("claudeLimits: failures", () => {
  it("gives a limit for a rate limit rejection with a limit text", () => {
    expect(watch().failure(rejection(`Internal error: ${LIMIT_TEXT}`))).toEqual({ resetsAt: TEXT_TIME });
  });

  it("takes the time of a rejected payload", () => {
    const limits = watch();
    limits.update?.(rateLimit({ status: "rejected", resetsAt: NOW / 1000 + 3600 }));

    expect(limits.failure(rejection(`Internal error: ${LIMIT_TEXT}`))).toEqual({ resetsAt: "2026-01-15T17:30:00.000Z" });
  });

  it("gives the limit with its reset time for the quota error of the adapter", () => {
    const error = new RequestError(-32003, LIMIT_TEXT, {
      resetsAt: TEXT_TIME,
      errorKind: "rate_limit",
      rateLimit: { status: "rejected", rateLimitType: "five_hour", resetsAt: Date.parse(TEXT_TIME) / 1000 },
    });

    expect(watch().failure(error)).toEqual({ resetsAt: TEXT_TIME });
  });

  it.each<[string, unknown]>([
    ["a rate limit rejection with another text", rejection("Internal error: Rate limited. Try again later.")],
    ["an overloaded rejection with a limit text", rejection(`Internal error: ${LIMIT_TEXT}`, { errorKind: "overloaded" })],
    ["a rejection with no data", new RequestError(-32603, `Internal error: ${LIMIT_TEXT}`)],
    ["an error that is not a rejection", new Error(LIMIT_TEXT)],
  ])("gives nothing for %s", (_case, error) => {
    expect(watch().failure(error)).toBeUndefined();
  });
});
