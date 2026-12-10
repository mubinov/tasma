import { useState } from "react";

/**
 * The open state of a picker menu. The menu closes when the ordered list of
 * its values changes, and Base UI gives the focus back to its trigger.
 */
export function usePickerMenuOpen(values: readonly string[]): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(false);
  const valuesKey = JSON.stringify(values);
  const [shownKey, setShownKey] = useState(valuesKey);

  if (valuesKey !== shownKey) {
    setShownKey(valuesKey);
    setOpen(false);
  }

  return [open, setOpen];
}
