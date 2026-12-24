import { chatPlaceText, type ChatPlace } from "../api/queries";
import { fileName } from "./path-in";

/** `path` is absolute. */
export type FileTarget = { kind: "file"; tag: string; path: string; line?: number };

/** What a tab of the side panel shows. */
export type PanelTarget
  = | FileTarget
  /** `path` is the file to show first. */
    | { kind: "changes"; chat: ChatPlace; path?: string }
    | { kind: "task"; task: string }
    | { kind: "chat"; chat: ChatPlace };

/** The identity of a tab. The place inside the target, a line or a first file, is not a part of it. */
export function targetKey(target: PanelTarget): string {
  switch (target.kind) {
    case "file":
      return `file:${target.tag}:${target.path}`;
    case "changes":
    case "chat":
      return `${target.kind}:${chatPlaceText(target.chat)}`;
    case "task":
      return `task:${target.task}`;
  }
}

export function chatName({ tag, task, chat }: ChatPlace): string {
  return `${task ?? tag} chat ${String(chat)}`;
}

/** The text of a tab in the panel of `main`. */
export function targetTitle(target: PanelTarget, main: ChatPlace): string {
  switch (target.kind) {
    case "file":
      return fileName(target.path);
    case "changes":
      // The name comes first: a tab cuts the end of a long title.
      return chatPlaceText(target.chat) === chatPlaceText(main) ? "Changes" : `${chatName(target.chat)} changes`;
    case "task":
      return target.task;
    case "chat":
      return chatName(target.chat);
  }
}
