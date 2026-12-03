import { describe, expect, it } from "vitest";
import { chatActivityText, type ChatActivity, type ChatActivityText } from "../../src/lib/chat-activity";
import { atSeq } from "../chat-fixtures";

describe("chatActivityText", () => {
  const LAST = Date.parse(atSeq(9));

  function activity(fields: Partial<ChatActivity> = {}): ChatActivity {
    return { tools: undefined, lastAt: atSeq(9), reasoning: false, ...fields };
  }

  function tools(count: number): ChatActivity {
    return activity({ tools: { count, title: "pnpm test", startedAt: atSeq(9) } });
  }

  /** The text of a line with no running tool. */
  function only(lead: string): ChatActivityText {
    return { lead, title: "", tail: "" };
  }

  it("names one running tool, with no time before 5 s", () => {
    expect(chatActivityText(tools(1), undefined, LAST + 4_999)).toEqual({ lead: "Running:", title: "pnpm test", tail: "" });
  });

  it("names the newest of several running tools and counts the others, with no time before 5 s", () => {
    expect(chatActivityText(tools(2), undefined, LAST)).toEqual({ lead: "Running 2 tools:", title: "pnpm test", tail: "and 1 more" });
    expect(chatActivityText(tools(3), undefined, LAST)).toEqual({ lead: "Running 3 tools:", title: "pnpm test", tail: "and 2 more" });
  });

  it("adds the time since the start of the newest running tool from 5 s on", () => {
    expect(chatActivityText(tools(1), undefined, LAST + 5_000)).toEqual({ lead: "Running:", title: "pnpm test", tail: "· 5s" });
    expect(chatActivityText(tools(2), undefined, LAST + 75_000))
      .toEqual({ lead: "Running 2 tools:", title: "pnpm test", tail: "and 1 more · 1m" });
  });

  it("shows a running tool also after a pause, and while the last part is reasoning", () => {
    const tool = { count: 1, title: "pnpm test", startedAt: atSeq(5) };

    expect(chatActivityText(activity({ tools: tool, reasoning: true }), undefined, LAST + 10_000))
      .toEqual({ lead: "Running:", title: "pnpm test", tail: "· 14s" });
  });

  it("says Working with the time since the last entry from 5 s on, also while the last part is reasoning", () => {
    expect(chatActivityText(activity(), undefined, LAST + 5_000)).toEqual(only("Working · 5s"));
    expect(chatActivityText(activity({ reasoning: true }), undefined, LAST + 12_500)).toEqual(only("Working · 12s"));
  });

  it("says Thinking while the last part is reasoning, before 5 s", () => {
    expect(chatActivityText(activity({ reasoning: true }), undefined, LAST + 4_999)).toEqual(only("Thinking"));
  });

  it("gives no text in any other case before 5 s", () => {
    expect(chatActivityText(activity(), undefined, LAST + 4_999)).toEqual(only(""));
  });

  it("counts a message with no activity from the start, from 5 s on", () => {
    expect(chatActivityText(undefined, LAST, LAST + 4_999)).toEqual(only(""));
    expect(chatActivityText(undefined, LAST, LAST + 5_000)).toEqual(only("Working · 5s"));
  });

  it("gives no text with no activity and no start", () => {
    expect(chatActivityText(undefined, undefined, LAST)).toEqual(only(""));
  });

  it.each([
    [5_000, "5s"],
    [59_999, "59s"],
    [60_000, "1m"],
    [119_999, "1m"],
    [120_000, "2m"],
    [3_599_999, "59m"],
    [3_600_000, "1h 0m"],
    [3_900_000, "1h 5m"],
  ])("gives %i ms as %s", (ms, time) => {
    expect(chatActivityText(undefined, LAST, LAST + ms)).toEqual(only(`Working · ${time}`));
  });
});
