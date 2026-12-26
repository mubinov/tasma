import { describe, expect, it } from "vitest";
import { measurePath } from "../../src/lib/svg-path";

const size = (path: string) => measurePath(path)?.size;
const crossings = (path: string) => measurePath(path)?.crossings;

describe("the size of a path is the distance from the origin to", () => {
  it.each([
    ["the end of a line", "M0 0L30 40H5V7", 50],
    ["the end of a relative line", "M10 0l20 40h5v7h-9z", Math.hypot(35, 47)],
    ["a move with nothing after it", "M0 0m30 40", 50],
    ["a move that goes far and comes back", "M0 0m900 0m-900 0C0 0 0 9 0 4z", 900],
    ["a second pair of a move", "M0 0 30 40m-30-40 0 0", 50],
    ["a point after the return to the start of the shape", "m100 0h-90zv0h20", 120],
    ["a point after a second shape", "M50 0h1zm7 0l1 1zh3", 60],
    ["a control point of a cubic curve", "M10 10C0 40 50 0 11 10", 50],
    ["a control point of a relative cubic curve", "M10 0c0 1 40 0 1 0", 50],
    ["a control point of a quadratic curve", "M10 10Q0 40 11 10", 40],
    ["a control point of a relative quadratic curve", "M10 0q30 0 1 0", 40],
    ["the largest point of more curves", "M0 0c0 1 0 2 0 3 0 1 0 9 0 3 0 1 0 2 0 3", 12],
    ["the reflected point of a smooth cubic curve", "M0 0C0 0 0-30 0 0S0 0 1 0", 30],
    ["the reflected point of a relative smooth cubic curve", "M0 0c0 0 0 5 0 10s0 0 1 0", 15],
    ["the reflected point of a smooth quadratic curve", "M0 0Q0 5 0 10T0 1", 15],
    ["the control points of a run of smooth curves, which go further out with each one", "M0 0q0 1 0 0t0 1 0-1 0 1 0-1", 5],
  ])("%s", (_name, path, expected) => {
    expect(size(path)).toBeCloseTo(expected, 9);
  });

  it("no reflected point when the command before a smooth curve is not a curve of its kind", () => {
    expect(size("M0 0C0 0 0-5 0 10h0S0 0 1 0T0 0")).toBe(10);
    expect(size("M0 0Q0-5 0 10S0 0 1 0")).toBe(10);
  });
});

describe("the size of a path with an arc is at least", () => {
  it.each([
    ["the larger radius", "M0 0A9 8 30 0 1 1 0", 9],
    ["the larger radius of a relative arc", "M1 0a8 9 30 1 0 1 0", 9],
    ["a radius with a sign", "M0 0a-9-8 0 0 1 1 0", 9],
    ["the most that a browser can enlarge the radii, which it does in the same ratio", "M4 0a4 1e-3 32 0 1 1 0", 20_000],
    ["that for a point that is not on the arc, because the end of a short arc is not exact in a browser", "M0 0a4 1e-3 0 0 1 0 0M5 0", 20_000],
    ["the radius of an arc with flags that have no space", "M0 0a5 5 0 1010 0a5 5 0 01.5 0", 10.5],
  ])("%s", (_name, path, expected) => {
    expect(size(path)).toBeCloseTo(expected, 9);
  });

  it("nothing for a radius of zero, because the arc is then a line", () => {
    expect(size("M0 0A0 9 0 0 1 5 0a9 0 0 0 1 1 0")).toBe(6);
  });
});

it("counts how many times a line across the picture can cross the path", () => {
  expect(crossings("")).toBe(0);
  expect(crossings("M0 0 1 1l1 1h1v1z")).toBe(5);
  expect(crossings("M0 0q1 1 1 1t1 1")).toBe(4);
  expect(crossings("M0 0c1 1 1 1 1 1s1 1 1 1")).toBe(6);
  expect(crossings("M0 0a1 1 0 0 1 1 1")).toBe(3);
  expect(crossings("M4 0v9-9 9-9")).toBe(4);
});

it("counts each start and each end of a shape", () => {
  const caps = (path: string) => measurePath(path)?.caps;

  expect(caps("")).toBe(0);
  expect(caps("M0 0h9")).toBe(1);
  expect(caps("M0 0 1 1zh0zm1 1 1 1")).toBe(4);
});

it("reads each form of a number", () => {
  expect(size("\n M 1 , 1.5\tQ10.0,.45 , 11-.5.5")).toBeUndefined();
  expect(size("\n M 0 , 1.5\tQ30.0,40 , 11-.5")).toBe(50);
  expect(size("M0 0q.5.5-30-400e-1 0 0+1 1")).toBeCloseTo(50, 9);
});

it.each([
  ["no move at its start", "L1 1"],
  ["an unknown command", "M0 0R1 1"],
  ["a number after the end of a shape", "M0 0z1 1"],
  ["too few numbers", "M0 0C1 1 1 1"],
  ["a point with no digit after it", "M0 0L1. 1"],
  ["two commas", "M0,,0"],
  ["a flag that is not 0 or 1", "M0 0a1 1 0 2 1 1 1"],
  ["a space that is not a space of SVG", "M0\u00a00"],
  ["words", "none"],
])("does not read a path with %s, where a browser stops", (_name, path) => {
  expect(measurePath(path)).toBeUndefined();
});

it("does not read a number that gets larger by its exponent", () => {
  expect(measurePath("M0 0L1e1 1")).toBeUndefined();
  expect(measurePath("M0 0L1e+1 1")).toBeUndefined();
});
