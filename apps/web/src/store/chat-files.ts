import { create } from "zustand";
import { chatDraftKey, type ChatDraftPlace } from "./chat-drafts";

export type RefusalReason = "kind" | "text-size" | "total" | "count" | "unreadable";

/**
 * A file that a composer did not take. `size` is the size in bytes of the file
 * as the user gave it. The refusals of one drop, one paste or one pick have
 * the same `batch`.
 */
export type AttachmentRefusal = { id: string; name: string; reason: RefusalReason; size: number; batch: number };

/**
 * The files of the composers, by `chatDraftKey`, in memory only: a restart
 * starts with none.
 */
type ChatFilesState = {
  /** The files of the composer of each place, also after the composer unmounts. */
  held: ReadonlyMap<string, readonly File[]>;
  /** The files that go back into the composer of each place. */
  returned: ReadonlyMap<string, readonly File[]>;
  /** The ids of the attachments that went back into the composer of each place. */
  restored: ReadonlyMap<string, readonly string[]>;
  refusals: ReadonlyMap<string, readonly AttachmentRefusal[]>;
  /** An empty list removes the place. */
  setHeld: (place: ChatDraftPlace, files: readonly File[]) => void;
  /** Adds the files after the files that wait for the place. */
  returnFiles: (place: ChatDraftPlace, files: readonly File[]) => void;
  /** Gives the files that wait for the place, and removes them. */
  takeReturned: (place: ChatDraftPlace) => readonly File[];
  /** Moves the held files of `from` to the returned files of `to`. */
  moveHeld: (from: ChatDraftPlace, to: ChatDraftPlace) => void;
  addRestored: (place: ChatDraftPlace, id: string) => void;
  addRefusal: (place: ChatDraftPlace, refusal: AttachmentRefusal) => void;
  /** Removes the refusals with these ids: those of one line. */
  removeRefusals: (place: ChatDraftPlace, ids: readonly string[]) => void;
  /** Removes the refusals of the adds before `batch`. */
  removeRefusalsBefore: (place: ChatDraftPlace, batch: number) => void;
  clearRefusals: (place: ChatDraftPlace) => void;
};

export const NO_FILES: readonly File[] = [];

type Lists<T> = ReadonlyMap<string, readonly T[]>;

function withList<T>(map: Lists<T>, key: string, list: readonly T[]): Map<string, readonly T[]> {
  const next = new Map(map);
  if (list.length === 0) {
    next.delete(key);
  } else {
    next.set(key, list);
  }
  return next;
}

function added<T>(map: Lists<T>, key: string, items: readonly T[]): Map<string, readonly T[]> {
  return withList(map, key, [...(map.get(key) ?? []), ...items]);
}

export const useChatFilesStore = create<ChatFilesState>((set, get) => ({
  held: new Map(),
  returned: new Map(),
  restored: new Map(),
  refusals: new Map(),
  setHeld: (place, files) => {
    const key = chatDraftKey(place);
    const before = get().held.get(key) ?? NO_FILES;
    if (before.length !== files.length || before.some((file, index) => file !== files[index])) {
      set({ held: withList(get().held, key, files) });
    }
  },
  returnFiles: (place, files) => {
    if (files.length > 0) {
      set({ returned: added(get().returned, chatDraftKey(place), files) });
    }
  },
  takeReturned: (place) => {
    const key = chatDraftKey(place);
    const files = get().returned.get(key) ?? NO_FILES;
    if (files.length > 0) {
      set({ returned: withList(get().returned, key, NO_FILES) });
    }
    return files;
  },
  moveHeld: (from, to) => {
    const files = heldFiles(from);
    get().setHeld(from, NO_FILES);
    get().returnFiles(to, files);
  },
  addRestored: (place, id) => {
    set({ restored: added(get().restored, chatDraftKey(place), [id]) });
  },
  addRefusal: (place, refusal) => {
    set({ refusals: added(get().refusals, chatDraftKey(place), [refusal]) });
  },
  removeRefusals: (place, ids) => {
    keepRefusals(place, ({ id }) => !ids.includes(id));
  },
  removeRefusalsBefore: (place, batch) => {
    keepRefusals(place, (refusal) => refusal.batch >= batch);
  },
  clearRefusals: (place) => {
    keepRefusals(place, () => false);
  },
}));

function keepRefusals(place: ChatDraftPlace, keep: (refusal: AttachmentRefusal) => boolean): void {
  const { refusals } = useChatFilesStore.getState();
  const key = chatDraftKey(place);
  const before = refusals.get(key) ?? [];

  if (!before.every(keep)) {
    useChatFilesStore.setState({ refusals: withList(refusals, key, before.filter(keep)) });
  }
}

export function heldFiles(place: ChatDraftPlace): readonly File[] {
  return useChatFilesStore.getState().held.get(chatDraftKey(place)) ?? NO_FILES;
}
