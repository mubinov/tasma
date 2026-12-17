import type { Chat, ChatState, Frontmatter, TransportReply } from "@tasma/protocol";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { CHAT_CLIENT } from "../../src/api/mutations";
import { BUTTON_FILLED_CLASS } from "../../src/components/control-classes";
import { FindShortcut } from "../../src/components/find-shortcut";
import { STEP_ACTION_SELECTOR } from "../../src/lib/step-action";
import { useNoticeStore } from "../../src/store/notices";
import { useUiStore } from "../../src/store/ui";
import { chatRecord } from "../chat-daemon";
import {
  agentEntry,
  countReads,
  FULL_SKIPPED,
  heldBack,
  holdClosingPopup,
  readsOf,
  refusalReply,
  renderWithRouter,
  setupStatus,
  startOf,
  stubThreadDom,
  successReply,
} from "../helpers";
import { agentListSettled, CODEX_LOGGED_OUT, itemNames, newAnswer, READY } from "../start-agents-fixtures";
import { CHATS_PATH, stubTaskChats, type TaskChatsStub } from "../task-chats-daemon";
import { backLink, field, TASK_PATH, task, WORKFLOW } from "../task-screen-fixtures";
import { frame } from "../setup/notice-store";

const PAGE = "/tasks/SAGA/SAGA-3";

const START = `POST ${CHATS_PATH}`;

type Router = Awaited<ReturnType<typeof renderWithRouter>>;

type User = ReturnType<typeof userEvent.setup>;

