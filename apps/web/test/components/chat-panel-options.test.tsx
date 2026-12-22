import type { Diagnostic } from "@tasma/protocol";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { CHAT_CLIENT } from "../../src/api/mutations";
import { ChatBody } from "../../src/components/chat-panel";
import { useChatDraftStore } from "../../src/store/chat-drafts";
import { useUiStore } from "../../src/store/ui";
import {
  chatPath,
  chatRecord,
  eventsPath,
  projectChatPath,
  projectChatRecord,
  projectEventsPath,
  stubChatLog,
  type ChatLogStub,
} from "../chat-daemon";
import {
  agentUpdate,
  chatEntries,
  codexEffortOption,
  effortOption,
  MODEL_VALUES,
  modelOption,
  modeOption,
  modeUpdate,
  optionsUpdate,
  TEXT_LOG,
  textChunk,
  turnEnd,
  userMessage,
} from "../chat-fixtures";
import {
  button,
  composer,
  composerButtons,
  findComposer,
  logOf,
  MESSAGES_PATH,
  MODE_TRIGGER,
  modeTrigger,
  notices,
  posts,
  readStarted,
  refused,
  renderPanel,
  settle,
  spoken,
  writableLogOf,
} from "../chat-panel-fixtures";
import { heldBack, refusalReply, stubHitTest, stubThreadDom, successReply } from "../helpers";
import { focusedInMenu, focusOn, menuClosed, pressPickerKey } from "../picker-keys";
import { frame } from "../setup/notice-store";

