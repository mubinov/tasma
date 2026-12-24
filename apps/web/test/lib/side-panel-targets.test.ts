import { describe, expect, it } from "vitest";
import type { ChatPlace } from "../../src/api/queries";
import { chatName, targetKey, targetTitle, type PanelTarget } from "../../src/lib/side-panel-targets";

const TASK_CHAT: ChatPlace = { tag: "SAGA", task: "SAGA-3", chat: 2 };
const PROJECT_CHAT: ChatPlace = { tag: "SAGA", task: undefined, chat: 2 };

/** The titles in the panel of `TASK_CHAT`. */
const CASES: [PanelTarget, key: string, title: string][] = [
  [{ kind: "file", tag: "SAGA", path: "/repos/saga/src/cart.ts" }, "file:SAGA:/repos/saga/src/cart.ts", "cart.ts"],
  [{ kind: "changes", chat: { ...TASK_CHAT } }, "changes:SAGA/SAGA-3/2", "Changes"],
  [{ kind: "changes", chat: { ...TASK_CHAT, chat: 3 } }, "changes:SAGA/SAGA-3/3", "SAGA-3 chat 3 changes"],
  [{ kind: "changes", chat: PROJECT_CHAT }, "changes:SAGA/2", "SAGA chat 2 changes"],
  [{ kind: "task", task: "SAGA-4" }, "task:SAGA-4", "SAGA-4"],
  [{ kind: "chat", chat: TASK_CHAT }, "chat:SAGA/SAGA-3/2", "SAGA-3 chat 2"],
  [{ kind: "chat", chat: PROJECT_CHAT }, "chat:SAGA/2", "SAGA chat 2"],
];

describe("a target", () => {
  it.each(CASES)("%j has a key and a title", (target, key, title) => {
    expect(targetKey(target)).toBe(key);
    expect(targetTitle(target, TASK_CHAT)).toBe(title);
  });

  it("names the changes by the main chat of its panel, which can be a chat of a project", () => {
    expect(targetTitle({ kind: "changes", chat: { ...PROJECT_CHAT } }, PROJECT_CHAT)).toBe("Changes");
    expect(targetTitle({ kind: "changes", chat: TASK_CHAT }, PROJECT_CHAT)).toBe("SAGA-3 chat 2 changes");
  });

  it("keeps its key with a line or a first file", () => {
    expect(targetKey({ kind: "file", tag: "SAGA", path: "/a.ts", line: 4 })).toBe("file:SAGA:/a.ts");
    expect(targetKey({ kind: "changes", chat: PROJECT_CHAT, path: "a.ts" })).toBe("changes:SAGA/2");
  });
});

it("names a chat by its task, or by its project", () => {
  expect(chatName(TASK_CHAT)).toBe("SAGA-3 chat 2");
  expect(chatName(PROJECT_CHAT)).toBe("SAGA chat 2");
});
