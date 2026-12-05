import { describe, expect, it } from "vitest";
import type { AcpObject } from "@tasma/protocol";
import { codexBackground } from "../../src/agents/codex-background.js";

/** The start of a command, as codex-acp sends it at `item/started`. */
function started(toolCallId: string, title: unknown, fields: AcpObject = {}): AcpObject {
  return {
    sessionUpdate: "tool_call",
    toolCallId,
    kind: "execute",
    status: "in_progress",
    title,
    rawInput: { command: ["/bin/zsh", "-lc", String(title)], cwd: "/srv/app" },
    content: [{ type: "terminal", terminalId: toolCallId }],
    ...fields,
  };
}

/** The end of a command, as codex-acp sends it at `item/completed`. */
function ended(toolCallId: string, status: "completed" | "failed" = "completed"): AcpObject {
  return { sessionUpdate: "tool_call_update", toolCallId, status, _meta: { terminal_exit: { terminal_id: toolCallId, exit_code: 0 } } };
}

describe("codexBackground", () => {
  it("lists an open execute call with its mark, its name without the mark and its call id", async () => {
    const background = codexBackground();
    background.note(started("call-1", "pnpm test # [job]"));

    expect(await background.running()).toEqual({ running: [{ mark: "job", name: "pnpm test", toolCallId: "call-1" }], jobsEnded: 0 });
  });

  it.each([
    ["pnpm test # [job]", "job", "pnpm test"],
    ["pnpm dev # [service]", "service", "pnpm dev"],
    ["pnpm test #[job]", "job", "pnpm test"],
    ["pnpm test # [job]  \n", "job", "pnpm test"],
    ["pnpm test", undefined, "pnpm test"],
    ["a # [job] b", undefined, "a # [job] b"],
    ["pnpm test [job]", undefined, "pnpm test [job]"],
  ] as const)("reads %j as the mark %s and the name %j", async (title, mark, name) => {
    const background = codexBackground();
    background.note(started("call-1", title));

    expect((await background.running()).running).toEqual([{ mark, name, toolCallId: "call-1" }]);
  });

  it("names a command on more than one line by one line, and cuts a long name to 80 characters", async () => {
    const background = codexBackground();
    background.note(started("call-1", "pnpm test\n  && pnpm build # [job]"));
    background.note(started("call-2", `${"é".repeat(79)}🙂🙂 # [service]`));

    expect((await background.running()).running).toEqual([
      { mark: "job", name: "pnpm test && pnpm build", toolCallId: "call-1" },
      { mark: "service", name: `${"é".repeat(79)}🙂`, toolCallId: "call-2" },
    ]);
  });

  it("gives a call with no title no mark and an empty name", async () => {
    const background = codexBackground();
    background.note(started("call-1", undefined));

    expect((await background.running()).running).toEqual([{ mark: undefined, name: "", toolCallId: "call-1" }]);
  });

  it.each<[string, AcpObject]>([
    ["a read call", started("call-1", "cat notes.md # [job]", { kind: "read" })],
    ["a search call", started("call-1", "rg parser # [job]", { kind: "search" })],
    ["a call with no id", { ...started("call-1", "pnpm test # [job]"), toolCallId: undefined }],
    ["an update of a call that has no record", { sessionUpdate: "tool_call_update", toolCallId: "call-1", status: "in_progress", title: "pnpm test # [job]" }],
    ["agent text", { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "pnpm test # [job]" } }],
  ])("records nothing for %s", async (_case, update) => {
    const background = codexBackground();
    background.note(update);

    expect(await background.running()).toEqual({ running: [], jobsEnded: 0 });
  });

  it("drops a call that ends before the first check, with no count, and its end is no end of a listed command", async () => {
    const background = codexBackground();
    background.note(started("call-1", "pnpm test # [job]"));
    background.note(ended("call-1"));

    expect(background.commandEnded?.(ended("call-1"))).toBe(false);
    expect(await background.running()).toEqual({ running: [], jobsEnded: 0 });
  });

  it.each(["completed", "failed"] as const)("counts a listed job that ends with %s once, at the next check", async (status) => {
    const background = codexBackground();
    background.note(started("call-1", "pnpm test # [job]"));
    await background.running();

    background.note(ended("call-1", status));

    expect(background.commandEnded?.(ended("call-1", status))).toBe(true);
    expect(await background.running()).toEqual({ running: [], jobsEnded: 1 });
    expect(await background.running()).toEqual({ running: [], jobsEnded: 0 });
    expect(background.commandEnded?.(ended("call-1", status))).toBe(false);
  });

  it("does not count a listed service that ends", async () => {
    const background = codexBackground();
    background.note(started("call-1", "pnpm dev # [service]"));
    await background.running();

    background.note(ended("call-1"));

    expect(background.commandEnded?.(ended("call-1"))).toBe(true);
    expect(await background.running()).toEqual({ running: [], jobsEnded: 0 });
  });

  it("keeps a listed call at an update that does not end it", async () => {
    const background = codexBackground();
    background.note(started("call-1", "pnpm test # [job]"));
    await background.running();
    const progress = { sessionUpdate: "tool_call_update", toolCallId: "call-1", status: "in_progress" };

    background.note(progress);

    expect(background.commandEnded?.(progress)).toBe(false);
    expect(await background.running()).toEqual({ running: [{ mark: "job", name: "pnpm test", toolCallId: "call-1" }], jobsEnded: 0 });
  });

  it.each(["completed", "failed"] as const)("does not list a call that starts with %s", async (status) => {
    const background = codexBackground();
    background.note(started("call-1", "pnpm test # [job]", { status }));

    expect(await background.running()).toEqual({ running: [], jobsEnded: 0 });
  });

  it("tracks no own turn of the agent", () => {
    expect(codexBackground()).not.toHaveProperty("ownTurnEnded");
  });
});
