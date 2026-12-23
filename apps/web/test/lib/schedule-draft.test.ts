import type { Schedule } from "@tasma/protocol";
import { describe, expect, it } from "vitest";
import {
  changeTime,
  draftErrors,
  draftOfSchedule,
  hasErrors,
  isChanged,
  newDraft,
  NO_ERRORS,
  normalDraft,
  normalTime,
  scheduleChange,
  scheduleInput,
  leaveTime,
  validTime,
  weekOrder,
  type ScheduleDraft,
  type TimeError,
} from "../../src/lib/schedule-draft";

const SAVED: Schedule = {
  tag: "SHOP",
  id: 4,
  name: "Sort new issues",
  prompt: "Read the new issues",
  days: ["fri", "mon"],
  times: ["18:00", "09:00"],
  enabled: false,
  agent: "codex",
  options: { model: "sample" },
};

/** A draft with no error, with the given times under the keys 0, 1, 2. */
function draft(times: string[], changes: Partial<ScheduleDraft> = {}): ScheduleDraft {
  return {
    name: "Sort new issues",
    prompt: "Read the new issues",
    days: ["mon"],
    times: times.map((text, key) => ({ key, text })),
    agent: null,
    options: {},
    ...changes,
  };
}

function timeErrors(times: string[]): [number, TimeError][] {
  return [...draftErrors(draft(times)).times];
}

describe("the start values", () => {
  it("of a new schedule are each weekday at 09:00 with no name and no prompt", () => {
    expect(newDraft()).toEqual({
      name: "",
      prompt: "",
      days: ["mon", "tue", "wed", "thu", "fri"],
      times: [{ key: 0, text: "09:00" }],
      agent: null,
      options: {},
    });
  });

  it("of an edit are the saved values, with the days in week order and the times in ascending order", () => {
    expect(draftOfSchedule(SAVED)).toEqual({
      name: "Sort new issues",
      prompt: "Read the new issues",
      days: ["mon", "fri"],
      times: [{ key: 0, text: "09:00" }, { key: 1, text: "18:00" }],
      agent: "codex",
      options: { model: "sample" },
    });
  });

  it("of an edit are the default agent and no options when the schedule has none", () => {
    const { tag, id, name, prompt, days, times, enabled } = SAVED;

    expect(draftOfSchedule({ tag, id, name, prompt, days, times, enabled })).toMatchObject({
      agent: null,
      options: {},
    });
  });
});

describe("a time", () => {
  it.each([
    ["09:00", "09:00"],
    ["9:00", "09:00"],
    ["  9:00 ", "09:00"],
    ["9:5", "09:5"],
    ["", ""],
    ["   ", ""],
    ["noon", "noon"],
    ["123:00", "123:00"],
  ])("%j becomes %j", (text, normal) => {
    expect(normalTime(text)).toBe(normal);
  });

  it.each([
    ["00:00", "00:00"],
    ["23:59", "23:59"],
    ["17:42", "17:42"],
    ["9:00", "09:00"],
    [" 09:00 ", "09:00"],
    ["24:00", null],
    ["12:60", null],
    ["9:5", null],
    ["09.00", null],
    ["0900", null],
    ["", null],
  ])("%j is the valid time %j", (text, time) => {
    expect(validTime(text)).toBe(time);
  });

  it("is normal in each field of a normal draft, and the other values stay as typed", () => {
    expect(normalDraft(draft([" 9:00", "noon "], { name: " a ", prompt: " b\n" }))).toEqual(
      draft(["09:00", "noon"], { name: " a ", prompt: " b\n" }),
    );
  });
});

