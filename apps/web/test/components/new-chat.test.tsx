import type { AgentSetup, ChatAgent, TransportReply } from "@tasma/protocol";
import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { CHAT_CLIENT } from "../../src/api/mutations";
import { chatDraft, NEW_CHAT_DRAFT, useChatDraftStore } from "../../src/store/chat-drafts";
import { heldFiles, useChatFilesStore } from "../../src/store/chat-files";
import { useNoticeStore } from "../../src/store/notices";
import { useUiStore } from "../../src/store/ui";
import { entry, listing, taggedEntry } from "../board-fixtures";
import { projectChatPath, projectChatRecord } from "../chat-daemon";
import {
  itemLink,
  listItem,
  newChatButton,
  pageReply,
  projectItem,
  PROJECTS,
  renderDashboard,
  START_ANSWER,
  START_LOG,
  START_POST,
  START_RECORD,
  startDaemon,
  stubLayout,
  type DashboardStub,
} from "../dashboard-fixtures";
import { codexEffortOption, modelOption, modeOption } from "../chat-fixtures";
import { attach, BUILD_BASE64, itemWords, pasteFiles, rowItems, stubObjectUrls, textFile, waitingRead } from "../composer-files";
import { heldBack, refusalReply, setupStatus, startOf, stubHitTest, stubThreadDom, successReply } from "../helpers";
import { fileOf, PNG_BYTES } from "../image-fixtures";
import { focusedInMenu, menuClosed, pressPickerKey } from "../picker-keys";
import { stubWindowWidth } from "../setup/match-media";
import { frame } from "../setup/notice-store";
import { spoken } from "../update-fixtures";
import { FakeRecognition, installSpeech, removeSpeech } from "../voice-fixtures";

const STARTED = "Chat 5 of SAGA started.";

const NEW_ROW = projectItem("SAGA", 5, 0, { title: "Plan the release" });

const OLD_ROW = listItem("ACME-7", 1, 90, { title: "Ship the release" });

const LISTED = pageReply([NEW_ROW, OLD_ROW]);

function field(): HTMLTextAreaElement {
  return screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message input" });
}

function findField(): Promise<HTMLTextAreaElement> {
  return screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Message input" });
}

function sendButton(): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
}

/** The Project trigger, with a project or with none. */
const PROJECT_TRIGGER = /^Project: |^Select a project$/;

function region(): HTMLElement {
  return screen.getByRole("region", { name: "New chat" });
}

function trigger(name: RegExp | string = PROJECT_TRIGGER): HTMLElement {
  return within(region()).getByRole("button", { name });
}

function findTrigger(name: RegExp | string): Promise<HTMLElement> {
  return within(region()).findByRole("button", { name });
}

async function pickValue(user: ReturnType<typeof userEvent.setup>, name: RegExp | string, value: string) {
  await user.click(trigger(name));
  await user.click(await screen.findByRole("menuitemradio", { name: value }));
  await waitFor(() => {
    expect(screen.queryByRole("menu")).toBeNull();
  });
}

async function waiting(user: ReturnType<typeof userEvent.setup>) {
  await user.type(field(), "Plan the release{Enter}");
  await waitFor(() => {
    expect(screen.getByText("Plan the release")).toBeTruthy();
  });
}

function viewHeading(): HTMLElement {
  return screen.getByRole("heading", { level: 2, name: "New chat" });
}

function listbox(): HTMLElement | null {
  return screen.queryByRole("listbox", { name: "Commands" });
}

function rowTexts(): string[] {
  return within(listbox()!).getAllByRole("option").map((row) => row.getAttribute("aria-label")!.split(", ")[0]!);
}

/** The element that the field names in `aria-controls`. */
function controlled(): HTMLElement | null {
  const id = field().getAttribute("aria-controls");
  return id === null ? null : document.getElementById(id);
}

function liveRegion(): HTMLElement {
  return document.querySelector<HTMLElement>('.aui-thread-viewport-footer > p[role="status"]')!;
}

function posts(stub: DashboardStub) {
  return stub.requests.filter(({ method }) => method === "POST");
}

function startBody(stub: DashboardStub): unknown {
  return posts(stub).find(({ path }) => path === "/projects/SAGA/chats")?.body;
}

function words(line: string): string[] {
  return spoken().filter((said) => said === line);
}

function isDocked(): boolean {
  return document.querySelector(".aui-thread-viewport-footer")!.classList.contains("sticky");
}

/** A project is selected through the filter of the address, so a text is all the view needs. */
const WITH_PROJECT = "/?new=1&project=SAGA";

const CLAUDE_COMMANDS = "/projects/SAGA/agents/claude/commands";

async function open(path: string, stub = startDaemon(), strict = false) {
  const router = await renderDashboard(stub, path, { strict });
  await findField();
  return { stub, router, user: userEvent.setup() };
}

async function answerLog(stub: DashboardStub): Promise<void> {
  await act(async () => {
    stub.answer(0, START_LOG, 5);
    await Promise.resolve();
  });
}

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

