import { QueryClientProvider } from "@tanstack/react-query";
import {
  createClient,
  type AcpObject,
  type AgentOptions,
  type ChatAgent,
  type Schedule,
  type SetupStatus,
  type TransportReply,
} from "@tasma/protocol";
import { act, cleanup, render, screen, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppQueryClient } from "../../src/api/client";
import { agentOptionsQuery, agentSetupQuery } from "../../src/api/queries";
import { ScheduleDialog } from "../../src/components/schedule-dialog";
import { useNoticeStore } from "../../src/store/notices";
import { useUiStore } from "../../src/store/ui";
import { codexEffortOption, effortOption, modelOption, modeOption } from "../chat-fixtures";
import {
  agentEntry,
  descriptionOf,
  FULL_SKIPPED,
  heldBack,
  refusalReply,
  setupStatus,
  stubResizeObservers,
  stubTransport,
  successReply,
} from "../helpers";

const PLAIN: Schedule = {
  tag: "SHOP",
  id: 4,
  name: "Check the log",
  prompt: "Read the log",
  days: ["mon"],
  times: ["09:00"],
  enabled: true,
};

const CREATE = "POST /projects/SHOP/schedules";

const EDIT = "PATCH /projects/SHOP/schedules/4";

const CLAUDE_OPTIONS = "/agents/claude/options";

const CODEX_OPTIONS = "/agents/codex/options";

const READY = setupStatus({ agents: [agentEntry("claude"), agentEntry("codex")] });

const CODEX_NOT_READY = setupStatus({ agents: [agentEntry("claude"), agentEntry("codex", { loggedIn: "fail" })] });

const REFUSED = refusalReply(500, { kind: "daemon", code: "internal", message: "no answer" });

const CLAUDE_LIST = [modeOption("auto"), modelOption("default"), effortOption("low")];

const MODEL_B_EFFORT: AcpObject = {
  ...effortOption("medium"),
  options: [{ value: "medium", name: "Medium" }, { value: "high", name: "High" }],
};

/** Model B offers other efforts than the start model, and Model C has none. */
const CLAUDE_EFFORTS: Record<string, AcpObject | null> = {
  "default": effortOption("low"),
  "model-b": MODEL_B_EFFORT,
  "model-c": null,
};

const CODEX_LIST = [modelOption("model-b"), codexEffortOption("medium")];

const MODEL_ERROR = "Claude does not offer this model anymore. Select another one.";

const EFFORT_ERROR = "Claude does not offer this effort anymore. Select another one.";

const CHECKING = "Tasma checks which agents are ready…";

const CHECK_FAILED = "Tasma cannot check the agents now.";

const NO_MODELS = "Tasma does not have the models of Codex yet.";

function listOf(agent: ChatAgent, options: AcpObject[], efforts: Record<string, AcpObject | null> = {}): AgentOptions {
  return { agent, options, efforts: Object.entries(efforts).map(([model, option]) => ({ model, option })) };
}

type Options = {
  schedule?: Schedule;
  replies?: Record<string, TransportReply | Promise<TransportReply>>;
};

