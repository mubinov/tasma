import type { ComposerPopoverProps } from "@kit/components/assistant-ui/elements/thread.aui";
import type { ReactNode } from "react";
import { FileTextIcon } from "../lib/icons";
import {
  matchMention,
  MENTION_GROUPS,
  mentionCount,
  mentionFiles,
  mentionGroup,
  mentionLabel,
  mentionTasks,
  mentionWords,
  searchMentions,
  type MentionFile,
  type MentionItem,
  type MentionTask,
} from "../lib/mentions";
import type { MentionInput } from "../lib/use-mention-input";
import { ComposerPopover } from "./composer-popover";

const MENTION_LIMIT = {
  rows: 50,
  more: (group: string | undefined) =>
    (group === MENTION_GROUPS.file ? "Type to find more files." : "Type to find more tasks."),
};

function mentionKey(item: MentionItem): string {
  return item.kind === "file" ? `file:${item.path}` : `task:${item.id}`;
}

function mentionInsert(item: MentionItem): string {
  return item.kind === "file" ? item.path : item.id;
}

/**
 * The name stays whole while the folder has width to give. The folder is cut at its start, so that its end shows: it
 * runs right to left around a left to right text, and keeps to the left while it fits.
 */
function fileRow({ name, folder }: MentionFile): ReactNode {
  return (
    <>
      <FileTextIcon size={16} aria-hidden="true" className="shrink-0 text-dim" />
      <span className="grid min-w-0 flex-1 grid-cols-[auto_minmax(0,1fr)] items-center gap-2.5">
        <span className="truncate font-mono text-sm text-text">{name}</span>
        {folder !== "" && (
          <span className="truncate text-left font-mono text-xs-plus text-dim [direction:rtl]">
            <bdi dir="ltr">{folder}</bdi>
          </span>
        )}
      </span>
    </>
  );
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

function mentionRow(item: MentionItem): ReactNode {
  return item.kind === "file" ? fileRow(item) : taskRow(item);
}

/**
 * The menu of the files and the tasks of the project, which `@` at the start of a word opens after an edit of the
 * user.
 */
export function MentionMenu(
  { card, onState, tasks, files, filesShown, available, onOpen }: ComposerPopoverProps & MentionInput,
): ReactNode {
  const fileItems = mentionFiles(files);
  const taskItems = mentionTasks(tasks);

  return (
    <ComposerPopover
      card={card}
      onState={onState}
      char="@"
      match={matchMention}
      opensOnEdit
      enabled={available}
      closedWords="Mentions closed."
      empty={fileItems.length === 0 && taskItems.length === 0}
      search={(query) => searchMentions(fileItems, taskItems, query)}
      keyOf={mentionKey}
      rowContent={mentionRow}
      label={mentionLabel}
      words={mentionWords}
      insert={mentionInsert}
      noItems={filesShown ? "This project has no files or tasks yet." : "This project has no tasks yet."}
      noun={filesShown ? "file or task" : "task"}
      count={mentionCount}
      limit={MENTION_LIMIT}
      listName="Mentions"
      group={mentionGroup}
      onOpen={onOpen}
    />
  );
}
