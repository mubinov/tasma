import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import type { AnyChatListItem } from "@tasma/protocol";
import { useState } from "react";
import { chatItemQuery, type ChatPlace } from "../api/queries";
import { sameChat } from "./chat-list-announcements";
import { isChatMissing } from "./chat-messages";

/**
 * The item of a chat, for the header of its host. `listed` is its item in a
 * list that the host has, and with it nothing is read. While the item is read
 * again, the last one stays, so the header does not lose its lines. A chat that
 * does not exist has no item.
 */
export function useChatItem(place: ChatPlace, listed?: AnyChatListItem): AnyChatListItem | undefined {
  const { client } = useRouter().options.context;
  const { tag, task, chat } = place;
  const read = useQuery({ ...chatItemQuery(client, tag, task, chat), enabled: listed === undefined });
  const missing = isChatMissing(read.error);
  const found = listed ?? (missing ? undefined : read.data?.data);
  const [lastFound, setLastFound] = useState(found);

  if (found !== undefined && found !== lastFound) {
    setLastFound(found);
  }

  const kept = !missing && lastFound !== undefined && sameChat(lastFound, place);
  return found ?? (kept ? lastFound : undefined);
}