describe("the view", () => {
  it("shows the header, the picker line with no label and the message field, with the focus in the field", async () => {
    await open("/?new=1");

    expect(viewHeading().nextElementSibling?.textContent).toBe("Claude");
    expect(screen.queryByRole("link", { name: "Open task" })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Chat menu/ })).toBeNull();
    expect(screen.queryByText("Project")).toBeNull();
    expect(trigger()).toBe(within(region()).getByRole("button", { name: "Select a project" }));
    expect(field().placeholder).toBe("Send a message...");
    expect(document.activeElement).toBe(field());
    expect(isDocked()).toBe(false);
  });

  it("has the voice button, which puts the words in the field and in the draft of New chat", async () => {
    installSpeech();
    onTestFinished(removeSpeech);
    await open(WITH_PROJECT);

    fireEvent.click(screen.getByRole("button", { name: "Voice input" }));
    act(() => {
      FakeRecognition.last().audioStart();
      FakeRecognition.last().results([{ text: "Plan the release.", final: true }]);
    });

    expect(field().value).toBe("Plan the release.");
    expect(chatDraft(NEW_CHAT_DRAFT)).toBe("Plan the release.");
  });

  it.each([
    [WITH_PROJECT, {}, "New chat in SAGA"],
    ["/?new=1", {}, "New chat. Select a project."],
    ["/?new=1", { "/projects": successReply([]) }, "New chat. No projects yet."],
  ])("says the opening of %s after the focus moves", async (path, replies, line) => {
    await open(path, startDaemon(replies));
    await frame();

    expect(words(line)).toHaveLength(1);
  });

  it("takes the focus and says the opening after a navigation from another screen", async () => {
    const stub = startDaemon();
    const router = await renderDashboard(stub, "/settings");

    await act(async () => {
      await router.navigate({ to: "/", search: { new: "1", project: "SAGA" } });
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(field());
    });
    await frame();

    expect(words("New chat in SAGA")).toHaveLength(1);
  });

  it("offers Send only with a project and a text that holds a character", async () => {
    const { user } = await open(WITH_PROJECT);

    expect(sendButton().disabled).toBe(true);
    await user.type(field(), "   ");
    expect(sendButton().disabled).toBe(true);
    await user.type(field(), "Plan");
    expect(sendButton().disabled).toBe(false);
  });

  it("offers no Send with a text and no project", async () => {
    const { user } = await open("/?new=1");

    await user.type(field(), "Plan");

    expect(sendButton().disabled).toBe(true);
  });

  it("sends on Enter", async () => {
    const { user, stub } = await open(WITH_PROJECT);

    await user.type(field(), "Plan the release{Enter}");

    await waitFor(() => {
      expect(posts(stub)).toEqual([
        { method: "POST", path: "/projects/SAGA/chats", body: { text: "Plan the release", client: CHAT_CLIENT } },
      ]);
    });
  });

  it("adds a line on Shift+Enter", async () => {
    const { user, stub } = await open(WITH_PROJECT);

    await user.type(field(), "One{Shift>}{Enter}{/Shift}Two");

    expect(field().value).toBe("One\nTwo");
    expect(posts(stub)).toEqual([]);
  });

  it.each([
    [{}, "Select a project to send the message."],
    [{ "/projects": successReply([]) }, "No projects yet. Add one on the Projects screen."],
  ])("says why Enter with no project sends nothing", async (replies, line) => {
    const { user, stub } = await open("/?new=1", startDaemon(replies));

    await user.type(field(), "Plan{Enter}");
    await frame();

    expect(words(line)).toHaveLength(1);
    expect(document.activeElement).toBe(field());
    expect(posts(stub)).toEqual([]);
  });

  it("says nothing for Enter with an empty field", async () => {
    const { user } = await open("/?new=1");

    await user.type(field(), "{Enter}");
    await frame();

    expect(words("Select a project to send the message.")).toEqual([]);
  });

  it("says nothing for Enter on the Project trigger", async () => {
    const { user } = await open("/?new=1");

    await user.type(field(), "Plan");
    trigger().focus();
    await user.keyboard("{Enter}");
    await frame();

    expect(words("Select a project to send the message.")).toEqual([]);
  });

  it("gives the focus to the message field when a press of Send takes Send away", async () => {
    const { reply } = heldBack();
    const { user } = await open(WITH_PROJECT, startDaemon({ [START_POST]: reply }));

    await user.type(field(), "Plan");
    await user.click(sendButton());

    await waitFor(() => {
      expect(document.activeElement).toBe(field());
    });
  });

  it("gives the focus to the heading when Chats goes away with the focus", async () => {
    const width = stubWindowWidth("narrow");
    await open("/?new=1");

    within(screen.getByRole("main")).getByRole("link", { name: "Chats" }).focus();
    width.set("wide");

    await waitFor(() => {
      expect(document.activeElement).toBe(viewHeading());
    });
  });

  it("keeps the draft when the view closes and opens again", async () => {
    const { user } = await open("/?new=1");

    await user.type(field(), "Plan the release");
    await user.click(itemLink("ACME-7", 1));
    await screen.findByRole("heading", { level: 2, name: /^ACME-7/ });
    await user.click(newChatButton());

    await waitFor(() => {
      expect(field().value).toBe("Plan the release");
    });
    expect(document.activeElement).toBe(field());
  });
});

