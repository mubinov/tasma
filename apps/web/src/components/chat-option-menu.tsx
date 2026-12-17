import { Menu } from "@base-ui/react/menu";
import { useId, type ReactNode } from "react";
import type { ChatOption } from "../lib/chat-fold";
import { chatOptionValueName, pickerLabel, pickerText, type Picker } from "../lib/chat-messages";
import { CaretDownIcon, CircleNotchIcon } from "../lib/icons";
import { PICKER_LINE_MARK, PICKER_TRIGGER_MARK, type PickerFocusLost } from "../lib/picker-line";
import { pickerKeyShortcuts, SHORTCUT_MODIFIER_CAPS } from "../lib/picker-shortcut";
import { useFocusLost } from "../lib/use-focus-lost";
import { usePickerMenu } from "../lib/use-picker-menu";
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

const KEY_CAP_CLASS
  = "inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-control border border-line bg-surface-2 px-1 "
    + "font-chrome text-xs leading-none font-medium text-subtle";

/** The key caps of the shortcut of a picker, hidden from a screen reader. */
function KeyCaps({ letter }: { letter: string }): ReactNode {
  return (
    <span aria-hidden="true" className="ms-auto inline-flex shrink-0 gap-0.5">
      {[...SHORTCUT_MODIFIER_CAPS, letter].map((cap) => <kbd key={cap} className={KEY_CAP_CLASS}>{cap}</kbd>)}
    </span>
  );
}

/** The name of the picker, then the key caps of its shortcut. */
function PickerHint({ picker }: { picker: Picker }): ReactNode {
  return picker.key === undefined
    ? picker.name
    : (
        <span className="inline-flex items-center gap-2">
          <span>{picker.name}</span>
          <KeyCaps letter={picker.key} />
        </span>
      );
}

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

type PickerControlProps = {
  picker: Picker;
  /** The values of the menu, in their order. */
  values: readonly string[];
  /** The accessible name of the trigger. */
  label: string;
  /** While true, the trigger is `aria-disabled` and the menu does not open. */
  disabled: boolean;
  /** While true, the trigger shows the spinner and the name of the picker, and has no tooltip. */
  loading?: boolean;
  /** The value on the trigger. */
  value: ReactNode;
  /** The min-width class of the popup. */
  widthClass: string;
  onFocusLost: PickerFocusLost;
  /** The items of the menu. */
  children: ReactNode;
};

/**
 * A picker of the picker line, with its shortcut: the trigger, with the name
 * of the picker and the keys of its shortcut in its tooltip, and the menu,
 * named by the title row at its top, which also shows the keys.
 */
export function PickerControl(
  { picker, values, label, disabled, loading = false, value, widthClass, onFocusLost, children }: PickerControlProps,
): ReactNode {
  const titleId = useId();
  const { triggerRef, open, onOpenChange, popup } = usePickerMenu({ picker, values, disabled, loading });

  useFocusLost(triggerRef, onFocusLost, open);

  return (
    <Menu.Root highlightItemOnHover={false} open={open} onOpenChange={onOpenChange}>
      <Tooltip content={<PickerHint picker={picker} />} canOpen={() => !loading && !open}>
        <Menu.Trigger
          ref={triggerRef}
          {...PICKER_TRIGGER_MARK}
          aria-label={label}
          aria-keyshortcuts={pickerKeyShortcuts(picker)}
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
                  {value}
                  <CaretDownIcon size={14} aria-hidden="true" className={CARET_CLASS} />
                </>
              )}
        </Menu.Trigger>
      </Tooltip>
      <Menu.Portal>
        <Menu.Positioner side="top" align="start" sideOffset={4} className={POSITIONER_CLASS}>
          <Menu.Popup {...popup} aria-labelledby={titleId} className={`${widthClass} ${MENU_POPUP_CLASS}`}>
            {/* The menu takes its name from the title, so a screen reader must not read the row inside it again. */}
            <div aria-hidden="true" className="flex items-center gap-3 px-2 pt-0.5 pb-1.5 font-chrome text-xs-plus font-medium text-dim">
              <span id={titleId}>{picker.name}</span>
              {picker.key !== undefined && <KeyCaps letter={picker.key} />}
            </div>
            {children}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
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
  /** While true, a pick of the shown value also reaches `onPick`. */
  pickShown?: boolean;
  onPick: (value: string) => void;
  onFocusLost: PickerFocusLost;
};

/**
 * The picker of one option of a chat: a `select` config option, with the
 * names and the descriptions that the agent sends, or the agent of New chat.
 * The wait for a pick stands in the trigger's own name, as in `PropertyMenu`.
 */
export function ChatOptionMenu(
  { picker, option, hidden, pending, waiting = false, pickShown = false, onPick, onFocusLost }: ChatOptionMenuProps,
): ReactNode {
  const itemId = useId();
  const loading = option === null;
  const values = option?.values.filter(({ value }) => !hidden.includes(value)) ?? [];
  const shown = pending ?? option?.current ?? null;
  // The wait shows in the text, never in `disabled`.
  const text = loading ? "" : `${pickerText(picker, chatOptionValueName(option, shown!))}${pending === undefined ? "" : "…"}`;

  return (
    <PickerControl
      picker={picker}
      values={values.map(({ value }) => value)}
      label={loading ? `${picker.name}, loading` : pickerLabel(picker, text)}
      disabled={waiting || loading}
      loading={loading}
      value={<span className="min-w-0 wrap-anywhere">{text}</span>}
      widthClass="min-w-52"
      onFocusLost={onFocusLost}
    >
      <Menu.RadioGroup
        value={shown}
        onValueChange={(next: string) => {
          if (pickShown || next !== shown) {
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
    </PickerControl>
  );
}
