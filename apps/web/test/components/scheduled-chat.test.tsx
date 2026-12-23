import type { ProjectChatListItem } from "@tasma/protocol";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { eventsPath, projectChatPath, projectChatRecord, projectEventsPath } from "../chat-daemon";
import {
  itemLink,
  itemLinks,
  minutesAgo,
  NOW,
  OPEN,
  pageReply,
  projectItem,
  renderDashboard,
  stubDashboard,
  stubLayout,
} from "../dashboard-fixtures";
import { heldBack, stubThreadDom, successReply } from "../helpers";

const NAME = "Sort new issues";

/** Started 3 minutes ago, 60 minutes after its run time. */
const SCHEDULED = projectItem("SAGA", 2, 3, {
  title: "Read the new issues",
  schedule: { id: 1, name: NAME, at: minutesAgo(63) },
  status: { state: "working" },
});

const SCHEDULED_IDLE = projectItem("ACME", 4, 400, {
  title: "List the open orders",
  schedule: { id: 2, name: "Check the orders", at: minutesAgo(400) },
});

const BY_USER = projectItem("ACME", 5, 500, { title: "Plan the release" });

const SCHEDULED_PATH = "/?tag=SAGA&chat=2";

const HEADER_MARK = /^Scheduled task “/;

function scheduleDaemon(replies: Parameters<typeof stubDashboard>[0] = {}) {
  return stubDashboard({
    "/chats": pageReply([SCHEDULED, OPEN, SCHEDULED_IDLE, BY_USER]),
    [projectChatPath()]: successReply(projectChatRecord({ title: SCHEDULED.title })),
    [eventsPath(0)]: heldBack().reply,
    ...replies,
  }, projectEventsPath);
}

/** The line under the heading of the open chat. */
function headerLine(): HTMLElement {
  return screen.getByRole("heading", { level: 2, name: /^SAGA/ }).nextElementSibling as HTMLElement;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  vi.stubEnv("TZ", "UTC");
  stubThreadDom();
  stubLayout();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("the row of a scheduled chat", () => {
  it("shows the icon and the name before the state", async () => {
    await renderDashboard(scheduleDaemon());

    const line = itemLink("SAGA", 2).lastElementChild!;
    expect([...line.children].map((part) => part.textContent)).toEqual([NAME, "Agent works"]);
    expect(line.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
    expect(within(itemLink("SAGA", 2)).getByText(NAME).className).toContain("truncate");
  });

  it("has the scheduled task in its accessible name, with a state and with no state", async () => {
    await renderDashboard(scheduleDaemon());

    expect(itemLink("SAGA", 2).getAttribute("aria-label"))
      .toBe("SAGA Read the new issues, Chat 2, Scheduled task Sort new issues, Agent works, 22 October 2026 11:57");
    expect(itemLink("ACME", 4).getAttribute("aria-label"))
      .toBe("ACME List the open orders, Chat 4, Scheduled task Check the orders, 22 October 2026 05:20");
  });

  it("marks no word of a search in the name", async () => {
    await renderDashboard(scheduleDaemon({ "/chats?q=issues": pageReply([SCHEDULED]) }), "/?q=issues");

    await waitFor(() => {
      expect(itemLinks()).toHaveLength(1);
    });
    const row = itemLink("SAGA", 2);
    expect([...row.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual(["issues"]);
    expect(within(row).getByText(NAME).querySelector("mark")).toBeNull();
  });
});

describe("the header of a scheduled chat", () => {
  it("shows the name and the run time between the agent and the state", async () => {
    await renderDashboard(scheduleDaemon(), SCHEDULED_PATH);

    expect([...headerLine().children].map((part) => part.textContent))
      .toEqual(["Claude", "Scheduled task “Sort new issues”, today 10:57", "Agent works"]);
    const mark = within(headerLine()).getByText(HEADER_MARK);
    expect(mark.className).toContain("wrap-anywhere");
    expect(mark.previousElementSibling!.getAttribute("aria-hidden")).toBe("true");
  });

  it("changes the day of the run with the time", async () => {
    const setInterval = vi.spyOn(globalThis, "setInterval");
    await renderDashboard(scheduleDaemon(), SCHEDULED_PATH);
    const ticks = setInterval.mock.calls.filter(([, delay]) => delay === 60_000).map(([tick]) => tick);

    vi.setSystemTime(NOW + 24 * 60 * 60_000);
    act(() => {
      for (const tick of ticks) {
        tick();
      }
    });

    expect(within(headerLine()).getByText(HEADER_MARK).textContent).toBe("Scheduled task “Sort new issues”, yesterday 10:57");
  });

  it("shows the mark of a chat that is not in the loaded pages", async () => {
    const item: ProjectChatListItem = { ...SCHEDULED, chat: 9 };
    await renderDashboard(scheduleDaemon({
      [projectChatPath(9)]: successReply(projectChatRecord({ chat: 9 })),
      [`${projectChatPath(9)}/item`]: successReply(item),
    }), "/?tag=SAGA&chat=9");

    expect((await screen.findByText(HEADER_MARK)).textContent).toBe("Scheduled task “Sort new issues”, today 10:57");
  });
});

describe("a chat that no scheduled task started", () => {
  it("has no mark in the row", async () => {
    await renderDashboard(scheduleDaemon());

    for (const row of [itemLink("ACME", 5), itemLink("SAGA-3", 2)]) {
      expect(row.querySelector("svg")).toBeNull();
      expect(row.getAttribute("aria-label")).not.toContain("Scheduled task");
    }
  });

  it.each([
    ["a project chat", "/?tag=ACME&chat=5", /^ACME Plan the release/],
    ["a task chat", "/?task=SAGA-3&chat=2", /^SAGA-3/],
  ])("has no mark in the header of %s", async (_name, path, heading) => {
    await renderDashboard(scheduleDaemon({
      "/projects/ACME/chats/5": successReply(projectChatRecord({ chat: 5 })),
      "/projects/ACME/chats/5/events?after=0": heldBack().reply,
    }), path);

    const line = (await screen.findByRole("heading", { level: 2, name: heading })).nextElementSibling!;
    expect(line.textContent).toContain("Claude");
    expect(screen.queryByText(HEADER_MARK)).toBeNull();
  });
});
