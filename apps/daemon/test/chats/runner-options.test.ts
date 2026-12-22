import { existsSync } from "node:fs";
import { mkdir, readFile, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { RequestError } from "@agentclientprotocol/sdk";
import type { SessionConfigOption } from "@agentclientprotocol/sdk";
import { TaskStoreError } from "@tasma/engine";
import type { ChatEvent } from "@tasma/protocol";
import type { LiveChat } from "../../src/chats/registry.js";
import { logOf, logUntil, until } from "../helpers.js";
import {
  actAsAdapter,
  codexModeOption,
  collaborationModeOption,
  forever,
  modelOption,
  modeOption,
  SESSION,
  text,
} from "../agents/fake-agent.js";
import type { Script } from "../agents/fake-agent.js";
import {
  defaultsFile,
  fakeAdapter,
  foldersOf,
  FILED,
  gate,
  heldTurns,
  modeUpdate,
  NEXT,
  OPTIONS_META,
  optionsFile,
  optionsUpdate,
  PICK,
  plantDefaults,
  promptText,
  SAVED_MANUAL,
  slowEnd,
  START,
  USER,
  world,
} from "./runner-world.js";
import type { World, WorldOptions } from "./runner-world.js";

const OPTIONS = [modeOption(), modelOption()];

const TURN_END: ChatEvent = { kind: "turn-end", stopReason: "end_turn" };

const NEXT_USER: ChatEvent = { kind: "user", ...NEXT };

const LATER = { text: "And the tests", client: "web" } as const;

const LATER_USER: ChatEvent = { kind: "user", ...LATER };

const STOPPING = { code: "chat-not-running", message: "chat 1 of ALPHA-1 cannot run: the daemon is stopping" };

const USER_MESSAGE = { text: START.text, client: START.client };

const EFFORT: SessionConfigOption = {
  id: "effort",
  name: "Effort",
  category: "thought_level",
  type: "select",
  currentValue: "low",
  options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }],
};

/** The effort option of a model. Only `large` offers `max`. */
function effortOf(model: string, current: string): SessionConfigOption {
  const values = model === "large" ? ["low", "high", "max"] : ["low", "high"];
  return {
    id: "effort",
    name: "Effort",
    category: "thought_level",
    type: "select",
    currentValue: current,
    options: values.map((value) => ({ value, name: value })),
  };
}

const MODE_WITHOUT_AUTO: SessionConfigOption = {
  id: "mode",
  name: "Mode",
  category: "mode",
  type: "select",
  currentValue: "default",
  options: ["default", "acceptEdits", "plan"].map((value) => ({ value, name: value })),
};

async function storedDefaults(root: string): Promise<unknown> {
  return JSON.parse(await readFile(defaultsFile(root), "utf8"));
}

/**
 * A script with `OPTIONS` that records what the agent gets, in order: each set
 * as `<configId>=<value>` and each prompt as `prompt <text>`.
 */
function recording(extra: Script = {}): { script: Script; seen: string[] } {
  const seen: string[] = [];
  const script: Script = {
    configOptions: OPTIONS,
    ...extra,
    setConfigOption(params, fake) {
      seen.push(`${params.configId}=${String(params.value)}`);
      return (extra.setConfigOption ?? actAsAdapter)(params, fake);
    },
    async prompt(params, fake) {
      seen.push(`prompt ${promptText(params)}`);
      return extra.prompt?.(params, fake) ?? { stopReason: "end_turn" };
    },
  };
  return { script, seen };
}

/** A set that the agent refuses for `configId`, or only for its `value`, as the adapter does. */
function refusing(configId: string, value?: string): Script["setConfigOption"] {
  return async (params, fake) => {
    if (params.configId === configId && (value === undefined || params.value === value)) {
      throw new Error(`${String(params.value)} needs another model`);
    }
    return actAsAdapter(params, fake);
  };
}

/** A chat with a session and no agent process, whose log at the stop holds the option list `logged`. */
async function resumable(options: WorldOptions, logged: SessionConfigOption[]) {
  const setup = await world(options);
  const live = await setup.chats.create(
    "ALPHA",
    "ALPHA-1",
    { step: START.step, agent: "claude", folder: setup.folder },
    USER_MESSAGE,
  );
  await live.setSession(SESSION);
  await live.append(optionsUpdate(logged));
  await live.append(TURN_END);
  return { ...setup, live };
}

/** A chat whose first turn has ended and whose agent process the runner then ended. */
async function stopped(options: WorldOptions = { script: { configOptions: OPTIONS } }) {
  const setup = await world(options);
  await plantDefaults(setup.root, SAVED_MANUAL);
  const live = await setup.runner.start(START);
  const log = await logUntil(live, "turn-end");
  await setup.runner.stop(live);
  return { ...setup, live, log };
}

/** A chat whose agent process exited after the first turn, so the chat is failed. */
async function failed(options: WorldOptions) {
  const setup = await world(options);
  await plantDefaults(setup.root, SAVED_MANUAL);
  const live = await setup.runner.start(START);
  await logUntil(live, "turn-end");
  setup.processes[0]?.exit({ code: 137, signal: null });
  const log = await logUntil(live, "failed");
  return { ...setup, live, log };
}

/** A chat whose first turn has ended and whose agent process the runner is ending, slowly. */
async function endingSlowly(options: WorldOptions = {}) {
  const setup = await world({ script: { configOptions: OPTIONS }, started: slowEnd(100), ...options });
  await plantDefaults(setup.root, SAVED_MANUAL);
  const live = await setup.runner.start(START);
  const log = await logUntil(live, "turn-end");
  void setup.runner.stop(live);
  await until(() => (setup.processes[0]?.endCalls ?? 0) > 0, "the runner ended the process");
  return { ...setup, live, log };
}

/** A `recording` script whose resume of the session waits for `resume.open`. */
function gatedResume(extra: Script = {}) {
  const resume = gate();
  const { script, seen } = recording({
    ...extra,
    async resume(_params, fake) {
      await resume.opened;
      return { configOptions: fake.configOptions };
    },
  });
  return { resume, script, seen };
}

/**
 * Holds the log write of the `resumed` event in its turn until `open`, so a
 * later write of the chat comes after it. `asked` tells whether the runner
 * gave an event of the kind to the log.
 */
function holdResumedWrite(live: LiveChat, writes: World["writes"]) {
  const held = gate();
  const kinds: ChatEvent["kind"][] = [];
  const append = live.append.bind(live);
  vi.spyOn(live, "append").mockImplementation((event) => {
    kinds.push(event.kind);
    if (event.kind === "resumed") void writes.run("ALPHA", () => held.opened);
    return append(event);
  });
  return { open: held.open, asked: (kind: ChatEvent["kind"]) => kinds.includes(kind) };
}

/** A stopped chat whose pick starts the agent again, which waits in the resume of the session until `resume.open`. */
async function pickInResume(options: WorldOptions = {}) {
  const { resume, script, seen } = gatedResume(options.script);
  const setup = await stopped({ ...options, script });
  const picked = setup.runner.setOption(setup.live, PICK);
  await until(() => setup.processes[1]?.resumes.length === 1, "the relaunch resumes the session");
  return { ...setup, resume, seen, picked };
}

/** A failed chat whose pick starts the agent again, which waits in the log write of `resumed` until `resumed.open`. */
async function pickInResumedWrite(options: WorldOptions = {}) {
  const { script, seen } = recording(options.script);
  const setup = await failed({ ...options, script });
  const resumed = holdResumedWrite(setup.live, setup.writes);
  const picked = setup.runner.setOption(setup.live, PICK);
  await until(() => resumed.asked("resumed"), "the relaunch writes resumed");
  return { ...setup, resumed, seen, picked };
}

/** A stopped chat whose agent refused the resume of the restart for `NEXT`, so the agent never got `NEXT`. */
async function failedBeforeNext() {
  let resumes = 0;
  const setup = await stopped({
    script: {
      configOptions: OPTIONS,
      async resume(_params, fake) {
        resumes += 1;
        if (resumes === 1) throw RequestError.authRequired();
        return { configOptions: fake.configOptions };
      },
    },
  });
  await setup.runner.message(setup.live, NEXT);
  await logUntil(setup.live, "failed");
  return setup;
}

/** A `setConfigOption` that holds a set of the mode `auto` until `open`. */
function holdingAuto() {
  const held = gate();
  const setConfigOption: Script["setConfigOption"] = async (params, fake) => {
    if (params.value === "auto") await held.opened;
    return actAsAdapter(params, fake);
  };
  return { open: held.open, setConfigOption };
}

