import { describe, expect, it } from "vitest";
import type { SessionConfigOption } from "@agentclientprotocol/sdk";
import { TaskStoreError } from "@tasma/engine";
import type { AgentCommandsStore, AgentDefaultsRead, AgentDefaultsStore, AgentOptionsStore } from "@tasma/engine";
import type { FeedEvent } from "@tasma/protocol";
import { foldOptions, optionValues } from "../../src/chats/option-list.js";
import type { LiveChat } from "../../src/chats/registry.js";
import {
  applyPlan,
  isHidden,
  offering,
  optionFiles,
  resumedValues,
  startDefaults,
  startOptions,
  valueToSend,
  wanted,
} from "../../src/chats/options.js";
import { codexModeOption, collaborationModeOption, modelOption, modeOption } from "../agents/fake-agent.js";

const OPTIONS = [modeOption(), modelOption()];

const CODEX_OPTIONS = [codexModeOption(), collaborationModeOption(), modelOption()];

const DEFAULTS_PATH = "/home/alice/.tasma/agent-defaults.json";

const OPTIONS_PATH = "/home/alice/.tasma/agent-options.json";

type EffortWrite = { agent: string; model: string; option: Record<string, unknown> | null };

/**
 * A store of the options that keeps each saved list in `kept`, or rejects each
 * save with `failure`, and keeps each effort write in `learned`, which
 * `saveEffort` answers.
 */
function optionsStore(failure?: Error, saveEffort: (write: EffortWrite) => Promise<boolean> = async () => true) {
  const kept: { agent: string; options: readonly Record<string, unknown>[] }[] = [];
  const learned: EffortWrite[] = [];
  const store: AgentOptionsStore = {
    path: OPTIONS_PATH,
    read: async () => ({ lists: {}, diagnostics: [] }),
    save: async (agent, options) => {
      if (failure !== undefined) throw failure;
      kept.push({ agent, options });
    },
    saveEffort: (agent, model, option) => {
      learned.push({ agent, model, option });
      return saveEffort({ agent, model, option });
    },
  };
  return { store, kept, learned };
}

/** The effort option as Claude sends it. */
function effortOption(current = "high"): SessionConfigOption {
  return {
    id: "effort",
    name: "Effort",
    category: "thought_level",
    type: "select",
    currentValue: current,
    options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }],
  };
}

const COMMANDS = [{ name: "review", description: "Review the changes" }];

/** A store of the command lists whose save gives `save`, and the path of each project. */
function commandsStore(save: AgentCommandsStore["save"] = async () => true): AgentCommandsStore {
  return {
    read: async () => ({ lists: {}, diagnostics: [] }),
    save,
    path: (tag) => `/home/alice/.tasma/projects/${tag}/chats/agent-commands.json`,
  };
}

/**
 * The files over a defaults file whose read gives `read`, the lines that they
 * write on stderr, the events that they publish and the lists that they keep.
 */
function filesOver(
  read: AgentDefaultsRead,
  stores: {
    defaults?: Partial<AgentDefaultsStore>;
    agentOptions?: AgentOptionsStore;
    agentCommands?: AgentCommandsStore;
  } = {},
) {
  const lines: string[] = [];
  const published: FeedEvent[] = [];
  const { store, kept, learned } = optionsStore();
  const files = optionFiles({
    defaults: { path: DEFAULTS_PATH, read: async () => read, save: async () => undefined, ...stores.defaults },
    agentOptions: stores.agentOptions ?? store,
    agentCommands: stores.agentCommands ?? commandsStore(),
    stderr: { write: (line: string) => lines.push(line) },
    publish: (event) => published.push(event),
  });
  return { files, lines, published, kept, learned };
}

/** A chat of claude whose record takes every write. */
function liveChat(): LiveChat {
  return {
    tag: "ALPHA",
    chat: { task: "ALPHA-1", chat: 1, agent: "claude", options: {} },
    setOptions: async () => undefined,
  } as unknown as LiveChat;
}

function saved(defaults: AgentDefaultsRead["defaults"]): AgentDefaultsRead {
  return { defaults, diagnostics: [] };
}

