import type { Chat, Comment, FeedEvent, Frontmatter, TransportReply } from "@tasma/protocol";
import { act, cleanup, createEvent, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ChatPlace } from "../../src/api/queries";
import { openFile } from "../../src/api/files";
import { SELECTED_ROW_CLASS } from "../../src/components/control-classes";
import { useSidePanelStore } from "../../src/store/side-panel";
import { useUiStore } from "../../src/store/ui";
import { chatPath, chatRecord } from "../chat-daemon";
import { chatHeading, missing, NOW, OPEN_PATH, renderDashboard, stubDashboard, stubLayout } from "../dashboard-fixtures";
import { filePath, fileReadsSettled, fileRefusal, fileReply } from "../file-daemon";
import {
  descriptionOf,
  heldBack,
  projectEvent,
  readsOf,
  refusalReply,
  stubScrollIntoView,
  stubThreadDom,
  successReply,
  taskEvent,
} from "../helpers";
import { stubWindowWidth } from "../setup/match-media";
import { frame } from "../setup/notice-store";
import {
  CART,
  closeButton,
  FILE_LINK_WAYS,
  MAIN,
  noPanel,
  openTabs,
  panel,
  stubInert,
  tab,
  tabNames,
  TASK,
} from "../side-panel-fixtures";
import { comment, task } from "../task-screen-fixtures";
import { spoken } from "../update-fixtures";

vi.mock(import("../../src/api/app"), () => ({ appAvailable: vi.fn(() => true) }));

vi.mock(import("../../src/api/files"), async (importOriginal) => ({
  ...await importOriginal(),
  openFile: vi.fn(() => Promise.resolve()),
}));

const PATH = "/projects/SAGA/tasks/SAGA-4";
const CHATS = `${PATH}/chats`;
const OTHER: ChatPlace = { ...MAIN, chat: 1 };
const FAILED = refusalReply(500, { kind: "store", code: "chat-unreadable", message: "broken" });
const LAST_VERSION = "SAGA-4 cannot be read now. This is the last version.";
const CHAT_EVENT: FeedEvent = { kind: "chat", tag: "SAGA", task: "SAGA-4", chat: 1, step: "research", state: "working" };

const COMMENTS = [
  comment(1, { title: "implement", author: "Codex", body: "Done.\n\n# Result" }),
  comment(2, { title: "review", body: "No findings.", collapsed: true }),
  comment(3, { title: " ", body: " " }),
];

const ACME = { kind: "task", task: "ACME-7" } as const;
const ACME_PROJECT = successReply({
  tag: "ACME",
  name: "Acme",
  path: "/repos/acme",
  live: true,
  config: { statuses: ["Open"], default_status: "Open", final_statuses: [], priorities: [], workflows: [], instructions: [] },
});
const ACME_TASK = task({
  fields: { id: "ACME-7", title: "Ship it", status: "Open" },
  body: "[the plan](docs/plan.md) [the notes](/tmp/notes.txt#L4) [the invoice](/tmp/invoice.pdf)",
  comments: [comment(1, { body: "[the rules](docs/rules.md)" })],
});
const ACME_REPLIES = {
  "/projects/ACME": ACME_PROJECT,
  "/projects/ACME/tasks/ACME-7": ACME_TASK,
  "/projects/ACME/tasks/ACME-7/chats": successReply([]),
  [filePath("/repos/acme/docs/plan.md", undefined, "ACME")]: fileReply("# Plan", "1"),
  [filePath("/repos/acme/docs/rules.md", undefined, "ACME")]: fileReply("# Rules", "1"),
  [filePath("/tmp/notes.txt", undefined, "ACME")]: fileReply("a\nb\nc\nd", "1"),
  [filePath("/tmp/invoice.pdf", undefined, "ACME")]: fileRefusal("file-not-text"),
};

type Parts = { fields?: Partial<Frontmatter>; body?: string; comments?: Comment[] };

function saga4({ fields, ...parts }: Parts = {}): TransportReply {
  return task({ fields: { id: "SAGA-4", title: "Show the delivery date", ...fields }, ...parts });
}

function chat(number: number, step: string, state = "working"): Chat {
  return chatRecord({ task: "SAGA-4", chat: number, step, state } as Partial<Chat>);
}

