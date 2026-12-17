import type { AcpObject, AgentEffort } from "@tasma/protocol";
import { act, cleanup, renderHook, type RenderHookResult } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import {
  useNewChatOptionPicks,
  type NewChatOption,
  type NewChatOptionPicks,
  type NewChatOptionPicksInput,
} from "../../src/lib/use-new-chat-option-picks";
import { codexEffortOption, effortOption, MODEL_VALUES, modelOption, modeOption } from "../chat-fixtures";

afterEach(() => {
  cleanup();
});

const LIST = [modelOption("default"), modeOption("auto")];

/** The list after a change that drops Model B. */
const NO_MODEL_B = [modelOption("default", [{ value: "default", name: "Default" }, { value: "model-c", name: "Model C" }]), modeOption("auto")];

/** The list after a change that drops the model option. */
const NO_MODEL = [modeOption("auto")];

const BASE: NewChatOptionPicksInput = { agent: "claude", configOptions: LIST, efforts: undefined, sent: null };

type Rendered = RenderHookResult<NewChatOptionPicks, NewChatOptionPicksInput>;

function render(input: Partial<NewChatOptionPicksInput> = {}): Rendered {
  return renderHook((props) => useNewChatOptionPicks(props), { initialProps: { ...BASE, ...input } });
}

/** The shown value of each picker, by option id. */
function shown(options: readonly NewChatOption[]): Record<string, string> {
  return Object.fromEntries(options.map((option) => [option.shown.id, option.shown.current]));
}

function pick({ result }: Rendered, configId: string, value: string): void {
  act(() => {
    result.current.pick(result.current.options.find(({ listed }) => listed.id === configId)!, value);
  });
}

