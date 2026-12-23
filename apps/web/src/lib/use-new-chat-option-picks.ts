import type { AgentEffort, ChatAgent } from "@tasma/protocol";
import { useState } from "react";
import { chatOptions } from "./chat-fold";
import {
  chatOptionValueName,
  chatOptionWords,
  chatPicker,
  chatPickerOptions,
  pickerGoneWords,
  type PickerOption,
} from "./chat-messages";
import { byOptionId, hiddenValues } from "./use-chat-option-picks";

/** A picker of the line of New chat. */
export type NewChatOption = {
  /** The option with the shown value as `current`. */
  shown: PickerOption;
  /** The option as the list gives it, with the start value as `current`. */
  listed: PickerOption;
  /** The values of the option that are not offered. */
  hidden: readonly string[];
  /** While true, a pick of the shown value is a pick of the user. */
  pickShown: boolean;
};

export type SpokenWords = { words: readonly string[] };

type Efforts = readonly AgentEffort[];

export type NewChatOptionPicksInput = {
  /** The agent of the list, or undefined while it is not known: then the hook gives no pickers. */
  agent: ChatAgent | undefined;
  /**
   * The config options of the last list that a read gave for `agent`, with the
   * effort option of the start model, or undefined while no read has given one.
   */
  configOptions: readonly unknown[] | undefined;
  /** The effort option, or null, of each model that the agent has used, from the same read. */
  efforts: Efforts | undefined;
  /** The options that the start that waits sent, or null while no start waits. */
  sent: Readonly<Record<string, string>> | null;
};

export type NewChatOptionPicks = {
  /** The pickers of the line, in the order of `chatPickerOptions`. */
  options: readonly NewChatOption[];
  /**
   * The words for the last change of the pickers that the user did not pick
   * in that picker: the picks that a change of the list dropped, or the
   * effort after a model pick.
   */
  spoken: SpokenWords | null;
  /**
   * Each shown value that differs from its start value, and an effort that
   * the user picked, by option id, or undefined with none.
   */
  changed: Readonly<Record<string, string>> | undefined;
  pick: (option: NewChatOption, value: string) => void;
};

/** A pick of the user, with the names to announce it by when a change of the list drops it. */
type OptionPick = { value: string; valueName: string; optionName: string };

type Picks = ReadonlyMap<string, OptionPick>;

const EFFORT_NAME = chatPicker("thought_level").name;

function isEffort({ category }: PickerOption): boolean {
  return category === "thought_level";
}

function offers(option: PickerOption, hidden: readonly string[], value: string): boolean {
  return !hidden.includes(value) && option.values.some((one) => one.value === value);
}

/** The effort option that the agent sent with `model`, or none for a model that sent none or that it does not know. */
function learnedEffort(efforts: Efforts | undefined, model: string): PickerOption | undefined {
  const learned = efforts?.find((one) => one.model === model)?.option;
  return chatPickerOptions({ options: chatOptions([learned]) }).find(isEffort);
}

/**
 * The options of the line for the shown values that `shownOf` gives. The
 * effort is the one of the list while the shown model is the start model,
 * else the learned effort of the shown model.
 */
export function lineOptions(
  listOptions: readonly PickerOption[],
  efforts: Efforts | undefined,
  shownOf: (option: PickerOption) => string,
): PickerOption[] {
  const model = listOptions.find(({ category }) => category === "model");
  const effort = model === undefined || shownOf(model) === model.current
    ? listOptions.find(isEffort)
    : learnedEffort(efforts, shownOf(model));
  const line = listOptions.filter((option) => !isEffort(option));
  return effort === undefined ? line : [...line, effort];
}

/** With no list, a pick is named by its ids. */
function sentPicks(sent: Readonly<Record<string, string>>, line: readonly PickerOption[]): Picks {
  return new Map(Object.entries(sent).map(([configId, value]) => {
    const option = line.find(({ id }) => id === configId);
    const pick = option === undefined
      ? { value, valueName: value, optionName: configId }
      : { value, valueName: chatOptionValueName(option, value), optionName: chatPicker(option.category).name };
    return [configId, pick];
  }));
}

/** What a screen reader hears about a pick that a change of the list dropped. */
function droppedWords(pick: OptionPick, now: NewChatOption | undefined): string {
  if (now === undefined) {
    return pickerGoneWords(pick.optionName);
  }
  return `${pick.valueName} is not offered anymore. ${chatOptionWords(now.listed, now.listed.current)}.`;
}

/**
 * What a model pick does to the effort, from the Effort picker `before` it to
 * `after` it: whether it drops `picked`, the effort pick of the user, and the
 * words to say.
 */
