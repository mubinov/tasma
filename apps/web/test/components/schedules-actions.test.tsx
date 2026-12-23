import type { Schedule, TransportReply } from "@tasma/protocol";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { daemonKeys } from "../../src/api/queries";
import { useNoticeStore } from "../../src/store/notices";
import { useUiStore } from "../../src/store/ui";
import { descriptionOf, heldBack, refusalReply, renderWithRouter, stubTransport, successReply } from "../helpers";

function december(day: number, hours: number): string {
  return new Date(2026, 11, day, hours).toISOString();
}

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
    last: { at: december(22, 8), result: { kind: "started", chat: id } },
    ...changes,
  };
}

const ALPHA = schedule(1, "Alpha", { next: december(22, 18) });
const BRAVO = schedule(2, "Bravo");
const CARGO = schedule(3, "Cargo", { next: december(24, 8) });
const ALL = [ALPHA, BRAVO, CARGO];

function off(one: Schedule): Schedule {
  return { ...one, enabled: false, next: undefined };
}

const REFUSED = refusalReply(500, { kind: "daemon", code: "internal", message: "permission denied" });

function request(method: "PATCH" | "DELETE", { id }: Schedule): string {
  return `${method} /projects/SHOP/schedules/${String(id)}`;
}

function rows(): HTMLElement[] {
  return within(screen.getByRole("list", { name: "Scheduled tasks" })).getAllByRole("listitem", { hidden: true });
}

function nameOf(row: HTMLElement): string {
  return row.querySelector(".text-base")!.textContent;
}

/** The names of the schedules, from the top. */
function names(): string[] {
  return [...document.querySelectorAll<HTMLElement>("main li[data-schedule]")].map(nameOf);
}

function nextRun(name: string): string {
  return rows().find((row) => nameOf(row) === name)!.firstElementChild!.textContent;
}

function switchOf(name: string): HTMLElement {
  return screen.getByRole("switch", { name });
}

function menuButton(name: string): HTMLElement {
  return screen.getByRole("button", { name: `Menu of ${name}` });
}

/** Lets the tasks that the query client and Base UI put off end. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
  });
}

async function open(
  schedules: readonly Schedule[],
  replies: Record<string, TransportReply | Promise<TransportReply>> = {},
) {
  const stub = stubTransport({
    "/projects": successReply([{ tag: "SHOP" }]),
    "/schedules": successReply(schedules),
    ...replies,
  });
  const router = await renderWithRouter("/schedules", stub.transport);

  return {
    user: userEvent.setup(),
    replies: stub.replies,
    sent: () => stub.requests.filter(({ method }) => method !== "GET").map(({ method, path, body }) => ({ method, path, body })),
    /** Makes the next answer of the daemon land. */
    refresh: async (next: readonly Schedule[]) => {
      stub.replies["/schedules"] = successReply(next);
      await act(() => router.options.context.queryClient.invalidateQueries({ queryKey: daemonKeys.schedules() }));
      await settle();
    },
  };
}

async function openDialog(user: UserEvent, name: string): Promise<HTMLElement> {
  await user.click(menuButton(name));
  await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
  const dialog = await screen.findByRole("alertdialog");
  await waitFor(() => {
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "Cancel" }));
  });
  return dialog;
}

async function confirm(user: UserEvent): Promise<void> {
  await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete" }));
  await settle();
}

