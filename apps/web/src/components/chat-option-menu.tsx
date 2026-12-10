import { Menu } from "@base-ui/react/menu";
import { useId, useRef, type ReactNode, type RefObject } from "react";
import type { ChatOption } from "../lib/chat-fold";
import { chatOptionValueName, pickerLabel, pickerText, type Picker } from "../lib/chat-messages";
import { CaretDownIcon, CircleNotchIcon } from "../lib/icons";
import { PICKER_LINE_MARK, PICKER_TRIGGER_MARK, type PickerFocusLost } from "../lib/picker-line";
import { useFocusLost } from "../lib/use-focus-lost";
import { usePickerMenuOpen } from "../lib/use-picker-menu-open";
import { MENU_RADIO_ITEM_CLASS, POPUP_CLASS, POSITIONER_CLASS } from "./control-classes";
import { RadioIndicator } from "./radio-indicator";
import { Tooltip } from "./tooltip";

// The open look keys on `aria-expanded`: the tooltip also sets `data-popup-open` on the trigger.
// `group/picker` carries the open state to the caret.
const PICKER_TRIGGER_CLASS
  = "group/picker inline-flex min-h-7 min-w-0 max-w-full items-center gap-1.25 rounded-control px-1.5 py-0.75 "
    + "text-left text-sm not-aria-disabled:hover:bg-surface-2 aria-expanded:bg-surface-2";

const CARET_CLASS = "shrink-0 text-dim group-aria-expanded/picker:rotate-180 group-aria-expanded/picker:text-text";

const MENU_POPUP_CLASS = `max-h-(--available-height) max-w-(--available-width) overflow-y-auto ${POPUP_CLASS}`;

/**
 * The picker line under the composer card. The 4px padding at the start and
 * the end holds the focus ring, a 2px outline with a 2px offset, inside the
 * box of an open chat that scrolls. The trigger padding adds 6px, so the text
 * starts at the start padding of the message input. A line with no picker
 * stays in the page, hidden, so the last picker that leaves it finds it.
 */
export function PickerLine({ children }: { children: ReactNode }): ReactNode {
  return (
    <div {...PICKER_LINE_MARK} className="flex flex-wrap items-center gap-x-0.5 gap-y-1 px-1 pt-1.5 pb-1 empty:hidden">
      {children}
    </div>
  );
}

type PickerTriggerProps = {
  picker: Picker;
  triggerRef: RefObject<HTMLButtonElement | null>;
  /** The accessible name. */
  label: string;
  /** While true, the trigger is `aria-disabled`, and the caller keeps the menu closed. */
  disabled: boolean;
  /** The menu of the trigger is open. */
  open: boolean;
  /** While true, the trigger shows the spinner and the name of the picker, and has no tooltip. */
  loading?: boolean;
  children?: ReactNode;
};

/** The trigger of a picker menu, with the name of the picker in its tooltip. Place it inside `Menu.Root`. */
export function PickerTrigger(
  { picker, triggerRef, label, disabled, open, loading = false, children }: PickerTriggerProps,
): ReactNode {
  return (
    <Tooltip content={picker.name} canOpen={() => !loading && !open}>
      <Menu.Trigger
        ref={triggerRef}
        {...PICKER_TRIGGER_MARK}
        aria-label={label}
        aria-disabled={disabled || undefined}
        className={`${PICKER_TRIGGER_CLASS} ${loading ? "font-normal text-dim" : "font-medium text-text"}`}
      >
        {loading
          ? (
              <>
                <CircleNotchIcon size={14} aria-hidden="true" className="shrink-0 animate-spin motion-reduce:animate-none" />
                <span>{picker.name}</span>
              </>
            )
          : (
              <>
                {children}
                <CaretDownIcon size={14} aria-hidden="true" className={CARET_CLASS} />
              </>
            )}
      </Menu.Trigger>
    </Tooltip>
  );
}

type PickerMenuProps = {
  picker: Picker;
  /** The min-width class of the popup. */
  widthClass: string;
  children: ReactNode;
};