describe("the selected project", () => {
  it.each([
    ["the project of the filter", "/?new=1&project=SAGA", null, "Project: Saga SAGA"],
    ["the last project, with no filter", "/?new=1", "ACME", "Project: Acme ACME"],
  ])("selects %s", async (_name, path, last, name) => {
    useUiStore.setState({ lastChatProject: last });

    await open(path);

    expect(trigger(name)).toBeTruthy();
  });

  it.each([
    ["a filter project with no folder", "/?new=1&project=DUNE", "ACME"],
    ["a last project that is not in the list", "/?new=1", "GONE"],
    ["a last project with no folder", "/?new=1", "DUNE"],
    ["no last project", "/?new=1", null],
  ])("selects nothing for %s", async (_name, path, last) => {
    useUiStore.setState({ lastChatProject: last });

    await open(path);

    expect(within(trigger()).getByText("Select a project").className).toContain("text-signal");
  });

  it("offers each project, and a project with no folder as a disabled item", async () => {
    const { user } = await open("/?new=1");

    await user.click(trigger());
    const menu = await screen.findByRole("menu", { name: "Project" });

    const items = within(menu).getAllByRole("menuitemradio");
    expect(items.map((item) => item.textContent)).toEqual(["Acme ACME", "Saga SAGA", "DUNENo folder"]);
    expect(items[2]!.getAttribute("aria-disabled")).toBe("true");
    expect(menu.className).toContain("max-h-(--available-height)");
  });

  it("names a project with no folder by its name when it has one", async () => {
    const replies = { "/projects": successReply([{ tag: "NOTE", name: "Notes" }]) };
    const { user } = await open("/?new=1", startDaemon(replies));

    await user.click(trigger());
    const menu = await screen.findByRole("menu", { name: "Project" });

    expect(within(menu).getByRole("menuitemradio").textContent).toBe("NotesNo folder");
  });

  it("holds one disabled item with no projects", async () => {
    const { user } = await open("/?new=1", startDaemon({ "/projects": successReply([]) }));

    await user.click(trigger());
    const menu = await screen.findByRole("menu", { name: "Project" });

    const item = within(menu).getByRole("menuitem");
    expect(item.textContent).toBe("No projects yet. Add one on the Projects screen.");
    expect(item.getAttribute("aria-disabled")).toBe("true");
  });

  it("selects the pick, closes the menu and gives the focus back to the trigger", async () => {
    const { user } = await open("/?new=1");

    await user.click(trigger());
    await user.click(await screen.findByRole("menuitemradio", { name: "Saga SAGA" }));

    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    expect(document.activeElement).toBe(trigger("Project: Saga SAGA"));
  });

  it("closes the open menu when a project leaves the list, and gives the focus to the trigger", async () => {
    const { user, stub } = await open("/?new=1");
    act(() => {
      trigger().focus();
    });
    await user.keyboard("{Enter}");
    const menu = await screen.findByRole("menu", { name: "Project" });
    await waitFor(() => {
      expect(menu.contains(document.activeElement)).toBe(true);
    });
    stub.replies["/projects"] = successReply(PROJECTS.filter(({ tag }) => tag !== "DUNE"));

    await stub.send([{ kind: "project", tag: "DUNE", change: "deleted" }]);

    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger());
    });
  });

  it.each([
    ["leaves the list", "deleted", [PROJECTS[0]!]],
    ["loses its folder", "changed", [PROJECTS[0]!, { tag: "SAGA", name: "Saga" }]],
  ] as const)("selects nothing when the project %s while the view is open", async (_name, change, projects) => {
    useUiStore.setState({ lastChatProject: "SAGA" });
    const { user, stub } = await open("/?new=1");
    await user.type(field(), "Plan");
    stub.replies["/projects"] = successReply(projects);

    await stub.send([{ kind: "project", tag: "SAGA", change }]);

    await waitFor(() => {
      expect(within(trigger()).getByText("Select a project")).toBeTruthy();
    });
    expect(sendButton().disabled).toBe(true);
    await user.type(field(), "{Enter}");
    await frame();
    expect(words("Select a project to send the message.")).toHaveLength(1);
    expect(posts(stub)).toEqual([]);
  });

  it("does not store the picked project before a start succeeds", async () => {
    useUiStore.setState({ lastChatProject: "ACME" });
    const { user } = await open("/?new=1");

    await user.click(trigger());
    await user.click(await screen.findByRole("menuitemradio", { name: "Saga SAGA" }));

    expect(useUiStore.getState().lastChatProject).toBe("ACME");
  });
});

