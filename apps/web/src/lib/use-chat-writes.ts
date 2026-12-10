import type { RespondToToolApprovalOptions } from "@assistant-ui/react";
import { useMutation } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { chatMessageWriteOptions, chatRefusalCode, chatWriteOptions, type ChatCommandWrite } from "../api/mutations";
import type { ChatPlace } from "../api/queries";
import { useChatDraftStore } from "../store/chat-drafts";
import { useChatFilesStore } from "../store/chat-files";
import { permissionAnswer, questionAnswer, type ChatRequest } from "./chat-approval";
import {
  chatClosedNotice,
  chatFailure,
  chatInactiveWords,
  chatMarkingWords,
  chatOptionFailure,
  chatOptionSavedNotice,
  chatRestartingLine,
} from "./write-failure";

export type ChatWrites = {
  /**
   * On a failure, puts the text back in the draft of the chat and the files
   * back in its composer, which also reach a composer that mounted after the
   * send, and rejects.
   */
  send: (text: string, files: readonly File[]) => Promise<void>;
  /** Never rejects: the kit logs a rejected cancel, and the notice tells the failure. */
  cancel: () => Promise<void>;
  /**
   * Resolves on `already-answered` too: the log closes the request, so the kit
   * buttons stay locked. Another failure rejects with the text the kit shows.
   */
  answer: (request: ChatRequest | undefined, options: RespondToToolApprovalOptions) => Promise<void>;
  /**
   * Sets one config option. `name` is the name of the option, for its notices.
   * Resolves with the `seq` of the answer, or with nothing on a failure, which
   * the notice tells.
   */
  pick: (configId: string, value: string, name: string) => Promise<number | undefined>;
  /** Never rejects: the notice tells the failure. */
  markInactive: () => Promise<void>;
};

const NOT_SENT = "Not sent. The notice gives the reason.";

export function useChatWrites(place: ChatPlace): ChatWrites {
  const { client, queryClient } = useRouter().options.context;
  const { mutateAsync: write } = useMutation(chatWriteOptions(queryClient, client, place), queryClient);
  const { mutateAsync: writeMessage } = useMutation(chatMessageWriteOptions(queryClient, client, place), queryClient);

  async function send(text: string, files: readonly File[]): Promise<void> {
    try {
      await writeMessage({
        kind: "message",
        text,
        files,
        failure: chatFailure(place, "message"),
        restartingLine: chatRestartingLine(place),
      });
    } catch (error) {
      useChatDraftStore.getState().returnToDraft(place, text);
      useChatFilesStore.getState().returnFiles(place, files);
      // Not a `MessageNotSentError`, with which the kit would put the text back a second time.
      throw new Error(NOT_SENT, { cause: error });
    }
  }

  async function cancel(): Promise<void> {
    try {
      await write({ kind: "cancel", failure: chatFailure(place, "cancel") });
    } catch {
      // The failure notice is open.
    }
  }

  async function answer(request: ChatRequest | undefined, options: RespondToToolApprovalOptions): Promise<void> {
    if (request === undefined) {
      throw new Error("The request is not in the chat.");
    }

    const closed = chatClosedNotice(place);
    const variables: ChatCommandWrite = request.kind === "permission"
      ? {
          kind: "permission",
          request: request.permission.request,
          optionId: permissionAnswer(options).optionId,
          failure: chatFailure(place, "permission"),
          closed,
        }
      : {
          kind: "question",
          request: request.question.request,
          answer: questionAnswer(request.question, options),
          failure: chatFailure(place, "question"),
          closed,
        };

    try {
      await write(variables);
    } catch (error) {
      if (chatRefusalCode(error) !== "already-answered") {
        throw new Error(NOT_SENT, { cause: error });
      }
    }
  }

  async function pick(configId: string, value: string, name: string): Promise<number | undefined> {
    try {
      const answer = await write({
        kind: "option",
        configId,
        value,
        failure: chatOptionFailure(place, name),
        saved: chatOptionSavedNotice(place, name),
      });
      return answer?.data.seq;
    } catch {
      return undefined;
    }
  }

  async function markInactive(): Promise<void> {
    try {
      await write({
        kind: "inactive",
        failure: chatFailure(place, "inactive"),
        marking: chatMarkingWords(place),
        done: chatInactiveWords(place),
      });
    } catch {
      // The failure notice is open.
    }
  }

  return { send, cancel, answer, pick, markInactive };
}