/** The menu of a picker, named by the title row at its top. Place it inside `Menu.Root`. */
export function PickerMenu({ picker, widthClass, children }: PickerMenuProps): ReactNode {
  const titleId = useId();

  return (
    <Menu.Portal>
      <Menu.Positioner side="top" align="start" sideOffset={4} className={POSITIONER_CLASS}>
        <Menu.Popup aria-labelledby={titleId} className={`${widthClass} ${MENU_POPUP_CLASS}`}>
          {/* The menu takes its name from the title, so a screen reader must not read the row inside it again. */}
          <div aria-hidden="true" className="flex items-center gap-3 px-2 pt-0.5 pb-1.5 font-chrome text-xs-plus font-medium text-dim">
            <span id={titleId}>{picker.name}</span>
          </div>
          {children}
        </Menu.Popup>
      </Menu.Positioner>
    </Menu.Portal>
  );
}

type ChatOptionMenuProps = {
  picker: Picker;
  /** The option, or null while its list loads: then the trigger is `aria-disabled` and the menu does not open. */
  option: ChatOption | null;
  /** The values that are not offered. */
  hidden: readonly string[];
  /** The value of the pick in progress. */
  pending?: string | undefined;
  /** While true, the trigger is `aria-disabled` and the menu does not open. */
  waiting?: boolean;
  onPick: (value: string) => void;
  onFocusLost: PickerFocusLost;
};

/**
 * The picker of one option of a chat: a `select` config option, with the
 * names and the descriptions that the agent sends, or the agent of New chat.
 * The wait for a pick stands in the trigger's own name, as in `PropertyMenu`.
 */
export function ChatOptionMenu(
  { picker, option, hidden, pending, waiting = false, onPick, onFocusLost }: ChatOptionMenuProps,
): ReactNode {
  const itemId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const loading = option === null;
  const values = option?.values.filter(({ value }) => !hidden.includes(value)) ?? [];
  const [open, setOpen] = usePickerMenuOpen(values.map(({ value }) => value));
  const shown = pending ?? option?.current ?? null;
  // The wait shows in the text, never in `disabled`.
  const text = loading ? "" : `${pickerText(picker, chatOptionValueName(option, shown!))}${pending === undefined ? "" : "…"}`;

  useFocusLost(triggerRef, onFocusLost, open);

  return (
    <Menu.Root
      highlightItemOnHover={false}
      open={open}
      onOpenChange={(next) => {
        setOpen(next && !waiting && !loading);
      }}
    >
      <PickerTrigger
        picker={picker}
        triggerRef={triggerRef}
        label={loading ? `${picker.name}, loading` : pickerLabel(picker, text)}
        disabled={waiting || loading}
        open={open}
        loading={loading}
      >
        <span className="min-w-0 wrap-anywhere">{text}</span>
      </PickerTrigger>
      <PickerMenu picker={picker} widthClass="min-w-52">
        <Menu.RadioGroup
          value={shown}
          onValueChange={(next: string) => {
            if (next !== shown) {
              onPick(next);
            }
          }}
        >
          {values.map(({ value, name, description }, index) => {
            const nameId = `${itemId}-${String(index)}-name`;
            const descriptionId = `${itemId}-${String(index)}-description`;

            return (
              <Menu.RadioItem
                // The agent can send the same value twice.
                // eslint-disable-next-line @eslint-react/no-array-index-key
                key={index}
                value={value}
                label={name}
                closeOnClick
                aria-labelledby={nameId}
                aria-describedby={description === undefined ? undefined : descriptionId}
                className={MENU_RADIO_ITEM_CLASS}
              >
                <RadioIndicator />
                <span className="flex min-w-0 flex-col">
                  <span id={nameId}>{name}</span>
                  {description !== undefined && (
                    <span id={descriptionId} className="text-xs-plus text-dim">
                      {description}
                    </span>
                  )}
                </span>
              </Menu.RadioItem>
            );
          })}
        </Menu.RadioGroup>
      </PickerMenu>
    </Menu.Root>
  );
}
