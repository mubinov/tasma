import type { TriggerMatch } from "@assistant-ui/react";
import type { TaskEntry } from "@tasma/protocol";
import { idNumber } from "./board";
import { spoken } from "./chat-messages";

/** A task of the `@` menu. */
export type MentionTask = { kind: "task"; id: string; title: string; status: string };

/**
 * A file of the `@` menu. `folder` is the path up to the last `/`, with that `/`, or "". The lower case forms serve the
 * search.
 */
export type MentionFile = {
  kind: "file";
  path: string;
  name: string;
  folder: string;
  lowerName: string;
  lowerPath: string;
};

export type MentionItem = MentionFile | MentionTask;

export const MENTION_GROUPS = { file: "Files", task: "Tasks" } as const;

const SPOKEN_TITLE_LIMIT = 100;

// The match must start at `^` or at a space: with a free start, a long word before a space takes quadratic time.
const WORD_BEFORE = /(?:^|\s)(\S*)$/u;

const WORD_AFTER = /^\S*/u;

const DIGITS = /^\d+$/u;

/**
 * An `@` at the start of the word that holds the caret, with the caret after
 * it. A word starts at the start of the field or after a space, a tab or a line
 * break. The search is the text from the `@` to the caret, and a pick replaces
 * the whole word.
 */
export function matchMention(text: string, caret: number): TriggerMatch | null {
  const before = WORD_BEFORE.exec(text.slice(0, caret))![1]!;
  if (!before.startsWith("@")) {
    return null;
  }

  const offset = caret - before.length;
  return { query: before.slice(1), offset, endOffset: caret + WORD_AFTER.exec(text.slice(caret))![0].length };
}

/** All tasks of a listing, closed tasks too, newest first. */
export function mentionTasks(entries: readonly TaskEntry[]): MentionTask[] {
  return entries
    .map(({ id, frontmatter: { title, status } }): MentionTask => ({ kind: "task", id, title, status }))
    .sort((a, b) => idNumber(b.id) - idNumber(a.id));
}

/** The files of a listing, in its order. */
export function mentionFiles(paths: readonly string[]): MentionFile[] {
  return paths.map((path) => {
    const nameStart = path.lastIndexOf("/") + 1;
    const name = path.slice(nameStart);
    return {
      kind: "file",
      path,
      name,
      folder: path.slice(0, nameStart),
      lowerName: name.toLowerCase(),
      lowerPath: path.toLowerCase(),
    };
  });
}

/**
 * The test for the task that a search names, with no regard to case: its id is the search, or its number is the
 * number of a search of digits.
 */
export function exactTaskTest(search: string): (task: MentionTask) => boolean {
  const text = search.toLowerCase();
  const number = DIGITS.test(search) ? Number(search) : undefined;
  return ({ id }) => id.toLowerCase() === text || idNumber(id) === number;
}

/**
 * The tasks whose id or title holds the search, with no regard to case. First
 * the task that the search names (`exactTaskTest`), then the other ids that
 * hold the search, then the titles. Each part keeps the order of the list.
 */
export function searchTasks(tasks: readonly MentionTask[], search: string): readonly MentionTask[] {
  if (search === "") {
    return tasks;
  }

  const text = search.toLowerCase();
  const isExact = exactTaskTest(search);
  const exact: MentionTask[] = [];
  const ids: MentionTask[] = [];
  const titles: MentionTask[] = [];
  for (const task of tasks) {
    if (isExact(task)) {
      exact.push(task);
    } else if (task.id.toLowerCase().includes(text)) {
      ids.push(task);
    } else if (task.title.toLowerCase().includes(text)) {
      titles.push(task);
    }
  }
  return [...exact, ...ids, ...titles];
}

/**
 * The files whose name or path holds the search, with no regard to case. First
 * the names that start with the search, then the other names that hold it, then
 * the other paths that hold it. A name has no `/`, so a search with `/` matches
 * the paths alone. Each part keeps the order of the list.
 */
export function searchFiles(files: readonly MentionFile[], search: string): readonly MentionFile[] {
  if (search === "") {
    return files;
  }

  const text = search.toLowerCase();
  const starts: MentionFile[] = [];
  const names: MentionFile[] = [];
  const paths: MentionFile[] = [];
  for (const file of files) {
    if (file.lowerName.startsWith(text)) {
      starts.push(file);
    } else if (file.lowerName.includes(text)) {
      names.push(file);
    } else if (file.lowerPath.includes(text)) {
      paths.push(file);
    }
  }
  return [...starts, ...names, ...paths];
}

/** The files of a search, then its tasks. A task that the search names puts the tasks first, as the first row. */
export function searchMentions(
  files: readonly MentionFile[],
  tasks: readonly MentionTask[],
  search: string,
): readonly MentionItem[] {
  const foundFiles = searchFiles(files, search);
  const foundTasks = searchTasks(tasks, search);
  const first = foundTasks[0];
  const isExact = exactTaskTest(search);
  return first !== undefined && isExact(first)
    ? [...foundTasks, ...foundFiles]
    : [...foundFiles, ...foundTasks];
}

export function mentionGroup({ kind }: MentionItem): string {
  return MENTION_GROUPS[kind];
}

/** The accessible name of a row: its full text. */
export function mentionLabel(item: MentionItem): string {
  if (item.kind === "file") {
    return item.folder === "" ? item.name : `${item.name}, ${item.folder}`;
  }
  return `${item.id}, ${item.title}, ${item.status}`;
}

/** What a screen reader says for a row. */
export function mentionWords(item: MentionItem): string {
  return item.kind === "file"
    ? mentionLabel(item)
    : `${item.id}, ${spoken(item.title, SPOKEN_TITLE_LIMIT)}, ${item.status}`;
}

/** The rows of each group in words, in the order of the groups. `cut`: the limit cut the group of that title. */
export function mentionCount(rows: readonly MentionItem[], cut: (group: string) => boolean): string {
  const groups: { kind: MentionItem["kind"]; count: number }[] = [];
  for (const { kind } of rows) {
    const last = groups.at(-1);
    if (last?.kind === kind) {
      last.count += 1;
    } else {
      groups.push({ kind, count: 1 });
    }
  }

  return groups
    .map(({ kind, count }) => {
      const words = count === 1 ? `1 ${kind}` : `${String(count)} ${kind}s`;
      return cut(MENTION_GROUPS[kind]) ? `${words}, type to find more` : words;
    })
    .join(", ");
}