type Replies = Record<string, TransportReply | Promise<TransportReply>>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.mocked(openFile).mockClear();
  stubThreadDom();
  stubLayout();
  stubScrollIntoView();
  stubInert();
  useSidePanelStore.setState({ panels: new Map(), views: new Map(), width: null });
  useUiStore.setState({ sidebarCollapsed: false, autoShrink: "ready" });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The Chats screen with SAGA-3 chat 2 open, and with the tab of SAGA-4. */
async function renderTab(
  replies: Replies = {},
  { path = OPEN_PATH, target = TASK, strict = false, held = false } = {},
) {
  const stub = stubDashboard({
    [chatPath(1)]: successReply(chatRecord({ chat: 1 })),
    [PATH]: saga4(),
    [CHATS]: successReply([]),
    ...replies,
  });
  const router = await renderDashboard(stub, path, { strict });
  openTabs([target]);
  if (path.startsWith(OPEN_PATH) && !held) {
    await waitFor(() => {
      expect(inTab().queryByText(/^Loading/)).toBeNull();
    });
  }
  await act(async () => {});
  /** The daemon has these replies now, and the feed sends the events of the task and of its chats. */
  async function change(next: Replies): Promise<void> {
    Object.assign(stub.replies, next);
    await stub.send([taskEvent("SAGA-4"), CHAT_EVENT]);
    await act(async () => {});
  }
  return { stub, router, change, user: userEvent.setup() };
}

const focused = () => document.activeElement;
const content = () => within(panel()).getByRole("tabpanel");
const inTab = () => within(content());
const status = () => inTab().getByRole("status").textContent;
const title = () => inTab().queryByRole("heading", { level: 2 })?.textContent;
const pageLink = () => inTab().queryByRole("link", { name: "Open task page" });
const row = (name: RegExp) => within(inTab().getByRole("region", { name: /^Chats/ })).getByRole("link", { name });
const fold = (id: number) => inTab().getByRole("button", { name: `Comment #${String(id)} text` });
const isOpen = (id: number) => fold(id).getAttribute("aria-expanded") === "true";
const covered = () => document.querySelector("[data-covered-chat]") !== null;

async function expectFocus(element: () => Element | null): Promise<void> {
  await waitFor(() => {
    expect(focused()).toBe(element());
  });
}

async function expectStatus(text: string): Promise<void> {
  await waitFor(() => {
    expect(status()).toBe(text);
  });
}