beforeEach(() => {
  stubThreadDom();
  useChatDraftStore.setState({ drafts: new Map() });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const OPTIONS_PATH = `${chatPath()}/options`;

/** A turn that ended, after the first list of the options, in Accept edits. */
const MODE_LOG = chatEntries([
  optionsUpdate(modeOption("acceptEdits")),
  userMessage("Build."),
  textChunk("Built."),
  turnEnd(),
]);

const AUTO_LIST = optionsUpdate(modeOption("auto"));

/** Picks the value by its name in the mode menu. */
async function pickMode(user: ReturnType<typeof userEvent.setup>, name: string): Promise<void> {
  await user.click(await screen.findByRole("button", MODE_TRIGGER));
  await user.click(await screen.findByRole("menuitemradio", { name }));
}

const MODEL_TRIGGER = { name: /^Model: / };

function modelTrigger(): HTMLElement {
  return screen.getByRole("button", MODEL_TRIGGER);
}

/** Picks the value by its name in the model menu. */
async function pickModel(user: ReturnType<typeof userEvent.setup>, name: string): Promise<void> {
  await user.click(await screen.findByRole("button", MODEL_TRIGGER));
  await user.click(await screen.findByRole("menuitemradio", { name }));
}

/** Focuses the trigger, opens its menu with Enter, and waits for the focus in the menu named `menuName`. */
async function openFromKeyboard(
  user: ReturnType<typeof userEvent.setup>,
  trigger: { name: RegExp | string },
  menuName: string,
): Promise<HTMLElement> {
  const shown = await screen.findByRole("button", trigger);
  act(() => {
    shown.focus();
  });
  await user.keyboard("{Enter}");
  const menu = await screen.findByRole("menu", { name: menuName });
  await waitFor(() => {
    expect(menu.contains(document.activeElement)).toBe(true);
  });
  return menu;
}

/** The answer of the option route: the record with the `seq` of the log when the daemon answered. */
function optionAnswer(seq: number, diagnostics: Diagnostic[] = []) {
  return successReply(chatRecord({ seq }), diagnostics);
}

/** A held answer of the option route for the next pick. */
function holdPick(log: ChatLogStub) {
  const held = heldBack();
  log.replies[`POST ${OPTIONS_PATH}`] = held.reply;
  return held;
}

/** Each text that the trigger shows from now on, one for each change. */
function watchTrigger(trigger: { name: RegExp } = MODE_TRIGGER): string[] {
  const seen: string[] = [screen.getByRole("button", trigger).textContent];
  const observer = new MutationObserver(() => {
    const text = screen.queryByRole("button", trigger)?.textContent;
    if (text !== undefined && text !== seen.at(-1)) {
      seen.push(text);
    }
  });
  observer.observe(document.body, { subtree: true, childList: true, characterData: true });
  onTestFinished(() => {
    observer.disconnect();
  });
  return seen;
}

function modeWords(): string[] {
  return spoken().filter((words) => words.startsWith("Mode:"));
}

it("shows the mode of the chat in the composer, and no picker for a log with no options", async () => {
  await renderPanel(logOf(MODE_LOG));

  const trigger = await screen.findByRole("button", { name: "Accept edits mode" });
  expect(composer().closest("form")?.contains(trigger)).toBe(true);
  cleanup();

  await renderPanel(logOf(TEXT_LOG));

  await findComposer();
  expect(screen.queryByRole("button", MODE_TRIGGER)).toBeNull();
});

it("puts the picker line under the card, after Send in the order of the page, with room for the focus ring", async () => {
  const user = userEvent.setup();
  await renderPanel(logOf(MODE_LOG));

  const trigger = await screen.findByRole("button", { name: "Accept edits mode" });
  const line = trigger.closest<HTMLElement>("[data-picker-line]")!;
  const card = composer().closest('[data-slot="aui_composer-shell"]')!;
  expect(card.contains(line)).toBe(false);
  expect(card.compareDocumentPosition(line) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(line.className).toContain("px-1");
  expect(line.className).toContain("pb-1");
  expect(trigger.className).toContain("px-1.5");
  expect(trigger.hasAttribute("aria-labelledby")).toBe(false);

  await user.type(composer(), "Test it.");
  act(() => {
    button("Send message").focus();
  });
  await user.tab();
  expect(document.activeElement).toBe(trigger);
});

it("puts the effort picker after the mode and the model in the line of a Claude chat", async () => {
  await renderPanel(logOf(chatEntries([optionsUpdate(effortOption("high"), modelOption("default"), modeOption("auto"))])));

  const line = (await screen.findByRole("button", { name: "High effort" })).closest<HTMLElement>("[data-picker-line]")!;
  expect(within(line).getAllByRole("button").map((trigger) => trigger.getAttribute("aria-label")))
    .toEqual(["Auto mode", "Model: Default", "High effort"]);
});

it.each([
  ["with another number", { tag: "SAGA", chat: 7 }],
  ["of another project", { tag: "ACME", chat: 2 }],
])("leaves a started chat %s alone when the composer of a project chat shows", async (_name, chat) => {
  const started = { ...chat, focus: true, words: "The chat started." };
  useUiStore.setState({ startedChat: started });
  onTestFinished(() => {
    useUiStore.setState({ startedChat: null });
  });
  const record = successReply(projectChatRecord({ seq: TEXT_LOG.length }));
  const log = stubChatLog({ [projectChatPath()]: record }, projectEventsPath);
  log.serve(0, { cursor: TEXT_LOG.length, entries: [...TEXT_LOG] });

  await renderPanel(log, { host: <ChatBody tag="SAGA" task={undefined} chat={2} headingRef={{ current: null }} /> });
  await findComposer();

  expect(useUiStore.getState().startedChat).toEqual(started);
  expect(spoken()).not.toContain("The chat started.");
});

it("offers the values of the agent without the hidden ones", async () => {
  const user = userEvent.setup();
  await renderPanel(logOf(MODE_LOG));

  await user.click(await screen.findByRole("button", MODE_TRIGGER));

  const menu = await screen.findByRole("menu", { name: "Mode" });
  const names = ["Manual", "Accept edits", "Auto", "Bypass permissions"];
  expect(within(menu).getAllByRole("menuitemradio")).toEqual(
    names.map((name) => within(menu).getByRole("menuitemradio", { name })),
  );
});

it("posts a pick with the client of the window, keeps Send on while it runs, and announces its mode one time after a message in it", async () => {
  const user = userEvent.setup();
  const log = writableLogOf(MODE_LOG, MESSAGES_PATH);
  const held = holdPick(log);
  await renderPanel(log);
  await user.type(await findComposer(), "Then test it.");
  const pickPost = { method: "POST", path: OPTIONS_PATH, body: { configId: "mode", value: "auto", client: CHAT_CLIENT } };

  await pickMode(user, "Auto");

  await waitFor(() => {
    expect(posts(log)).toEqual([pickPost]);
  });
  expect(modeTrigger().textContent).toBe("Auto mode…");
  expect(button("Send message").disabled).toBe(false);
  await user.type(composer(), "{Enter}");
  await waitFor(() => {
    expect(posts(log)).toEqual([
      pickPost,
      { method: "POST", path: MESSAGES_PATH, body: { text: "Then test it.", client: CHAT_CLIENT } },
    ]);
  });

  log.answer(4, { cursor: 5, entries: chatEntries([userMessage("Then test it.")], 5) });
  held.answer(optionAnswer(6));
  await settle();
  expect(modeTrigger().textContent).toBe("Auto mode…");
  log.answer(5, { cursor: 6, entries: chatEntries([AUTO_LIST], 6) });
  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Auto mode");
  });
  log.answer(6, { cursor: 8, entries: chatEntries([textChunk("Tested."), turnEnd()], 7) });

  expect(await screen.findByRole("button", { name: "Send message" })).toBeTruthy();
  await frame();
  expect(modeWords()).toEqual(["Mode: Auto"]);
});

it("keeps Auto… until the log reaches the seq of an answer that comes first, and announces Mode: Auto one time", async () => {
  const user = userEvent.setup();
  const log = logOf(MODE_LOG);
  const held = holdPick(log);
  await renderPanel(log);
  await screen.findByRole("button", MODE_TRIGGER);
  const seen = watchTrigger();

  await pickMode(user, "Auto");
  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Auto mode…");
  });
  held.answer(optionAnswer(6));
  await settle();
  log.answer(4, { cursor: 5, entries: chatEntries([agentUpdate({ sessionUpdate: "usage_update", used: 9 })], 5) });
  await settle();
  expect(modeTrigger().textContent).toBe("Auto mode…");

  log.answer(5, { cursor: 6, entries: chatEntries([AUTO_LIST], 6) });

  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Auto mode");
  });
  expect(seen).toEqual(["Accept edits mode", "Auto mode…", "Auto mode"]);
  await frame();
  expect(modeWords()).toEqual(["Mode: Auto"]);
});

