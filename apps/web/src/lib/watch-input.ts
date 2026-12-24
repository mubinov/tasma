const MODIFIER_KEYS: ReadonlySet<string> = new Set(["Alt", "CapsLock", "Control", "Fn", "Meta", "Shift"]);

/**
 * Calls `onInput` at each key press in the target and at each event of
 * `types`, also when an element stops the event. A modifier key alone, which
 * VoiceOver uses, and the repeat of a held key do not count. Returns the
 * function that ends the watch.
 */
export function watchInput(
  target: EventTarget,
  types: readonly ("click" | "pointerdown" | "wheel")[],
  onInput: () => void,
): () => void {
  function onKeyDown(event: Event): void {
    const { key, repeat } = event as KeyboardEvent;
    if (!repeat && !MODIFIER_KEYS.has(key)) {
      onInput();
    }
  }

  target.addEventListener("keydown", onKeyDown, true);
  for (const type of types) {
    target.addEventListener(type, onInput, { capture: true, passive: true });
  }
  return () => {
    target.removeEventListener("keydown", onKeyDown, true);
    for (const type of types) {
      target.removeEventListener(type, onInput, true);
    }
  };
}