beforeEach(() => {
  useNoticeStore.setState({ notices: [], dismissed: new Map(), announced: [] });
  useUiStore.setState({ modalDialogs: 0 });
  vi.useFakeTimers({ now: new Date(2026, 11, 22, 10), toFake: ["Date"] });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("the switch", () => {
  it("turns a schedule off at once, keeps the focus and refuses a second click while it saves", async () => {
    const patch = heldBack();
    const { user, sent, replies } = await open(ALL, { [request("PATCH", ALPHA)]: patch.reply });
    const control = switchOf("Alpha");
    expect(control.getAttribute("aria-checked")).toBe("true");

    await user.click(control);
    await settle();

    expect(control.getAttribute("aria-checked")).toBe("false");
    expect(descriptionOf(control)).toBe("Saving. | SHOP");
    expect(nextRun("Alpha")).toBe("Next run Off");
    expect(document.activeElement).toBe(control);

    await user.click(control);
    await settle();
    expect(sent()).toEqual([{ method: "PATCH", path: "/projects/SHOP/schedules/1", body: { enabled: false } }]);

    replies["/schedules"] = successReply([off(ALPHA), BRAVO, CARGO]);
    patch.answer(successReply(off(ALPHA)));
    await settle();

    expect(control.getAttribute("aria-checked")).toBe("false");
    expect(control.hasAttribute("aria-busy")).toBe(false);
    expect(nextRun("Alpha")).toBe("Next run Off");
    expect(document.activeElement).toBe(control);
    expect(names()).toEqual(["Alpha", "Bravo", "Cargo"]);
  });

  it("turns a schedule on, and shows Off until the new list gives the next run", async () => {
    const list = heldBack();
    const { user, sent, replies } = await open([ALPHA, off(BRAVO)], { [request("PATCH", BRAVO)]: successReply(BRAVO) });
    replies["/schedules"] = list.reply;

    await user.click(switchOf("Bravo"));
    await settle();

    expect(sent()[0]!.body).toEqual({ enabled: true });
    expect(switchOf("Bravo").getAttribute("aria-checked")).toBe("true");
    expect(descriptionOf(switchOf("Bravo"))).toBe("Saving. | SHOP");
    expect(nextRun("Bravo")).toBe("Next run Off");

    list.answer(successReply([ALPHA, BRAVO]));
    await settle();

    expect(nextRun("Bravo")).toBe("Next run Tomorrow08:00");
    expect(switchOf("Bravo").hasAttribute("aria-busy")).toBe(false);
  });

  it("goes back after a failed change, with the next run and the notice, and keeps the focus", async () => {
    const { user } = await open(ALL, { [request("PATCH", ALPHA)]: REFUSED });

    await user.click(switchOf("Alpha"));
    await settle();

    expect(switchOf("Alpha").getAttribute("aria-checked")).toBe("true");
    expect(nextRun("Alpha")).toBe("Next run Today18:00");
    expect(document.activeElement).toBe(switchOf("Alpha"));
    expect(useNoticeStore.getState().notices).toMatchObject([{ form: "failure", title: "“Alpha” was not turned off." }]);
  });
});

it("describes the controls of schedules with the same name by the project", async () => {
  await open([ALPHA, { ...ALPHA, tag: "DOCS" }]);

  const switches = screen.getAllByRole("switch", { name: "Alpha" });
  const buttons = screen.getAllByRole("button", { name: "Menu of Alpha" });

  expect(switches.map(descriptionOf).sort()).toEqual(["DOCS", "SHOP"]);
  expect(buttons.map(descriptionOf)).toEqual(switches.map(descriptionOf));
});

describe("the menu and the dialog", () => {
  it("has only Delete in the menu", async () => {
    const { user } = await open(ALL);

    await user.click(menuButton("Bravo"));

    const menu = await screen.findByRole("menu");
    expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Delete"]);
    expect(within(menu).queryByRole("separator")).toBeNull();
  });

  it("asks before the delete, with the focus on Cancel", async () => {
    const { user, sent } = await open(ALL);

    const dialog = await openDialog(user, "Bravo");

    expect(within(dialog).getByRole("heading").textContent).toBe("Delete “Bravo”?");
    expect(descriptionOf(dialog)).toContain("The chats that it started stay. There is no undo.");
    expect(sent()).toEqual([]);
  });

  it("keeps the name with which it opened", async () => {
    const { user, refresh } = await open(ALL);
    const dialog = await openDialog(user, "Bravo");

    await refresh([ALPHA, { ...BRAVO, name: "Renamed" }, CARGO]);

    expect(within(dialog).getByRole("heading").textContent).toBe("Delete “Bravo”?");
  });

  it.each([
    ["Cancel", (user: UserEvent) => user.click(screen.getByRole("button", { name: "Cancel" }))],
    ["Esc", (user: UserEvent) => user.keyboard("{Escape}")],
  ])("sends nothing on %s, and gives the focus back to the menu button", async (_, close) => {
    const { user, sent } = await open(ALL);
    await openDialog(user, "Bravo");

    await close(user);
    await settle();

    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(sent()).toEqual([]);
    expect(names()).toEqual(["Alpha", "Bravo", "Cargo"]);
    expect(document.activeElement).toBe(menuButton("Bravo"));
  });

  it.each([
    ["the next row", ALL, [ALPHA, CARGO], "Cargo"],
    ["the row before when no row is after it", [ALPHA, BRAVO], [ALPHA], "Alpha"],
  ])("on Cancel after a refresh removed the row, goes to %s", async (_, before, after, target) => {
    const { user, refresh } = await open(before);
    await openDialog(user, "Bravo");
    await refresh(after);
    expect(screen.getByRole("alertdialog")).toBeTruthy();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    await settle();

    expect(document.activeElement).toBe(menuButton(target));
  });
});

describe("a confirmed delete", () => {
  it("hides the row at once, and the list without it follows", async () => {
    const remove = heldBack();
    const { user, sent, replies } = await open(ALL, { [request("DELETE", BRAVO)]: remove.reply });
    await openDialog(user, "Bravo");

    await confirm(user);

    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(names()).toEqual(["Alpha", "Cargo"]);
    expect(sent()).toEqual([{ method: "DELETE", path: "/projects/SHOP/schedules/2", body: undefined }]);

    replies["/schedules"] = successReply([ALPHA, CARGO]);
    remove.answer(successReply({ id: 2 }));
    await settle();

    expect(names()).toEqual(["Alpha", "Cargo"]);
    expect(document.activeElement).toBe(menuButton("Cargo"));
  });

  it("brings the row back to its old place when it fails, and does not move the focus", async () => {
    const remove = heldBack();
    const { user } = await open(ALL, { [request("DELETE", ALPHA)]: remove.reply });
    await openDialog(user, "Alpha");
    await confirm(user);
    expect(names()).toEqual(["Bravo", "Cargo"]);

    remove.answer(REFUSED);
    await settle();

    expect(names()).toEqual(["Alpha", "Bravo", "Cargo"]);
    expect(document.activeElement).toBe(menuButton("Bravo"));
    expect(useNoticeStore.getState().notices).toMatchObject([{ form: "failure", title: "“Alpha” was not deleted." }]);
  });

  it("moves the focus to the row before when it deletes the last row of the list", async () => {
    const { user } = await open(ALL, { [request("DELETE", CARGO)]: heldBack().reply });
    await openDialog(user, "Cargo");

    await confirm(user);

    expect(document.activeElement).toBe(menuButton("Bravo"));
  });

  it("shows the empty state and moves the focus to main when it deletes the only row", async () => {
    const { user } = await open([ALPHA], { [request("DELETE", ALPHA)]: heldBack().reply });
    await openDialog(user, "Alpha");

    await confirm(user);

    expect(screen.queryByRole("list", { name: "Scheduled tasks" })).toBeNull();
    expect(screen.getByText("No scheduled tasks yet.")).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("main"));
  });

  it("succeeds after a refresh removed the row, and moves the focus from the place that the row had", async () => {
    const gone = refusalReply(404, { kind: "store", code: "schedule-not-found", message: "no scheduled task 2" });
    const { user, refresh, sent } = await open(ALL, { [request("DELETE", BRAVO)]: gone });
    await openDialog(user, "Bravo");
    await refresh([ALPHA, CARGO]);

    await confirm(user);

    expect(sent()).toHaveLength(1);
    expect(useNoticeStore.getState().notices).toEqual([]);
    expect(document.activeElement).toBe(menuButton("Cargo"));
  });

  it("moves the focus from the place that the row has now, after a refresh put a new row before it", async () => {
    const { user, refresh } = await open(ALL, { [request("DELETE", BRAVO)]: heldBack().reply });
    await openDialog(user, "Bravo");
    await refresh([ALPHA, schedule(4, "Delta", { next: december(22, 20) }), BRAVO, CARGO]);
    expect(names()).toEqual(["Alpha", "Delta", "Bravo", "Cargo"]);

    await confirm(user);

    expect(document.activeElement).toBe(menuButton("Cargo"));
  });

  it("does not count a row that is hidden", async () => {
    const { user } = await open(ALL, {
      [request("DELETE", BRAVO)]: heldBack().reply,
      [request("DELETE", ALPHA)]: heldBack().reply,
    });
    await openDialog(user, "Bravo");
    await confirm(user);
    await openDialog(user, "Alpha");

    await confirm(user);

    expect(names()).toEqual(["Cargo"]);
    expect(document.activeElement).toBe(menuButton("Cargo"));
  });
});

describe("a refresh that removes a row", () => {
  it.each<[string, () => HTMLElement]>([
    ["the switch", () => switchOf("Bravo")],
    ["the menu button", () => menuButton("Bravo")],
  ])("moves the focus from %s to the menu button of the next row", async (_, part) => {
    const { refresh } = await open(ALL);
    part().focus();

    await refresh([ALPHA, CARGO]);

    expect(document.activeElement).toBe(menuButton("Cargo"));
  });

  it("moves the focus from the open menu of the row", async () => {
    const { user, refresh } = await open(ALL);
    await user.click(menuButton("Bravo"));
    await screen.findByRole("menuitem", { name: "Delete" });
    await settle();

    await refresh([ALPHA, CARGO]);

    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(menuButton("Cargo"));
  });
});