describe("the wait", () => {
  async function openWaiting() {
    const { reply, answer } = heldBack();
    const opened = await open(WITH_PROJECT, startDaemon({ [START_POST]: reply }));

    await waiting(opened.user);
    return { ...opened, answer };
  }

  it("shows the message, the composer at the bottom and no Send and no Stop", async () => {
    await openWaiting();

    expect(screen.getByRole("log").textContent).toContain("Plan the release");
    expect(screen.getByRole("log").querySelector('[data-role="assistant"]')).not.toBeNull();
    expect(isDocked()).toBe(true);
    expect(sendButton().disabled).toBe(true);
    expect(screen.queryByRole("button", { name: /Stop generating|Cancel sending/ })).toBeNull();
    expect(field().placeholder).toBe("Queue another message");
  });

  it("adds a line on Enter and sends nothing", async () => {
    const { user, stub } = await openWaiting();

    await user.type(field(), "More{Enter}text");

    expect(field().value).toBe("More\ntext");
    expect(posts(stub)).toHaveLength(1);
  });

  it("shows the project of the start in a Project trigger that does not open", async () => {
    const { user } = await openWaiting();

    const shown = trigger("Project: Saga SAGA");
    expect(shown.getAttribute("aria-disabled")).toBe("true");
    await user.click(shown);

    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("says the start", async () => {
    await openWaiting();
    await frame();

    expect(words("Starting a chat in SAGA")).toHaveLength(1);
  });
});

describe("a start that succeeds", () => {
  it("opens the chat as the selected row, with the focus in its message field", async () => {
    const stub = startDaemon();
    const { user, router } = await open(WITH_PROJECT, stub);
    stub.replies["/chats?project=SAGA"] = pageReply([NEW_ROW]);

    await user.type(field(), "Plan the release{Enter}");

    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: /^SAGA/ }));
    });
    expect(router.state.location.search).toEqual({ project: "SAGA", tag: "SAGA", chat: "5" });
    expect(itemLink("SAGA", 5).getAttribute("aria-current")).toBe("page");

    await answerLog(stub);
    await waitFor(() => {
      expect(document.activeElement).toBe(field());
    });
    await frame();

    expect(words(STARTED)).toHaveLength(1);
    expect(useUiStore.getState().startedChat).toBeNull();
    expect(useUiStore.getState().lastChatProject).toBe("SAGA");
  });

  it("gives the focus to the message field also when StrictMode runs the effects of the chat again", async () => {
    const stub = startDaemon();
    const { user } = await open(WITH_PROJECT, stub, true);

    await user.type(field(), "Plan the release{Enter}");
    await screen.findByRole("heading", { level: 2, name: /^SAGA/ });
    await answerLog(stub);

    await waitFor(() => {
      expect(document.activeElement).toBe(field());
    });
    await frame();
    expect(words(STARTED)).toHaveLength(1);
  });

  it("leaves the focus in the message field when the composer shows before the navigation ends", async () => {
    const replies = { [projectChatPath(5)]: successReply(projectChatRecord({ ...START_RECORD, seq: 0 })) };
    const stub = startDaemon(replies);
    const { user } = await open(WITH_PROJECT, stub);

    await user.type(field(), "Plan the release{Enter}");
    await screen.findByRole("heading", { level: 2, name: /^SAGA/ });

    await waitFor(() => {
      expect(document.activeElement).toBe(field());
    });
    await frame();
    expect(words(STARTED)).toHaveLength(1);
  });

  it("moves the text typed during the wait to the field of the new chat", async () => {
    const { reply, answer } = heldBack();
    const stub = startDaemon({ [START_POST]: reply });
    const { user } = await open(WITH_PROJECT, stub);

    await user.type(field(), "Plan the release{Enter}");
    await user.type(field(), "One more thing");
    await act(async () => {
      answer(START_ANSWER);
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 2, name: /^SAGA/ })).toBeTruthy();
    });
    await answerLog(stub);

    await waitFor(() => {
      expect(field().value).toBe("One more thing");
    });
    expect(chatDraft(NEW_CHAT_DRAFT)).toBe("");
  });

  it("says the count of the new filter before the words when the chat takes the focus", async () => {
    const stub = startDaemon();
    const { user } = await open("/?new=1&project=ACME", stub);

    await user.click(trigger());
    await user.click(await screen.findByRole("menuitemradio", { name: "Saga SAGA" }));
    stub.replies["/chats"] = LISTED;
    await user.type(field(), "Plan the release{Enter}");
    await screen.findByRole("heading", { level: 2, name: /^SAGA/ });
    await frame();
    await answerLog(stub);
    await waitFor(() => {
      expect(document.activeElement).toBe(field());
    });
    await frame();

    const line = `${STARTED} The project filter was cleared.`;
    expect(spoken().indexOf("2 chats")).toBeGreaterThanOrEqual(0);
    expect(spoken().indexOf(line)).toBeGreaterThan(spoken().indexOf("2 chats"));
    expect(words(line)).toHaveLength(1);
  });

  it("says the words before the count of the new filter when the focus left the view", async () => {
    const { reply, answer } = heldBack();
    const stub = startDaemon({ [START_POST]: reply });
    const { user, router } = await open("/?new=1&project=ACME", stub);

    await user.click(trigger());
    await user.click(await screen.findByRole("menuitemradio", { name: "Saga SAGA" }));
    stub.replies["/chats"] = LISTED;
    await user.type(field(), "Plan the release{Enter}");
    const search = screen.getByRole("searchbox");
    search.focus();
    await act(async () => {
      answer(START_ANSWER);
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(router.state.location.search).toEqual({ tag: "SAGA", chat: "5" });
    });
    await frame();

    const line = `${STARTED} The project filter was cleared.`;
    expect(spoken().indexOf(line)).toBeGreaterThanOrEqual(0);
    expect(spoken().indexOf("2 chats")).toBeGreaterThan(spoken().indexOf(line));
    expect(words(line)).toHaveLength(1);
    expect(document.activeElement).toBe(screen.getByRole("searchbox"));
  });

  it("keeps the focus and says the words when the user moves the focus off the heading before the composer shows", async () => {
    const stub = startDaemon();
    const { user, router } = await open(WITH_PROJECT, stub);

    await user.type(field(), "Plan the release{Enter}");
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: /^SAGA/ }));
    });
    expect(router.state.location.search).toMatchObject({ tag: "SAGA", chat: "5" });
    const search = screen.getByRole("searchbox");
    search.focus();
    await answerLog(stub);
    await findField();
    await frame();

    expect(document.activeElement).toBe(search);
    expect(words(STARTED)).toHaveLength(1);
  });

  it("moves the focus from the body to the message field when the composer shows", async () => {
    const stub = startDaemon();
    const { user } = await open(WITH_PROJECT, stub);

    await user.type(field(), "Plan the release{Enter}");
    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole("heading", { level: 2, name: /^SAGA/ }));
    });
    (document.activeElement as HTMLElement).blur();
    await answerLog(stub);

    await waitFor(() => {
      expect(document.activeElement).toBe(field());
    });
  });

  it("says the words one time when the composer shows after the focus left the view", async () => {
    const { reply, answer } = heldBack();
    const stub = startDaemon({ [START_POST]: reply });
    const { user, router } = await open(WITH_PROJECT, stub);

    await user.type(field(), "Plan the release{Enter}");
    const search = screen.getByRole("searchbox");
    search.focus();
    await act(async () => {
      answer(START_ANSWER);
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(router.state.location.search).toMatchObject({ tag: "SAGA", chat: "5" });
    });
    await frame();
    await waitFor(() => {
      expect(spoken()).toContain(STARTED);
    });
    await answerLog(stub);
    await findField();
    await frame();

    expect(words(STARTED)).toHaveLength(1);
    expect(document.activeElement).toBe(search);
    expect(useUiStore.getState().startedChat).toBeNull();
  });

  it("says the words one time when the user leaves the chat before they are said", async () => {
    const stub = startDaemon();
    const { user, router } = await open(WITH_PROJECT, stub);

    await user.type(field(), "Plan the release{Enter}");
    await waitFor(() => {
      expect(router.state.location.search).toMatchObject({ tag: "SAGA", chat: "5" });
    });
    await act(async () => {
      await router.navigate({ to: "/", search: { project: "SAGA" } });
    });
    await frame();

    expect(words(STARTED)).toHaveLength(1);
    expect(useUiStore.getState().startedChat).toBeNull();
  });

  it("says the words on the next screen when the user leaves the Dashboard", async () => {
    const stub = startDaemon();
    const { user, router } = await open(WITH_PROJECT, stub);

    await user.type(field(), "Plan the release{Enter}");
    await waitFor(() => {
      expect(router.state.location.search).toMatchObject({ tag: "SAGA", chat: "5" });
    });
    await act(async () => {
      await router.navigate({ to: "/settings" });
    });
    await frame();

    expect(words(STARTED)).toHaveLength(1);
    expect(useUiStore.getState().arrivalWords).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("main"));
  });

  it("opens nothing after the user left the view, and keeps the draft", async () => {
    const { reply, answer } = heldBack();
    const stub = startDaemon({ [START_POST]: reply });
    const { user, router } = await open(WITH_PROJECT, stub);

    await user.type(field(), "Plan the release{Enter}");
    await user.type(field(), "One more thing");
    await act(async () => {
      await router.navigate({ to: "/settings" });
    });
    await act(async () => {
      answer(START_ANSWER);
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    await frame();

    expect(router.state.location.pathname).toBe("/settings");
    expect(words(STARTED)).toHaveLength(1);
    expect(chatDraft(NEW_CHAT_DRAFT)).toBe("One more thing");
  });
});