it("ends the period at the answer when the log reaches its seq first, with one announcement", async () => {
  const user = userEvent.setup();
  const log = logOf(MODE_LOG);
  const held = holdPick(log);
  await renderPanel(log);

  await pickMode(user, "Auto");
  log.answer(4, { cursor: 5, entries: chatEntries([AUTO_LIST], 5) });
  await settle();
  expect(modeTrigger().textContent).toBe("Auto mode…");
  await frame();
  expect(modeWords()).toEqual([]);

  held.answer(optionAnswer(5));

  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Auto mode");
  });
  await frame();
  expect(modeWords()).toEqual(["Mode: Auto"]);
});

it.each(["answer", "log"] as const)(
  "announces Mode: Accept edits one time for a pick of Auto that the adapter keeps in Accept edits, with the %s first",
  async (first) => {
    const user = userEvent.setup();
    const log = logOf(MODE_LOG);
    const held = holdPick(log);
    await renderPanel(log);
    const kept = optionsUpdate(modeOption("acceptEdits"));

    await pickMode(user, "Auto");
    await settle();
    if (first === "answer") {
      held.answer(optionAnswer(5));
      await settle();
      log.answer(4, { cursor: 5, entries: chatEntries([kept], 5) });
    } else {
      log.answer(4, { cursor: 5, entries: chatEntries([kept], 5) });
      await settle();
      held.answer(optionAnswer(5));
    }

    await waitFor(() => {
      expect(modeTrigger().textContent).toBe("Accept edits mode");
    });
    await frame();
    expect(modeWords()).toEqual(["Mode: Accept edits"]);
  },
);

/** Resets the log while a pick is pending: the record is read again, and the new transcript reads the log from 0. */
async function resetDuringPick(log: ChatLogStub, user: ReturnType<typeof userEvent.setup>) {
  const held = holdPick(log);
  await pickMode(user, "Auto");
  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Auto mode…");
  });
  log.replies[chatPath()] = successReply(chatRecord({ seq: 4 }));
  log.answer(4, { reset: true, cursor: 0 });
  await readStarted(log, chatPath(), 2);
  await readStarted(log, eventsPath(0), 2);
  return held;
}

it("announces at the end of the period a mode that the log changes before the answer, in a transcript that mounts during the pick", async () => {
  const user = userEvent.setup();
  const log = logOf(MODE_LOG);
  await renderPanel(log);
  const held = await resetDuringPick(log, user);

  log.answer(0, { cursor: 4, entries: [...MODE_LOG] });
  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Auto mode…");
  });
  log.answer(4, { cursor: 5, entries: chatEntries([AUTO_LIST], 5) });
  await settle();
  await frame();
  expect(modeWords()).toEqual([]);

  held.answer(optionAnswer(5));

  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Auto mode");
  });
  await frame();
  expect(modeWords()).toEqual(["Mode: Auto"]);
});

it("announces later, one time, a mode that the log changes after the answer, in a transcript that mounts during the pick", async () => {
  const user = userEvent.setup();
  const log = logOf(MODE_LOG);
  await renderPanel(log);
  const held = await resetDuringPick(log, user);

  log.answer(0, { cursor: 4, entries: [...MODE_LOG] });
  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Auto mode…");
  });
  held.answer(optionAnswer(5));
  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Accept edits mode");
  });
  await frame();
  expect(modeWords()).toEqual([]);

  log.answer(4, { cursor: 5, entries: chatEntries([AUTO_LIST], 5) });

  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Auto mode");
  });
  await frame();
  expect(modeWords()).toEqual(["Mode: Auto"]);
});

it("starts no period in a transcript whose first view comes after the answer, and announces a later change one time", async () => {
  const user = userEvent.setup();
  const log = logOf(MODE_LOG);
  await renderPanel(log);
  const held = await resetDuringPick(log, user);
  held.answer(optionAnswer(5));
  await settle();

  log.answer(0, { cursor: 4, entries: [...MODE_LOG] });
  expect(await screen.findByRole("button", { name: "Accept edits mode" })).toBeTruthy();
  log.answer(4, { cursor: 5, entries: chatEntries([AUTO_LIST], 5) });

  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Auto mode");
  });
  await frame();
  expect(modeWords()).toEqual(["Mode: Auto"]);
});

it("announces nothing at the end of a period whose view has no mode option", async () => {
  const user = userEvent.setup();
  const log = logOf(MODE_LOG);
  const held = holdPick(log);
  await renderPanel(log);

  await pickMode(user, "Auto");
  await settle();
  log.answer(4, { cursor: 5, entries: chatEntries([optionsUpdate()], 5) });
  await waitFor(() => {
    expect(screen.queryByRole("button", MODE_TRIGGER)).toBeNull();
  });
  held.answer(optionAnswer(5));
  await settle();

  await frame();
  expect(modeWords()).toEqual([]);
});

it("announces the mode of a pick that succeeds and opens the notice of a later pick that fails", async () => {
  const user = userEvent.setup();
  const log = logOf(MODE_LOG);
  const held = holdPick(log);
  await renderPanel(log);
  await pickMode(user, "Auto");
  await waitFor(() => {
    expect(posts(log)).toHaveLength(1);
  });
  log.replies[`POST ${OPTIONS_PATH}`] = refusalReply(422, {
    kind: "daemon",
    code: "option-refused",
    message: "the agent refused \"default\" for \"mode\"",
  });

  await pickMode(user, "Manual");
  await waitFor(() => {
    expect(notices()).toEqual([expect.objectContaining({ title: "Mode of chat 2 of SAGA-3 did not change." })]);
  });
  expect(modeTrigger().textContent).toBe("Auto mode…");
  held.answer(optionAnswer(5));
  log.answer(4, { cursor: 5, entries: chatEntries([AUTO_LIST], 5) });

  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Auto mode");
  });
  await frame();
  expect(modeWords()).toEqual(["Mode: Auto"]);
});

