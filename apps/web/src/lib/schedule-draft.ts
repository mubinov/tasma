import type { Schedule, ScheduleChange, ScheduleDay, ScheduleInput } from "@tasma/protocol";
import type { AgentValues } from "./schedule-agent";
import { WEEK, WEEKDAYS } from "./schedule-text";
import { byOptionId } from "./use-chat-option-picks";

/** One time field. `key` names the field, because its text and its place can change. */
export type TimeDraft = { key: number; text: string };

/** The fields of the schedule dialog, as they show them. The days are in week order. */
export type ScheduleDraft = AgentValues & {
  name: string;
  prompt: string;
  days: readonly ScheduleDay[];
  times: readonly TimeDraft[];
};

/** `invalid` is also an empty time. */
export type TimeError = "invalid" | "repeated";

/** By the key of the field. */
export type TimeErrors = ReadonlyMap<number, TimeError>;

export type DraftErrors = { name: boolean; prompt: boolean; days: boolean; times: TimeErrors };

export const NO_ERRORS: DraftErrors = { name: false, prompt: false, days: false, times: new Map() };

export function weekOrder(days: readonly ScheduleDay[]): ScheduleDay[] {
  return WEEK.map(({ day }) => day).filter((day) => days.includes(day));
}

export function newDraft(): ScheduleDraft {
  return { name: "", prompt: "", days: WEEKDAYS, times: [{ key: 0, text: "09:00" }], agent: null, options: {} };
}

export function draftOfSchedule({ name, prompt, days, times, agent, options }: Schedule): ScheduleDraft {
  return {
    name,
    prompt,
    days: weekOrder(days),
    times: times.toSorted().map((text, key) => ({ key, text })),
    agent: agent ?? null,
    options: options ?? {},
  };
}

/** The text with no spaces at its ends and with two digits for the hour: "9:00" gives "09:00". */
export function normalTime(text: string): string {
  return text.trim().replace(/^\d:/u, "0$&");
}

/** The time that the text gives, as `HH:MM`, or null. */
export function validTime(text: string): string | null {
  const time = normalTime(text);

  return /^(?:[01]\d|2[0-3]):[0-5]\d$/u.test(time) ? time : null;
}

export function normalDraft(draft: ScheduleDraft): ScheduleDraft {
  return { ...draft, times: draft.times.map(({ key, text }) => ({ key, text: normalTime(text) })) };
}

/** The keys of the fields whose valid time an earlier field has. */
function repeatedKeys({ times }: ScheduleDraft): number[] {
  const valid = times.map(({ text }) => validTime(text));

  return times
    .filter((_, index) => valid[index] !== null && valid.indexOf(valid[index]!) < index)
    .map(({ key }) => key);
}

export function draftErrors(draft: ScheduleDraft): DraftErrors {
  const repeated = repeatedKeys(draft);
  const times = new Map<number, TimeError>();

  for (const { key, text } of draft.times) {
    if (validTime(text) === null) {
      times.set(key, "invalid");
    } else if (repeated.includes(key)) {
      times.set(key, "repeated");
    }
  }
  return { name: draft.name.trim() === "", prompt: draft.prompt.trim() === "", days: draft.days.length === 0, times };
}

export function hasErrors({ name, prompt, days, times }: DraftErrors): boolean {
  return name || prompt || days || times.size > 0;
}

/** The errors after the focus left the field `key`. An empty field is not an error yet. */
export function leaveTime(draft: ScheduleDraft, key: number, errors: TimeErrors): TimeErrors {
  const next = new Map(errors);
  const text = draft.times.find((time) => time.key === key)?.text ?? "";

  if (validTime(text) === null && text.trim() !== "") {
    next.set(key, "invalid");
  }
  for (const repeated of repeatedKeys(draft)) {
    next.set(repeated, "repeated");
  }
  return next;
}

/** The errors that stay after the field `key` got another text or was removed. */
export function changeTime(draft: ScheduleDraft, key: number, errors: TimeErrors): TimeErrors {
  const repeated = repeatedKeys(draft);

  return new Map([...errors].filter(([field, error]) => (
    field !== key && (error === "invalid" || repeated.includes(field))
  )));
}

/** The times in ascending order. */
function sortedTimes({ times }: ScheduleDraft): string[] {
  return times.map(({ text }) => text).toSorted();
}

/** The input of a create, for a normal draft with no errors. */
export function scheduleInput(draft: ScheduleDraft): ScheduleInput {
  return {
    name: draft.name,
    prompt: draft.prompt,
    days: [...draft.days],
    times: sortedTimes(draft),
    enabled: true,
    ...(draft.agent === null ? {} : { agent: draft.agent }),
    ...(Object.keys(draft.options).length === 0 ? {} : { options: { ...draft.options } }),
  };
}

export type ScheduleField = "name" | "prompt" | "days" | "times" | "agent" | "options";

function sameAgent(left: AgentValues, right: AgentValues): boolean {
  const entries = Object.entries(left.options);

  return left.agent === right.agent
    && entries.length === Object.keys(right.options).length
    && entries.every(([id, value]) => byOptionId(right.options, id) === value);
}

/** The options go only with their agent, so they never reach another one that the file got in the meantime. */
function agentChange({ agent, options }: AgentValues): ScheduleChange {
  return agent === null ? { agent } : { agent, options: { ...options } };
}

/** The fields that differ from `first`, and those of `unsure`, whose saved value is not known. */
export function scheduleChange(
  first: ScheduleDraft,
  draft: ScheduleDraft,
  unsure: ReadonlySet<ScheduleField> = new Set(),
): ScheduleChange {
  const times = sortedTimes(draft);

  return {
    ...(draft.name !== first.name || unsure.has("name") ? { name: draft.name } : {}),
    ...(draft.prompt !== first.prompt || unsure.has("prompt") ? { prompt: draft.prompt } : {}),
    ...(draft.days.join() !== first.days.join() || unsure.has("days") ? { days: [...draft.days] } : {}),
    ...(times.join() !== sortedTimes(first).join() || unsure.has("times") ? { times } : {}),
    ...(!sameAgent(first, draft) || unsure.has("agent") ? agentChange(draft) : {}),
  };
}

/** Whether a cancel would lose something. */
export function isChanged(first: ScheduleDraft, draft: ScheduleDraft): boolean {
  return Object.keys(scheduleChange(first, draft)).length > 0;
}
