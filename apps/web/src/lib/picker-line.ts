import { focusInView, KIT_INPUT } from "./focus-in-view";
import { focusDropped } from "./use-focus-lost";

const LINE = "data-picker-line";

const TRIGGER = "data-picker-trigger";

const FOCUS = "data-picker-focus";

/** The attribute of the picker line under the composer card. */
export const PICKER_LINE_MARK = { [LINE]: "" };

export const PICKER_LINE_SELECTOR = `[${LINE}]`;

/** The attribute of each trigger of the picker line. */
export const PICKER_TRIGGER_MARK = { [TRIGGER]: "" };

export const PICKER_TRIGGER_SELECTOR = `[${TRIGGER}]`;

/** The attribute of each button of the picker line and of its popup, which `pickerFocusLost` moves the focus from. */
export const PICKER_FOCUS_MARK = { [FOCUS]: "" };

export const PICKER_FOCUS_SELECTOR = `[${FOCUS}]`;

/** Gets the trigger of a picker that left the page with the focus in it. */
export type PickerFocusLost = (trigger: HTMLElement) => void;

/** A place in the picker line: the line, and the index of a trigger among the triggers of the line. */
export type PickerPlace = { line: Element; index: number };

export function pickerTriggers(line: Element): HTMLElement[] {
  return [...line.querySelectorAll<HTMLElement>(PICKER_TRIGGER_SELECTOR)];
}

export function pickerPlace(trigger: HTMLElement): PickerPlace {
  const line = trigger.closest(PICKER_LINE_SELECTOR)!;

  return { line, index: pickerTriggers(line).indexOf(trigger) };
}

/**
 * The element for the focus of a picker that left its place: the picker in
 * that place now, else the last picker, else the message field. Null when the
 * line left too.
 */
export function pickerPlaceFocus({ line, index }: PickerPlace): HTMLElement | null {
  if (!line.isConnected) {
    return null;
  }
  const triggers = pickerTriggers(line);

  return triggers[index] ?? triggers.at(-1) ?? line.closest("form")!.querySelector<HTMLElement>(KIT_INPUT);
}

/**
 * The `onFocusLost` of each picker of the line. When a picker leaves with the
 * focus in it while the line stays, the focus goes by `pickerPlaceFocus`. When
 * the line leaves too, `onLineLost` runs.
 */
export function pickerFocusLost(onLineLost: () => void): PickerFocusLost {
  return (trigger) => {
    const place = pickerPlace(trigger);

    // After the commit, when the pickers that take its place are in the page.
    queueMicrotask(() => {
      // A layout effect of the same commit can move the focus first.
      if (!focusDropped()) {
        return;
      }
      const next = pickerPlaceFocus(place);
      if (next === null) {
        onLineLost();
        return;
      }
      focusInView(next);
    });
  };
}