it("announces the mode that the log changes during a pick that fails", async () => {
  const user = userEvent.setup();
  const log = logOf(MODE_LOG);
  const held = holdPick(log);
  await renderPanel(log);

  await pickMode(user, "Auto");
  log.answer(4, { cursor: 5, entries: chatEntries([modeUpdate("default")], 5) });
  await settle();
  await frame();
  expect(modeWords()).toEqual([]);
  held.answer(refused(400, "malformed-request"));

  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Manual mode");
  });
  await frame();
  expect(modeWords()).toEqual(["Mode: Manual"]);
});

it("announces nothing for a pick that fails with no change of the mode", async () => {
  const user = userEvent.setup();
  const log = logOf(MODE_LOG);
  log.replies[`POST ${OPTIONS_PATH}`] = refused(400, "malformed-request");
  await renderPanel(log);

  await pickMode(user, "Auto");

  await waitFor(() => {
    expect(notices()).toHaveLength(1);
  });
  expect(modeTrigger().textContent).toBe("Accept edits mode");
  await frame();
  expect(modeWords()).toEqual([]);
});

it("announces a change of the mode in the log outside a pick", async () => {
  const log = logOf(MODE_LOG);
  await renderPanel(log);
  await screen.findByRole("button", MODE_TRIGGER);

  log.answer(4, { cursor: 5, entries: chatEntries([modeUpdate("default")], 5) });

  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Manual mode");
  });
  await frame();
  expect(modeWords()).toEqual(["Mode: Manual"]);
});

it("opens the failure notice of a refused pick with the words of the daemon", async () => {
  const user = userEvent.setup();
  const log = logOf(MODE_LOG);
  log.replies[`POST ${OPTIONS_PATH}`] = refusalReply(422, {
    kind: "daemon",
    code: "option-refused",
    message: "the agent of chat 2 of SAGA-3 refused \"auto\" for \"mode\": no auto mode",
  });
  await renderPanel(log);

  await pickMode(user, "Auto");

  await waitFor(() => {
    expect(notices()).toEqual([
      expect.objectContaining({
        form: "failure",
        title: "Mode of chat 2 of SAGA-3 did not change.",
        line: "The daemon refused it, so Mode did not change. Its own words are below.",
        words: ["daemon/option-refused · the agent of chat 2 of SAGA-3 refused \"auto\" for \"mode\": no auto mode"],
      }),
    ]);
  });
});

it("opens the warning notice, with the path of the file, of a pick that the daemon did not save", async () => {
  const user = userEvent.setup();
  const log = logOf(MODE_LOG);
  log.replies[`POST ${OPTIONS_PATH}`] = optionAnswer(4, [
    {
      code: "option-not-saved",
      message: "the value \"auto\" of \"mode\" is not saved as the default of claude: disk full",
      path: "/work/home/.tasma/agent-defaults.json",
    },
  ]);
  await renderPanel(log);

  await pickMode(user, "Auto");

  await waitFor(() => {
    expect(notices()).toEqual([
      expect.objectContaining({
        form: "warning",
        title: "Mode of chat 2 of SAGA-3 changed, but it is not saved.",
        words: [
          "/work/home/.tasma/agent-defaults.json: the value \"auto\" of \"mode\" is not saved as the default of claude: disk full",
        ],
      }),
    ]);
  });
});

it("posts a pick during a turn", async () => {
  const user = userEvent.setup();
  const log = writableLogOf(chatEntries([optionsUpdate(modeOption("acceptEdits")), userMessage("Build.")]), OPTIONS_PATH);
  await renderPanel(log);
  expect(await screen.findByRole("button", { name: "Stop generating" })).toBeTruthy();

  await pickMode(user, "Auto");

  await waitFor(() => {
    expect(posts(log)).toEqual([
      { method: "POST", path: OPTIONS_PATH, body: { configId: "mode", value: "auto", client: CHAT_CLIENT } },
    ]);
  });
});

it("moves focus to the message field when the last option leaves the log with its menu open", async () => {
  const user = userEvent.setup();
  const log = logOf(MODE_LOG);
  await renderPanel(log);
  await openFromKeyboard(user, MODE_TRIGGER, "Mode");

  log.answer(4, { cursor: 5, entries: chatEntries([optionsUpdate()], 5) });

  await waitFor(() => {
    expect(document.activeElement).toBe(composer());
  });
});

it("shows a mode option with the id constructor", async () => {
  await renderPanel(logOf(chatEntries([optionsUpdate({ ...modeOption("auto"), id: "constructor" })])));

  expect(await screen.findByRole("button", { name: "Auto mode" })).toBeTruthy();
});

