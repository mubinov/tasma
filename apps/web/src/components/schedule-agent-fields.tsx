import { Menu } from "@base-ui/react/menu";
import type { ChatAgent } from "@tasma/protocol";
import { useEffect, useEffectEvent, useId, useRef, type ReactNode, type RefObject } from "react";
import { chatAgentName, chatOptionValueName } from "../lib/chat-messages";
import { CaretDownIcon } from "../lib/icons";
import {
  agentChoices,
  agentErrorText,
  agentFields,
  noModelsText,
  pickAgent,
  pickEffort,
  pickModel,
  type AgentPick,
  type AgentValues,
} from "../lib/schedule-agent";
import { useFocusLost } from "../lib/use-focus-lost";
import { useMenuItemsChange } from "../lib/use-menu-items-change";
import type { ScheduleAgentReads } from "../lib/use-schedule-agent-reads";
import { useNoticeStore } from "../store/notices";
import {
  FIELD_ERROR_CLASS,
  MENU_RADIO_ITEM_CLASS,
  POPUP_CLASS,
  POSITIONER_CLASS,
  SENTENCE_LINE_CLASS,
  SENTENCE_TRIGGER_CLASS,
} from "./control-classes";
import { RadioIndicator } from "./radio-indicator";

const CHECKING = "Tasma checks which agents are ready…";

const CHECK_FAILED = "Tasma cannot check the agents now.";

const DEFAULT_AGENT = { name: "The default agent", description: "The agent that is selected in Settings" };

const DEFAULT_MODEL = { name: "Default model", description: "The start model of New chat" };

const DEFAULT_EFFORT = { name: "Default effort", description: "The start effort of New chat" };

export type AgentList = "agent" | "model" | "effort";

function announce(words: string): void {
  useNoticeStore.getState().announce(words);
}

type ItemWords = { name: string; description?: string | undefined };

type AgentMenuItemProps = ItemWords & {
  value: string | null;
  /** The place of the item in its menu, from 0. */
  place: number;
};

function AgentMenuItem({ value, name, description, place }: AgentMenuItemProps): ReactNode {
  const nameId = useId();
  const descriptionId = useId();

  return (
    <Menu.RadioItem
      value={value}
      // Base UI finds a new order late, but registers an item with a new label in the same commit,
      // as `useMenuItemsChange` needs. The label is only for typeahead, which matches its start.
      label={name + " ".repeat(place)}
      closeOnClick
      aria-labelledby={nameId}
      aria-describedby={description === undefined ? undefined : descriptionId}
      className={MENU_RADIO_ITEM_CLASS}
    >
      <RadioIndicator />
      <span className="flex min-w-0 flex-col wrap-anywhere">
        <span id={nameId}>{name}</span>
        {description !== undefined && <span id={descriptionId} className="text-xs-plus text-dim">{description}</span>}
      </span>
    </Menu.RadioItem>
  );
}

type AgentMenuProps<Value extends string> = {
  list: AgentList;
  /** The label of the field and the name of its menu. */
  name: string;
  /** The value on the closed field. */
  text: string;
  /** The selected value, or null for the default item. */
  value: Value | null;
  defaultItem: ItemWords;
  items: readonly (ItemWords & { value: Value })[];
  widthClass: string;
  /** A line in place of items that are not known. */
  note?: string | undefined;
  /** The element with the error of the field, or undefined with no error. */
  errorId?: string | undefined;
  triggerRef?: RefObject<HTMLButtonElement | null>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onPick: (value: Value | null) => void;
  /** The menu has closed, and focus is back on its field. */
  onClosed: () => void;
  onFocusLost?: () => void;
};