describe("useNewChatOptionPicks", () => {
  it("gives no pickers while no read has given a list", () => {
    const { result } = render({ configOptions: undefined });

    expect(result.current).toMatchObject({ options: [], spoken: null, changed: undefined });
  });

  it("gives Mode and Model in this order, each with its start value, and hides plan", () => {
    const { result } = render();

    expect(result.current.options.map(({ listed }) => listed.id)).toEqual(["mode", "model"]);
    expect(shown(result.current.options)).toEqual({ mode: "auto", model: "default" });
    expect(result.current.options.map(({ hidden }) => hidden)).toEqual([["plan"], []]);
    expect(result.current.changed).toBeUndefined();
  });

  it("shows a pick and gives it as changed, and a pick of the start value removes it", () => {
    const rendered = render();

    pick(rendered, "model", "model-b");
    expect(shown(rendered.result.current.options)).toEqual({ mode: "auto", model: "model-b" });
    expect(rendered.result.current.options[1]?.listed.current).toBe("default");
    expect(rendered.result.current.changed).toEqual({ model: "model-b" });

    pick(rendered, "model", "default");
    expect(shown(rendered.result.current.options)).toEqual({ mode: "auto", model: "default" });
    expect(rendered.result.current.changed).toBeUndefined();
  });

  it("keeps an offered pick at a change of the list, drops another and gives words for it", () => {
    const rendered = render();
    pick(rendered, "model", "model-b");
    pick(rendered, "mode", "acceptEdits");

    rendered.rerender({ ...BASE, configOptions: NO_MODEL_B });

    expect(shown(rendered.result.current.options)).toEqual({ mode: "acceptEdits", model: "default" });
    expect(rendered.result.current.spoken).toEqual({ words: ["Model B is not offered anymore. Model: Default."] });
    expect(rendered.result.current.changed).toEqual({ mode: "acceptEdits" });
  });

  it("names the option alone for a pick whose option leaves the row", () => {
    const rendered = render();
    pick(rendered, "model", "model-b");

    rendered.rerender({ ...BASE, configOptions: NO_MODEL });

    expect(shown(rendered.result.current.options)).toEqual({ mode: "auto" });
    expect(rendered.result.current.spoken).toEqual({ words: ["Model is not offered anymore."] });
  });

  it("gives Mode, Model and Effort in this order for a list with an effort option", () => {
    const { result } = render({ configOptions: [effortOption("low"), ...LIST] });

    expect(result.current.options.map(({ listed }) => listed.id)).toEqual(["mode", "model", "effort"]);
    expect(shown(result.current.options)).toEqual({ mode: "auto", model: "default", effort: "low" });
  });

  it("names a dropped pick by the name of the picker, not by the name that the agent sends", () => {
    const named = (options: readonly AcpObject[]) => options.map((option) => ({ ...option, name: "Session setting" }));
    const rendered = render({ configOptions: named(LIST) });
    pick(rendered, "model", "model-b");
    pick(rendered, "mode", "acceptEdits");

    rendered.rerender({ ...BASE, configOptions: named(NO_MODEL_B) });
    expect(rendered.result.current.spoken).toEqual({ words: ["Model B is not offered anymore. Model: Default."] });

    rendered.rerender({ ...BASE, configOptions: named([modelOption("default")]) });
    expect(rendered.result.current.spoken).toEqual({ words: ["Mode is not offered anymore."] });
  });

  it("drops nothing at a change of the list that offers every pick", () => {
    const rendered = render();
    pick(rendered, "mode", "acceptEdits");

    rendered.rerender({ ...BASE, configOptions: NO_MODEL_B });

    expect(shown(rendered.result.current.options)).toEqual({ mode: "acceptEdits", model: "default" });
    expect(rendered.result.current.spoken).toBeNull();
  });

  it("shows the values of a start that waits, and drops a pick only after the wait", () => {
    const rendered = render();
    pick(rendered, "model", "model-b");
    rendered.rerender({ ...BASE, sent: { model: "model-b" } });

    rendered.rerender({ ...BASE, configOptions: NO_MODEL_B, sent: { model: "model-b" } });
    expect(shown(rendered.result.current.options)).toEqual({ mode: "auto", model: "model-b" });
    expect(rendered.result.current.spoken).toBeNull();

    rendered.rerender({ ...BASE, configOptions: NO_MODEL_B });
    expect(shown(rendered.result.current.options)).toEqual({ mode: "auto", model: "default" });
    expect(rendered.result.current.spoken).toEqual({ words: ["Model B is not offered anymore. Model: Default."] });
  });

  it("takes the picks of the start that waits when it mounts during the wait", () => {
    const sent = { mode: "acceptEdits", model: "model-b" };
    const rendered = render({ sent });

    rendered.rerender(BASE);
    expect(shown(rendered.result.current.options)).toEqual(sent);
    expect(rendered.result.current.changed).toEqual(sent);

    rendered.rerender({ ...BASE, configOptions: NO_MODEL_B });
    expect(rendered.result.current.spoken).toEqual({ words: ["Model B is not offered anymore. Model: Default."] });
  });

  it("checks the picks of the start that waits against the list of the mount when the wait ends", () => {
    const rendered = render({ configOptions: NO_MODEL_B, sent: { mode: "acceptEdits", model: "model-b" } });

    rendered.rerender({ ...BASE, configOptions: NO_MODEL_B });

    expect(shown(rendered.result.current.options)).toEqual({ mode: "acceptEdits", model: "default" });
    expect(rendered.result.current.spoken).toEqual({ words: ["model-b is not offered anymore. Model: Default."] });
    expect(rendered.result.current.changed).toEqual({ mode: "acceptEdits" });

    rendered.rerender({ ...BASE, configOptions: LIST });
    expect(shown(rendered.result.current.options)).toEqual({ mode: "acceptEdits", model: "default" });
  });

  it("gives no pickers with no agent, also with a list", () => {
    const { result } = render({ agent: undefined });

    expect(result.current).toMatchObject({ options: [], spoken: null, changed: undefined });
  });

  it("drops the picks at a change of the agent, says nothing, and shows the start values of the new list", () => {
    const rendered = render();
    pick(rendered, "model", "model-b");
    pick(rendered, "mode", "acceptEdits");

    rendered.rerender({ ...BASE, agent: "codex", configOptions: undefined });
    expect(rendered.result.current).toMatchObject({ options: [], spoken: null, changed: undefined });

    rendered.rerender({ ...BASE, agent: "codex", configOptions: NO_MODEL_B });
    expect(shown(rendered.result.current.options)).toEqual({ mode: "auto", model: "default" });
    expect(rendered.result.current).toMatchObject({ spoken: null, changed: undefined });
  });

  it("drops the picks at a change of the agent whose list is already read, and says nothing", () => {
    const rendered = render();
    pick(rendered, "model", "model-b");

    rendered.rerender({ ...BASE, agent: "codex", configOptions: NO_MODEL });

    expect(shown(rendered.result.current.options)).toEqual({ mode: "auto" });
    expect(rendered.result.current).toMatchObject({ spoken: null, changed: undefined });
  });

  it("names the picks of the start that waits by their ids when it mounts with no list", () => {
    const rendered = render({ configOptions: undefined, sent: { mode: "acceptEdits", model: "model-b" } });

    rendered.rerender({ ...BASE, configOptions: [modelOption("default", [{ value: "default", name: "Default" }])] });

    expect(rendered.result.current.spoken).toEqual({
      words: ["mode is not offered anymore.", "model-b is not offered anymore. Model: Default."],
    });
  });
});

