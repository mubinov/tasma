import { describe, expect, it } from "vitest";
import { pressedLetter } from "../../src/lib/pressed-letter";

describe("pressedLetter", () => {
  it.each([
    ["M", "KeyM", "M"],
    ["m", "KeyM", "M"],
    ["f", "KeyF", "F"],
  ])("reads the Latin letter %s in upper case", (key, code, letter) => {
    expect(pressedLetter({ key, code })).toBe(letter);
  });

  it("reads a layout that types no Latin letter by the place of the key", () => {
    expect(pressedLetter({ key: "Ь", code: "KeyM" })).toBe("M");
    expect(pressedLetter({ key: "а", code: "KeyF" })).toBe("F");
    expect(pressedLetter({ key: "Dead", code: "KeyE" })).toBe("E");
  });

  it("reads the letter that a Latin layout types, not the place of the key", () => {
    expect(pressedLetter({ key: "m", code: "KeyV" })).toBe("M");
  });

  it("reads no letter from a key that is not at the place of a letter", () => {
    expect(pressedLetter({ key: "!", code: "Digit1" })).toBeNull();
    expect(pressedLetter({ key: "Shift", code: "ShiftLeft" })).toBeNull();
  });
});
