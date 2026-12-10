import { Menu } from "@base-ui/react/menu";
import type { ChatAgent } from "@tasma/protocol";
import { useId, type ReactNode } from "react";
import { chatAgentName } from "../lib/chat-messages";
import { CaretDownIcon } from "../lib/icons";
import { START_AGENT_MARKS, type StartAgents } from "../lib/use-start-agents";
import {
  AGENT_MARK_CLASS,
  FIELD_TRIGGER_CLASS,
  MENU_RADIO_ITEM_CLASS,
  POPUP_CLASS,
  POSITIONER_CLASS,
} from "./control-classes";
import { RadioIndicator } from "./radio-indicator";

type RestartAgentFieldProps = {
  agents: StartAgents;
  /** The selected agent, or `null` for none. */
  value: ChatAgent | null;
  onChange: (agent: ChatAgent) => void;
};

/** The agent of a restart. The mark of the agent that a restart with no pick uses shows only in the open menu. */
export function RestartAgentField({ agents: { choices, main }, value, onChange }: RestartAgentFieldProps): ReactNode {
  const labelId = useId();
  const triggerId = useId();

  return (
    <div className="mt-4 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 text-sm">
      <span id={labelId} className="text-dim">Agent</span>
      <Menu.Root highlightItemOnHover={false}>
        <Menu.Trigger id={triggerId} aria-labelledby={`${labelId} ${triggerId}`} className={FIELD_TRIGGER_CLASS}>
          <span className={`min-w-0 wrap-anywhere ${value === null ? "text-dim" : ""}`}>
            {value === null ? "Step agent or default" : chatAgentName(value)}
          </span>
          <CaretDownIcon size={14} aria-hidden="true" className="shrink-0 text-dim" />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner align="start" sideOffset={4} className={POSITIONER_CLASS}>
            <Menu.Popup aria-labelledby={labelId} className={`w-(--anchor-width) ${POPUP_CLASS}`}>
              {/* `null`, never `undefined`: an undefined value makes the group uncontrolled. */}
              <Menu.RadioGroup value={value} onValueChange={onChange}>
                {choices.map((agent) => {
                  const name = chatAgentName(agent);
                  const mark = main?.agent === agent ? START_AGENT_MARKS[main.from] : undefined;

                  return (
                    <Menu.RadioItem
                      key={agent}
                      value={agent}
                      closeOnClick
                      aria-label={mark === undefined ? name : `${name}, ${mark}`}
                      className={MENU_RADIO_ITEM_CLASS}
                    >
                      <RadioIndicator />
                      {name}
                      {mark !== undefined && (
                        <span className={AGENT_MARK_CLASS}>{mark}</span>
                      )}
                    </Menu.RadioItem>
                  );
                })}
              </Menu.RadioGroup>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </div>
  );
}
