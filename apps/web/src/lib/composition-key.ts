/**
 * A key that goes to an IME composition, by the rule of the kit. WebKit sends the Enter that commits a composition
 * after `compositionend`, with `isComposing` false and `keyCode` 229.
 */
export function isCompositionKey(event: KeyboardEvent): boolean {
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- only `keyCode` marks the Enter that commits it
  return event.isComposing || event.keyCode === 229;
}
