import type { Schedule } from "@tasma/protocol";
import { describe, expect, it } from "vitest";
import { firstOrder, keepOrder, scheduleKey } from "../../src/lib/schedule-order";

/** A schedule of the project LAB with the next run at `hour`, or off. */
function schedule(id: number, hour?: number, tag = "LAB"): Schedule {
  return {
    tag,
    id,
    name: `Schedule ${String(id)}`,
    prompt: "Do the work",
    days: ["mon"],
    times: ["09:00"],
    enabled: hour !== undefined,
    ...(hour === undefined ? {} : { next: new Date(2026, 11, 22, hour).toISOString() }),
  };
}

function ids(schedules: readonly Schedule[]): number[] {
  return schedules.map(({ id }) => id);
}

describe("firstOrder", () => {
  it("puts the soonest run first and the rows that are off last", () => {
    expect(ids(firstOrder([schedule(1), schedule(2, 12), schedule(3, 9), schedule(4, 10)]))).toEqual([3, 4, 2, 1]);
  });

  it("keeps the order of the daemon for equal rows", () => {
    expect(ids(firstOrder([schedule(4), schedule(3, 9), schedule(1), schedule(2, 9)]))).toEqual([3, 2, 4, 1]);
  });
});

describe("keepOrder", () => {
  const keys = [schedule(1, 9), schedule(2, 11), schedule(3, 13), schedule(4)].map(scheduleKey);

  it.each<[string, Schedule[], number[]]>([
    ["a changed next run", [schedule(1, 20), schedule(2, 11), schedule(3, 13), schedule(4)], [1, 2, 3, 4]],
    ["a row that turns off", [schedule(1), schedule(2, 11), schedule(3, 13), schedule(4)], [1, 2, 3, 4]],
    ["a row that turns on", [schedule(1, 9), schedule(2, 11), schedule(3, 13), schedule(4, 8)], [1, 2, 3, 4]],
    ["another order of the daemon", [schedule(4), schedule(3, 13), schedule(2, 11), schedule(1, 9)], [1, 2, 3, 4]],
    ["a removed row", [schedule(1, 9), schedule(3, 13), schedule(4)], [1, 3, 4]],
  ])("keeps the places with %s", (_name, schedules, expected) => {
    expect(ids(keepOrder(schedules, keys))).toEqual(expected);
  });

  it.each<[string, Schedule[], number[]]>([
    ["before the first row with a later next run", [schedule(9, 10)], [1, 9, 2, 3, 4]],
    ["after a row with an equal next run", [schedule(9, 11)], [1, 2, 9, 3, 4]],
    ["after the last row with a next run", [schedule(9, 15)], [1, 2, 3, 9, 4]],
    ["at the end when it is off", [schedule(9)], [1, 2, 3, 4, 9]],
    ["one after the other in the first order", [schedule(8, 16), schedule(7), schedule(9, 15)], [1, 2, 3, 9, 8, 4, 7]],
  ])("places a new row %s", (_name, added, expected) => {
    const all = [...added, schedule(1, 9), schedule(2, 11), schedule(3, 13), schedule(4)];

    expect(ids(keepOrder(all, keys))).toEqual(expected);
  });

  it("places a new row after the last row with a next run when an off row is before that row", () => {
    const all = [schedule(1), schedule(2, 11), schedule(3), schedule(4), schedule(9, 15)];

    expect(ids(keepOrder(all, keys))).toEqual([1, 2, 9, 3, 4]);
  });

  it("places a new row at the start when every row is off", () => {
    expect(ids(keepOrder([schedule(1), schedule(2), schedule(9, 15)], keys))).toEqual([9, 1, 2]);
  });

  it("knows a row by its project and its id", () => {
    const all = [schedule(1, 9, "SHOP"), schedule(1, 20), schedule(2, 11)];

    expect(keepOrder(all, keys).map(scheduleKey)).toEqual([all[0]!, all[1]!, all[2]!].map(scheduleKey));
  });
});