describe("applyPlan", () => {
  it("puts the model first, then the other options in list order, and an option the list lacks last", () => {
    const plan = applyPlan("claude", OPTIONS, {
      defaults: { effort: "high", mode: "auto", model: "large" },
      logged: {},
      chosen: {},
      waiting: [],
    });

    expect(plan).toEqual([
      { configId: "model", picks: [], values: ["large"] },
      { configId: "mode", picks: [], values: ["auto"] },
      { configId: "effort", picks: [], values: ["high"] },
    ]);
  });

  it("gives the waiting picks of an option in arrival order, and keeps its other values", () => {
    const first = { configId: "mode", value: "acceptEdits" };
    const second = { configId: "mode", value: "auto" };
    const effort = { configId: "effort", value: "low" };

    const plan = applyPlan("claude", OPTIONS, {
      defaults: { mode: "default", model: "large" },
      logged: { mode: "plan" },
      chosen: { mode: "bypassPermissions", model: "small" },
      waiting: [first, effort, second],
    });

    expect(plan).toEqual([
      { configId: "model", picks: [], values: ["small", "large"] },
      { configId: "mode", picks: [first, second], values: ["bypassPermissions", "plan", "default"] },
      { configId: "effort", picks: [effort], values: [] },
    ]);
  });

  it("gives the values of an option in the order: pick of the chat, logged value, default", () => {
    const plan = applyPlan("claude", OPTIONS, {
      defaults: { effort: "low", mode: "auto", model: "small" },
      logged: { effort: "high", mode: "acceptEdits", model: "large" },
      chosen: { mode: "bypassPermissions" },
      waiting: [],
    });

    expect(plan).toEqual([
      { configId: "model", picks: [], values: ["large", "small"] },
      { configId: "mode", picks: [], values: ["bypassPermissions", "acceptEdits", "auto"] },
      { configId: "effort", picks: [], values: ["high", "low"] },
    ]);
  });

  describe("for a session that opened in auto", () => {
    const pick = { configId: "mode", value: "acceptEdits" };

    it.each([
      ["a value of another mode", { values: ["default"], picks: [] }],
      ["a value of another mode after one that the session does not offer", { values: ["fast", "default"], picks: [] }],
      ["a waiting pick of another mode", { values: ["auto"], picks: [pick] }],
    ])("puts the mode before the model with %s", (_case, { values: [chosen = "", logged = ""], picks }) => {
      const plan = applyPlan("claude", [modeOption("auto"), modelOption()], {
        defaults: { model: "large" },
        logged: logged === "" ? {} : { mode: logged },
        chosen: { mode: chosen },
        waiting: picks,
      });

      expect(plan.map((step) => step.configId)).toEqual(["mode", "model"]);
    });

    it.each([
      ["the value auto", { mode: "auto" }],
      ["a hidden value", { mode: "plan" }],
      ["no value of the mode", {}],
    ])("puts the model first with %s", (_case, mode) => {
      const plan = applyPlan("claude", [modeOption("auto"), modelOption()], {
        defaults: { ...mode, model: "large" },
        logged: {},
        chosen: {},
        waiting: [],
      });

      expect(plan[0]?.configId).toBe("model");
    });
  });
});

describe("valueToSend", () => {
  it.each([
    ["the first value when the session takes it", ["auto", "acceptEdits"], "auto"],
    ["the next value after one that the option does not offer", ["fast", "acceptEdits"], "acceptEdits"],
    ["the next value after a hidden one", ["plan", "acceptEdits"], "acceptEdits"],
    ["nothing when the first value that the session takes is current", ["fast", "default", "auto"], undefined],
    ["nothing when the session takes no value", ["fast", "plan"], undefined],
  ])("gives %s", (_case, values, expected) => {
    expect(valueToSend("claude", OPTIONS, "mode", values)).toBe(expected);
  });
});

describe("optionValues", () => {
  it("gives the current value of each select option with a string id and a string current value", () => {
    const values = optionValues([
      modeOption("auto"),
      modelOption("large"),
      { id: "fast", type: "boolean", currentValue: true },
      { id: "effort", type: "select", currentValue: 3 },
      { id: 7, type: "select", currentValue: "high" },
      { type: "select", currentValue: "high" },
    ]);

    expect(values).toEqual({ mode: "auto", model: "large" });
  });
});