describe("a refused start", () => {
  const REFUSED = refusalReply(409, { kind: "daemon", code: "project-has-no-folder", message: "SAGA has no folder" });

  it("puts the text back in the center, keeps the focus and opens the notice, and a second Send works", async () => {
    const stub = startDaemon({ [START_POST]: REFUSED });
    const { user } = await open(WITH_PROJECT, stub);

    await user.type(field(), "Plan the release{Enter}");

    await waitFor(() => {
      expect(field().value).toBe("Plan the release");
    });
    expect(isDocked()).toBe(false);
    expect(screen.queryByRole("log")?.textContent).toBeFalsy();
    expect(document.activeElement).toBe(field());
    expect(useNoticeStore.getState().notices.map(({ title }) => title)).toEqual(["The new chat of SAGA did not start"]);

    stub.replies[START_POST] = START_ANSWER;
    await user.type(field(), "{Enter}");

    await waitFor(() => {
      expect(posts(stub)).toHaveLength(2);
    });
    expect(useNoticeStore.getState().notices).toEqual([]);
  });
});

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

describe("the / menu", () => {
  const REVIEW = { name: "review", description: "Review the changes of the current branch" };

  const INIT = { name: "init", description: "Write a file of instructions for this project", input: null };

  const LIST = successReply({ agent: "claude", commands: [REVIEW, INIT] });

  const OPEN_WORDS = "2 commands. /review, Review the changes of the current branch";

  const EMPTY = "No commands yet. Claude sends its commands after the first chat in this project.";

  const CHANGED = { kind: "agent-commands", tag: "SAGA", agent: "claude" } as const;

  /** New chat of `path`, after it asked for the commands of Claude in SAGA, and one frame after that. */
  async function withCommands(
    reply: TransportReply | Promise<TransportReply>,
    path = WITH_PROJECT,
    replies: Record<string, TransportReply | Promise<TransportReply>> = {},
  ) {
    const opened = await open(path, startDaemon({ [CLAUDE_COMMANDS]: reply, ...replies }));
    await waitFor(() => {
      expect(opened.stub.paths).toContain(CLAUDE_COMMANDS);
    });
    await frame();
    return opened;
  }

  it("opens with the list of the agent in the project, and a pick puts the command in the field", async () => {
    const { user, stub } = await withCommands(LIST);

    await user.type(field(), "/");

    expect(rowTexts()).toEqual(["/review", "/init"]);
    expect(liveRegion().textContent).toBe(OPEN_WORDS);
    await user.keyboard("{Enter}");
    expect(field().value).toBe("/review ");
    expect(listbox()).toBeNull();
    expect(posts(stub)).toEqual([]);
  });

  it("shows the empty text of New chat for an empty list, and the live region says it", async () => {
    const { user } = await withCommands(successReply({ agent: "claude", commands: [] }));

    await user.type(field(), "/");

    expect(controlled()?.textContent).toBe(EMPTY);
    expect(liveRegion().textContent).toBe(EMPTY);
  });

  it("opens nothing with no project selected, and the field has no popover attributes", async () => {
    const { user, stub } = await open("/?new=1");

    await user.type(field(), "/re");
    await frame();

    expect(listbox()).toBeNull();
    expect(field().hasAttribute("aria-controls")).toBe(false);
    expect(stub.paths.filter((path) => path.includes("/commands"))).toEqual([]);
  });

  it("opens nothing while a start waits", async () => {
    const { user } = await withCommands(LIST, WITH_PROJECT, { [START_POST]: heldBack().reply });
    await waiting(user);

    await user.type(field(), "/");

    expect(listbox()).toBeNull();
    expect(controlled()).toBeNull();
  });

  it("opens nothing while the list loads, nor after a read that failed with no list before it", async () => {
    const held = heldBack();
    const { user } = await withCommands(held.reply);

    await user.type(field(), "/");
    expect(controlled()).toBeNull();

    await act(async () => {
      held.answer(refusalReply(404, { kind: "store", code: "project-not-found", message: "there is no SAGA" }));
      await Promise.resolve();
    });
    await user.type(field(), "re");
    expect(controlled()).toBeNull();
  });

  it("keeps the open popover and its list when the read after an event fails", async () => {
    const { user, stub } = await withCommands(LIST);
    await user.type(field(), "/");
    const reads = stub.readsOf(CLAUDE_COMMANDS);

    stub.replies[CLAUDE_COMMANDS] = refusalReply(500, { kind: "daemon", code: "internal", message: "the disk is gone" });
    await stub.send([CHANGED]);
    await waitFor(() => {
      expect(stub.readsOf(CLAUDE_COMMANDS)).toBe(reads + 1);
    });
    await frame();

    expect(rowTexts()).toEqual(["/review", "/init"]);
  });

  it("shows a new list of the agent with no reload, with the highlight on the same command", async () => {
    const { user, stub } = await withCommands(LIST);
    await user.type(field(), "/");
    await user.keyboard("{ArrowDown}");

    stub.replies[CLAUDE_COMMANDS] = successReply({ agent: "claude", commands: [{ name: "compact", description: "Make it shorter" }, REVIEW, INIT] });
    await stub.send([CHANGED]);
    await waitFor(() => {
      expect(rowTexts()).toEqual(["/compact", "/review", "/init"]);
    });
    await frame();

    expect(within(listbox()!).getByRole("option", { selected: true }).getAttribute("aria-label")).toMatch(/^\/init, /);
  });

  it("opens when the list comes while the focused field holds /rev, and the live region says the open text", async () => {
    const held = heldBack();
    const { user } = await withCommands(held.reply);
    await user.type(field(), "/rev");
    const region = liveRegion();
    expect(region.textContent).toBe("");

    await act(async () => {
      held.answer(LIST);
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(listbox()).not.toBeNull();
    });

    expect(liveRegion()).toBe(region);
    expect(region.textContent).toBe("1 command. /review, Review the changes of the current branch");
  });

  it("opens one frame after the view opens with a /rev draft and the list in the cache, and says the open text", async () => {
    const { user, router } = await withCommands(LIST);
    await user.type(field(), "/rev");
    await act(async () => {
      await router.navigate({ to: "/settings" });
    });
    const frames: FrameRequestCallback[] = [];
    const request = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => frames.push(callback));

    await act(async () => {
      await router.navigate({ to: "/", search: { new: "1", project: "SAGA" } });
    });
    await findField();
    await waitFor(() => {
      expect(document.activeElement).toBe(field());
    });

    expect(field().value).toBe("/rev");
    expect(listbox()).toBeNull();
    expect(liveRegion().textContent).toBe("");
    request.mockRestore();
    act(() => {
      for (const callback of frames.splice(0)) callback(performance.now());
    });
    await waitFor(() => {
      expect(listbox()).not.toBeNull();
    });
    expect(liveRegion().textContent).toBe("1 command. /review, Review the changes of the current branch");
  });

  it("closes and says that the commands closed when the selected project leaves the list", async () => {
    const { user, stub } = await withCommands(LIST);
    await user.type(field(), "/");

    stub.replies["/projects"] = successReply(PROJECTS.filter(({ tag }) => tag !== "SAGA"));
    await stub.send([{ kind: "project", tag: "SAGA", change: "deleted" }]);
    await waitFor(() => {
      expect(listbox()).toBeNull();
    });

    expect(liveRegion().textContent).toBe("Commands closed.");
    expect(field().value).toBe("/");
  });

  it("says nothing for a send while the popover shows the empty text", async () => {
    const { user, stub } = await withCommands(successReply({ agent: "claude", commands: [] }), WITH_PROJECT, {
      [START_POST]: heldBack().reply,
    });
    await user.type(field(), "/");
    expect(liveRegion().textContent).toBe(EMPTY);

    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(startBody(stub)).toEqual({ text: "/", client: CHAT_CLIENT });
    });
    await frame();

    expect(controlled()).toBeNull();
    expect(liveRegion().textContent).toBe(EMPTY);
  });

  it("shows the list of the selected project alone", async () => {
    const { user } = await withCommands(LIST, WITH_PROJECT, {
      "/projects/ACME/agents/claude/commands": successReply({ agent: "claude", commands: [{ name: "deploy", description: "Ship it" }] }),
    });
    await pickValue(user, PROJECT_TRIGGER, "Acme ACME");
    await user.click(field());

    await user.type(field(), "/");

    expect(rowTexts()).toEqual(["/deploy"]);
  });
});

