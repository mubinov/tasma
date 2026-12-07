import type { TransportReply, UserConfig } from "@tasma/protocol";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useNoticeStore } from "../../src/store/notices";
import {
  countReads,
  descriptionOf,
  FULL,
  heldBack,
  openWithFeed,
  refusalReply,
  setupStatus,
  stubTransport,
  successReply,
  userConfig,
} from "../helpers";

const INTRO = "Tasma runs workflow steps and chats with these coding agents.";

const CHECKING = "Check in progress. This can take up to 15 seconds.";

const LABEL = "Auto-continue chats after a usage limit resets";

const HINT = "Tasma sends a message to each chat that a usage limit stopped, at the reset time.";

const UNREADABLE = "Tasma cannot read these settings from your configuration file.";

const PATCH = "PATCH /config";

const READ_REFUSED = refusalReply(500, { kind: "daemon", code: "internal", message: "the read broke" });

const WRITE_REFUSED = refusalReply(422, { kind: "store", code: "config-change-invalid", message: "the file is locked" });

type Replies = Record<string, TransportReply | Promise<TransportReply>>;

function configWith(on: boolean): TransportReply {
  return successReply(userConfig({ continue_after_limit: { value: on, set: true } }));
}

async function openAgents(replies: Replies = {}) {
  const stub = stubTransport({ [FULL]: successReply(setupStatus()), [PATCH]: configWith(true), ...replies });
  const { feed } = await openWithFeed("/settings", stub);
  const user = userEvent.setup();

  await user.click(agentsTab());
  await within(panel()).findByText(INTRO);

  return { ...stub, feed, user };
}

function agentsTab(): HTMLElement {
  return screen.getByRole("tab", { name: "Agents", hidden: true });
}

function panel(): HTMLElement {
  return screen.getByRole("tabpanel", { name: "Agents", hidden: true });
}

function limitSwitch(): HTMLElement | null {
  return within(panel()).queryByRole("switch", { name: LABEL, hidden: true });
}

function line(): HTMLElement | null {
  return within(panel()).queryByText(UNREADABLE);
}

/** Sends a `config` event, and waits for the config read that it starts. */
async function configEvent(
  stub: Awaited<ReturnType<typeof openAgents>>,
  reply: TransportReply | Promise<TransportReply>,
): Promise<void> {
  const reads = countReads(stub, "/config");

  stub.replies["/config"] = reply;
  await stub.feed.send([{ kind: "config" }]);
  await waitFor(() => {
    expect(reads()).toBeGreaterThan(0);
  });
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
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  useNoticeStore.setState({ notices: [], dismissed: new Map(), announce: () => {} });
});

afterEach(() => {
  cleanup();
  // renderWithRouter stubs scrollTo, which jsdom does not implement.
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the switch", () => {
  it.each([true, false])("shows the stored value %s, with the label and the hint", async (on) => {
    await openAgents({ "/config": configWith(on) });

    expect(limitSwitch()!.getAttribute("aria-checked")).toBe(String(on));
    expect(descriptionOf(limitSwitch()!)).toBe(HINT);
    expect(line()).toBeNull();
  });

  it("writes the other value, and shows it with Saving until the write and the read after it end", async () => {
    const write = heldBack();
    const read = heldBack();
    const stub = await openAgents({ "/config": configWith(false), [PATCH]: write.reply });

    await stub.user.click(limitSwitch()!);

    expect(stub.requests.filter(({ method }) => method === "PATCH").map(({ path, body }) => ({ path, body })))
      .toEqual([{ path: "/config", body: { continue_after_limit: true } }]);
    expect(limitSwitch()!.getAttribute("aria-checked")).toBe("true");
    expect(limitSwitch()!.getAttribute("aria-busy")).toBe("true");
    expect(descriptionOf(limitSwitch()!)).toBe(`Saving. | ${HINT}`);

    stub.replies["/config"] = read.reply;
    write.answer(configWith(true));
    await settle();

    expect(limitSwitch()!.getAttribute("aria-checked")).toBe("true");
    expect(limitSwitch()!.getAttribute("aria-busy")).toBe("true");

    read.answer(configWith(true));
    await settle();

    expect(limitSwitch()!.getAttribute("aria-checked")).toBe("true");
    expect(limitSwitch()!.getAttribute("aria-busy")).toBeNull();
    expect(descriptionOf(limitSwitch()!)).toBe(HINT);
  });

  it("shows the stored value again and opens the notice when the daemon refuses the write", async () => {
    const stub = await openAgents({ "/config": configWith(false), [PATCH]: WRITE_REFUSED });

    await stub.user.click(limitSwitch()!);
    await settle();

    expect(limitSwitch()!.getAttribute("aria-checked")).toBe("false");
    expect(limitSwitch()!.getAttribute("aria-busy")).toBeNull();
    expect(useNoticeStore.getState().notices).toHaveLength(1);
    expect(useNoticeStore.getState().notices[0]).toMatchObject({
      form: "failure",
      title: "Cannot turn on Auto-continue chats after a usage limit resets",
      line: "The daemon refused the change, so the setting did not change. Its own words are below.",
    });
    expect(useNoticeStore.getState().notices[0]!.words.join()).toContain("the file is locked");
  });

  it("changes its value on a config event", async () => {
    const stub = await openAgents({ "/config": configWith(false) });

    await configEvent(stub, configWith(true));
    await settle();

    expect(limitSwitch()!.getAttribute("aria-checked")).toBe("true");
  });

  it("stays, with the value of the last answer, while a read after a config event runs", async () => {
    const read = heldBack();
    const stub = await openAgents({ "/config": configWith(true) });

    await configEvent(stub, read.reply);

    expect(limitSwitch()!.getAttribute("aria-checked")).toBe("true");
    expect(line()).toBeNull();

    read.answer(configWith(false));
    await settle();

    expect(limitSwitch()!.getAttribute("aria-checked")).toBe("false");
  });

  it("stays while a write runs, also when a read fails at that time", async () => {
    const write = heldBack();
    const stub = await openAgents({ "/config": configWith(false), [PATCH]: write.reply });

    await stub.user.click(limitSwitch()!);
    await configEvent(stub, READ_REFUSED);
    await settle();

    expect(limitSwitch()!.getAttribute("aria-checked")).toBe("true");
    expect(limitSwitch()!.getAttribute("aria-busy")).toBe("true");
    expect(line()).toBeNull();

    write.answer(configWith(true));
    await settle();

    expect(limitSwitch()).toBeNull();
    expect(line()).not.toBeNull();
  });
});