describe("foldOptions", () => {
  it("takes the list of a config_option_update in place of the list", () => {
    const update = { sessionUpdate: "config_option_update", configOptions: [modelOption("large")] };

    expect(foldOptions(OPTIONS, update)).toEqual([modelOption("large")]);
  });

  it("sets the current value of the mode option at a current_mode_update", () => {
    expect(foldOptions(OPTIONS, { sessionUpdate: "current_mode_update", currentModeId: "plan" }))
      .toEqual([modeOption("plan"), modelOption()]);
  });

  it("keeps the list at another update", () => {
    expect(foldOptions(OPTIONS, { sessionUpdate: "agent_message_chunk" })).toBe(OPTIONS);
  });
});

describe("wanted", () => {
  it.each([
    ["an offered value that is not current", "mode", "auto", true],
    ["a value in a group", "model", "large", true],
    ["the current value", "mode", "default", false],
    ["a hidden value", "mode", "plan", false],
    ["a value the option does not offer", "mode", "fast", false],
    ["an option the list lacks", "effort", "high", false],
  ])("gives whether to send %s", (_case, configId, value, expected) => {
    expect(wanted("claude", OPTIONS, configId, value)).toBe(expected);
  });
});

describe("isHidden", () => {
  it.each(["constructor", "toString", "__proto__", "hasOwnProperty"])("finds no rule for an option named %s", (configId) => {
    expect(isHidden("claude", configId, "plan")).toBe(false);
  });

  it("finds the hidden values of the agent alone", () => {
    expect(isHidden("claude", "mode", "plan")).toBe(true);
    expect(isHidden("codex", "mode", "plan")).toBe(false);
    expect(isHidden("codex", "collaboration_mode", "plan")).toBe(true);
    expect(isHidden("codex", "collaboration_mode", "default")).toBe(false);
    expect(isHidden("claude", "collaboration_mode", "plan")).toBe(false);
  });
});

describe("defaultsOf", () => {
  it.each([
    ["no saved value", {}, { mode: "auto" }],
    ["no saved value of claude", { codex: { mode: "full" } }, { mode: "auto" }],
    ["a saved model", { claude: { model: "large" } }, { model: "large", mode: "auto" }],
  ])("gives claude the mode auto for a session that opens in default with %s", async (_case, defaults, expected) => {
    const { files, lines } = filesOver(saved(defaults));

    await expect(files.defaultsOf("claude", OPTIONS)).resolves.toEqual(expected);
    expect(lines).toEqual([]);
  });

  it("gives codex no mode", async () => {
    const { files } = filesOver(saved({ codex: { model: "large" } }));

    await expect(files.defaultsOf("codex", OPTIONS)).resolves.toEqual({ model: "large" });
  });

  it.each([
    ["a saved mode", { claude: { mode: "default" } }, { mode: "default" }],
    ["a saved mode that is never a default", { claude: { mode: "plan", model: "large" } }, { model: "large" }],
  ])("gives claude no other mode for %s", async (_case, defaults, expected) => {
    const { files } = filesOver(saved(defaults));

    await expect(files.defaultsOf("claude", OPTIONS)).resolves.toEqual(expected);
  });

  it("gives claude no mode when the defaults file cannot be used, with a fault line", async () => {
    const { files, lines } = filesOver({
      defaults: {},
      diagnostics: [{ code: "config-unreadable", message: "this file is not JSON", path: DEFAULTS_PATH }],
    });

    await expect(files.defaultsOf("claude", OPTIONS)).resolves.toEqual({});
    expect(lines).toEqual([`tasma-daemon: ${DEFAULTS_PATH}: this file is not JSON\n`]);
  });

  it.each<[string, SessionConfigOption[]]>([
    ["opens in another mode", [modeOption("acceptEdits"), modelOption()]],
    ["has no mode option", [modelOption()]],
  ])("gives claude no mode for a session that %s", async (_case, options) => {
    const { files } = filesOver(saved({}));

    await expect(files.defaultsOf("claude", options)).resolves.toEqual({});
  });
});

