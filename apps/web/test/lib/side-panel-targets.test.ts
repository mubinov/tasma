import { describe, expect, it } from "vitest";
import type { ChatPlace } from "../../src/api/queries";
import { targetKey, targetTitle, type PanelTarget } from "../../src/lib/side-panel-targets";

const TASK_CHAT: ChatPlace = { tag: "SAGA", task: "SAGA-3", chat: 2 };
const PROJECT_CHAT: ChatPlace = { tag: "SAGA", task: undefined, chat: 2 };

const CASES: [PanelTarget, key: string, title: string][] = [
  [{ kind: "file", tag: "SAGA", path: "/repos/saga/src/cart.ts" }, "file:SAGA:/repos/saga/src/cart.ts", "cart.ts"],
  [{ kind: "changes", chat: TASK_CHAT }, "changes:SAGA/SAGA-3/2", "Changes"],
  [{ kind: "task", task: "SAGA-4" }, "task:SAGA-4", "SAGA-4"],
  [{ kind: "chat", chat: TASK_CHAT }, "chat:SAGA/SAGA-3/2", "SAGA-3 chat 2"],
  [{ kind: "chat", chat: PROJECT_CHAT }, "chat:SAGA/2", "SAGA chat 2"],
];

describe("a target", () => {
  it.each(CASES)("%j has a key and a title", (target, key, title) => {
    expect(targetKey(target)).toBe(key);
    expect(targetTitle(target)).toBe(title);
  });

  it("keeps its key with a line or a first file", () => {
    expect(targetKey({ kind: "file", tag: "SAGA", path: "/a.ts", line: 4 })).toBe("file:SAGA:/a.ts");
    expect(targetKey({ kind: "changes", chat: PROJECT_CHAT, path: "a.ts" })).toBe("changes:SAGA/2");
  });
});
