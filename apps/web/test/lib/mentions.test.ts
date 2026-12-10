import { describe, expect, it } from "vitest";
import {
  exactTaskTest,
  matchMention,
  mentionCount,
  mentionFiles,
  mentionGroup,
  mentionLabel,
  mentionTasks,
  mentionWords,
  searchFiles,
  searchMentions,
  searchTasks,
  type MentionFile,
  type MentionItem,
  type MentionTask,
} from "../../src/lib/mentions";
import { taggedEntry } from "../board-fixtures";

function task(number: number, title = `Task ${String(number)}`, status = "To Do"): MentionTask {
  return { kind: "task", id: `SHOP-${String(number)}`, title, status };
}

function file(path: string): MentionFile {
  return mentionFiles([path])[0]!;
}

function ids(tasks: readonly MentionTask[]): string[] {
  return tasks.map(({ id }) => id);
}

function paths(files: readonly MentionFile[]): string[] {
  return files.map(({ path }) => path);
}

/** The path of each file and the id of each task. */
function texts(items: readonly MentionItem[]): string[] {
  return items.map((item) => (item.kind === "file" ? item.path : item.id));
}

function noCut(): boolean {
  return false;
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
      { kind: "task", id: "SHOP-100", title: "Archive old carts", status: "Done" },
      { kind: "task", id: "SHOP-14", title: "Add a health check route", status: "In Progress" },
      { kind: "task", id: "SHOP-9", title: "Seed data for orders", status: "To Do" },
      { kind: "task", id: "SHOP-7", title: "Show the delivery date", status: "Done" },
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

describe("exactTaskTest", () => {
  it("is true for the task whose id is the search, with no regard to case", () => {
    expect(exactTaskTest("shop-14")(task(14))).toBe(true);
    expect(exactTaskTest("SHOP-14")(task(14))).toBe(true);
    expect(exactTaskTest("shop-1")(task(14))).toBe(false);
  });

  it("is true for the task whose number is the number of a search of digits", () => {
    expect(exactTaskTest("14")(task(14))).toBe(true);
    expect(exactTaskTest("014")(task(14))).toBe(true);
    expect(exactTaskTest("4")(task(14))).toBe(false);
    expect(exactTaskTest("14a")(task(14))).toBe(false);
  });
});

describe("mentionFiles", () => {
  it("gives the name and the folder of each path, in the order of the list", () => {
    expect(mentionFiles(["README.md", "src/pages/checkout/checkout.css"])).toEqual([
      { kind: "file", path: "README.md", name: "README.md", folder: "", lowerName: "readme.md", lowerPath: "readme.md" },
      {
        kind: "file",
        path: "src/pages/checkout/checkout.css",
        name: "checkout.css",
        folder: "src/pages/checkout/",
        lowerName: "checkout.css",
        lowerPath: "src/pages/checkout/checkout.css",
      },
    ]);
  });

  it("gives no file for no path", () => {
    expect(mentionFiles([])).toEqual([]);
  });
});

describe("searchFiles", () => {
  const FILES = mentionFiles([
    "README.md",
    "pre-checkout.ts",
    "src/pages/checkout/index.tsx",
    "src/pages/checkout/checkout.css",
    "test/Checkout.test.ts",
    "src/pages/cart/cart.css",
  ]);

  it("keeps all files in the order of the list for an empty search", () => {
    expect(searchFiles(FILES, "")).toBe(FILES);
  });

  it("puts the names that start with the search first, then the other names that hold it, then the other paths", () => {
    expect(paths(searchFiles(FILES, "check"))).toEqual([
      "src/pages/checkout/checkout.css",
      "test/Checkout.test.ts",
      "pre-checkout.ts",
      "src/pages/checkout/index.tsx",
    ]);
  });

  it("finds the names and the paths with no regard to case", () => {
    expect(paths(searchFiles(FILES, "CHECKOUT.TE"))).toEqual(["test/Checkout.test.ts"]);
    expect(paths(searchFiles(FILES, "readme"))).toEqual(["README.md"]);
    expect(paths(searchFiles(FILES, "SRC/PAGES/CART"))).toEqual(["src/pages/cart/cart.css"]);
  });

  it("matches a search with a / by the path alone, in the order of the list", () => {
    expect(paths(searchFiles(FILES, "pages/check"))).toEqual([
      "src/pages/checkout/index.tsx",
      "src/pages/checkout/checkout.css",
    ]);
    expect(paths(searchFiles(FILES, "checkout/c"))).toEqual(["src/pages/checkout/checkout.css"]);
  });

  it("finds nothing for a search that no path holds", () => {
    expect(searchFiles(FILES, "invoice")).toEqual([]);
  });
});

describe("searchMentions", () => {
  const FILES = mentionFiles(["icon-14.png", "docs/shop-14-notes.md", "src/pages/checkout/checkout.css"]);

  const TASKS = [task(140, "Cache the price list"), task(14, "Add a health check route"), task(7, "Check the totals")];

  it("gives all files, then all tasks, for an empty search", () => {
    expect(texts(searchMentions(FILES, TASKS, ""))).toEqual([
      "icon-14.png",
      "docs/shop-14-notes.md",
      "src/pages/checkout/checkout.css",
      "SHOP-140",
      "SHOP-14",
      "SHOP-7",
    ]);
  });

  it("gives the files of the search, then its tasks", () => {
    expect(texts(searchMentions(FILES, TASKS, "check"))).toEqual(["src/pages/checkout/checkout.css", "SHOP-14", "SHOP-7"]);
    expect(texts(searchMentions(FILES, TASKS, "icon"))).toEqual(["icon-14.png"]);
  });

  it("puts the tasks first when the search names a task exactly", () => {
    expect(texts(searchMentions(FILES, TASKS, "14"))).toEqual(["SHOP-14", "SHOP-140", "icon-14.png", "docs/shop-14-notes.md"]);
    expect(texts(searchMentions(FILES, TASKS, "shop-14"))).toEqual(["SHOP-14", "SHOP-140", "docs/shop-14-notes.md"]);
  });

  it("keeps the files first when the search names no task exactly", () => {
    expect(texts(searchMentions(FILES, TASKS, "shop-1"))).toEqual(["docs/shop-14-notes.md", "SHOP-140", "SHOP-14"]);
  });

  it("finds nothing for a search that no file and no task holds", () => {
    expect(searchMentions(FILES, TASKS, "invoice")).toEqual([]);
  });
});

describe("the words of a file", () => {
  it("name a row by the name, then the folder", () => {
    expect(mentionLabel(file("src/pages/checkout/checkout.css"))).toBe("checkout.css, src/pages/checkout/");
    expect(mentionWords(file("src/pages/checkout/checkout.css"))).toBe("checkout.css, src/pages/checkout/");
  });

  it("name a file at the top of the folder by its name alone", () => {
    expect(mentionLabel(file("README.md"))).toBe("README.md");
    expect(mentionWords(file("README.md"))).toBe("README.md");
  });

  it("do not cut a long path", () => {
    const folder = "components/order/summary/".repeat(5);

    expect(mentionWords(file(`${folder}order-summary-delivery-date.test.tsx`))).toBe(
      `order-summary-delivery-date.test.tsx, ${folder}`,
    );
  });
});

describe("mentionGroup", () => {
  it("puts a file in Files and a task in Tasks", () => {
    expect(mentionGroup(file("README.md"))).toBe("Files");
    expect(mentionGroup(task(14))).toBe("Tasks");
  });
});

describe("mentionCount", () => {
  const FOUR_FILES = mentionFiles(["a.ts", "b.ts", "c.ts", "d.ts"]);

  it("counts each group in its order", () => {
    expect(mentionCount([...FOUR_FILES, task(14)], noCut)).toBe("4 files, 1 task");
    expect(mentionCount([task(14), ...FOUR_FILES.slice(0, 3)], noCut)).toBe("1 task, 3 files");
  });

  it("counts one group alone", () => {
    expect(mentionCount([file("README.md")], noCut)).toBe("1 file");
    expect(mentionCount([task(14), task(9), task(7)], noCut)).toBe("3 tasks");
  });

  it("says type to find more after each group that the limit cut", () => {
    expect(mentionCount([...FOUR_FILES, task(14)], (group) => group === "Files")).toBe(
      "4 files, type to find more, 1 task",
    );
    expect(mentionCount([...FOUR_FILES, task(14)], (group) => group === "Tasks")).toBe(
      "4 files, 1 task, type to find more",
    );
    expect(mentionCount([...FOUR_FILES, task(14), task(9)], () => true)).toBe(
      "4 files, type to find more, 2 tasks, type to find more",
    );
    expect(mentionCount([task(14), task(9)], () => true)).toBe("2 tasks, type to find more");
  });
});

describe("the words of a task", () => {
  it("name a row by its id, its full title and its status", () => {
    expect(mentionLabel(task(14, "Add a health check route", "In Progress"))).toBe(
      "SHOP-14, Add a health check route, In Progress",
    );
  });

  it("say a long title cut to 100 characters", () => {
    const title = "Show the delivery date in the order summary of the checkout page ".repeat(3).trim();

    expect(mentionWords(task(7, title, "Done"))).toBe(`SHOP-7, ${title.slice(0, 99)}…, Done`);
    expect(mentionWords(task(14, "Add a health check route", "In Progress"))).toBe(
      "SHOP-14, Add a health check route, In Progress",
    );
  });
});
