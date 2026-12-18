import type {
  AssistantRuntime,
  Attachment,
  AttachmentAdapter,
  CompleteAttachment,
  PendingAttachment,
} from "@assistant-ui/react";
import { ATTACHMENT_LIMITS, attachmentKind } from "@tasma/protocol";
import { useLayoutEffect, useState } from "react";
import type { ChatDraftPlace } from "../store/chat-drafts";
import { useChatFilesStore, type RefusalReason } from "../store/chat-files";
import { BROWSER_CODEC, nameParts, prepareImage, type ImageCodec } from "./prepare-image";

const HEAD_BYTES = 64 * 1024;

/** A file from the start of its add until it is ready in the composer, is refused, or is removed. */
type Entry = {
  /** Bytes in the total: none at the start, then the size of a text file or of a prepared image. */
  size: number;
  /** The final name, from the moment the file is ready. */
  name: string | undefined;
};

type AttachmentType = "image" | "document";

let attachmentCount = 0;

let batchCount = 0;

let batchOpen = false;

/**
 * The batch of the adds that start in this task of the event loop. The kit
 * starts the adds of one drop, one paste or one pick in one task.
 */
function batchOfThisTask(): number {
  if (!batchOpen) {
    batchCount += 1;
    batchOpen = true;
    queueMicrotask(() => {
      batchOpen = false;
    });
  }
  return batchCount;
}

/** The head of a file, without a UTF-8 sequence that the end of the head cuts. */
async function headOf(file: File): Promise<Uint8Array> {
  const head = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
  if (file.size <= HEAD_BYTES) {
    return head;
  }
  for (let back = 1; back <= 3; back += 1) {
    const byte = head[head.length - back]!;
    if (byte < 0x80) {
      return head;
    }
    if (byte >= 0xc0) {
      const length = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : 2;
      return length > back ? head.subarray(0, head.length - back) : head;
    }
  }
  return head;
}

async function readOrUndefined<T>(read: () => Promise<T>): Promise<T | undefined> {
  try {
    return await read();
  } catch {
    return undefined;
  }
}

/**
 * The attachments of one composer. It checks each file before it shows, and
 * prepares each image, one at a time. A refused file goes to the refusals of
 * the place, and the add throws. A ready file is `complete`, so a send with
 * files dispatches at once.
 */
export class ChatAttachmentAdapter implements AttachmentAdapter {
  readonly accept = "*";

  private readonly place: ChatDraftPlace;

  private readonly codec: ImageCodec;

  private readonly ledger = new Map<string, Entry>();

  /** The files that `ChatFiles` adds back, with the attachment id of each from the moment it shows. */
  private readonly restoring = new WeakMap<File, string | undefined>();

  private composer!: () => readonly Attachment[];

  private mounts = 0;

  private live = true;

  private imageTurn: Promise<unknown> = Promise.resolve();

  constructor(place: ChatDraftPlace, codec: ImageCodec = BROWSER_CODEC) {
    this.place = place;
    this.codec = codec;
  }

  /**
   * Reads the attachments of the composer from now on. The cleanup stops the
   * adapter in a microtask, unless a new mount comes first, as the StrictMode
   * mount does.
   */
  mount(composer: () => readonly Attachment[]): () => void {
    this.composer = composer;
    this.mounts += 1;
    return () => {
      this.mounts -= 1;
      queueMicrotask(() => {
        if (this.mounts === 0) {
          this.live = false;
        }
      });
    };
  }

  async* add({ file }: { file: File }): AsyncGenerator<PendingAttachment, void> {
    attachmentCount += 1;
    const id = `attachment-${String(attachmentCount)}`;
    const batch = batchOfThisTask();
    const refuse = (reason: RefusalReason): Error => {
      useChatFilesStore.getState().addRefusal(this.place, { id, name: file.name, reason, size: file.size, batch });
      return new Error(`The file is refused: ${reason}.`);
    };

    if (this.count() >= ATTACHMENT_LIMITS.count) {
      throw refuse("count");
    }
    this.ledger.set(id, { size: 0, name: undefined });
    try {
      const head = await readOrUndefined(() => headOf(file));
      if (this.gone(id)) {
        return;
      }
      if (head === undefined) {
        throw refuse("unreadable");
      }
      const kind = attachmentKind(head);
      if (kind?.kind === "text") {
        if (file.size > ATTACHMENT_LIMITS.text) {
          throw refuse("text-size");
        }
        if (this.total() + file.size > ATTACHMENT_LIMITS.message) {
          throw refuse("total");
        }
        this.ledger.set(id, { size: file.size, name: undefined });
        yield this.preparing(id, file, "document");
        const bytes = await readOrUndefined(async () => new Uint8Array(await file.arrayBuffer()));
        if (this.gone(id)) {
          return;
        }
        if (bytes === undefined) {
          throw refuse("unreadable");
        }
        if (attachmentKind(bytes)?.kind !== "text") {
          throw refuse("kind");
        }
        this.endEarlierRefusals(file, batch);
        yield this.ready(id, file, "text/plain", "document");
      } else if (kind?.kind === "image" || file.type.startsWith("image/")) {
        yield this.preparing(id, file, "image");
        const image = await this.inTurn(() => (
          this.gone(id) ? Promise.resolve(undefined) : prepareImage(file, this.codec)
        ));
        if (this.gone(id)) {
          return;
        }
        if (image === undefined) {
          throw refuse("unreadable");
        }
        if (this.total() + image.file.size > ATTACHMENT_LIMITS.message) {
          throw refuse("total");
        }
        this.ledger.set(id, { size: image.file.size, name: undefined });
        this.endEarlierRefusals(file, batch);
        yield this.ready(id, image.file, image.mediaType, "image");
      } else {
        throw refuse("kind");
      }
    } finally {
      this.ledger.delete(id);
    }
  }

