import type { Schedule } from "@tasma/protocol";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { daemonKeys } from "../../src/api/queries";
import {
  advance,
  heldBack,
  openWithFeed,
  projectEvent,
  refusalReply,
  renderWithRouter,
  stubTransport,
  successReply,
} from "../helpers";

/** An instant of December 2026 from a local date, so each test holds in every time zone. */
function december(day: number, hours: number, minutes = 0): string {
  return new Date(2026, 11, day, hours, minutes).toISOString();
}

const NOW = new Date(2026, 11, 22, 10).getTime();

function schedule(id: number, name: string, changes: Partial<Schedule> = {}): Schedule {
  return {
    tag: "SHOP",
    id,
    name,
    prompt: "Do the work",
    days: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
    times: ["08:00"],
    enabled: true,
    next: december(23, 8),
    ...changes,
  };
}

function started(chat: number): Schedule["last"] {
  return { at: december(22, 8), result: { kind: "started", chat } };
}

/** Three rows in the order of their next runs, each with a chat link. */
const ALPHA = schedule(1, "Alpha", { next: december(22, 18), last: started(11) });
const BRAVO = schedule(2, "Bravo", { next: december(23, 8), last: started(12) });
const CARGO = schedule(3, "Cargo", { next: december(24, 8), last: started(13) });

const INVALID = {
  code: "schedule-invalid",
  message: "scheduled task 3: \"25:00\" is not a valid time",
  path: "/Users/sample/projects/SHOP/schedules.yml",
} as const;

const PROJECTS = successReply([{ tag: "SHOP" }, { tag: "DOCS" }]);

function daemon(schedules: readonly Schedule[], replies: Parameters<typeof stubTransport>[0] = {}) {
  return stubTransport({ "/projects": PROJECTS, "/schedules": successReply(schedules), ...replies });
}

function rows(): HTMLElement[] {
  return within(screen.getByRole("list", { name: "Scheduled tasks" })).getAllByRole("listitem");
}

function rowOf(name: string): HTMLElement {
  return rows().find((row) => within(row).queryByText(name) !== null)!;
}

/** The names of the schedules, from the top. */
function names(): string[] {
  return rows().map((row) => row.querySelector(".text-base")!.textContent);
}

function chatLink(name: string): HTMLElement {
  return within(rowOf(name)).getByRole("link");
}