beforeEach(() => {
  window.localStorage.clear();
  useUiStore.setState({ boardReturn: null, boardRestorePending: false, lastDashboard: null });
  useNoticeStore.setState({ notices: [], dismissed: new Map() });
  stubThreadDom();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

/** A chat of SAGA-3 that holds its first message. */
function chat(number: number, state: ChatState = "working", step = "research"): Chat {
  const status = state === "continued-outside" ? { state, where: "vscode" } : { state };
  return chatRecord({ chat: number, step, seq: 3, ...status } as Partial<Chat>);
}

function onStep(fields: Partial<Frontmatter> = {}): TransportReply {
  return task({ fields: { workflow: "dev", step: "research", ...fields } });
}

/** The daemon of SAGA-3 on the step `research`, with these chats. */
function stub(chats: Chat[], replies: Record<string, TransportReply | Promise<TransportReply>> = {}): TaskChatsStub {
  return stubTaskChats(chats, { [TASK_PATH]: onStep(), ...replies });
}

/** The task page at `path`, with the feed subscriber that main.tsx mounts beside it. */
async function openPage(daemon: TaskChatsStub, path = PAGE, strict = false): Promise<Router> {
  const router = await renderWithRouter(path, daemon.transport, { strict });
  await screen.findByRole("heading", { level: 1 });
  await daemon.mount(router);
  return router;
}

/** "Start <step>", or the action part of "Open <step>", which the mark holds with its menu part. */
function action(): HTMLElement | null {
  const mark = document.querySelector<HTMLElement>(STEP_ACTION_SELECTOR);
  return mark === null || mark.matches("button") ? mark : mark.querySelector("button");
}

function shownAction(): HTMLElement {
  const button = action();
  expect(button).not.toBeNull();
  return button!;
}

function menuPart(step = "research"): HTMLElement {
  return screen.getByRole("button", { name: new RegExp(`^More ${step} actions`) });
}

/** The action part of "Open research" while the panel shows its chat. */
function expectOpenChatShown(): void {
  const button = shownAction();
  expect(button.getAttribute("aria-label")).toBe("Open research");
  expect(button.hasAttribute("disabled")).toBe(true);
  expect(menuPart().hasAttribute("disabled")).toBe(false);
}

function spoken(): string[] {
  return useNoticeStore.getState().announced.map(({ words }) => words);
}

function spinning(button: HTMLElement): boolean {
  return button.querySelector("svg")!.getAttribute("class")?.includes("animate-spin") === true;
}

/** The daemon answers a start with this chat, and lists it from then on. */
function answerWith(daemon: TaskChatsStub, answered: Chat, started = true, listed = [answered]): TransportReply {
  daemon.records(listed);
  daemon.replies[CHATS_PATH] = successReply(listed);
  return successReply({ chat: answered, started });
}

/** A start whose answer the test sends. */
function holdStart(daemon: TaskChatsStub): (reply: TransportReply) => void {
  const { reply, answer } = heldBack();
  daemon.replies[START] = reply;
  return answer;
}

async function answer(send: (reply: TransportReply) => void, reply: TransportReply): Promise<void> {
  await act(async () => {
    send(reply);
  });
  await frame();
}

async function pressHeld(user: User, daemon: TaskChatsStub): Promise<(reply: TransportReply) => void> {
  const send = holdStart(daemon);
  await user.click(shownAction());
  await waitFor(() => {
    expect(shownAction().getAttribute("aria-label")).toBe("Start research, starting");
  });
  return send;
}

async function openEditor(user: User): Promise<void> {
  await user.click(within(screen.getByRole("main")).getByRole("button", { name: "Edit" }));
  await screen.findByRole("textbox", { name: "Title" });
}

function headingFocusWatch(): () => void {
  const listener = vi.fn();
  screen.getByRole("heading", { level: 1 }).addEventListener("focus", listener);
  return listener;
}

async function taskChanged(daemon: TaskChatsStub, reply: TransportReply): Promise<void> {
  daemon.replies[TASK_PATH] = reply;
  await daemon.send([{ kind: "task", tag: "SAGA", id: "SAGA-3", change: "changed" }]);
}

describe("the button", () => {
  it("starts the chat of a task with none, opens it in the panel by a push, and shows Open with its action part disabled", async () => {
    const user = userEvent.setup();
    const daemon = stub([]);
    const router = await openPage(daemon);
    const entries = router.history.length;
    const button = shownAction();
    daemon.replies[START] = answerWith(daemon, chat(1));

    expect(button).toBe(screen.getByRole("button", { name: "Start research" }));
    expect(button.className).toContain(BUTTON_FILLED_CLASS);
    expect(button.textContent).toBe("Startresearch");
    expect(button.nextElementSibling).toBe(screen.getByRole("button", { name: "Find in task" }));

    await user.click(button);

    await waitFor(() => {
      expect(router.state.location.search).toEqual({ chat: "1" });
    });
    expect(router.history.length).toBe(entries + 1);
    const heading = await screen.findByRole("heading", { level: 2, name: "Claude · research" });
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
    expectOpenChatShown();
    expect(daemon.requests.find(({ method }) => method === "POST")).toEqual(
      expect.objectContaining({ path: CHATS_PATH, body: { client: CHAT_CLIENT } }),
    );
    await frame();
    expect(spoken()).toEqual(["Starting the research chat of SAGA-3"]);
  });

  it.each([
    ["after the answer", false],
    ["before the answer", true],
  ])("never moves focus to the h1 and never says Open when the event of the new chat comes %s", async (_when, early) => {
    const user = userEvent.setup();
    const daemon = stub([]);
    const router = await openPage(daemon);
    const h1Focused = headingFocusWatch();
    const send = await pressHeld(user, daemon);

    if (early) {
      await daemon.change([chat(1)]);
    }
    await answer(send, answerWith(daemon, chat(1)));
    if (!early) {
      await daemon.change([chat(1)]);
    }

    await waitFor(() => {
      expect(router.state.location.search).toEqual({ chat: "1" });
    });
    await frame();
    expect(h1Focused).not.toHaveBeenCalled();
    expect(spoken()).not.toContain("Open research");
    expectOpenChatShown();
  });

  it("opens the chat of the step by a push and sends no start", async () => {
    const user = userEvent.setup();
    const daemon = stub([chat(1, "failed"), chat(2)]);
    const router = await openPage(daemon);
    const entries = router.history.length;
    const h1Focused = headingFocusWatch();

    await user.click(screen.getByRole("button", { name: "Open research" }));

    await waitFor(() => {
      expect(router.state.location.search).toEqual({ chat: "2" });
    });
    expect(router.history.length).toBe(entries + 1);
    const heading = await screen.findByRole("heading", { level: 2, name: "Claude · research" });
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
    expectOpenChatShown();
    expect(daemon.starts()).toBe(0);
    expect(h1Focused).not.toHaveBeenCalled();
  });

  it("starts when the latest chat of the step failed", async () => {
    await openPage(stub([chat(1, "failed")]));

    expect(shownAction()).toBe(screen.getByRole("button", { name: "Start research" }));
  });

  it("waits with a spinner, keeps focus and the text of the press, and sends one start", async () => {
    const user = userEvent.setup();
    const daemon = stub([]);
    await openPage(daemon);
    const button = shownAction();

    await pressHeld(user, daemon);
    await user.click(button);
    await daemon.change([chat(1)]);
    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 2, name: "Chats 1" })).toBeTruthy();
    });

    expect(shownAction()).toBe(button);
    expect(button.getAttribute("aria-label")).toBe("Start research, starting");
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(button.textContent).toBe("Startresearch");
    expect(spinning(button)).toBe(true);
    expect(document.activeElement).toBe(button);
    expect(daemon.starts()).toBe(1);
  });

  it("says the start and opens no panel when the editor took focus during the wait", async () => {
    const user = userEvent.setup();
    const daemon = stub([]);
    const router = await openPage(daemon);
    const send = await pressHeld(user, daemon);
    await openEditor(user);

    await answer(send, answerWith(daemon, chat(1)));

    await waitFor(() => {
      expect(spoken()).toContain("The research chat of SAGA-3 started.");
    });
    expect(router.state.location.search).toEqual({});
  });

  it("says that the chat is in its chats when the start answers a chat that exists and the editor took focus", async () => {
    const user = userEvent.setup();
    const daemon = stub([]);
    const router = await openPage(daemon);
    const send = await pressHeld(user, daemon);
    await openEditor(user);

    await answer(send, answerWith(daemon, chat(1), false));

    await waitFor(() => {
      expect(spoken()).toContain("The research chat of SAGA-3 is in its chats.");
    });
    expect(router.state.location.search).toEqual({});
  });

  it("says that a chat failed after a move to the board during the wait", async () => {
    const user = userEvent.setup();
    const daemon = stub([]);
    const router = await openPage(daemon);
    const send = await pressHeld(user, daemon);
    await act(async () => {
      await router.navigate({ to: "/tasks", search: { projects: "SAGA" } });
    });

    await answer(send, answerWith(daemon, chat(1, "failed")));

    await waitFor(() => {
      expect(spoken()).toContain("The research chat of SAGA-3 failed.");
    });
    expect(router.state.location.pathname).toBe("/tasks");
    expect(router.state.location.search).toEqual({ projects: "SAGA" });
  });

  it("says that a chat failed after a move to the dashboard during the wait", async () => {
    const user = userEvent.setup();
    const daemon = stub([]);
    const router = await openPage(daemon);
    const send = await pressHeld(user, daemon);
    await act(async () => {
      await router.navigate({ to: "/" });
    });

    await answer(send, answerWith(daemon, chat(1, "failed")));

    await waitFor(() => {
      expect(spoken()).toContain("The research chat of SAGA-3 failed.");
    });
    expect(router.state.location.pathname).toBe("/");
  });

  it("leaves a navigation that still loads when the answer comes, and says the start", async () => {
    const user = userEvent.setup();
    const otherTask = "/projects/SAGA/tasks/SAGA-4";
    const { reply, answer: sendOther } = heldBack();
    const daemon = stub([], { [otherTask]: reply, [`${otherTask}/chats`]: successReply([]) });
    const router = await openPage(daemon);
    const send = await pressHeld(user, daemon);
    // Focus stays on the button, as after a click on a link in WebKit.
    let leaving: Promise<void> = Promise.resolve();
    act(() => {
      leaving = router.navigate({ to: "/tasks/$project/$task", params: { project: "SAGA", task: "SAGA-4" } });
    });
    await waitFor(() => {
      expect(daemon.paths).toContain(otherTask);
    });

    await answer(send, answerWith(daemon, chat(1)));
    await waitFor(() => {
      expect(spoken()).toContain("The research chat of SAGA-3 started.");
    });
    await act(async () => {
      sendOther(task({ fields: { id: "SAGA-4" } }));
      await leaving;
    });

    expect(router.state.location.pathname).toBe("/tasks/SAGA/SAGA-4");
    expect(router.state.location.search).toEqual({});
  });

  it("opens the start that comes back with the chat working while the refetch has it failed, and shows Start beside the panel", async () => {
    const user = userEvent.setup();
    const daemon = stub([]);
    const router = await openPage(daemon);
    const send = await pressHeld(user, daemon);

    await answer(send, answerWith(daemon, chat(1), true, [chat(1, "failed")]));

    await waitFor(() => {
      expect(router.state.location.search).toEqual({ chat: "1" });
    });
    await waitFor(() => {
      expect(shownAction().getAttribute("aria-label")).toBe("Start research");
    });
    expect(spinning(shownAction())).toBe(false);
    expect(screen.getByRole("heading", { level: 2, name: "Claude · research" })).toBeTruthy();
  });

  it("shows a failure notice with the words of the daemon for a refused start, and Start again", async () => {
    const user = userEvent.setup();
    const daemon = stub([]);
    daemon.replies[START] = refusalReply(409, { kind: "daemon", code: "step-stale", message: "research is not a step of dev" });
    await openPage(daemon);

    await user.click(shownAction());

    await waitFor(() => {
      expect(useNoticeStore.getState().notices).toEqual([
        expect.objectContaining({
          key: "chat-start-failure:SAGA-3",
          form: "failure",
          title: "The research chat of SAGA-3 did not start",
          line: "The daemon refused to start the chat. Its own words are below.",
          words: ["daemon/step-stale · research is not a step of dev"],
        }),
      ]);
    });
    await waitFor(() => {
      expect(shownAction().getAttribute("aria-label")).toBe("Start research");
    });
    expect(spinning(shownAction())).toBe(false);
  });

  it("closes the failure notice of the task when a later start succeeds", async () => {
    const user = userEvent.setup();
    const daemon = stub([]);
    daemon.replies[START] = refusalReply(409, { kind: "daemon", code: "step-stale", message: "research is not a step of dev" });
    const router = await openPage(daemon);
    await user.click(shownAction());
    await waitFor(() => {
      expect(useNoticeStore.getState().notices).toHaveLength(1);
    });
    daemon.replies[START] = answerWith(daemon, chat(1));

    await user.click(shownAction());

    await waitFor(() => {
      expect(router.state.location.search).toEqual({ chat: "1" });
    });
    expect(useNoticeStore.getState().notices).toEqual([]);
  });

  it.each([
    ["approve", "Start approve"],
    [undefined, "Start research"],
  ])("runs the step %s of the task, or the first step for none", async (step, name) => {
    await openPage(stub([], { [TASK_PATH]: onStep({ step }) }));

    expect(shownAction()).toBe(screen.getByRole("button", { name }));
  });

  it("shows Open beside the panel of an older chat, and Open with its action part disabled beside the panel of its own chat", async () => {
    await openPage(stub([chat(1), chat(2)]), `${PAGE}?chat=1`);

    expect(shownAction()).toBe(screen.getByRole("button", { name: "Open research" }));
    expect(shownAction().hasAttribute("disabled")).toBe(false);

    cleanup();
    await openPage(stub([chat(1), chat(2)]), `${PAGE}?chat=2`);

    expect(screen.getByRole("heading", { level: 2, name: "Claude · research" })).toBeTruthy();
    expectOpenChatShown();
  });

  it("is a filled Start with no menu, and an outline Open with Restart in its menu", async () => {
    const user = userEvent.setup();
    await openPage(stub([]));

    expect(shownAction().className).toContain(BUTTON_FILLED_CLASS);
    expect(screen.queryByRole("button", { name: /^More research actions/ })).toBeNull();

    cleanup();
    await openPage(stub([chat(2)]));
    const mark = document.querySelector<HTMLElement>(STEP_ACTION_SELECTOR)!;

    expect(mark.dataset.variant).toBe("outline");
    expect(shownAction().className).not.toContain(BUTTON_FILLED_CLASS);
    expect(shownAction().textContent).toBe("Openresearch");
    expect(mark.lastElementChild).toBe(menuPart());

    await user.click(menuPart());
    const menu = await screen.findByRole("menu");

    expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Restart research"]);
  });
});