  /** Marks a file that goes back into the composer, before its add. */
  markRestored(file: File): void {
    this.restoring.set(file, undefined);
  }

  /** The attachment id of a file that `markRestored` marked, once the file shows. */
  restoredId(file: File): string | undefined {
    return this.restoring.get(file);
  }

  /** The kit calls it for a file that is not ready, when the user removes it or the composer clears its files. */
  remove(attachment: Attachment): Promise<void> {
    this.ledger.delete(attachment.id);
    return Promise.resolve();
  }

  /** The kit sends only a file that is not ready, and each way to send holds while one is in the composer. */
  send(): Promise<CompleteAttachment> {
    return Promise.reject(new Error("A file that is not ready is not sent."));
  }

  private gone(id: string): boolean {
    return !this.live || !this.ledger.has(id);
  }

  /** A file of an add that becomes ready ends the lines of the adds before it. A file that goes back does not. */
  private endEarlierRefusals(file: File, batch: number): void {
    if (!this.restoring.has(file)) {
      useChatFilesStore.getState().removeRefusalsBefore(this.place, batch);
    }
  }

  private count(): number {
    return this.ledger.size + this.composer().filter(({ id }) => !this.ledger.has(id)).length;
  }

  private total(): number {
    let total = 0;
    for (const { size } of this.ledger.values()) {
      total += size;
    }
    for (const { id, status, file } of this.composer()) {
      if (status.type === "complete" && !this.ledger.has(id)) {
        total += file!.size;
      }
    }
    return total;
  }

  private inTurn<T>(work: () => Promise<T>): Promise<T> {
    const turn = this.imageTurn.then(work);
    this.imageTurn = turn;
    return turn;
  }

  private preparing(id: string, file: File, type: AttachmentType): PendingAttachment {
    if (this.restoring.has(file)) {
      this.restoring.set(file, id);
      useChatFilesStore.getState().addRestored(this.place, id);
    }
    return { id, type, name: file.name, file, status: { type: "running", reason: "uploading", progress: 0 } };
  }

  /** A name that no final name of the composer or of the ledger has. A file being made ready has no final name yet. */
  private freeName(name: string): string {
    const taken = new Set<string>();
    for (const attachment of this.composer()) {
      if (attachment.status.type === "complete") {
        taken.add(attachment.name);
      }
    }
    for (const entry of this.ledger.values()) {
      if (entry.name !== undefined) {
        taken.add(entry.name);
      }
    }
    const [base, extension] = nameParts(name);
    let free = name;
    for (let number = 2; taken.has(free); number += 1) {
      free = `${base} ${String(number)}${extension}`;
    }
    return free;
  }

  private ready(id: string, file: File, contentType: string, type: AttachmentType): PendingAttachment {
    const name = this.freeName(file.name);
    const entry = this.ledger.get(id)!;
    this.ledger.set(id, { ...entry, name });
    const ready: CompleteAttachment = {
      id,
      type,
      name,
      contentType,
      file: name === file.name && file.type === contentType
        ? file
        : new File([file], name, { type: contentType, lastModified: file.lastModified }),
      content: [],
      status: { type: "complete" },
    };
    // The kit types allow `complete` only for a sent attachment.
    return ready as unknown as PendingAttachment;
  }
}

/** The adapter of the composer of a place. `useAdapterComposer` gives it the composer of its runtime. */
export function useAttachmentAdapter(place: ChatDraftPlace): ChatAttachmentAdapter {
  const [adapter] = useState(() => new ChatAttachmentAdapter(place));
  return adapter;
}

/** A layout effect, so the adapter reads the composer before the effects of the thread add files. */
export function useAdapterComposer(adapter: ChatAttachmentAdapter, runtime: AssistantRuntime): void {
  useLayoutEffect(() => adapter.mount(() => runtime.thread.composer.getState().attachments), [adapter, runtime]);
}