/** Lets the reads, the tasks that Base UI puts off and the announcements end. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 40);
    });
  });
}

async function setup({ schedule, replies = {} }: Options = {}) {
  const stub = stubTransport({
    [CREATE]: successReply(PLAIN),
    [EDIT]: successReply(PLAIN),
    [FULL_SKIPPED]: successReply(READY),
    [CLAUDE_OPTIONS]: successReply(listOf("claude", CLAUDE_LIST, CLAUDE_EFFORTS)),
    [CODEX_OPTIONS]: successReply(listOf("codex", CODEX_LIST)),
    ...replies,
  });
  const client = createClient(stub.transport);
  const queryClient = createAppQueryClient();
  const onClose = vi.fn<(saved: string | null) => void>();

  render(
    <QueryClientProvider client={queryClient}>
      <ScheduleDialog
        queryClient={queryClient}
        client={client}
        schedule={schedule ?? null}
        projects={[{ tag: "SHOP" }]}
        startTag="SHOP"
        onClose={onClose}
      />
    </QueryClientProvider>,
  );
  await settle();

  return {
    user: userEvent.setup(),
    onClose,
    paths: stub.paths,
    bodies: () => stub.requests.filter(({ method }) => method !== "GET").map(({ body }) => body),
    refreshList: async (...list: Parameters<typeof listOf>) => {
      act(() => {
        const { queryKey } = agentOptionsQuery(client, list[0]);
        queryClient.setQueryData(queryKey, { data: listOf(...list), diagnostics: [] });
      });
      await settle();
    },
    refreshAgents: async (status: SetupStatus) => {
      act(() => {
        queryClient.setQueryData(agentSetupQuery(client).queryKey, { data: status, diagnostics: [] });
      });
      await settle();
    },
  };
}

function saved(agent: ChatAgent, options?: Record<string, string>): Schedule {
  return { ...PLAIN, agent, ...(options === undefined ? {} : { options }) };
}

type Field = "Agent" | "Model" | "Effort";

function queryField(name: Field): HTMLElement | null {
  return screen.queryByRole("button", { name: new RegExp(`^${name}, `), hidden: true });
}

function field(name: Field): HTMLElement {
  return queryField(name)!;
}

/** The accessible name of each field that shows. */
function fields(): string[] {
  return (["Agent", "Model", "Effort"] as const).flatMap((name) => queryField(name)?.getAttribute("aria-label") ?? []);
}

function nameInput(): HTMLElement {
  return screen.getByRole("textbox", { name: "Name" });
}

function item(name: string): HTMLElement {
  return screen.getByRole("menuitemradio", { name });
}

function nameOf(one: HTMLElement): string {
  return document.getElementById(one.getAttribute("aria-labelledby")!)!.textContent;
}

function itemNames(): string[] {
  return screen.getAllByRole("menuitemradio").map(nameOf);
}

function checkedNames(): string[] {
  return screen.queryAllByRole("menuitemradio", { checked: true }).map(nameOf);
}

/** The items that show the highlight. */
function highlightedNames(): string[] {
  return screen.getAllByRole("menuitemradio").filter((one) => one.hasAttribute("data-highlighted")).map(nameOf);
}

function announced(): string[] {
  return useNoticeStore.getState().announced.map(({ words }) => words);
}

async function open(user: UserEvent, name: Field): Promise<HTMLElement> {
  await user.click(field(name));
  const menu = await screen.findByRole("menu", { name });
  await settle();
  return menu;
}

async function pick(user: UserEvent, name: Field, value: string): Promise<void> {
  await open(user, name);
  await user.click(item(value));
  await settle();
}

async function send(user: UserEvent, name: "Create" | "Save"): Promise<void> {
  await user.click(screen.getByRole("button", { name }));
  await settle();
}

async function fill(user: UserEvent): Promise<void> {
  await user.type(nameInput(), "Sort");
  await user.type(screen.getByRole("textbox", { name: "Prompt" }), "Read");
}

