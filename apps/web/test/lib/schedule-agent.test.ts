import type { AcpObject, AgentEffort, AgentOptions } from "@tasma/protocol";
import { describe, expect, it } from "vitest";
import {
  agentChoices,
  agentErrorText,
  agentFields,
  noModelsText,
  pickAgent,
  pickEffort,
  pickModel,
  type AgentValues,
} from "../../src/lib/schedule-agent";
import { codexEffortOption, effortOption, modelOption, modeOption } from "../chat-fixtures";
import { agentEntry, setupStatus } from "../helpers";

const NEW_EFFORT: AcpObject = { ...effortOption("medium"), options: [{ value: "medium", name: "Medium" }, { value: "high", name: "High" }] };

const EFFORTS: AgentEffort[] = [
  { model: "default", option: effortOption("low") },
  { model: "model-b", option: NEW_EFFORT },
  { model: "model-c", option: null },
];

function lists(options: AcpObject[] = [modeOption("auto"), modelOption("default"), effortOption("low")], efforts = EFFORTS): AgentOptions {
  return { agent: "claude", options, efforts };
}

function values(options: Record<string, string> = {}): AgentValues {
  return { agent: "claude", options };
}

/** The value of each field and the ids that it offers, or undefined for a field that does not show. */
function shown(now: AgentValues, read: AgentOptions | undefined = lists()) {
  const { model, effort } = agentFields(now, read);

  return {
    model: model && { value: model.value, offers: model.option.values.map(({ value }) => value) },
    effort: effort && { value: effort.value, offers: effort.option.values.map(({ value }) => value) },
  };
}

const MODELS = ["default", "model-b", "model-c"];

describe("the fields", () => {
  it("do not show for the default agent, also with a list", () => {
    expect(shown({ agent: null, options: {} })).toEqual({ model: undefined, effort: undefined });
  });

  it("do not show with no list, or with the list of another agent", () => {
    expect(agentFields(values(), undefined)).toEqual({ model: undefined, effort: undefined });
    expect(shown({ agent: "codex", options: {} })).toEqual({ model: undefined, effort: undefined });
  });

  it("show only the effort for a list with no model option", () => {
    expect(shown(values(), lists([effortOption("low")]))).toEqual({
      model: undefined,
      effort: { value: null, offers: ["low", "high"] },
    });
  });

  it.each<[string, Record<string, string>, string[] | undefined]>([
    ["the default model", {}, ["low", "high"]],
    ["the start model", { model: "default" }, ["low", "high"]],
    ["another model", { model: "model-b" }, ["medium", "high"]],
    ["a model that sent no effort", { model: "model-c" }, undefined],
  ])("offer the efforts of %s", (_, options, offers) => {
    expect(shown(values(options))).toEqual({
      model: { value: options.model ?? null, offers: MODELS },
      effort: offers && { value: null, offers },
    });
  });

  it("have no effort for a model that no chat used", () => {
    expect(shown(values({ model: "model-b" }), lists(undefined, [])).effort).toBeUndefined();
  });

  it("have no effort for a model that is not offered, also when its efforts are known", () => {
    const old = [...EFFORTS, { model: "old", option: effortOption("low") }];

    expect(shown(values({ model: "old" }), lists(undefined, old))).toEqual({
      model: { value: "old", offers: MODELS },
      effort: undefined,
    });
  });

  it("read the options of an agent whose option id is a member of every object", () => {
    const odd = { ...modelOption("default"), id: "constructor" };

    expect(shown(values(), lists([odd])).model?.value).toBeNull();
  });
});

describe("the error", () => {
  it.each<[string, Record<string, string>, string | null]>([
    ["no value", {}, null],
    ["an offered model and effort", { model: "model-b", effort: "medium" }, null],
    ["a model that is not offered", { model: "old", effort: "max" }, "Claude does not offer this model anymore. Select another one."],
    ["an effort that is not offered", { model: "model-b", effort: "low" }, "Claude does not offer this effort anymore. Select another one."],
    ["an effort whose field does not show", { model: "model-c", effort: "max" }, null],
  ])("for %s", (_, options, text) => {
    expect(agentErrorText(values(options), agentFields(values(options), lists()))).toBe(text);
  });

  it("comes for a saved effort when the start model changed to one that does not offer it", () => {
    const saved = values({ effort: "low" });
    const changed = lists([modelOption("model-b"), NEW_EFFORT]);

    expect(agentErrorText(saved, agentFields(saved, lists()))).toBeNull();
    expect(agentErrorText(saved, agentFields(saved, changed))).toMatch(/this effort/);
  });
});

