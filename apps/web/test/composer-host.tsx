import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type AppendMessage,
  type AssistantRuntime,
  type QueueItemState,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { Thread, type ThreadComponents } from "@kit/components/assistant-ui/elements/thread.aui";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useLayoutEffect, type ReactNode } from "react";
import { AttachmentRow } from "../src/components/attachment-row";
import { ChatFiles } from "../src/components/chat-panel";
import { ComposerBelow } from "../src/components/composer-below";
import { VoiceActions } from "../src/components/voice-input";
import { ChatAttachmentAdapter, useAdapterComposer } from "../src/lib/attachment-adapter";
import { messageFiles, messageText } from "../src/lib/chat-messages";
import { COMPOSER_FILES } from "../src/lib/composer-files";
import type { ImageCodec } from "../src/lib/prepare-image";
import { useComposerVoice } from "../src/lib/use-composer-voice";
import { fakeCodec } from "./image-fixtures";

export const HOST_PLACE = { tag: "SAGA", task: "SAGA-3", chat: 2 };

export const HOST_PLACE_KEY = "SAGA/SAGA-3/2";

const COMPONENTS: ThreadComponents = {
  ComposerActionEnd: VoiceActions,
  ComposerBelow,
  ComposerAttachmentRow: AttachmentRow,
};

const NO_MESSAGES: readonly ThreadMessageLike[] = [];

const NO_ITEMS: readonly QueueItemState[] = [];

export type Sent = { text: string; files: string[]; steer: boolean };

/**
 * Runs `run` once, in the notification of the runtime that shows the first
 * file, before the composer renders it.
 */
export function onFirstShow(runtime: AssistantRuntime, run: () => void): Promise<void> {
  return new Promise((resolve) => {
    const stop = runtime.thread.composer.subscribe(() => {
      if (runtime.thread.composer.getState().attachments.length > 0) {
        stop();
        run();
        resolve();
      }
    });
  });
}

/**
 * A composer of a chat with a queue, as an open chat has: the attachment row,
 * the slot under the card and the voice button, with the adapter and the files
 * of the place.
 */
export async function renderComposer({ codec = fakeCodec().codec }: { codec?: ImageCodec } = {}) {
  const sent: Sent[] = [];
  const host: { runtime?: AssistantRuntime } = {};
  const adapter = new ChatAttachmentAdapter(HOST_PLACE, codec);
  const record = (steer: boolean) => (message: AppendMessage) => {
    sent.push({ text: messageText(message), files: messageFiles(message).map(({ name }) => name), steer });
  };

  function Host(): ReactNode {
    const voice = useComposerVoice(HOST_PLACE);
    const runtime = useExternalStoreRuntime({
      messages: NO_MESSAGES,
      convertMessage: (message: ThreadMessageLike) => message,
      queue: {
        items: NO_ITEMS,
        steerItems: NO_ITEMS,
        enqueue: record(false),
        steer: record(true),
        move: () => undefined,
        edit: () => undefined,
        remove: () => undefined,
      },
      onNew: async () => undefined,
      adapters: { attachments: adapter },
      extras: { voice, files: COMPOSER_FILES },
    });
    useAdapterComposer(adapter, runtime);
    useLayoutEffect(() => {
      host.runtime = runtime;
    }, [runtime]);

    return (
      <AssistantRuntimeProvider runtime={runtime}>
        <ChatFiles place={HOST_PLACE} adapter={adapter} />
        <Thread components={COMPONENTS} />
      </AssistantRuntimeProvider>
    );
  }

  const view = render(<Host />);
  const field = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Message input" });
  return { view, sent, adapter, field, runtime: host.runtime!, user: userEvent.setup() };
}
