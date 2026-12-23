/** Focuses the control before or after `field` in its form. The caller makes sure that there is one. */
export function focusBeside(field: HTMLElement, side: "before" | "after"): void {
  const controls = [...field.closest("form")!.querySelectorAll<HTMLElement>("input, textarea, button")]
    .filter(({ tabIndex }) => tabIndex >= 0);

  controls[controls.indexOf(field) + (side === "before" ? -1 : 1)]!.focus();
}