describe("the errors at Create and Save", () => {
  it("are none for a complete draft", () => {
    expect(draftErrors(draft(["00:00", "23:59"]))).toEqual(NO_ERRORS);
    expect(hasErrors(draftErrors(draft(["09:00"])))).toBe(false);
  });

  it.each<[string, Partial<ScheduleDraft>, object]>([
    ["no name", { name: "" }, { name: true }],
    ["a name of spaces", { name: " \t" }, { name: true }],
    ["no prompt", { prompt: "" }, { prompt: true }],
    ["a prompt of spaces", { prompt: " \n " }, { prompt: true }],
    ["no day", { days: [] }, { days: true }],
  ])("name %s", (_, changes, error) => {
    const errors = draftErrors(draft(["09:00"], changes));

    expect(errors).toEqual({ ...NO_ERRORS, ...error });
    expect(hasErrors(errors)).toBe(true);
  });

  it.each<[string, string[], [number, TimeError][]]>([
    ["an empty time", ["09:00", ""], [[1, "invalid"]]],
    ["a time after the end of the day", ["24:00"], [[0, "invalid"]]],
    ["one digit for the minutes", ["9:5"], [[0, "invalid"]]],
    ["the same time two times, on the later field", ["09:00", "10:00", "09:00"], [[2, "repeated"]]],
    ["the same time in another form", ["9:00", "09:00"], [[1, "repeated"]]],
    ["the same time three times", ["09:00", "09:00", "09:00"], [[1, "repeated"], [2, "repeated"]]],
    ["two empty times, each as not valid", ["", ""], [[0, "invalid"], [1, "invalid"]]],
  ])("name %s", (_, times, errors) => {
    expect(timeErrors(times)).toEqual(errors);
    expect(hasErrors(draftErrors(draft(times)))).toBe(true);
  });
});

describe("the errors when the focus leaves a time", () => {
  it("name a time that is not valid, and not an empty one", () => {
    expect([...leaveTime(draft(["9:5"]), 0, new Map())]).toEqual([[0, "invalid"]]);
    expect([...leaveTime(draft(["  "]), 0, new Map())]).toEqual([]);
  });

  it("do not name another field that is not valid", () => {
    expect([...leaveTime(draft(["9:5", "10:00"]), 1, new Map())]).toEqual([]);
  });

  it("give the later field the error of a repeated time, also when the focus leaves the earlier one", () => {
    expect([...leaveTime(draft(["09:00", "09:00"]), 0, new Map())]).toEqual([[1, "repeated"]]);
    expect([...leaveTime(draft(["09:00", "09:00"]), 1, new Map())]).toEqual([[1, "repeated"]]);
  });

  it("keep the errors of the other fields", () => {
    expect([...leaveTime(draft(["", "9:5"]), 1, new Map([[0, "invalid"]]))]).toEqual([[0, "invalid"], [1, "invalid"]]);
  });

  it("are the same for a field that was removed", () => {
    expect([...leaveTime(draft(["09:00"]), 7, new Map())]).toEqual([]);
  });
});

describe("a change of the times", () => {
  const REPEATED = new Map<number, TimeError>([[1, "repeated"]]);

  it("removes the error of the changed field", () => {
    expect([...changeTime(draft(["9:5", ""]), 0, new Map([[0, "invalid"], [1, "invalid"]]))]).toEqual([[1, "invalid"]]);
  });

  it("removes the error of a repeated time when the other time changed or was removed", () => {
    expect([...changeTime(draft(["09:0", "09:00"]), 0, REPEATED)]).toEqual([]);
    expect([...changeTime({ ...draft([]), times: [{ key: 1, text: "09:00" }] }, 0, REPEATED)]).toEqual([]);
  });

  it("keeps the error of a time that an earlier field still has", () => {
    const errors = new Map<number, TimeError>([[1, "repeated"], [2, "repeated"]]);

    expect([...changeTime(draft(["10:00", "09:00", "09:00"]), 0, errors)]).toEqual([[2, "repeated"]]);
  });
});

it("puts selected days in week order", () => {
  expect(weekOrder(["sun", "wed", "mon"])).toEqual(["mon", "wed", "sun"]);
});

