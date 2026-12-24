import { useAuiState } from "@assistant-ui/react";
import type { ThreadMessageCustom } from "./chat-messages";

/** The folder of the chat of the message that renders the caller. */
export function useChatFolder(): string | undefined {
  return useAuiState((s) => (s.message.metadata.custom as Partial<ThreadMessageCustom>).folder);
}

/** The tag of the project of the chat of the message that renders the caller. */
export function useChatTag(): string | undefined {
  return useAuiState((s) => (s.message.metadata.custom as Partial<ThreadMessageCustom>).tag);
}