beforeEach(() => {
  stubResizeObservers();
  useNoticeStore.setState({ notices: [], dismissed: new Map(), announced: [] });
  useUiStore.setState({ modalDialogs: 0, lastCreateProject: null });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("the agent", () => {
  it("is the default agent in a new schedule, with no other field and no read of a list", async () => {
    const { user, paths } = await setup();

    expect(fields()).toEqual(["Agent, the default agent"]);
    expect(field("Agent").parentElement!.textContent).toBe("withthe default agent");
    expect(paths).not.toContain(CLAUDE_OPTIONS);

    const menu = await open(user, "Agent");
    expect(itemNames()).toEqual(["The default agent", "Claude", "Codex"]);
    expect(checkedNames()).toEqual(["The default agent"]);
    expect(descriptionOf(item("The default agent"))).toBe("The agent that is selected in Settings");
    expect(item("Claude").hasAttribute("aria-describedby")).toBe(false);
    expect(menu.hasAttribute("aria-describedby")).toBe(false);
    expect(within(menu).getAllByRole("separator")).toHaveLength(1);
    expect(announced()).toEqual([]);
  });

  it("lists a saved agent that is not ready, and has no error for it", async () => {
    const { user } = await setup({ schedule: saved("codex"), replies: { [FULL_SKIPPED]: successReply(CODEX_NOT_READY) } });

    expect(fields()).toEqual(["Agent, Codex", "Model, Default model", "Effort, Default effort"]);
    await open(user, "Agent");
    expect(itemNames()).toEqual(["The default agent", "Claude", "Codex"]);
    expect(checkedNames()).toEqual(["Codex"]);
    expect(field("Agent").hasAttribute("aria-invalid")).toBe(false);
  });

  it("has a line while the first read runs, and the open menu gets the agents", async () => {
    const read = heldBack();
    const { user } = await setup({ schedule: saved("codex"), replies: { [FULL_SKIPPED]: read.reply } });
    const menu = await open(user, "Agent");
    expect(itemNames()).toEqual(["The default agent", "Codex"]);
    expect(descriptionOf(menu)).toBe(CHECKING);

    read.answer(successReply(READY));
    await settle();

    expect(itemNames()).toEqual(["The default agent", "Claude", "Codex"]);
    expect(screen.queryByText(CHECKING)).toBeNull();
    expect(menu.hasAttribute("aria-describedby")).toBe(false);
    expect(announced()).toEqual(["The agents are in the list."]);
  });

  it("has another line when the first read fails, and says it in the open menu", async () => {
    const read = heldBack();
    const { user } = await setup({ replies: { [FULL_SKIPPED]: read.reply } });
    const menu = await open(user, "Agent");

    read.answer(REFUSED);
    await settle();

    expect(itemNames()).toEqual(["The default agent"]);
    expect(descriptionOf(menu)).toBe(CHECK_FAILED);
    expect(announced()).toEqual([CHECK_FAILED]);
  });

  it("says nothing about the end of the read while the menu is closed", async () => {
    await setup({ replies: { [FULL_SKIPPED]: REFUSED } });

    expect(announced()).toEqual([]);
  });

  it("has no separator when nothing comes after the default agent", async () => {
    const none = setupStatus({ agents: [agentEntry("claude", { loggedIn: "fail" })] });
    const { user } = await setup({ replies: { [FULL_SKIPPED]: successReply(none) } });

    const menu = await open(user, "Agent");

    expect(itemNames()).toEqual(["The default agent"]);
    expect(within(menu).queryByRole("separator")).toBeNull();
  });

  it("keeps the selected agent when it is not ready anymore", async () => {
    const { user, refreshAgents } = await setup();
    await pick(user, "Agent", "Codex");

    await refreshAgents(CODEX_NOT_READY);

    expect(fields()[0]).toBe("Agent, Codex");
  });
});

describe("a create", () => {
  it("sends the agent, the model and the effort, with the focus back on each field", async () => {
    const { user, bodies } = await setup();
    await fill(user);

    await pick(user, "Agent", "Claude");
    expect(document.activeElement).toBe(field("Agent"));
    expect(fields()).toEqual(["Agent, Claude", "Model, Default model", "Effort, Default effort"]);
    await pick(user, "Model", "Model B");
    expect(document.activeElement).toBe(field("Model"));
    await pick(user, "Effort", "Medium");
    expect(document.activeElement).toBe(field("Effort"));

    expect(fields()).toEqual(["Agent, Claude", "Model, Model B", "Effort, Medium"]);
    expect(field("Model").textContent).toBe("Model B");
    expect(announced()).toEqual([]);
    await send(user, "Create");
    expect(bodies()).toMatchObject([{ agent: "claude", options: { model: "model-b", effort: "medium" } }]);
  });

  it("sends no agent and no options for the default agent", async () => {
    const { user, bodies } = await setup();
    await fill(user);
    await pick(user, "Agent", "Claude");
    await pick(user, "Agent", "The default agent");

    await send(user, "Create");

    expect(fields()).toEqual(["Agent, the default agent"]);
    expect(Object.keys(bodies()[0] as object)).toEqual(["name", "prompt", "days", "times", "enabled"]);
    expect(announced()).toEqual(["Creating…"]);
  });
});

describe("the menus of the model and the effort", () => {
  it("have the models of the agent after the default model, with their descriptions", async () => {
    const { user } = await setup({ schedule: saved("claude", { model: "model-c" }) });
    expect(fields()).toEqual(["Agent, Claude", "Model, Model C"]);

    await open(user, "Model");

    expect(itemNames()).toEqual(["Default model", "Default", "Model B", "Model C"]);
    expect(checkedNames()).toEqual(["Model C"]);
    expect(descriptionOf(item("Default model"))).toBe("The start model of New chat");
    expect(descriptionOf(item("Model B"))).toBe("The larger model");
  });

  it("have the efforts of the start model after the default effort", async () => {
    const { user } = await setup({ schedule: saved("claude") });

    await open(user, "Effort");

    expect(itemNames()).toEqual(["Default effort", "Low", "High"]);
    expect(checkedNames()).toEqual(["Default effort"]);
    expect(descriptionOf(item("Default effort"))).toBe("The start effort of New chat");
  });
});

describe("an edit", () => {
  it("shows the saved values, and sends neither agent nor options when they are the same", async () => {
    const { user, bodies } = await setup({ schedule: saved("claude", { model: "model-b", effort: "high" }) });
    expect(fields()).toEqual(["Agent, Claude", "Model, Model B", "Effort, High"]);

    await user.type(nameInput(), "s");
    await send(user, "Save");

    expect(bodies()).toEqual([{ name: "Check the logs" }]);
  });

  it("sends the agent with all options when one of them changed, also an option that the dialog does not show", async () => {
    const { user, bodies } = await setup({ schedule: saved("claude", { mode: "plan", model: "model-b", effort: "high" }) });
    await pick(user, "Effort", "Default effort");
    await pick(user, "Model", "Default model");

    await send(user, "Save");

    expect(bodies()).toEqual([{ agent: "claude", options: { mode: "plan" } }]);
  });

  it("sends agent: null for the default agent", async () => {
    const { user, bodies } = await setup({ schedule: saved("claude", { model: "model-b" }) });
    await pick(user, "Agent", "The default agent");

    await send(user, "Save");

    expect(bodies()).toEqual([{ agent: null }]);
  });

  it("asks before it discards another agent", async () => {
    const { user, onClose } = await setup({ schedule: saved("claude") });
    await pick(user, "Agent", "Codex");

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(await screen.findByRole("alertdialog", { name: "Discard your changes?" })).toBeTruthy();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("sends the options again after a save of them had no answer", async () => {
    const { user, bodies } = await setup({ schedule: saved("claude"), replies: { [EDIT]: { status: 502 } } });
    await pick(user, "Model", "Model B");
    await send(user, "Save");
    await pick(user, "Model", "Default model");

    await send(user, "Save");

    expect(bodies()).toEqual([{ agent: "claude", options: { model: "model-b" } }, { agent: "claude", options: {} }]);
  });
});

describe("the words after a pick", () => {
  it.each<[string, Record<string, string>, Field, string, string[]]>([
    ["another agent", { mode: "plan" }, "Agent", "Codex", ["Model and effort are back to the default."]],
    ["a model with other efforts", { effort: "low" }, "Model", "Model B", ["Effort: Default effort."]],
    ["a model with no effort", { effort: "low" }, "Model", "Model C", ["Effort is not offered anymore."]],
    ["a model that offers the effort", { effort: "high" }, "Model", "Model B", []],
  ])("are for %s", async (_, options, name, value, words) => {
    const { user } = await setup({ schedule: saved("claude", options) });

    await pick(user, name, value);

    expect(announced()).toEqual(words);
    expect(document.activeElement).toBe(field(name));
  });
});

describe("no models", () => {
  it.each<[string, TransportReply]>([
    ["the list has no model and no effort", successReply(listOf("codex", [modeOption("auto")]))],
    ["the read failed", REFUSED],
  ])("shows and says a line when %s, and creates with the agent alone", async (_, reply) => {
    const { user, bodies } = await setup({ replies: { [CODEX_OPTIONS]: reply } });
    await fill(user);
    await pick(user, "Agent", "Codex");

    const line = `${NO_MODELS} The scheduled task uses the default model and effort.`;
    expect(screen.getByText(line)).toBeTruthy();
    expect(fields()).toEqual(["Agent, Codex"]);
    expect(announced()).toEqual([line]);

    await send(user, "Create");
    expect(bodies()).toMatchObject([{ agent: "codex" }]);
    expect(bodies()[0]).not.toHaveProperty("options");
  });

  it("says the words of the pick before the line", async () => {
    const { user } = await setup({ schedule: saved("claude", { model: "model-b" }), replies: { [CODEX_OPTIONS]: REFUSED } });

    await pick(user, "Agent", "Codex");

    expect(announced()).toEqual([
      "Model and effort are back to the default.",
      `${NO_MODELS} The scheduled task uses the default model and effort.`,
    ]);
  });

  it("says a line that shows during the close of the menu after the words of the pick", async () => {
    const { user } = await setup({ schedule: saved("codex"), replies: { [CODEX_OPTIONS]: REFUSED } });
    await pick(user, "Agent", "Claude");
    await pick(user, "Model", "Model B");
    const line = `${NO_MODELS} The scheduled task uses the default model and effort.`;
    expect(announced()).toEqual([line]);

    await pick(user, "Agent", "Codex");

    expect(announced()).toEqual([line, "Model and effort are back to the default.", line]);
  });

  it("shows neither the line nor a field while the first read runs", async () => {
    const read = heldBack();
    await setup({ schedule: saved("codex", { model: "model-b" }), replies: { [CODEX_OPTIONS]: read.reply } });

    expect(fields()).toEqual(["Agent, Codex"]);
    expect(screen.queryByText(new RegExp(NO_MODELS))).toBeNull();

    read.answer(successReply(listOf("codex", CODEX_LIST)));
    await settle();
    expect(fields()).toEqual(["Agent, Codex", "Model, Model B", "Effort, Default effort"]);
    expect(announced()).toEqual([]);
  });

  it("keeps the saved options on a save", async () => {
    const { user, bodies } = await setup({
      schedule: saved("codex", { model: "model-b" }),
      replies: { [CODEX_OPTIONS]: REFUSED },
    });
    expect(screen.getByText(`${NO_MODELS} The saved options stay.`)).toBeTruthy();

    await user.type(nameInput(), "s");
    await send(user, "Save");

    expect(bodies()).toEqual([{ name: "Check the logs" }]);
  });

  it("gives its place to the fields when the list comes", async () => {
    const { refreshList } = await setup({
      schedule: saved("codex", { model: "model-b" }),
      replies: { [CODEX_OPTIONS]: successReply(listOf("codex", [])) },
    });
    const line = `${NO_MODELS} The saved options stay.`;
    expect(announced()).toEqual([line]);

    await refreshList("codex", CODEX_LIST);

    expect(screen.queryByText(line)).toBeNull();
    expect(fields()).toEqual(["Agent, Codex", "Model, Model B", "Effort, Default effort"]);
    expect(announced()).toEqual([line, "Model and effort can be selected now."]);
  });

  it("does not say that the fields came when another agent is selected", async () => {
    const { user } = await setup({ schedule: saved("codex"), replies: { [CODEX_OPTIONS]: REFUSED } });

    await pick(user, "Agent", "Claude");

    expect(fields()).toEqual(["Agent, Claude", "Model, Default model", "Effort, Default effort"]);
    expect(announced()).toEqual([`${NO_MODELS} The scheduled task uses the default model and effort.`]);
  });
});

describe("a value that is not offered", () => {
  it("has an error for a model when the dialog opens, until another model is selected", async () => {
    const { user, bodies, onClose } = await setup({ schedule: saved("claude", { model: "old", effort: "low" }) });

    expect(fields()).toEqual(["Agent, Claude", "Model, old"]);
    expect(field("Model").getAttribute("aria-invalid")).toBe("true");
    expect(field("Model").hasAttribute("data-invalid")).toBe(true);
    expect(descriptionOf(field("Model"))).toBe(MODEL_ERROR);
    expect(announced()).toEqual([MODEL_ERROR]);

    await send(user, "Save");
    expect(bodies()).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field("Model"));

    await open(user, "Model");
    expect(checkedNames()).toEqual([]);
    await user.click(item("Default model"));
    await settle();
    expect(screen.queryByText(MODEL_ERROR)).toBeNull();
    expect(field("Model").hasAttribute("aria-invalid")).toBe(false);
    expect(fields()).toEqual(["Agent, Claude", "Model, Default model", "Effort, Low"]);
    expect(announced()).toEqual([MODEL_ERROR]);
  });

  it("goes away with another agent", async () => {
    const { user } = await setup({ schedule: saved("claude", { model: "old" }) });

    await pick(user, "Agent", "Codex");

    expect(screen.queryByText(MODEL_ERROR)).toBeNull();
    expect(fields()).toEqual(["Agent, Codex", "Model, Default model", "Effort, Default effort"]);
  });

  it("has an error for an effort after a refresh, until a refresh offers it again", async () => {
    const { refreshList } = await setup({ schedule: saved("claude", { effort: "low" }) });
    expect(announced()).toEqual([]);

    await refreshList("claude", [modelOption("model-b"), MODEL_B_EFFORT]);
    expect(fields()).toEqual(["Agent, Claude", "Model, Default model", "Effort, low"]);
    expect(descriptionOf(field("Effort"))).toBe(EFFORT_ERROR);
    expect(field("Model").hasAttribute("aria-invalid")).toBe(false);
    expect(announced()).toEqual([EFFORT_ERROR]);

    await refreshList("claude", CLAUDE_LIST);
    expect(fields()[2]).toBe("Effort, Low");
    expect(screen.queryByText(EFFORT_ERROR)).toBeNull();
    expect(announced()).toEqual([EFFORT_ERROR]);
  });

  it("refuses a create, with the focus on the name before the effort", async () => {
    const { user, bodies, refreshList } = await setup();
    await pick(user, "Agent", "Claude");
    await pick(user, "Effort", "Low");
    await refreshList("claude", [modelOption("model-b"), MODEL_B_EFFORT]);

    await send(user, "Create");

    expect(document.activeElement).toBe(nameInput());
    expect(announced()).toEqual([EFFORT_ERROR, `Enter a prompt. ${EFFORT_ERROR}`]);

    await fill(user);
    await send(user, "Create");
    expect(document.activeElement).toBe(field("Effort"));
    expect(bodies()).toEqual([]);
  });

  it("refuses with Command Enter in the open menu, and gives its field the focus", async () => {
    const { user, bodies } = await setup({ schedule: saved("claude", { model: "old" }) });
    await open(user, "Model");

    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await settle();

    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(field("Model"));
    expect(bodies()).toEqual([]);
  });
});

describe("a change of the items of an open menu", () => {
  it("keeps the focus and the highlight on the agent, and Enter picks that agent", async () => {
    const read = heldBack();
    const { user, bodies } = await setup({
      schedule: saved("codex", { model: "model-b" }),
      replies: { [FULL_SKIPPED]: read.reply },
    });
    await open(user, "Agent");
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(item("Codex"));

    read.answer(successReply(READY));
    await settle();

    expect(itemNames()).toEqual(["The default agent", "Claude", "Codex"]);
    expect(document.activeElement).toBe(item("Codex"));
    expect(highlightedNames()).toEqual(["Codex"]);

    await user.keyboard("{Enter}");
    await settle();
    expect(fields()).toEqual(["Agent, Codex", "Model, Model B", "Effort, Default effort"]);
    await user.type(nameInput(), "s");
    await send(user, "Save");
    expect(bodies()).toEqual([{ name: "Check the logs" }]);
  });

  it("starts the next arrow key at the focused item", async () => {
    const { user, refreshList } = await setup({ schedule: saved("claude") });
    await open(user, "Model");
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(item("Model C"));

    await refreshList("claude", [
      modelOption("model-c", [{ value: "model-c", name: "Model C" }, { value: "model-d", name: "Model D" }]),
    ]);
    expect(highlightedNames()).toEqual(["Model C"]);
    await user.keyboard("{ArrowDown}");
    await settle();

    expect(document.activeElement).toBe(item("Model D"));
  });

  it.each<[string, string[], string]>([
    ["an earlier place", ["model-c", "default", "model-b"], "Default"],
    ["a place between the others", ["default", "model-c", "model-b"], "Model B"],
  ])("keeps the highlight on the focused item when a new order moves it to %s", async (_, order, next) => {
    const names: Record<string, string> = { "default": "Default", "model-b": "Model B", "model-c": "Model C" };
    const { user, refreshList } = await setup({ schedule: saved("claude") });
    await open(user, "Model");
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(item("Model C"));

    await refreshList("claude", [modelOption("default", order.map((value) => ({ value, name: names[value]! })))]);

    expect(itemNames()).toEqual(["Default model", ...order.map((value) => names[value])]);
    expect(document.activeElement).toBe(item("Model C"));
    expect(highlightedNames()).toEqual(["Model C"]);
    await user.keyboard("{ArrowDown}");
    await settle();
    expect(document.activeElement).toBe(item(next));
    expect(highlightedNames()).toEqual([next]);
  });

  it.each<[string, string, string]>([
    ["the checked item", "model-b", "Model B"],
    ["the first item when no item is checked", "old", "Default model"],
  ])("moves the focus from an item that left to %s", async (_, model, name) => {
    const { user, refreshList } = await setup({ schedule: saved("claude", { model }) });
    await open(user, "Model");
    await user.keyboard("{End}");
    expect(document.activeElement).toBe(item("Model C"));

    await refreshList("claude", [
      modelOption("default", [
        { value: "default", name: "Default" },
        { value: "model-b", name: "Model B" },
        { value: "model-d", name: "Model D" },
      ]),
    ]);

    expect(document.activeElement).toBe(item(name));
    expect(highlightedNames()).toEqual([name]);
  });

  it("leaves the focus on the menu when no item has it", async () => {
    const { user, refreshAgents } = await setup();
    const menu = await open(user, "Agent");
    act(() => {
      menu.focus();
    });

    await refreshAgents(CODEX_NOT_READY);

    expect(itemNames()).toEqual(["The default agent", "Claude"]);
    expect(document.activeElement).toBe(menu);
  });

  it("shows each item of a value that the agent sends twice", async () => {
    const errors = vi.spyOn(console, "error");
    const twice = [{ value: "model-b", name: "Model B" }, { value: "model-b", name: "Model B again" }];
    const { user } = await setup({
      schedule: saved("claude"),
      replies: { [CLAUDE_OPTIONS]: successReply(listOf("claude", [modelOption("model-b", twice)])) },
    });

    await open(user, "Model");

    expect(itemNames()).toEqual(["Default model", "Model B", "Model B again"]);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });
});

describe("a refresh that removes a field", () => {
  const NO_EFFORT = [modelOption("default")];

  it.each<["Model" | "Effort", AcpObject[], string[]]>([
    ["Effort", NO_EFFORT, ["Agent, Claude", "Model, Default model"]],
    ["Model", [], ["Agent, Claude"]],
  ])("moves the focus from %s to the agent", async (name, list, left) => {
    const { refreshList } = await setup({ schedule: saved("claude") });
    act(() => {
      field(name).focus();
    });

    await refreshList("claude", list);

    expect(fields()).toEqual(left);
    expect(document.activeElement).toBe(field("Agent"));
  });

  it("moves the focus from the open menu to the agent, and the menu does not open again", async () => {
    const { user, refreshList } = await setup({ schedule: saved("claude") });
    await open(user, "Effort");

    await refreshList("claude", NO_EFFORT);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(field("Agent"));

    await refreshList("claude", CLAUDE_LIST);
    expect(queryField("Effort")).not.toBeNull();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("keeps the focus that is in another field", async () => {
    const { refreshList } = await setup({ schedule: saved("claude") });

    await refreshList("claude", NO_EFFORT);

    expect(document.activeElement).toBe(nameInput());
  });
});
