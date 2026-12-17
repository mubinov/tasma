import { describe, expect, it } from "vitest";
import { fileSize } from "../../src/lib/file-size";

describe("fileSize", () => {
  it.each<[number, string]>([
    [0, "0 bytes"],
    [1, "1 byte"],
    [999, "999 bytes"],
    [1_000, "1 KB"],
    [1_001, "2 KB"],
    [14_000, "14 KB"],
    [14_001, "15 KB"],
    [999_000, "999 KB"],
    [999_001, "1 MB"],
    [1_000_000, "1 MB"],
    [1_000_001, "1.1 MB"],
    [5_000_000, "5 MB"],
    [5_000_001, "5.1 MB"],
    [12_000_000, "12 MB"],
    [999_900_000, "999.9 MB"],
    [999_900_001, "1 GB"],
    [999_999_999, "1 GB"],
    [1_000_000_000, "1 GB"],
    [1_000_000_001, "1.1 GB"],
    [2_500_000_000, "2.5 GB"],
  ])("writes %d bytes as %s", (bytes, text) => {
    expect(fileSize(bytes)).toBe(text);
  });
});