it("keeps the newer of two picks whose answers come in the wrong order", async () => {
  const user = userEvent.setup();
  const log = logOf(MODE_LOG);
  const first = holdPick(log);
  await renderPanel(log);
  await pickMode(user, "Auto");
  await waitFor(() => {
    expect(posts(log)).toHaveLength(1);
  });
  const second = holdPick(log);
  await pickMode(user, "Manual");
  await waitFor(() => {
    expect(posts(log)).toHaveLength(2);
  });

  second.answer(optionAnswer(6));
  await settle();
  first.answer(optionAnswer(5));
  await settle();
  log.answer(4, { cursor: 5, entries: chatEntries([AUTO_LIST], 5) });
  await settle();
  expect(modeTrigger().textContent).toBe("Manual mode…");

  log.answer(5, { cursor: 6, entries: chatEntries([modeUpdate("default")], 6) });

  await waitFor(() => {
    expect(modeTrigger().textContent).toBe("Manual mode");
  });
  await frame();
  expect(modeWords()).toEqual(["Mode: Manual"]);
});

describe("the model picker", () => {
  /** A turn that ended, after the first list of the options, in Accept edits on the default model. */
  const MODEL_LOG = chatEntries([
    optionsUpdate(modelOption("default"), modeOption("acceptEdits")),
    userMessage("Build."),
    textChunk("Built."),
    turnEnd(),
  ]);

  /** The values in the triggers of the picker line of the composer, in their order. */
  async function pickerValues(): Promise<string[]> {
    const line = (await screen.findByRole("button", MODEL_TRIGGER)).closest("[data-picker-line]")!;
    return within(line as HTMLElement).getAllByRole("button").map((trigger) => trigger.textContent);
  }

  function optionWords(): string[] {
    return spoken().filter((words) => words.startsWith("Mode:") || words.startsWith("Model:"));
  }

  const OPTION_REFUSED = refusalReply(422, { kind: "daemon", code: "option-refused", message: "the agent refused the value" });

  it("shows Mode, then Model, in one picker line of a task chat", async () => {
    await renderPanel(logOf(MODEL_LOG));

    expect(await pickerValues()).toEqual(["Accept edits mode", "Default"]);
    expect(screen.getByRole("button", { name: "Model: Default" })).toBe(modelTrigger());
    expect(composer().closest("form")?.contains(modelTrigger())).toBe(true);
  });

  it("shows Mode, then Model, in one picker line of a project chat", async () => {
    const record = successReply(projectChatRecord({ seq: MODEL_LOG.length }));
    const log = stubChatLog({ [projectChatPath()]: record }, projectEventsPath);
    log.serve(0, { cursor: MODEL_LOG.length, entries: [...MODEL_LOG] });

    await renderPanel(log, { host: <ChatBody tag="SAGA" task={undefined} chat={2} headingRef={{ current: null }} /> });

    expect(await pickerValues()).toEqual(["Accept edits mode", "Default"]);
  });

  it("shows only Model for a log with only a model option", async () => {
    await renderPanel(logOf(chatEntries([optionsUpdate(modelOption("default"))])));

    expect(await pickerValues()).toEqual(["Default"]);
    expect(screen.queryByRole("button", MODE_TRIGGER)).toBeNull();
  });

  it("offers the models of the agent with their descriptions", async () => {
    const user = userEvent.setup();
    await renderPanel(logOf(MODEL_LOG));

    await user.click(await screen.findByRole("button", MODEL_TRIGGER));

    const menu = await screen.findByRole("menu", { name: "Model" });
    expect(within(menu).getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual([
      "DefaultModel A",
      "Model BThe larger model",
      "Model CThe smaller model",
    ]);
  });

  it("posts a pick of the model, shows its wait in the Model trigger alone, and announces the model one time", async () => {
    const user = userEvent.setup();
    const log = logOf(MODEL_LOG);
    const held = holdPick(log);
    await renderPanel(log);

    await pickModel(user, "Model B");

    await waitFor(() => {
      expect(posts(log)).toEqual([
        { method: "POST", path: OPTIONS_PATH, body: { configId: "model", value: "model-b", client: CHAT_CLIENT } },
      ]);
    });
    expect(modelTrigger().textContent).toBe("Model B…");
    expect(modeTrigger().textContent).toBe("Accept edits mode");
    held.answer(optionAnswer(5));
    log.answer(4, { cursor: 5, entries: chatEntries([optionsUpdate(modelOption("model-b"), modeOption("acceptEdits"))], 5) });

    await waitFor(() => {
      expect(modelTrigger().textContent).toBe("Model B");
    });
    await frame();
    expect(optionWords()).toEqual(["Model: Model B"]);
  });

  it("keeps a picked model while a later mode pick has a higher seq", async () => {
    const user = userEvent.setup();
    const log = logOf(MODEL_LOG);
    const model = holdPick(log);
    await renderPanel(log);
    await screen.findByRole("button", MODEL_TRIGGER);
    const seen = watchTrigger(MODEL_TRIGGER);

    await pickModel(user, "Model B");
    await waitFor(() => {
      expect(posts(log)).toHaveLength(1);
    });
    model.answer(optionAnswer(10));
    await settle();
    const mode = holdPick(log);
    await pickMode(user, "Auto");
    await waitFor(() => {
      expect(posts(log)).toHaveLength(2);
    });
    mode.answer(optionAnswer(12));
    await settle();
    const usage = agentUpdate({ sessionUpdate: "usage_update", used: 9 });
    log.answer(4, { cursor: 9, entries: chatEntries([usage, usage, usage, usage, usage], 5) });
    await settle();

    expect(modelTrigger().textContent).toBe("Model B…");
    expect(modeTrigger().textContent).toBe("Auto mode…");

    log.answer(9, {
      cursor: 12,
      entries: chatEntries([
        optionsUpdate(modelOption("model-b"), modeOption("acceptEdits")),
        usage,
        optionsUpdate(modelOption("model-b"), modeOption("auto")),
      ], 10),
    });

    await waitFor(() => {
      expect(modeTrigger().textContent).toBe("Auto mode");
    });
    expect(seen).toEqual(["Default", "Model B…", "Model B"]);
    await frame();
    expect(optionWords()).toEqual(["Mode: Auto", "Model: Model B"]);
  });

  it("opens the failure notice of a refused model pick with the name Model", async () => {
    const user = userEvent.setup();
    const log = logOf(MODEL_LOG);
    log.replies[`POST ${OPTIONS_PATH}`] = OPTION_REFUSED;
    await renderPanel(log);

    await pickModel(user, "Model B");

    await waitFor(() => {
      expect(notices()).toEqual([
        expect.objectContaining({ form: "failure", title: "Model of chat 2 of SAGA-3 did not change." }),
      ]);
    });
    expect(modelTrigger().textContent).toBe("Default");
  });

  it("keeps the failure notice of a refused mode pick open after a model pick succeeds", async () => {
    const user = userEvent.setup();
    const log = logOf(MODEL_LOG);
    log.replies[`POST ${OPTIONS_PATH}`] = OPTION_REFUSED;
    await renderPanel(log);
    await pickMode(user, "Auto");
    await waitFor(() => {
      expect(notices()).toHaveLength(1);
    });
    log.replies[`POST ${OPTIONS_PATH}`] = optionAnswer(5);

    await pickModel(user, "Model B");
    await waitFor(() => {
      expect(posts(log)).toHaveLength(2);
    });
    await settle();

    expect(notices()).toEqual([expect.objectContaining({ title: "Mode of chat 2 of SAGA-3 did not change." })]);
  });

  it("moves focus to the Mode picker before it when the model option leaves the log with its menu open", async () => {
    const user = userEvent.setup();
    const log = logOf(MODEL_LOG);
    await renderPanel(log);
    await openFromKeyboard(user, MODEL_TRIGGER, "Model");

    log.answer(4, { cursor: 5, entries: chatEntries([optionsUpdate(modeOption("acceptEdits"))], 5) });

    await waitFor(() => {
      expect(document.activeElement).toBe(modeTrigger());
    });
    expect(modeTrigger().textContent).toBe("Accept edits mode");
  });

  it("closes an open Model menu whose list changes and gives the focus to its trigger", async () => {
    const user = userEvent.setup();
    const log = logOf(MODEL_LOG);
    await renderPanel(log);
    await openFromKeyboard(user, MODEL_TRIGGER, "Model");
    const twoModels = MODEL_VALUES.slice(0, 2);

    log.answer(4, { cursor: 5, entries: chatEntries([optionsUpdate(modelOption("default", twoModels), modeOption("acceptEdits"))], 5) });

    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(modelTrigger());
    });
  });
});