describe("a narrow window", () => {
  it("replaces the list with the view, and Chats gives the focus to New chat with the draft kept", async () => {
    stubWindowWidth("narrow");
    const { user } = await open("/?new=1");

    expect(screen.queryByRole("list", { name: "Chats" })).toBeNull();
    await user.type(field(), "Plan the release");
    await user.click(within(screen.getByRole("main")).getByRole("link", { name: "Chats" }));

    await waitFor(() => {
      expect(document.activeElement).toBe(newChatButton());
    });
    expect(screen.queryByRole("textbox", { name: "Message input" })).toBeNull();
    expect(chatDraft(NEW_CHAT_DRAFT)).toBe("Plan the release");
  });

  it("opens the view from New chat with the focus in the field", async () => {
    stubWindowWidth("narrow");
    const user = userEvent.setup();
    await renderDashboard(startDaemon());

    await user.click(newChatButton());

    await waitFor(() => {
      expect(document.activeElement).toBe(field());
    });
    expect(screen.queryByRole("list", { name: "Chats" })).toBeNull();
  });
});

describe("the @ menu", () => {
  const SAGA_TASKS = "/projects/SAGA/tasks";

  const LIST = listing([
    entry(3, { title: "Build the totals", status: "In Progress" }),
    entry(5, { title: "Plan the release", status: "To Do" }),
  ]);

  function mentions(): HTMLElement | null {
    return screen.queryByRole("listbox", { name: "Mentions" });
  }

  function mentionRows(): string[] {
    return within(mentions()!).getAllByRole("option").map((row) => row.getAttribute("aria-label")!);
  }

  /** The live region of the `@` menu, after the one of the `/` menu. */
  function mentionRegion(): HTMLElement {
    return document.querySelectorAll<HTMLElement>('.aui-thread-viewport-footer > p[role="status"]')[1]!;
  }

  /** jsdom fires no `selectionchange` for a move of the caret in a field. */
  function caretMoved(): void {
    fireEvent(document, new Event("selectionchange"));
  }

  async function withTasks(
    reply: TransportReply | Promise<TransportReply>,
    replies: Record<string, TransportReply | Promise<TransportReply>> = {},
  ) {
    const opened = await open(WITH_PROJECT, startDaemon({ [SAGA_TASKS]: reply, ...replies }));
    await waitFor(() => {
      expect(opened.stub.paths).toContain(SAGA_TASKS);
    });
    return opened;
  }

  it("lists the tasks of the selected project, and a pick puts the id in the field", async () => {
    const { user, stub } = await withTasks(LIST);

    await user.type(field(), "@");
    await waitFor(() => {
      expect(mentions()).not.toBeNull();
    });

    expect(mentionRows()).toEqual(["SAGA-5, Plan the release, To Do", "SAGA-3, Build the totals, In Progress"]);
    await user.keyboard("{Enter}");
    expect(field().value).toBe("SAGA-5 ");
    expect(posts(stub)).toEqual([]);
  });

  it("lists the files of the selected project above its tasks", async () => {
    const { user } = await withTasks(LIST, {
      "/projects/SAGA/files": successReply({ folder: "/work/saga", files: ["README.md", "src/totals/gap.css"], truncated: false }),
    });

    await user.type(field(), "@");
    await waitFor(() => {
      expect(mentionRows()[0]).toBe("README.md");
    });

    expect(mentionRows()).toEqual([
      "README.md",
      "gap.css, src/totals/",
      "SAGA-5, Plan the release, To Do",
      "SAGA-3, Build the totals, In Progress",
    ]);
    expect(mentionRegion().textContent).toBe("2 files, 2 tasks. README.md");
  });

  it("opens with the files alone while the tasks load", async () => {
    const { user } = await withTasks(heldBack().reply, {
      "/projects/SAGA/files": successReply({ folder: "/work/saga", files: ["README.md"], truncated: false }),
    });

    await user.type(field(), "@");
    await waitFor(() => {
      expect(mentions()).not.toBeNull();
    });

    expect(mentionRows()).toEqual(["README.md"]);
  });

  it("opens nothing with no project selected: @ is plain text, and the field has no popover attributes", async () => {
    const { user, stub } = await open("/?new=1");

    await user.type(field(), "@sa");
    await frame();

    expect(stub.paths.filter((path) => path.endsWith("/files"))).toEqual([]);
    expect(mentions()).toBeNull();
    expect(field().hasAttribute("aria-controls")).toBe(false);
    expect(field().hasAttribute("aria-autocomplete")).toBe(false);
    await user.keyboard("{Enter}");
    await frame();
    expect(words("Select a project to send the message.")).toHaveLength(1);
    expect(posts(stub)).toEqual([]);
  });

  it("opens nothing while the list loads, and opens when it comes while the word holds the caret", async () => {
    const held = heldBack();
    const { user } = await withTasks(held.reply);

    await user.type(field(), "@");
    expect(controlled()).toBeNull();

    await act(async () => {
      held.answer(LIST);
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(mentions()).not.toBeNull();
    });
    expect(mentionRegion().textContent).toBe("2 tasks. SAGA-5, Plan the release, To Do");
  });

  it("opens nothing for a draft with an @ word when the view opens", async () => {
    useChatDraftStore.getState().setDraft(NEW_CHAT_DRAFT, "see @plan");
    const { user } = await withTasks(LIST);
    await waitFor(() => {
      expect(document.activeElement).toBe(field());
    });
    caretMoved();
    await frame();

    expect(field().value).toBe("see @plan");
    expect(controlled()).toBeNull();

    await user.type(field(), " @");
    expect(mentions()).not.toBeNull();
  });

  it("stays on while a start waits", async () => {
    const { user } = await withTasks(LIST, { [START_POST]: heldBack().reply });
    await waiting(user);

    await user.type(field(), "@");

    await waitFor(() => {
      expect(mentions()).not.toBeNull();
    });
  });

  it("closes and says that the mentions closed when the selected project leaves the list", async () => {
    const { user, stub } = await withTasks(LIST);
    await user.type(field(), "@");
    await waitFor(() => {
      expect(mentions()).not.toBeNull();
    });

    stub.replies["/projects"] = successReply(PROJECTS.filter(({ tag }) => tag !== "SAGA"));
    await stub.send([{ kind: "project", tag: "SAGA", change: "deleted" }]);
    await waitFor(() => {
      expect(mentions()).toBeNull();
    });

    expect(mentionRegion().textContent).toBe("Mentions closed.");
    expect(field().value).toBe("@");
  });

  it("does not open again for the word after a pick of a project, only after an edit", async () => {
    const { user } = await withTasks(LIST, {
      "/projects/ACME/tasks": listing([taggedEntry("ACME", 8, { title: "Ship the release", status: "To Do" })]),
    });
    await user.type(field(), "@");
    await waitFor(() => {
      expect(mentions()).not.toBeNull();
    });

    await pickValue(user, PROJECT_TRIGGER, "Acme ACME");
    await user.click(field());
    await user.keyboard("{End}");
    caretMoved();
    await frame();
    expect(mentions()).toBeNull();

    await user.keyboard("s");
    await waitFor(() => {
      expect(mentions()).not.toBeNull();
    });
    expect(mentionRows()).toEqual(["ACME-8, Ship the release, To Do"]);
  });
});

