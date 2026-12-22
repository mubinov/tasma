import type { AgentSetup, ChatAgent, TransportReply } from "@tasma/protocol";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CHAT_CLIENT } from "../../src/api/mutations";
import { useChatDraftStore } from "../../src/store/chat-drafts";
import { useNoticeStore } from "../../src/store/notices";
import { useUiStore } from "../../src/store/ui";
import { START_ANSWER, START_POST, startDaemon, stubLayout, type DashboardStub } from "../dashboard-fixtures";
import { codexEffortOption, modelOption, modeOption } from "../chat-fixtures";
import { heldBack, refusalReply, setupStatus, startOf, stubHitTest, stubThreadDom, successReply } from "../helpers";
import {
  CLAUDE_COMMANDS,
  field,
  isDocked,
  listbox,
  liveRegion,
  open,
  pickValue,
  posts,
  PROJECT_TRIGGER,
  region,
  rowTexts,
  sendButton,
  startBody,
  trigger,
  viewHeading,
  waiting,
  WITH_PROJECT,
  words,
} from "../new-chat-fixtures";
import { focusedInMenu, menuClosed, pressPickerKey } from "../picker-keys";
import { frame } from "../setup/notice-store";

beforeEach(() => {
  stubThreadDom();
  stubLayout();
  useUiStore.setState({ lastChatProject: null, startedChat: null, chatStartWatch: null, arrivalWords: null });
  useChatDraftStore.setState({ drafts: new Map() });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function findTrigger(name: RegExp | string): Promise<HTMLElement> {
  return within(region()).findByRole("button", { name });
}

describe("the Mode, Model and Effort pickers", () => {
  const OPTIONS_PATH = "/agents/claude/options";

  const MODE = {
    id: "mode",
    name: "Mode",
    category: "mode",
    type: "select",
    currentValue: "auto",
    options: [
      { value: "default", name: "Manual" },
      { value: "acceptEdits", name: "Accept edits" },
      { value: "plan", name: "Plan" },
      { value: "auto", name: "Auto" },
      { value: "bypassPermissions", name: "Bypass permissions" },
    ],
  };

  const MODEL = {
    id: "model",
    name: "Model",
    category: "model",
    type: "select",
    currentValue: "small",
    options: [{ value: "small", name: "Small" }, { value: "large", name: "Large" }],
  };

  /** The model list after a change that drops Large. */
  const NO_LARGE = { ...MODEL, options: [{ value: "small", name: "Small" }, { value: "medium", name: "Medium" }] };

  const CHANGED = { kind: "agent-options", agent: "claude" } as const;

  const REFUSED = refusalReply(409, { kind: "daemon", code: "project-has-no-folder", message: "SAGA has no folder" });

  /** `efforts` gives the effort option of each model by model id. */
  function listReply(options: readonly object[] = [MODEL, MODE], efforts?: Record<string, object | null>) {
    const learned = efforts && { efforts: Object.entries(efforts).map(([model, option]) => ({ model, option })) };
    return successReply({ agent: "claude", options, updated: "2026-01-01T00:00:00.000Z", ...learned });
  }

  function noOptionTriggers(): boolean {
    return within(region()).queryByRole("button", { name: / mode…?$|^Model: / }) === null;
  }

  async function withList(path = WITH_PROJECT, replies: Record<string, TransportReply | Promise<TransportReply>> = {}) {
    const opened = await open(path, startDaemon({ [OPTIONS_PATH]: listReply(), ...replies }));
    await findTrigger("Model: Small");
    return opened;
  }

  async function changeList(stub: DashboardStub, reply: TransportReply): Promise<void> {
    const reads = stub.readsOf(OPTIONS_PATH);
    stub.replies[OPTIONS_PATH] = reply;
    await stub.send([CHANGED]);
    await waitFor(() => {
      expect(stub.readsOf(OPTIONS_PATH)).toBe(reads + 1);
    });
  }

  async function settled(stub: DashboardStub): Promise<void> {
    await waitFor(() => {
      expect(stub.paths).toContain(OPTIONS_PATH);
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
  }

  async function mountAgain(router: Awaited<ReturnType<typeof open>>["router"]) {
    await act(async () => {
      await router.navigate({ to: "/settings" });
    });
    await act(async () => {
      await router.navigate({ to: "/", search: { new: "1", project: "SAGA" } });
    });
  }

  async function refuse(answer: (reply: TransportReply) => void) {
    await act(async () => {
      answer(REFUSED);
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(field().value).toBe("Plan the release");
    });
  }

  it("shows Project, Mode and Model in this order, each with its start value, and offers no Plan", async () => {
    const { user } = await withList();

    const project = trigger();
    const mode = trigger("Auto mode");
    const model = trigger("Model: Small");
    expect(project.compareDocumentPosition(mode) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(mode.compareDocumentPosition(model) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await user.click(mode);
    const menu = await screen.findByRole("menu", { name: "Mode" });
    expect(within(menu).getAllByRole("menuitemradio").map((item) => item.textContent))
      .toEqual(["Manual", "Accept edits", "Auto", "Bypass permissions"]);
  });

  it.each([
    ["an empty list", listReply([])],
    ["a first read that fails", refusalReply(500, { kind: "daemon", code: "internal", message: "the disk is full" })],
  ])("shows Project alone with %s, and a start works", async (_case, reply) => {
    const { user, stub } = await open(WITH_PROJECT, startDaemon({ [OPTIONS_PATH]: reply }));
    await settled(stub);

    expect(noOptionTriggers()).toBe(true);
    await user.type(field(), "Plan the release{Enter}");
    await waitFor(() => {
      expect(startBody(stub)).toEqual({ text: "Plan the release", client: CHAT_CLIENT });
    });
  });

  it("shows Project alone while no read has given a list", async () => {
    const { reply } = heldBack();
    const { stub } = await open(WITH_PROJECT, startDaemon({ [OPTIONS_PATH]: reply }));
    await settled(stub);

    expect(noOptionTriggers()).toBe(true);
  });

  it("keeps the list and the picks when a later read fails", async () => {
    const { user, stub } = await withList();
    await pickValue(user, /^Model: /, "Large");

    await changeList(stub, refusalReply(500, { kind: "daemon", code: "internal", message: "the disk is full" }));
    await settled(stub);

    expect(trigger("Model: Large")).toBeTruthy();
    expect(trigger("Auto mode")).toBeTruthy();
  });

  it("shows a pick in the trigger and sends only the changed values", async () => {
    const { user, stub } = await withList();

    await pickValue(user, /^Model: /, "Large");
    expect(document.activeElement).toBe(trigger("Model: Large"));
    await user.type(field(), "Plan the release{Enter}");

    await waitFor(() => {
      expect(startBody(stub)).toEqual({ text: "Plan the release", client: CHAT_CLIENT, options: { model: "large" } });
    });
  });

  it("sends no options after a pick of the start value", async () => {
    const { user, stub } = await withList();

    await pickValue(user, /^Model: /, "Large");
    await pickValue(user, /^Model: /, "Small");
    await user.type(field(), "Plan the release{Enter}");

    await waitFor(() => {
      expect(startBody(stub)).toEqual({ text: "Plan the release", client: CHAT_CLIENT });
    });
    expect(startBody(stub)).not.toHaveProperty("options");
  });

  it("keeps a pick after a change of the project", async () => {
    const { user, stub } = await withList("/?new=1&project=ACME");

    await pickValue(user, / mode…?$/, "Accept edits");
    await pickValue(user, PROJECT_TRIGGER, "Saga SAGA");
    expect(trigger("Accept edits mode")).toBeTruthy();
    await user.type(field(), "Plan the release{Enter}");

    await waitFor(() => {
      expect(startBody(stub)).toEqual({ text: "Plan the release", client: CHAT_CLIENT, options: { mode: "acceptEdits" } });
    });
  });

  it("keeps an offered pick at a change of the list, drops another and says the dropped pick one time", async () => {
    const { user, stub } = await withList();
    await pickValue(user, /^Model: /, "Large");
    await pickValue(user, / mode…?$/, "Accept edits");

    await changeList(stub, listReply([NO_LARGE, MODE]));
    await findTrigger("Model: Small");
    await frame();

    expect(trigger("Accept edits mode")).toBeTruthy();
    expect(words("Large is not offered anymore. Model: Small.")).toHaveLength(1);
    await user.type(field(), "Plan the release{Enter}");
    await waitFor(() => {
      expect(startBody(stub)).toEqual({ text: "Plan the release", client: CHAT_CLIENT, options: { mode: "acceptEdits" } });
    });
  });

  it("says a dropped pick one time also when the composer docks for the wait after it", async () => {
    const { reply } = heldBack();
    const { user, stub } = await withList(WITH_PROJECT, { [START_POST]: reply });
    await pickValue(user, /^Model: /, "Large");
    await changeList(stub, listReply([NO_LARGE, MODE]));
    await findTrigger("Model: Small");
    await frame();

    await user.type(field(), "Plan the release{Enter}");
    await waitFor(() => {
      expect(isDocked()).toBe(true);
    });
    await frame();

    expect(words("Large is not offered anymore. Model: Small.")).toHaveLength(1);
  });

  it("moves the focus to the picker before it, and then says a dropped pick whose picker had the focus", async () => {
    const line = "Model is not offered anymore.";
    const { user, stub } = await withList();
    await pickValue(user, /^Model: /, "Large");
    expect(document.activeElement).toBe(trigger("Model: Large"));
    const focusAtWords: (Element | null)[] = [];
    const unsubscribe = useNoticeStore.subscribe(({ announced }) => {
      if (focusAtWords.length === 0 && announced.some((one) => one.words === line)) {
        focusAtWords.push(document.activeElement);
      }
    });

    await changeList(stub, listReply([MODE]));
    await waitFor(() => {
      expect(noOptionTriggers()).toBe(false);
      expect(within(region()).queryByRole("button", { name: /^Model: / })).toBeNull();
    });
    await frame();
    unsubscribe();

    expect(document.activeElement).toBe(trigger("Auto mode"));
    expect(focusAtWords).toEqual([trigger("Auto mode")]);
    expect(words(line)).toHaveLength(1);
  });

  it("keeps the focus in the message field and says the opening one time when the list comes after the view opens", async () => {
    const { reply, answer } = heldBack();
    await open(WITH_PROJECT, startDaemon({ [OPTIONS_PATH]: reply }));
    expect(document.activeElement).toBe(field());

    await act(async () => {
      answer(listReply());
      await Promise.resolve();
    });
    await findTrigger("Model: Small");
    await frame();

    expect(document.activeElement).toBe(field());
    expect(words("New chat in SAGA")).toHaveLength(1);
  });

  describe("their keys", () => {
    beforeEach(() => {
      stubHitTest(() => null);
    });

    it("are on the Mode and Model triggers, and not on the Project trigger", async () => {
      await withList();

      expect(trigger("Auto mode").getAttribute("aria-keyshortcuts")).toBe("Meta+Shift+M");
      expect(trigger("Model: Small").getAttribute("aria-keyshortcuts")).toBe("Meta+Shift+I");
      expect(trigger().hasAttribute("aria-keyshortcuts")).toBe(false);
    });

    it("open Mode and Model from the message field and give the field back, and leave the Effort key to the page with no Effort picker", async () => {
      const { user } = await withList();
      expect(document.activeElement).toBe(field());

      expect(pressPickerKey("M")).toBe(false);
      await focusedInMenu("Mode", "Auto");
      await user.keyboard("{Escape}");
      await menuClosed();
      expect(document.activeElement).toBe(field());

      expect(pressPickerKey("I")).toBe(false);
      await focusedInMenu("Model", "Small");
      await user.keyboard("{ArrowDown}{Enter}");
      await menuClosed();
      expect(document.activeElement).toBe(field());
      expect(trigger("Model: Large")).toBeTruthy();

      expect(pressPickerKey("E")).toBe(true);
      expect(screen.queryByRole("menu")).toBeNull();
      expect(document.activeElement).toBe(field());
    });

    it("take over the Project menu that its trigger opened, and give the focus back to the Project trigger", async () => {
      const { user } = await withList();
      await user.click(trigger());
      await screen.findByRole("menu", { name: "Project" });

      expect(pressPickerKey("M")).toBe(false);
      await focusedInMenu("Mode", "Auto");
      await user.keyboard("{Escape}");

      await menuClosed();
      expect(document.activeElement).toBe(trigger());
    });

    it("after a pick, give the focus to the picker in the place of a trigger that left while the menu was open", async () => {
      const { user, stub } = await withList();
      act(() => {
        trigger("Auto mode").focus();
      });
      pressPickerKey("I");
      await focusedInMenu("Model", "Small");

      await changeList(stub, listReply([MODEL]));
      await waitFor(() => {
        expect(within(region()).queryByRole("button", { name: / mode$/ })).toBeNull();
      });
      await user.click(screen.getByRole("menuitemradio", { name: "Large" }));
      await menuClosed();

      await waitFor(() => {
        expect(document.activeElement).toBe(trigger("Model: Large"));
      });
    });
  });

  describe("the Effort picker", () => {
    /** The models of the effort tests: Tiny sends no effort option. */
    const MODELS = {
      ...MODEL,
      options: [{ value: "small", name: "Small" }, { value: "large", name: "Large" }, { value: "tiny", name: "Tiny" }],
    };

    function effort(current: string, values: readonly string[]) {
      const names: Record<string, string> = { low: "Low", high: "High", max: "Max" };
      return {
        id: "effort",
        name: "Effort",
        category: "thought_level",
        type: "select",
        currentValue: current,
        options: values.map((value) => ({ value, name: names[value] })),
      };
    }

    const SMALL = effort("low", ["low", "high"]);

    const EFFORTS = { small: SMALL, large: effort("high", ["low", "high", "max"]), tiny: null };

    function effortReply(start = SMALL, efforts: Record<string, object | null> = EFFORTS) {
      return listReply([MODELS, MODE, start], efforts);
    }

    async function withEffort(replies: Record<string, TransportReply | Promise<TransportReply>> = {}) {
      const opened = await open(WITH_PROJECT, startDaemon({ [OPTIONS_PATH]: effortReply(), ...replies }));
      await findTrigger("Low effort");
      return opened;
    }

    function noEffortTrigger(): boolean {
      return within(region()).queryByRole("button", { name: / effort$/ }) === null;
    }

    it("shows Effort after Model with the effort of the start model, and offers its values", async () => {
      const { user } = await withEffort();

      const effortTrigger = trigger("Low effort");
      expect(trigger("Model: Small").compareDocumentPosition(effortTrigger) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(effortTrigger.getAttribute("aria-keyshortcuts")).toBe("Meta+Shift+E");
      await user.click(effortTrigger);
      const menu = await screen.findByRole("menu", { name: "Effort" });
      expect(within(menu).getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual(["Low", "High"]);
    });

    it("changes the Effort picker at a model pick and says the effort, and the start sends the model alone", async () => {
      const { user, stub } = await withEffort();

      await pickValue(user, /^Model: /, "Large");
      await frame();

      expect(trigger("High effort")).toBeTruthy();
      expect(words("Effort: High.")).toHaveLength(1);
      await user.click(trigger("High effort"));
      const menu = await screen.findByRole("menu", { name: "Effort" });
      expect(within(menu).getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual(["Low", "High", "Max"]);
      await user.keyboard("{Escape}");
      await user.type(field(), "Plan the release{Enter}");
      await waitFor(() => {
        expect(startBody(stub)).toEqual({ text: "Plan the release", client: CHAT_CLIENT, options: { model: "large" } });
      });
    });

    it("removes the Effort picker at a pick of a model with no effort, says it one time, and the chat starts", async () => {
      const { user, stub } = await withEffort();

      await pickValue(user, /^Model: /, "Tiny");
      await frame();

      expect(noEffortTrigger()).toBe(true);
      expect(words("Effort is not offered anymore.")).toHaveLength(1);
      await user.type(field(), "Plan the release{Enter}");
      await waitFor(() => {
        expect(startBody(stub)).toEqual({ text: "Plan the release", client: CHAT_CLIENT, options: { model: "tiny" } });
      });
    });

    it("sends a picked effort, also when it is the shown value", async () => {
      const { user, stub } = await withEffort();

      await pickValue(user, / effort$/, "Low");
      await user.type(field(), "Plan the release{Enter}");

      await waitFor(() => {
        expect(startBody(stub)).toEqual({ text: "Plan the release", client: CHAT_CLIENT, options: { effort: "low" } });
      });
    });

    it("drops a picked effort that the picked model does not offer, and says it", async () => {
      const { user, stub } = await withEffort();
      await pickValue(user, /^Model: /, "Large");
      await pickValue(user, / effort$/, "Max");

      await pickValue(user, /^Model: /, "Small");
      await frame();

      expect(trigger("Low effort")).toBeTruthy();
      expect(words("Max is not offered anymore. Effort: Low.")).toHaveLength(1);
      await user.type(field(), "Plan the release{Enter}");
      await waitFor(() => {
        expect(startBody(stub)).toEqual({ text: "Plan the release", client: CHAT_CLIENT });
      });
    });

    it("gives the focus of an Effort trigger that a new list removes to the Model trigger before it", async () => {
      const { stub } = await withEffort();
      act(() => {
        trigger("Low effort").focus();
      });

      await changeList(stub, listReply([MODELS, MODE], { ...EFFORTS, small: null }));

      await waitFor(() => {
        expect(noEffortTrigger()).toBe(true);
      });
      expect(document.activeElement).toBe(trigger("Model: Small"));
    });

    it("gives the focus of an open Effort menu that a new list removes to the Model trigger before it", async () => {
      const { user, stub } = await withEffort();
      await user.click(trigger("Low effort"));
      await screen.findByRole("menu", { name: "Effort" });

      await changeList(stub, listReply([MODELS, MODE], { ...EFFORTS, small: null }));

      await menuClosed();
      await waitFor(() => {
        expect(document.activeElement).toBe(trigger("Model: Small"));
      });
    });

    it("keeps an open Effort menu open when a new list changes only the current value", async () => {
      const { user, stub } = await withEffort();
      await user.click(trigger("Low effort"));
      const menu = await screen.findByRole("menu", { name: "Effort" });

      await changeList(stub, effortReply(effort("high", ["low", "high"])));
      await findTrigger("High effort");

      expect(screen.getByRole("menu", { name: "Effort" })).toBe(menu);
      expect(menu.contains(document.activeElement)).toBe(true);
    });

    it("updates the pickers after a new list whose efforts have the model ids constructor and __proto__", async () => {
      const models = {
        ...MODELS,
        options: [...MODELS.options, { value: "constructor", name: "Odd" }, { value: "__proto__", name: "Proto" }],
      };
      // `Object.fromEntries` gives an own key `__proto__`; an object literal sets the prototype.
      const oddReply = (start: object) => listReply([models, MODE, start], Object.fromEntries([
        ["small", start],
        ["constructor", null],
        ["__proto__", effort("max", ["low", "max"])],
      ]));
      const { user, stub } = await open(WITH_PROJECT, startDaemon({ [OPTIONS_PATH]: oddReply(SMALL) }));
      await findTrigger("Low effort");

      await changeList(stub, oddReply(effort("high", ["low", "high"])));
      await findTrigger("High effort");
      await pickValue(user, /^Model: /, "Proto");
      expect(trigger("Max effort")).toBeTruthy();
      await pickValue(user, /^Model: /, "Odd");

      expect(noEffortTrigger()).toBe(true);
    });

    describe("and their keys", () => {
      beforeEach(() => {
        stubHitTest(() => null);
      });

      it("open Effort from the message field and give the field back", async () => {
        const { user } = await withEffort();
        expect(document.activeElement).toBe(field());

        expect(pressPickerKey("E")).toBe(false);
        await focusedInMenu("Effort", "Low");
        await user.keyboard("{ArrowDown}{Enter}");
        await menuClosed();

        expect(document.activeElement).toBe(field());
        expect(trigger("High effort")).toBeTruthy();
      });

      it("give the focus to the Model trigger after a pick in the Model menu that the key opened from Effort removes Effort", async () => {
        const { user } = await withEffort();
        act(() => {
          trigger("Low effort").focus();
        });

        expect(pressPickerKey("I")).toBe(false);
        await focusedInMenu("Model", "Small");
        await user.click(screen.getByRole("menuitemradio", { name: "Tiny" }));
        await menuClosed();

        expect(noEffortTrigger()).toBe(true);
        await waitFor(() => {
          expect(document.activeElement).toBe(trigger("Model: Tiny"));
        });
      });
    });
  });

  describe("while the start waits", () => {
    it("shows the values of the start in triggers that do not open, also after the view mounts again", async () => {
      const { reply } = heldBack();
      const { user, router } = await withList(WITH_PROJECT, { [START_POST]: reply });
      await pickValue(user, /^Model: /, "Large");

      await waiting(user);

      for (const name of ["Auto mode", "Model: Large"]) {
        expect(trigger(name).getAttribute("aria-disabled")).toBe("true");
        await user.click(trigger(name));
        expect(screen.queryByRole("menu")).toBeNull();
      }
      await mountAgain(router);
      expect((await findTrigger("Model: Large")).getAttribute("aria-disabled")).toBe("true");
      expect(trigger("Auto mode").getAttribute("aria-disabled")).toBe("true");
    });

    it("drops and says nothing at a change of the list", async () => {
      const { reply } = heldBack();
      const { user, stub } = await withList(WITH_PROJECT, { [START_POST]: reply });
      await pickValue(user, /^Model: /, "Large");
      await waiting(user);

      await changeList(stub, listReply([NO_LARGE, MODE]));
      await settled(stub);
      await frame();

      // The new list has no name for the value that the start sent.
      expect(trigger("Model: large")).toBeTruthy();
      expect(words("Large is not offered anymore. Model: Small.")).toEqual([]);
    });
  });

  describe("a refused start", () => {
    it("keeps the picks, and a second Send sends them again", async () => {
      const { user, stub } = await withList(WITH_PROJECT, { [START_POST]: REFUSED });
      await pickValue(user, /^Model: /, "Large");

      await user.type(field(), "Plan the release{Enter}");
      await waitFor(() => {
        expect(field().value).toBe("Plan the release");
      });

      expect(trigger("Model: Large").hasAttribute("aria-disabled")).toBe(false);
      stub.replies[START_POST] = START_ANSWER;
      await user.type(field(), "{Enter}");
      await waitFor(() => {
        expect(posts(stub).filter(({ path }) => path === "/projects/SAGA/chats")).toHaveLength(2);
      });
      expect(posts(stub).at(-1)?.body).toEqual({ text: "Plan the release", client: CHAT_CLIENT, options: { model: "large" } });
    });

    it("keeps the picks when the view mounts again during the wait", async () => {
      const { reply, answer } = heldBack();
      const { user, stub, router } = await withList(WITH_PROJECT, { [START_POST]: reply });
      await pickValue(user, /^Model: /, "Large");
      await pickValue(user, / mode…?$/, "Accept edits");
      await waiting(user);
      await mountAgain(router);
      await findTrigger("Model: Large");

      await refuse(answer);

      expect(trigger("Model: Large").hasAttribute("aria-disabled")).toBe(false);
      expect(trigger("Accept edits mode")).toBeTruthy();
      stub.replies[START_POST] = START_ANSWER;
      await user.type(field(), "{Enter}");
      await waitFor(() => {
        expect(posts(stub).filter(({ path }) => path === "/projects/SAGA/chats")).toHaveLength(2);
      });
      expect(posts(stub).at(-1)?.body).toEqual({
        text: "Plan the release",
        client: CHAT_CLIENT,
        options: { mode: "acceptEdits", model: "large" },
      });
    });

    it("drops and says a pick that the list stopped offering during the wait", async () => {
      const { reply, answer } = heldBack();
      const { user, stub } = await withList(WITH_PROJECT, { [START_POST]: reply });
      await pickValue(user, /^Model: /, "Large");
      await waiting(user);
      await changeList(stub, listReply([NO_LARGE, MODE]));
      await settled(stub);

      await refuse(answer);

      await waitFor(() => {
        expect(words("Large is not offered anymore. Model: Small.")).toHaveLength(1);
      });
      expect(trigger("Model: Small")).toBeTruthy();
    });

    it("drops and says that pick also when the view mounts again after the change of the list", async () => {
      const { reply, answer } = heldBack();
      const { user, stub, router } = await withList(WITH_PROJECT, { [START_POST]: reply });
      await pickValue(user, /^Model: /, "Large");
      await pickValue(user, / mode…?$/, "Accept edits");
      await waiting(user);
      await changeList(stub, listReply([NO_LARGE, MODE]));
      await settled(stub);
      await mountAgain(router);
      await findTrigger("Model: large");

      await refuse(answer);

      // The view that mounts again names the value by the list of that time, which has no name for it.
      await waitFor(() => {
        expect(words("large is not offered anymore. Model: Small.")).toHaveLength(1);
      });
      expect(trigger("Model: Small")).toBeTruthy();
      expect(trigger("Accept edits mode")).toBeTruthy();

      await changeList(stub, listReply());
      await settled(stub);
      await frame();
      expect(trigger("Model: Small")).toBeTruthy();

      stub.replies[START_POST] = START_ANSWER;
      await user.type(field(), "{Enter}");
      await waitFor(() => {
        expect(posts(stub).filter(({ path }) => path === "/projects/SAGA/chats")).toHaveLength(2);
      });
      expect(posts(stub).at(-1)?.body).toEqual({ text: "Plan the release", client: CHAT_CLIENT, options: { mode: "acceptEdits" } });
    });
  });
});

describe("the Agent picker", () => {
  const FULL = "/setup?mode=full&skipSkill=true";

  const READY = { installed: "pass", loggedIn: "pass", skill: "pass" } as const;

  const CLAUDE: AgentSetup = { agent: "claude", ...READY };

  const CODEX: AgentSetup = { agent: "codex", ...READY };

  const CODEX_LOGGED_OUT: AgentSetup = { ...CODEX, loggedIn: "fail" };

  const UPDATED = "2026-01-01T00:00:00.000Z";

  const CODEX_MODES = [
    { value: "read-only", name: "Read-only" },
    { value: "agent", name: "Auto review" },
    { value: "agent-full-access", name: "Full access" },
  ];

  const CLAUDE_LIST = successReply({ agent: "claude", options: [modelOption("default"), modeOption("auto")], updated: UPDATED });

  const CODEX_LIST = successReply({
    agent: "codex",
    options: [modeOption("agent", CODEX_MODES), modelOption("model-b")],
    updated: UPDATED,
  });

  function fullReply(agents: AgentSetup[], defaultAgent: ChatAgent = "claude"): TransportReply {
    return successReply(setupStatus({ agents, defaultAgent }));
  }

  /** A daemon whose start read lists `offered`, and whose full read answers `full`. */
  function agentDaemon(offered: AgentSetup[], full?: TransportReply | Promise<TransportReply>) {
    return startDaemon({
      "/setup?mode=start": successReply(startOf(setupStatus({ agents: offered }))),
      ...(full === undefined ? {} : { [FULL]: full }),
      "/agents/claude/options": CLAUDE_LIST,
      "/agents/codex/options": CODEX_LIST,
    });
  }

  function queryTrigger(name: RegExp): HTMLElement | null {
    return within(region()).queryByRole("button", { name });
  }

  it("shows Project, Agent, Mode and Model in this order, and starts on the default agent", async () => {
    await open(WITH_PROJECT, agentDaemon([CLAUDE, CODEX], fullReply([CLAUDE, CODEX], "codex")));

    const agent = await findTrigger("Agent: Codex");
    const mode = await findTrigger("Auto review mode");
    const project = trigger();
    const model = trigger("Model: Model B");
    expect(project.compareDocumentPosition(agent) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(agent.compareDocumentPosition(mode) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(mode.compareDocumentPosition(model) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(viewHeading().nextElementSibling?.textContent).toBe("Codex");
  });

  it("puts the project at the start of the line and the agent settings in a group at its end, which wraps at the end", async () => {
    await open(WITH_PROJECT, agentDaemon([CLAUDE, CODEX], fullReply([CLAUDE, CODEX], "codex")));

    const agent = await findTrigger("Agent: Codex");
    const group = agent.parentElement!;
    expect(group.className).toContain("ms-auto");
    expect(group.className).toContain("flex-wrap");
    expect(group.className).toContain("justify-end");
    expect(within(group).getAllByRole("button").map((one) => one.getAttribute("aria-label")))
      .toEqual(["Agent: Codex", "Auto review mode", "Model: Model B"]);
    expect(group.contains(trigger())).toBe(false);
    expect(trigger().parentElement).toBe(group.parentElement);
    expect(group.parentElement!.hasAttribute("data-picker-line")).toBe(true);
  });

  it("takes the Project, Agent, Mode and Model pickers in this order after Send", async () => {
    const { user } = await open(WITH_PROJECT, agentDaemon([CLAUDE, CODEX], fullReply([CLAUDE, CODEX], "codex")));
    await findTrigger("Auto review mode");
    await user.type(field(), "Plan");
    act(() => {
      sendButton().focus();
    });

    const reached: (string | null)[] = [];
    for (let step = 0; step < 4; step += 1) {
      await user.tab();
      reached.push(document.activeElement!.getAttribute("aria-label"));
    }

    expect(reached).toEqual(["Project: Saga SAGA", "Agent: Codex", "Auto review mode", "Model: Model B"]);
  });

  it("gives the focus of a Mode picker that leaves at a change of the agent, with the list of the agent not read yet, to the last picker", async () => {
    const { stub } = await open(WITH_PROJECT, agentDaemon([CLAUDE, CODEX], fullReply([CLAUDE, CODEX])));
    const mode = await findTrigger("Auto mode");
    stub.replies["/agents/codex/options"] = successReply({ agent: "codex", options: [modelOption("model-b")], updated: UPDATED });
    act(() => {
      mode.focus();
    });

    stub.replies[FULL] = fullReply([CLAUDE, CODEX], "codex");
    await stub.send([{ kind: "config" }]);

    await waitFor(() => {
      expect(document.activeElement).toBe(trigger("Agent: Codex"));
    });
    await findTrigger("Model: Model B");
    expect(queryTrigger(/ mode…?$/)).toBeNull();
    expect(document.activeElement).toBe(trigger("Agent: Codex"));
  });

  it("shows the Effort picker of Codex last, and takes Project, Agent, Mode, Model and Effort in this order after Send", async () => {
    const { user } = await open(WITH_PROJECT, startDaemon({
      "/setup?mode=start": successReply(startOf(setupStatus({ agents: [CLAUDE, CODEX] }))),
      [FULL]: fullReply([CLAUDE, CODEX], "codex"),
      "/agents/codex/options": successReply({
        agent: "codex",
        options: [codexEffortOption("high"), modeOption("agent", CODEX_MODES), modelOption("model-b")],
        updated: UPDATED,
        efforts: [{ model: "model-b", option: codexEffortOption("high") }],
      }),
    }));
    await findTrigger("High effort");
    await user.type(field(), "Plan");
    act(() => {
      sendButton().focus();
    });

    const reached: (string | null)[] = [];
    for (let step = 0; step < 5; step += 1) {
      await user.tab();
      reached.push(document.activeElement!.getAttribute("aria-label"));
    }

    expect(reached).toEqual(["Project: Saga SAGA", "Agent: Codex", "Auto review mode", "Model: Model B", "High effort"]);
  });

  it("shows the lists of Codex at a pick of Codex, and sends codex and no pick of Claude", async () => {
    const { user, stub } = await open(WITH_PROJECT, agentDaemon([CLAUDE, CODEX], fullReply([CLAUDE, CODEX])));
    await findTrigger("Model: Default");
    await pickValue(user, /^Model: /, "Model C");

    await pickValue(user, /^Agent: /, "Codex");

    expect(document.activeElement).toBe(trigger("Agent: Codex"));
    expect(await findTrigger("Auto review mode")).toBeTruthy();
    expect(trigger("Model: Model B")).toBeTruthy();
    expect(viewHeading().nextElementSibling?.textContent).toBe("Codex");
    await user.click(trigger("Agent: Codex"));
    const menu = await screen.findByRole("menu", { name: "Agent" });
    expect(within(menu).getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual(["Claude", "Codex"]);
    await user.keyboard("{Escape}");
    await user.type(field(), "Plan the release{Enter}");
    await waitFor(() => {
      expect(startBody(stub)).toEqual({ text: "Plan the release", client: CHAT_CLIENT, agent: "codex" });
    });
  });

  it("shows no Agent picker with one ready agent, and sends that agent", async () => {
    const stub = agentDaemon([CLAUDE, CODEX], fullReply([CLAUDE, CODEX_LOGGED_OUT]));
    const { user } = await open(WITH_PROJECT, stub);

    await findTrigger("Model: Default");

    expect(queryTrigger(/^Agent: /)).toBeNull();
    await user.type(field(), "Plan the release{Enter}");
    await waitFor(() => {
      expect(startBody(stub)).toEqual({ text: "Plan the release", client: CHAT_CLIENT, agent: "claude" });
    });
  });

  it("reads no full setup with one offered agent, shows Claude, and sends no agent", async () => {
    const { user, stub } = await open(WITH_PROJECT, agentDaemon([CLAUDE]));

    await findTrigger("Model: Default");

    expect(stub.paths).not.toContain(FULL);
    expect(queryTrigger(/^Agent: /)).toBeNull();
    expect(viewHeading().nextElementSibling?.textContent).toBe("Claude");
    await user.type(field(), "Plan the release{Enter}");
    await waitFor(() => {
      expect(startBody(stub)).toEqual({ text: "Plan the release", client: CHAT_CLIENT });
    });
  });

  it("shows no Agent, Mode or Model picker and no agent name while the full read waits, and sends no agent", async () => {
    const { user, stub } = await open(WITH_PROJECT, agentDaemon([CLAUDE, CODEX], heldBack().reply));
    await waitFor(() => {
      expect(stub.paths).toContain(FULL);
    });

    expect(queryTrigger(/^(Agent|Mode|Model) /)).toBeNull();
    expect(viewHeading().nextElementSibling).toBeNull();
    await user.type(field(), "Plan the release{Enter}");
    await waitFor(() => {
      expect(startBody(stub)).toEqual({ text: "Plan the release", client: CHAT_CLIENT });
    });
    expect(stub.paths).not.toContain("/agents/claude/options");
  });

  it("shows a new default agent with no pick, and says it", async () => {
    const line = "New chat uses Codex.";
    const { stub } = await open(WITH_PROJECT, agentDaemon([CLAUDE, CODEX], fullReply([CLAUDE, CODEX])));
    await findTrigger("Auto mode");
    expect(document.activeElement).toBe(field());

    stub.replies[FULL] = fullReply([CLAUDE, CODEX], "codex");
    await stub.send([{ kind: "config" }]);
    await findTrigger("Agent: Codex");
    await findTrigger("Auto review mode");
    await frame();

    expect(words(line)).toHaveLength(1);
    expect(document.activeElement).toBe(field());
    expect(viewHeading().nextElementSibling?.textContent).toBe("Codex");
  });

  it("shows the agent of the start in an Agent trigger that does not open while the start waits", async () => {
    const stub = agentDaemon([CLAUDE, CODEX], fullReply([CLAUDE, CODEX]));
    stub.replies[START_POST] = heldBack().reply;
    const { user } = await open(WITH_PROJECT, stub);
    await findTrigger("Agent: Claude");
    await pickValue(user, /^Agent: /, "Codex");

    await waiting(user);

    const shown = trigger("Agent: Codex");
    expect(shown.getAttribute("aria-disabled")).toBe("true");
    await user.click(shown);
    expect(screen.queryByRole("menu")).toBeNull();
    expect(startBody(stub)).toEqual({ text: "Plan the release", client: CHAT_CLIENT, agent: "codex" });
  });

  it("moves the focus to the picker in its place and says why when a new answer takes the Agent trigger that has the focus", async () => {
    const line = "Codex is not ready anymore. New chat uses Claude.";
    const { user, stub } = await open(WITH_PROJECT, agentDaemon([CLAUDE, CODEX], fullReply([CLAUDE, CODEX])));
    await findTrigger("Agent: Claude");
    await pickValue(user, /^Agent: /, "Codex");
    await findTrigger("Auto review mode");
    expect(document.activeElement).toBe(trigger("Agent: Codex"));
    const reads = stub.readsOf(FULL);

    stub.replies[FULL] = fullReply([CLAUDE, CODEX_LOGGED_OUT]);
    await stub.send([{ kind: "config" }]);
    await waitFor(() => {
      expect(stub.readsOf(FULL)).toBe(reads + 1);
      expect(queryTrigger(/^Agent: /)).toBeNull();
    });
    await findTrigger("Auto mode");
    await frame();

    expect(document.activeElement).toBe(trigger("Auto mode"));
    expect(words(line)).toHaveLength(1);
    expect(viewHeading().nextElementSibling?.textContent).toBe("Claude");
  });

  describe("and the / menu", () => {
    const CODEX_COMMANDS = "/projects/SAGA/agents/codex/commands";

    const CLAUDE_REPLY = successReply({ agent: "claude", commands: [{ name: "review", description: "Review the changes" }] });

    const CODEX_REPLY = successReply({
      agent: "codex",
      commands: [
        { name: "status", description: "Show the session status" },
        { name: "logout", description: "Log out" },
        { name: "plan", description: "Plan first" },
      ],
    });

    function commandsDaemon(full: TransportReply, codex: TransportReply | Promise<TransportReply> = CODEX_REPLY) {
      const stub = agentDaemon([CLAUDE, CODEX], full);
      stub.replies[CLAUDE_COMMANDS] = CLAUDE_REPLY;
      stub.replies[CODEX_COMMANDS] = codex;
      return stub;
    }

    async function listed(stub: DashboardStub, path: string): Promise<void> {
      await waitFor(() => {
        expect(stub.paths).toContain(path);
      });
      await frame();
    }

    it("shows the list of Codex without logout and plan", async () => {
      const stub = commandsDaemon(fullReply([CLAUDE, CODEX], "codex"));
      const { user } = await open(WITH_PROJECT, stub);
      await findTrigger("Agent: Codex");
      await listed(stub, CODEX_COMMANDS);

      await user.type(field(), "/");

      expect(rowTexts()).toEqual(["/status"]);
    });

    it("shows the list of the agent of a pick", async () => {
      const stub = commandsDaemon(fullReply([CLAUDE, CODEX]));
      const { user } = await open(WITH_PROJECT, stub);
      await findTrigger("Agent: Claude");
      await listed(stub, CLAUDE_COMMANDS);

      await pickValue(user, /^Agent: /, "Codex");
      await listed(stub, CODEX_COMMANDS);
      await user.click(field());
      await user.type(field(), "/");

      expect(rowTexts()).toEqual(["/status"]);
    });

    it("closes and says that the commands closed when the agent moves, while the list of the new agent loads", async () => {
      const stub = commandsDaemon(fullReply([CLAUDE, CODEX]), heldBack().reply);
      const { user } = await open(WITH_PROJECT, stub);
      await findTrigger("Agent: Claude");
      await listed(stub, CLAUDE_COMMANDS);
      await user.type(field(), "/");
      expect(rowTexts()).toEqual(["/review"]);

      stub.replies[FULL] = fullReply([CLAUDE, CODEX], "codex");
      await stub.send([{ kind: "config" }]);
      await findTrigger("Agent: Codex");

      expect(listbox()).toBeNull();
      expect(liveRegion().textContent).toBe("Commands closed.");
      expect(document.activeElement).toBe(field());
    });

    it("stays closed after Escape for the same /, across a change of the agent and back", async () => {
      const stub = commandsDaemon(fullReply([CLAUDE, CODEX]));
      const { user } = await open(WITH_PROJECT, stub);
      await findTrigger("Agent: Claude");
      await listed(stub, CLAUDE_COMMANDS);
      await user.type(field(), "/");
      await user.keyboard("{Escape}");
      expect(listbox()).toBeNull();

      await pickValue(user, /^Agent: /, "Codex");
      await listed(stub, CODEX_COMMANDS);
      await pickValue(user, /^Agent: /, "Claude");
      await user.click(field());
      await frame();

      expect(field().value).toBe("/");
      expect(listbox()).toBeNull();
    });
  });
});