function AgentMenu<Value extends string>({
  list,
  name,
  text,
  value,
  defaultItem,
  items,
  widthClass,
  note,
  errorId,
  triggerRef,
  open,
  onOpenChange,
  onPick,
  onClosed,
  onFocusLost,
}: AgentMenuProps<Value>): ReactNode {
  const noteId = useId();
  const ownRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const invalid = errorId !== undefined;
  // The agent can send the same value twice.
  const itemKeys = items.map((item, index) => {
    const earlier = items.slice(0, index).filter((one) => one.value === item.value).length;
    return `${earlier}:${item.value}`;
  });

  useMenuItemsChange(popupRef, open, itemKeys);
  useFocusLost(triggerRef ?? ownRef, () => {
    onFocusLost?.();
  }, open);

  return (
    <Menu.Root
      highlightItemOnHover={false}
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(opened) => {
        if (!opened) {
          onClosed();
        }
      }}
    >
      <Menu.Trigger
        ref={triggerRef ?? ownRef}
        data-agent-list={list}
        aria-label={`${name}, ${text}`}
        aria-invalid={invalid || undefined}
        aria-describedby={errorId}
        data-invalid={invalid ? "" : undefined}
        className={SENTENCE_TRIGGER_CLASS}
      >
        <span className="min-w-0 wrap-anywhere">{text}</span>
        <CaretDownIcon size={14} aria-hidden="true" className="shrink-0 text-dim" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner align="start" sideOffset={4} className={POSITIONER_CLASS}>
          <Menu.Popup
            ref={popupRef}
            aria-label={name}
            // Base UI names the popup by its trigger, whose name has the value too.
            aria-labelledby={undefined}
            aria-describedby={note === undefined ? undefined : noteId}
            className={`max-h-(--available-height) overflow-y-auto ${POPUP_CLASS}`}
          >
            {/* `null`, never `undefined`: an undefined value makes the group uncontrolled. */}
            <Menu.RadioGroup value={value} onValueChange={onPick} className={widthClass}>
              <AgentMenuItem value={null} place={0} {...defaultItem} />
              {(items.length > 0 || note !== undefined) && <Menu.Separator className="my-1.5 h-px bg-line" />}
              {items.map((item, index) => <AgentMenuItem key={itemKeys[index]} place={index + 1} {...item} />)}
            </Menu.RadioGroup>
            {note !== undefined && <p id={noteId} className={`px-2 py-1 text-sm text-dim ${widthClass}`}>{note}</p>}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

type ScheduleAgentFieldsProps = {
  values: AgentValues;
  reads: ScheduleAgentReads;
  /** The open list of the dialog, which can be one of another field. */
  openList: string | number | null;
  onOpenChange: (list: AgentList, open: boolean) => void;
  onChange: (values: AgentValues) => void;
  /** Moves the focus after the render in flight. */
  moveFocus: (move: () => void) => void;
};

/** The agent of a schedule, with its model and its effort, as the last line of the sentence of the dialog. */
export function ScheduleAgentFields({
  values,
  reads: { status, check, lists, listsRead },
  openList,
  onOpenChange,
  onChange,
  moveFocus,
}: ScheduleAgentFieldsProps): ReactNode {
  const { agent, options } = values;
  const errorId = useId();
  const agentRef = useRef<HTMLButtonElement>(null);
  /** The words that wait for the end of a pick, or null while no menu closes after one. */
  const waitingRef = useRef<string[] | null>(null);
  /** The agent whose line with no models shows. */
  const lineAgentRef = useRef<ChatAgent | null>(null);
  const { model, effort } = agentFields(values, lists);
  const error = agentErrorText(values, { model, effort });
  const hasFields = model !== undefined || effort !== undefined;
  const line = agent !== null && listsRead && !hasFields ? noModelsText(agent, options) : null;

  /** A live message in the same commit as a focus move loses to it, so words wait until the menu has closed. */
  function say(words: string): void {
    if (waitingRef.current === null) {
      announce(words);
    } else {
      waitingRef.current.push(words);
    }
  }

  function sayWaiting(): void {
    const words = waitingRef.current ?? [];
    waitingRef.current = null;
    for (const one of words) {
      announce(one);
    }
  }

  function take({ values: next, words }: AgentPick): void {
    waitingRef.current = words === null ? [] : [words];
    onChange(next);
  }

  const sayCheck = useEffectEvent(() => {
    if (openList === "agent" && check !== "checking") {
      announce(check === "answered" ? "The agents are in the list." : CHECK_FAILED);
    }
  });

  const sayLine = useEffectEvent(() => {
    if (line !== null) {
      say(line);
    } else if (hasFields && lineAgentRef.current === agent) {
      say("Model and effort can be selected now.");
    }
    lineAgentRef.current = line === null ? null : agent;
  });

  const sayError = useEffectEvent(() => {
    if (error !== null) {
      say(error);
    }
  });

  useEffect(() => {
    sayCheck();
  }, [check]);

  useEffect(() => {
    sayLine();
  }, [line, hasFields, agent]);

  useEffect(() => {
    sayError();
  }, [error]);

  function fieldLeft(list: AgentList): void {
    sayWaiting();
    onOpenChange(list, false);
    moveFocus(() => {
      agentRef.current!.focus();
    });
  }

  return (
    <div>
      <div className={SENTENCE_LINE_CLASS}>
        <span>with</span>
        <AgentMenu
          list="agent"
          open={openList === "agent"}
          onOpenChange={(open) => {
            onOpenChange("agent", open);
          }}
          onClosed={sayWaiting}
          name="Agent"
          text={agent === null ? "the default agent" : chatAgentName(agent)}
          value={agent}
          defaultItem={DEFAULT_AGENT}
          items={agentChoices(status, agent).map((one) => ({ value: one, name: chatAgentName(one) }))}
          widthClass="w-64"
          note={{ checking: CHECKING, failed: CHECK_FAILED, answered: undefined }[check]}
          triggerRef={agentRef}
          onPick={(next) => {
            take(pickAgent(values, next));
          }}
        />
        {model !== undefined && (
          <AgentMenu
            list="model"
            open={openList === "model"}
            onOpenChange={(open) => {
              onOpenChange("model", open);
            }}
            onClosed={sayWaiting}
            name="Model"
            text={model.value === null ? DEFAULT_MODEL.name : chatOptionValueName(model.option, model.value)}
            value={model.value}
            defaultItem={DEFAULT_MODEL}
            items={model.option.values}
            widthClass="w-64"
            errorId={model.invalid ? errorId : undefined}
            onPick={(next) => {
              take(pickModel(values, lists!, next));
            }}
            onFocusLost={() => {
              fieldLeft("model");
            }}
          />
        )}
        {effort !== undefined && (
          <AgentMenu
            list="effort"
            open={openList === "effort"}
            onOpenChange={(open) => {
              onOpenChange("effort", open);
            }}
            onClosed={sayWaiting}
            name="Effort"
            text={effort.value === null ? DEFAULT_EFFORT.name : chatOptionValueName(effort.option, effort.value)}
            value={effort.value}
            defaultItem={DEFAULT_EFFORT}
            items={effort.option.values}
            widthClass="w-56"
            errorId={effort.invalid ? errorId : undefined}
            onPick={(next) => {
              take(pickEffort(values, lists!, next));
            }}
            onFocusLost={() => {
              fieldLeft("effort");
            }}
          />
        )}
      </div>
      {error !== null && <p id={errorId} className={FIELD_ERROR_CLASS}>{error}</p>}
      {line !== null && <p className="mt-1.5 text-sm text-subtle">{line}</p>}
    </div>
  );
}
