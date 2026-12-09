import { Menu } from "@base-ui/react/menu";
import type { ChatAgent } from "@tasma/protocol";
import type { ReactNode } from "react";
import { chatAgentName } from "../lib/chat-messages";
import { START_AGENT_MARKS, type StartAgents } from "../lib/use-start-agents";
import { MENU_ITEM_CLASS } from "./control-classes";

type StartAgentItemsProps = {
  step: string;
  agents: StartAgents;
  /** The task id, at the end of each name, for a menu whose popup does not name the task. */
  id?: string;
  onPick: (agent: ChatAgent) => void;
};

/** One item for each agent of `choices`. The agent of the main Start action carries its mark after the name. */
export function StartAgentItems({ step, agents: { choices, main }, id, onPick }: StartAgentItemsProps): ReactNode {
  return choices.map((agent) => {
    const name = chatAgentName(agent);
    const mark = main?.agent === agent ? START_AGENT_MARKS[main.from] : undefined;
    const label = [`Start ${step} in ${name}`, mark, id].filter((part) => part !== undefined).join(", ");

    return (
      <Menu.Item
        key={agent}
        aria-label={label}
        onClick={() => {
          onPick(agent);
        }}
        className={MENU_ITEM_CLASS}
      >
        <span className="w-3.5 shrink-0" />
        {name}
        {mark !== undefined && (
          <span className="ml-auto inline-flex min-h-5 items-center rounded-control border border-line px-1.5 text-xs text-subtle">
            {mark}
          </span>
        )}
      </Menu.Item>
    );
  });
}