describe("the line of the top bar", () => {
  function line(): HTMLElement {
    return backLink().parentElement!;
  }

  it.each([
    ["Start", [], PAGE],
    ["Open", [chat(2)], PAGE],
    ["Open beside the panel of its chat", [chat(2)], `${PAGE}?chat=2`],
  ])("is marked while %s shows, so a narrow bar gives the button its floor", async (_case, chats, path) => {
    const user = userEvent.setup();
    await openPage(stub(chats), path);

    expect(line().hasAttribute("data-step-action-shown")).toBe(true);

    await user.click(screen.getByRole("button", { name: "Find in task" }));

    expect(line().hasAttribute("data-step-action-shown")).toBe(false);
  });
});

describe("no button", () => {
  it.each([
    ["no workflow", task({ fields: { step: "research" } })],
    ["a stale step", onStep({ step: "deploy" })],
  ])("for a task with %s", async (_case, reply) => {
    await openPage(stub([], { [TASK_PATH]: reply }));

    expect(action()).toBeNull();
  });

  it("while find is open", async () => {
    const user = userEvent.setup();
    await openPage(stub([]));

    await user.click(screen.getByRole("button", { name: "Find in task" }));

    expect(action()).toBeNull();
  });

  it("in edit mode", async () => {
    const user = userEvent.setup();
    await openPage(stub([]));

    await openEditor(user);

    expect(action()).toBeNull();
  });
});

