const LATIN_LETTER = /^[a-z]$/i;

const LETTER_CODE = /^Key([A-Z])$/;

/**
 * The letter of a key press in upper case: the Latin letter that it types,
 * else, for a layout that types no Latin letter, Cyrillic for example, the
 * letter at the place of the key.
 */
export function pressedLetter({ key, code }: { key: string; code: string }): string | null {
  return LATIN_LETTER.test(key) ? key.toUpperCase() : (LETTER_CODE.exec(code)?.[1] ?? null);
}