function effortAfterModelPick(
  picked: OptionPick | undefined,
  before: NewChatOption | undefined,
  after: NewChatOption | undefined,
): { drop: boolean; words: string[] } {
  if (after === undefined) {
    return { drop: true, words: before === undefined ? [] : [pickerGoneWords(EFFORT_NAME)] };
  }
  if (picked !== undefined) {
    const drop = !offers(after.listed, after.hidden, picked.value);
    return { drop, words: drop ? [droppedWords(picked, after)] : [] };
  }
  if (before?.shown.current === after.shown.current) {
    return { drop: false, words: [] };
  }
  return { drop: false, words: [`${chatOptionWords(after.listed, after.shown.current)}.`] };
}

/** The list that the picks were last checked against. */
type Checked = { configOptions: readonly unknown[] | undefined; efforts: Efforts | undefined };

const NOT_CHECKED: Checked = { configOptions: undefined, efforts: undefined };

/**
 * The pickers of New chat. The shown value of an option is, while a start
 * waits, the value that it sent or the start value; else an offered pick of
 * the user, or the start value. An effort pick stays also when it is the start
 * value, as the start value of a model other than the start model is a guess.
 * A change of the list drops each pick that it does not offer, but only after
 * the wait: the start has sent its picks. A change of the agent drops every
 * pick and says nothing.
 */
export function useNewChatOptionPicks(
  { agent, configOptions, efforts, sent }: NewChatOptionPicksInput,
): NewChatOptionPicks {
  const listOptions = configOptions === undefined ? [] : chatPickerOptions({ options: chatOptions(configOptions) });
  // A view that mounts while a start waits takes the picks of that start, so a refused start keeps them.
  const [picks, setPicks] = useState<Picks>(() => (sent === null
    ? new Map()
    : sentPicks(sent, lineOptions(listOptions, efforts, (option) => byOptionId(sent, option.id) ?? option.current))));
  // No list has checked the picks of a start yet.
  const [checkedOn, setCheckedOn] = useState(sent === null ? { configOptions, efforts } : NOT_CHECKED);
  const [picksAgent, setPicksAgent] = useState(agent);
  const [spoken, setSpoken] = useState<SpokenWords | null>(null);

  function shownLine(shownPicks: Picks): NewChatOption[] {
    if (agent === undefined) {
      return [];
    }
    const hiddenOf = (option: PickerOption) => hiddenValues(agent, option.id);
    const shownOf = (option: PickerOption): string => {
      if (sent !== null) {
        return byOptionId(sent, option.id) ?? option.current;
      }
      const picked = shownPicks.get(option.id)?.value;
      return picked !== undefined && offers(option, hiddenOf(option), picked) ? picked : option.current;
    };
    return lineOptions(listOptions, efforts, shownOf).map((option) => ({
      shown: { ...option, current: shownOf(option) },
      listed: option,
      hidden: hiddenOf(option),
      pickShown: isEffort(option),
    }));
  }

  const options = shownLine(picks);
  const optionOf = (configId: string): NewChatOption | undefined =>
    options.find((option) => option.listed.id === configId);

  if (agent !== picksAgent) {
    setPicksAgent(agent);
    setPicks(new Map());
    setCheckedOn({ configOptions, efforts });
  } else if (sent === null && (checkedOn.configOptions !== configOptions || checkedOn.efforts !== efforts)) {
    setCheckedOn({ configOptions, efforts });
    const entries = [...picks];
    const lost = entries.filter(([configId, { value }]) => {
      const option = optionOf(configId);
      return option === undefined || !offers(option.listed, option.hidden, value);
    });
    if (lost.length > 0) {
      setPicks(new Map(entries.filter((entry) => !lost.includes(entry))));
      setSpoken({ words: lost.map(([configId, one]) => droppedWords(one, optionOf(configId))) });
    }
  }

  const changed = options
    .filter(({ shown, listed, pickShown }) =>
      shown.current !== listed.current || (pickShown && picks.get(listed.id)?.value === shown.current))
    .map(({ shown }): [string, string] => [shown.id, shown.current]);

  function pick({ listed, pickShown }: NewChatOption, value: string): void {
    const next = new Map(picks);
    if (value === listed.current && !pickShown) {
      next.delete(listed.id);
    } else {
      const optionName = chatPicker(listed.category).name;
      next.set(listed.id, { value, valueName: chatOptionValueName(listed, value), optionName });
    }
    if (listed.category === "model") {
      const effortOf = (line: readonly NewChatOption[]) => line.find((one) => isEffort(one.listed));
      const before = effortOf(options);
      const picked = before === undefined ? undefined : next.get(before.listed.id);
      const { drop, words } = effortAfterModelPick(picked, before, effortOf(shownLine(next)));
      if (drop && before !== undefined) {
        next.delete(before.listed.id);
      }
      if (words.length > 0) {
        setSpoken({ words });
      }
    }
    setPicks(next);
  }

  return { options, spoken, changed: changed.length === 0 ? undefined : Object.fromEntries(changed), pick };
}
