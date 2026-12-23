import { Combobox } from "@base-ui/react/combobox";
import { useLayoutEffect, useRef, type ComponentProps, type KeyboardEvent, type ReactNode } from "react";
import { focusBeside } from "../lib/focus-beside";
import { CaretDownIcon, PlusIcon, XIcon } from "../lib/icons";
import { validTime } from "../lib/schedule-draft";
import { FIELD_BORDER_CLASS, POPUP_CLASS, POSITIONER_CLASS } from "./control-classes";
import { PICKER_ITEM_CLASS, PickerCheck } from "./property-picker";

const HALF_HOURS = Array.from({ length: 48 }, (_, index) => (
  `${String(Math.floor(index / 2)).padStart(2, "0")}:${index % 2 === 0 ? "00" : "30"}`
));

const BUTTON_CLASS
  = "flex min-h-8 w-full items-center gap-2 rounded-control px-2 py-1 text-left text-sm text-text hover:bg-surface-2 focus-visible:-outline-offset-2";

// Base UI keeps the mark of a time while the focus is on a button of the popup, and the ring marks only the focus.
const TIME_CLASS = `${PICKER_ITEM_CLASS} group-focus-within/times:outline-none!`;

type TimeListProps = {
  text: string;
  current: string | null;
  times: readonly string[];
};

/** Mounted while the list is open. */
function TimeList({ text, current, times }: TimeListProps): ReactNode {
  const ref = useRef<HTMLDivElement>(null);

  // Base UI scrolls the list to its top on each typed character, so the text is a dependency also when the time stays.
  useLayoutEffect(() => {
    const list = ref.current!;
    const item = list.querySelector<HTMLElement>(`[data-time="${current ?? ""}"]`);

    if (item === null) {
      return;
    }

    const scrollToItem = (): void => {
      list.scrollTop = item.offsetTop - (list.clientHeight - item.offsetHeight) / 2;
    };

    scrollToItem();
    // Base UI sets the available height after this effect, and that can make the list lower.
    const observer = new ResizeObserver(scrollToItem);
    observer.observe(list);

    return () => {
      observer.disconnect();
    };
  }, [text, current]);

  return (
    <Combobox.List ref={ref} aria-label="Times" className="relative max-h-40 min-h-16 overflow-y-auto">
      {times.map((time) => (
        <Combobox.Item key={time} value={time} data-time={time} className={TIME_CLASS}>
          <PickerCheck />
          {time}
        </Combobox.Item>
      ))}
    </Combobox.List>
  );
}

type InputKeyDown = NonNullable<ComponentProps<typeof Combobox.Input>["onKeyDown"]>;

type ScheduleTimeFieldProps = {
  /** The key of the time in the draft, as `data-time-key` of the input. */
  timeKey: number;
  /** "Time", "Time 2". */
  name: string;
  text: string;
  invalid: boolean;
  describedBy: string | undefined;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChange: (text: string) => void;
  /** The focus left the field and its list. */
  onLeave: () => void;
  onAdd: () => void;
  /** Absent when this is the only time. */
  onRemove?: () => void;
};

