import type { TriggerMatch } from "@assistant-ui/react";
import type { TaskEntry } from "@tasma/protocol";
import { idNumber } from "./board";
import { spoken } from "./chat-messages";

/** A task of the `@` menu. */
export type MentionTask = { id: string; title: string; status: string };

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
    .map(({ id, frontmatter: { title, status } }) => ({ id, title, status }))
    .sort((a, b) => idNumber(b.id) - idNumber(a.id));
}

/**
 * The tasks whose id or title holds the search, with no regard to case. First
 * the task whose id is the search, or whose number is the number of a search of
 * digits; then the other ids that hold the search; then the titles. Each part
 * keeps the order of the list.
 */
export function searchTasks(tasks: readonly MentionTask[], search: string): readonly MentionTask[] {
  if (search === "") {
    return tasks;
  }

  const text = search.toLowerCase();
  const number = DIGITS.test(search) ? Number(search) : undefined;
  const exact: MentionTask[] = [];
  const ids: MentionTask[] = [];
  const titles: MentionTask[] = [];
  for (const task of tasks) {
    const id = task.id.toLowerCase();
    if (id === text || idNumber(task.id) === number) {
      exact.push(task);
    } else if (id.includes(text)) {
      ids.push(task);
    } else if (task.title.toLowerCase().includes(text)) {
      titles.push(task);
    }
  }
  return [...exact, ...ids, ...titles];
}

/** The accessible name of a row: its full text. */
export function taskLabel({ id, title, status }: MentionTask): string {
  return `${id}, ${title}, ${status}`;
}

/** What a screen reader says for a row. */
export function taskWords({ id, title, status }: MentionTask): string {
  return `${id}, ${spoken(title, SPOKEN_TITLE_LIMIT)}, ${status}`;
}

export function taskCount(rows: readonly MentionTask[], more: boolean): string {
  const count = rows.length === 1 ? "1 task" : `${String(rows.length)} tasks`;
  return more ? `${count}, type to find more` : count;
}
