import { isAgentReady, type AcpObject, type AgentOptions, type ChatAgent, type SetupStatus } from "@tasma/protocol";
import { chatOptions } from "./chat-fold";
import { chatAgentName, chatPickerOptions, pickerGoneWords, type PickerOption } from "./chat-messages";
import { byOptionId } from "./use-chat-option-picks";
import { lineOptions } from "./use-new-chat-option-picks";

/** The agent of a schedule, `null` for the default agent, and the value of each of its options, by option id. */
export type AgentValues = { agent: ChatAgent | null; options: Readonly<Record<string, string>> };

export type AgentField = {
  option: PickerOption;
  /** The selected value, or null for the default one. */
  value: string | null;
  /** The agent does not offer the value. */
  invalid: boolean;
};

/** The fields that show. */
export type AgentFields = { model: AgentField | undefined; effort: AgentField | undefined };

/** The new values, and what a screen reader hears about a value that went away. */
export type AgentPick = { values: AgentValues; words: string | null };

const NO_FIELDS: AgentFields = { model: undefined, effort: undefined };

function pickerOptions(options: readonly (AcpObject | null)[]): PickerOption[] {
  return chatPickerOptions({ options: chatOptions(options) });
}

function fieldOf(option: PickerOption | undefined, { options }: AgentValues): AgentField | undefined {
  if (option === undefined) {
    return undefined;
  }
  const value = byOptionId(options, option.id) ?? null;

  return { option, value, invalid: value !== null && !option.values.some((one) => one.value === value) };
}

/** The fields for the last read list, which can be the one of another agent. */
export function agentFields(values: AgentValues, lists: AgentOptions | undefined): AgentFields {
  if (lists?.agent !== values.agent) {
    return NO_FIELDS;
  }
  const line = lineOptions(
    pickerOptions(lists.options),
    lists.efforts,
    (option) => byOptionId(values.options, option.id) ?? option.current,
  );
  const fieldIn = (category: PickerOption["category"]) => fieldOf(line.find((one) => one.category === category), values);
  const model = fieldIn("model");

  return { model, effort: model?.invalid === true ? undefined : fieldIn("thought_level") };
}

/** The error of a value that the agent does not offer, or null. Only one field can have it at a time. */
export function agentErrorText({ agent }: AgentValues, { model, effort }: AgentFields): string | null {
  const field = [model, effort].find((one) => one?.invalid);
  if (agent === null || field === undefined) {
    return null;
  }

  return `${chatAgentName(agent)} does not offer this ${field === model ? "model" : "effort"} anymore. Select another one.`;
}

export function noModelsText(agent: ChatAgent, options: AgentValues["options"]): string {
  const rest = Object.keys(options).length > 0
    ? "The saved options stay."
    : "The scheduled task uses the default model and effort.";

  return `Tasma does not have the models of ${chatAgentName(agent)} yet. ${rest}`;
}

/** The ready agents and the selected one, in the order of the setup status. */
export function agentChoices(status: SetupStatus | undefined, selected: ChatAgent | null): ChatAgent[] {
  const choices = (status?.agents ?? [])
    .filter((entry) => isAgentReady(entry) || entry.agent === selected)
    .map(({ agent }) => agent);

  return selected === null || choices.includes(selected) ? choices : [...choices, selected];
}

function without(options: AgentValues["options"], ids: readonly string[]): Record<string, string> {
  return Object.fromEntries(Object.entries(options).filter(([id]) => !ids.includes(id)));
}

function withValue(options: AgentValues["options"], id: string, value: string | null): Record<string, string> {
  return value === null ? without(options, [id]) : { ...options, [id]: value };
}

/** The id of the effort option of each model: a model can send another one, or none. */
function effortIds({ options, efforts = [] }: AgentOptions): string[] {
  return [options, ...efforts.map(({ option }) => [option])]
    .flatMap(pickerOptions)
    .filter(({ category }) => category === "thought_level")
    .map(({ id }) => id);
}

export function pickAgent(values: AgentValues, agent: ChatAgent | null): AgentPick {
  if (agent === values.agent) {
    return { values, words: null };
  }

  return {
    values: { agent, options: {} },
    words: Object.keys(values.options).length > 0 ? "Model and effort are back to the default." : null,
  };
}

/** A pick in the model field, which shows. */
export function pickModel(values: AgentValues, lists: AgentOptions, model: string | null): AgentPick {
  const { option, value } = agentFields(values, lists).model!;
  if (model === value) {
    return { values, words: null };
  }

  const options = withValue(values.options, option.id, model);
  const { effort } = agentFields({ ...values, options }, lists);
  const kept = effort === undefined || effort.invalid ? null : effort.value;
  const ids = effortIds(lists);
  const lost = kept === null && ids.some((id) => byOptionId(options, id) !== undefined);
  const next = without(options, ids);

  return {
    values: { ...values, options: kept === null ? next : withValue(next, effort!.option.id, kept) },
    words: lost ? (effort === undefined ? pickerGoneWords("Effort") : "Effort: Default effort.") : null,
  };
}

/** A pick in the effort field, which shows. */
export function pickEffort(values: AgentValues, lists: AgentOptions, effort: string | null): AgentPick {
  const { option } = agentFields(values, lists).effort!;

  return { values: { ...values, options: withValue(values.options, option.id, effort) }, words: null };
}