describe("the Effort picker of useNewChatOptionPicks", () => {
  const VALUES = [{ value: "low", name: "Low" }, { value: "high", name: "High" }, { value: "max", name: "Max" }];

  /** The effort option of Claude with the values `values` of `VALUES`. */
  function effort(current: string, values = ["low", "high", "max"]): AcpObject {
    return { ...effortOption(current), options: VALUES.filter(({ value }) => values.includes(value)) };
  }

  /** The start model is `default`, whose effort the list holds. */
  const START_LIST = [...LIST, effort("low", ["low", "high"])];

  /** Model B offers each effort, and starts on High. Model C sends no effort option. */
  const EFFORTS = { "default": effort("low", ["low", "high"]), "model-b": effort("high"), "model-c": null };

  function learned(efforts: Record<string, AcpObject | null>): AgentEffort[] {
    return Object.entries(efforts).map(([model, option]) => ({ model, option }));
  }

  const WITH_EFFORTS: NewChatOptionPicksInput = { ...BASE, configOptions: START_LIST, efforts: learned(EFFORTS) };

  function renderEfforts(input: Partial<NewChatOptionPicksInput> = {}): Rendered {
    return render({ ...WITH_EFFORTS, ...input });
  }

  function effortPicker(options: readonly NewChatOption[]): NewChatOption | undefined {
    return options.find(({ listed }) => listed.category === "thought_level");
  }

  function effortValues(options: readonly NewChatOption[]): string[] | undefined {
    return effortPicker(options)?.listed.values.map(({ value }) => value);
  }

  it("shows the effort of the list for the start model", () => {
    const { result } = renderEfforts({ efforts: learned({ default: effort("max") }) });

    expect(effortValues(result.current.options)).toEqual(["low", "high"]);
    expect(shown(result.current.options)).toMatchObject({ effort: "low" });
  });

  it("counts a pick of the shown value in the Effort picker alone", () => {
    const { result } = renderEfforts();

    expect(result.current.options.map(({ listed, pickShown }) => [listed.id, pickShown]))
      .toEqual([["mode", false], ["model", false], ["effort", true]]);
  });

  it("swaps the effort list at a model pick, says the new value, and sends no effort", () => {
    const rendered = renderEfforts();

    pick(rendered, "model", "model-b");

    expect(effortValues(rendered.result.current.options)).toEqual(["low", "high", "max"]);
    expect(shown(rendered.result.current.options)).toMatchObject({ effort: "high" });
    expect(rendered.result.current.spoken).toEqual({ words: ["Effort: High."] });
    expect(rendered.result.current.changed).toEqual({ model: "model-b" });
  });

  it("says nothing at a model pick that keeps the shown effort value", () => {
    const rendered = renderEfforts({ efforts: learned({ ...EFFORTS, "model-b": effort("low") }) });

    pick(rendered, "model", "model-b");

    expect(effortValues(rendered.result.current.options)).toEqual(["low", "high", "max"]);
    expect(rendered.result.current.spoken).toBeNull();
  });

  it("removes the Effort picker at a pick of a model with null or with no entry, and says it one time", () => {
    const rendered = renderEfforts();

    pick(rendered, "model", "model-c");
    expect(effortPicker(rendered.result.current.options)).toBeUndefined();
    const said = rendered.result.current.spoken;
    expect(said).toEqual({ words: ["Effort is not offered anymore."] });

    rendered.rerender({ ...WITH_EFFORTS, configOptions: [modelOption("default", [...MODEL_VALUES, { value: "model-d", name: "Model D" }]), modeOption("auto"), effort("low", ["low", "high"])] });
    pick(rendered, "model", "model-d");
    expect(effortPicker(rendered.result.current.options)).toBeUndefined();
    expect(rendered.result.current.spoken).toBe(said);
  });

  it("says the effort at a model pick that brings the Effort picker back", () => {
    const rendered = renderEfforts();
    pick(rendered, "model", "model-c");

    pick(rendered, "model", "default");

    expect(shown(rendered.result.current.options)).toMatchObject({ effort: "low" });
    expect(rendered.result.current.spoken).toEqual({ words: ["Effort: Low."] });
  });

  it("keeps an effort pick of the shown value, sends it, and keeps it at a model pick that offers it", () => {
    const rendered = renderEfforts();

    pick(rendered, "effort", "low");
    expect(rendered.result.current.changed).toEqual({ effort: "low" });

    pick(rendered, "model", "model-b");
    expect(shown(rendered.result.current.options)).toMatchObject({ model: "model-b", effort: "low" });
    expect(rendered.result.current.changed).toEqual({ model: "model-b", effort: "low" });
    expect(rendered.result.current.spoken).toBeNull();
  });

  it("drops an effort pick that the effort of a picked model does not offer, and says it", () => {
    const rendered = renderEfforts();
    pick(rendered, "model", "model-b");
    pick(rendered, "effort", "max");
    expect(rendered.result.current.changed).toEqual({ model: "model-b", effort: "max" });

    pick(rendered, "model", "default");

    expect(shown(rendered.result.current.options)).toMatchObject({ effort: "low" });
    expect(rendered.result.current.spoken).toEqual({ words: ["Max is not offered anymore. Effort: Low."] });
    expect(rendered.result.current.changed).toBeUndefined();

    pick(rendered, "model", "model-b");
    expect(shown(rendered.result.current.options)).toMatchObject({ effort: "high" });
  });

  it("drops an effort pick at a pick of a model with no Effort picker, and says it one time", () => {
    const rendered = renderEfforts();
    pick(rendered, "effort", "high");

    pick(rendered, "model", "model-c");
    expect(rendered.result.current.spoken).toEqual({ words: ["Effort is not offered anymore."] });

    pick(rendered, "model", "default");
    expect(shown(rendered.result.current.options)).toMatchObject({ effort: "low" });
    expect(rendered.result.current.changed).toBeUndefined();
  });

  it("drops an effort pick that a new list from the daemon does not offer, and says it", () => {
    const rendered = renderEfforts();
    pick(rendered, "effort", "high");
    rendered.rerender({ ...WITH_EFFORTS, configOptions: [...LIST, effort("low", ["low", "max"])] });
    expect(rendered.result.current.spoken).toEqual({ words: ["High is not offered anymore. Effort: Low."] });

    pick(rendered, "model", "model-b");
    pick(rendered, "effort", "max");
    rendered.rerender({ ...WITH_EFFORTS, efforts: learned({ ...EFFORTS, "model-b": null }) });
    expect(effortPicker(rendered.result.current.options)).toBeUndefined();
    expect(rendered.result.current.spoken).toEqual({ words: ["Effort is not offered anymore."] });
  });

  it("checks the effort pick against new efforts from the daemon, and keeps an offered one", () => {
    const rendered = renderEfforts();
    pick(rendered, "model", "model-b");
    pick(rendered, "effort", "max");
    const said = rendered.result.current.spoken;

    rendered.rerender({ ...WITH_EFFORTS, efforts: learned({ ...EFFORTS, "model-b": effort("low") }) });

    expect(shown(rendered.result.current.options)).toMatchObject({ effort: "max" });
    expect(rendered.result.current.spoken).toBe(said);
  });

  it("drops a pick of a Codex effort that the effort of a picked model does not offer, and names it by the picker", () => {
    const codexList = [modelOption("default"), codexEffortOption("medium")];
    const twoValues = { ...codexEffortOption("high"), options: [{ value: "low", name: "Low" }, { value: "high", name: "High" }] };
    const rendered = render({ agent: "codex", configOptions: codexList, efforts: learned({ "model-b": twoValues }) });
    pick(rendered, "reasoning_effort", "medium");

    pick(rendered, "model", "model-b");

    expect(rendered.result.current.spoken).toEqual({ words: ["Medium is not offered anymore. Effort: High."] });
  });

  it("names an effort pick that comes back after a refused start by the effort option of its own model", () => {
    const rendered = renderEfforts({ sent: { model: "model-b", effort: "max" } });
    expect(shown(rendered.result.current.options)).toMatchObject({ model: "model-b", effort: "max" });

    rendered.rerender({ ...WITH_EFFORTS, efforts: learned({ ...EFFORTS, "model-b": effort("high", ["low", "high"]) }) });

    expect(rendered.result.current.spoken).toEqual({ words: ["Max is not offered anymore. Effort: High."] });
    expect(rendered.result.current.changed).toEqual({ model: "model-b" });
  });

  it("names an effort pick of a refused start that sent no model by the effort option of the start model", () => {
    const rendered = renderEfforts({ sent: { effort: "high" } });

    rendered.rerender({ ...WITH_EFFORTS, configOptions: [...LIST, effort("low", ["low", "max"])] });

    expect(rendered.result.current.spoken).toEqual({ words: ["High is not offered anymore. Effort: Low."] });
  });

  it("finds a model whose id names a member of the prototype of an object as a model of its own", () => {
    const models = [...MODEL_VALUES, { value: "__proto__", name: "Odd" }, { value: "constructor", name: "Odder" }];
    const efforts = [{ model: "__proto__", option: effort("max") }];
    const rendered = renderEfforts({ configOptions: [modelOption("default", models), effort("low", ["low", "high"])], efforts });

    pick(rendered, "model", "__proto__");
    expect(shown(rendered.result.current.options)).toMatchObject({ effort: "max" });

    pick(rendered, "model", "constructor");
    expect(effortPicker(rendered.result.current.options)).toBeUndefined();
  });
});