describe("startDefaults", () => {
  it("gives the saved values of the agent and the start mode auto", () => {
    expect(startDefaults("claude", OPTIONS, saved({ claude: { model: "large" }, codex: { mode: "full" } }))).toEqual({
      defaults: { model: "large", mode: "auto" },
      ignored: [],
    });
  });

  it("gives a saved value that is never a default as ignored, and no start mode", () => {
    expect(startDefaults("claude", OPTIONS, saved({ claude: { mode: "bypassPermissions", model: "large" } }))).toEqual({
      defaults: { model: "large" },
      ignored: [{ configId: "mode", value: "bypassPermissions" }],
    });
  });

  it("gives no start mode for a read with a fault", () => {
    const read: AgentDefaultsRead = {
      defaults: {},
      diagnostics: [{ code: "config-unreadable", message: "this file is not JSON", path: DEFAULTS_PATH }],
    };

    expect(startDefaults("claude", OPTIONS, read)).toEqual({ defaults: {}, ignored: [] });
  });

  it("gives codex a saved full access and a saved plan as ignored, and no start mode", () => {
    const read = saved({ codex: { mode: "agent-full-access", collaboration_mode: "plan", model: "large" } });

    expect(startDefaults("codex", CODEX_OPTIONS, read)).toEqual({
      defaults: { model: "large" },
      ignored: [{ configId: "mode", value: "agent-full-access" }, { configId: "collaboration_mode", value: "plan" }],
    });
  });

  it("gives codex the other saved values, and no start mode with nothing saved", () => {
    const read = saved({ codex: { mode: "workspace-write", collaboration_mode: "default" } });

    expect(startDefaults("codex", CODEX_OPTIONS, read)).toEqual({
      defaults: { mode: "workspace-write", collaboration_mode: "default" },
      ignored: [],
    });
    expect(startDefaults("codex", CODEX_OPTIONS, saved({}))).toEqual({ defaults: {}, ignored: [] });
  });
});

describe("startDefaults of a session that opens in auto", () => {
  const AUTO = [modeOption("auto"), modelOption()];

  const FAULT: AgentDefaultsRead["diagnostics"] = [
    { code: "config-unreadable", message: "this file is not JSON", path: DEFAULTS_PATH },
  ];

  it.each<[string, AgentDefaultsRead, Record<string, string>]>([
    ["a read with a fault", { defaults: {}, diagnostics: FAULT }, { mode: "default" }],
    ["a saved mode that is never a default", saved({ claude: { mode: "bypassPermissions" } }), { mode: "default" }],
    ["a saved mode that the session does not offer", saved({ claude: { mode: "fast" } }), { mode: "default" }],
    ["a saved mode default", saved({ claude: { mode: "default" } }), { mode: "default" }],
    ["another saved mode", saved({ claude: { mode: "acceptEdits" } }), { mode: "acceptEdits" }],
    ["nothing saved", saved({}), {}],
    ["a saved model alone", saved({ claude: { model: "large" } }), { model: "large" }],
  ])("gives the mode for %s", (_case, read, expected) => {
    expect(startDefaults("claude", AUTO, read).defaults).toEqual(expected);
  });

  it("gives codex no mode", () => {
    expect(startDefaults("codex", AUTO, { defaults: {}, diagnostics: FAULT }).defaults).toEqual({});
  });
});

describe("resumedValues", () => {
  it.each([
    ["the mode default for a logged mode that a session in auto does not offer", "claude", "auto", { mode: "fast", model: "large" }, { mode: "default", model: "large" }],
    ["the mode default for a logged plan, which is hidden", "claude", "auto", { mode: "plan" }, { mode: "default" }],
    ["the logged mode that the session offers", "claude", "auto", { mode: "acceptEdits" }, { mode: "acceptEdits" }],
    ["the logged mode for a session in another mode", "claude", "acceptEdits", { mode: "fast" }, { mode: "fast" }],
    ["no mode for a log with no mode", "claude", "auto", { model: "large" }, { model: "large" }],
    ["the logged mode of codex", "codex", "auto", { mode: "fast" }, { mode: "fast" }],
  ] as const)("gives %s", (_case, agent, opened, logged, expected) => {
    expect(resumedValues(agent, [modeOption(opened), modelOption()], logged)).toEqual(expected);
  });
});

