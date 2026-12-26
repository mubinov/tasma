// The routes that send a stored file of a chat message as raw bytes, for a chat
// of a task and for a project chat. They read the store directly and never load
// the chat: a load writes into the log of the chat, and a read of a file must
// not change the chat.

import { readAttachment, TaskStoreError } from "@tasma/engine";
import { ATTACHMENT_LIMITS, attachmentKind, routes } from "@tasma/protocol";
import type { ByteReply, ByteRouteEntry, HandlerRequest } from "../http/router.js";
import { assertNoQuery } from "../tasks/filter.js";
import { assertChatNumber } from "./registry.js";
import { chatOf } from "./routes.js";

const READ_LIMIT = Math.max(ATTACHMENT_LIMITS.image, ATTACHMENT_LIMITS.text);

export function attachmentRoutes({ root }: { root?: string }): ByteRouteEntry[] {
  async function read(request: HandlerRequest, task: string | undefined): Promise<ByteReply> {
    assertNoQuery(request.query);
    const chat = chatOf(request.params.chat!);
    assertChatNumber(chat);
    const options = { project: request.params.project!, root };
    const { attachment, name } = request.params;
    const bytes = await readAttachment(options, task, chat, attachment!, name!, READ_LIMIT);
    const found = attachmentKind(bytes);
    if (found === undefined) {
      throw new TaskStoreError("attachment-unreadable", "this attachment is neither an image nor a text file");
    }
    const mediaType = found.kind === "text" ? "text/plain; charset=utf-8" : found.mediaType;
    // The path holds a random id, so it never names other bytes.
    return { bytes, mediaType, immutable: true };
  }

  return [
    { route: routes.readChatAttachment, bytes: (request) => read(request, request.params.id) },
    { route: routes.readProjectChatAttachment, bytes: (request) => read(request, undefined) },
  ];
}