describe("the options of a session that opens", () => {
  it("applies the defaults of the agent before the first prompt, the model first, logs each list, and writes no file", async () => {
    const { script, seen } = recording();
    const { runner, root } = await world({ script });
    await plantDefaults(root, { claude: { mode: "acceptEdits", model: "large" }, codex: { mode: "full" } });
    const before = await readFile(defaultsFile(root), "utf8");

    const live = await runner.start(START);

    expect(await logUntil(live, "turn-end")).toEqual([
      USER,
      optionsUpdate(OPTIONS),
      optionsUpdate([modeOption(), modelOption("large")]),
      modeUpdate("acceptEdits"),
      optionsUpdate([modeOption("acceptEdits"), modelOption("large")]),
      TURN_END,
    ]);
    expect(seen).toEqual(["model=large", "mode=acceptEdits", `prompt ${START.text}`]);
    expect(live.chat.options).toBeUndefined();
    await expect(readFile(defaultsFile(root), "utf8")).resolves.toBe(before);
  });

  it.each([
    ["an option the session does not offer", { effort: "high", mode: "default" }],
    ["a value the session does not offer", { model: "huge", mode: "default" }],
    ["the current value", { mode: "default" }],
  ])("sends no default that is %s", async (_case, values) => {
    const { script, seen } = recording();
    const { runner, root, errors } = await world({ script });
    await plantDefaults(root, { claude: values });

    const live = await runner.start(START);

    expect(await logUntil(live, "turn-end")).toEqual([USER, optionsUpdate(OPTIONS), TURN_END]);
    expect(seen).toEqual([`prompt ${START.text}`]);
    expect(errors).toEqual([]);
  });

  it.each(["bypassPermissions", "plan"])("sends no default %s, with a fault line that names the file", async (value) => {
    const { script, seen } = recording();
    const { runner, root, errors } = await world({ script });
    await plantDefaults(root, { claude: { mode: value, model: "large" } });

    const live = await runner.start(START);
    await logUntil(live, "turn-end");

    expect(seen).toEqual(["model=large", `prompt ${START.text}`]);
    expect(errors).toEqual([
      `tasma-daemon: ${defaultsFile(root)}: "${value}" of "mode" of claude is not applied: this value is never a default\n`,
    ]);
  });

  it("writes a fault line for a default that the agent refuses, and goes on", async () => {
    const { script, seen } = recording({ setConfigOption: refusing("mode") });
    const { runner, root, errors } = await world({ script });
    await plantDefaults(root, { claude: { mode: "auto", model: "large" } });

    const live = await runner.start(START);

    expect((await logUntil(live, "turn-end")).at(-2)).toEqual(optionsUpdate([modeOption(), modelOption("large")]));
    expect(seen).toEqual(["model=large", "mode=auto", `prompt ${START.text}`]);
    expect(errors).toEqual(['tasma-daemon: chat 1 of ALPHA-1: the agent refused "auto" for "mode": auto needs another model\n']);
  });

  it("uses a defaults file it cannot parse as empty, with a fault line that names the file", async () => {
    const { script, seen } = recording();
    const { runner, root, errors } = await world({ script });
    await writeFile(defaultsFile(root), "{ mode");

    const live = await runner.start(START);
    await logUntil(live, "turn-end");

    expect(seen).toEqual([`prompt ${START.text}`]);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(new RegExp(`^tasma-daemon: ${defaultsFile(root)}: this file is not JSON: `));
  });

  it("logs no list and sends no default when the daemon closes while the session opens", async () => {
    const held = gate();
    const { script, seen } = recording({
      async newSession(_params, fake) {
        await held.opened;
        return { sessionId: SESSION, configOptions: fake.configOptions };
      },
    });
    const { runner, root, processes } = await world({ script, started: slowEnd(200) });
    await plantDefaults(root, { claude: { mode: "acceptEdits" } });
    const live = await runner.start(START);
    await until(() => processes[0]?.newSession !== undefined, "the session is opening");

    const closed = runner.close();
    held.open();
    await until(() => live.chat.session === SESSION, "the agent opened the session");
    await closed;

    expect(await logOf(live)).toEqual([USER, { kind: "interrupted" }]);
    expect(seen).toEqual([]);
  });

  it("reads no defaults and logs no list for a session with no options", async () => {
    const { runner, root, errors, processes } = await world();
    await writeFile(defaultsFile(root), "{ mode");

    const live = await runner.start(START);

    expect(await logUntil(live, "turn-end")).toEqual([USER, TURN_END]);
    expect(errors).toEqual([]);
    expect(processes[0]?.configSets).toEqual([]);
  });

  it("keeps the list of the run to the notifications of the agent", async () => {
    const { runner, root, processes } = await world({
      script: {
        configOptions: OPTIONS,
        async prompt(params, agent) {
          if (promptText(params) === START.text) {
            await agent.update({ sessionUpdate: "current_mode_update", currentModeId: "plan" });
          } else {
            agent.configOptions = [modeOption("plan"), EFFORT];
            await agent.update({ sessionUpdate: "config_option_update", configOptions: agent.configOptions });
          }
          return { stopReason: "end_turn" };
        },
      },
    });
    await plantDefaults(root, SAVED_MANUAL);
    const live = await runner.start(START);
    await logUntil(live, "turn-end");

    expect(runner.running(live)?.options).toEqual([modeOption("plan"), modelOption()]);

    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");

    expect(runner.running(live)?.options).toEqual([modeOption("plan"), EFFORT]);
    await expect(runner.setOption(live, { configId: "effort", value: "high", client: "web" })).resolves.toEqual([]);
    expect(processes[0]?.configSets.map((set) => set.configId)).toEqual(["effort"]);
  });
});

describe("the start mode of a new session", () => {
  it("is auto, sent before the first prompt and logged as a default, and no file changes", async () => {
    const { script, seen } = recording();
    const { runner, root, errors } = await world({ script });

    const live = await runner.start(START);

    expect(await logUntil(live, "turn-end")).toEqual([
      USER,
      optionsUpdate(OPTIONS),
      modeUpdate("auto"),
      optionsUpdate([modeOption("auto"), modelOption()]),
      TURN_END,
    ]);
    expect(seen).toEqual(["mode=auto", `prompt ${START.text}`]);
    expect(live.chat.options).toBeUndefined();
    await expect(readFile(defaultsFile(root))).rejects.toMatchObject({ code: "ENOENT" });
    expect(errors).toEqual([]);
  });

  it("comes after a saved model, and no file changes", async () => {
    const { script, seen } = recording();
    const { runner, root } = await world({ script });
    await plantDefaults(root, { claude: { model: "large" } });
    const before = await readFile(defaultsFile(root), "utf8");

    const live = await runner.start(START);

    expect(await logUntil(live, "turn-end")).toEqual([
      USER,
      optionsUpdate(OPTIONS),
      optionsUpdate([modeOption(), modelOption("large")]),
      modeUpdate("auto"),
      optionsUpdate([modeOption("auto"), modelOption("large")]),
      TURN_END,
    ]);
    expect(seen).toEqual(["model=large", "mode=auto", `prompt ${START.text}`]);
    expect(live.chat.options).toBeUndefined();
    await expect(readFile(defaultsFile(root), "utf8")).resolves.toBe(before);
  });

  it.each([
    ["a saved mode default", OPTIONS, SAVED_MANUAL],
    ["a session that opens in acceptEdits", [modeOption("acceptEdits"), modelOption()], undefined],
    ["a session that does not offer auto", [MODE_WITHOUT_AUTO, modelOption()], undefined],
  ])("is not sent for %s", async (_case, configOptions, defaults) => {
    const { script, seen } = recording({ configOptions });
    const { runner, root } = await world({ script });
    if (defaults !== undefined) await plantDefaults(root, defaults);

    const live = await runner.start(START);
    await logUntil(live, "turn-end");

    expect(seen).toEqual([`prompt ${START.text}`]);
  });

  it("is not sent to a resumed session", async () => {
    const { script, seen } = recording({
      // As the adapter of Claude, which takes the mode of a resumed session from its transcript.
      async resume(_params, fake) {
        fake.configOptions = [modeOption("auto"), modelOption()];
        return { configOptions: fake.configOptions };
      },
    });
    const { runner, root, processes } = await world({ script });
    const live = await runner.start(START);
    await logUntil(live, "turn-end");
    await runner.stop(live);
    await plantDefaults(root, { claude: { mode: "acceptEdits" } });

    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");

    expect(processes[1]?.resumes).toHaveLength(1);
    expect(seen).toEqual(["mode=auto", `prompt ${START.text}`, `prompt ${NEXT.text}`]);
  });

  it("gives way to a pick that waits for the session", async () => {
    const held = gate();
    const { script, seen } = recording({
      async newSession(_params, fake) {
        await held.opened;
        return { sessionId: SESSION, configOptions: fake.configOptions };
      },
    });
    const { runner, root, processes } = await world({ script });
    const live = await runner.start(START);
    await until(() => processes[0]?.newSession !== undefined, "the session is opening");

    const picked = runner.setOption(live, PICK);
    held.open();

    await expect(picked).resolves.toEqual([]);
    await logUntil(live, "turn-end");
    expect(seen).toEqual(["mode=acceptEdits", `prompt ${START.text}`]);
    expect(await storedDefaults(root)).toEqual({ claude: { mode: "acceptEdits" } });
  });

  it("writes a fault line when the agent refuses it, and the run goes on", async () => {
    const { script, seen } = recording({ setConfigOption: refusing("mode") });
    const { runner, root, errors } = await world({ script });

    const live = await runner.start(START);

    expect(await logUntil(live, "turn-end")).toEqual([USER, optionsUpdate(OPTIONS), TURN_END]);
    expect(seen).toEqual(["mode=auto", `prompt ${START.text}`]);
    expect(errors).toEqual(['tasma-daemon: chat 1 of ALPHA-1: the agent refused "auto" for "mode": auto needs another model\n']);
    await expect(readFile(defaultsFile(root))).rejects.toMatchObject({ code: "ENOENT" });
  });
});

describe("a new session that opens in auto", () => {
  const AUTO = [modeOption("auto"), modelOption()];

  /**
   * Acts as the adapter of Claude for a model without Auto: a session in
   * `auto` changes to `acceptEdits` with a notice in the answer text.
   */
  const withoutAuto: Script["setConfigOption"] = async (params, fake) => {
    const mode = fake.configOptions.find((option) => option.id === "mode");
    if (params.configId === "model" && mode?.currentValue === "auto") {
      await actAsAdapter({ ...params, configId: "mode", value: "acceptEdits" }, fake);
      await fake.update(text("Auto mode unavailable"));
    }
    return actAsAdapter(params, fake);
  };

  it("gets a saved Manual before a saved model, so the agent sends no notice about Auto", async () => {
    const { script, seen } = recording({ configOptions: AUTO, setConfigOption: withoutAuto });
    const { runner, root } = await world({ script });
    await plantDefaults(root, { claude: { mode: "default", model: "large" } });

    const live = await runner.start(START);

    expect(await logUntil(live, "turn-end")).toEqual([
      USER,
      optionsUpdate(AUTO),
      modeUpdate("default"),
      optionsUpdate([modeOption(), modelOption()]),
      optionsUpdate([modeOption(), modelOption("large")]),
      TURN_END,
    ]);
    expect(seen).toEqual(["mode=default", "model=large", `prompt ${START.text}`]);
  });

  it("gets Manual when the defaults file cannot be used", async () => {
    const { script, seen } = recording({ configOptions: AUTO });
    const { runner, root } = await world({ script });
    await writeFile(defaultsFile(root), "{ mode");

    const live = await runner.start(START);
    await logUntil(live, "turn-end");

    expect(seen).toEqual(["mode=default", `prompt ${START.text}`]);
  });

  it("sends the first message also when a notice comes before the prompt and a second message joins the start", async () => {
    const held = gate();
    const { script, seen } = recording({
      configOptions: AUTO,
      async setConfigOption(params, fake) {
        const answer = await withoutAuto(params, fake);
        await held.opened;
        return answer;
      },
    });
    const { runner, root } = await world({ script });
    await plantDefaults(root, { claude: { model: "large" } });
    const live = await runner.start(START);
    const notice: ChatEvent = { kind: "update", update: { ...text("Auto mode unavailable"), filtered: true }, opening: true };
    await until(() => live.chat.seq === 4, "the notice is in the log");
    expect((await logOf(live)).at(-1)).toEqual(notice);

    await runner.message(live, NEXT);
    held.open();
    await logUntil(live, "turn-end");

    expect(seen).toEqual(["model=large", `prompt ${START.text}\n\n${NEXT.text}`]);
  });

  /** A chat with no answer and no agent process, whose agent has no session of the failed start. */
  async function neverAnswered(newSession?: Script["newSession"]) {
    const { script, seen } = recording({
      configOptions: AUTO,
      setConfigOption: withoutAuto,
      newSession: async (params, fake) =>
        (await (setup.processes.length > 1 ? newSession?.(params, fake) : undefined))
        ?? { sessionId: SESSION, configOptions: fake.configOptions },
      resume: () => Promise.reject(RequestError.resourceNotFound(SESSION)),
      async prompt() {
        if (setup.processes.length === 1) throw RequestError.internalError();
        return { stopReason: "end_turn" };
      },
    });
    const setup = await world({ script });
    const live = await setup.runner.start(START);
    await logUntil(live, "failed");
    seen.length = 0;
    return { ...setup, live, seen };
  }

  it("sends every message when a second pick gives a notice before the prompt of a message that joined the start", async () => {
    const held = gate();
    const { runner, live, seen } = await neverAnswered(async (_params, fake) => {
      await held.opened;
      return { sessionId: SESSION, configOptions: fake.configOptions };
    });

    const picks = [
      runner.setOption(live, { configId: "mode", value: "auto", client: "web" }),
      runner.setOption(live, { configId: "model", value: "large", client: "web" }),
    ];
    await until(() => runner.running(live) !== undefined, "the first pick starts the agent");
    const joined = runner.message(live, NEXT);
    held.open();
    await Promise.all([...picks, joined]);
    await logUntil(live, "turn-end");

    expect(seen).toEqual(["mode=auto", "model=large", `prompt ${START.text}\n\n${NEXT.text}`]);
  });

  it("takes a notice of a pick for no answer while the session has had no prompt", async () => {
    const { runner, live, seen } = await neverAnswered();
    await runner.setOption(live, { configId: "mode", value: "auto", client: "web" });

    await runner.setOption(live, { configId: "model", value: "large", client: "web" });

    expect((await logOf(live)).filter((event) => event.kind === "update" && event.opening === true)).toHaveLength(1);
    expect([live.answered, live.unanswered]).toEqual([false, [{ text: START.text }]]);
    await runner.stop(live);
    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");
    expect(seen.at(-1)).toBe(`prompt ${START.text}\n\n${NEXT.text}`);
  });
});

