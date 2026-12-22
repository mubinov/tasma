import type { TransportReply } from "@tasma/protocol";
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
import { attach, BUILD_BASE64, itemWords, pasteFiles, rowItems, stubObjectUrls, textFile, waitingRead } from "../composer-files";
import { heldBack, refusalReply, stubThreadDom, successReply } from "../helpers";
import { fileOf, PNG_BYTES } from "../image-fixtures";
import {
  CLAUDE_COMMANDS,
  field,
  findField,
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
import { stubWindowWidth } from "../setup/match-media";
import { frame } from "../setup/notice-store";
import { spoken } from "../update-fixtures";
import { FakeRecognition, installSpeech, removeSpeech } from "../voice-fixtures";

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

const STARTED = "Chat 5 of SAGA started.";

const NEW_ROW = projectItem("SAGA", 5, 0, { title: "Plan the release" });

const OLD_ROW = listItem("ACME-7", 1, 90, { title: "Ship the release" });

const LISTED = pageReply([NEW_ROW, OLD_ROW]);

/** The element that the field names in `aria-controls`. */
function controlled(): HTMLElement | null {
  const id = field().getAttribute("aria-controls");
  return id === null ? null : document.getElementById(id);
}

async function answerLog(stub: DashboardStub): Promise<void> {
  await act(async () => {
    stub.answer(0, START_LOG, 5);
    await Promise.resolve();
  });
}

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
