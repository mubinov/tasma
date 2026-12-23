import { Select } from "@base-ui/react/select";
import type { ScheduleDay } from "@tasma/protocol";
import { useRef, type ComponentProps, type ReactNode, type RefObject } from "react";
import { focusBeside } from "../lib/focus-beside";
import { CaretDownIcon, CheckIcon } from "../lib/icons";
import { weekOrder } from "../lib/schedule-draft";
import { daysText, WEEK, WEEKDAYS, WEEKEND } from "../lib/schedule-text";
import { POPUP_CLASS, POSITIONER_CLASS, SENTENCE_TRIGGER_CLASS } from "./control-classes";

const SETS: readonly { label: string; days: readonly ScheduleDay[] }[] = [
  { label: "All", days: weekOrder([...WEEKDAYS, ...WEEKEND]) },
  { label: "None", days: [] },
  { label: "Weekdays", days: WEEKDAYS },
  { label: "Weekend", days: WEEKEND },
];

// The ring follows the focus and not the highlight: the highlight stays on the day while a button has the focus.
const DAY_CLASS
  = "flex min-h-8 cursor-default items-center gap-2 rounded-control px-2 py-1 text-sm text-text hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:-outline-offset-2";

/** The days as the sentence says them after "Run every", for days in week order. */
function fieldText(days: readonly ScheduleDay[]): string {
  switch (days.join()) {
    case "":
      return "Select days";
    case SETS[0]!.days.join():
      return "day";
    case WEEKDAYS.join():
      return "weekday";
    case WEEKEND.join():
      return "weekend";
    default:
      return daysText(days);
  }
}

function fieldName(days: readonly ScheduleDay[]): string {
  return `Days, ${fieldText(days)}`;
}

type PopupKeyDown = NonNullable<ComponentProps<typeof Select.Popup>["onKeyDown"]>;

type ScheduleDaysFieldProps = {
  /** In week order. */
  days: readonly ScheduleDay[];
  invalid: boolean;
  describedBy: string | undefined;
  triggerRef: RefObject<HTMLButtonElement | null>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (days: ScheduleDay[]) => void;
  /** A button set all days at once. `name` is the new name of the field. */
  onSet: (name: string) => void;
};

/**
 * The days of a schedule. Base UI gives a `Select` no controls beside its
 * list, so this field moves the focus between the days and the buttons itself.
 */
export function ScheduleDaysField({
  days,
  invalid,
  describedBy,
  triggerRef,
  open,
  onOpenChange,
  onChange,
  onSet,
}: ScheduleDaysFieldProps): ReactNode {
  const popupRef = useRef<HTMLDivElement>(null);
  const buttonsRef = useRef<HTMLDivElement>(null);

  /** The highlighted day is the one that Tab reaches. An empty selection opens with no highlight. */
  function focusDay(): void {
    const popup = popupRef.current!;
    const day = popup.querySelector<HTMLElement>("[role='option'][tabindex='0']")
      ?? popup.querySelector<HTMLElement>("[role='option']")!;

    day.focus();
  }

  const moveByTab: PopupKeyDown = (event) => {
    if (event.key !== "Tab") {
      return;
    }

    event.preventDefault();
    event.preventBaseUIHandler();
    const buttons = [...buttonsRef.current!.querySelectorAll("button")];
    const place = buttons.findIndex((button) => button === event.target);

    if (place === -1 && !event.shiftKey) {
      focusBeside(triggerRef.current!, "after");
      onOpenChange(false);
    } else if (place === -1) {
      buttons.at(-1)!.focus();
    } else if (place === 0 && event.shiftKey) {
      triggerRef.current!.focus();
      onOpenChange(false);
    } else if (place === buttons.length - 1 && !event.shiftKey) {
      focusDay();
    } else {
      buttons[place + (event.shiftKey ? -1 : 1)]!.focus();
    }
  };

  return (
    <Select.Root
      multiple
      highlightItemOnHover={false}
      open={open}
      onOpenChange={onOpenChange}
      value={[...days]}
      onValueChange={(next: ScheduleDay[]) => {
        onChange(weekOrder(next));
      }}
    >
      <Select.Trigger
        ref={triggerRef}
        aria-label={fieldName(days)}
        aria-required="true"
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        data-invalid={invalid ? "" : undefined}
        className={SENTENCE_TRIGGER_CLASS}
      >
        <span className="min-w-0 wrap-anywhere">{fieldText(days)}</span>
        <CaretDownIcon size={14} aria-hidden="true" className="shrink-0 text-dim" />
      </Select.Trigger>
      <Select.Portal>
        <Select.Positioner align="start" sideOffset={4} alignItemWithTrigger={false} className={POSITIONER_CLASS}>
          <Select.Popup
            ref={popupRef}
            onKeyDown={moveByTab}
            // Base UI focuses the popup itself when no day has the highlight.
            onFocus={(event) => {
              if (event.target === event.currentTarget) {
                focusDay();
              }
            }}
            className={`max-h-(--available-height) overflow-y-auto ${POPUP_CLASS}`}
          >
            <div className="w-56">
              <div ref={buttonsRef} className="flex gap-3 px-2 pb-0.5 text-xs-plus text-subtle">
                {SETS.map((set) => (
                  <button
                    key={set.label}
                    type="button"
                    // Base UI focuses the first control that Tab reaches when the list opens, and that is a day.
                    tabIndex={-1}
                    // A press keeps the focus on the day.
                    onMouseDown={(event) => {
                      event.preventDefault();
                    }}
                    onClick={() => {
                      onChange([...set.days]);
                      onSet(fieldName(set.days));
                    }}
                    className="min-h-6 min-w-6 underline underline-offset-2 hover:text-text"
                  >
                    {set.label}
                  </button>
                ))}
              </div>
              <div className="my-1.5 h-px bg-line" />
              <Select.List aria-label="Days">
                {WEEK.map(({ day, long }) => (
                  <Select.Item key={day} value={day} className={DAY_CLASS}>
                    <Select.ItemIndicator
                      keepMounted
                      className={({ selected }) => `flex w-3.5 shrink-0 ${selected ? "" : "invisible"}`}
                    >
                      <CheckIcon size={14} aria-hidden="true" />
                    </Select.ItemIndicator>
                    <Select.ItemText>{long}</Select.ItemText>
                  </Select.Item>
                ))}
              </Select.List>
            </div>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
}