describe("the line about the configuration file", () => {
  it("shows in place of the switch when the read fails", async () => {
    await openAgents({ "/config": READ_REFUSED });

    expect(line()).not.toBeNull();
    expect(line()!.className).toContain("text-signal");
    expect(limitSwitch()).toBeNull();
  });

  it("shows in place of the switch when the answer has no continue_after_limit", async () => {
    const older: Partial<UserConfig> = userConfig();

    delete older.continue_after_limit;
    await openAgents({ "/config": successReply(older) });

    expect(line()).not.toBeNull();
    expect(limitSwitch()).toBeNull();
  });

  it("stays, with no spinner, while a read after a failed read runs, and gives way to the switch when it answers", async () => {
    const read = heldBack();
    const stub = await openAgents({ "/config": READ_REFUSED });

    await configEvent(stub, read.reply);

    expect(line()).not.toBeNull();
    expect(within(panel()).queryByText(CHECKING)).toBeNull();
    expect(limitSwitch()).toBeNull();

    read.answer(configWith(true));
    await settle();

    expect(line()).toBeNull();
    expect(limitSwitch()!.getAttribute("aria-checked")).toBe("true");
  });
});

describe("the focus", () => {
  it("moves from the switch to the line when the read after a write fails", async () => {
    const stub = await openAgents({ "/config": configWith(false) });

    stub.replies["/config"] = READ_REFUSED;
    limitSwitch()!.focus();
    await stub.user.keyboard(" ");
    await settle();

    expect(limitSwitch()).toBeNull();
    expect(document.activeElement).toBe(line());
    expect(line()!.getAttribute("tabindex")).toBe("-1");
  });

  it("moves from the switch to the line when a read after a config event fails", async () => {
    const stub = await openAgents({ "/config": configWith(false) });

    limitSwitch()!.focus();
    await configEvent(stub, READ_REFUSED);
    await settle();

    expect(document.activeElement).toBe(line());
  });

  it("moves from the line to the switch when a read after a config event answers", async () => {
    const stub = await openAgents({ "/config": READ_REFUSED });

    line()!.focus();
    await configEvent(stub, configWith(true));
    await settle();

    expect(line()).toBeNull();
    expect(document.activeElement).toBe(limitSwitch());
  });

  it("stays where it is when the line replaces the switch while the switch has no focus", async () => {
    const stub = await openAgents({ "/config": configWith(false) });

    agentsTab().focus();
    await configEvent(stub, READ_REFUSED);
    await settle();

    expect(line()).not.toBeNull();
    expect(document.activeElement).toBe(agentsTab());
  });

  it("stays where it is when the switch replaces the line while the line has no focus", async () => {
    const stub = await openAgents({ "/config": READ_REFUSED });

    agentsTab().focus();
    await configEvent(stub, configWith(true));
    await settle();

    expect(limitSwitch()).not.toBeNull();
    expect(document.activeElement).toBe(agentsTab());
  });
});
