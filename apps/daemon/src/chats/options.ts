// The config options of the session of a chat: the rules of each agent, the
// values that a session gets as it opens and their order, and the files that
// keep a pick, the options of a new session and the command list of an agent
// in a project.

import type { SessionConfigOption } from "@agentclientprotocol/sdk";
import { chatRecordPath, projectChatRecordPath, TaskStoreError } from "@tasma/engine";
import type { AgentCommandsStore, AgentDefaultsRead, AgentDefaultsStore, AgentOptionsStore } from "@tasma/engine";
import { AGENT_OPTION_RULES, DAEMON_NAME, printable } from "@tasma/protocol";
import type { AcpObject, ChatAgent, ChatEvent, Diagnostic } from "@tasma/protocol";
import type { Publish } from "../events/feed.js";
import { causeOf } from "../http/failure.js";
import { GONE, isProjectChat } from "./registry.js";
import type { AnyLiveChat } from "./registry.js";

type OptionValues = Readonly<Record<string, readonly string[]>>;

/** `configId` comes from a client, so a name of an `Object.prototype` member must find nothing. */
function listed(values: OptionValues, configId: string, value: string): boolean {
  return Object.hasOwn(values, configId) && values[configId]!.includes(value);
}

export function isHidden(agent: ChatAgent, configId: string, value: string): boolean {
  return listed(AGENT_OPTION_RULES[agent].hidden, configId, value);
}

/** The refusal of the first hidden value in `options`, or `undefined` when it holds none. */
export function hiddenOption(agent: ChatAgent, options: Readonly<Record<string, string>>): string | undefined {
  const hidden = Object.entries(options).find(([configId, value]) => isHidden(agent, configId, value));
  return hidden && `the agent ${agent} offers no value "${hidden[1]}" for "${hidden[0]}"`;
}

