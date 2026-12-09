import type { AgentSetup, SetupStatus, TransportReply } from "@tasma/protocol";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useNoticeStore } from "../../src/store/notices";
import { useUiStore } from "../../src/store/ui";
import {
  agentEntry,
  countReads,
  descriptionOf,
  FULL,
  FULL_SKIPPED,
  heldBack,
  nextAnswer,
  NOT_INSTALLED,
  openWithFeed,
  refusalReply,
  renderWithRouter,
  setupStatus,
  stubTransport,
  successReply,
  userConfig,
} from "../helpers";

const INTRO = "Tasma runs workflow steps and chats with these coding agents.";

const CHECKING = "Check in progress. This can take up to 15 seconds.";

const CANNOT_CHECK = "Tasma cannot check this now.";

const CANNOT_CHECK_SAID = "Tasma cannot check the agents now.";

const STILL = "Tasma still cannot check this.";

const COMPLETE = "The check is complete.";

const UNCHECKED = "The default agent is saved, but Tasma cannot check it now.";

const CONFIG_UNCHECKED = "The setting is saved, but Tasma cannot read it now.";

const LIMIT_LABEL = "Auto-continue chats after a usage limit resets";

const UNREADABLE = "Tasma cannot read these settings from your configuration file.";

const HINT = "New chats and step chats with no agent of their own use this agent.";

const SAVING = "Saving the default agent.";

const NO_DEFAULT = "Tasma cannot read the default agent from your configuration file. "
  + "Run tasma config view in a terminal to see the error.";

const PATCH = "PATCH /config";

const READ_REFUSED = refusalReply(500, { kind: "daemon", code: "internal", message: "the check broke" });

const WRITE_REFUSED = refusalReply(422, { kind: "store", code: "config-change-invalid", message: "codex is not offered" });

const CONFIG = successReply({ path: "/Users/sample/.config/sample.yml" });

type Replies = Record<string, TransportReply | Promise<TransportReply>>;

/** Claude is ready with its skill, and Codex has `codex` as its checks. */
function withCodex(codex: Partial<AgentSetup>, defaultAgent: SetupStatus["defaultAgent"] = "claude"): SetupStatus {
  return setupStatus({ agents: [agentEntry("claude"), agentEntry("codex", codex)], defaultAgent });
}

function onlyClaude(claude: Partial<AgentSetup> = {}): SetupStatus {
  return setupStatus({ agents: [agentEntry("claude", claude)], defaultAgent: "claude" });
}

let said: string[] = [];
const originalAnnounce = useNoticeStore.getState().announce;

async function openAgents(replies: Replies) {
  const stub = stubTransport(replies);
  const user = userEvent.setup();

  await renderWithRouter("/settings", stub.transport);
  await user.click(agentsTab());

  return { ...stub, user };
}

async function openWith(status: SetupStatus, replies: Replies = {}) {
  const opened = await openAgents({ [FULL]: successReply(status), ...replies });

  await within(panel()).findByText(INTRO);
  return opened;
}

function agentsTab(): HTMLElement {
  return screen.getByRole("tab", { name: "Agents", hidden: true });
}

function panel(): HTMLElement {
  return screen.getByRole("tabpanel", { name: "Agents", hidden: true });
}

function cardList(): HTMLElement {
  return within(panel()).getByText(INTRO).nextElementSibling as HTMLElement;
}

function cards(): HTMLElement[] {
  return [...cardList().children] as HTMLElement[];
}

function cardName(card: HTMLElement): string {
  return card.firstElementChild!.firstElementChild!.textContent;
}

function cardOf(name: string): HTMLElement {
  return cards().find((card) => cardName(card) === name)!;
}

function stateOf(name: string): string {
  return cardOf(name).firstElementChild!.lastElementChild!.textContent;
}

function linesOf(name: string): string[] {
  return within(within(cardOf(name)).getByRole("list")).getAllByRole("listitem").map((line) => line.textContent);
}

function setUpButton(name: string): HTMLElement | null {
  return within(panel()).queryByRole("button", { name: `Set up ${name}`, hidden: true });
}

