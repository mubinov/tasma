import { create } from "zustand";
import { chatPlaceText, type ChatPlace } from "../api/queries";
import { preferenceStorage } from "./storage";

/** The place of the text of the New chat view, which has no chat yet. A key of a chat holds "/". */
export const NEW_CHAT_DRAFT = "new-chat";

export type ChatDraftPlace = ChatPlace | typeof NEW_CHAT_DRAFT;

const DRAFTS_STORAGE_KEY = "tasma.chats.drafts";

const DRAFT_LIMIT = 50;

type Draft = [key: string, text: string];

type ChatDraftState = {
  /** The text in the composer of each place, by `chatDraftKey`, from the draft changed longest ago to the last. */
  drafts: ReadonlyMap<string, string>;
  /** An empty text removes the draft. */
  setDraft: (place: ChatDraftPlace, text: string) => void;
  /** Puts the text of a message that was not sent in front of the draft, as the kit composer does. */
  returnToDraft: (place: ChatDraftPlace, text: string) => void;
};

export function chatDraftKey(place: ChatDraftPlace): string {
  return place === NEW_CHAT_DRAFT ? NEW_CHAT_DRAFT : chatPlaceText(place);
}

function limited(drafts: readonly Draft[]): Map<string, string> {
  return new Map(drafts.slice(-DRAFT_LIMIT));
}

// Starts empty and reads nothing: importing a module must not touch storage.
// hydrateChatDrafts loads the saved drafts.
export const useChatDraftStore = create<ChatDraftState>((set, get) => ({
  drafts: new Map(),
  setDraft: (place, text) => {
    const key = chatDraftKey(place);
    const before = get().drafts;
    if ((before.get(key) ?? "") === text) {
      return;
    }
    const kept = [...before].filter(([other]) => other !== key);
    const drafts = limited(text === "" ? kept : [...kept, [key, text]]);
    set({ drafts });
    preferenceStorage().write(DRAFTS_STORAGE_KEY, JSON.stringify([...drafts]));
  },
  returnToDraft: (place, text) => {
    get().setDraft(place, [text, chatDraft(place)].filter(Boolean).join("\n"));
  },
}));

function isDraft(item: unknown): item is Draft {
  return Array.isArray(item)
    && item.length === 2
    && typeof item[0] === "string"
    && typeof item[1] === "string"
    && item[1] !== "";
}

function readStoredDrafts(stored: string | null): Draft[] {
  if (stored === null) {
    return [];
  }

  let value: unknown;
  try {
    value = JSON.parse(stored);
  } catch {
    return [];
  }
  return Array.isArray(value) ? value.filter(isDraft) : [];
}

export function hydrateChatDrafts(): void {
  useChatDraftStore.setState({ drafts: limited(readStoredDrafts(preferenceStorage().read(DRAFTS_STORAGE_KEY))) });
}

export function chatDraft(place: ChatDraftPlace): string {
  return useChatDraftStore.getState().drafts.get(chatDraftKey(place)) ?? "";
}

/** Calls `listener` with the draft of the place each time it changes. */
export function subscribeChatDraft(place: ChatDraftPlace, listener: (text: string) => void): () => void {
  const key = chatDraftKey(place);
  return useChatDraftStore.subscribe((state, before) => {
    const text = state.drafts.get(key) ?? "";
    if (text !== (before.drafts.get(key) ?? "")) {
      listener(text);
    }
  });
}