describe("the content", () => {
  it("shows the task in order, with its heading levels", async () => {
    await renderTab({
      [PATH]: saga4({
        fields: { priority: "high", workflow: "dev", step: "approve" },
        body: "# Goal\n\nThe buyer sees the date.\n\n## Detail",
        comments: COMMENTS,
      }),
      [CHATS]: successReply([chat(1, "research"), chat(2, "approve")]),
    });

    expect(inTab().getAllByRole("heading").map((one) => `${one.tagName} ${one.textContent}`)).toEqual([
      "H2 Show the delivery date",
      "H3 Chats 2",
      "H3 Goal",
      "H4 Detail",
      "H3 Comments 3",
      "H4 implement",
      "H5 Result",
      "H4 review",
      "H4 Comment #3",
    ]);
    expect(inTab().getByText("SAGA-4", { selector: "p" })).toBeTruthy();
    expect(inTab().getByText("In Progress")).toBeTruthy();
    expect(inTab().getByText("high")).toBeTruthy();
    expect(inTab().getByText(", step 2 of 2, a human's step")).toBeTruthy();
    expect(row(/^approve, Working/)).toBeTruthy();
    expect(inTab().getByText("Goal").getAttribute("data-level")).toBe("1");
    expect(status()).toBe("");
    expect(pageLink()!.getAttribute("href")).toBe("/tasks/SAGA/SAGA-4");
  });

  it("shows no section for a task with no chat, body and comment", async () => {
    await renderTab({ [PATH]: saga4({ body: " \n" }) });

    expect(inTab().getAllByRole("heading").map((one) => one.textContent)).toEqual(["Show the delivery date"]);
    expect(inTab().queryByRole("region")).toBeNull();
  });

  it("folds the comments, with no menu and no Add comment", async () => {
    const { user } = await renderTab({ [PATH]: saga4({ comments: COMMENTS }) });

    expect([isOpen(1), isOpen(2)]).toEqual([true, false]);
    expect(inTab().queryByRole("button", { name: "Comment #3 text" })).toBeNull();
    expect(descriptionOf(fold(1))).toBe("implement");
    expect(inTab().getByText("Codex")).toBeTruthy();
    expect(inTab().getAllByRole("button")).toHaveLength(2);
    expect(within(inTab().getByRole("region", { name: /^Comments/ })).getByRole("list").getAttribute("role")).toBe("list");
    await user.click(fold(2));
    expect(inTab().getByText("No findings.")).toBeTruthy();
  });

  it("reads the project of the task", async () => {
    await renderTab(ACME_REPLIES, { target: ACME });

    expect(title()).toBe("Ship it");
  });

  it("shows a pending step at once", async () => {
    const { router } = await renderTab({
      [PATH]: saga4({ fields: { workflow: "dev", step: "research" } }),
      [`PATCH ${PATH}`]: heldBack().reply,
    });
    expect(inTab().getByText("research")).toBeTruthy();
    const { taskWriteOptions } = await import("../../src/api/mutations");
    const { client, queryClient } = router.options.context;
    await act(async () => {
      const mutation = queryClient.getMutationCache().build(queryClient, taskWriteOptions(queryClient, client));
      void mutation.execute({
        id: "SAGA-4",
        writes: [{ id: "SAGA-4", change: { step: "approve" } }],
        failure: { title: "", line: () => "" },
      });
    });

    await waitFor(() => {
      expect(inTab().getByText("approve")).toBeTruthy();
    });
  });

  it("follows a live change of the task, and announces nothing", async () => {
    const { change } = await renderTab({ [PATH]: saga4({ comments: [COMMENTS[0]!] }) });
    await frame();
    const before = spoken().length;
    await change({ [PATH]: saga4({ fields: { title: "Show both dates", status: "Done" }, comments: COMMENTS }) });

    await waitFor(() => {
      expect(title()).toBe("Show both dates");
    });
    expect(inTab().getByText("Done")).toBeTruthy();
    expect(inTab().getByRole("heading", { level: 3, name: "Comments 3" })).toBeTruthy();
    await frame();
    expect(spoken()).toHaveLength(before);
    expect(status()).toBe("");
  });
});