function limitSwitch(): HTMLElement | null {
  return within(panel()).queryByRole("switch", { name: LIMIT_LABEL, hidden: true });
}

function trigger(): HTMLElement {
  return within(panel()).getByRole("button", { name: /^Default agent /, hidden: true });
}

async function selectAgent(user: ReturnType<typeof userEvent.setup>, name: string): Promise<void> {
  await user.click(trigger());
  await user.click(within(await screen.findByRole("menu")).getByRole("menuitemradio", { name }));
}

async function menuItems(user: ReturnType<typeof userEvent.setup>): Promise<string[]> {
  await user.click(trigger());
  const menu = await screen.findByRole("menu");
  const items = within(menu).getAllByRole("menuitemradio").map((item) => item.textContent);

  await user.keyboard("{Escape}");
  return items;
}

/** Lets the end of a read reach the handlers that wait for it. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
  });
}

beforeEach(() => {
  window.localStorage.clear();
  useUiStore.setState({ skillCheckStopped: false });
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  said = [];
  useNoticeStore.setState({
    notices: [],
    dismissed: new Map(),
    announce: (words) => {
      said.push(words);
    },
  });
});

afterEach(() => {
  cleanup();
  useNoticeStore.setState({ announce: originalAnnounce });
  useUiStore.setState({ skillCheckStopped: false });
  // renderWithRouter stubs scrollTo, which jsdom does not implement.
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the read states", () => {
  it("shows Check in progress until the first full answer, and then the cards", async () => {
    const held = heldBack();
    await openAgents({ [FULL]: held.reply });

    expect(within(panel()).getByText(CHECKING)).toBeDefined();
    expect(within(panel()).queryByText(INTRO)).toBeNull();

    held.answer(successReply(onlyClaude()));

    expect(await within(panel()).findByText(INTRO)).toBeDefined();
    expect(within(panel()).queryByText(CHECKING)).toBeNull();
    expect(said).toEqual([]);
  });

  it.each([
    { name: "the agent check", order: ["config", "full"] as const },
    { name: "the read of the setting", order: ["full", "config"] as const },
  ])("shows Check in progress until $name answers after the other, then the setting after the Default agent select", async ({
    order: [first, last],
  }) => {
    const reads = { full: heldBack(), config: heldBack() };
    const answers = { full: successReply(onlyClaude()), config: successReply(userConfig()) };
    await openAgents({ [FULL]: reads.full.reply, "/config": reads.config.reply });

    reads[first].answer(answers[first]);
    await settle();

    expect(within(panel()).getByText(CHECKING)).toBeDefined();
    expect(within(panel()).queryByText(INTRO)).toBeNull();

    reads[last].answer(answers[last]);

    expect(await within(panel()).findByText(INTRO)).toBeDefined();
    expect(within(panel()).queryByText(CHECKING)).toBeNull();
    expect(trigger().compareDocumentPosition(limitSwitch()!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("does not show Check in progress again while a read of the setting after a failed read runs", async () => {
    const stub = stubTransport({ [FULL]: successReply(onlyClaude()), "/config": READ_REFUSED });
    const { feed } = await openWithFeed("/settings", stub);
    const user = userEvent.setup();

    await user.click(agentsTab());
    await within(panel()).findByText(UNREADABLE);
    const configReads = countReads(stub, "/config");

    stub.replies["/config"] = heldBack().reply;
    await feed.send([{ kind: "config" }]);
    await waitFor(() => {
      expect(configReads()).toBeGreaterThan(0);
    });

    expect(within(panel()).queryByText(CHECKING)).toBeNull();
    expect(within(panel()).getByText(INTRO)).toBeDefined();
    expect(within(panel()).getByText(UNREADABLE)).toBeDefined();
  });

  it("shows Check again and no cards, and says so, when the read fails with no answer", async () => {
    await openAgents({ [FULL]: READ_REFUSED });

    expect(await within(panel()).findByRole("button", { name: "Check again" })).toBeDefined();
    expect(within(panel()).getByText(CANNOT_CHECK)).toBeDefined();
    expect(within(panel()).queryByText(INTRO)).toBeNull();
    expect(limitSwitch()).toBeNull();
    expect(said).toEqual([CANNOT_CHECK_SAID]);
  });

  it("shows Check again above the cards after a later failure, keeps the cards, and says so", async () => {
    const stub = await openWith(withCodex(NOT_INSTALLED));

    await nextAnswer(stub, READ_REFUSED);

    const button = within(panel()).getByRole("button", { name: "Check again" });

    expect(button.compareDocumentPosition(cardList()) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(stateOf("Codex")).toBe("Not ready");
    expect(trigger().textContent).toBe("Claude");
    expect(said).toEqual([CANNOT_CHECK_SAID]);
  });

  it("says a failed read once, and again only after a read answers", async () => {
    const stub = await openWith(withCodex(NOT_INSTALLED));

    await nextAnswer(stub, READ_REFUSED);
    await nextAnswer(stub, READ_REFUSED);

    expect(said).toEqual([CANNOT_CHECK_SAID]);

    await nextAnswer(stub, successReply(withCodex(NOT_INSTALLED)));
    await nextAnswer(stub, READ_REFUSED);

    expect(said).toEqual([CANNOT_CHECK_SAID, CANNOT_CHECK_SAID]);
  });

  it("shows Check in progress on the button while its read runs, and speaks the result of each read", async () => {
    const stub = await openAgents({ [FULL]: READ_REFUSED });
    const held = heldBack();

    stub.replies[FULL] = held.reply;
    await stub.user.click(await within(panel()).findByRole("button", { name: "Check again" }));

    const checking = within(panel()).getByRole("button", { name: "Check in progress" });

    expect(checking.getAttribute("aria-disabled")).toBe("true");
    await stub.user.click(checking);

    held.answer(READ_REFUSED);
    await settle();

    expect(within(panel()).getByRole("button", { name: "Check again" })).toBeDefined();
    expect(stub.paths.filter((path) => path === FULL)).toHaveLength(2);
    expect(said).toEqual([CANNOT_CHECK_SAID, STILL]);

    stub.replies[FULL] = successReply(onlyClaude());
    await stub.user.click(within(panel()).getByRole("button", { name: "Check again" }));
    await settle();

    expect(within(panel()).getByText(INTRO)).toBeDefined();
    expect(said).toEqual([CANNOT_CHECK_SAID, STILL, COMPLETE]);
  });

  it("speaks nothing about a read that ends while the dialog is open", async () => {
    const stub = await openWith(withCodex(NOT_INSTALLED));
    const held = heldBack();

    await nextAnswer(stub, READ_REFUSED);
    stub.replies[FULL] = held.reply;
    await stub.user.click(within(panel()).getByRole("button", { name: "Check again" }));
    await stub.user.click(setUpButton("Codex")!);
    expect(screen.getByRole("dialog", { name: "Set up Codex" })).toBeDefined();
    said = [];

    held.answer(successReply(withCodex(NOT_INSTALLED)));
    await settle();

    expect(within(panel()).queryByRole("button", { name: /^Check/, hidden: true })).toBeNull();
    expect(said).not.toContain(COMPLETE);
    expect(said).not.toContain(STILL);
  });

  it("speaks nothing about a read that Check again started when the tab closes before the read ends", async () => {
    const stub = await openAgents({ [FULL]: READ_REFUSED });
    const held = heldBack();

    stub.replies[FULL] = held.reply;
    await stub.user.click(await within(panel()).findByRole("button", { name: "Check again" }));
    await stub.user.click(screen.getByRole("tab", { name: "Appearance" }));

    held.answer(READ_REFUSED);
    await settle();

    expect(said).toEqual([CANNOT_CHECK_SAID]);
  });
});

describe("the focus", () => {
  it("moves to the Agents tab when Check again goes away after its read succeeds", async () => {
    const stub = await openAgents({ [FULL]: READ_REFUSED });

    stub.replies[FULL] = successReply(onlyClaude());
    await stub.user.click(await within(panel()).findByRole("button", { name: "Check again" }));
    await within(panel()).findByText(INTRO);

    expect(document.activeElement).toBe(agentsTab());
  });

  it("moves to the Agents tab when Set up Claude goes away because a read finds Claude set up", async () => {
    const stub = await openWith(onlyClaude({ loggedIn: "fail" }));

    setUpButton("Claude")!.focus();
    await nextAnswer(stub, successReply(onlyClaude()));

    expect(setUpButton("Claude")).toBeNull();
    expect(document.activeElement).toBe(agentsTab());
  });

  it("stays where it is when a control leaves while it has no focus", async () => {
    const stub = await openWith(onlyClaude({ loggedIn: "fail" }));

    trigger().focus();
    await nextAnswer(stub, successReply(onlyClaude()));

    expect(setUpButton("Claude")).toBeNull();
    expect(document.activeElement).toBe(trigger());
  });
});

describe("the cards", () => {
  it("show one card for each agent of the status, in its order, with Ready or Not ready", async () => {
    await openWith(withCodex(NOT_INSTALLED));

    expect(cardList().tagName).toBe("UL");
    expect(cardList().getAttribute("role")).toBe("list");
    expect(cards().map(cardName)).toEqual(["Claude", "Codex"]);
    expect(stateOf("Claude")).toBe("Ready");
    expect(stateOf("Codex")).toBe("Not ready");
  });

  it("show one card when only Claude is offered", async () => {
    await openWith(onlyClaude());

    expect(cards()).toHaveLength(1);
    expect(stateOf("Claude")).toBe("Ready");
  });

  it.each<[string, Partial<AgentSetup>, string[]]>([
    ["every check passes", {}, ["Installed", "Logged in", "Tasma skill installed"]],
    ["it is not installed", NOT_INSTALLED, ["Not installed"]],
    ["the install check cannot decide", { installed: "unknown", loggedIn: "not-run" }, ["Tasma cannot check if it is installed"]],
    ["it is not logged in", { loggedIn: "fail" }, ["Installed", "Not logged in"]],
    ["the login check cannot decide", { loggedIn: "unknown" }, ["Installed", "Tasma cannot check the login"]],
    ["the skill is not found", { skill: "fail" }, ["Installed", "Logged in", "Tasma skill not found"]],
    ["the skill check cannot decide", { skill: "unknown" }, ["Installed", "Logged in", "Tasma cannot check the skill"]],
  ])("show the checks up to the first that does not pass when %s", async (_name, codex, lines) => {
    await openWith(withCodex(codex));

    expect(linesOf("Codex")).toEqual(lines);
  });

  it("mark each line by its state, and hide the marks", async () => {
    await openWith(setupStatus({
      agents: [agentEntry("claude", { skill: "unknown" }), agentEntry("codex", NOT_INSTALLED)],
      defaultAgent: "claude",
    }));

    const marks = (name: string) => [...cardOf(name).querySelectorAll("li svg")];

    expect(marks("Claude").map((mark) => mark.getAttribute("aria-hidden"))).toEqual(["true", "true", "true"]);
    expect(marks("Claude")[0]!.getAttribute("class")).not.toMatch(/text-(signal|subtle)/);
    expect(marks("Claude")[2]!.getAttribute("class")).toContain("text-subtle");
    expect(marks("Codex")[0]!.getAttribute("class")).toContain("text-signal");
  });

  it("show no skill line, and no Set up, when the skill check is stopped", async () => {
    useUiStore.setState({ skillCheckStopped: true });
    await openAgents({ [FULL_SKIPPED]: successReply(onlyClaude({ skill: "not-run" })) });
    await within(panel()).findByText(INTRO);

    expect(linesOf("Claude")).toEqual(["Installed", "Logged in"]);
    expect(setUpButton("Claude")).toBeNull();
  });

  it("show no skill line, and no Set up, as soon as the dialog stops the skill check", async () => {
    const stub = await openWith(withCodex({ skill: "fail" }), { [FULL_SKIPPED]: heldBack().reply });

    await stub.user.click(setUpButton("Codex")!);

    const dialog = screen.getByRole("dialog", { name: "Set up Codex" });

    await stub.user.click(await within(dialog).findByRole("button", { name: "Stop checking for the skill" }));
    await stub.user.click(within(dialog).getByRole("button", { name: "Close" }));

    expect(linesOf("Codex")).toEqual(["Installed", "Logged in"]);
    expect(setUpButton("Codex")).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(agentsTab());
    });
  });
});

describe("Set up", () => {
  it("shows for a Codex that is not installed, described by its line, and not for a ready Claude with the skill", async () => {
    await openWith(withCodex(NOT_INSTALLED));

    expect(descriptionOf(setUpButton("Codex")!)).toBe("Not installed");
    expect(setUpButton("Claude")).toBeNull();
  });

  it("shows for a ready agent whose skill is not found", async () => {
    await openWith(onlyClaude({ skill: "fail" }));

    expect(stateOf("Claude")).toBe("Ready");
    expect(descriptionOf(setUpButton("Claude")!)).toBe("Tasma skill not found");
  });

  it("opens the dialog of Codex, and returns the focus to the button when the dialog closes", async () => {
    const stub = await openWith(withCodex(NOT_INSTALLED));

    await stub.user.click(setUpButton("Codex")!);

    const dialog = screen.getByRole("dialog", { name: "Set up Codex" });

    await stub.user.click(within(dialog).getByRole("button", { name: "Close" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(setUpButton("Codex"));
    });
  });

  it("moves the focus to the Agents tab when the dialog closes after Codex is set up", async () => {
    const stub = await openWith(withCodex(NOT_INSTALLED));

    await stub.user.click(setUpButton("Codex")!);
    await nextAnswer(stub, successReply(withCodex({})));

    const dialog = screen.getByRole("dialog", { name: "Set up Codex" });

    expect(within(dialog).getByText("Codex is set up. Close this dialog to continue.")).toBeDefined();
    expect(stateOf("Codex")).toBe("Ready");

    await stub.user.click(within(dialog).getByRole("button", { name: "Close" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() => {
      expect(document.activeElement).toBe(agentsTab());
    });
  });
});

describe("the Default agent select", () => {
  it("shows the default agent, lists the ready agents, and is described by its hint", async () => {
    const stub = await openWith(withCodex({}, "codex"));

    expect(trigger().textContent).toBe("Codex");
    expect(trigger().getAttribute("aria-disabled")).toBeNull();
    expect(descriptionOf(trigger())).toBe(HINT);
    expect(await menuItems(stub.user)).toEqual(["Claude", "Codex"]);
  });

  it("has no empty item and no separator", async () => {
    const stub = await openWith(withCodex({}, "codex"));

    await stub.user.click(trigger());
    const menu = await screen.findByRole("menu");

    expect(within(menu).getAllByRole("menuitemradio")).toHaveLength(2);
    expect(within(menu).queryByRole("separator")).toBeNull();
  });

  it("leaves an agent that is not ready out of the list, and is disabled with one agent, with no caret", async () => {
    const stub = await openWith(withCodex(NOT_INSTALLED));

    expect(trigger().textContent).toBe("Claude");
    expect(trigger().getAttribute("aria-disabled")).toBe("true");
    expect(trigger().querySelector("svg")).toBeNull();

    await stub.user.click(trigger());

    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("is disabled with Claude alone", async () => {
    await openWith(onlyClaude());

    expect(trigger().textContent).toBe("Claude");
    expect(trigger().getAttribute("aria-disabled")).toBe("true");
  });

  it.each<[string, Partial<AgentSetup>, string]>([
    ["not installed", NOT_INSTALLED, "it is not installed. Step chats with no agent of their own fail"],
    ["of an install check that cannot decide", { installed: "unknown", loggedIn: "not-run" }, "Tasma cannot check if it is installed. Step chats with no agent of their own can fail"],
    ["not logged in", { loggedIn: "fail" }, "it is not logged in. Step chats with no agent of their own fail"],
    ["of a login check that cannot decide", { loggedIn: "unknown" }, "Tasma cannot check the login. Step chats with no agent of their own can fail"],
  ])("keeps a default that is %s as the value, in the list, with the warning", async (_name, codex, words) => {
    const stub = await openWith(withCodex(codex, "codex"));
    const warning = `Codex is the default agent, but ${words} until you set it up or select another agent.`;

    expect(trigger().textContent).toBe("Codex");
    expect(within(panel()).getByText(warning)).toBeDefined();
    expect(descriptionOf(trigger())).toBe(`${warning} | ${HINT}`);
    expect(await menuItems(stub.user)).toEqual(["Claude", "Codex"]);
  });

  it("ends the warning after set it up when no other agent can be selected", async () => {
    await openWith(onlyClaude({ loggedIn: "fail" }));

    expect(trigger().textContent).toBe("Claude");
    expect(trigger().getAttribute("aria-disabled")).toBe("true");
    expect(within(panel()).getByText("Claude is the default agent, but it is not logged in. Step chats with no agent of their own fail until you set it up."))
      .toBeDefined();
  });

  it("shows Not loaded and the line about the configuration file with no default agent", async () => {
    await openWith(setupStatus({ agents: [agentEntry("claude"), agentEntry("codex")] }));

    expect(trigger().textContent).toBe("Not loaded");
    expect(trigger().getAttribute("aria-disabled")).toBe("true");
    expect(within(panel()).getByText(NO_DEFAULT)).toBeDefined();
    expect(descriptionOf(trigger())).toBe(`${NO_DEFAULT} | ${HINT}`);
    expect(cards()).toHaveLength(2);
  });
});

describe("the write of the default agent", () => {
  it("sends the agent, and shows it with Saving while the write and the next read run", async () => {
    const write = heldBack();
    const read = heldBack();
    const stub = await openWith(withCodex({}), { [PATCH]: write.reply });

    await selectAgent(stub.user, "Codex");

    expect(stub.requests.filter(({ method, path }) => method === "PATCH" && path === "/config").map(({ body }) => body))
      .toEqual([{ default_agent: "codex" }]);
    expect(trigger().textContent).toBe("Codex");
    expect(trigger().getAttribute("aria-disabled")).toBe("true");
    expect(descriptionOf(trigger())).toBe(SAVING);

    stub.replies[FULL] = read.reply;
    write.answer(CONFIG);
    await settle();

    expect(trigger().textContent).toBe("Codex");
    expect(descriptionOf(trigger())).toBe(SAVING);

    read.answer(successReply(withCodex({}, "codex")));
    await settle();

    expect(trigger().textContent).toBe("Codex");
    expect(descriptionOf(trigger())).toBe(HINT);
    expect(trigger().getAttribute("aria-disabled")).toBeNull();
    expect(said).toEqual([]);
  });

  it("keeps the agent of the write as the value when a read during the write finds it not ready", async () => {
    const write = heldBack();
    const stub = await openWith(withCodex({}), { [PATCH]: write.reply });

    await selectAgent(stub.user, "Codex");
    await nextAnswer(stub, successReply(withCodex({ loggedIn: "fail" })));

    expect(trigger().textContent).toBe("Codex");
    expect(descriptionOf(trigger())).toBe(SAVING);
  });

  it("shows the value of the status again and opens the notice when the daemon refuses it", async () => {
    const stub = await openWith(withCodex({}), { [PATCH]: WRITE_REFUSED });

    await selectAgent(stub.user, "Codex");
    await settle();

    expect(trigger().textContent).toBe("Claude");
    expect(descriptionOf(trigger())).toBe(HINT);
    expect(useNoticeStore.getState().notices).toHaveLength(1);
    expect(useNoticeStore.getState().notices[0]).toMatchObject({
      form: "failure",
      title: "Cannot make Codex the default agent",
      line: "The daemon refused the change, so the default agent did not change. Its own words are below.",
    });
    expect(useNoticeStore.getState().notices[0]!.words.join()).toContain("codex is not offered");
  });

  it("keeps the value of the last answer and says why, once, when the read after the write fails", async () => {
    const stub = await openWith(withCodex({}), { [PATCH]: CONFIG });

    stub.replies[FULL] = READ_REFUSED;
    await selectAgent(stub.user, "Codex");
    await settle();

    expect(trigger().textContent).toBe("Claude");
    expect(descriptionOf(trigger())).toBe(HINT);
    expect(within(panel()).getByRole("button", { name: "Check again" })).toBeDefined();
    expect(useNoticeStore.getState().notices).toEqual([]);
    expect(said).toEqual([UNCHECKED]);
  });

  it("shows the agent of the write until the last read that the config events start ends, and says why it failed", async () => {
    const stub = stubTransport({ [FULL]: successReply(withCodex({})), [PATCH]: CONFIG });
    const { feed } = await openWithFeed("/settings", stub);
    const user = userEvent.setup();
    const fullReads = () => stub.paths.filter((path) => path === FULL).length;
    const reads = [heldBack(), heldBack(), heldBack()];

    await user.click(agentsTab());
    await within(panel()).findByText(INTRO);
    const before = fullReads();

    stub.replies[FULL] = reads[0]!.reply;
    await selectAgent(user, "Codex");
    await waitFor(() => {
      expect(fullReads()).toBe(before + 1);
    });
    for (const [index, read] of reads.slice(1).entries()) {
      stub.replies[FULL] = read.reply;
      await feed.send([{ kind: "config" }]);
      await waitFor(() => {
        expect(fullReads()).toBe(before + 2 + index);
      });
    }

    reads[0]!.answer(successReply(withCodex({})));
    reads[1]!.answer(successReply(withCodex({})));
    await settle();

    expect(trigger().textContent).toBe("Codex");
    expect(descriptionOf(trigger())).toBe(SAVING);

    reads[2]!.answer(READ_REFUSED);
    await settle();

    expect(trigger().textContent).toBe("Claude");
    expect(descriptionOf(trigger())).toBe(HINT);
    expect(said).toEqual([UNCHECKED]);
  });
});

describe("the write of the setting", () => {
  it("says nothing when the read after the write answers", async () => {
    const stub = await openWith(onlyClaude(), { [PATCH]: CONFIG });

    stub.replies["/config"] = successReply(userConfig({ continue_after_limit: { value: true, set: true } }));
    await stub.user.click(limitSwitch()!);
    await settle();

    expect(limitSwitch()!.getAttribute("aria-checked")).toBe("true");
    expect(said).toEqual([]);
  });

  it("says why when the read after the write fails, and still says a later failure of the agent check", async () => {
    const stub = await openWith(onlyClaude(), { [PATCH]: CONFIG });

    stub.replies["/config"] = READ_REFUSED;
    await stub.user.click(limitSwitch()!);
    await settle();

    expect(within(panel()).getByText(UNREADABLE)).toBeDefined();
    expect(said).toEqual([CONFIG_UNCHECKED]);

    await nextAnswer(stub, READ_REFUSED);

    expect(said).toEqual([CONFIG_UNCHECKED, CANNOT_CHECK_SAID]);
  });

  it("says why when the read after the write fails while the agent check fails, and the check failure once", async () => {
    const stub = await openWith(onlyClaude(), { [PATCH]: CONFIG });

    await nextAnswer(stub, READ_REFUSED);
    stub.replies["/config"] = READ_REFUSED;
    await stub.user.click(limitSwitch()!);
    await settle();
    await nextAnswer(stub, READ_REFUSED);

    expect(said).toEqual([CANNOT_CHECK_SAID, CONFIG_UNCHECKED]);
  });

  it("says both failures when the read after the write and the agent check fail together", async () => {
    const stub = await openWith(onlyClaude(), { [PATCH]: CONFIG });
    const reads = { full: heldBack(), config: heldBack() };
    const configReads = countReads(stub, "/config");
    const fullReads = countReads(stub, FULL);

    stub.replies["/config"] = reads.config.reply;
    stub.replies[FULL] = reads.full.reply;
    await stub.user.click(limitSwitch()!);
    await waitFor(() => {
      expect(configReads()).toBeGreaterThan(0);
    });
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      await vi.waitFor(() => {
        expect(fullReads()).toBeGreaterThan(0);
      });
    });

    reads.full.answer(READ_REFUSED);
    reads.config.answer(READ_REFUSED);
    await settle();

    expect(said).toEqual([CONFIG_UNCHECKED, CANNOT_CHECK_SAID]);
  });
});
