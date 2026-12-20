// The option list of a session: the fold of the updates of the agent, and the
// current values of a list.

import type { SessionConfigOption, SessionUpdate } from "@agentclientprotocol/sdk";
import type { AcpObject } from "@tasma/protocol";

/** The options after one update of the agent. A mode change of the agent comes as `current_mode_update` alone. */
export function foldOptions(options: SessionConfigOption[], update: AcpObject): SessionConfigOption[] {
  const typed = update as SessionUpdate;
  switch (typed.sessionUpdate) {
    case "config_option_update":
      return typed.configOptions;
    case "current_mode_update":
      return options.map((option) =>
        option.category === "mode" && option.type === "select" ? { ...option, currentValue: typed.currentModeId } : option);
    default:
      return options;
  }
}

/**
 * The current value of each select option of a list, by option id. A list
 * from the log can hold entries of any shape.
 */
export function optionValues(list: readonly AcpObject[]): Record<string, string> {
  return Object.fromEntries(list.flatMap(({ id, type, currentValue }) =>
    typeof id === "string" && type === "select" && typeof currentValue === "string" ? [[id, currentValue]] : []));
}