describe("the effort picker", () => {
  /** A turn that ended, after the first list of the options, in Auto mode on the default model with high effort. */
  const EFFORT_LOG = chatEntries([
    optionsUpdate(modeOption("auto"), modelOption("default"), effortOption("high")),
    userMessage("Build."),
    textChunk("Built."),
    turnEnd(),
  ]);

  const MODEL_ONLY_LOG = chatEntries([optionsUpdate(modelOption("default"))]);

  const EFFORT_TRIGGER = { name: / effort…?$|^Effort, loading$/ };

  function effortTrigger(): HTMLElement {
    return screen.getByRole("button", EFFORT_TRIGGER);
  }

  /** The accessible name of each trigger of the picker line, in its order. */
  function lineNames(): (string | null)[] {
    const line = modelTrigger().closest<HTMLElement>("[data-picker-line]")!;
    return within(line).getAllByRole("button").map((trigger) => trigger.getAttribute("aria-label"));
  }

  async function focusTrigger(name: { name: RegExp | string }): Promise<HTMLElement> {
    const trigger = await screen.findByRole("button", name);
    act(() => {
      trigger.focus();
    });
    return trigger;
  }

  it("shows the Effort picker of a Claude list, with the values of the agent in a menu named Effort", async () => {
    const user = userEvent.setup();
    await renderPanel(logOf(EFFORT_LOG));

    await user.click(await screen.findByRole("button", { name: "High effort" }));

    const menu = await screen.findByRole("menu", { name: "Effort" });
    expect(within(menu).getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual(["Low", "High"]);
  });

  it("shows the Effort picker of a Codex list, named by the picker and not by the name that Codex sends", async () => {
    const user = userEvent.setup();
    await renderPanel(logOf(chatEntries([optionsUpdate(modelOption("default"), codexEffortOption("medium"))]), { agent: "codex" }));

    await user.click(await screen.findByRole("button", { name: "Medium effort" }));

    const menu = await screen.findByRole("menu", { name: "Effort" });
    expect(within(menu).getAllByRole("menuitemradio").map((item) => item.textContent))
      .toEqual(["LowShort reasoning", "MediumSome reasoning", "HighLong reasoning"]);
  });

  it.each([
    ["Claude", EFFORT_LOG, {}, "effort", "Low"],
    ["Codex", chatEntries([optionsUpdate(modelOption("default"), codexEffortOption("medium"))]), { agent: "codex" } as const, "reasoning_effort", "Low"],
  ])("posts an effort pick of %s with the option id of the agent, and shows its wait", async (_agent, entries, fields, configId, name) => {
    const user = userEvent.setup();
    const log = logOf(entries, fields);
    holdPick(log);
    await renderPanel(log);

    await user.click(await screen.findByRole("button", EFFORT_TRIGGER));
    await user.click(await screen.findByRole("menuitemradio", { name }));

    await waitFor(() => {
      expect(posts(log)).toEqual([
        { method: "POST", path: OPTIONS_PATH, body: { configId, value: "low", client: CHAT_CLIENT } },
      ]);
    });
    expect(effortTrigger().textContent).toBe("Low effort…");
  });

  it("opens the failure notice of a refused Codex effort pick with the name Effort", async () => {
    const user = userEvent.setup();
    const log = logOf(chatEntries([optionsUpdate(modelOption("default"), codexEffortOption("medium"))]), { agent: "codex" });
    log.replies[`POST ${OPTIONS_PATH}`] = refused(400, "malformed-request");
    await renderPanel(log);

    await user.click(await screen.findByRole("button", EFFORT_TRIGGER));
    await user.click(await screen.findByRole("menuitemradio", { name: "High" }));

    await waitFor(() => {
      expect(notices()).toEqual([expect.objectContaining({ title: "Effort of chat 2 of SAGA-3 did not change." })]);
    });
  });

  it("loads in the same element from a model pick until the log has its answer, which keeps the focus", async () => {
    const user = userEvent.setup();
    const log = logOf(EFFORT_LOG);
    const held = holdPick(log);
    await renderPanel(log);
    const effort = await screen.findByRole("button", { name: "High effort" });

    await pickModel(user, "Model B");

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Effort, loading" })).toBe(effort);
    });
    expect(effort.getAttribute("aria-disabled")).toBe("true");
    expect(lineNames()).toEqual(["Auto mode", "Model: Model B…", "Effort, loading"]);
    act(() => {
      effort.focus();
    });
    held.answer(optionAnswer(5));
    await settle();
    expect(effortTrigger().getAttribute("aria-label")).toBe("Effort, loading");

    log.answer(4, { cursor: 5, entries: chatEntries([optionsUpdate(modeOption("auto"), modelOption("model-b"), effortOption("low"))], 5) });

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Low effort" })).toBe(effort);
    });
    expect(document.activeElement).toBe(effort);
    await frame();
    expect(spoken().filter((words) => /^(Model|Effort)/.test(words))).toEqual(["Model: Model B", "Effort: Low"]);
  });

  it("loads after a model pick in a chat with no Effort picker, and leaves with no words when the new model has no effort", async () => {
    const user = userEvent.setup();
    const log = logOf(MODEL_ONLY_LOG);
    const held = holdPick(log);
    await renderPanel(log);
    await screen.findByRole("button", MODEL_TRIGGER);

    await pickModel(user, "Model B");
    await waitFor(() => {
      expect(lineNames()).toEqual(["Model: Model B…", "Effort, loading"]);
    });
    held.answer(optionAnswer(2));
    log.answer(1, { cursor: 2, entries: chatEntries([optionsUpdate(modelOption("model-b"))], 2) });

    await waitFor(() => {
      expect(lineNames()).toEqual(["Model: Model B"]);
    });
    await frame();
    expect(spoken().filter((words) => /^(Model|Effort)/.test(words))).toEqual(["Model: Model B"]);
  });

  it("shows the old list again when the model pick fails", async () => {
    const user = userEvent.setup();
    const log = logOf(EFFORT_LOG);
    const held = holdPick(log);
    await renderPanel(log);

    await pickModel(user, "Model B");
    await screen.findByRole("button", { name: "Effort, loading" });
    held.answer(refused(400, "malformed-request"));

    expect(await screen.findByRole("button", { name: "High effort" })).toBe(effortTrigger());
    expect(lineNames()).toEqual(["Auto mode", "Model: Default", "High effort"]);
  });

  it("does not load for a model change that comes from the log alone", async () => {
    const log = logOf(EFFORT_LOG);
    await renderPanel(log);
    await screen.findByRole("button", { name: "High effort" });
    const seen = watchTrigger(EFFORT_TRIGGER);

    log.answer(4, { cursor: 5, entries: chatEntries([optionsUpdate(modeOption("auto"), modelOption("model-b"), effortOption("low"))], 5) });

    await waitFor(() => {
      expect(effortTrigger().textContent).toBe("Low effort");
    });
    expect(seen).toEqual(["High effort", "Low effort"]);
  });

  it("gives the focus of an Effort picker that leaves to the Model picker before it", async () => {
    const log = logOf(EFFORT_LOG);
    await renderPanel(log);
    await focusTrigger({ name: "High effort" });

    log.answer(4, { cursor: 5, entries: chatEntries([optionsUpdate(modeOption("auto"), modelOption("model-c"))], 5) });

    await waitFor(() => {
      expect(document.activeElement).toBe(modelTrigger());
    });
  });

  it("gives the focus of an Effort picker that leaves with its menu open to the Model picker before it", async () => {
    const user = userEvent.setup();
    const log = logOf(EFFORT_LOG);
    await renderPanel(log);
    await openFromKeyboard(user, { name: "High effort" }, "Effort");

    log.answer(4, { cursor: 5, entries: chatEntries([optionsUpdate(modeOption("auto"), modelOption("model-c"))], 5) });

    await waitFor(() => {
      expect(document.activeElement).toBe(modelTrigger());
    });
  });

  it.each([
    ["trigger", async () => { await focusTrigger({ name: "High effort" }); }],
    ["menu", async () => { await openFromKeyboard(userEvent.setup(), { name: "High effort" }, "Effort"); }],
  ])("gives the focus of the %s of an Effort picker that leaves at the end of a turn to the Model picker", async (_case, focus) => {
    const log = logOf(chatEntries([optionsUpdate(modelOption("default"), effortOption("high")), userMessage("Build.")]));
    await renderPanel(log);
    await focus();

    log.answer(2, { cursor: 4, entries: chatEntries([optionsUpdate(modelOption("model-c")), turnEnd()], 3) });

    await waitFor(() => {
      expect(composerButtons()).toEqual(["Send message"]);
    });
    expect(document.activeElement).toBe(modelTrigger());
  });

  it("gives the focus of a Mode picker that leaves to the Model picker that takes its place", async () => {
    const log = logOf(EFFORT_LOG);
    await renderPanel(log);
    await focusTrigger({ name: "Auto mode" });

    log.answer(4, { cursor: 5, entries: chatEntries([optionsUpdate(modelOption("default"), effortOption("high"))], 5) });

    await waitFor(() => {
      expect(document.activeElement).toBe(modelTrigger());
    });
  });

  it("gives the focus of the last picker that leaves to the message field", async () => {
    const log = logOf(chatEntries([optionsUpdate(effortOption("high"))]));
    await renderPanel(log);
    await focusTrigger({ name: "High effort" });

    log.answer(1, { cursor: 2, entries: chatEntries([optionsUpdate()], 2) });

    await waitFor(() => {
      expect(document.activeElement).toBe(composer());
    });
  });
});