it("creates a schedule that is on, with the days and the times in order and the text as typed", () => {
  expect(scheduleInput(draft(["18:00", "09:00"], { name: " Sort ", prompt: "a\n", days: ["mon", "fri"] }))).toEqual({
    name: " Sort ",
    prompt: "a\n",
    days: ["mon", "fri"],
    times: ["09:00", "18:00"],
    enabled: true,
  });
});

it.each<[string, Partial<ScheduleDraft>, object]>([
  ["no agent and no options for the default agent", {}, {}],
  ["the agent alone when it has no options", { agent: "codex" }, { agent: "codex" }],
  ["the agent and its options", { agent: "codex", options: { model: "sample" } }, { agent: "codex", options: { model: "sample" } }],
])("creates a schedule with %s", (_, changes, sent) => {
  const { agent, options } = scheduleInput(draft(["09:00"], changes));

  expect(scheduleInput(draft(["09:00"], changes))).toEqual({ ...scheduleInput(draft(["09:00"])), ...sent });
  expect({ agent, options }).toEqual({ agent: undefined, options: undefined, ...sent });
});

describe("an edit", () => {
  const first = draftOfSchedule(SAVED);

  it.each<[string, Partial<ScheduleDraft>, object]>([
    ["the name", { name: "Sort" }, { name: "Sort" }],
    ["the prompt", { prompt: "Read" }, { prompt: "Read" }],
    ["the days", { days: ["mon"] }, { days: ["mon"] }],
    ["the times", { times: [{ key: 0, text: "20:00" }, { key: 1, text: "18:00" }] }, { times: ["18:00", "20:00"] }],
    ["a time less", { times: [{ key: 0, text: "09:00" }] }, { times: ["09:00"] }],
  ])("sends only %s when nothing else differs", (_, changes, change) => {
    expect(scheduleChange(first, { ...first, ...changes })).toEqual(change);
    expect(isChanged(first, { ...first, ...changes })).toBe(true);
  });

  it("has no difference for the same values, also in another order", () => {
    const same = { ...first, times: first.times.toReversed() };

    expect(scheduleChange(first, first)).toEqual({});
    expect(scheduleChange(first, same)).toEqual({});
    expect(isChanged(first, same)).toBe(false);
  });

  it("sends also a named field that has no difference, with its value", () => {
    expect(scheduleChange(first, { ...first, prompt: "Read" }, new Set(["times", "prompt"]))).toEqual({
      prompt: "Read",
      times: ["09:00", "18:00"],
    });
    expect(scheduleChange(first, first, new Set(["name", "days"]))).toEqual({ name: first.name, days: first.days });
  });

  it.each<[string, Partial<ScheduleDraft>, object]>([
    ["agent: null for the default agent", { agent: null, options: {} }, { agent: null }],
    ["another agent with no options", { agent: "claude", options: {} }, { agent: "claude", options: {} }],
    ["the agent also when only an option differs", { options: { model: "other" } }, { agent: "codex", options: { model: "other" } }],
    ["the whole map when an option was added", { options: { model: "sample", mode: "auto" } }, { agent: "codex", options: { model: "sample", mode: "auto" } }],
    ["an empty map when the last option was removed", { options: {} }, { agent: "codex", options: {} }],
  ])("sends %s", (_, changes, change) => {
    expect(scheduleChange(first, { ...first, ...changes })).toEqual(change);
    expect(isChanged(first, { ...first, ...changes })).toBe(true);
  });

  it("has no difference for the same options in another order", () => {
    const two = { ...first, options: { model: "sample", mode: "auto" } };

    expect(scheduleChange(two, { ...two, options: { mode: "auto", model: "sample" } })).toEqual({});
  });

  it("sends the saved agent and options again when their saved value is not known", () => {
    expect(scheduleChange(first, first, new Set(["agent", "options"]))).toEqual({ agent: "codex", options: { model: "sample" } });
  });

  it("differs by an empty time that was added", () => {
    expect(isChanged(first, { ...first, times: [...first.times, { key: 2, text: "" }] })).toBe(true);
  });
});