describe("files", () => {
  const NEW_PLACE = { tag: "SAGA", task: undefined, chat: 5 };

  beforeEach(() => {
    useChatFilesStore.setState({ held: new Map(), returned: new Map(), restored: new Map(), refusals: new Map() });
  });

  it("posts the files of a start with no text", async () => {
    const stub = startDaemon();
    const { user } = await open(WITH_PROJECT, stub);

    await attach(field(), textFile("notes.txt"));
    await user.click(sendButton());

    await waitFor(() => {
      expect(startBody(stub)).toEqual({ text: "", client: CHAT_CLIENT, files: [{ name: "notes.txt", data: BUILD_BASE64 }] });
    });
  });

  it("shows the image and the text chip of the first message while the start waits, with no button and no bubble", async () => {
    stubObjectUrls();
    vi.stubGlobal("createImageBitmap", () => Promise.resolve({ width: 10, height: 10, close: () => undefined }));
    const { reply } = heldBack();
    const { user } = await open(WITH_PROJECT, startDaemon({ [START_POST]: reply }));
    pasteFiles(field(), [fileOf("cart-page.png", PNG_BYTES, PNG_BYTES.length, "image/png"), textFile("notes.txt")]);
    await waitFor(() => {
      expect(rowItems()).toEqual(["cart-page.png", "notes.txt Text · 6 bytes"]);
    });

    await user.click(sendButton());

    const message = await waitFor(() => document.querySelector<HTMLElement>('[data-role="user"]')!);
    const files = within(message).getByRole("list");
    expect(within(files).getAllByRole("listitem").map(itemWords)).toEqual(["cart-page.png", "notes.txt Text · 6 bytes"]);
    expect(within(files).getByRole("img", { name: "cart-page.png" }).getAttribute("src")).toBe("blob:tile");
    expect(within(message).queryByRole("button")).toBeNull();
    expect(message.querySelector(".aui-user-message-content")!.textContent).toBe("");
  });

  it("sends nothing on a press or Enter while a file is preparing, says Waiting for attachments, and sends once it is ready", async () => {
    const stub = startDaemon();
    const { user } = await open(WITH_PROJECT, stub);
    const slow = waitingRead(textFile("notes.txt"), "whole");

    await user.type(field(), "Plan the release");
    pasteFiles(field(), [slow.file]);
    await waitFor(() => {
      expect(sendButton().getAttribute("aria-disabled")).toBe("true");
    });
    expect(sendButton().disabled).toBe(false);
    expect(screen.getByRole("button", { name: "Send message", description: "Waiting for attachments" })).toBe(sendButton());
    await user.click(sendButton());
    await frame();
    await user.type(field(), "{Enter}");
    await frame();

    expect(words("Waiting for attachments")).toHaveLength(2);
    expect(posts(stub)).toEqual([]);
    slow.release();
    await waitFor(() => {
      expect(sendButton().hasAttribute("aria-disabled")).toBe(false);
    });
    await user.type(field(), "{Enter}");
    await waitFor(() => {
      expect(startBody(stub)).toEqual({ text: "Plan the release", client: CHAT_CLIENT, files: [{ name: "notes.txt", data: BUILD_BASE64 }] });
    });
  });

  it("keeps Send disabled with no project and a file that prepares, and Enter says only why", async () => {
    const stub = startDaemon();
    const { user } = await open("/?new=1", stub);
    const slow = waitingRead(textFile("notes.txt"), "whole");

    await user.type(field(), "Plan the release");
    pasteFiles(field(), [slow.file]);
    await waitFor(() => {
      expect(rowItems()).toEqual(["notes.txt Text · 6 bytes, preparing"]);
    });
    await user.type(field(), "{Enter}");
    await frame();

    expect(sendButton().disabled).toBe(true);
    expect(sendButton().hasAttribute("aria-disabled")).toBe(false);
    expect(words("Select a project to send the message.")).toHaveLength(1);
    expect(words("Waiting for attachments")).toEqual([]);
    expect(posts(stub)).toEqual([]);
  });

  it("adds a line break on the steer key while a file is preparing", async () => {
    const stub = startDaemon();
    const { user } = await open(WITH_PROJECT, stub);
    const slow = waitingRead(textFile("notes.txt"), "whole");
    await user.type(field(), "One");
    pasteFiles(field(), [slow.file]);
    await waitFor(() => {
      expect(sendButton().getAttribute("aria-disabled")).toBe("true");
    });

    await user.keyboard("{Meta>}{Shift>}{Enter}{/Shift}{/Meta}");
    await frame();

    expect(field().value).toBe("One\n");
    expect(words("Waiting for attachments")).toEqual([]);
    expect(posts(stub)).toEqual([]);
  });

  it("puts the text and the files of a refused start back in the view", async () => {
    const refused = refusalReply(409, { kind: "daemon", code: "attachment-refused", message: "notes.txt is too large" });
    const stub = startDaemon({ [START_POST]: refused });
    const { user } = await open(WITH_PROJECT, stub);

    await user.type(field(), "Plan the release");
    await attach(field(), textFile("notes.txt"));
    await user.type(field(), "{Enter}");

    await waitFor(() => {
      expect(field().value).toBe("Plan the release");
    });
    await waitFor(() => {
      expect(rowItems()).toEqual(["notes.txt Text · 6 bytes"]);
    });
  });

  it("moves the files added during the wait to the composer of the new chat", async () => {
    const { reply, answer } = heldBack();
    const stub = startDaemon({ [START_POST]: reply });
    const { user } = await open(WITH_PROJECT, stub);
    const notes = textFile("notes.txt");

    await user.type(field(), "Plan the release{Enter}");
    await attach(field(), notes);
    await act(async () => {
      answer(START_ANSWER);
      await Promise.resolve();
    });
    await waitFor(() => {
      expect(screen.getByRole("heading", { level: 2, name: /^SAGA/ })).toBeTruthy();
    });
    await answerLog(stub);

    await waitFor(() => {
      expect(rowItems()).toEqual(["notes.txt Text · 6 bytes"]);
    });
    expect(heldFiles(NEW_PLACE)).toEqual([notes]);
    expect(heldFiles(NEW_CHAT_DRAFT)).toEqual([]);
  });

  it("clears its files when they move to the new chat while the view shows", async () => {
    await open(WITH_PROJECT);
    const notes = textFile("notes.txt");
    await attach(field(), notes);

    act(() => {
      useChatFilesStore.getState().moveHeld(NEW_CHAT_DRAFT, NEW_PLACE);
    });

    await waitFor(() => {
      expect(rowItems()).toEqual([]);
    });
    expect(heldFiles(NEW_CHAT_DRAFT)).toEqual([]);
    expect(useChatFilesStore.getState().takeReturned(NEW_PLACE)).toEqual([notes]);
  });

  describe("the focus when the last file leaves from its remove button and the message field is empty", () => {
    it("goes to the message field after a remove from the keyboard", async () => {
      const { user } = await open(WITH_PROJECT);
      await attach(field(), textFile("notes.txt"));
      act(() => {
        screen.getByRole("button", { name: "Remove notes.txt" }).focus();
      });

      await user.keyboard("{Enter}");

      await waitFor(() => {
        expect(rowItems()).toEqual([]);
      });
      expect(document.activeElement).toBe(field());
    });

    it("goes to the message field when the files move to the new chat", async () => {
      await open(WITH_PROJECT);
      await attach(field(), textFile("notes.txt"));
      act(() => {
        screen.getByRole("button", { name: "Remove notes.txt" }).focus();
      });

      act(() => {
        useChatFilesStore.getState().moveHeld(NEW_CHAT_DRAFT, NEW_PLACE);
      });

      await waitFor(() => {
        expect(rowItems()).toEqual([]);
      });
      expect(document.activeElement).toBe(field());
    });
  });

  it("clears a file that it adds back when the files move before the file shows", async () => {
    await open(WITH_PROJECT);
    const { file: slow, release } = waitingRead(textFile("notes.txt"), "head");

    act(() => {
      useChatFilesStore.getState().returnFiles(NEW_CHAT_DRAFT, [slow]);
    });
    expect(heldFiles(NEW_CHAT_DRAFT)).toEqual([slow]);
    act(() => {
      useChatFilesStore.getState().moveHeld(NEW_CHAT_DRAFT, NEW_PLACE);
    });
    release();

    await waitFor(() => {
      expect(heldFiles(NEW_CHAT_DRAFT)).toEqual([]);
    });
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    expect(rowItems()).toEqual([]);
    expect(heldFiles(NEW_CHAT_DRAFT)).toEqual([]);
    expect(useChatFilesStore.getState().takeReturned(NEW_PLACE)).toEqual([slow]);
  });
});
