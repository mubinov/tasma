import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { logUntil, projectChatFolder } from "../helpers.js";
import { actAsAdapter, modelOption, modeOption } from "../agents/fake-agent.js";
import type { Script } from "../agents/fake-agent.js";
import { defaultsFile, fakeAdapter, LAUNCH, plantDefaults, promptText, SAVED_MANUAL, world } from "./runner-world.js";
import type { World } from "./runner-world.js";

const SCHEDULE = { id: 3, name: "Morning inbox", at: "2026-01-15T10:30:00.000Z" };

const INPUT = {
  tag: "ALPHA",
  title: "Sort the new letters",
  agent: "claude",
  text: "Sort the new letters",
  client: "schedule",
  options: { mode: "acceptEdits", model: "large" },
} as const;

/** A world whose defaults file holds `SAVED_MANUAL`, and what its agent got, in order. */
async function recording(): Promise<{ at: World; seen: string[] }> {
  const seen: string[] = [];
  const script: Script = {
    configOptions: [modeOption(), modelOption()],
    setConfigOption(params, fake) {
      seen.push(`${params.configId}=${String(params.value)}`);
      return actAsAdapter(params, fake);
    },
    async prompt(params) {
      seen.push(`prompt ${promptText(params)}`);
      return { stopReason: "end_turn" };
    },
  };
  const at = await world({ script });
  await plantDefaults(at.root, SAVED_MANUAL);
  return { at, seen };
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

    const live = await at.runner.startProjectChat({ ...INPUT, schedule: SCHEDULE });
    await logUntil(live, "turn-end");

    expect(await storedIn(recordFile(at))).toMatchObject({ schedule: SCHEDULE });
    expect(live.chat.schedule).toEqual(SCHEDULE);
  });

  it("sets the options before the first prompt and saves them in the chat, not in the defaults", async () => {
    const { at, seen } = await recording();

    await logUntil(await at.runner.startProjectChat({ ...INPUT, schedule: SCHEDULE }), "turn-end");
    await at.runner.close();
    const scheduled = optionEvents(at);

    expect(seen).toEqual(["model=large", "mode=acceptEdits", `prompt ${INPUT.text}`]);
    expect(await storedIn(recordFile(at))).toMatchObject({ options: INPUT.options });
    expect(await storedIn(defaultsFile(at.root))).toEqual(SAVED_MANUAL);
    expect(at.errors).toEqual([]);

    const plain = await recording();
    await logUntil(await plain.at.runner.startProjectChat(INPUT), "turn-end");
    await plain.at.runner.close();

    expect(await storedIn(defaultsFile(plain.at.root))).toEqual({ claude: INPUT.options });
    expect(optionEvents(plain.at)).toBe(scheduled + Object.keys(INPUT.options).length);
  });

  it("gives the options to the session of a later message after a failed launch", async () => {
    const seen: string[] = [];
    const { adapter } = fakeAdapter({ failed: "The agent is not installed." });
    const at = await world({
      adapter,
      script: {
        configOptions: [modeOption("auto"), modelOption()],
        setConfigOption(params, fake) {
          seen.push(`${params.configId}=${String(params.value)}`);
          return actAsAdapter(params, fake);
        },
      },
    });
    const live = await at.runner.startProjectChat({ ...INPUT, options: { mode: "default" }, schedule: SCHEDULE });
    await logUntil(live, "failed");
    expect(await storedIn(recordFile(at))).toMatchObject({ options: { mode: "default" } });

    adapter.launch = () => LAUNCH;
    await at.runner.message(live, { text: "Continue", client: "app" });
    await logUntil(live, "turn-end");

    expect(seen).toEqual(["mode=default"]);
    expect(at.errors).toEqual([]);
  });

  it("gives a line for an option that the agent does not offer, and uses the default", async () => {
    const { at, seen } = await recording();
    await plantDefaults(at.root, { claude: { mode: "acceptEdits" } });

    await logUntil(await at.runner.startProjectChat({ ...INPUT, options: { mode: "manual" }, schedule: SCHEDULE }), "turn-end");

    expect(seen).toEqual(["mode=acceptEdits", `prompt ${INPUT.text}`]);
    expect(at.errors).toHaveLength(1);
    expect(at.errors[0]).toContain('the agent offers no value "manual" for "mode", so it did not apply');
  });

  it("saves a later pick in the chat as the default of the agent", async () => {
    const { at } = await recording();
    const live = await at.runner.startProjectChat({ ...INPUT, schedule: SCHEDULE });
    await logUntil(live, "turn-end");

    await expect(at.runner.setOption(live, { configId: "mode", value: "auto", client: "app" })).resolves.toEqual([]);

    expect(await storedIn(defaultsFile(at.root))).toEqual({ claude: { mode: "auto" } });
    expect(live.chat.options).toEqual({ mode: "auto", model: "large" });
  });
});