describe("a change while the button holds focus", () => {
  it("says the new text when a step edit outside the app changes the step", async () => {
    const daemon = stub([]);
    await openPage(daemon);
    shownAction().focus();

    await taskChanged(daemon, onStep({ step: "approve" }));

    await waitFor(() => {
      expect(shownAction().getAttribute("aria-label")).toBe("Start approve");
    });
    await frame();
    expect(spoken()).toEqual(["Start approve"]);
  });

  it.each([
    ["the action part", () => shownAction()],
    ["the menu part", () => menuPart()],
  ])("changes Open to Start with no reload when the chat fails, and moves focus from %s to Start", async (_part, part) => {
    const daemon = stub([chat(1)]);
    await openPage(daemon);
    const taskReads = countReads(daemon, TASK_PATH);
    part().focus();

    await daemon.change([chat(1, "failed")]);

    await waitFor(() => {
      expect(shownAction().getAttribute("aria-label")).toBe("Start research");
    });
    expect(document.activeElement).toBe(shownAction());
    await frame();
    // The reader speaks the name of the control that takes focus.
    expect(spoken()).toEqual(["The research chat failed."]);
    expect(taskReads()).toBe(0);
  });

  it("moves focus from Start to the action part of Open when a chat of the step starts elsewhere", async () => {
    const daemon = stub([]);
    await openPage(daemon);
    shownAction().focus();

    await daemon.change([chat(1)]);

    await waitFor(() => {
      expect(shownAction().getAttribute("aria-label")).toBe("Open research");
    });
    expect(document.activeElement).toBe(shownAction());
    await frame();
    expect(spoken()).not.toContain("Open research");
  });

  it("moves focus to Start from the open menu of Open when the chat fails", async () => {
    const user = userEvent.setup();
    const daemon = stub([chat(1)]);
    await openPage(daemon);
    await user.click(menuPart());
    await screen.findByRole("menu");

    await daemon.change([chat(1, "failed")]);

    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Start research" }));
    });
  });
  it("moves focus to the h1 when the task loses its workflow", async () => {
    const daemon = stub([]);
    await openPage(daemon);
    shownAction().focus();

    await taskChanged(daemon, task());

    await waitFor(() => {
      expect(action()).toBeNull();
    });
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
  });

  it("keeps focus in the find field when Cmd+F hides the button and the task then loses its workflow", async () => {
    const user = userEvent.setup();
    const daemon = stub([]);
    const router = await openPage(daemon);
    render(<FindShortcut router={router} />);
    shownAction().focus();

    await user.keyboard("{Meta>}f{/Meta}");

    const findField = within(screen.getByRole("search", { name: "Find" })).getByRole("searchbox");
    expect(document.activeElement).toBe(findField);
    const h1Focused = headingFocusWatch();

    await taskChanged(daemon, task());

    await waitFor(() => {
      expect(field("Workflow").textContent).not.toBe("dev");
    });
    expect(document.activeElement).toBe(findField);
    expect(h1Focused).not.toHaveBeenCalled();
  });

  it("keeps focus in the find field when Cmd+F hides Open while its menu part holds focus beside the panel of its chat", async () => {
    const user = userEvent.setup();
    const daemon = stub([chat(1)]);
    const router = await openPage(daemon, `${PAGE}?chat=1`);
    render(<FindShortcut router={router} />);
    menuPart().focus();

    await user.keyboard("{Meta>}f{/Meta}");

    const findField = within(screen.getByRole("search", { name: "Find" })).getByRole("searchbox");
    await frame();
    expect(document.activeElement).toBe(findField);
  });

  it("leaves focus where it is when Edit hides the button, the editor closes, and the task then loses its workflow", async () => {
    const user = userEvent.setup();
    const daemon = stub([]);
    await openPage(daemon);
    const button = shownAction();
    button.focus();

    // WebKit does not focus a clicked button, so focus stays on the step action.
    fireEvent.click(within(screen.getByRole("main")).getByRole("button", { name: "Edit" }));

    expect(await screen.findByRole("textbox", { name: "Title" })).toBe(document.activeElement);
    expect(button.isConnected).toBe(false);

    await user.click(screen.getByRole("button", { name: "Cancel" }));

    shownAction();
    const focused = document.activeElement;
    const h1Focused = headingFocusWatch();

    await taskChanged(daemon, task());

    await waitFor(() => {
      expect(action()).toBeNull();
    });
    expect(document.activeElement).toBe(focused);
    expect(h1Focused).not.toHaveBeenCalled();
  });

  it("moves focus to the panel heading when the open chat becomes the chat of the action", async () => {
    const daemon = stub([chat(1), chat(2, "failed")]);
    await openPage(daemon, `${PAGE}?chat=2`);
    shownAction().focus();
    const h1Focused = headingFocusWatch();

    await daemon.change([chat(1), chat(2)]);

    await waitFor(() => {
      expectOpenChatShown();
    });
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: "Claude · research" }));
    expect(h1Focused).not.toHaveBeenCalled();
  });

  it("moves focus to the panel heading when the action part becomes disabled while it holds focus", async () => {
    const daemon = stub([chat(1), chat(2)]);
    daemon.records([chat(3)]);
    await openPage(daemon, `${PAGE}?chat=3`);
    const button = shownAction();
    button.focus();
    const h1Focused = headingFocusWatch();

    await daemon.change([chat(1), chat(2), chat(3)]);

    await waitFor(() => {
      expect(button.hasAttribute("disabled")).toBe(true);
    });
    expect(shownAction()).toBe(button);
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: "Claude · research" }));
    expect(h1Focused).not.toHaveBeenCalled();
  });

  it("moves focus to the panel heading also when the engine blurred the action part as it became disabled", async () => {
    const daemon = stub([chat(1), chat(2)]);
    daemon.records([chat(3)]);
    await openPage(daemon, `${PAGE}?chat=3`);
    const button = shownAction();
    button.focus();
    // As an engine that blurs the part in the commit that disables it, and does not focus a disabled part.
    const setAttribute = button.setAttribute.bind(button);
    const focus = button.focus.bind(button);
    vi.spyOn(button, "setAttribute").mockImplementation((name, value) => {
      setAttribute(name, value);
      if (name === "disabled") {
        button.blur();
      }
    });
    vi.spyOn(button, "focus").mockImplementation((options) => {
      if (!button.hasAttribute("disabled")) {
        focus(options);
      }
    });

    await daemon.change([chat(1), chat(2), chat(3)]);

    await waitFor(() => {
      expect(button.hasAttribute("disabled")).toBe(true);
    });
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: "Claude · research" }));
  });

  describe("after a change of the control under StrictMode", () => {
    /** Under StrictMode, Start changes to Open while it holds focus; then Edit takes focus. */
    async function changedUnderFocus(): Promise<{ daemon: TaskChatsStub; edit: HTMLElement }> {
      const daemon = stub([]);
      await openPage(daemon, PAGE, true);
      shownAction().focus();
      await daemon.change([chat(1)]);
      await waitFor(() => {
        expect(shownAction().getAttribute("aria-label")).toBe("Open research");
      });
      expect(document.activeElement).toBe(shownAction());
      const edit = within(screen.getByRole("main")).getByRole("button", { name: "Edit" });
      edit.focus();
      return { daemon, edit };
    }

    it("leaves focus where it is when the control changes again", async () => {
      const { daemon, edit } = await changedUnderFocus();

      await daemon.change([chat(1, "failed")]);

      await waitFor(() => {
        expect(shownAction().getAttribute("aria-label")).toBe("Start research");
      });
      expect(document.activeElement).toBe(edit);
    });

    it("leaves focus where it is when the task then loses its workflow", async () => {
      const { daemon, edit } = await changedUnderFocus();

      await taskChanged(daemon, task());

      await waitFor(() => {
        expect(action()).toBeNull();
      });
      expect(document.activeElement).toBe(edit);
    });
  });

  it("moves focus to the panel heading and says the chat is in its chats when the start answers the open chat", async () => {
    const user = userEvent.setup();
    const daemon = stub([chat(1), chat(2, "failed")]);
    const router = await openPage(daemon, `${PAGE}?chat=2`);
    const entries = router.history.length;
    shownAction().focus();
    const send = await pressHeld(user, daemon);

    expect(shownAction().getAttribute("aria-label")).toBe("Start research, starting");

    await answer(send, answerWith(daemon, chat(2), false, [chat(1), chat(2)]));

    await waitFor(() => {
      expectOpenChatShown();
    });
    expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: "Claude · research" }));
    expect(router.state.location.search).toEqual({ chat: "2" });
    expect(router.history.length).toBe(entries);
    expect(spoken().filter((words) => words === "The research chat of SAGA-3 is in its chats.")).toHaveLength(1);
  });
});

describe("a chat that fails at once", () => {
  function failedSpoken(): number {
    return spoken().filter((words) => words.includes("failed")).length;
  }

  it.each([
    ["after the answer", false],
    ["before the answer", true],
  ])("is said one time, by the start, when its event comes %s", async (_when, early) => {
    const user = userEvent.setup();
    const daemon = stub([]);
    const router = await openPage(daemon);
    const send = await pressHeld(user, daemon);

    if (early) {
      await daemon.change([chat(1, "failed")]);
    }
    await answer(send, answerWith(daemon, chat(1, "failed")));
    if (!early) {
      await daemon.change([chat(1, "failed")]);
    }

    await waitFor(() => {
      expect(router.state.location.search).toEqual({ chat: "1" });
    });
    await frame();
    expect(spoken()).toContain("The research chat of SAGA-3 failed.");
    expect(failedSpoken()).toBe(1);
  });

  it("is said one time while the editor is open, and not again when it closes", async () => {
    const user = userEvent.setup();
    const daemon = stub([]);
    const router = await openPage(daemon);
    const send = await pressHeld(user, daemon);
    await openEditor(user);

    await answer(send, answerWith(daemon, chat(1, "failed")));
    await daemon.change([chat(1, "failed")]);
    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await screen.findByRole("heading", { level: 1 });
    await frame();

    expect(router.state.location.search).toEqual({});
    expect(spoken()).toContain("The research chat of SAGA-3 failed.");
    expect(failedSpoken()).toBe(1);
  });

  it("is said one time for a task in a final status", async () => {
    const user = userEvent.setup();
    const daemon = stub([], { [TASK_PATH]: onStep({ status: "Done" }) });
    await openPage(daemon);
    const send = await pressHeld(user, daemon);
    await openEditor(user);

    await answer(send, answerWith(daemon, chat(1, "failed")));
    await daemon.change([chat(1, "failed")]);
    await frame();

    expect(spoken()).toContain("The research chat of SAGA-3 failed.");
    expect(failedSpoken()).toBe(1);
  });

  it("is not said by the list when the list reads it after the start ended, and a later change is", async () => {
    const user = userEvent.setup();
    const daemon = stub([]);
    await openPage(daemon);
    const send = await pressHeld(user, daemon);
    await openEditor(user);

    // The refetch of the start still lists no chat.
    await answer(send, answerWith(daemon, chat(1, "failed"), true, []));
    await waitFor(() => {
      expect(spoken()).toContain("The research chat of SAGA-3 failed.");
    });
    await daemon.change([chat(1, "failed")]);
    await frame();

    expect(failedSpoken()).toBe(1);

    await daemon.change([chat(1, "needs-you")]);
    await frame();

    expect(spoken()).toContain("The research chat needs you.");
  });
});