describe("startOptions", () => {
  it("sets the current value of each option to a default that it wants, and keeps the other options as they are", () => {
    const effort: SessionConfigOption = { id: "effort", name: "Effort", type: "boolean", currentValue: false };
    const options = [modeOption(), modelOption(), effort];

    const start = startOptions("claude", options, { model: "large", mode: "auto" });

    expect(start).toEqual([modeOption("auto"), modelOption("large"), effort]);
    expect(start[2]).toBe(effort);
    expect(options).toEqual([modeOption(), modelOption(), effort]);
  });

  it.each([
    ["a hidden value", { mode: "plan" }],
    ["a value that the option does not offer", { mode: "fast", model: "huge" }],
    ["an option that the list lacks", { effort: "high" }],
    ["the current value", { mode: "default" }],
  ])("keeps the opened value for %s", (_case, defaults) => {
    const start = startOptions("claude", OPTIONS, defaults);

    expect(start).toEqual(OPTIONS);
    expect(start.every((option, index) => option === OPTIONS[index])).toBe(true);
  });

  it("sets no value on an option that is not a select, also when a select of the same id takes the default", () => {
    const flag: SessionConfigOption = { id: "mode", name: "Mode", type: "boolean", currentValue: false };

    expect(startOptions("claude", [modeOption(), flag], { mode: "auto" })).toEqual([modeOption("auto"), flag]);
  });

  it("finds no option for a default named as a member of the prototype of an object", () => {
    expect(startOptions("claude", OPTIONS, JSON.parse('{ "__proto__": "auto" }') as Record<string, string>)).toEqual(OPTIONS);
  });
});

describe("offering", () => {
  const select = (options: unknown): SessionConfigOption => (
    { id: "mode", name: "Mode", type: "select", currentValue: "default", options } as SessionConfigOption
  );

  it.each([
    ["a select whose options are not an array", select({ value: "auto" })],
    ["a select whose entry is null", select([null, "auto", ["auto"]])],
    ["a group whose options are not an array", select([{ group: "all", name: "All", options: { value: "auto" } }])],
    ["a group whose value is not an object", select([{ group: "all", name: "All", options: [null, "auto", ["auto"]] }])],
  ])("offers nothing for %s", (_case, option) => {
    expect(offering([option], "mode", "auto")).toBeUndefined();
  });

  it("offers the usable values beside the parts of a bad shape", () => {
    const option = select([null, { value: "auto", name: "Auto" }, { group: "all", name: "All", options: [7, { value: "plan", name: "Plan" }] }]);

    expect(offering([option], "mode", "auto")).toBe(option);
    expect(offering([option], "mode", "plan")).toBe(option);
  });
});

describe("keep", () => {
  it("saves the options of the agent, publishes agent-options, and resolves true", async () => {
    const { files, lines, published, kept } = filesOver(saved({}));

    await expect(files.keep("claude", OPTIONS)).resolves.toBe(true);

    expect(kept).toEqual([{ agent: "claude", options: OPTIONS }]);
    expect(published).toEqual([{ kind: "agent-options", agent: "claude" }, { kind: "agent-options", agent: "claude" }]);
    expect(lines).toEqual([]);
  });

  it("learns the effort of the model of the options after it saves them", async () => {
    const { files, kept, learned } = filesOver(saved({}));

    await files.keep("claude", [...OPTIONS, effortOption()]);

    expect(kept).toHaveLength(1);
    expect(learned).toEqual([{ agent: "claude", model: "small", option: effortOption() }]);
  });

  it("writes one line on stderr for a write that fails, publishes nothing, and resolves false", async () => {
    const { store } = optionsStore(new Error("EACCES: permission denied"));
    const { files, lines, published } = filesOver(saved({}), { agentOptions: store });

    await expect(files.keep("codex", [])).resolves.toBe(false);

    expect(lines).toEqual([`tasma-daemon: ${OPTIONS_PATH}: the options of codex are not saved: EACCES: permission denied\n`]);
    expect(published).toEqual([]);
  });
});

