import { useRouterState } from "@tanstack/react-router";
import type { ChatPlace } from "../api/queries";
import type { LastDashboard } from "../store/ui";
import { tagOf } from "./board";
import type { OpenChat } from "./chat-list-announcements";

export function openChatOf({ task, tag, chat }: LastDashboard): OpenChat | undefined {
  if (task !== undefined && chat !== undefined) {
    return { task, chat: Number(chat) };
  }
  return tag !== undefined && chat !== undefined ? { tag, chat: Number(chat) } : undefined;
}

export function mainChatOf(search: LastDashboard): ChatPlace | undefined {
  const open = openChatOf(search);

  return open && { tag: open.task === undefined ? open.tag : tagOf(open.task), task: open.task, chat: open.chat };
}

export type TaskPageChat = ChatPlace & { task: string };

/** The open chat of the task page. */
export function useTaskPageChat(): TaskPageChat | undefined {
  return useRouterState({
    select: ({ matches }) => {
      const page = matches.find((match) => match.routeId === "/tasks/$project/$task");

      return page?.search.chat === undefined
        ? undefined
        : { tag: page.params.project, task: page.params.task, chat: Number(page.search.chat) };
    },
    structuralSharing: true,
  });
}

/** The open chat of the Chats screen, which owns the side panel. */
export function useMainChat(): ChatPlace | undefined {
  return useRouterState({
    select: ({ matches }) => {
      // The search of the match is the validated one: the location also has an address that names no chat.
      const dashboard = matches.find((match) => match.routeId === "/");

      return dashboard && mainChatOf(dashboard.search);
    },
    structuralSharing: true,
  });
}