describe("a chat that a usage limit stops at once", () => {
  function limitChat(state: "needs-you" | "failed"): Chat {
    return { ...chat(1, state), limit: { resetsAt: "2026-10-22T18:20:00.000Z" } } as Chat;
  }

  it.each(["needs-you", "failed"] as const)("is said one time, by the start, when it is %s", async (state) => {
    const user = userEvent.setup();
    const daemon = stub([]);
    await openPage(daemon);
    const send = await pressHeld(user, daemon);
    await openEditor(user);

    await answer(send, answerWith(daemon, limitChat(state)));
    await daemon.change([limitChat(state)]);
    await frame();

    expect(spoken()).toContain("The research chat of SAGA-3 stopped on a usage limit.");
    expect(spoken().filter((words) => ["usage limit", "failed", "needs you"].some((part) => words.includes(part)))).toHaveLength(1);
  });
});

describe("a restart", () => {
  function dialog(): HTMLElement {
    return screen.getByRole("alertdialog");
  }

  async function chooseRestart(user: User): Promise<HTMLElement> {
    await user.click(menuPart());
    const menu = await screen.findByRole("menu");
    await user.click(within(menu).getByRole("menuitem", { name: "Restart research" }));
    return screen.findByRole("alertdialog");
  }

  /** Chooses Restart, confirms it with the answer held, and waits for the busy control. */
  async function restartHeld(user: User, daemon: TaskChatsStub, confirm = "Stop and restart") {
    const send = holdStart(daemon);
    await chooseRestart(user);
    await user.click(within(dialog()).getByRole("button", { name: confirm }));
    await waitFor(() => {
      expect(shownAction().getAttribute("aria-label")).toBe("Restarting research");
    });
    return send;
  }

  it("asks first, and Cancel sends nothing and returns focus to the menu part", async () => {
    const user = userEvent.setup();
    const daemon = stub([chat(1), chat(2)]);
    await openPage(daemon);

    await chooseRestart(user);

    expect(dialog()).toBe(screen.getByRole("alertdialog", { name: "Stop the agent in chat 2 of SAGA-3?" }));

    await user.click(within(dialog()).getByRole("button", { name: "Cancel" }));

    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(document.activeElement).toBe(menuPart());
    expect(daemon.starts()).toBe(0);
  });

  it("sends one restart, waits on the busy control with focus on the menu part, and opens the new chat by a push", async () => {
    const user = userEvent.setup();
    const daemon = stub([chat(1), chat(2)]);
    const router = await openPage(daemon);
    const entries = router.history.length;

    const send = await restartHeld(user, daemon);

    const button = shownAction();
    expect(button.textContent).toBe("Restartingresearch");
    expect(spinning(button)).toBe(true);
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(menuPart().getAttribute("aria-label")).toBe("More research actions, restarting");
    expect(menuPart().getAttribute("aria-disabled")).toBe("true");
    await waitFor(() => {
      expect(document.activeElement).toBe(menuPart());
    });
    expect(daemon.requests.filter(({ method }) => method === "POST")).toEqual([
      expect.objectContaining({ path: CHATS_PATH, body: { client: CHAT_CLIENT, restart: true } }),
    ]);

    // The list can hold the new chat before the answer.
    await daemon.change([chat(1), chat(2), chat(3)]);
    expect(shownAction().getAttribute("aria-label")).toBe("Restarting research");

    await answer(send, answerWith(daemon, chat(3), true, [chat(1), chat(2), chat(3)]));

    await waitFor(() => {
      expect(router.state.location.search).toEqual({ chat: "3" });
    });
    expect(router.history.length).toBe(entries + 1);
    const heading = await screen.findByRole("heading", { level: 2, name: "Claude · research" });
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
    expectOpenChatShown();
    await frame();
    expect(spoken()).toContain("Restarting the research chat of SAGA-3");
    expect(spoken()).toContain("The research chat of SAGA-3 restarted.");
    expect(daemon.restarts()).toBe(1);
  });

  it("replaces the chat that the panel shows, from the menu part of the disabled action part", async () => {
    const user = userEvent.setup();
    const daemon = stub([chat(1), chat(2, "needs-you")]);
    const router = await openPage(daemon, `${PAGE}?chat=2`);
    expectOpenChatShown();

    const send = await restartHeld(user, daemon, "Restart");

    expect(shownAction().hasAttribute("disabled")).toBe(false);
    await answer(send, answerWith(daemon, chat(3), true, [chat(1), chat(2, "needs-you"), chat(3)]));

    await waitFor(() => {
      expect(router.state.location.search).toEqual({ chat: "3" });
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: "Claude · research" }));
    });
    await frame();
    expect(spoken()).toContain("The research chat of SAGA-3 restarted.");
  });

  it("opens the new chat when focus waits on the heading of the panel that shows the old chat", async () => {
    const user = userEvent.setup();
    const daemon = stub([chat(1), chat(2)]);
    const router = await openPage(daemon, `${PAGE}?chat=2`);
    const send = await restartHeld(user, daemon);
    screen.getByRole("heading", { level: 2, name: "Claude · research" }).focus();

    await answer(send, answerWith(daemon, chat(3), true, [chat(1), chat(2), chat(3)]));

    await waitFor(() => {
      expect(router.state.location.search).toEqual({ chat: "3" });
    });
  });

  it("says the restart and opens no panel when the editor took focus during the wait", async () => {
    const user = userEvent.setup();
    const daemon = stub([chat(1), chat(2)]);
    const router = await openPage(daemon);
    const send = await restartHeld(user, daemon);
    await openEditor(user);

    await answer(send, answerWith(daemon, chat(3), true, [chat(1), chat(2), chat(3)]));

    await waitFor(() => {
      expect(spoken()).toContain("The research chat of SAGA-3 restarted.");
    });
    expect(router.state.location.search).toEqual({});
  });

  it("says that the new chat failed", async () => {
    const user = userEvent.setup();
    const daemon = stub([chat(1), chat(2)]);
    await openPage(daemon);
    const send = await restartHeld(user, daemon);

    await answer(send, answerWith(daemon, chat(3, "failed"), true, [chat(1), chat(2), chat(3, "failed")]));

    await waitFor(() => {
      expect(spoken()).toContain("The research chat of SAGA-3 failed.");
    });
    expect(spoken()).not.toContain("The research chat of SAGA-3 restarted.");
  });

  it("shows the failure notice of a refused restart, and Open again", async () => {
    const user = userEvent.setup();
    const daemon = stub([chat(1), chat(2)]);
    await openPage(daemon);
    const send = await restartHeld(user, daemon);

    await answer(send, refusalReply(409, { kind: "daemon", code: "step-stale", message: "research is not a step of dev" }));

    await waitFor(() => {
      expect(useNoticeStore.getState().notices).toEqual([
        expect.objectContaining({
          key: "chat-start-failure:SAGA-3",
          form: "failure",
          title: "The research chat of SAGA-3 did not restart",
          line: "The daemon refused the restart. Its own words are below.",
          words: ["daemon/step-stale · research is not a step of dev"],
        }),
      ]);
    });
    await waitFor(() => {
      expect(shownAction().getAttribute("aria-label")).toBe("Open research");
    });
    expect(spinning(shownAction())).toBe(false);
    expect(document.activeElement).toBe(menuPart());
  });

  it("shows Start of the new step with focus on it after a refusal with chat-not-current", async () => {
    const user = userEvent.setup();
    const daemon = stub([chat(1), chat(2)]);
    await openPage(daemon);
    const send = await restartHeld(user, daemon);
    await taskChanged(daemon, onStep({ step: "approve" }));
    await frame();
    expect(shownAction().getAttribute("aria-label")).toBe("Restarting research");

    await answer(send, refusalReply(409, {
      kind: "daemon",
      code: "chat-not-current",
      message: "SAGA-3 moved to the step \"approve\" while the agent of chat 2 stopped, so no chat started",
    }));

    await waitFor(() => {
      expect(shownAction().getAttribute("aria-label")).toBe("Start approve");
    });
    expect(document.activeElement).toBe(shownAction());
    expect(useNoticeStore.getState().notices).toEqual([
      expect.objectContaining({
        line: "The task moved to another step while the agent of chat 2 stopped. Chat 2 stopped, and no new chat started.",
      }),
    ]);
  });

  it("closes the dialog with Nothing restarted when chat 2 is no longer the chat of its step, and focuses the h1 in place of the gone menu part", async () => {
    const user = userEvent.setup();
    const daemon = stub([chat(1), chat(2)]);
    await openPage(daemon);
    await chooseRestart(user);

    await daemon.change([chat(1), chat(2, "failed")]);

    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    expect(useNoticeStore.getState().notices).toEqual([
      expect.objectContaining({
        key: "chat-restart-skipped:SAGA-3",
        form: "warning",
        title: "Nothing restarted",
        line: "Chat 2 of SAGA-3 is no longer the chat of its step.",
      }),
    ]);
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
    });
    expect(shownAction().getAttribute("aria-label")).toBe("Start research");
    expect(daemon.starts()).toBe(0);
  });

  it("returns focus to the h1 when the step action left during the dialog", async () => {
    const user = userEvent.setup();
    const daemon = stub([chat(1), chat(2)]);
    await openPage(daemon);
    await chooseRestart(user);

    await taskChanged(daemon, task());

    await waitFor(() => {
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole("heading", { level: 1 }));
    });
  });

  it("closes the notice of a skipped restart when a later restart starts", async () => {
    const user = userEvent.setup();
    const daemon = stub([chat(1), chat(2)]);
    await openPage(daemon);
    await chooseRestart(user);
    await daemon.change([chat(1), chat(2, "failed"), chat(3)]);
    await waitFor(() => {
      expect(useNoticeStore.getState().notices).toHaveLength(1);
    });

    await restartHeld(user, daemon, "Stop and restart");

    expect(useNoticeStore.getState().notices).toEqual([]);
  });
});