describe("the keys of the pickers", () => {
  /** A turn that ended, after the first list of the options, in Auto mode on the default model with high effort. */
  const KEYS_LOG = chatEntries([
    optionsUpdate(modeOption("auto"), modelOption("default"), effortOption("high")),
    userMessage("Build."),
    textChunk("Built."),
    turnEnd(),
  ]);

  const EFFORT_TRIGGER = { name: / effort…?$|^Effort, loading$/ };

  beforeEach(() => {
    stubHitTest(() => null);
  });

  it.each([
    ["M", "Mode", "Auto"],
    ["I", "Model", "Default"],
    ["E", "Effort", "High"],
  ])("open with %s the menu %s of a task chat from the message field, and Escape gives the field back", async (letter, name, item) => {
    const user = userEvent.setup();
    await renderPanel(logOf(KEYS_LOG));
    focusOn(await findComposer());

    expect(pressPickerKey(letter)).toBe(false);
    await focusedInMenu(name, item);
    await user.keyboard("{Escape}");

    await menuClosed();
    expect(document.activeElement).toBe(composer());
  });

  it("open a menu of a project chat from a message of the history, and give the focus back to it", async () => {
    const user = userEvent.setup();
    const record = successReply(projectChatRecord({ seq: KEYS_LOG.length }));
    const log = stubChatLog({ [projectChatPath()]: record }, projectEventsPath);
    log.serve(0, { cursor: KEYS_LOG.length, entries: [...KEYS_LOG] });
    await renderPanel(log, { host: <ChatBody tag="SAGA" task={undefined} chat={2} headingRef={{ current: null }} /> });
    const copy = (await within(await screen.findByRole("log")).findAllByRole("button", { name: "Copy" }))[0]!;
    focusOn(copy);

    pressPickerKey("I");
    await focusedInMenu("Model", "Default");
    await user.keyboard("{Escape}");

    await menuClosed();
    expect(document.activeElement).toBe(copy);
  });

  it("say that the Effort picker loads after a model pick, and leave the press and the focus in place", async () => {
    const user = userEvent.setup();
    const log = logOf(KEYS_LOG);
    holdPick(log);
    await renderPanel(log);
    await pickModel(user, "Model B");
    await screen.findByRole("button", { name: "Effort, loading" });
    focusOn(composer());

    expect(pressPickerKey("E")).toBe(true);
    await frame();

    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(composer());
    expect(spoken()).toContain("Effort is loading");
  });

  it("give the focus back to the Effort picker after a model pick, and to the Model picker when the new model has no effort", async () => {
    const user = userEvent.setup();
    const log = logOf(KEYS_LOG);
    const held = holdPick(log);
    await renderPanel(log);
    const effort = await screen.findByRole("button", { name: "High effort" });
    focusOn(effort);

    pressPickerKey("I");
    await focusedInMenu("Model", "Default");
    await user.click(screen.getByRole("menuitemradio", { name: "Model B" }));
    await menuClosed();

    await waitFor(() => {
      expect(document.activeElement).toBe(effort);
    });
    expect(effort.getAttribute("aria-label")).toBe("Effort, loading");
    held.answer(optionAnswer(5));
    log.answer(4, { cursor: 5, entries: chatEntries([optionsUpdate(modeOption("auto"), modelOption("model-b"))], 5) });

    await waitFor(() => {
      expect(screen.queryByRole("button", EFFORT_TRIGGER)).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(modelTrigger());
    });
  });
});
