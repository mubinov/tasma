import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { SessionConfigOption } from "@agentclientprotocol/sdk";
import type { ChatAgent } from "@tasma/protocol";
import type { AgentAdapter } from "../../src/agents/adapter.js";
import { logUntil, projectChatFolder } from "../helpers.js";
import { actAsAdapter, codexModeOption, modelOption, modeOption } from "../agents/fake-agent.js";
import type { Script } from "../agents/fake-agent.js";
import { defaultsFile, fakeAdapter, LAUNCH, optionsUpdate, plantDefaults, promptText, SAVED_MANUAL, world } from "./runner-world.js";
import type { World, WorldOptions } from "./runner-world.js";

const SCHEDULE = { id: 3, name: "Morning inbox", at: "2026-01-15T10:30:00.000Z" };

const INPUT = {
  tag: "ALPHA",
  title: "Sort the new letters",
  agent: "claude",
  text: "Sort the new letters",
  client: "schedule",
  options: { model: "large" },
} as const;

const SCHEDULED = { ...INPUT, schedule: SCHEDULE };
/** A schedule with no options. */
const BARE = { ...SCHEDULED, options: undefined };

const PROMPT = `prompt ${INPUT.text}`;
const NEXT = { text: "Continue", client: "app" };

/** `option`, which no longer offers the value `missing`. */
function without(missing: string, option: SessionConfigOption): SessionConfigOption {
  if (option.type !== "select") throw new Error("the mode option is a select");
  return { ...option, options: option.options.filter((entry) => !("value" in entry) || entry.value !== missing) } as SessionConfigOption;
}

const NO_AUTO = without("auto", modeOption("bypassPermissions"));

/** A world whose defaults file holds `saved`, and what its agent got, in order. */
async function recording(
  { saved = SAVED_MANUAL, ...options }: WorldOptions & { saved?: unknown } = {},
): Promise<{ at: World; seen: string[] }> {
  const seen: string[] = [];
  const script: Script = {
    configOptions: [modeOption(), modelOption()],
    ...options.script,
    setConfigOption(params, fake) {
      seen.push(`${params.configId}=${String(params.value)}`);
      return (options.script?.setConfigOption ?? actAsAdapter)(params, fake);
    },
    async prompt(params) {
      seen.push(`prompt ${promptText(params)}`);
      return { stopReason: "end_turn" };
    },
  };
  const at = await world({ ...options, script });
  await plantDefaults(at.root, saved);
  return { at, seen };
}

/** An adapter of the fake agent that has the name `agent`. */
function adapterOf(agent: ChatAgent): AgentAdapter {
  return { ...fakeAdapter().adapter, agent };
}

async function storedIn(path: string): Promise<unknown> {
  return JSON.parse(await readFile(path, "utf8"));
}

function recordFile({ root }: World): string {
  return join(projectChatFolder(root, "ALPHA", 1), "chat.json");
}

/** How many `agent-options` events the feed has. */
function optionEvents({ feed }: World): number {
  return feed.filter(({ kind }) => kind === "agent-options").length;
}

describe("the start of a project chat by a schedule", () => {
  it("writes the schedule to the record of the chat", async () => {
    const { at } = await recording();

    const live = await at.runner.startProjectChat(SCHEDULED);
    await logUntil(live, "turn-end");

    expect(await storedIn(recordFile(at))).toMatchObject({ schedule: SCHEDULE });
    expect(live.chat.schedule).toEqual(SCHEDULE);
  });

  it("sets the options before the first prompt and saves them in the chat, not in the defaults", async () => {
    const { at, seen } = await recording();

    await logUntil(await at.runner.startProjectChat(SCHEDULED), "turn-end");
    await at.runner.close();
    const scheduled = optionEvents(at);

    expect(seen).toEqual(["model=large", "mode=auto", PROMPT]);
    expect(await storedIn(recordFile(at))).toMatchObject({ options: { model: "large", mode: "auto" } });
    expect(await storedIn(defaultsFile(at.root))).toEqual(SAVED_MANUAL);
    expect(at.errors).toEqual([]);

    const plain = await recording();
    await logUntil(await plain.at.runner.startProjectChat(INPUT), "turn-end");
    await plain.at.runner.close();

    expect(await storedIn(defaultsFile(plain.at.root))).toEqual({ claude: { mode: "default", model: "large" } });
    expect(optionEvents(plain.at)).toBe(scheduled + Object.keys(INPUT.options).length);
  });

  it.each<[ChatAgent, SessionConfigOption, string, string]>([
    ["claude", modeOption(), "acceptEdits", "auto"],
    ["codex", codexModeOption("read-only"), "workspace-write", "agent"],
  ])("starts a chat of %s with no options in the Auto mode, not in the saved start mode", async (agent, option, start, auto) => {
    const saved = { [agent]: { mode: start } };
    const { at, seen } = await recording({ saved, adapter: adapterOf(agent), script: { configOptions: [option] } });

    await logUntil(await at.runner.startProjectChat({ ...BARE, agent }), "turn-end");

    expect(seen).toEqual([`mode=${auto}`, PROMPT]);
    expect(await storedIn(recordFile(at))).toMatchObject({ options: { mode: auto } });
    expect(await storedIn(defaultsFile(at.root))).toEqual(saved);
    expect(at.errors).toEqual([]);
  });

  it.each(["acceptEdits", "plan"])("replaces the mode %s of the schedule, and applies its model", async (mode) => {
    const { at, seen } = await recording();

    await logUntil(await at.runner.startProjectChat({ ...SCHEDULED, options: { mode, model: "large" } }), "turn-end");

    expect(seen).toEqual(["model=large", "mode=auto", PROMPT]);
    expect(await storedIn(recordFile(at))).toMatchObject({ options: { mode: "auto", model: "large" } });
  });

  it("refuses a hidden value of another option than the mode, and makes no chat", async () => {
    const { at } = await recording({ adapter: adapterOf("codex") });

    const started = at.runner.startProjectChat({ ...SCHEDULED, agent: "codex", options: { collaboration_mode: "plan" } });

    await expect(started).rejects.toMatchObject({
      code: "option-refused",
      message: 'the agent codex offers no value "plan" for "collaboration_mode"',
    });
    expect(existsSync(recordFile(at))).toBe(false);
  });

  it("gives the options to the session of a later message after a failed launch", async () => {
    const { adapter } = fakeAdapter({ failed: "The agent is not installed." });
    const { at, seen } = await recording({ adapter });
    const live = await at.runner.startProjectChat(SCHEDULED);
    await logUntil(live, "failed");
    expect(await storedIn(recordFile(at))).toMatchObject({ options: { model: "large", mode: "auto" } });

    adapter.launch = () => LAUNCH;
    await at.runner.message(live, NEXT);
    await logUntil(live, "turn-end");

    expect(seen.slice(0, 2)).toEqual(["model=large", "mode=auto"]);
    expect(at.errors).toEqual([]);
  });

  it("gives a line for an option that the agent does not offer, and uses the default", async () => {
    const { at, seen } = await recording({ saved: { claude: { model: "large" } } });

    await logUntil(await at.runner.startProjectChat({ ...SCHEDULED, options: { model: "huge" } }), "turn-end");

    expect(seen).toEqual(["model=large", "mode=auto", PROMPT]);
    expect(at.errors).toHaveLength(1);
    expect(at.errors[0]).toContain('the agent offers no value "huge" for "model", so it did not apply');
  });

  it("leaves a project chat with no schedule in the start mode of New chat", async () => {
    const { at, seen } = await recording({ saved: { claude: { mode: "acceptEdits" } } });

    await logUntil(await at.runner.startProjectChat(INPUT), "turn-end");

    expect(seen).toEqual(["model=large", "mode=acceptEdits", PROMPT]);
  });
});