describe("learn", () => {
  /** The files over a store of the options whose effort writes `saveEffort` answers. */
  function learning(saveEffort?: (write: EffortWrite) => Promise<boolean>) {
    const { store, learned } = optionsStore(undefined, saveEffort);
    return { ...filesOver(saved({}), { agentOptions: store }), learned };
  }

  it("writes the effort option of the current model and publishes agent-options", async () => {
    const { files, learned, published, lines } = learning();

    await files.learn("claude", [modeOption(), modelOption("large"), effortOption("low")]);

    expect(learned).toEqual([{ agent: "claude", model: "large", option: effortOption("low") }]);
    expect(published).toEqual([{ kind: "agent-options", agent: "claude" }]);
    expect(lines).toEqual([]);
  });

  it("takes the first select of category model and the first option of category thought_level", async () => {
    const { files, learned } = learning();
    const other = { ...effortOption(), id: "effort-2" };

    await files.learn("codex", [
      { id: "speed", name: "Speed", category: "model", type: "boolean", currentValue: false },
      modelOption("large"),
      { ...modelOption("small"), id: "model-2" },
      effortOption(),
      other,
    ]);

    expect(learned).toEqual([{ agent: "codex", model: "large", option: effortOption() }]);
  });

  it("writes null for a model with no effort option", async () => {
    const { files, learned } = learning();

    await files.learn("claude", OPTIONS);

    expect(learned).toEqual([{ agent: "claude", model: "small", option: null }]);
  });

  it("learns nothing from a list with no model option", async () => {
    const { files, learned, published } = learning();

    await files.learn("claude", [modeOption(), effortOption()]);

    expect(learned).toEqual([]);
    expect(published).toEqual([]);
  });

  it("writes only a value that differs from the last value that it wrote for the agent and the model", async () => {
    const { files, learned, published } = learning();

    await files.learn("claude", [modelOption("large"), effortOption("high")]);
    await files.learn("claude", [modeOption("plan"), modelOption("large"), effortOption("high")]);
    await files.learn("claude", [modelOption("large"), effortOption("low")]);
    await files.learn("codex", [modelOption("large"), effortOption("low")]);
    await files.learn("claude", [modelOption("small"), effortOption("low")]);

    expect(learned.map(({ agent, model, option }) => [agent, model, option?.currentValue])).toEqual([
      ["claude", "large", "high"],
      ["claude", "large", "low"],
      ["codex", "large", "low"],
      ["claude", "small", "low"],
    ]);
    expect(published).toHaveLength(4);
  });

  it("tries again at the next list after a write that wrote nothing, and publishes nothing for it", async () => {
    const answers = [false, true];
    const { files, learned, published } = learning(async () => answers.shift()!);

    await files.learn("claude", [modelOption("large"), effortOption()]);
    expect(published).toEqual([]);

    await files.learn("claude", [modelOption("large"), effortOption()]);
    expect(learned).toHaveLength(2);
    expect(published).toEqual([{ kind: "agent-options", agent: "claude" }]);
  });

  it("writes one line on stderr for a write that fails, publishes nothing, resolves, and tries again at the next list", async () => {
    let fail = true;
    const { files, learned, published, lines } = learning(async () => {
      if (fail) throw new Error("EACCES: permission denied");
      return true;
    });

    await expect(files.learn("claude", [modelOption("large"), effortOption()])).resolves.toBeUndefined();
    expect(lines).toEqual([`tasma-daemon: ${OPTIONS_PATH}: the effort of claude for the model large is not saved: EACCES: permission denied\n`]);
    expect(published).toEqual([]);

    fail = false;
    await files.learn("claude", [modelOption("large"), effortOption()]);
    expect(learned).toHaveLength(2);
    expect(published).toEqual([{ kind: "agent-options", agent: "claude" }]);
  });

  it("compares a list that comes during a write with the value of that write", async () => {
    const writes: ((wrote: boolean) => void)[] = [];
    const { files, learned } = learning(() => new Promise((resolve) => writes.push(resolve)));

    const first = files.learn("claude", [modelOption("large"), effortOption("high")]);
    const same = files.learn("claude", [modelOption("large"), effortOption("high")]);
    const other = files.learn("claude", [modelOption("large"), effortOption("low")]);
    expect(learned.map(({ option }) => option?.currentValue)).toEqual(["high", "low"]);

    writes[0]!(false);
    writes[1]!(true);
    await Promise.all([first, same, other]);
    await files.learn("claude", [modelOption("large"), effortOption("low")]);

    expect(learned).toHaveLength(2);
  });
});