describe("a pick on a chat whose session is open", () => {
  async function opened(script: Script = { configOptions: OPTIONS }) {
    const setup = await world({ script });
    await plantDefaults(setup.root, SAVED_MANUAL);
    const live = await setup.runner.start(START);
    const log = await logUntil(live, "turn-end");
    return { ...setup, live, log };
  }

  it("sets the value, logs the list, and saves it in the chat and as the default of the agent", async () => {
    const { runner, live, log, root, processes } = await opened();
    await plantDefaults(root, { claude: { model: "large" }, codex: { mode: "full" } });

    await expect(runner.setOption(live, PICK)).resolves.toEqual([]);

    expect(processes[0]?.configSets).toEqual([{ sessionId: SESSION, configId: "mode", value: "acceptEdits" }]);
    expect(await logOf(live)).toEqual([
      ...log,
      modeUpdate("acceptEdits"),
      optionsUpdate([modeOption("acceptEdits"), modelOption()]),
    ]);
    expect(live.chat).toMatchObject({ state: "needs-you", options: { mode: "acceptEdits" } });
    expect(await storedDefaults(root)).toEqual({ claude: { model: "large", mode: "acceptEdits" }, codex: { mode: "full" } });
  });

  it("keeps the picks of the other options of the chat", async () => {
    const { runner, live } = await opened();

    await runner.setOption(live, PICK);
    await runner.setOption(live, { configId: "model", value: "large", client: "web" });

    expect(live.chat.options).toEqual({ mode: "acceptEdits", model: "large" });
  });

  it("saves bypassPermissions in the chat alone", async () => {
    const { runner, live, root } = await opened();

    await expect(runner.setOption(live, { ...PICK, value: "bypassPermissions" })).resolves.toEqual([]);

    expect(live.chat.options).toEqual({ mode: "bypassPermissions" });
    expect(await storedDefaults(root)).toEqual(SAVED_MANUAL);
  });

  it("sends and saves a pick of the current value", async () => {
    const { runner, live, root, processes } = await opened();
    await plantDefaults(root, {});

    await runner.setOption(live, { ...PICK, value: "default" });

    expect(processes[0]?.configSets).toHaveLength(1);
    expect(live.chat.options).toEqual({ mode: "default" });
    expect(await storedDefaults(root)).toEqual({ claude: { mode: "default" } });
  });

  it("sends a pick of the mode the chat had before the agent entered plan mode", async () => {
    const { runner, live, processes } = await opened({
      configOptions: OPTIONS,
      async prompt(_params, agent) {
        agent.configOptions = [modeOption("plan"), modelOption()];
        await agent.update({ sessionUpdate: "current_mode_update", currentModeId: "plan" });
        return { stopReason: "end_turn" };
      },
    });

    await runner.setOption(live, { ...PICK, value: "default" });

    expect(processes[0]?.configSets.map((set) => set.value)).toEqual(["default"]);
    expect(runner.running(live)?.options[0]).toEqual(modeOption("default"));
  });

  it.each([
    ["a hidden value", { configId: "mode", value: "plan" }, 'offers no value "plan" for "mode"'],
    ["a value it does not offer", { configId: "mode", value: "fast" }, 'offers no value "fast" for "mode"'],
    ["an option it does not offer", { configId: "effort", value: "high" }, 'offers no value "high" for "effort"'],
  ])("refuses %s before it asks the agent, and writes nothing", async (_case, pick, message) => {
    const { runner, live, root, processes } = await opened();

    await expect(runner.setOption(live, { ...pick, client: "web" })).rejects.toMatchObject({
      code: "option-refused",
      message: `the agent of chat 1 of ALPHA-1 ${message}`,
    });

    expect(processes[0]?.configSets).toEqual([]);
    expect(live.chat.options).toBeUndefined();
    expect(await storedDefaults(root)).toEqual(SAVED_MANUAL);
  });

  it("refuses a value the agent refuses with its message, and writes nothing", async () => {
    const { runner, live, log, root } = await opened({ configOptions: OPTIONS, setConfigOption: refusing("mode") });

    await expect(runner.setOption(live, { ...PICK, value: "auto" })).rejects.toMatchObject({
      code: "option-refused",
      message: 'the agent of chat 1 of ALPHA-1 refused "auto" for "mode": auto needs another model',
    });

    expect(await logOf(live)).toEqual(log);
    expect(live.chat.options).toBeUndefined();
    expect(await storedDefaults(root)).toEqual(SAVED_MANUAL);
  });

  it("sets a value during a turn, while a permission request is open", async () => {
    const { runner, root, processes } = await world({
      script: {
        configOptions: OPTIONS,
        prompt(_params, agent) {
          void agent.permission().catch(() => undefined);
          return forever();
        },
      },
    });
    await plantDefaults(root, SAVED_MANUAL);
    const live = await runner.start(START);
    await logUntil(live, "permission");

    await expect(runner.setOption(live, PICK)).resolves.toEqual([]);

    expect(processes[0]?.configSets).toHaveLength(1);
    expect(live.chat).toMatchObject({ state: "needs-you", options: { mode: "acceptEdits" } });
    expect(live.fold.turn).toBe(true);
  });

  it("runs the picks of one chat one after the other, and the last one wins", async () => {
    const held = gate();
    const { runner, live, root, processes } = await opened({
      configOptions: OPTIONS,
      async setConfigOption(params, fake) {
        if (fake.configSets.length === 1) await held.opened;
        return actAsAdapter(params, fake);
      },
    });

    const first = runner.setOption(live, PICK);
    const second = runner.setOption(live, { ...PICK, value: "auto" });
    await until(() => processes[0]?.configSets.length === 1, "the agent got the first set");
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(processes[0]?.configSets).toHaveLength(1);
    held.open();
    await Promise.all([first, second]);

    expect(processes[0]?.configSets.map((set) => set.value)).toEqual(["acceptEdits", "auto"]);
    expect(live.chat.options).toEqual({ mode: "auto" });
    expect(await storedDefaults(root)).toEqual({ claude: { mode: "auto" } });
  });

  it("refuses with chat-not-running when the connection closes during the set, and fails nothing", async () => {
    const { runner, live, log, processes } = await opened({ configOptions: OPTIONS, setConfigOption: () => forever() });

    const picked = runner.setOption(live, PICK);
    await until(() => processes[0]?.configSets.length === 1, "the agent got the set");
    processes[0]?.exit({ code: 0, signal: null });

    await expect(picked).rejects.toMatchObject({ code: "chat-not-running" });
    await until(() => runner.running(live) === undefined, "the chat stopped running");
    expect(await logOf(live)).toEqual(log);
  });

  it("answers with a diagnostic for the record of the chat that it could not write", async () => {
    const { runner, live, root } = await opened();
    vi.spyOn(live, "setOptions").mockRejectedValue(new Error("the disk is full"));

    await expect(runner.setOption(live, PICK)).resolves.toEqual([{
      code: "option-not-saved",
      message: 'the value "acceptEdits" of "mode" is not saved in this chat: the disk is full',
      path: join(root, "projects", "ALPHA", "chats", "1", "1", "chat.json"),
    }]);
    expect(await storedDefaults(root)).toEqual({ claude: { mode: "acceptEdits" } });
  });

  it("refuses a pick once the daemon stops", async () => {
    const { runner, live, processes } = await opened();
    runner.stopStarts();

    await expect(runner.setOption(live, PICK)).rejects.toMatchObject({ code: "chat-not-running" });
    expect(processes[0]?.configSets).toEqual([]);
  });
});

