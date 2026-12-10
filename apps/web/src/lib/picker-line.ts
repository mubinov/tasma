import { focusInView, KIT_INPUT } from "./focus-in-view";
import { focusDropped } from "./use-focus-lost";

const LINE = "data-picker-line";

const TRIGGER = "data-picker-trigger";

/** The attribute of the picker line under the composer card. */
export const PICKER_LINE_MARK = { [LINE]: "" };

/** The attribute of each trigger of the picker line. */
export const PICKER_TRIGGER_MARK = { [TRIGGER]: "" };

/** Gets the trigger of a picker that left the page with the focus in it. */
export type PickerFocusLost = (trigger: HTMLElement) => void;

function pickerTriggers(line: Element): HTMLElement[] {
  return [...line.querySelectorAll<HTMLElement>(`[${TRIGGER}]`)];
}

/**
 * The `onFocusLost` of each picker of the line. When a picker leaves with the
 * focus in it while the line stays, the focus goes to the picker in its place,
 * else to the last picker, else to the message field. When the line leaves
 * too, `onLineLost` runs.
 */
export function pickerFocusLost(onLineLost: () => void): PickerFocusLost {
  return (trigger) => {
    const line = trigger.closest(`[${LINE}]`)!;
    const index = pickerTriggers(line).indexOf(trigger);

    // After the commit, when the pickers that take its place are in the page.
    queueMicrotask(() => {
      // A layout effect of the same commit can move the focus first.
      if (!focusDropped()) {
        return;
      }
      if (!line.isConnected) {
        onLineLost();
        return;
      }
      const triggers = pickerTriggers(line);
      focusInView(triggers[index] ?? triggers.at(-1) ?? line.closest("form")!.querySelector<HTMLElement>(KIT_INPUT));
    });
  };
}