describe("keepCommands", () => {
  it("saves the list of the agent for the project and publishes agent-commands", async () => {
    const asked: unknown[] = [];
    const agentCommands = commandsStore(async (...args) => {
      asked.push(args);
      return true;
    });
    const { files, lines, published } = filesOver(saved({}), { agentCommands });

    await files.keepCommands("ALPHA", "codex", COMMANDS);

    expect(asked).toEqual([["ALPHA", "codex", COMMANDS]]);
    expect(published).toEqual([{ kind: "agent-commands", tag: "ALPHA", agent: "codex" }]);
    expect(lines).toEqual([]);
  });

  it("publishes nothing when the stored list is equal", async () => {
    const { files, lines, published } = filesOver(saved({}), { agentCommands: commandsStore(async () => false) });

    await files.keepCommands("ALPHA", "claude", COMMANDS);

    expect(published).toEqual([]);
    expect(lines).toEqual([]);
  });

  it("writes one line on stderr for a write that fails, publishes nothing, and rejects with the failure", async () => {
    const failure = new Error("EACCES: permission denied");
    const agentCommands = commandsStore(() => Promise.reject(failure));
    const { files, lines, published } = filesOver(saved({}), { agentCommands });

    await expect(files.keepCommands("ALPHA", "claude", COMMANDS)).rejects.toBe(failure);

    expect(lines).toEqual([
      "tasma-daemon: /home/alice/.tasma/projects/ALPHA/chats/agent-commands.json: the commands of claude are not saved: EACCES: permission denied\n",
    ]);
    expect(published).toEqual([]);
  });

  it.each(["chat-not-found", "task-not-found", "project-not-found"] as const)(
    "writes no line and rejects when the save is refused with %s",
    async (code) => {
      const failure = new TaskStoreError(code, "it is gone");
      const agentCommands = commandsStore(() => Promise.reject(failure));
      const { files, lines, published } = filesOver(saved({}), { agentCommands });

      await expect(files.keepCommands("ALPHA", "claude", COMMANDS)).rejects.toBe(failure);

      expect(lines).toEqual([]);
      expect(published).toEqual([]);
    },
  );

  it("writes a line for a refusal of the store that does not mean the chat is gone", async () => {
    const failure = new TaskStoreError("project-invalid", "chats is a symbolic link");
    const { files, lines } = filesOver(saved({}), { agentCommands: commandsStore(() => Promise.reject(failure)) });

    await expect(files.keepCommands("ALPHA", "claude", COMMANDS)).rejects.toBe(failure);

    expect(lines).toHaveLength(1);
  });
});

describe("save", () => {
  it("publishes agent-options after the default of the agent is written", async () => {
    const { files, published } = filesOver(saved({}));

    await expect(files.save(liveChat(), "mode", "acceptEdits")).resolves.toEqual([]);

    expect(published).toEqual([{ kind: "agent-options", agent: "claude" }]);
  });

  it("publishes nothing for a value that is never a default", async () => {
    const { files, published } = filesOver(saved({}));

    await expect(files.save(liveChat(), "mode", "bypassPermissions")).resolves.toEqual([]);

    expect(published).toEqual([]);
  });

  it("publishes nothing when the write of the default fails", async () => {
    const failing = { save: async () => Promise.reject(new Error("EROFS: read-only file system")) };
    const { files, published } = filesOver(saved({}), { defaults: failing });

    const diagnostics = await files.save(liveChat(), "mode", "acceptEdits");

    expect(diagnostics).toMatchObject([{ code: "option-not-saved", path: DEFAULTS_PATH }]);
    expect(published).toEqual([]);
  });
});
