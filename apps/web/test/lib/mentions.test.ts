import { describe, expect, it } from "vitest";
import {
  matchMention,
  mentionTasks,
  searchTasks,
  taskCount,
  taskLabel,
  taskWords,
  type MentionTask,
} from "../../src/lib/mentions";
import { taggedEntry } from "../board-fixtures";

function task(number: number, title = `Task ${String(number)}`, status = "To Do"): MentionTask {
  return { id: `SHOP-${String(number)}`, title, status };
}

function ids(tasks: readonly MentionTask[]): string[] {
  return tasks.map(({ id }) => id);
}

describe("matchMention", () => {
  it("matches an @ at the start of the field, with the search up to the caret and the end of the word", () => {
    expect(matchMention("@sho", 4)).toEqual({ query: "sho", offset: 0, endOffset: 4 });
    expect(matchMention("@", 1)).toEqual({ query: "", offset: 0, endOffset: 1 });
  });

  it("matches an @ after a space, a tab and a line break", () => {
    expect(matchMention("see @sho", 8)).toEqual({ query: "sho", offset: 4, endOffset: 8 });
    expect(matchMention("see\t@sho", 8)).toEqual({ query: "sho", offset: 4, endOffset: 8 });
    expect(matchMention("see\n@sho", 8)).toEqual({ query: "sho", offset: 4, endOffset: 8 });
  });

  it("does not match an @ after a letter", () => {
    expect(matchMention("name@example.com", 16)).toBeNull();
    expect(matchMention("name@", 5)).toBeNull();
  });

  it("does not match with the caret before the @, at the @, or after a space in the word", () => {
    expect(matchMention("see @sho", 3)).toBeNull();
    expect(matchMention("see @sho", 4)).toBeNull();
    expect(matchMention("@sho more", 5)).toBeNull();
    expect(matchMention("@sho more", 9)).toBeNull();
  });

  it("gives the end of the word with the caret inside it", () => {
    expect(matchMention("see @shop-14 now", 6)).toEqual({ query: "s", offset: 4, endOffset: 12 });
    expect(matchMention("@shop\nmore", 3)).toEqual({ query: "sh", offset: 0, endOffset: 5 });
  });

  it("matches the word that holds the caret, not an earlier one", () => {
    expect(matchMention("@one @two", 9)).toEqual({ query: "two", offset: 5, endOffset: 9 });
    expect(matchMention("@one @two", 2)).toEqual({ query: "o", offset: 0, endOffset: 4 });
  });

  it("matches after a run of 50,000 characters with no space in linear time", () => {
    const text = `${"x".repeat(50_000)} @sh`;
    const before = performance.now();

    expect(matchMention(text, text.length)).toEqual({ query: "sh", offset: 50_001, endOffset: 50_004 });
    expect(matchMention(text, 50_000)).toBeNull();
    expect(performance.now() - before).toBeLessThan(1_000);
  });
});

describe("mentionTasks", () => {
  it("gives all entries, closed tasks too, newest first by the number of the id", () => {
    const entries = [
      taggedEntry("SHOP", 9, { title: "Seed data for orders", status: "To Do" }),
      taggedEntry("SHOP", 14, { title: "Add a health check route", status: "In Progress" }),
      taggedEntry("SHOP", 7, { title: "Show the delivery date", status: "Done" }),
      taggedEntry("SHOP", 100, { title: "Archive old carts", status: "Done" }),
    ];

    expect(mentionTasks(entries)).toEqual([
      { id: "SHOP-100", title: "Archive old carts", status: "Done" },
      { id: "SHOP-14", title: "Add a health check route", status: "In Progress" },
      { id: "SHOP-9", title: "Seed data for orders", status: "To Do" },
      { id: "SHOP-7", title: "Show the delivery date", status: "Done" },
    ]);
  });

  it("gives no task for no entry", () => {
    expect(mentionTasks([])).toEqual([]);
  });
});

describe("searchTasks", () => {
  const TASKS = [
    task(140, "Cache the price list"),
    task(114, "Add a coupon field"),
    task(41, "Fix the 14 day return rule"),
    task(14, "Add a health check route"),
    task(9, "Seed data for orders"),
    task(7, "Show the delivery date"),
  ];

  it("keeps all tasks, newest first, for an empty search", () => {
    expect(searchTasks(TASKS, "")).toBe(TASKS);
  });

  it("puts the task of the number first, then the ids that hold the digits, then the titles", () => {
    expect(ids(searchTasks(TASKS, "14"))).toEqual(["SHOP-14", "SHOP-140", "SHOP-114", "SHOP-41"]);
  });

  it("puts the task of the number first also with leading zeros", () => {
    expect(ids(searchTasks(TASKS, "014"))).toEqual(["SHOP-14"]);
  });

  it("puts the task whose id is the search first, with no regard to case", () => {
    expect(ids(searchTasks(TASKS, "shop-14"))).toEqual(["SHOP-14", "SHOP-140"]);
  });

  it("finds the titles with no regard to case, newest first", () => {
    expect(ids(searchTasks(TASKS, "ADD"))).toEqual(["SHOP-114", "SHOP-14"]);
    expect(ids(searchTasks(TASKS, "the"))).toEqual(["SHOP-140", "SHOP-41", "SHOP-7"]);
  });

  it("puts the ids that hold the search before the titles that hold it", () => {
    expect(ids(searchTasks(TASKS, "shop"))).toEqual(ids(TASKS));
    expect(ids(searchTasks(TASKS, "p-1"))).toEqual(["SHOP-140", "SHOP-114", "SHOP-14"]);
  });

  it("finds nothing for a search that no id and no title holds", () => {
    expect(searchTasks(TASKS, "invoice")).toEqual([]);
  });
});

describe("the words of a task", () => {
  it("name a row by its id, its full title and its status", () => {
    expect(taskLabel(task(14, "Add a health check route", "In Progress"))).toBe(
      "SHOP-14, Add a health check route, In Progress",
    );
  });

  it("say a long title cut to 100 characters", () => {
    const title = "Show the delivery date in the order summary of the checkout page ".repeat(3).trim();

    expect(taskWords(task(7, title, "Done"))).toBe(`SHOP-7, ${title.slice(0, 99)}…, Done`);
    expect(taskWords(task(14, "Add a health check route", "In Progress"))).toBe(
      "SHOP-14, Add a health check route, In Progress",
    );
  });

  it("count the rows", () => {
    expect(taskCount([task(14)], false)).toBe("1 task");
    expect(taskCount([task(14), task(9), task(7)], false)).toBe("3 tasks");
  });

  it("count the rows of a search that finds more tasks than the rows", () => {
    expect(taskCount([task(14), task(9)], true)).toBe("2 tasks, type to find more");
  });
});