describe("the states", () => {
  it.each([PATH, "/projects/SAGA/tasks/SAGA-4/chats"])("is Loading with the bar until %s is read", async (path) => {
    const { reply, answer } = heldBack();
    await renderTab({ [path]: reply }, { held: true });
    expect(inTab().getByText("Loading SAGA-4")).toBeTruthy();
    expect(title()).toBeUndefined();
    expect(pageLink()).not.toBeNull();

    await act(async () => {
      answer(path === PATH ? saga4() : successReply([]));
    });
    await expectStatus("");
    expect(title()).toBe("Show the delivery date");
  });

  it.each([
    ["the task", { [PATH]: missing("task-not-found"), [CHATS]: missing("task-not-found") }],
    ["the project", { "/projects/ACME": missing("project-not-found") }],
  ])("says that %s does not exist, with no link", async (name, replies) => {
    const id = name === "the task" ? "SAGA-4" : "ACME-7";
    await renderTab(replies, { target: { kind: "task", task: id } });

    await expectStatus(`${id} does not exist.`);
    expect(pageLink()).toBeNull();
    expect(inTab().queryByRole("button")).toBeNull();
  });

  it("says that a task was deleted, and shows it when it is back", async () => {
    const { change } = await renderTab();
    await change({ [PATH]: missing("task-not-found"), [CHATS]: missing("task-not-found") });
    await expectStatus("SAGA-4 does not exist.");
    expect(title()).toBeUndefined();

    await change({ [PATH]: saga4(), [CHATS]: successReply([]) });
    await expectStatus("");
    expect(title()).toBe("Show the delivery date");
  });

  it("keeps the last version and the last chats when a later read fails", async () => {
    const { change, stub } = await renderTab({ [CHATS]: successReply([chat(1, "research")]) });
    const reads = readsOf(stub, CHATS);
    await change({ [CHATS]: FAILED });
    expect(readsOf(stub, CHATS)).toBe(reads + 1);
    expect(status()).toBe("");
    expect(row(/^research/)).toBeTruthy();

    await change({ [PATH]: FAILED });
    await expectStatus(LAST_VERSION);
    expect(title()).toBe("Show the delivery date");
    expect(inTab().queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("leaves out chats that were never read, also during a new read", async () => {
    const { change, stub } = await renderTab({ [CHATS]: FAILED });
    await expectStatus("");
    expect(inTab().queryByRole("region", { name: /^Chats/ })).toBeNull();

    const reads = readsOf(stub, CHATS);
    const { reply, answer } = heldBack();
    await change({ [CHATS]: reply });
    await waitFor(() => {
      expect(readsOf(stub, CHATS)).toBeGreaterThan(reads);
    });
    expect(status()).toBe("");
    expect(title()).toBe("Show the delivery date");
    await act(async () => {
      answer(successReply([chat(1, "research")]));
    });
    await waitFor(() => {
      expect(row(/^research/)).toBeTruthy();
    });
  });

  it("stays failed during a new read of the feed, and shows Loading only after Try again", async () => {
    const { change, stub, user } = await renderTab({ [PATH]: FAILED });
    await expectStatus("SAGA-4 cannot be read.");
    expect(pageLink()).not.toBeNull();

    const first = heldBack();
    const reads = readsOf(stub, PATH);
    await change({ [PATH]: first.reply });
    await waitFor(() => {
      expect(readsOf(stub, PATH)).toBe(reads + 1);
    });
    expect(status()).toBe("SAGA-4 cannot be read.");
    await act(async () => {
      first.answer(FAILED);
    });

    const second = heldBack();
    stub.replies[PATH] = second.reply;
    const projectReads = readsOf(stub, "/projects/SAGA");
    await user.click(inTab().getByRole("button", { name: "Try again" }));
    await expectStatus("Loading SAGA-4");
    await expectFocus(content);
    await act(async () => {
      second.answer(saga4());
    });
    await expectStatus("");
    expect(readsOf(stub, "/projects/SAGA")).toBe(projectReads);
  });

  it("reads the project and the chats again after Try again", async () => {
    const { stub, user } = await renderTab({ "/projects/ACME": FAILED, "/projects/ACME/tasks/ACME-7": ACME_TASK, "/projects/ACME/tasks/ACME-7/chats": FAILED }, { target: ACME });
    await expectStatus("ACME-7 cannot be read.");
    const taskReads = readsOf(stub, "/projects/ACME/tasks/ACME-7");

    Object.assign(stub.replies, {
      "/projects/ACME": ACME_PROJECT,
      "/projects/ACME/tasks/ACME-7/chats": successReply([chatRecord({ task: "ACME-7", chat: 1, step: "research" })]),
    });
    await user.click(inTab().getByRole("button", { name: "Try again" }));

    await expectStatus("");
    expect(title()).toBe("Ship it");
    expect(row(/^research/)).toBeTruthy();
    expect(readsOf(stub, "/projects/ACME/tasks/ACME-7")).toBe(taskReads);
  });

  it("announces a state that is known at the mount one time, outside its own status line", async () => {
    const { change } = await renderTab({}, { strict: true });
    await change({ [PATH]: missing("task-not-found"), [CHATS]: missing("task-not-found") });
    await expectStatus("SAGA-4 does not exist.");
    const said = () => spoken().filter((words) => words === "SAGA-4 does not exist.");
    expect(said()).toHaveLength(0);
    openTabs([CART]);
    fireEvent.click(tab("SAGA-4"));

    expect(status()).toBe("");
    expect(inTab().getByText("SAGA-4 does not exist.").closest("[aria-hidden]")).toBeNull();
    await frame();
    expect(said()).toHaveLength(1);
    expect(status()).toBe("");

    await change({ [PATH]: saga4(), [CHATS]: successReply([]) });
    await waitFor(() => {
      expect(title()).toBe("Show the delivery date");
    });
    await change({ [PATH]: missing("task-not-found"), [CHATS]: missing("task-not-found") });
    await expectStatus("SAGA-4 does not exist.");
    expect(inTab().getAllByText("SAGA-4 does not exist.")).toHaveLength(1);
    expect(said()).toHaveLength(1);
  });

  it("keeps the task when a later read of its project fails", async () => {
    const { stub } = await renderTab();
    stub.replies["/projects/SAGA"] = FAILED;
    await stub.send([projectEvent("SAGA")]);

    await expectStatus(LAST_VERSION);
  });
});

describe("the chats", () => {
  const replies = {
    [CHATS]: successReply([chat(1, "research"), chat(2, "build")]),
    "/projects/SAGA/tasks/SAGA-4/chats/1": successReply(chat(1, "research")),
  };

  const PROJECT_MAIN: ChatPlace = { tag: "SAGA", task: undefined, chat: 5 };
  const RESEARCH = "SAGA-4 chat 1";

  type Open = (user: ReturnType<typeof userEvent.setup>) => Promise<void>;

  it.each<[string, Open]>([
    ["a click", async (user) => {
      await user.click(row(/^research/));
    }],
    ["Return", async (user) => {
      row(/^research/).focus();
      await user.keyboard("{Enter}");
    }],
  ])("open by %s in a tab, which gets the focus, and the main chat and the task tab stay", async (_name, open) => {
    const { router, user } = await renderTab(replies, { path: `${OPEN_PATH}&project=SAGA&q=parser` });
    const { href } = router.state.location;
    const entries = router.history.length;
    const main = chatHeading().closest("section");
    await open(user);

    expect(tabNames()).toEqual(["SAGA-4", RESEARCH]);
    await expectFocus(() => tab(RESEARCH));
    expect(tab(RESEARCH).getAttribute("aria-selected")).toBe("true");
    expect(router.state.location.href).toBe(href);
    expect(router.history.length).toBe(entries);
    expect(document.querySelector("[data-chat-heading]")!.closest("section")).toBe(main);
    await frame();
    expect(spoken()).toContain(`${RESEARCH} opened in the side panel`);
  });

  it("open in the panel of a chat of a project", async () => {
    const { router, user } = await renderTab(replies, { path: "/?tag=SAGA&chat=5" });
    openTabs([TASK], PROJECT_MAIN);
    const { href } = router.state.location;
    await user.click(await waitFor(() => row(/^research/)));

    expect(tabNames()).toEqual(["SAGA-4", RESEARCH]);
    await expectFocus(() => tab(RESEARCH));
    expect(router.state.location.href).toBe(href);
  });

  it.each([
    ["a task", `${OPEN_PATH}&project=SAGA&q=parser`, MAIN, { project: "SAGA", q: "parser", task: "SAGA-4", chat: "1" }],
    ["a project", "/?tag=SAGA&chat=5", PROJECT_MAIN, { task: "SAGA-4", chat: "1" }],
  ])("have the address of their chat beside a chat of %s", async (_name, path, main, search) => {
    await renderTab(replies, { path });
    openTabs([TASK], main);
    const link = await waitFor(() => row(/^research/));

    expect(Object.fromEntries(new URL(link.getAttribute("href")!, "http://stub").searchParams)).toEqual(search);
  });

  it("open in a panel that covers the main chat, which stays covered", async () => {
    stubWindowWidth(800);
    const { router, user } = await renderTab(replies);
    const { href } = router.state.location;
    await user.click(row(/^research/));

    expect(tabNames()).toEqual(["SAGA-4", RESEARCH]);
    await expectFocus(() => tab(RESEARCH));
    expect(covered()).toBe(true);
    expect(router.state.location.href).toBe(href);
  });

  it("activate the tab that a chat has already", async () => {
    const { user } = await renderTab(replies);
    openTabs([{ kind: "chat", chat: { tag: "SAGA", task: "SAGA-4", chat: 1 } }, TASK]);
    await user.click(row(/^research/));

    expect(tabNames()).toEqual(["SAGA-4", RESEARCH]);
    expect(tab(RESEARCH).getAttribute("aria-selected")).toBe("true");
    await expectFocus(() => tab(RESEARCH));
  });

  const own = { "/projects/SAGA/tasks/SAGA-3/chats": successReply([chatRecord({ chat: 1, step: "research" }), chatRecord()]) };
  const OWN_TASK = { target: { kind: "task", task: "SAGA-3" } } as const;

  it("mark the main chat, whose click moves the focus to its heading", async () => {
    const { router, user } = await renderTab(own, OWN_TASK);
    expect(row(/^build/).getAttribute("aria-current")).toBe("page");
    expect(row(/^build/).className).toContain(SELECTED_ROW_CLASS);
    expect(row(/^research/).getAttribute("aria-current")).toBeNull();

    const { href } = router.state.location;
    await user.click(row(/^build/));
    expect(focused()).toBe(chatHeading());
    expect(router.state.location.href).toBe(href);
    expect(tabNames()).toEqual(["SAGA-3"]);
  });

  it("do nothing after a Control-click, which is a right click on macOS", async () => {
    stubWindowWidth(800);
    const { router } = await renderTab(own, OWN_TASK);
    const { href } = router.state.location;

    for (const name of [/^build/, /^research/]) {
      const event = createEvent.click(row(name), { ctrlKey: true });
      await act(async () => {
        fireEvent(row(name), event);
      });
      expect(event.defaultPrevented).toBe(true);
    }
    expect(router.state.location.href).toBe(href);
    expect(covered()).toBe(true);
  });

  it("leave a click with another modifier key to the browser", async () => {
    stubWindowWidth(800);
    const { router } = await renderTab(own, OWN_TASK);
    const { href } = router.state.location;

    for (const name of [/^build/, /^research/]) {
      const event = createEvent.click(row(name), { metaKey: true });
      await act(async () => {
        fireEvent(row(name), event);
      });
      expect(event.defaultPrevented).toBe(false);
    }
    expect(router.state.location.href).toBe(href);
    expect(covered()).toBe(true);
  });

  it("hide a panel that covers the main chat after a click on that chat", async () => {
    stubWindowWidth(800);
    const { user } = await renderTab(own, OWN_TASK);
    expect(covered()).toBe(true);
    await user.click(row(/^build/));

    expect(noPanel()).toBe(true);
    expect(focused()).toBe(chatHeading());
    expect(screen.getByRole("button", { name: "Show side panel" })).toBeTruthy();
  });
});

describe("the task links", () => {
  it("open the tab from Open task, with the address and the focus in place", async () => {
    const { router, user } = await renderTab();
    const { href } = router.state.location;
    fireEvent.click(closeButton("SAGA-4"));
    const open = screen.getByRole("link", { name: "Open task" });
    open.focus();
    await user.keyboard("{Enter}");

    expect(tabNames()).toEqual(["SAGA-3"]);
    expect(focused()).toBe(open);
    expect(router.state.location.href).toBe(href);
    await frame();
    expect(spoken()).toContain("SAGA-3 opened in the side panel");
  });

  it("give the focus to the active tab when the panel then covers the chat", async () => {
    stubWindowWidth(800);
    const { user } = await renderTab();
    fireEvent.click(closeButton("SAGA-4"));
    await user.click(screen.getByRole("link", { name: "Open task" }));

    await expectFocus(() => tab("SAGA-3"));
  });

  it("open another tab from a tab, which gets the focus, and change nothing for the own task", async () => {
    const { user } = await renderTab({ [PATH]: saga4({ body: "[own](tasma://task/SAGA-4) [next](tasma://task/SAGA-3)" }) });
    const own = inTab().getByRole("link", { name: "own" });
    await user.click(own);
    expect(focused()).toBe(own);
    expect(tabNames()).toEqual(["SAGA-4"]);

    await user.click(inTab().getByRole("link", { name: "next" }));
    expect(tabNames()).toEqual(["SAGA-4", "SAGA-3"]);
    await expectFocus(() => tab("SAGA-3"));
  });

  it("open another tab from the menu of a link in a tab, which gets the focus", async () => {
    const { user } = await renderTab({ [PATH]: saga4({ body: "[next](tasma://task/SAGA-3)" }) });
    const link = inTab().getByRole("link", { name: "next" });
    link.focus();
    fireEvent.contextMenu(link);
    const menu = await screen.findByRole("menu");
    await waitFor(() => {
      expect(menu.contains(focused())).toBe(true);
    });
    await user.click(within(menu).getByRole("menuitem", { name: "Open task" }));

    await waitFor(() => {
      expect(tabNames()).toEqual(["SAGA-4", "SAGA-3"]);
    });
    await expectFocus(() => tab("SAGA-3"));
  });
});

describe.each(FILE_LINK_WAYS)("a file link, by %s", (_name, open) => {
  it.each([
    ["the body", "the plan", "plan.md"],
    ["a comment", "the rules", "rules.md"],
  ])("in %s opens a tab of the project of the task, which gets the focus", async (_place, name, file) => {
    const { router } = await renderTab(ACME_REPLIES, { target: ACME });
    await open(inTab().getByRole("link", { name }));
    await fileReadsSettled(router);

    expect(useSidePanelStore.getState().panels.get("SAGA/SAGA-3/2")!.tabs).toEqual([
      ACME,
      { kind: "file", tag: "ACME", path: `/repos/acme/docs/${file}` },
    ]);
    await expectFocus(() => tab(file));
    expect(inTab().getByRole("group", { name: `${file}, formatted` })).toBeTruthy();
    expect(openFile).not.toHaveBeenCalled();
  });

  it("to a file outside the project opens its tab at the line, which gets the focus", async () => {
    const { router } = await renderTab(ACME_REPLIES, { target: ACME });
    await open(inTab().getByRole("link", { name: "the notes" }));
    await fileReadsSettled(router);

    expect(useSidePanelStore.getState().panels.get("SAGA/SAGA-3/2")!.tabs).toEqual([
      ACME,
      { kind: "file", tag: "ACME", path: "/tmp/notes.txt", line: 4 },
    ]);
    await expectFocus(() => tab("notes.txt"));
    expect(openFile).not.toHaveBeenCalled();
  });

  it("to a file that is not text opens the editor, and keeps the focus", async () => {
    const { router } = await renderTab(ACME_REPLIES, { target: ACME });
    const link = inTab().getByRole("link", { name: "the invoice" });
    await open(link);
    await fileReadsSettled(router);

    expect(openFile).toHaveBeenCalledExactlyOnceWith("/tmp/invoice.pdf", undefined);
    expect(tabNames()).toEqual(["ACME-7"]);
    expect(focused()).toBe(link);
  });
});

describe("the reading position", () => {
  const long = { [PATH]: saga4({ body: "Text", comments: COMMENTS }) };

  /** Scrolls to 240 and changes the open state of the first two comments. */
  async function read(user: ReturnType<typeof userEvent.setup>): Promise<void> {
    content().scrollTop = 240;
    await user.click(fold(1));
    await user.click(fold(2));
  }

  function expectKept(): void {
    expect(content().scrollTop).toBe(240);
    expect([isOpen(1), isOpen(2)]).toEqual([false, true]);
  }

  it("stays after a visit to another tab, a hidden panel, another chat and another screen", async () => {
    const { router, user } = await renderTab(long);
    await read(user);
    openTabs([CART]);
    await user.click(tab("SAGA-4"));
    expectKept();

    await user.click(within(panel()).getByRole("button", { name: "Hide side panel" }));
    await user.click(screen.getByRole("button", { name: "Show side panel" }));
    expectKept();

    await act(async () => {
      await router.navigate({ to: "/", search: { task: "SAGA-3", chat: "1" } });
    });
    openTabs([TASK], OTHER);
    expect(content().scrollTop).toBe(0);
    expect([isOpen(1), isOpen(2)]).toEqual([true, false]);
    await act(async () => {
      await router.navigate({ to: "/", search: { task: "SAGA-3", chat: "2" } });
    });
    expectKept();

    await user.click(pageLink()!);
    await screen.findByRole("heading", { level: 1, name: "Show the delivery date" });
    await act(async () => {
      router.history.back();
    });
    await waitFor(() => {
      expect(tabNames()).toEqual(["SAGA-4", "cart.ts"]);
    });
    expectKept();
  });

  it("stays in StrictMode, where the effects of a new tab run twice", async () => {
    const { user } = await renderTab(long, { strict: true });
    await read(user);
    openTabs([CART]);
    await user.click(tab("SAGA-4"));

    expectKept();
  });

  it("stays after the content left for a state and came back", async () => {
    const { change, user } = await renderTab(long);
    await read(user);
    await change({ [PATH]: missing("task-not-found") });
    await expectStatus("SAGA-4 does not exist.");
    content().scrollTop = 0;
    await change(long);
    await expectStatus("");

    expectKept();
  });

  it("starts again after a close of the tab", async () => {
    const { user } = await renderTab(long);
    openTabs([CART, TASK]);
    await read(user);
    fireEvent.click(closeButton("SAGA-4"));
    openTabs([TASK]);

    expect(content().scrollTop).toBe(0);
    expect([isOpen(1), isOpen(2)]).toEqual([true, false]);
  });

  it("is not saved by a tab that leaves before its content shows", async () => {
    await renderTab({ [PATH]: heldBack().reply }, { held: true });
    openTabs([CART]);

    expect(useSidePanelStore.getState().views.size).toBe(0);
  });

  it("does not fold a comment that shows when its collapsed changes", async () => {
    const { change } = await renderTab(long);
    await change({ [PATH]: saga4({ body: "Changed", comments: [{ ...COMMENTS[0]!, collapsed: true }, ...COMMENTS.slice(1)] }) });
    await waitFor(() => {
      expect(inTab().getByText("Changed")).toBeTruthy();
    });

    expect(isOpen(1)).toBe(true);
  });

  it("keeps the chosen open state of a comment whose text left and came back", async () => {
    const { change, user } = await renderTab(long);
    await user.click(fold(1));
    await change({ [PATH]: saga4({ comments: [{ ...COMMENTS[0]!, body: "" }] }) });
    await waitFor(() => {
      expect(inTab().queryByRole("button", { name: "Comment #1 text" })).toBeNull();
    });
    await change(long);
    await waitFor(() => {
      expect(isOpen(1)).toBe(false);
    });
  });
});

describe("a focused element that leaves while the tab stays", () => {
  const body = "Read [the next task](tasma://task/SAGA-3).";
  const parts = { [PATH]: saga4({ body, comments: COMMENTS }), [CHATS]: successReply([chat(1, "research")]) };
  const without = { [PATH]: saga4(), [CHATS]: successReply([]) };

  it.each<[string, () => HTMLElement]>([
    ["a link in the text", () => inTab().getByRole("link", { name: "the next task" })],
    ["a comment", () => fold(1)],
    ["a chat", () => row(/^research/)],
  ])("gives the focus of %s to the tab panel after a live change", async (_name, element) => {
    const { change } = await renderTab(parts);
    act(() => {
      element().focus();
    });
    await change(without);

    await expectFocus(content);
  });

  it("gives the focus of Open task page to the tab panel after a deletion", async () => {
    const { change } = await renderTab();
    act(() => {
      pageLink()!.focus();
    });
    await change({ [PATH]: missing("task-not-found") });

    await expectFocus(content);
  });

  it("gives the focus of the menu of a link to the tab panel", async () => {
    const { change } = await renderTab(parts);
    const link = inTab().getByRole("link", { name: "the next task" });
    link.focus();
    fireEvent.contextMenu(link);
    const menu = await screen.findByRole("menu");
    await waitFor(() => {
      expect(menu.contains(focused())).toBe(true);
    });
    await change(without);

    await expectFocus(content);
  });

  it("leaves the focus in the menu of a link that becomes a link of another kind, until the menu closes", async () => {
    const { change, user } = await renderTab(parts);
    const link = inTab().getByRole("link", { name: "the next task" });
    link.focus();
    fireEvent.contextMenu(link);
    const menu = await screen.findByRole("menu");
    await waitFor(() => {
      expect(menu.contains(focused())).toBe(true);
    });
    await change({ ...parts, [PATH]: saga4({ body: "Read [the next task](https://example.com/next).", comments: COMMENTS }) });
    await waitFor(() => {
      expect(link.isConnected).toBe(false);
    });

    expect(menu.isConnected).toBe(true);
    expect(menu.contains(focused())).toBe(true);

    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(menu.isConnected).toBe(false);
    });
    await expectFocus(content);
  });

  it("leaves a focus that is outside the tab, or that the user dropped", async () => {
    const { change } = await renderTab(parts);
    const link = inTab().getByRole("link", { name: "the next task" });
    link.focus();
    chatHeading().focus();
    await change({ ...parts, [PATH]: saga4({ comments: COMMENTS }) });
    await waitFor(() => {
      expect(link.isConnected).toBe(false);
    });
    expect(focused()).toBe(chatHeading());

    fold(1).focus();
    await act(async () => {
      fold(1).blur();
    });
    await change(without);
    await waitFor(() => {
      expect(inTab().queryByRole("button")).toBeNull();
    });
    expect(focused()).toBe(document.body);
  });
});

it("keeps a click with a modifier key on Open task for the browser", async () => {
  await renderTab();
  const link = screen.getByRole("link", { name: "Open task" });
  const event = createEvent.click(link, { metaKey: true });
  fireEvent(link, event);

  expect(event.defaultPrevented).toBe(false);
  expect(tabNames()).toEqual(["SAGA-4"]);
});