/** Runs `change` and waits for its render: the query cache tells its observers in a later task. */
async function settled(change: () => Promise<void>): Promise<void> {
  await act(async () => {
    await change();
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

/** Reads the schedules again, and waits for the render of the answer. */
async function readAgain(router: Awaited<ReturnType<typeof renderWithRouter>>): Promise<void> {
  await settled(() => router.options.context.queryClient.invalidateQueries({ queryKey: daemonKeys.schedules() }));
}

/** Opens the screen, and returns what makes the next answer of the daemon land. */
async function open(schedules: readonly Schedule[]) {
  const { transport, replies } = daemon(schedules);
  const router = await renderWithRouter("/schedules", transport);

  return async (next: readonly Schedule[]) => {
    replies["/schedules"] = successReply(next);
    await readAgain(router);
  };
}

beforeEach(() => {
  document.title = "tasma";
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
});

afterEach(() => {
  cleanup();
  // renderWithRouter stubs scrollTo, which jsdom does not implement.
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the screen", () => {
  it("opens the main content with its heading and names the document", async () => {
    await open([ALPHA]);

    const headings = screen.getAllByRole("heading", { level: 1 });
    expect(headings.map((heading) => heading.textContent)).toEqual(["Scheduled tasks"]);
    expect(screen.getByRole("main").contains(headings[0]!)).toBe(true);
    expect(document.title).toBe("Scheduled tasks · Tasma");
  });

  it("is in the sidebar after Workflows", async () => {
    await open([]);

    const links = within(screen.getByRole("navigation")).getAllByRole("link");
    const workflows = links.findIndex((link) => link.getAttribute("href") === "/workflows");
    expect(links[workflows + 1]!.getAttribute("href")).toBe("/schedules");
    expect(links[workflows + 1]!.textContent).toBe("Scheduled tasks");
  });

  it("hands a list that reached no daemon to the failure panel", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const failure = { kind: "daemon", code: "internal", message: "the read failed" } as const;
    await renderWithRouter("/schedules", daemon([], { "/schedules": refusalReply(500, failure) }).transport);

    expect(screen.getByRole("alert")).toBeTruthy();
  });
});

describe("the rows", () => {
  it("shows the schedules of all projects, the soonest run first and those that are off last", async () => {
    await open([
      schedule(1, "Draft the notes", { tag: "DOCS", days: ["mon"], enabled: false, next: undefined }),
      schedule(1, "Check the log"),
      schedule(2, "Sort the issues", { days: ["mon", "tue", "wed", "thu", "fri"], times: ["18:00", "09:00"], next: december(22, 18) }),
    ]);

    expect(rows().map((row) => row.textContent)).toEqual([
      "Next run Today18:00Sort the issuesSHOPEvery Mon–Fri at 09:00, 18:00No run yet",
      "Next run Tomorrow08:00Check the logSHOPEvery day at 08:00No run yet",
      "Next run OffDraft the notesDOCSEvery Mon at 08:00No run yet",
    ]);
  });

  it.each<[string, Schedule["last"], string]>([
    ["no run", undefined, "No run yet"],
    ["a run that starts now", { at: december(22, 10) }, "Last run today 10:00, starting…"],
    ["a started run", started(31), "Last run today 08:00, chat 31"],
    [
      "a skipped run",
      { at: december(21, 8), result: { kind: "skipped", reason: "chat 31 was still working" } },
      "Last run yesterday 08:00, skipped: chat 31 was still working",
    ],
    [
      "a failed run",
      { at: december(18, 9), result: { kind: "failed", reason: "the project folder was not found" } },
      "Last run Fri 18 Dec 09:00, failed: the project folder was not found",
    ],
  ])("shows %s", async (_name, last, text) => {
    await open([schedule(1, "Check the log", { last })]);

    expect(rowOf("Check the log").querySelector("p:last-child.text-dim")!.textContent).toBe(text);
  });

  it("marks a failed run with the signal color and an icon that is not spoken", async () => {
    await open([schedule(1, "Check the log", { last: { at: december(22, 9), result: { kind: "failed", reason: "no folder" } } })]);

    const mark = screen.getByText("failed:");
    expect(mark.classList.contains("text-signal")).toBe(true);
    expect(mark.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
  });

  it("links a started run to its chat", async () => {
    await open([schedule(1, "Check the log", { last: started(31) })]);

    const link = screen.getByRole("link", { name: "chat 31, Check the log" });
    expect(link.getAttribute("href")).toBe("/?tag=SHOP&chat=31");
  });

  it("changes Tomorrow to Today after midnight", async () => {
    vi.useFakeTimers({ now: new Date(2026, 11, 22, 23, 59, 30), shouldAdvanceTime: true });
    await open([schedule(1, "Check the log")]);
    expect(rowOf("Check the log").textContent).toContain("Tomorrow08:00");

    await advance(60_000);

    expect(rowOf("Check the log").textContent).toContain("Today08:00");
  });

  it("shows a run at midnight as today before the minute changes", async () => {
    vi.setSystemTime(new Date(2026, 11, 22, 23, 59, 30));
    const refresh = await open([schedule(1, "Check the log", { next: december(23, 0) })]);

    vi.setSystemTime(new Date(2026, 11, 23, 0, 0, 5));
    await refresh([schedule(1, "Check the log", { next: december(24, 0), last: { at: december(23, 0) } })]);

    expect(rowOf("Check the log").textContent).toContain("Last run today 00:00, starting…");
  });
});

describe("with no schedules", () => {
  it.each([
    { state: "no projects", projects: [], diagnostics: [], text: "No projects yet. Add a project first. Projects" },
    { state: "no projects and a warning", projects: [], diagnostics: [INVALID], text: "No projects yet. Add a project first. Projects" },
    { state: "a project", projects: [{ tag: "SHOP" }], diagnostics: [], text: "No scheduled tasks yet." },
    { state: "a project and a warning", projects: [{ tag: "SHOP" }], diagnostics: [INVALID], text: null },
  ])("shows the right text with $state", async ({ projects, diagnostics, text }) => {
    const { transport } = daemon([], {
      "/projects": successReply(projects),
      "/schedules": successReply([], diagnostics),
    });
    await renderWithRouter("/schedules", transport);

    const main = screen.getByRole("main");
    expect(screen.queryByRole("list", { name: "Scheduled tasks" })).toBeNull();
    expect(main.querySelector("p")?.textContent ?? null).toBe(text);
    expect(within(main).queryByRole("heading", { level: 2 })?.textContent ?? null)
      .toBe(diagnostics.length === 0 ? null : "1 warning about the scheduled tasks");
  });

  it("links to the projects when there are none", async () => {
    await renderWithRouter("/schedules", daemon([], { "/projects": successReply([]) }).transport);

    expect(within(screen.getByRole("main")).getByRole("link", { name: "Projects" }).getAttribute("href")).toBe("/projects");
  });
});

it("shows the warnings above the list", async () => {
  const user = userEvent.setup();
  await renderWithRouter("/schedules", daemon([], { "/schedules": successReply([ALPHA], [INVALID]) }).transport);

  await user.click(screen.getByRole("button", { name: "Show 1 warning about the scheduled tasks" }));

  expect(screen.getByText(INVALID.message)).toBeTruthy();
  expect(names()).toEqual(["Alpha"]);
});

describe("a refresh", () => {
  it("changes a row on a schedule event and keeps the order", async () => {
    const stub = daemon([ALPHA, BRAVO, CARGO]);
    const { feed } = await openWithFeed("/schedules", stub);

    stub.replies["/schedules"] = successReply([{ ...ALPHA, next: december(25, 20) }, BRAVO, CARGO]);
    await feed.send([{ kind: "schedule", tag: "SHOP" }]);

    await waitFor(() => {
      expect(rowOf("Alpha").textContent).toContain("Fri 25 Dec20:00");
    });
    expect(names()).toEqual(["Alpha", "Bravo", "Cargo"]);
  });

  it("changes the tag on the rename of a project", async () => {
    const stub = daemon([ALPHA]);
    const { feed } = await openWithFeed("/schedules", stub);

    stub.replies["/schedules"] = successReply([{ ...ALPHA, tag: "STORE" }]);
    await feed.send([{ kind: "project", tag: "SHOP", change: "renamed", to: "STORE" }]);

    await waitFor(() => {
      expect(within(rowOf("Alpha")).getByText("STORE")).toBeTruthy();
    });
  });

  it("keeps the place of a row that an earlier refresh added", async () => {
    const refresh = await open([ALPHA, CARGO]);

    await refresh([ALPHA, BRAVO, CARGO]);
    expect(names()).toEqual(["Alpha", "Bravo", "Cargo"]);

    await refresh([ALPHA, { ...BRAVO, next: december(30, 8) }, CARGO]);
    expect(names()).toEqual(["Alpha", "Bravo", "Cargo"]);
  });

  it("sorts again on the next visit", async () => {
    const { transport, replies } = daemon([ALPHA, BRAVO]);
    const router = await renderWithRouter("/schedules", transport);
    replies["/schedules"] = successReply([{ ...ALPHA, next: december(30, 8) }, BRAVO]);
    await readAgain(router);
    expect(names()).toEqual(["Alpha", "Bravo"]);

    await act(async () => {
      await router.navigate({ to: "/projects" });
    });
    await act(async () => {
      await router.navigate({ to: "/schedules" });
    });

    expect(names()).toEqual(["Bravo", "Alpha"]);
  });
});

describe("an old answer of the cache", () => {
  /** Opens the screen over an old cached answer, with the read of the visit held back. */
  async function openOverOldAnswer() {
    const { transport, replies } = daemon([ALPHA, BRAVO]);
    const router = await renderWithRouter("/projects", transport);
    const { queryClient } = router.options.context;
    queryClient.setQueryData(daemonKeys.schedules(), { ok: true, data: [ALPHA, BRAVO], diagnostics: [] });
    await queryClient.invalidateQueries({ queryKey: daemonKeys.schedules() });
    const fresh = heldBack();
    replies["/schedules"] = fresh.reply;

    await act(async () => {
      await router.navigate({ to: "/schedules" });
    });

    /** Answers the read of the visit, and waits for the render of the answer. */
    const answer = (reply: ReturnType<typeof successReply>) => settled(async () => {
      fresh.answer(reply);
      await vi.waitFor(() => {
        expect(queryClient.isFetching()).toBe(0);
      });
    });
    return { router, replies, answer };
  }

  it("does not set the order: the fresh answer does", async () => {
    const { answer } = await openOverOldAnswer();
    expect(names()).toEqual(["Alpha", "Bravo"]);
    const link = chatLink("Alpha");
    link.focus();

    await answer(successReply([{ ...ALPHA, next: december(30, 8) }, BRAVO]));

    expect(names()).toEqual(["Bravo", "Alpha"]);
    expect(document.activeElement).toBe(link);
  });

  it("sets the order when the first read fails", async () => {
    const { router, replies, answer } = await openOverOldAnswer();
    await answer(refusalReply(500, { kind: "daemon", code: "internal", message: "the read failed" }));

    replies["/schedules"] = successReply([{ ...ALPHA, next: december(30, 8) }, BRAVO]);
    await readAgain(router);

    expect(rowOf("Alpha").textContent).toContain("Wed 30 Dec");
    expect(names()).toEqual(["Alpha", "Bravo"]);
  });
});

describe("the focus after a refresh", () => {
  it("stays on a chat link whose chat number changes", async () => {
    const refresh = await open([ALPHA, BRAVO]);
    const link = chatLink("Bravo");
    link.focus();

    await refresh([ALPHA, { ...BRAVO, last: started(40) }]);

    expect(link.textContent).toBe("chat 40");
    expect(document.activeElement).toBe(link);
  });

  it("goes to the row when the link leaves, and stays there when a link comes back", async () => {
    const refresh = await open([ALPHA, BRAVO]);
    chatLink("Bravo").focus();

    await refresh([ALPHA, { ...BRAVO, last: { at: december(22, 10) } }]);
    expect(document.activeElement).toBe(rowOf("Bravo"));

    await refresh([ALPHA, { ...BRAVO, last: started(40) }]);
    expect(chatLink("Bravo").textContent).toBe("chat 40");
    expect(document.activeElement).toBe(rowOf("Bravo"));
  });

  it.each<[string, string, Schedule[], Schedule[], string]>([
    ["the next row", "Alpha", [ALPHA, BRAVO, CARGO], [BRAVO, CARGO], "Bravo"],
    ["the row before when no row is after it", "Cargo", [ALPHA, BRAVO, CARGO], [ALPHA, BRAVO], "Bravo"],
    ["the next row with a link", "Alpha", [ALPHA, { ...BRAVO, last: undefined }, CARGO], [{ ...BRAVO, last: undefined }, CARGO], "Cargo"],
    ["the row before when no row after it has a link", "Bravo", [ALPHA, BRAVO, { ...CARGO, last: undefined }], [ALPHA, { ...CARGO, last: undefined }], "Alpha"],
    ["a row that stays when its neighbor leaves too", "Alpha", [ALPHA, BRAVO, CARGO], [CARGO], "Cargo"],
    ["a row that stays when the row before leaves too", "Cargo", [ALPHA, BRAVO, CARGO], [ALPHA], "Alpha"],
  ])("goes to the link of %s", async (_name, focused, before, after, target) => {
    const refresh = await open(before);
    chatLink(focused).focus();

    await refresh(after);

    expect(document.activeElement).toBe(chatLink(target));
  });

  it("goes on from a row that has the focus itself", async () => {
    const refresh = await open([ALPHA, BRAVO]);
    rowOf("Alpha").focus();

    await refresh([BRAVO]);

    expect(document.activeElement).toBe(chatLink("Bravo"));
  });

  it.each<[string, Schedule[]]>([
    ["the last row leaves", []],
    ["no row that stays has a link", [{ ...BRAVO, last: undefined }]],
  ])("goes to main when %s", async (_name, after) => {
    const refresh = await open([ALPHA, ...after]);
    chatLink("Alpha").focus();

    await refresh(after);

    expect(document.activeElement).toBe(screen.getByRole("main"));
  });

  it("does not move when a row without it leaves", async () => {
    const refresh = await open([ALPHA, BRAVO]);
    const link = chatLink("Bravo");
    link.focus();

    await refresh([BRAVO]);

    expect(document.activeElement).toBe(link);
  });

  it("stays on the link that got it from a row that left, also when StrictMode runs the effects of the new row again", async () => {
    const { transport, replies } = daemon([ALPHA]);
    const router = await renderWithRouter("/schedules", transport, { strict: true });
    chatLink("Alpha").focus();

    const renamed = { ...ALPHA, tag: "STORE" };
    replies["/schedules"] = successReply([renamed]);
    await readAgain(router);
    const link = chatLink("Alpha");
    expect(document.activeElement).toBe(link);

    replies["/schedules"] = successReply([{ ...renamed, next: december(25, 20) }]);
    await readAgain(router);

    expect(rowOf("Alpha").textContent).toContain("Fri 25 Dec20:00");
    expect(document.activeElement).toBe(link);
  });

  it("goes to main when the Projects link goes away", async () => {
    const stub = daemon([], { "/projects": successReply([]) });
    const { feed } = await openWithFeed("/schedules", stub);
    within(screen.getByRole("main")).getByRole("link", { name: "Projects" }).focus();

    stub.replies["/projects"] = PROJECTS;
    await feed.send([projectEvent("SHOP", "created")]);

    await screen.findByText("No scheduled tasks yet.");
    expect(document.activeElement).toBe(screen.getByRole("main"));
  });
});
