import { describe, expect, it } from "vitest";
import { fileName } from "../../src/lib/path-in";

describe("the name of a file", () => {
  it.each([
    ["/work/saga/src/cart.ts", "cart.ts"],
    ["src/cart.ts", "cart.ts"],
    ["cart.ts", "cart.ts"],
  ])("of %s is %s", (path, name) => {
    expect(fileName(path)).toBe(name);
  });
});
