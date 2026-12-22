import { Popover } from "@base-ui/react/popover";
import type { ChatSubagent } from "@tasma/protocol";
import { useId, useRef, useState, type ReactNode } from "react";
import { duration } from "../lib/chat-activity";
import { CaretDownIcon } from "../lib/icons";
import { PICKER_FOCUS_MARK, type PickerFocusLost } from "../lib/picker-line";
import { focusDropped, useFocusLost } from "../lib/use-focus-lost";
import { useNow } from "../lib/use-minute";
import { PICKER_CARET_CLASS, POPUP_CLASS, POSITIONER_CLASS } from "./control-classes";

const TRIGGER_CLASS
  = "group/picker ms-auto inline-flex min-h-7 shrink-0 items-center gap-1.5 rounded-control px-1.5 py-0.75 text-sm font-medium "
    + "text-text tabular-nums hover:bg-surface-2 aria-expanded:bg-surface-2";

function RunningDot({ className = "" }: { className?: string }): ReactNode {
  return <span aria-hidden="true" className={`size-2 shrink-0 rounded-full bg-running ${className}`} />;
}

/** The rows, on a clock that runs only while the popup shows them. */
function AgentRows({ subagents }: { subagents: readonly ChatSubagent[] }): ReactNode {
  const now = useNow(1_000);

  return subagents.map(({ id, name, role, startedAt }) => (
    <li key={id} className="flex items-start gap-2 px-2 py-1 text-sm">
      <RunningDot className="mt-1.5" />
      <span className="flex min-w-0 flex-1 flex-col wrap-anywhere">
        <span>{name}</span>
        {role !== undefined && <span className="text-xs-plus text-dim">{role}</span>}
      </span>
      {/* A subagent can start after the last tick of the clock. */}
      <span className="shrink-0 text-subtle tabular-nums">{duration(Math.max(0, now - Date.parse(startedAt)))}</span>
    </li>
  ));
}

type WorkingAgentsProps = {
  /** One or more. */
  subagents: readonly ChatSubagent[];
  /** Gets the button when it goes away while it or the popup has the focus. */
  onFocusLost: PickerFocusLost;
};

/** The count of the subagents that work now, at the end of the picker line, and the list of them. */
export function WorkingAgents({ subagents, onFocusLost }: WorkingAgentsProps): ReactNode {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const count = subagents.length === 1 ? "1 agent" : `${String(subagents.length)} agents`;

  useFocusLost(triggerRef, onFocusLost, open);

  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger ref={triggerRef} {...PICKER_FOCUS_MARK} aria-label={`${count} working`} className={TRIGGER_CLASS}>
        <RunningDot />
        {count}
        <CaretDownIcon size={14} aria-hidden="true" className={PICKER_CARET_CLASS} />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner side="top" align="end" sideOffset={4} className={POSITIONER_CLASS}>
          <Popover.Popup
            ref={popupRef}
            {...PICKER_FOCUS_MARK}
            initialFocus={popupRef}
            // With no button in the page, Base UI gives the focus to the button of an earlier popup. It keeps a
            // focus that moved to another element only when `finalFocus` is not a function.
            finalFocus={() => triggerRef.current !== null
              && (focusDropped() || popupRef.current!.contains(document.activeElement))}
            className={`flex max-h-[min(20rem,var(--available-height))] w-80 max-w-(--available-width) flex-col ${POPUP_CLASS}`}
          >
            <Popover.Title id={titleId} className="px-2 pt-0.5 pb-1.5 font-chrome text-xs-plus font-medium text-dim">
              Working agents
            </Popover.Title>
            {/* The focus on the box lets the keyboard scroll it. The role stays with no list marker in WebKit. */}
            <ul role="list" aria-labelledby={titleId} tabIndex={0} className="min-h-0 overflow-y-auto">
              <AgentRows subagents={subagents} />
            </ul>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