function isUnsaved(agent: ChatAgent, configId: string, value: string): boolean {
  return listed(AGENT_OPTION_RULES[agent].unsaved, configId, value);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The values of a list of select entries. A stored list holds any JSON, so a part of another shape offers nothing. */
function valuesOf(entries: unknown): unknown[] {
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((entry) => {
    if (!isRecord(entry)) return [];
    if (!("group" in entry)) return [entry.value];
    return Array.isArray(entry.options) ? entry.options.filter(isRecord).map((one) => one.value) : [];
  });
}

/**
 * The option `configId` when it is a select that offers `value`. The options
 * are typed as any JSON object, as a stored list can hold one of any shape.
 */
export function offering<O extends AcpObject>(options: readonly O[], configId: string, value: string): O | undefined {
  const option = options.find((one) => one.id === configId);
  if (option?.type !== "select") return undefined;
  return valuesOf(option.options).includes(value) ? option : undefined;
}

/** The model of a list: the current value of its first select of category `model`. */
export function modelOf(options: readonly AcpObject[]): string | undefined {
  const value = options.find((option) => option.category === "model" && option.type === "select")?.currentValue;
  return typeof value === "string" ? value : undefined;
}

/** Whether the option is an effort option. The first one of a list is the effort of its model. */
export function isEffort(option: AcpObject): boolean {
  return option.category === "thought_level";
}

/** The first of `values` that is offered and not hidden, unless it is current. */
export function valueToSend(
  agent: ChatAgent,
  options: readonly AcpObject[],
  configId: string,
  values: readonly string[],
): string | undefined {
  for (const value of values) {
    const option = offering(options, configId, value);
    if (option === undefined || isHidden(agent, configId, value)) continue;
    return option.currentValue === value ? undefined : value;
  }
  return undefined;
}

/** Whether a value goes to the session: it is offered, not hidden, and not current. */
export function wanted(agent: ChatAgent, options: readonly AcpObject[], configId: string, value: string): boolean {
  return valueToSend(agent, options, configId, [value]) !== undefined;
}

/** A list of the options as the log keeps it: in the shape of the agent's own `config_option_update`. */
export function optionsEvent(configOptions: SessionConfigOption[]): ChatEvent {
  return { kind: "update", update: { sessionUpdate: "config_option_update", configOptions } };
}

/** The mode that a session opened in. */
function openedMode(options: readonly AcpObject[]): unknown {
  return options.find((option) => option.id === "mode")?.currentValue;
}

/**
 * Whether a session of claude opened in `auto` and cannot get `mode`, the mode
 * of the user: there is none, the session does not offer it, or it is hidden.
 * The session then gets `default`, so that the loss of a mode never turns off
 * permission requests.
 */
function autoInPlaceOf(agent: ChatAgent, options: readonly AcpObject[], mode: string | undefined): boolean {
  if (agent !== "claude" || openedMode(options) !== "auto") return false;
  return mode === undefined || isHidden(agent, "mode", mode) || offering(options, "mode", mode) === undefined;
}

type Pick = { configId: string; value: string };

/**
 * The options of the agent with category `model` go first: a change of the
 * model rebuilds the other options. Before them goes another mode for a session
 * that opened in `auto`: at a model with no Auto, Claude changes `auto` to
 * `acceptEdits` by itself, with a notice to the user.
 */
function applyOrder(agent: ChatAgent, options: SessionConfigOption[], step: PlanStep<Pick>): number {
  const { configId, picks, values } = step;
  const index = options.findIndex((option) => option.id === configId);
  if (index === -1) return Number.MAX_SAFE_INTEGER;
  if (options[index]!.category === "model") return -1;
  const leavesAuto = configId === "mode" && openedMode(options) === "auto"
    && valueToSend(agent, options, configId, [...picks.map((pick) => pick.value), ...values]) !== undefined;
  return leavesAuto ? -2 : index;
}

/** The step of one option for a session that opens: its waiting picks, and its values, highest layer first. */
export type PlanStep<P extends Pick> = { configId: string; picks: P[]; values: string[] };

/**
 * The steps for a session that just opened, one per option, in the order to
 * send them. The values of an option are its pick of the chat, its logged
 * value and its default, in that order. They go to the session only when it
 * takes none of the waiting picks of the option, and then the session gets the
 * first value that it takes.
 */
export function applyPlan<P extends Pick>(
  agent: ChatAgent,
  options: SessionConfigOption[],
  values: {
    defaults: Record<string, string>;
    logged: Readonly<Record<string, string>>;
    chosen: Record<string, string>;
    waiting: readonly P[];
  },
): PlanStep<P>[] {
  const steps = new Map<string, PlanStep<P>>();
  function stepOf(configId: string): PlanStep<P> {
    const step = steps.get(configId) ?? { configId, picks: [], values: [] };
    steps.set(configId, step);
    return step;
  }
  for (const pick of values.waiting) stepOf(pick.configId).picks.push(pick);
  for (const layer of [values.chosen, values.logged, values.defaults]) {
    for (const [configId, value] of Object.entries(layer)) stepOf(configId).values.push(value);
  }
  const order = (step: PlanStep<P>) => applyOrder(agent, options, step);
  return [...steps.values()].sort((one, other) => order(one) - order(other));
}

/** The logged values for a resumed session that opened with `options`, as `autoInPlaceOf` changes the mode. */
export function resumedValues(
  agent: ChatAgent,
  options: readonly AcpObject[],
  logged: Readonly<Record<string, string>>,
): Readonly<Record<string, string>> {
  if (logged.mode === undefined || !autoInPlaceOf(agent, options, logged.mode)) return logged;
  return { ...logged, mode: "default" };
}

/**
 * The defaults of the agent for a new session that opened with `options`, from
 * a read of the defaults file. A saved value that the rules leave unsaved goes
 * to `ignored`. While the read has no fault and holds no mode of claude,
 * unsaved values included, a session of claude that opened in the mode
 * `default` gets the start mode `auto`. Else `autoInPlaceOf` changes the
 * mode. Nothing writes these two modes to a file.
 */
export function startDefaults(
  agent: ChatAgent,
  options: readonly AcpObject[],
  read: AgentDefaultsRead,
): { defaults: Record<string, string>; ignored: Pick[] } {
  const saved = read.defaults[agent] ?? {};
  const defaults: Record<string, string> = {};
  const ignored: Pick[] = [];
  for (const [configId, value] of Object.entries(saved)) {
    if (isUnsaved(agent, configId, value)) {
      ignored.push({ configId, value });
    } else {
      defaults[configId] = value;
    }
  }
  const noneSaved = read.diagnostics.length === 0 && !Object.hasOwn(saved, "mode");
  if (noneSaved) {
    if (agent === "claude" && openedMode(options) === "default") defaults.mode = "auto";
  } else if (autoInPlaceOf(agent, options, defaults.mode)) {
    defaults.mode = "default";
  }
  return { defaults, ignored };
}

/** `options` with the current value of each option set to its default, where `wanted` takes the default. */
export function startOptions<O extends AcpObject>(
  agent: ChatAgent,
  options: readonly O[],
  defaults: Record<string, string>,
): O[] {
  const taken = Object.entries(defaults).filter(([configId, value]) => wanted(agent, options, configId, value));
  const start = new Map<unknown, string>(taken);
  return options.map((option) => {
    const value = start.get(option.id);
    return value === undefined || option.type !== "select" ? option : { ...option, currentValue: value };
  });
}

export type OptionFiles = {
  /**
   * `startDefaults` over the defaults file. A file that cannot be used, and
   * each ignored value, give a line on stderr.
   */
  defaultsOf(agent: ChatAgent, options: SessionConfigOption[]): Promise<Record<string, string>>;
  /**
   * Stores the options that a new session of the agent opened with, and
   * publishes `agent-options`. A failed write gives a line on stderr and
   * publishes nothing. Then it runs `learn` over the options. Resolves whether
   * the write of the options is done. Never rejects.
   */
  keep(agent: ChatAgent, options: SessionConfigOption[]): Promise<boolean>;
  /**
   * Stores the effort option of the model of a list of a session, or `null`
   * with no effort option, and publishes `agent-options`, when it differs from
   * the last value that this daemon wrote for that model. A list with no model
   * stores nothing. A failed write gives a line on stderr. Never rejects.
   */
  learn(agent: ChatAgent, options: readonly AcpObject[]): Promise<void>;
  /**
   * Stores the command list of the agent for the project, and publishes
   * `agent-commands` when the list changed. A failed write gives a line on
   * stderr, unless its refusal means that the chat is gone, and rejects.
   */
  keepCommands(tag: string, agent: ChatAgent, commands: Record<string, unknown>[]): Promise<void>;
  /**
   * Writes an accepted pick to the chat, and to the defaults of the agent
   * unless the rules leave it unsaved. Gives a diagnostic for each file that a
   * write missed. A written default publishes `agent-options`.
   */
  save(live: AnyLiveChat, configId: string, value: string): Promise<Diagnostic[]>;
};

export function optionFiles(options: {
  root?: string;
  defaults: AgentDefaultsStore;
  agentOptions: AgentOptionsStore;
  agentCommands: AgentCommandsStore;
  stderr: { write(text: string): unknown };
  publish?: Publish;
}): OptionFiles {
  const { root, defaults, agentOptions, agentCommands, stderr, publish } = options;

  function fileLine(path: string, message: string): void {
    stderr.write(`${DAEMON_NAME}: ${printable(`${path}: ${message}`)}\n`);
  }

  function recordPathOf(live: AnyLiveChat): string {
    const options = { project: live.tag, root };
    if (isProjectChat(live)) return projectChatRecordPath(options, live.chat.chat);
    return chatRecordPath(options, live.chat.task, live.chat.chat);
  }

  function notSaved(configId: string, value: string, where: string, path: string, error: unknown): Diagnostic {
    return {
      code: "option-not-saved",
      message: `the value "${value}" of "${configId}" is not saved ${where}: ${causeOf(error)}`,
      path,
    };
  }

  /** The JSON of the effort that a write of this daemon holds or held, by the JSON of the agent and the model. */
  const learned = new Map<string, string>();

  async function learn(agent: ChatAgent, options: readonly AcpObject[]): Promise<void> {
    const model = modelOf(options);
    if (model === undefined) return;
    const effort = options.find(isEffort) ?? null;
    const key = JSON.stringify([agent, model]);
    const value = JSON.stringify(effort);
    if (learned.get(key) === value) return;
    learned.set(key, value);
    let wrote = false;
    try {
      wrote = await agentOptions.saveEffort(agent, model, effort);
    } catch (error) {
      fileLine(agentOptions.path, `the effort of ${agent} for the model ${model} is not saved: ${causeOf(error)}`);
    }
    if (wrote) {
      publish?.({ kind: "agent-options", agent });
    } else if (learned.get(key) === value) {
      learned.delete(key);
    }
  }

  return {
    learn,
    async defaultsOf(agent, options) {
      const read = await defaults.read();
      for (const diagnostic of read.diagnostics) fileLine(defaults.path, diagnostic.message);
      const { defaults: own, ignored } = startDefaults(agent, options, read);
      for (const { configId, value } of ignored) {
        fileLine(defaults.path, `"${value}" of "${configId}" of ${agent} is not applied: this value is never a default`);
      }
      return own;
    },

    async keep(agent, options) {
      let kept = true;
      try {
        await agentOptions.save(agent, options);
      } catch (error) {
        fileLine(agentOptions.path, `the options of ${agent} are not saved: ${causeOf(error)}`);
        kept = false;
      }
      if (kept) publish?.({ kind: "agent-options", agent });
      await learn(agent, options);
      return kept;
    },

    async keepCommands(tag, agent, commands) {
      let changed;
      try {
        changed = await agentCommands.save(tag, agent, commands);
      } catch (error) {
        if (!(error instanceof TaskStoreError && GONE.has(error.code))) {
          fileLine(agentCommands.path(tag), `the commands of ${agent} are not saved: ${causeOf(error)}`);
        }
        throw error;
      }
      if (changed) publish?.({ kind: "agent-commands", tag, agent });
    },

    async save(live, configId, value) {
      const { agent } = live.chat;
      const diagnostics: Diagnostic[] = [];
      try {
        await live.setOptions({ ...live.chat.options, [configId]: value });
      } catch (error) {
        diagnostics.push(notSaved(configId, value, "in this chat", recordPathOf(live), error));
      }
      if (isUnsaved(agent, configId, value)) return diagnostics;
      try {
        await defaults.save(agent, configId, value);
      } catch (error) {
        diagnostics.push(notSaved(configId, value, `as the default of ${agent}`, defaults.path, error));
        return diagnostics;
      }
      publish?.({ kind: "agent-options", agent });
      return diagnostics;
    },
  };
}