describe("a pending write of the task", () => {
  it("names both parts of Open with the wait", async () => {
    const user = userEvent.setup();
    const daemon = stub([chat(2)]);
    const { reply } = heldBack();
    daemon.replies[`PATCH ${TASK_PATH}`] = reply;
    await openPage(daemon);

    await user.click(within(field("Priority")).getByRole("button"));
    const menu = await screen.findByRole("menu", { name: "Priority" });
    await user.click(within(menu).getByRole("menuitemradio", { name: "high" }));

    await waitFor(() => {
      expect(shownAction().getAttribute("aria-label")).toBe("Open research, waiting");
    });
    expect(menuPart().getAttribute("aria-label")).toBe("More research actions, waiting");
    expect(menuPart().getAttribute("aria-disabled")).toBe("true");
    expect(spinning(shownAction())).toBe(true);
  });

  it("follows a step change in the sidebar at once, and waits for its write before a start", async () => {
    const user = userEvent.setup();
    const daemon = stub([]);
    const { reply, answer: sendPatch } = heldBack();
    daemon.replies[`PATCH ${TASK_PATH}`] = reply;
    await openPage(daemon);

    await user.click(within(field("Step")).getByRole("button"));
    const menu = await screen.findByRole("menu", { name: "Step" });
    await user.click(within(menu).getByRole("menuitemradio", { name: "approve" }));

    const button = shownAction();
    await waitFor(() => {
      expect(button.getAttribute("aria-label")).toBe("Start approve");
    });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(spinning(button)).toBe(true);
    await user.click(button);
    expect(daemon.starts()).toBe(0);

    daemon.replies[TASK_PATH] = onStep({ step: "approve" });
    await act(async () => {
      sendPatch(successReply({ id: "SAGA-3" }));
    });

    await waitFor(() => {
      expect(button.getAttribute("aria-disabled")).not.toBe("true");
    });
    expect(spinning(button)).toBe(false);
  });
});

describe("the tooltip", () => {
  const PAST_FOCUS = 200;

  function settle(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, PAST_FOCUS));
  }

  function stepText(): HTMLElement {
    return shownAction().lastElementChild as HTMLElement;
  }

  async function tabToAction(user: User): Promise<void> {
    while (document.activeElement !== shownAction()) {
      await user.tab();
    }
  }

  function hideStepText(element = stepText()): void {
    Object.defineProperty(element, "checkVisibility", { configurable: true, value: () => false });
  }

  it("does not open while the whole text shows", async () => {
    const user = userEvent.setup();
    await openPage(stub([]));

    await tabToAction(user);
    await settle();

    expect(screen.queryByText("Start research", { selector: "[data-side], [data-side] *" })).toBeNull();
  });

  it.each([
    ["hidden", hideStepText],
    ["cut", (element: HTMLElement) => {
      Object.defineProperty(element, "checkVisibility", { configurable: true, value: () => true });
      Object.defineProperty(element, "scrollWidth", { configurable: true, value: 200 });
      Object.defineProperty(element, "clientWidth", { configurable: true, value: 120 });
    }],
  ])("shows the full text on keyboard focus while the step text is %s", async (_case, shorten) => {
    const user = userEvent.setup();
    await openPage(stub([]));
    shorten(stepText());

    await tabToAction(user);

    expect(await screen.findByText("Start research", { selector: "[data-side], [data-side] *" })).toBeTruthy();
  });

  it("shows the full text of Open on keyboard focus of the action part", async () => {
    const user = userEvent.setup();
    await openPage(stub([chat(2)]));
    hideStepText();

    await tabToAction(user);

    expect(await screen.findByText("Open research", { selector: "[data-side], [data-side] *" })).toBeTruthy();
  });

  it("shows the full text of Open on hover while the action part is disabled", async () => {
    const user = userEvent.setup();
    await openPage(stub([chat(2)]), `${PAGE}?chat=2`);
    hideStepText();

    await user.hover(shownAction().parentElement!);

    expect(await screen.findByText("Open research", { selector: "[data-side], [data-side] *" }, { timeout: 1500 }))
      .toBeTruthy();
  });
});

