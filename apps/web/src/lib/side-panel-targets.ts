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

/** The text of a tab. */
export function targetTitle(target: PanelTarget): string {
  switch (target.kind) {
    case "file":
      return fileName(target.path);
    case "changes":
      return "Changes";
    case "task":
      return target.task;
    case "chat":
      return `${target.chat.task ?? target.chat.tag} chat ${String(target.chat.chat)}`;
  }
}