describe("a pick while the session opens", () => {
  it("is applied after the defaults and before the first prompt, and its answer comes then", async () => {
    const held = gate();
    const { script, seen } = recording({
      async newSession(_params, fake) {
        await held.opened;
        return { sessionId: SESSION, configOptions: fake.configOptions };
      },
    });
    const { runner, root, processes } = await world({ script });
    await plantDefaults(root, { claude: { mode: "acceptEdits", model: "large" } });
    const live = await runner.start(START);
    await until(() => processes[0]?.newSession !== undefined, "the session is opening");

    const picked = runner.setOption(live, { ...PICK, value: "auto" });
    held.open();

    await expect(picked).resolves.toEqual([]);
    await logUntil(live, "turn-end");
    expect(seen).toEqual(["model=large", "mode=auto", `prompt ${START.text}`]);
    expect(live.chat.options).toEqual({ mode: "auto" });
    expect(await storedDefaults(root)).toEqual({ claude: { mode: "auto", model: "large" } });
  });

  it("is applied when it comes during the apply step, before the first prompt", async () => {
    const held = gate();
    const { script, seen } = recording({
      async setConfigOption(params, fake) {
        if (params.configId === "model") await held.opened;
        return actAsAdapter(params, fake);
      },
    });
    const { runner, root } = await world({ script });
    await plantDefaults(root, { claude: { model: "large", mode: "default" } });
    const live = await runner.start(START);
    await until(() => seen.includes("model=large"), "the default is on its way");

    const picked = runner.setOption(live, { ...PICK, value: "auto" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    held.open();

    await expect(picked).resolves.toEqual([]);
    await logUntil(live, "turn-end");
    expect(seen).toEqual(["model=large", "mode=auto", `prompt ${START.text}`]);
  });

  it.each([
    ["a value the session does not offer", { configId: "effort", value: "high" }, 'offers no value "high" for "effort"'],
    ["a value the agent refuses", { configId: "mode", value: "auto" }, 'refused "auto" for "mode": auto needs another model'],
  ])("is refused for %s, and the chat goes on", async (_case, pick, message) => {
    const held = gate();
    const { script, seen } = recording({
      async newSession(_params, fake) {
        await held.opened;
        return { sessionId: SESSION, configOptions: fake.configOptions };
      },
      setConfigOption: refusing("mode"),
    });
    const { runner, root, processes } = await world({ script });
    await plantDefaults(root, SAVED_MANUAL);
    const live = await runner.start(START);
    await until(() => processes[0]?.newSession !== undefined, "the session is opening");

    const picked = runner.setOption(live, { ...pick, client: "web" });
    held.open();

    await expect(picked).rejects.toMatchObject({ code: "option-refused", message: `the agent of chat 1 of ALPHA-1 ${message}` });
    await logUntil(live, "turn-end");
    expect(seen.at(-1)).toBe(`prompt ${START.text}`);
    expect(live.chat.options).toBeUndefined();
  });

  it("is refused with the reason when the session cannot open", async () => {
    const held = gate();
    const { runner, processes } = await world({
      script: {
        async newSession() {
          await held.opened;
          throw RequestError.internalError({ details: "no room for a session" });
        },
      },
    });
    const live = await runner.start(START);
    await until(() => processes[0]?.newSession !== undefined, "the session is opening");

    const picked = runner.setOption(live, PICK);
    held.open();

    await expect(picked).rejects.toMatchObject({
      code: "chat-not-running",
      message: "chat 1 of ALPHA-1 has no agent process: no room for a session",
    });
    expect(await logUntil(live, "failed")).toEqual([USER, { kind: "failed", reason: "no room for a session" }]);
  });

  for (const what of ["a waiting pick", "a default"] as const) {
    it(`ends the apply step when the connection closes during ${what}, and fails the chat`, async () => {
      const held = gate();
      const { script, seen } = recording({
        async newSession(_params, fake) {
          await held.opened;
          return { sessionId: SESSION, configOptions: fake.configOptions };
        },
        setConfigOption: () => forever(),
      });
      const { runner, root, processes } = await world({ script });
      if (what === "a default") await plantDefaults(root, { claude: { model: "large" } });
      const live = await runner.start(START);
      await until(() => processes[0]?.newSession !== undefined, "the session is opening");

      const picked = runner.setOption(live, { ...PICK, value: "auto" });
      held.open();
      await until(() => seen.length === 1, "the agent got a set");
      processes[0]?.exit({ code: 0, signal: null });

      await expect(picked).rejects.toMatchObject({ code: "chat-not-running" });
      expect((await logUntil(live, "failed")).at(-1)).toEqual({ kind: "failed", reason: "The agent process ended with exit code 0" });
      expect(seen).toEqual([what === "a default" ? "model=large" : "mode=auto"]);
    });
  }

  it("answers a waiting pick with chat-not-running when the log of the chat is gone", async () => {
    const held = gate();
    const { runner, root, processes, errors } = await world({
      script: {
        configOptions: OPTIONS,
        async newSession(_params, fake) {
          await held.opened;
          return { sessionId: SESSION, configOptions: fake.configOptions };
        },
      },
    });
    await plantDefaults(root, { claude: { model: "large" } });
    const live = await runner.start(START);
    await until(() => processes[0]?.newSession !== undefined, "the session is opening");
    vi.spyOn(live, "append").mockRejectedValue(new TaskStoreError("chat-not-found", "this chat is no longer here"));

    const picked = runner.setOption(live, PICK);
    held.open();

    await expect(picked).rejects.toMatchObject({ code: "chat-not-running" });
    await until(() => runner.running(live) === undefined, "the chat stopped running");
    expect(processes[0]?.configSets).toEqual([]);
    expect(processes[0]?.prompts).toEqual([]);
    expect(errors).toEqual([]);
  });

  for (const when of ["after", "during"] as const) {
    it(`sets no session when the log of the chat goes ${when} the last set`, async () => {
      const started: { live?: LiveChat } = {};
      const { runner, root, processes } = await world({
        script: {
          configOptions: OPTIONS,
          async setConfigOption(params, fake) {
            const live = started.live!;
            vi.spyOn(live, "append").mockRejectedValue(new TaskStoreError("chat-not-found", "this chat is no longer here"));
            if (when === "during") {
              // The halt ends the process, which then still answers until its slow end.
              await fake.update({ sessionUpdate: "current_mode_update", currentModeId: "auto" });
              await until(() => runner.running(live) === undefined, "the run halted");
            }
            return actAsAdapter(params, fake);
          },
        },
        started: slowEnd(300),
      });
      await plantDefaults(root, { claude: { model: "large", mode: "default" } });
      const live = await runner.start(START);
      started.live = live;

      await until(() => runner.running(live) === undefined, "the chat stopped running");
      expect(processes[0]?.configSets).toHaveLength(1);
      expect(processes[0]?.prompts).toEqual([]);
    });
  }

  it("is not sent, and is refused with chat-not-running, when the log of the chat goes during an earlier set", async () => {
    const held = gate();
    const started: { live?: LiveChat } = {};
    const { script, seen } = recording({
      async newSession(_params, fake) {
        await held.opened;
        return { sessionId: SESSION, configOptions: fake.configOptions };
      },
      async setConfigOption(params, fake) {
        const live = started.live!;
        vi.spyOn(live, "append").mockRejectedValue(new TaskStoreError("chat-not-found", "this chat is no longer here"));
        // The halt ends the process, which then still answers until its slow end.
        await fake.update({ sessionUpdate: "current_mode_update", currentModeId: "acceptEdits" });
        await until(() => runner.running(live) === undefined, "the run halted");
        return actAsAdapter(params, fake);
      },
    });
    const { runner, root, processes } = await world({ script, started: slowEnd(300) });
    await plantDefaults(root, { claude: { model: "large" } });
    const live = await runner.start(START);
    started.live = live;
    await until(() => processes[0]?.newSession !== undefined, "the session is opening");

    const picked = runner.setOption(live, { ...PICK, value: "auto" });
    held.open();

    await expect(picked).rejects.toMatchObject({ code: "chat-not-running" });
    await processes[0]?.ended;
    expect(seen).toEqual(["model=large"]);
    expect(live.chat.options).toBeUndefined();
  });

  it("refuses a pick that comes during the apply step with chat-not-running when the connection closes", async () => {
    const held = gate();
    const { script, seen } = recording({
      async setConfigOption(params, fake) {
        if (params.configId === "mode") return forever();
        await held.opened;
        return actAsAdapter(params, fake);
      },
    });
    const { runner, root, processes } = await world({ script });
    await plantDefaults(root, { claude: { model: "large", mode: "default" } });
    const live = await runner.start(START);
    await until(() => seen.includes("model=large"), "the default is on its way");

    const picked = runner.setOption(live, { ...PICK, value: "auto" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    held.open();
    await until(() => seen.includes("mode=auto"), "the agent got the pick");
    processes[0]?.exit({ code: 0, signal: null });

    await expect(picked).rejects.toMatchObject({ code: "chat-not-running" });
    await logUntil(live, "failed");
  });
});

describe("the options of a resumed session", () => {
  it("are the picks of the chat, not the defaults of the agent", async () => {
    const { runner, live, root, processes } = await stopped();
    await runner.setOption(live, { ...PICK, value: "auto" });
    await runner.stop(live);
    await plantDefaults(root, { claude: { mode: "acceptEdits", model: "large" } });

    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");

    expect(processes[2]?.resumes).toHaveLength(1);
    expect(processes[2]?.configSets.map((set) => `${set.configId}=${String(set.value)}`)).toEqual(["mode=auto"]);
    expect(processes[2]?.prompts.map(promptText)).toEqual([NEXT.text]);
  });

  it("skips a pick of the chat that the agent refuses, with a fault line", async () => {
    const { runner, live, errors, processes } = await stopped({ script: { configOptions: OPTIONS, setConfigOption: refusing("mode") } });
    await live.setOptions({ mode: "auto" });

    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");

    expect(errors).toEqual(['tasma-daemon: chat 1 of ALPHA-1: the agent refused "auto" for "mode": auto needs another model\n']);
    expect(processes[1]?.prompts.map(promptText)).toEqual([NEXT.text]);
  });

  it("of a lost session that never answered are the defaults of the agent, then the picks of the chat", async () => {
    let resumes = 0;
    const { script, seen } = recording({
      async resume() {
        resumes += 1;
        throw RequestError.resourceNotFound(SESSION);
      },
    });
    const { runner, root, chats, folder } = await world({ script });
    const live = await chats.create("ALPHA", "ALPHA-1", { step: START.step, agent: "claude", folder }, USER_MESSAGE);
    await live.setSession(SESSION);
    await live.setOptions({ mode: "auto" });
    await plantDefaults(root, { claude: { mode: "acceptEdits", model: "large" } });

    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");

    expect(resumes).toBe(1);
    expect(seen).toEqual(["model=large", "mode=auto", `prompt ${START.text}\n\n${NEXT.text}`]);
  });

  it("are the values of the last option list of the log, and no file changes", async () => {
    const { script, seen } = recording();
    const { runner, root } = await world({ script });
    await plantDefaults(root, { claude: { mode: "default", model: "large" } });
    const live = await runner.start(START);
    await logUntil(live, "turn-end");
    await runner.stop(live);
    await plantDefaults(root, { claude: { mode: "acceptEdits", model: "small" } });
    const before = await readFile(defaultsFile(root), "utf8");

    await runner.message(live, NEXT);
    const log = await logUntil(live, "turn-end");

    expect(seen).toEqual(["model=large", `prompt ${START.text}`, "model=large", `prompt ${NEXT.text}`]);
    expect(log.at(-2)).toEqual(optionsUpdate([modeOption(), modelOption("large")]));
    expect(live.chat.options).toBeUndefined();
    await expect(readFile(defaultsFile(root), "utf8")).resolves.toBe(before);
  });

  it("are the values of the log before the resume, not a list that the agent sends during the resume", async () => {
    const { script, seen } = recording({
      async resume(_params, fake) {
        await fake.update({ sessionUpdate: "config_option_update", configOptions: fake.configOptions });
        return { configOptions: fake.configOptions };
      },
    });
    const { runner, root } = await world({ script });
    await plantDefaults(root, { claude: { mode: "default", model: "large" } });
    const live = await runner.start(START);
    await logUntil(live, "turn-end");
    await runner.stop(live);

    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");

    expect(seen).toEqual(["model=large", `prompt ${START.text}`, "model=large", `prompt ${NEXT.text}`]);
  });

  it("take a pick of the chat over the logged value of the same option", async () => {
    const { script, seen } = recording();
    const { runner, root } = await world({ script });
    await plantDefaults(root, { claude: { mode: "acceptEdits" } });
    const live = await runner.start(START);
    await logUntil(live, "turn-end");
    await runner.stop(live);
    await live.setOptions({ mode: "auto" });

    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");

    expect(seen).toEqual(["mode=acceptEdits", `prompt ${START.text}`, "mode=auto", `prompt ${NEXT.text}`]);
  });

  it("send nothing for a logged value that is the current value", async () => {
    const { script, seen } = recording({
      async resume(_params, fake) {
        fake.configOptions = [modeOption(), modelOption("large")];
        return { configOptions: fake.configOptions };
      },
    });
    const { runner, root } = await world({ script });
    await plantDefaults(root, { claude: { mode: "default", model: "large" } });
    const live = await runner.start(START);
    await logUntil(live, "turn-end");
    await runner.stop(live);

    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");

    expect(seen).toEqual(["model=large", `prompt ${START.text}`, `prompt ${NEXT.text}`]);
  });

  it("send nothing for a logged value that the agent does not offer, or that is hidden", async () => {
    const { runner, live, errors, processes } = await resumable(
      { script: { configOptions: OPTIONS } },
      [modeOption("plan"), modelOption("huge")],
    );

    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");

    expect(processes[0]?.resumes).toHaveLength(1);
    expect(processes[0]?.configSets).toEqual([]);
    expect(errors).toEqual([]);
  });

  it.each([
    ["that the agent does not offer", "fast"],
    ["that is hidden", "plan"],
  ])("take Manual for a logged mode %s, when the session opens in auto", async (_case, logged) => {
    const { script, seen } = recording({ configOptions: [modeOption("auto"), modelOption()] });
    const { runner, live } = await resumable({ script }, [modeOption(logged), modelOption()]);

    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");

    expect(seen).toEqual(["mode=default", `prompt ${NEXT.text}`]);
  });

  it("set the logged effort after the logged model, when only the logged model offers that effort", async () => {
    const { script, seen } = recording({
      configOptions: [modeOption(), modelOption(), effortOf("small", "low")],
      async setConfigOption(params, fake) {
        if (params.configId !== "model") return actAsAdapter(params, fake);
        const model = String(params.value);
        fake.configOptions = [modeOption(), modelOption(model), effortOf(model, "high")];
        return { configOptions: fake.configOptions };
      },
    });
    const { runner, live } = await resumable({ script }, [modeOption(), modelOption("large"), effortOf("large", "max")]);

    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");

    expect(seen).toEqual(["model=large", "effort=max", `prompt ${NEXT.text}`]);
  });

  it("set the logged effort when the model of the chat does not offer the effort that the chat picked", async () => {
    const { script, seen } = recording({
      configOptions: [modeOption(), modelOption("large"), effortOf("large", "high")],
      async setConfigOption(params, fake) {
        if (params.configId !== "model") return actAsAdapter(params, fake);
        const model = String(params.value);
        fake.configOptions = [modeOption(), modelOption(model), effortOf(model, "high")];
        return { configOptions: fake.configOptions };
      },
    });
    const { runner, live } = await resumable({ script }, [modeOption(), modelOption("small"), effortOf("small", "low")]);
    await live.setOptions({ model: "small", effort: "max" });

    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");

    expect(seen).toEqual(["model=small", "effort=low", `prompt ${NEXT.text}`]);
    expect(live.chat.options).toEqual({ model: "small", effort: "max" });
  });

  it("set the logged value when the agent refuses the pick of the chat, with a fault line", async () => {
    const { script, seen } = recording({ setConfigOption: refusing("mode", "auto") });
    const { runner, live, errors } = await resumable({ script }, [modeOption("acceptEdits"), modelOption()]);
    await live.setOptions({ mode: "auto" });

    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");

    expect(seen).toEqual(["mode=auto", "mode=acceptEdits", `prompt ${NEXT.text}`]);
    expect(errors).toEqual(['tasma-daemon: chat 1 of ALPHA-1: the agent refused "auto" for "mode": auto needs another model\n']);
  });

  it("send a refused value once when the pick of the chat and the logged value are the same", async () => {
    const { script, seen } = recording({ setConfigOption: refusing("mode", "auto") });
    const { runner, live, errors } = await resumable({ script }, [modeOption("auto"), modelOption()]);
    await live.setOptions({ mode: "auto" });

    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");

    expect(seen).toEqual(["mode=auto", `prompt ${NEXT.text}`]);
    expect(errors).toHaveLength(1);
  });

  it("set the logged value of an option whose waiting pick the agent does not offer", async () => {
    const { script, seen } = recording();
    const { runner, live } = await resumable({ script }, [modeOption(), modelOption("large")]);

    const picked = runner.setOption(live, { configId: "model", value: "huge", client: "web" });

    await expect(picked).rejects.toMatchObject({ code: "option-refused" });
    expect(seen).toEqual(["model=large"]);
    expect(live.chat.options).toBeUndefined();
  });

  it("set the logged value of an option whose waiting pick the agent refuses", async () => {
    const { script, seen } = recording({ setConfigOption: refusing("mode", "auto") });
    const { runner, live } = await resumable({ script }, [modeOption("acceptEdits"), modelOption()]);

    const picked = runner.setOption(live, { ...PICK, value: "auto" });

    await expect(picked).rejects.toMatchObject({ code: "option-refused" });
    expect(seen).toEqual(["mode=auto", "mode=acceptEdits"]);
    expect(live.chat.options).toBeUndefined();
  });

  it("send no other value of an option whose waiting pick the session takes", async () => {
    const { script, seen } = recording();
    const { runner, live } = await resumable({ script }, [modeOption("acceptEdits"), modelOption()]);
    await live.setOptions({ mode: "bypassPermissions" });

    await expect(runner.setOption(live, { ...PICK, value: "default" })).resolves.toEqual([]);

    expect(seen).toEqual(["mode=default"]);
  });

  it("of a lost session that never answered take the default when the agent does not offer the pick of the chat", async () => {
    const { script, seen } = recording({
      async resume() {
        throw RequestError.resourceNotFound(SESSION);
      },
    });
    const { runner, root, chats, folder } = await world({ script });
    const live = await chats.create("ALPHA", "ALPHA-1", { step: START.step, agent: "claude", folder }, USER_MESSAGE);
    await live.setSession(SESSION);
    await live.setOptions({ model: "huge" });
    await plantDefaults(root, { claude: { mode: "default", model: "large" } });

    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");

    expect(seen).toEqual(["model=large", `prompt ${START.text}\n\n${NEXT.text}`]);
  });

  it("of a lost session that never answered are not the logged values", async () => {
    const { script, seen } = recording({
      async resume() {
        throw RequestError.resourceNotFound(SESSION);
      },
    });
    const { runner, root, chats, folder } = await world({ script });
    const live = await chats.create("ALPHA", "ALPHA-1", { step: START.step, agent: "claude", folder }, USER_MESSAGE);
    await live.setSession(SESSION);
    await live.append(optionsUpdate([modeOption("bypassPermissions"), modelOption("large")]));
    await plantDefaults(root, { claude: { mode: "acceptEdits" } });

    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");

    expect(seen).toEqual(["mode=acceptEdits", `prompt ${START.text}\n\n${NEXT.text}`]);
  });
});

describe("a pick on a chat with no agent process", () => {
  it("starts the agent on the session with no prompt and no message, applies and saves the pick, and waits", async () => {
    const { runner, live, log, root, processes } = await stopped();

    await expect(runner.setOption(live, PICK)).resolves.toEqual([]);

    expect(processes[1]?.resumes).toEqual([
      { sessionId: SESSION, cwd: processes[0]?.folder, mcpServers: [], ...foldersOf(root) },
    ]);
    expect(processes[1]?.prompts).toEqual([]);
    expect(await logOf(live)).toEqual([
      ...log,
      optionsUpdate(OPTIONS),
      modeUpdate("acceptEdits"),
      optionsUpdate([modeOption("acceptEdits"), modelOption()]),
    ]);
    expect(live.chat).toMatchObject({ state: "needs-you", options: { mode: "acceptEdits" } });
    expect(await storedDefaults(root)).toEqual({ claude: { mode: "acceptEdits" } });
    expect(runner.running(live)?.session).toBeDefined();

    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");
    expect(processes[1]?.prompts.map(promptText)).toEqual([NEXT.text]);
    expect(processes).toHaveLength(2);
  });

  it("takes two messages while it starts the agent, and sends both with one prompt after the pick", async () => {
    const { runner, live, log, resume, seen, picked } = await pickInResume();

    await runner.message(live, NEXT);
    await runner.message(live, LATER);
    expect(await logOf(live)).toEqual([...log, NEXT_USER, LATER_USER]);
    resume.open();

    await expect(picked).resolves.toEqual([]);
    expect((await logUntil(live, "turn-end")).slice(log.length)).toEqual([
      NEXT_USER,
      LATER_USER,
      optionsUpdate(OPTIONS),
      modeUpdate("acceptEdits"),
      optionsUpdate([modeOption("acceptEdits"), modelOption()]),
      TURN_END,
    ]);
    expect(seen).toEqual([`prompt ${START.text}`, "mode=acceptEdits", `prompt ${NEXT.text}\n\n${LATER.text}`]);
  });

  it("sends a message that comes while the start waits for a pick before the first message with the first prompt, once", async () => {
    const auto = holdingAuto();
    const { runner, live, log, resume, seen } = await pickInResume({
      script: { setConfigOption: auto.setConfigOption },
    });
    const second = runner.setOption(live, { ...PICK, value: "auto" });
    await runner.message(live, NEXT);
    resume.open();
    await until(() => seen.includes("mode=auto"), "the agent got the second pick");

    await runner.message(live, LATER);
    auto.open();

    await expect(second).resolves.toEqual([]);
    const users = (await logUntil(live, "turn-end")).slice(log.length).filter((event) => event.kind === "user");
    expect(users).toEqual([NEXT_USER, LATER_USER]);
    expect(seen).toEqual([`prompt ${START.text}`, "mode=acceptEdits", "mode=auto", `prompt ${NEXT.text}\n\n${LATER.text}`]);
  });

  it("sends the prompt of a message after a pick that came before the message", async () => {
    const { runner, live, resume, seen, picked } = await pickInResume();
    const second = runner.setOption(live, { ...PICK, value: "auto" });

    await runner.message(live, NEXT);
    resume.open();

    await expect(picked).resolves.toEqual([]);
    await expect(second).resolves.toEqual([]);
    await logUntil(live, "turn-end");
    expect(seen).toEqual([`prompt ${START.text}`, "mode=acceptEdits", "mode=auto", `prompt ${NEXT.text}`]);
  });

  it("sends no prompt and ends the turn as cancelled at a Stop while the message waits for a pick before it", async () => {
    const auto = holdingAuto();
    const { runner, live, resume, seen } = await pickInResume({ script: { setConfigOption: auto.setConfigOption } });
    const second = runner.setOption(live, { ...PICK, value: "auto" });
    await runner.message(live, NEXT);
    resume.open();
    await until(() => seen.includes("mode=auto"), "the agent got the second pick");

    await runner.cancel(live, { client: "web" });
    auto.open();

    await expect(second).resolves.toEqual([]);
    expect((await logUntil(live, "turn-end")).at(-1)).toEqual({ kind: "turn-end", stopReason: "cancelled" });
    expect(seen).toEqual([`prompt ${START.text}`, "mode=acceptEdits", "mode=auto"]);
  });

  it("writes the user event of a message after the interrupt of the start, and sends the texts of the chat with it", async () => {
    const { script, seen } = recording();
    const { runner, chats, folder } = await world({ script });
    const live = await chats.create("ALPHA", "ALPHA-1", { step: START.step, agent: "claude", folder }, USER_MESSAGE);
    await live.setSession(SESSION);

    const picked = runner.setOption(live, PICK);
    await runner.message(live, NEXT);

    expect(await logOf(live)).toEqual([USER, { kind: "interrupted" }, NEXT_USER]);
    await expect(picked).resolves.toEqual([]);
    await logUntil(live, "turn-end");
    expect(seen).toEqual(["mode=acceptEdits", `prompt ${START.text}\n\n${NEXT.text}`]);
  });

  it("writes the user event of a message that comes during the resumed event after it, and sends one prompt", async () => {
    const { runner, live, log, resumed, seen, picked } = await pickInResumedWrite();

    const sent = runner.message(live, NEXT);
    resumed.open();
    await sent;

    await expect(picked).resolves.toEqual([]);
    expect((await logUntil(live, "turn-end")).slice(log.length)).toEqual([
      optionsUpdate(OPTIONS),
      modeUpdate("acceptEdits"),
      optionsUpdate([modeOption("acceptEdits"), modelOption()]),
      { kind: "resumed" },
      NEXT_USER,
      TURN_END,
    ]);
    expect(seen).toEqual([`prompt ${START.text}`, "mode=acceptEdits", `prompt ${NEXT.text}`]);
  });

  it("writes no resumed event for a message that comes during the apply step of a failed chat", async () => {
    const held = gate();
    const { script, seen } = recording({
      async setConfigOption(params, fake) {
        await held.opened;
        return actAsAdapter(params, fake);
      },
    });
    const { runner, live, log } = await failed({ script });
    const picked = runner.setOption(live, PICK);
    await until(() => seen.includes("mode=acceptEdits"), "the agent got the pick");

    await runner.message(live, NEXT);
    held.open();

    await expect(picked).resolves.toEqual([]);
    expect((await logUntil(live, "turn-end")).slice(log.length)).toEqual([
      optionsUpdate(OPTIONS),
      NEXT_USER,
      modeUpdate("acceptEdits"),
      optionsUpdate([modeOption("acceptEdits"), modelOption()]),
      TURN_END,
    ]);
    expect(live.chat.state).toBe("needs-you");
    expect(seen).toEqual([`prompt ${START.text}`, "mode=acceptEdits", `prompt ${NEXT.text}`]);
  });

  it("steers a turn that starts after a start with no message", async () => {
    const turns = heldTurns();
    const { runner, processes } = await world({ script: { ...turns.script, configOptions: OPTIONS } });
    const live = await runner.start(START);
    await until(() => processes[0]?.prompts.length === 1, "the agent got the first prompt");
    turns.finish();
    await logUntil(live, "turn-end");
    await runner.stop(live);
    await runner.setOption(live, PICK);
    await runner.message(live, NEXT);
    await until(() => processes[1]?.prompts.length === 1, "the agent got the prompt of the message");

    await runner.message(live, LATER);

    await until(() => processes[1]?.steers.length === 1, "the agent got the steer");
    expect(processes[1]?.steers.map((steer) => steer.prompt)).toEqual([[{ type: "text", text: LATER.text }]]);
    turns.finish();
    expect((await logUntil(live, "turn-end")).slice(-3)).toEqual([NEXT_USER, LATER_USER, TURN_END]);
    expect(processes[1]?.prompts.map(promptText)).toEqual([NEXT.text]);
  });

  it("sends one prompt with every text of the chat for a lost session that never answered", async () => {
    const { script, seen } = recording({ resume: () => Promise.reject(RequestError.resourceNotFound(SESSION)) });
    const { runner, chats, folder } = await world({ script });
    const live = await chats.create("ALPHA", "ALPHA-1", { step: START.step, agent: "claude", folder }, USER_MESSAGE);
    await live.setSession("session-0");

    const picked = runner.setOption(live, PICK);
    await runner.message(live, NEXT);

    await expect(picked).resolves.toEqual([]);
    await logUntil(live, "turn-end");
    expect(live.chat.session).toBe(SESSION);
    expect(seen).toEqual(["mode=acceptEdits", `prompt ${START.text}\n\n${NEXT.text}`]);
  });

  it("sends the texts that the last process did not get before the text of a message that joins the start", async () => {
    const { runner, live, processes } = await failedBeforeNext();

    const picked = runner.setOption(live, PICK);
    await runner.message(live, LATER);

    await expect(picked).resolves.toEqual([]);
    await logUntil(live, "turn-end");
    expect(processes[2]?.prompts.map(promptText)).toEqual([`${NEXT.text}\n\n${LATER.text}`]);
  });

  it("sends no prompt and ends the turn as cancelled at a Stop after a message joins the start", async () => {
    const { runner, live, log, processes, resume, picked } = await pickInResume();
    await runner.message(live, NEXT);

    await runner.cancel(live, { client: "web" });
    resume.open();

    await expect(picked).resolves.toEqual([]);
    expect((await logUntil(live, "turn-end")).slice(log.length).at(-1)).toEqual({ kind: "turn-end", stopReason: "cancelled" });
    expect(processes[1]?.prompts).toEqual([]);
    expect(processes[1]?.cancels).toEqual([]);
    await runner.message(live, LATER);
    await until(() => processes[1]?.prompts.length === 1, "the agent got the next prompt");
    expect(processes[1]?.prompts.map(promptText)).toEqual([LATER.text]);
  });

  it("sends the prompt of a message after a Stop during the resume, which comes before the message", async () => {
    const { runner, live, processes, resume, picked } = await pickInResume();

    await runner.cancel(live, { client: "web" });
    const sent = runner.message(live, NEXT);
    resume.open();
    await sent;

    await expect(picked).resolves.toEqual([]);
    expect((await logUntil(live, "turn-end")).at(-1)).toEqual(TURN_END);
    expect(processes[1]?.cancels).toEqual([]);
    expect(processes[1]?.prompts.map(promptText)).toEqual([NEXT.text]);
  });

  it("sends the prompt of a message after a Stop during the write of resumed, which comes before the message", async () => {
    const { runner, live, processes, resumed, picked } = await pickInResumedWrite();

    await runner.cancel(live, { client: "web" });
    const sent = runner.message(live, NEXT);
    resumed.open();
    await sent;

    await expect(picked).resolves.toEqual([]);
    expect((await logUntil(live, "turn-end")).at(-1)).toEqual(TURN_END);
    expect(processes[1]?.cancels).toEqual([]);
    expect(processes[1]?.prompts.map(promptText)).toEqual([NEXT.text]);
  });

  it("takes a message and fails the chat with the reason when the agent refuses the resume after the user event", async () => {
    const { runner, live, log } = await stopped({
      script: { configOptions: OPTIONS, resume: () => Promise.reject(RequestError.authRequired()) },
    });

    const picked = runner.setOption(live, PICK);
    await runner.message(live, NEXT);

    await expect(picked).rejects.toMatchObject({
      code: "chat-not-running",
      message: "chat 1 of ALPHA-1 has no agent process: Log in to the agent first",
    });
    expect((await logUntil(live, "failed")).slice(log.length)).toEqual([NEXT_USER, { kind: "failed", reason: "Log in to the agent first" }]);
  });

  it("handles a message again as a new message when the start ends before its user event", async () => {
    const { adapter } = fakeAdapter();
    const { runner, chats, folder } = await world({ adapter: { ...adapter, agent: "codex" } });
    const live = await chats.create("ALPHA", "ALPHA-1", { step: START.step, agent: "claude", folder }, USER_MESSAGE);
    const reason = "Tasma cannot run claude yet";

    const picked = runner.setOption(live, PICK);
    await runner.message(live, NEXT);

    await expect(picked).rejects.toMatchObject({ code: "chat-not-running", message: `chat 1 of ALPHA-1 has no agent process: ${reason}` });
    expect(await logUntil(live, "failed")).toEqual([
      USER,
      { kind: "interrupted" },
      { kind: "failed", reason },
      NEXT_USER,
      { kind: "failed", reason },
    ]);
  });

  it("keeps the files of a message that it handles again as a new message when the start ends before its user event", async () => {
    const { adapter } = fakeAdapter();
    const { runner, chats, folder } = await world({ adapter: { ...adapter, agent: "codex" } });
    const live = await chats.create("ALPHA", "ALPHA-1", { step: START.step, agent: "claude", folder }, USER_MESSAGE);
    const reason = "Tasma cannot run claude yet";

    const picked = runner.setOption(live, PICK);
    await runner.message(live, FILED);

    await expect(picked).rejects.toMatchObject({ code: "chat-not-running" });
    expect(await logUntil(live, "failed")).toEqual([
      USER,
      { kind: "interrupted" },
      { kind: "failed", reason },
      { kind: "user", ...FILED },
      { kind: "failed", reason },
    ]);
  });

  it("refuses a message that joins the start with chat-not-running when the daemon stop begins in its step", async () => {
    const { runner, live, log, processes, resume, picked } = await pickInResume();

    const sent = runner.message(live, NEXT);
    runner.stopStarts();

    await expect(sent).rejects.toMatchObject(STOPPING);
    await expect(picked).rejects.toMatchObject(STOPPING);
    resume.open();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(await logOf(live)).toEqual(log);
    expect(processes[1]?.prompts).toEqual([]);
  });

  it("sends no prompt of a message that joined the start when the daemon stop refuses a pick before the message", async () => {
    const { runner, live, log, resume, seen, picked } = await pickInResume();
    const second = runner.setOption(live, { ...PICK, value: "auto" });
    await runner.message(live, NEXT);

    runner.stopStarts();
    resume.open();

    await expect(picked).resolves.toEqual([]);
    await expect(second).rejects.toMatchObject(STOPPING);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(seen).toEqual([`prompt ${START.text}`, "mode=acceptEdits"]);
    await runner.close();
    expect((await logOf(live)).slice(log.length)).toEqual([
      NEXT_USER,
      optionsUpdate(OPTIONS),
      modeUpdate("acceptEdits"),
      optionsUpdate([modeOption("acceptEdits"), modelOption()]),
      { kind: "interrupted" },
    ]);
  });

  it("rejects a message with the fault of the write of its user event, halts the run, and sends no prompt", async () => {
    const { runner, live, processes, errors, resumed, picked } = await pickInResumedWrite();
    const spy = vi.spyOn(live, "append");
    const append = spy.getMockImplementation()!;
    spy.mockImplementation((event) => (event.kind === "user" ? Promise.reject(new Error("the disk is full")) : append(event)));

    await expect(runner.message(live, NEXT)).rejects.toThrow("the disk is full");
    resumed.open();

    await expect(picked).resolves.toEqual([]);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await logOf(live)).at(-1)).toEqual({ kind: "resumed" });
    expect(processes[1]?.prompts).toEqual([]);
    expect(runner.running(live)).toBeUndefined();
    expect(errors).toEqual(["tasma-daemon: chat 1 of ALPHA-1: the disk is full\n"]);
  });

  it("sends the prompt in the mode of the chat when the agent refuses the kept pick", async () => {
    const { script, seen } = recording({ setConfigOption: refusing("mode") });
    const { runner, live } = await stopped({ script });

    const picked = runner.setOption(live, { ...PICK, value: "auto" });
    await runner.message(live, NEXT);

    await expect(picked).rejects.toMatchObject({ code: "option-refused" });
    await logUntil(live, "turn-end");
    expect(seen).toEqual([`prompt ${START.text}`, "mode=auto", `prompt ${NEXT.text}`]);
  });

  it("sends the texts that the last process did not get with the next message", async () => {
    const { runner, live, processes } = await failedBeforeNext();

    await runner.setOption(live, PICK);
    await runner.message(live, LATER);
    await logUntil(live, "turn-end");

    expect(processes[2]?.prompts.map(promptText)).toEqual([`${NEXT.text}\n\n${LATER.text}`]);
  });

  for (const answer of ["takes", "refuses"] as const) {
    it(`takes a failed chat out of its stop when the agent ${answer} the pick`, async () => {
      const { runner, processes, feed } = await world({
        script: { configOptions: OPTIONS, setConfigOption: answer === "takes" ? actAsAdapter : refusing("mode") },
      });
      const live = await runner.start(START);
      await logUntil(live, "turn-end");
      processes[0]?.exit({ code: 137, signal: null });
      await logUntil(live, "failed");

      const picked = runner.setOption(live, PICK);

      if (answer === "takes") await expect(picked).resolves.toEqual([]);
      else await expect(picked).rejects.toMatchObject({ code: "option-refused" });
      expect((await logOf(live)).at(-1)).toEqual({ kind: "resumed" });
      expect(live.chat.state).toBe("needs-you");
      expect(feed.flatMap((event) => (event.kind === "chat" ? [event.state] : [])).slice(-2)).toEqual(["failed", "needs-you"]);
    });
  }

  it("opens a new session for a lost session that never answered, sends no prompt, and keeps its texts", async () => {
    const setup = await world({
      script: { configOptions: OPTIONS, resume: () => Promise.reject(RequestError.resourceNotFound(SESSION)) },
    });
    const live = await setup.chats.create("ALPHA", "ALPHA-1", { step: START.step, agent: "claude", folder: setup.folder }, USER_MESSAGE);
    await live.setSession("session-0");

    await setup.runner.setOption(live, PICK);

    expect(setup.processes[0]?.prompts).toEqual([]);
    expect(live.chat.session).toBe(SESSION);
    await setup.runner.message(live, NEXT);
    await logUntil(live, "turn-end");
    expect(setup.processes[0]?.prompts.map(promptText)).toEqual([`${START.text}\n\n${NEXT.text}`]);
  });

  it("refuses the pick with the reason, and fails the chat, when the agent cannot start", async () => {
    const { runner, live } = await stopped({
      script: { configOptions: OPTIONS, resume: () => Promise.reject(RequestError.resourceNotFound(SESSION)) },
    });

    await expect(runner.setOption(live, PICK)).rejects.toMatchObject({
      code: "chat-not-running",
      message: "chat 1 of ALPHA-1 has no agent process: The agent lost the chat",
    });
    expect((await logUntil(live, "failed")).at(-1)).toEqual({ kind: "failed", reason: "The agent lost the chat" });
  });

  for (const how of ["stopStarts", "close"] as const) {
    it(`refuses the pick with chat-not-running when ${how} overtakes the wait for the last process`, async () => {
      const { runner, live, log, processes } = await endingSlowly();

      const picked = runner.setOption(live, PICK);
      if (how === "stopStarts") runner.stopStarts();
      else await runner.close();

      await expect(picked).rejects.toMatchObject(STOPPING);
      expect(await logOf(live)).toEqual(log);
      expect(processes).toHaveLength(1);
    });

    it(`refuses a message that joins the start with chat-not-running when ${how} overtakes the wait for the last process`, async () => {
      const { runner, live, log, processes } = await endingSlowly();
      const picked = runner.setOption(live, PICK);
      const refused = expect(runner.message(live, NEXT)).rejects.toMatchObject(STOPPING);

      if (how === "stopStarts") runner.stopStarts();
      else await runner.close();

      await refused;
      await expect(picked).rejects.toMatchObject(STOPPING);
      expect(await logOf(live)).toEqual(log);
      expect(processes).toHaveLength(1);
    });
  }

  it("refuses the pick with chat-not-running when the daemon stop begins during the launch", async () => {
    const held = gate();
    let reads = 0;
    const { runner, live, processes } = await stopped({
      script: { configOptions: OPTIONS },
      async idleLimit() {
        reads += 1;
        if (reads > 1) await held.opened;
        return 60_000;
      },
    });

    const picked = runner.setOption(live, PICK);
    await until(() => reads === 2, "the relaunch reads its limit");
    runner.stopStarts();
    held.open();

    await expect(picked).rejects.toMatchObject(STOPPING);
    expect(processes).toHaveLength(1);
  });

  it("refuses the pick with chat-not-running when the log of the chat is gone", async () => {
    const { runner, live, processes } = await stopped();
    vi.spyOn(live, "interrupt").mockRejectedValue(new TaskStoreError("chat-not-found", "this chat is no longer here"));

    await expect(runner.setOption(live, PICK)).rejects.toMatchObject({ code: "chat-not-running" });
    expect(processes).toHaveLength(1);
  });

  it("refuses the pick with chat-not-running when the daemon closes while the session opens", async () => {
    const held = gate();
    const { runner, live } = await stopped({
      script: {
        configOptions: OPTIONS,
        async resume(_params, fake) {
          await held.opened;
          return { configOptions: fake.configOptions };
        },
      },
    });

    const picked = runner.setOption(live, PICK);
    await until(() => runner.running(live)?.process !== undefined, "the agent started");
    const closed = runner.close();
    held.open();

    await expect(picked).rejects.toMatchObject(STOPPING);
    await closed;
  });
});

describe("a pick and the end of a chat for a restart", () => {
  it("is refused while the end runs", async () => {
    const { runner, processes } = await world({ script: { configOptions: OPTIONS }, started: slowEnd(100) });
    const live = await runner.start(START);
    await logUntil(live, "turn-end");

    const end = runner.end(live, { client: "web" });

    await expect(runner.setOption(live, PICK)).rejects.toMatchObject({
      code: "turn-running",
      message: "chat 1 of ALPHA-1 is ending for a restart",
    });
    await end;
    expect(processes).toHaveLength(1);
  });

  it("refuses the kept pick of a relaunch with chat-not-running, writes nothing, and ends the process", async () => {
    const held = gate();
    const { runner, live, log, processes } = await stopped({
      script: {
        configOptions: OPTIONS,
        async resume(_params, fake) {
          await held.opened;
          return { configOptions: fake.configOptions };
        },
      },
      endGraceMs: 60_000,
    });
    const picked = runner.setOption(live, PICK);
    await until(() => processes[1]?.resumes.length === 1, "the relaunch resumes the session");

    await runner.end(live, { client: "web" });
    held.open();

    await expect(picked).rejects.toMatchObject({ code: "chat-not-running" });
    expect(await logOf(live)).toEqual(log);
    expect(processes[1]?.endCalls).toBeGreaterThan(0);
    expect(runner.running(live)).toBeUndefined();
  });

  it("interrupts the turn of a message that joined a relaunch, sends no prompt, and ends the process", async () => {
    const { runner, live, log, processes, resume, picked } = await pickInResume({ endGraceMs: 60_000 });
    await runner.message(live, NEXT);

    await runner.end(live, { client: "web" });
    resume.open();

    await expect(picked).rejects.toMatchObject({ code: "chat-not-running" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await logOf(live)).slice(log.length)).toEqual([NEXT_USER, { kind: "interrupted" }]);
    expect(processes[1]?.prompts).toEqual([]);
    expect(processes[1]?.cancels).toEqual([]);
    expect(processes[1]?.endCalls).toBeGreaterThan(0);
    expect(runner.running(live)).toBeUndefined();
  });

  it("interrupts the turn of a message that joined a relaunch while it waits for a pick before it, with no prompt", async () => {
    const auto = holdingAuto();
    const { runner, live, log, processes, resume, seen, picked } = await pickInResume({
      script: { setConfigOption: auto.setConfigOption },
      endGraceMs: 60_000,
    });
    const second = runner.setOption(live, { ...PICK, value: "auto" });
    await runner.message(live, NEXT);
    resume.open();
    await until(() => seen.includes("mode=auto"), "the agent got the second pick");

    await runner.end(live, { client: "web" });

    await expect(picked).resolves.toEqual([]);
    await expect(second).rejects.toMatchObject({ code: "chat-not-running" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect((await logOf(live)).slice(log.length).at(-1)).toEqual({ kind: "interrupted" });
    expect(seen).toEqual([`prompt ${START.text}`, "mode=acceptEdits", "mode=auto"]);
    expect(processes[1]?.cancels).toEqual([]);
    expect(processes[1]?.endCalls).toBeGreaterThan(0);
    expect(runner.running(live)).toBeUndefined();
  });

  it("interrupts the turn of a message that joined a relaunch during its resumed event, with no cancel and no prompt", async () => {
    const { runner, live, log, processes, resumed, picked } = await pickInResumedWrite({ endGraceMs: 60_000 });
    const sent = runner.message(live, NEXT);
    await until(() => resumed.asked("user"), "the message writes its user event");

    const end = runner.end(live, { client: "web" });
    resumed.open();
    await end;

    await sent;
    await expect(picked).resolves.toEqual([]);
    expect((await logOf(live)).slice(log.length)).toEqual([
      optionsUpdate(OPTIONS),
      modeUpdate("acceptEdits"),
      optionsUpdate([modeOption("acceptEdits"), modelOption()]),
      { kind: "resumed" },
      NEXT_USER,
      { kind: "interrupted" },
    ]);
    expect(processes[1]?.cancels).toEqual([]);
    expect(processes[1]?.prompts).toEqual([]);
    expect(processes[1]?.endCalls).toBeGreaterThan(0);
    expect(runner.running(live)).toBeUndefined();
  });

  it("refuses a message that joined a relaunch when the end comes during the wait for the last process", async () => {
    const { runner, live, log, processes } = await endingSlowly({ endGraceMs: 60_000 });
    const picked = runner.setOption(live, PICK);
    const refused = expect(runner.message(live, NEXT)).rejects.toMatchObject({
      code: "turn-running",
      message: "chat 1 of ALPHA-1 is ending for a restart",
    });

    await runner.end(live, { client: "web" });

    await refused;
    await expect(picked).rejects.toMatchObject({ code: "chat-not-running" });
    expect(await logOf(live)).toEqual(log);
    expect(processes).toHaveLength(1);
  });

  it("waits for a relaunch of a failed chat that writes its resumed event, and then ends the process", async () => {
    const { runner, processes } = await world({ script: { configOptions: OPTIONS }, endGraceMs: 60_000 });
    const live = await runner.start(START);
    await logUntil(live, "turn-end");
    processes[0]?.exit({ code: 137, signal: null });
    await logUntil(live, "failed");
    const held = gate();
    let resuming = false;
    const append = live.append.bind(live);
    vi.spyOn(live, "append").mockImplementation(async (event) => {
      if (event.kind === "resumed") {
        resuming = true;
        await held.opened;
      }
      return append(event);
    });
    const picked = runner.setOption(live, PICK);
    await until(() => resuming, "the relaunch writes resumed");

    const end = runner.end(live, { client: "web" });
    held.open();
    await end;

    await expect(picked).resolves.toEqual([]);
    expect(processes[1]?.cancels).toHaveLength(1);
    expect((await logOf(live)).at(-1)).toEqual({ kind: "resumed" });
    expect(processes[1]?.endCalls).toBeGreaterThan(0);
    expect(runner.running(live)).toBeUndefined();
  });
});

describe("the stored options of an agent", () => {
  function optionEvents(feed: World["feed"]) {
    return feed.filter((event) => event.kind === "agent-options");
  }

  async function storedOptions(root: string): Promise<unknown> {
    return JSON.parse(await readFile(optionsFile(root), "utf8"));
  }

  async function storedEfforts(root: string): Promise<unknown> {
    return (await storedOptions(root) as { claude: { efforts: unknown } }).claude.efforts;
  }

  it("are the list of a new session as it opened, before the defaults apply, and their write publishes agent-options", async () => {
    const { script, seen } = recording();
    const { runner, root, feed, errors } = await world({ script });
    await plantDefaults(root, { claude: { model: "large" } });

    const live = await runner.start(START);
    await logUntil(live, "turn-end");
    await runner.close();

    expect(seen).toEqual(["model=large", "mode=auto", `prompt ${START.text}`]);
    expect(await storedOptions(root)).toEqual({
      claude: { options: OPTIONS, updated: expect.any(String) as string, efforts: { small: null, large: null } },
    });
    // The list, the model of the list, and the model of the default.
    expect(optionEvents(feed)).toEqual(Array(3).fill({ kind: "agent-options", agent: "claude" }));
    expect(errors).toEqual([]);
  });

  it("teach the effort of the model at the open of a new session", async () => {
    const { runner, root } = await world({ script: { configOptions: [modeOption(), modelOption(), EFFORT] } });
    await plantDefaults(root, SAVED_MANUAL);

    const live = await runner.start(START);
    await logUntil(live, "turn-end");
    await runner.close();

    expect(await storedEfforts(root)).toEqual({ small: EFFORT });
  });

  it("teach the effort of the model at the open of a resumed session", async () => {
    const resumed = [modeOption(), modelOption("large"), { ...EFFORT, currentValue: "high" }];
    const { runner, root, live } = await stopped({
      script: { configOptions: OPTIONS, resume: async () => ({ configOptions: resumed }) },
    });

    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");
    await runner.close();

    expect(await storedEfforts(root)).toEqual({ small: null, large: resumed[2] });
  });

  it("teach the effort of the model after the answer of a set", async () => {
    const { runner, root, live } = await stopped({ script: { configOptions: [modeOption(), modelOption(), EFFORT] } });

    await runner.setOption(live, { configId: "model", value: "large", client: "web" });
    await runner.close();

    expect(await storedEfforts(root)).toEqual({ small: EFFORT, large: EFFORT });
  });

  it("teach the effort of the model after an update of the agent, and close() waits for the write", async () => {
    const held = gate();
    const learned: unknown[] = [];
    const sent = [modeOption(), modelOption("large"), EFFORT];
    const { runner } = await world({
      script: {
        configOptions: OPTIONS,
        async prompt(_params, agent) {
          await agent.update({ sessionUpdate: "config_option_update", configOptions: sent });
          return { stopReason: "end_turn" };
        },
      },
      agentOptions: {
        path: "/srv/tree/agent-options.json",
        read: async () => ({ lists: {}, diagnostics: [] }),
        save: async () => undefined,
        async saveEffort(...args) {
          if (args[1] === "large") await held.opened;
          learned.push(args);
          return true;
        },
      },
    });
    const live = await runner.start(START);
    await logUntil(live, "turn-end");

    const closed = runner.close().then(() => learned.push("closed"));
    setTimeout(held.open, 50);
    await closed;

    expect(learned).toEqual([["claude", "small", null], ["claude", "large", EFFORT], "closed"]);
  });

  it("are an empty list for a new session with no options", async () => {
    const { runner, root, feed } = await world();

    const live = await runner.start(START);
    await logUntil(live, "turn-end");
    await until(() => optionEvents(feed).length === 1, "the options are stored");

    expect(await storedOptions(root)).toEqual({ claude: { options: [], updated: expect.any(String) as string } });
  });

  it("are not written by a resumed session, nor is the effort that this daemon wrote for its model", async () => {
    const { runner, root, feed, processes } = await world({ script: { configOptions: OPTIONS } });
    const live = await runner.start(START);
    await logUntil(live, "turn-end");
    await until(() => optionEvents(feed).length === 2, "the options and the effort of the model are stored");
    const before = await readFile(optionsFile(root), "utf8");
    await runner.stop(live);

    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");
    await runner.close();

    expect(processes[1]?.resumes).toHaveLength(1);
    expect(optionEvents(feed)).toHaveLength(2);
    await expect(readFile(optionsFile(root), "utf8")).resolves.toBe(before);
  });

  it("give one fault line when their write fails, publish nothing, and the chat runs on", async () => {
    const { runner, root, feed, errors } = await world({ script: { configOptions: OPTIONS } });
    await plantDefaults(root, SAVED_MANUAL);
    await mkdir(join(optionsFile(root), "inside"), { recursive: true });

    const live = await runner.start(START);
    await logUntil(live, "turn-end");
    await until(() => errors.length > 0, "the write failed");
    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");

    expect(errors).toHaveLength(1);
    expect(errors[0]).toMatch(new RegExp(`^tasma-daemon: ${optionsFile(root)}: the options of claude are not saved: `));
    expect(optionEvents(feed)).toEqual([]);
  });

  it("are written after the chat goes on, and close() waits for the write", async () => {
    const held = gate();
    const order: string[] = [];
    const { runner } = await world({
      script: { configOptions: OPTIONS },
      agentOptions: {
        path: "/srv/tree/agent-options.json",
        read: async () => ({ lists: {}, diagnostics: [] }),
        async save() {
          await held.opened;
          order.push("written");
        },
        saveEffort: async () => true,
      },
    });
    const live = await runner.start(START);
    await logUntil(live, "turn-end");

    const closed = runner.close().then(() => order.push("closed"));
    setTimeout(held.open, 50);
    await closed;

    expect(order).toEqual(["written", "closed"]);
  });

  it("are refreshed by refreshOptions: the agent opens a session in the work parent of the runner, and the list is written", async () => {
    const { runner, root, feed, processes, workParent, errors } = await world({ script: { configOptions: OPTIONS } });

    runner.refreshOptions("claude", undefined);
    await until(() => optionEvents(feed).length === 2, "the options and the effort of the model are stored");

    const folder = join(await realpath(workParent), "tasma-options-claude");
    expect(processes[0]?.newSession).toEqual({ cwd: folder, mcpServers: [], _meta: OPTIONS_META });
    expect(await storedOptions(root)).toEqual({
      claude: { options: OPTIONS, updated: expect.any(String) as string, efforts: { small: null } },
    });
    await until(() => !existsSync(folder), "the work folder is removed");
    expect(errors).toEqual([]);
  });

  it("are not refreshed after close(), which ends a refresh that runs and resolves after its folder is removed", async () => {
    const { runner, processes, workParent, errors } = await world({ script: { newSession: () => forever() } });
    runner.refreshOptions("claude", undefined);
    await until(() => processes[0]?.newSession !== undefined, "the agent opens a session");

    await runner.close();

    expect(processes[0]?.endCalls).toBeGreaterThan(0);
    expect(existsSync(join(await realpath(workParent), "tasma-options-claude"))).toBe(false);
    expect(errors).toEqual([]);

    runner.refreshOptions("claude", undefined);
    await runner.close();

    expect(processes).toHaveLength(1);
  });

  it("are announced again by a saved pick, and not by a pick that is never a default", async () => {
    const { runner, root, feed } = await world({ script: { configOptions: OPTIONS } });
    await plantDefaults(root, SAVED_MANUAL);
    const live = await runner.start(START);
    await logUntil(live, "turn-end");
    await until(() => optionEvents(feed).length === 2, "the options and the effort of the model are stored");

    await runner.setOption(live, { ...PICK, value: "bypassPermissions" });

    expect(optionEvents(feed)).toHaveLength(2);

    await runner.setOption(live, PICK);

    expect(optionEvents(feed)).toHaveLength(3);
  });
});

describe("a pick on a chat of codex", () => {
  async function codexChat() {
    const setup = await world({
      adapter: { ...fakeAdapter().adapter, agent: "codex" },
      script: { configOptions: [codexModeOption(), collaborationModeOption(), modelOption()] },
    });
    await plantDefaults(setup.root, {});
    const live = await setup.runner.start({ ...START, agent: "codex" });
    await logUntil(live, "turn-end");
    return { ...setup, live };
  }

  it("refuses the collaboration mode plan before it asks the agent, and writes nothing", async () => {
    const { runner, live, root, processes } = await codexChat();

    await expect(runner.setOption(live, { configId: "collaboration_mode", value: "plan", client: "web" })).rejects.toMatchObject({
      code: "option-refused",
      message: 'the agent of chat 1 of ALPHA-1 offers no value "plan" for "collaboration_mode"',
    });

    expect(processes[0]?.configSets).toEqual([]);
    expect(live.chat.options).toBeUndefined();
    expect(await storedDefaults(root)).toEqual({});
  });

  it("applies full access to the chat alone, and saves another mode as the default of codex", async () => {
    const { runner, live, root, processes } = await codexChat();

    await expect(runner.setOption(live, { configId: "mode", value: "agent-full-access", client: "web" })).resolves.toEqual([]);

    expect(processes[0]?.configSets).toEqual([{ sessionId: SESSION, configId: "mode", value: "agent-full-access" }]);
    expect(live.chat.options).toEqual({ mode: "agent-full-access" });
    expect(await storedDefaults(root)).toEqual({});

    await runner.setOption(live, { configId: "mode", value: "read-only", client: "web" });

    expect(await storedDefaults(root)).toEqual({ codex: { mode: "read-only" } });
  });
});