describe("the agent choice", () => {
  /** SAGA-3 with Claude and Codex offered, a full read that answers `answer`, and a step that prefers Codex. */
  function agents(chats: Chat[], answer = READY): TaskChatsStub {
    const [research, approve] = WORKFLOW.steps;

    return stub(chats, {
      "/setup?mode=start": successReply(startOf(READY)),
      [FULL_SKIPPED]: successReply(answer),
      "/workflows/dev": successReply({ ...WORKFLOW, steps: [{ ...research!, agent: "codex" }, approve!] }),
    });
  }

  async function openWithAgents(daemon: TaskChatsStub): Promise<Router> {
    const router = await openPage(daemon);
    await agentListSettled(router, daemon);
    await frame();
    return router;
  }

  function noMenuPart(): boolean {
    return screen.queryByRole("button", { name: /^More research actions/ }) === null;
  }

  async function openMenu(user: User): Promise<HTMLElement> {
    await user.click(menuPart());
    return screen.findByRole("menu");
  }

  it("is not there with one ready agent: Start has no menu part", async () => {
    await openWithAgents(agents([], CODEX_LOGGED_OUT));

    expect(shownAction()).toBe(screen.getByRole("button", { name: "Start research" }));
    expect(shownAction().className).toContain(BUTTON_FILLED_CLASS);
    expect(noMenuPart()).toBe(true);
  });

  it("offers the ready agents under Start research in, and marks the step agent", async () => {
    const user = userEvent.setup();
    await openWithAgents(agents([]));

    expect(shownAction().getAttribute("aria-label")).toBe("Start research");
    const menu = await openMenu(user);

    const group = within(menu).getByRole("group", { name: "Start research in" });
    expect(itemNames(group)).toEqual(["Start research in Claude", "Start research in Codex, step agent"]);
    expect(within(group).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Claude", "Codexstep agent"]);
  });

  it("starts the chat in the picked agent, says the agent, and moves focus to the heading of the chat", async () => {
    const user = userEvent.setup();
    const daemon = agents([]);
    const router = await openWithAgents(daemon);
    daemon.replies[START] = answerWith(daemon, chat(1));
    const menu = await openMenu(user);

    await user.click(within(menu).getByRole("menuitem", { name: "Start research in Claude" }));

    await waitFor(() => {
      expect(router.state.location.search).toEqual({ chat: "1" });
    });
    const heading = await screen.findByRole("heading", { level: 2, name: "Claude · research" });
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
    expect(daemon.startBodies()).toEqual([{ client: CHAT_CLIENT, agent: "claude" }]);
    expect(spoken()).toContain("Starting the research chat of SAGA-3 in Claude");
  });

  it("opens the chat of a pick whose answer arrives while the agent menu still closes", async () => {
    const user = userEvent.setup();
    const daemon = agents([]);
    const router = await openWithAgents(daemon);
    daemon.replies[START] = answerWith(daemon, chat(1));
    const menu = await openMenu(user);
    holdClosingPopup(menu);

    await user.click(within(menu).getByRole("menuitem", { name: "Start research in Claude" }));

    await waitFor(() => {
      expect(router.state.location.search).toEqual({ chat: "1" });
    });
    const heading = await screen.findByRole("heading", { level: 2, name: "Claude · research" });
    await waitFor(() => {
      expect(document.activeElement).toBe(heading);
    });
  });

  it("sends no agent from the main action", async () => {
    const user = userEvent.setup();
    const daemon = agents([]);
    await openWithAgents(daemon);
    daemon.replies[START] = answerWith(daemon, chat(1));

    await user.click(shownAction());

    await waitFor(() => {
      expect(daemon.startBodies()).toEqual([{ client: CHAT_CLIENT }]);
    });
  });

  it("shows the line of a chat that runs in another agent when the daemon refuses the pick", async () => {
    const user = userEvent.setup();
    const daemon = agents([]);
    await openWithAgents(daemon);
    daemon.replies[START] = refusalReply(409, {
      kind: "daemon",
      code: "chat-agent-differs",
      message: "the chat of the step runs in claude",
    });
    const menu = await openMenu(user);

    await user.click(within(menu).getByRole("menuitem", { name: "Start research in Codex, step agent" }));

    await waitFor(() => {
      expect(useNoticeStore.getState().notices).toEqual([
        expect.objectContaining({
          title: "The research chat of SAGA-3 did not start",
          line: "The research chat of SAGA-3 already runs in another agent, so no Codex chat started.",
        }),
      ]);
    });
  });

  it("has no agent items on Open, and Open reads no agent list", async () => {
    const user = userEvent.setup();
    const daemon = agents([chat(2)]);
    await openPage(daemon);
    await frame();

    const menu = await openMenu(user);

    expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Restart research"]);
    expect(within(menu).queryByRole("group")).toBeNull();
    expect(readsOf(daemon, FULL_SKIPPED)).toBe(0);
  });

  it("reads the agent list again when the answer of a restart arrives while the action is Open", async () => {
    const user = userEvent.setup();
    const daemon = agents([chat(1), chat(2)]);
    await openPage(daemon);
    const send = holdStart(daemon);
    const menu = await openMenu(user);
    await user.click(within(menu).getByRole("menuitem", { name: "Restart research" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Stop and restart" }));
    await waitFor(() => {
      expect(daemon.restarts()).toBe(1);
    });

    expect(readsOf(daemon, FULL_SKIPPED)).toBe(1);

    await answer(send, answerWith(daemon, chat(3), true, [chat(1), chat(2), chat(3)]));

    await waitFor(() => {
      expect(readsOf(daemon, FULL_SKIPPED)).toBe(2);
    });
  });

  it("keeps the items of an open menu when a new answer comes, and applies it after the menu closes", async () => {
    const user = userEvent.setup();
    const router = await openWithAgents(agents([]));
    const menu = await openMenu(user);

    await newAnswer(router, CODEX_LOGGED_OUT);

    expect(itemNames(menu)).toEqual(["Start research in Claude", "Start research in Codex, step agent"]);

    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(noMenuPart()).toBe(true);
    });
    expect(document.activeElement).toBe(shownAction());
  });

  it("keeps the mark of an open menu when the clock passes the reset time of the limit of the step agent", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const setInterval = vi.spyOn(globalThis, "setInterval");
    onTestFinished(() => {
      setInterval.mockRestore();
      vi.useRealTimers();
    });
    const resetsAt = new Date(Date.now() + 30 * 60_000).toISOString();
    const codexAtLimit = setupStatus({
      agents: [agentEntry("claude"), agentEntry("codex", { limit: { resetsAt } })],
      defaultAgent: "claude",
    });
    const user = userEvent.setup();
    await openWithAgents(agents([], codexAtLimit));
    const menu = await openMenu(user);
    const atLimit = ["Start research in Claude, default", "Start research in Codex"];

    expect(itemNames(menu)).toEqual(atLimit);

    vi.setSystemTime(Date.now() + 31 * 60_000);
    act(() => {
      for (const [tick, delay] of setInterval.mock.calls) {
        if (delay === 60_000) {
          tick();
        }
      }
    });

    expect(itemNames(menu)).toEqual(atLimit);

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });

    expect(itemNames(await openMenu(user))).toEqual(["Start research in Claude", "Start research in Codex, step agent"]);
  });

  it("drops the agents that an open menu kept when Start leaves, so a later Start shows the new answer", async () => {
    const user = userEvent.setup();
    const daemon = agents([]);
    const router = await openWithAgents(daemon);
    await openMenu(user);
    await newAnswer(router, CODEX_LOGGED_OUT);

    await daemon.change([chat(1)]);
    await waitFor(() => {
      expect(shownAction().getAttribute("aria-label")).toBe("Open research");
    });
    await daemon.change([chat(1, "failed")]);

    await waitFor(() => {
      expect(shownAction().getAttribute("aria-label")).toBe("Start research");
    });
    expect(noMenuPart()).toBe(true);
  });

  describe("focus when the menu part comes or goes", () => {
    it("stays on the action part when the menu part comes", async () => {
      const router = await openWithAgents(agents([], CODEX_LOGGED_OUT));
      act(() => {
        shownAction().focus();
      });

      await newAnswer(router, READY);

      expect(noMenuPart()).toBe(false);
      expect(document.activeElement).toBe(shownAction());
      expect(shownAction().getAttribute("aria-label")).toBe("Start research");
    });

    it("does not move when the menu part comes while focus is elsewhere", async () => {
      const router = await openWithAgents(agents([], CODEX_LOGGED_OUT));
      const edit = within(screen.getByRole("main")).getByRole("button", { name: "Edit" });
      act(() => {
        edit.focus();
      });

      await newAnswer(router, READY);

      expect(noMenuPart()).toBe(false);
      expect(document.activeElement).toBe(edit);
    });

    it.each([
      ["the menu part", () => menuPart()],
      ["the action part", () => shownAction()],
    ])("moves to the action part when the menu part goes while %s holds focus", async (_case, holder) => {
      const router = await openWithAgents(agents([]));
      act(() => {
        holder().focus();
      });

      await newAnswer(router, CODEX_LOGGED_OUT);

      expect(noMenuPart()).toBe(true);
      expect(document.activeElement).toBe(shownAction());
    });

    it("leaves focus on <body> when the task loses its workflow after the menu part came while the action part held focus", async () => {
      const daemon = agents([], CODEX_LOGGED_OUT);
      const router = await openWithAgents(daemon);
      act(() => {
        shownAction().focus();
      });
      await newAnswer(router, READY);
      expect(noMenuPart()).toBe(false);
      act(() => {
        shownAction().blur();
      });
      const h1Focused = headingFocusWatch();

      await taskChanged(daemon, task());

      await waitFor(() => {
        expect(action()).toBeNull();
      });
      expect(document.activeElement).toBe(document.body);
      expect(h1Focused).not.toHaveBeenCalled();
    });
  });

  describe("the busy names", () => {
    it("say starting on both parts while a start is pending", async () => {
      const user = userEvent.setup();
      const daemon = agents([]);
      await openWithAgents(daemon);
      holdStart(daemon);

      await user.click(shownAction());

      await waitFor(() => {
        expect(shownAction().getAttribute("aria-label")).toBe("Start research, starting");
      });
      expect(menuPart().getAttribute("aria-label")).toBe("More research actions, starting");
      expect(menuPart().getAttribute("aria-disabled")).toBe("true");
      expect(shownAction().getAttribute("aria-disabled")).toBe("true");
    });

    async function changePriority(user: User): Promise<void> {
      await user.click(within(field("Priority")).getByRole("button"));
      const menu = await screen.findByRole("menu", { name: "Priority" });
      await user.click(within(menu).getByRole("menuitemradio", { name: "high" }));
    }

    it("say waiting on both parts while a write of the task is pending", async () => {
      const user = userEvent.setup();
      const daemon = agents([]);
      daemon.replies[`PATCH ${TASK_PATH}`] = heldBack().reply;
      await openWithAgents(daemon);

      await changePriority(user);

      await waitFor(() => {
        expect(shownAction().getAttribute("aria-label")).toBe("Start research, waiting");
      });
      expect(menuPart().getAttribute("aria-label")).toBe("More research actions, waiting");
      expect(menuPart().getAttribute("aria-disabled")).toBe("true");
    });

    it("say starting on both parts while a start and a write are pending", async () => {
      const user = userEvent.setup();
      const daemon = agents([]);
      daemon.replies[`PATCH ${TASK_PATH}`] = heldBack().reply;
      await openWithAgents(daemon);
      holdStart(daemon);
      await user.click(shownAction());
      await waitFor(() => {
        expect(daemon.starts()).toBe(1);
      });

      await changePriority(user);

      await waitFor(() => {
        expect(daemon.requests.some(({ method }) => method === "PATCH")).toBe(true);
      });
      expect(shownAction().getAttribute("aria-label")).toBe("Start research, starting");
      expect(menuPart().getAttribute("aria-label")).toBe("More research actions, starting");
    });
  });

  it.each<[string, string[], Record<string, unknown>, string]>([
    [
      "in the agent that the dialog picks",
      ["Claude"],
      { client: CHAT_CLIENT, restart: true, agent: "claude" },
      "Restarting the research chat of SAGA-3 in Claude",
    ],
    ["with no agent when the dialog picks none", [], { client: CHAT_CLIENT, restart: true }, "Restarting the research chat of SAGA-3"],
  ])("restarts %s", async (_case, picks, body, words) => {
    const user = userEvent.setup();
    const daemon = agents([chat(1), chat(2)]);
    const router = await openPage(daemon);
    const send = holdStart(daemon);
    await user.click(menuPart());
    await user.click(within(await screen.findByRole("menu")).getByRole("menuitem", { name: "Restart research" }));
    const dialog = await screen.findByRole("alertdialog");
    const field = await within(dialog).findByRole("button", { name: "Agent Codex" });
    for (const name of picks) {
      await user.click(field);
      await user.click(within(await screen.findByRole("menu", { name: "Agent" })).getByRole("menuitemradio", { name }));
    }

    await user.click(within(dialog).getByRole("button", { name: "Stop and restart" }));

    await waitFor(() => {
      expect(daemon.startBodies()).toEqual([body]);
    });
    await answer(send, answerWith(daemon, chat(3), true, [chat(1), chat(2), chat(3)]));
    await waitFor(() => {
      expect(router.state.location.search).toEqual({ chat: "3" });
    });
    await waitFor(() => {
      expect(spoken()).toContain(words);
    });
  });
});