describe("a scheduled chat whose session does not take the Auto mode", () => {
  it.each<[ChatAgent, SessionConfigOption, string, string, string]>([
    ["claude", NO_AUTO, "acceptEdits", "auto", "default"],
    ["codex", without("agent", codexModeOption("agent-full-access")), "workspace-write", "agent", "read-only"],
  ])("runs a chat of %s in the mode that asks when the session does not offer it", async (agent, option, start, auto, asks) => {
    const { at, seen } = await recording({
      saved: { [agent]: { mode: start } },
      adapter: adapterOf(agent),
      script: { configOptions: [option] },
    });

    await logUntil(await at.runner.startProjectChat({ ...BARE, agent }), "turn-end");

    expect(seen).toEqual([`mode=${asks}`, PROMPT]);
    expect(at.errors).toHaveLength(1);
    expect(at.errors[0]).toContain(`the agent offers no value "${auto}" for "mode", so it did not apply`);
  });

  it("runs in the mode that asks when the session refuses it", async () => {
    const { at, seen } = await recording({
      saved: { claude: { mode: "acceptEdits" } },
      script: {
        configOptions: [modeOption("bypassPermissions")],
        setConfigOption: async (params, fake) => {
          if (params.value === "auto") throw new Error("auto needs another model");
          return actAsAdapter(params, fake);
        },
      },
    });

    await logUntil(await at.runner.startProjectChat(BARE), "turn-end");

    expect(seen).toEqual(["mode=auto", "mode=default", PROMPT]);
    expect(at.errors).toHaveLength(1);
    expect(at.errors[0]).toContain('the agent refused "auto" for "mode": auto needs another model');
  });

  it("resumes in the mode that asks, not in the last mode of the log", async () => {
    const { at, seen } = await recording({
      script: {
        async resume(_params, fake) {
          fake.configOptions = [NO_AUTO, modelOption()];
          return { configOptions: fake.configOptions };
        },
      },
    });
    const live = await at.runner.startProjectChat(BARE);
    await logUntil(live, "turn-end");
    await at.runner.stop(live);
    await live.append(optionsUpdate([modeOption("bypassPermissions"), modelOption()]));
    seen.length = 0;

    await at.runner.message(live, NEXT);
    await logUntil(live, "turn-end");

    expect(at.processes[1]?.resumes).toHaveLength(1);
    expect(seen).toEqual(["mode=default", `prompt ${NEXT.text}`]);
    expect(at.errors).toEqual([]);
  });
});

describe("a mode that a person picks in a scheduled chat", () => {
  it("is saved in the chat and as the default of the agent, and goes to a later session", async () => {
    const { at, seen } = await recording();
    const live = await at.runner.startProjectChat(SCHEDULED);
    await logUntil(live, "turn-end");

    await expect(at.runner.setOption(live, { configId: "mode", value: "acceptEdits", client: "app" })).resolves.toEqual([]);

    expect(await storedIn(defaultsFile(at.root))).toEqual({ claude: { mode: "acceptEdits" } });
    expect(live.chat.options).toEqual({ mode: "acceptEdits", model: "large" });

    await at.runner.stop(live);
    seen.length = 0;
    await at.runner.message(live, NEXT);
    await logUntil(live, "turn-end");

    expect(seen).toEqual(["model=large", "mode=acceptEdits", `prompt ${NEXT.text}`]);
  });
});