describe("the line with no models", () => {
  it("says what happens with the saved options, or with none", () => {
    expect(noModelsText("codex", { mode: "auto" })).toBe("Tasma does not have the models of Codex yet. The saved options stay.");
    expect(noModelsText("codex", {})).toBe(
      "Tasma does not have the models of Codex yet. The scheduled task uses the default model and effort.",
    );
  });
});

describe("a pick of the agent", () => {
  it.each(["codex", null] as const)("removes all options for %s, also one that the dialog does not show", (agent) => {
    expect(pickAgent(values({ mode: "plan", model: "model-b" }), agent)).toEqual({
      values: { agent, options: {} },
      words: "Model and effort are back to the default.",
    });
  });

  it("says nothing when there was no option", () => {
    expect(pickAgent(values(), "codex")).toEqual({ values: { agent: "codex", options: {} }, words: null });
  });

  it("changes nothing for the shown agent", () => {
    const now = values({ mode: "plan" });

    expect(pickAgent(now, "claude")).toEqual({ values: now, words: null });
  });
});

describe("a pick of the model", () => {
  it.each<[string, Record<string, string>, string | null, Record<string, string>, string | null]>([
    ["keeps an effort that the new model offers", { mode: "plan", effort: "high" }, "model-b", { mode: "plan", model: "model-b", effort: "high" }, null],
    ["removes an effort that the new model does not offer", { mode: "plan", effort: "low" }, "model-b", { mode: "plan", model: "model-b" }, "Effort: Default effort."],
    ["removes the effort for a model with no effort", { mode: "plan", effort: "low" }, "model-c", { mode: "plan", model: "model-c" }, "Effort is not offered anymore."],
    ["says nothing for a model with no effort when no effort was selected", { mode: "plan" }, "model-c", { mode: "plan", model: "model-c" }, null],
    ["goes back to the default model", { mode: "plan", model: "model-b", effort: "medium" }, null, { mode: "plan" }, "Effort: Default effort."],
    ["replaces a model that is not offered", { model: "old", effort: "max" }, "model-b", { model: "model-b" }, "Effort: Default effort."],
    ["changes nothing for the shown model", { model: "model-c", effort: "max" }, "model-c", { model: "model-c", effort: "max" }, null],
    ["changes nothing for the shown default model", { effort: "max" }, null, { effort: "max" }, null],
  ])("%s", (_, before, model, after, words) => {
    expect(pickModel(values(before), lists(), model)).toEqual({ values: values(after), words });
  });

  it("removes an effort that has the option id of another model", () => {
    const read = lists(undefined, [...EFFORTS.slice(0, 1), { model: "model-b", option: codexEffortOption("low") }]);

    expect(pickModel(values({ effort: "low" }), read, "model-b")).toEqual({
      values: values({ model: "model-b" }),
      words: "Effort: Default effort.",
    });
    expect(pickModel(values({ model: "model-b", reasoning_effort: "low" }), read, "model-c").values).toEqual(values({ model: "model-c" }));
  });

  it("works with a list that names no efforts", () => {
    const read: AgentOptions = { agent: "claude", options: [modelOption("default"), effortOption("low")] };

    expect(pickModel(values({ effort: "low" }), read, "model-b")).toEqual({
      values: values({ model: "model-b" }),
      words: "Effort is not offered anymore.",
    });
  });
});

describe("a pick of the effort", () => {
  it("changes the effort and keeps the other options", () => {
    expect(pickEffort(values({ mode: "plan", model: "model-b" }), lists(), "high")).toEqual({
      values: values({ mode: "plan", model: "model-b", effort: "high" }),
      words: null,
    });
  });

  it("goes back to the default effort", () => {
    expect(pickEffort(values({ mode: "plan", effort: "low" }), lists(), null)).toEqual({ values: values({ mode: "plan" }), words: null });
  });
});

describe("the agents of the menu", () => {
  const status = setupStatus({ agents: [agentEntry("claude", { loggedIn: "fail" }), agentEntry("codex")] });

  it("are the ready ones, and the selected one in its place when it is not ready", () => {
    expect(agentChoices(status, null)).toEqual(["codex"]);
    expect(agentChoices(status, "claude")).toEqual(["claude", "codex"]);
  });

  it("have the selected one also with no status, or when the status does not name it", () => {
    expect(agentChoices(undefined, null)).toEqual([]);
    expect(agentChoices(undefined, "codex")).toEqual(["codex"]);
    expect(agentChoices(setupStatus(), "codex")).toEqual(["claude", "codex"]);
  });
});
