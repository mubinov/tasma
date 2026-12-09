import type { ComposerPopoverProps } from "@kit/components/assistant-ui/elements/thread.aui";
import type { ReactNode } from "react";
import {
  matchMention,
  mentionTasks,
  searchTasks,
  taskCount,
  taskLabel,
  taskWords,
  type MentionTask,
} from "../lib/mentions";
import type { MentionInput } from "../lib/use-mention-input";
import { ComposerPopover } from "./composer-popover";

const TASK_LIMIT = { rows: 50, more: "Type to find more tasks." };

function taskId({ id }: MentionTask): string {
  return id;
}

function tasksGroup(): string {
  return "Tasks";
}

/** The title is cut first, and the status only when the title would get narrower than 6rem. */
function taskRow({ id, title, status }: MentionTask): ReactNode {
  return (
    <span className="grid min-w-0 flex-1 grid-cols-[auto_minmax(6rem,1fr)_minmax(0,auto)] items-center gap-2.5">
      <span className="min-w-18 font-mono text-xs-plus whitespace-nowrap text-dim">{id}</span>
      <span className="truncate text-text">{title}</span>
      <span className="truncate pl-3 text-xs-plus text-dim">{status}</span>
    </span>
  );
}

/** The menu of the tasks of the project, which `@` at the start of a word opens after an edit of the user. */
export function MentionMenu({ card, onState, tasks, available }: ComposerPopoverProps & MentionInput): ReactNode {
  const menu = mentionTasks(tasks);

  return (
    <ComposerPopover
      card={card}
      onState={onState}
      char="@"
      match={matchMention}
      opensOnEdit
      enabled={available}
      closedWords="Mentions closed."
      items={menu}
      search={searchTasks}
      keyOf={taskId}
      rowContent={taskRow}
      label={taskLabel}
      words={taskWords}
      insert={taskId}
      noItems="This project has no tasks yet."
      noun="task"
      count={taskCount}
      limit={TASK_LIMIT}
      listName="Mentions"
      group={tasksGroup}
    />
  );
}
