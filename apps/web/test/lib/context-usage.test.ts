import { describe, expect, it } from "vitest";
import { contextHigh, contextPercent, tokenCountText } from "../../src/lib/context-usage";

describe("contextPercent and contextHigh", () => {
  it.each([
    [18_342, 200_000, 9, false],
    [0, 200_000, 0, false],
    [158_900, 200_000, 79, false],
    [159_000, 200_000, 80, true],
    [200_000, 200_000, 100, true],
    [450_000, 200_000, 225, true],
  ])("gives %i of %i as %i percent, high: %s", (used, size, percent, high) => {
    expect(contextPercent({ used, size })).toBe(percent);
    expect(contextHigh({ used, size })).toBe(high);
  });
});

describe("tokenCountText", () => {
  it.each([
    [0, "0"],
    [999, "999"],
    [1000, "1k"],
    [1499, "1k"],
    [18_342, "18k"],
    [258_400, "258k"],
    [999_499, "999k"],
    [999_500, "1M"],
    [1_000_000, "1M"],
    [1_048_576, "1M"],
    [1_500_000, "1.5M"],
    [12_340_000, "12.3M"],
  ])("gives %i as %s", (count, text) => {
    expect(tokenCountText(count)).toBe(text);
  });
});
