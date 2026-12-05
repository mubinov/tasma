// The usage limits of Claude: the limit text that the adapter sends as a
// message, the rejection of a prompt that a limit blocks, and the time at
// which the limit ends.

import { RequestError } from "@agentclientprotocol/sdk";
import type { AcpObject, ChatLimit } from "@tasma/protocol";
import type { LimitWatch } from "./adapter.js";
import { isRecord } from "./process.js";
import { MONTHS, resetInstant } from "./reset-time.js";

/** `USAGE_LIMIT_ERROR_PREFIXES` of `@anthropic-ai/claude-agent-sdk` 0.3.293. */
export const USAGE_LIMIT_PREFIXES: readonly string[] = [
  "You've hit your",
  "You've reached your",
  "You're out of usage credits",
  "Your org is out of usage · add funds to continue",
  "Your org is out of usage · contact your admin",
  "Your seat type doesn't include usage credits",
  "Your seat type doesn't include usage",
  "Your usage allocation has been disabled by your admin",
  "Your group's usage limit is set to $0",
  "Fable 5 requires usage credits",
  "You're out of extra usage",
  "Your seat type doesn't include extra usage",
];

const OUTPUT: ReadonlySet<unknown> = new Set(["agent_message_chunk", "agent_thought_chunk", "tool_call"]);

/**
 * For example `resets 6:20pm (Europe/Paris)` or `resets Nov 10 at 5am (Europe/Paris)`.
 * The bound of the zone keeps the scan of a long text linear.
 */
const RESET_TEXT = new RegExp(
  `resets (?:(${MONTHS.join("|")}) ([1-9]|[12]\\d|3[01]) at )?(1[0-2]|[1-9])(?::([0-5]\\d))?(am|pm) \\(([^()\\s]{1,64})\\)`,
);

function isLimitText(text: string): boolean {
  return USAGE_LIMIT_PREFIXES.some((prefix) => text.startsWith(prefix));
}

/** The model text of the adapter has message ids of the form `msg_…`, its own limit text a UUID. */
function limitText(update: AcpObject): string | undefined {
  const { content, messageId } = update;
  if (update.sessionUpdate !== "agent_message_chunk" || typeof messageId !== "string" || messageId.startsWith("msg_")) {
    return undefined;
  }
  if (!isRecord(content) || content.type !== "text" || typeof content.text !== "string") return undefined;
  return isLimitText(content.text) ? content.text : undefined;
}

function fromSubagent(update: AcpObject): boolean {
  const meta = update._meta;
  return isRecord(meta) && isRecord(meta.claudeCode) && typeof meta.claudeCode.parentToolUseId === "string";
}

/**
 * The first moment after `now` at which the clock of the zone of the text
 * shows its time, on its day when it names one.
 */
function textResetsAt(text: string, now: number): string | undefined {
  const match = RESET_TEXT.exec(text);
  if (match === null) return undefined;
  const [, monthName, dayOfMonth, hour, minute, half, zone] = match;
  const date = monthName === undefined ? {} : { month: MONTHS.indexOf(monthName) + 1, day: Number(dayOfMonth) };
  const hours = (Number(hour) % 12) + (half === "pm" ? 12 : 0);
  return resetInstant(zone!, { ...date, hour: hours, minute: Number(minute ?? 0) }, now);
}

/**
 * The reset time of a rejected `_claude/rateLimit` payload, in Unix seconds, when it is later than `now`.
 * A time out of the range of a date gives an invalid date, which is not later.
 */
function payloadResetsAt(payload: Record<string, unknown> | undefined, now: number): string | undefined {
  if (payload?.status !== "rejected" || typeof payload.resetsAt !== "number") return undefined;
  const resetsAt = new Date(payload.resetsAt * 1000);
  return resetsAt.getTime() > now ? resetsAt.toISOString() : undefined;
}

/** `now` is for the tests alone. */
export function claudeLimits(now: () => number = Date.now): LimitWatch {
  let payload: Record<string, unknown> | undefined;

  function limitOf(text: string): ChatLimit {
    const at = now();
    const resetsAt = payloadResetsAt(payload, at) ?? textResetsAt(text, at);
    return resetsAt === undefined ? {} : { resetsAt };
  }

  return {
    update(update) {
      if (update.sessionUpdate === "usage_update") {
        const meta = update._meta;
        if (isRecord(meta) && isRecord(meta["_claude/rateLimit"])) payload = meta["_claude/rateLimit"];
        return undefined;
      }
      if (fromSubagent(update) || !OUTPUT.has(update.sessionUpdate)) return undefined;
      const text = limitText(update);
      return text === undefined ? "output" : limitOf(text);
    },
    failure(error) {
      if (!(error instanceof RequestError) || !isRecord(error.data) || error.data.errorKind !== "rate_limit") return undefined;
      const text = error.message.replace(/^Internal error: /, "");
      return isLimitText(text) ? limitOf(text) : undefined;
    },
  };
}
