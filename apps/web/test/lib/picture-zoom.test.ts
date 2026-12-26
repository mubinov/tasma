import { describe, expect, it } from "vitest";
import {
  fillPercent,
  fitPercent,
  limitedPercent,
  lowestPercent,
  nextStep,
  partAt,
  roundedPercent,
  scrollToPart,
} from "../../src/lib/picture-zoom";

const AREA = { width: 400, height: 300 };

describe("the size of fit", () => {
  it.each([
    ["a wide picture", { width: 1600, height: 300 }, 25],
    ["a tall picture", { width: 400, height: 3000 }, 10],
    ["a small picture, which is not enlarged", { width: 24, height: 24 }, 100],
    ["a picture of the size of the area", AREA, 100],
  ])("of %s", (_name, picture, percent) => {
    expect(fitPercent(picture, AREA)).toBe(percent);
  });
});

describe("the size that fills the area", () => {
  it("is the size of fit, and is more than 100 for a small picture", () => {
    expect(fillPercent({ width: 1600, height: 300 }, AREA)).toBe(25);
    expect(fillPercent({ width: 400, height: 3000 }, AREA)).toBe(10);
    expect(fillPercent({ width: 100, height: 150 }, AREA)).toBe(200);
  });
});

describe("the next step", () => {
  it.each([
    ["in from a step", 100, "in", 150],
    ["out from a step", 100, "out", 75],
    ["in from between two steps", 32.4, "in", 50],
    ["out from between two steps", 32.4, "out", 25],
    ["in from below the first step", 3.5, "in", 10],
    ["in at the highest zoom", 400, "in", 400],
    ["in from between the last two steps", 350, "in", 400],
    ["in from a size that shows as 25%", 24.6, "in", 50],
    ["out from a size that shows as 25%", 25.4, "out", 10],
  ] as const)("%s", (_name, percent, direction, next) => {
    expect(nextStep(percent, direction, 3.5)).toBe(next);
  });

  it("out goes to the lowest zoom when no lower step remains", () => {
    expect(nextStep(10, "out", 3.5)).toBe(3.5);
    expect(nextStep(7, "out", 3.5)).toBe(3.5);
    expect(nextStep(10, "out", 32)).toBe(10);
  });
});

describe("the limits", () => {
  it("are 10% and 400%, or the size of fit when it is lower than 10%", () => {
    expect(lowestPercent(32)).toBe(10);
    expect(lowestPercent(3.5)).toBe(3.5);

    expect([5, 60.5, 900].map((percent) => limitedPercent(percent, 32))).toEqual([10, 60.5, 400]);
    expect([1, 5, 900].map((percent) => limitedPercent(percent, 3.5))).toEqual([3.5, 5, 400]);
  });

  it("hold for the end of a pinch, which is a whole percent or a limit", () => {
    expect([10, 60.4, 60.5, 400].map((percent) => roundedPercent(percent, 32))).toEqual([10, 60, 61, 400]);
    // 3.6 rounds to 4, and 3.3 rounds to less than the limit.
    expect(roundedPercent(3.6, 3.6)).toBe(3.6);
    expect(roundedPercent(3.4, 3.3)).toBe(3.3);
  });
});

describe("the scroll position after a zoom", () => {
  type Lengths = Parameters<typeof partAt>[2];
  const scrollAfter = (point: number, scroll: number, before: Lengths, after: Lengths) =>
    scrollToPart(partAt(point, scroll, before), point, after);

  it("keeps the point of the picture in its place", () => {
    expect(partAt(200, 100, { area: 400, picture: 1000 })).toBe(0.3);
    expect(scrollToPart(0.3, 200, { area: 400, picture: 2000 })).toBe(400);
    expect(scrollAfter(200, 400, { area: 400, picture: 2000 }, { area: 400, picture: 1000 })).toBe(100);
  });

  it("starts from the place of a picture that is centered, because it is smaller than the area", () => {
    // The picture starts at 100 px, so the point is at a quarter of it.
    expect(partAt(150, 0, { area: 400, picture: 200 })).toBe(0.25);
    expect(scrollAfter(150, 0, { area: 400, picture: 200 }, { area: 400, picture: 2000 })).toBe(350);
  });

  it("is 0 for a picture that gets smaller than the area", () => {
    expect(scrollAfter(150, 700, { area: 400, picture: 2000 }, { area: 400, picture: 200 })).toBe(0);
  });

  it("stays inside the picture", () => {
    const before = { area: 400, picture: 1000 };
    expect(scrollAfter(400, 0, before, { area: 400, picture: 500 })).toBe(0);
    expect(scrollAfter(0, 600, before, { area: 400, picture: 500 })).toBe(100);
  });

  it("allows for the space that the scroll bars take", () => {
    // The center of 400 px is the center of the picture before, and is at 1,000 px of the picture after.
    expect(scrollAfter(200, 0, { area: 400, picture: 400 }, { area: 385, picture: 2000 })).toBe(800);
  });

  it("is the nearest whole number", () => {
    expect(scrollToPart(0.3336, 0, { area: 400, picture: 1000 })).toBe(334);
    expect(scrollToPart(0.3334, 0, { area: 400, picture: 1000 })).toBe(333);
  });
});