/** One time of a schedule: a text field, with a list of times that the text does not filter. */
export function ScheduleTimeField({
  timeKey,
  name,
  text,
  invalid,
  describedBy,
  open,
  onOpenChange,
  onChange,
  onLeave,
  onAdd,
  onRemove,
}: ScheduleTimeFieldProps): ReactNode {
  const inputRef = useRef<HTMLInputElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const buttonsRef = useRef<HTMLDivElement>(null);
  const current = validTime(text);
  const times = current === null || HALF_HOURS.includes(current) ? HALF_HOURS : [...HALF_HOURS, current].sort();

  function listHasFocus(): boolean {
    return popupRef.current?.contains(document.activeElement) === true;
  }

  const inputKeyDown: InputKeyDown = (event) => {
    if (!open) {
      // Base UI clears the text on Esc, and keeps the key from the dialog.
      if (event.key === "Escape") {
        event.preventBaseUIHandler();
      }
      return;
    }

    if (event.key === "Enter") {
      // Base UI takes the marked time or closes the list, and lets the form submit when no time is marked.
      event.preventDefault();
    } else if (event.key === "Tab") {
      event.preventDefault();
      if (event.shiftKey) {
        focusBeside(event.currentTarget, "before");
        onOpenChange(false);
      } else {
        buttonsRef.current!.querySelector("button")!.focus();
      }
    }
  };

  function buttonKeyDown(event: KeyboardEvent<HTMLDivElement>): void {
    if (event.key !== "Tab") {
      return;
    }

    event.preventDefault();
    const stops = [inputRef.current!, ...buttonsRef.current!.querySelectorAll("button")];
    const next = stops[stops.findIndex((stop) => stop === event.target) + (event.shiftKey ? -1 : 1)];

    if (next === undefined) {
      focusBeside(inputRef.current!, "after");
      onOpenChange(false);
    } else {
      next.focus();
    }
  }

  return (
    // The blur of a control in the list arrives here too: React follows the component tree through the portal.
    <span
      className="relative inline-flex"
      onBlur={({ relatedTarget }) => {
        if (relatedTarget !== inputRef.current && popupRef.current?.contains(relatedTarget) !== true) {
          onLeave();
        }
      }}
    >
      <Combobox.Root
        items={times}
        filter={null}
        autoComplete="none"
        highlightItemOnHover={false}
        value={current}
        onValueChange={(time, { reason }) => {
          if (time !== null && reason === "item-press") {
            onChange(time);
          }
        }}
        inputValue={text}
        // Base UI also sets the text of the selected time when the list closes, and clears the text.
        onInputValueChange={(next, { reason }) => {
          if (reason === "input-change") {
            onChange(next);
          }
        }}
        open={open}
        onOpenChange={(next) => {
          if (!next && listHasFocus()) {
            inputRef.current!.focus();
          }
          onOpenChange(next);
        }}
      >
        <Combobox.Input
          ref={inputRef}
          data-time-key={timeKey}
          aria-label={name}
          aria-required="true"
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          data-invalid={invalid ? "" : undefined}
          onKeyDown={inputKeyDown}
          className={`h-8 w-21 rounded-control bg-surface pr-7 pl-2.5 text-sm text-text ${FIELD_BORDER_CLASS}`}
        />
        <CaretDownIcon size={14} aria-hidden="true" className="pointer-events-none absolute top-[9px] right-2 text-dim" />
        <Combobox.Portal>
          <Combobox.Positioner align="start" sideOffset={4} className={POSITIONER_CLASS}>
            <Combobox.Popup
              ref={popupRef}
              className={`flex max-h-(--available-height) flex-col overflow-y-auto ${POPUP_CLASS}`}
            >
              {/* With little room the list gets lower first, so the buttons stay in view. */}
              <div className="group/times flex min-h-0 w-44 flex-col">
                <TimeList text={text} current={current} times={times} />
                <div className="my-1.5 h-px shrink-0 bg-line" />
                <div
                  ref={buttonsRef}
                  className="shrink-0"
                  onKeyDown={buttonKeyDown}
                  // A press keeps the focus in the field.
                  onMouseDown={(event) => {
                    event.preventDefault();
                  }}
                >
                  <button type="button" onClick={onAdd} className={BUTTON_CLASS}>
                    <PlusIcon size={14} aria-hidden="true" className="shrink-0" />
                    Add another time
                  </button>
                  {onRemove !== undefined && (
                    <button type="button" onClick={onRemove} className={BUTTON_CLASS}>
                      <XIcon size={14} aria-hidden="true" className="shrink-0" />
                      Remove this time
                    </button>
                  )}
                </div>
              </div>
            </Combobox.Popup>
          </Combobox.Positioner>
        </Combobox.Portal>
      </Combobox.Root>
    </span>
  );
}
