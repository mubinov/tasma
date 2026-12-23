import { QueryClientProvider } from "@tanstack/react-query";
import { createClient, TransportError, type ProjectSummary, type Schedule, type TransportReply } from "@tasma/protocol";
import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createAppQueryClient } from "../../src/api/client";
import { ScheduleDialog } from "../../src/components/schedule-dialog";
import { useNoticeStore } from "../../src/store/notices";
import { useUiStore } from "../../src/store/ui";
import { modelOption } from "../chat-fixtures";
import {
  descriptionOf,
  FULL_SKIPPED,
  heldBack,
  refusalReply,
  setupStatus,
  stubResizeObservers,
  stubTransport,
  successReply,
} from "../helpers";

const SHOP: ProjectSummary = { tag: "SHOP", name: "Web shop" };

const DOCS: ProjectSummary = { tag: "DOCS" };

const SAVED: Schedule = {
  tag: "SHOP",
  id: 4,
  name: "Check the log",
  prompt: "Read the log",
  days: ["fri", "mon"],
  times: ["18:00", "09:00"],
  enabled: false,
  agent: "claude",
  options: { model: "large" },
};

const CREATE = "POST /projects/SHOP/schedules";

const EDIT = "PATCH /projects/SHOP/schedules/4";

const REFUSED = refusalReply(404, { kind: "store", code: "project-not-found", message: "no project SHOP" });

const ADDRESS = "http://127.0.0.1:4000";

const TIME_ERROR = "Enter a time, for example 09:00.";

const REPEATED_ERROR = "This time is already in the list.";

const DAYS_ERROR = "Select at least one day.";

type Options = {
  schedule?: Schedule;
  replies?: Record<string, TransportReply | Promise<TransportReply>>;
};

let observers: ReturnType<typeof stubResizeObservers>;

/** Lets the tasks that the query client and Base UI put off end. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 20);
    });
  });
}

async function setup({ schedule, replies = {} }: Options = {}) {
  const stub = stubTransport({
    [CREATE]: successReply(SAVED),
    "POST /projects/DOCS/schedules": successReply(SAVED),
    [EDIT]: successReply(SAVED),
    [FULL_SKIPPED]: successReply(setupStatus()),
    "/agents/claude/options": successReply({ agent: "claude", options: [modelOption("large", [{ value: "large", name: "Large" }])] }),
    ...replies,
  });
  const client = createClient(stub.transport);
  const queryClient = createAppQueryClient();
  const onClose = vi.fn<(saved: string | null) => void>();

  function ui(projects: readonly ProjectSummary[]) {
    return (
      <QueryClientProvider client={queryClient}>
        <ScheduleDialog
          queryClient={queryClient}
          client={client}
          schedule={schedule ?? null}
          projects={projects}
          startTag="SHOP"
          onClose={onClose}
        />
      </QueryClientProvider>
    );
  }

  const { rerender, unmount } = render(ui([DOCS, SHOP]));
  await waitFor(() => {
    expect(document.activeElement).toBe(nameInput());
  });

  return {
    user: userEvent.setup(),
    replies: stub.replies,
    onClose,
    unmount,
    sent: () => stub.requests.filter(({ method }) => method !== "GET").map(({ method, path, body }) => ({ method, path, body })),
    showProjects: (projects: readonly ProjectSummary[]) => {
      rerender(ui(projects));
    },
  };
}

// An open list hides the rest of the dialog from the accessibility tree.
function dialog(): HTMLElement {
  return screen.getByRole("dialog", { name: /scheduled task$/, hidden: true });
}

function nameInput(): HTMLInputElement {
  return screen.getByRole("textbox", { name: "Name", hidden: true });
}

function promptInput(): HTMLTextAreaElement {
  return screen.getByRole("textbox", { name: "Prompt", hidden: true });
}

function daysField(): HTMLElement {
  return screen.getByRole("combobox", { name: /^Days, /, hidden: true });
}

function timeInput(position = 1): HTMLInputElement {
  return screen.getByRole("combobox", { name: position === 1 ? "Time" : `Time ${String(position)}`, hidden: true });
}

/** The texts of the time fields, in their order. */
function timeTexts(): string[] {
  return screen.getAllByRole<HTMLInputElement>("combobox", { name: /^Time/, hidden: true }).map(({ value }) => value);
}

function projectButton(): HTMLElement {
  return screen.getByRole("button", { name: /^Project, /, hidden: true });
}

function button(name: string): HTMLElement {
  return screen.getByRole("button", { name, hidden: true });
}

function option(name: string): HTMLElement {
  return screen.getByRole("option", { name });
}

function markedOption(): string | undefined {
  return document.querySelector("[role='option'][data-highlighted]")?.textContent;
}

function selectedOptions(): string[] {
  return screen.getAllByRole("option", { selected: true }).map(({ textContent }) => textContent);
}

function listIsOpen(): boolean {
  return screen.queryByRole("listbox") !== null;
}

function announced(): string[] {
  return useNoticeStore.getState().announced.map(({ words }) => words);
}

function focused(): Element | null {
  return document.activeElement;
}

async function fill(user: UserEvent): Promise<void> {
  await user.type(nameInput(), "Sort new issues");
  await user.type(promptInput(), "Read them");
}

async function openDays(user: UserEvent): Promise<void> {
  await user.click(daysField());
  await screen.findByRole("listbox", { name: "Days" });
  await settle();
}

async function openTimes(user: UserEvent, position = 1): Promise<void> {
  await user.click(timeInput(position));
  await screen.findByRole("listbox", { name: "Times" });
  await settle();
}

async function typeTime(user: UserEvent, text: string, position = 1): Promise<void> {
  await user.clear(timeInput(position));
  await user.type(timeInput(position), text);
}

async function addTime(user: UserEvent, after = 1): Promise<void> {
  await openTimes(user, after);
  await user.click(button("Add another time"));
  await settle();
}

async function press(user: UserEvent, keys: string): Promise<void> {
  await user.keyboard(keys);
  await settle();
}

async function click(user: UserEvent, element: HTMLElement): Promise<void> {
  await user.click(element);
  await settle();
}

beforeEach(() => {
  observers = stubResizeObservers();
  useNoticeStore.setState({ notices: [], dismissed: new Map(), announced: [] });
  useUiStore.setState({ modalDialogs: 0, lastCreateProject: null });
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("a new schedule", () => {
  it("starts with empty texts, the weekdays, 09:00 and the start project", async () => {
    await setup();

    expect(within(dialog()).getByRole("heading").textContent).toBe("New scheduled task");
    expect(nameInput().value).toBe("");
    expect(promptInput().value).toBe("");
    expect(daysField().textContent).toBe("weekday");
    expect(timeTexts()).toEqual(["09:00"]);
    expect(screen.getByRole("button", { name: "Project, Web shop SHOP" })).toBeTruthy();
    expect(descriptionOf(dialog())).toBe("The scheduled task is created in Web shop SHOP.");
  });

  it("sends each field, with the texts as typed, and keeps the last project of New task", async () => {
    const { user, sent, onClose } = await setup();
    await user.type(nameInput(), " Sort new issues ");
    await user.type(promptInput(), "Read them ");
    await openDays(user);
    await user.click(button("None"));
    await user.click(option("Wednesday"));
    await user.click(option("Monday"));
    await press(user, "{Escape}");
    await addTime(user);
    await user.type(timeInput(2), "7:15");
    await press(user, "{Escape}");
    await user.click(projectButton());
    await click(user, await screen.findByRole("menuitemradio", { name: "DOCS" }));
    expect(descriptionOf(dialog())).toBe("The scheduled task is created in DOCS.");

    await click(user, button("Create"));

    expect(sent()).toEqual([{
      method: "POST",
      path: "/projects/DOCS/schedules",
      body: {
        name: " Sort new issues ",
        prompt: "Read them ",
        days: ["mon", "wed"],
        times: ["07:15", "09:00"],
        enabled: true,
      },
    }]);
    expect(onClose.mock.calls).toEqual([[" Sort new issues "]]);
    expect(useUiStore.getState().lastCreateProject).toBeNull();
  });

  it("creates on Enter in the name", async () => {
    const { user, sent } = await setup();
    await fill(user);
    await user.click(nameInput());

    await press(user, "{Enter}");

    expect(sent()).toHaveLength(1);
  });

  it("keeps a selected project that left the projects", async () => {
    const { user, showProjects } = await setup();

    showProjects([DOCS]);

    expect(projectButton().getAttribute("aria-label")).toBe("Project, Web shop SHOP");
    await user.click(projectButton());
    expect(await screen.findByRole("menuitemradio", { name: /SHOP/ })).toBeTruthy();
  });
});

describe("an edit", () => {
  it("shows the saved values, with the project as text", async () => {
    await setup({ schedule: SAVED });

    expect(within(dialog()).getByRole("heading").textContent).toBe("Edit scheduled task");
    expect(nameInput().value).toBe("Check the log");
    expect(promptInput().value).toBe("Read the log");
    expect(daysField().textContent).toBe("Mon, Fri");
    expect(timeTexts()).toEqual(["09:00", "18:00"]);
    expect(screen.queryByRole("button", { name: /^Project/ })).toBeNull();
    expect(screen.getByText("in the project").parentElement!.textContent).toContain("Web shop");
    expect(descriptionOf(dialog())).toBe("The scheduled task is in Web shop SHOP.");
  });

  it("sends only the changed fields", async () => {
    const { user, sent, onClose } = await setup({ schedule: SAVED });
    await typeTime(user, "17:42", 2);
    await press(user, "{Escape}");

    await click(user, button("Save"));

    expect(sent()).toEqual([{ method: "PATCH", path: "/projects/SHOP/schedules/4", body: { times: ["09:00", "17:42"] } }]);
    expect(onClose.mock.calls).toEqual([["Check the log"]]);
  });

  it("closes and sends nothing when nothing changed", async () => {
    const { user, sent, onClose } = await setup({ schedule: SAVED });

    await click(user, button("Save"));

    expect(sent()).toEqual([]);
    expect(onClose.mock.calls).toEqual([[null]]);
    expect(announced()).toEqual([]);
  });
});

describe("the days", () => {
  it.each([
    ["All", "day"],
    ["None", "Select days"],
    ["Weekdays", "weekday"],
    ["Weekend", "weekend"],
  ])("sets all days with %s, says the new value and stays open", async (name, text) => {
    const { user } = await setup({ schedule: SAVED });
    await openDays(user);

    await click(user, button(name));

    expect(daysField().textContent).toBe(text);
    expect(announced()).toEqual([`Days, ${text}`]);
    expect(listIsOpen()).toBe(true);
  });

  it("adds and removes a day with a click, and stays open", async () => {
    const { user } = await setup({ schedule: SAVED });
    await openDays(user);

    await user.click(option("Wednesday"));
    expect(daysField().textContent).toBe("Mon, Wed, Fri");

    await user.click(option("Monday"));
    expect(daysField().textContent).toBe("Wed, Fri");
    expect(selectedOptions()).toEqual(["Wednesday", "Friday"]);
    expect(listIsOpen()).toBe(true);
  });

  it("opens with the focus on a selected day, moves with the arrows, and changes a day with Space and Enter", async () => {
    const { user } = await setup();
    daysField().focus();

    await press(user, "{Enter}");
    expect(focused()).toBe(option("Friday"));

    await press(user, "{Home}{ArrowDown}");
    expect(focused()).toBe(option("Tuesday"));

    await press(user, " ");
    expect(daysField().textContent).toBe("Mon, Wed–Fri");

    await press(user, "{Enter}");
    expect(daysField().textContent).toBe("weekday");
    expect(listIsOpen()).toBe(true);
  });

  it("opens on Monday when no day is selected", async () => {
    const { user } = await setup();
    await openDays(user);
    await user.click(button("None"));
    await press(user, "{Escape}");

    await openDays(user);

    expect(focused()).toBe(option("Monday"));
  });

  it("goes from a day to the buttons with Shift+Tab, back with Tab, and closes from the first button", async () => {
    const { user } = await setup();
    await openDays(user);
    await press(user, "{Home}{ArrowDown}");

    await press(user, "{Shift>}{Tab}{/Shift}");
    expect(focused()).toBe(button("Weekend"));

    await press(user, "{Tab}");
    expect(focused()).toBe(option("Tuesday"));

    await press(user, "{Shift>}{Tab}{Tab}{/Shift}");
    expect(focused()).toBe(button("Weekdays"));
    await press(user, "{Tab}");
    expect(focused()).toBe(button("Weekend"));

    await press(user, "{Shift>}{Tab}{Tab}{Tab}{/Shift}");
    expect(focused()).toBe(button("All"));
    expect(listIsOpen()).toBe(true);

    await press(user, "{Shift>}{Tab}{/Shift}");
    expect(focused()).toBe(daysField());
    expect(listIsOpen()).toBe(false);
  });

  it("closes with Tab on a day, and goes to the time", async () => {
    const { user } = await setup();
    await openDays(user);

    await press(user, "{Tab}");

    expect(listIsOpen()).toBe(false);
    expect(focused()).toBe(timeInput());
  });

  it.each([
    ["a day", "{ArrowUp}"],
    ["a button", "{Shift>}{Tab}{/Shift}"],
  ])("closes with Esc on %s, and goes back to the field", async (_, keys) => {
    const { user, onClose } = await setup();
    await openDays(user);
    await press(user, keys);

    await press(user, "{Escape}");

    expect(listIsOpen()).toBe(false);
    expect(focused()).toBe(daysField());
    expect(onClose).not.toHaveBeenCalled();
  });

  it("shows and says the error when the list closes with no day, until a day is selected", async () => {
    const { user } = await setup();
    await openDays(user);
    await user.click(button("None"));
    expect(screen.queryByText(DAYS_ERROR)).toBeNull();

    await press(user, "{Escape}");

    expect(descriptionOf(daysField())).toBe(DAYS_ERROR);
    expect(daysField().getAttribute("aria-invalid")).toBe("true");
    expect(announced()).toEqual(["Days, Select days", DAYS_ERROR]);

    await openDays(user);
    await user.click(button("None"));
    expect(screen.getByText(DAYS_ERROR)).toBeTruthy();
    expect(daysField().getAttribute("aria-invalid")).toBe("true");

    await user.click(option("Sunday"));

    expect(screen.queryByText(DAYS_ERROR)).toBeNull();
    expect(daysField().hasAttribute("aria-invalid")).toBe(false);
  });
});

describe("the times", () => {
  it("has the 48 half hours, with the current one selected, and takes a click", async () => {
    const { user } = await setup();
    await openTimes(user);

    const times = screen.getAllByRole("option").map(({ textContent }) => textContent);
    expect(times).toHaveLength(48);
    expect([times[0], times[1], times.at(-1)]).toEqual(["00:00", "00:30", "23:30"]);
    expect(selectedOptions()).toEqual(["09:00"]);

    await click(user, option("10:30"));

    expect(timeTexts()).toEqual(["10:30"]);
    expect(listIsOpen()).toBe(false);
    expect(focused()).toBe(timeInput());
  });

  it("opens on typing, does not filter, and shows a valid typed time in its place", async () => {
    const { user } = await setup();

    await user.tripleClick(timeInput());
    await press(user, "17:4");
    expect(listIsOpen()).toBe(true);
    expect(screen.getAllByRole("option")).toHaveLength(48);
    expect(screen.queryByRole("option", { selected: true })).toBeNull();

    await press(user, "2");
    const times = screen.getAllByRole("option").map(({ textContent }) => textContent);
    expect(times.slice(times.indexOf("17:42") - 1, times.indexOf("17:42") + 2)).toEqual(["17:30", "17:42", "18:00"]);
    expect(selectedOptions()).toEqual(["17:42"]);
  });

  it("scrolls to the current time when the list opens and when a valid time is typed", async () => {
    const tops = vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockImplementation(function (this: HTMLElement) {
      return [...this.parentElement?.children ?? []].indexOf(this) * 32;
    });
    const { user } = await setup();

    await openTimes(user);
    expect(screen.getByRole("listbox").scrollTop).toBe(18 * 32);

    await typeTime(user, "10:00");
    expect(screen.getByRole("listbox").scrollTop).toBe(20 * 32);
    tops.mockRestore();
  });

  it("keeps the current time in the middle when the list gets lower", async () => {
    const tops = vi.spyOn(HTMLElement.prototype, "offsetTop", "get").mockReturnValue(576);
    const { user } = await setup();
    await openTimes(user);
    const list = screen.getByRole("listbox");
    vi.spyOn(list, "clientHeight", "get").mockReturnValue(64);

    observers.report(list);

    expect(list.scrollTop).toBe(576 - 32);
    tops.mockRestore();
  });

  it("marks the current time on Arrow down, moves the mark, and takes the marked time on Enter", async () => {
    const { user, sent } = await setup();
    await fill(user);
    timeInput().focus();

    await press(user, "{ArrowDown}");
    expect(markedOption()).toBe("09:00");

    await press(user, "{ArrowDown}");
    expect(markedOption()).toBe("09:30");
    await press(user, "{Enter}");

    expect(timeTexts()).toEqual(["09:30"]);
    expect(listIsOpen()).toBe(false);
    expect(sent()).toEqual([]);

    await press(user, "{Enter}");
    expect(sent()).toHaveLength(1);
  });

  it("closes the list on Enter with no mark, and sends nothing", async () => {
    const { user, sent } = await setup();
    await fill(user);
    await typeTime(user, "17:42");

    await press(user, "{Enter}");

    expect(listIsOpen()).toBe(false);
    expect(timeTexts()).toEqual(["17:42"]);
    expect(sent()).toEqual([]);
  });

  it("goes through the buttons with Tab and back with Shift+Tab, and leaves after the last one", async () => {
    const { user } = await setup({ schedule: SAVED });
    await openTimes(user);

    await press(user, "{Tab}");
    expect(focused()).toBe(button("Add another time"));
    await press(user, "{Shift>}{Tab}{/Shift}");
    expect(focused()).toBe(timeInput());
    expect(listIsOpen()).toBe(true);

    await press(user, "{Tab}{Tab}");
    expect(focused()).toBe(button("Remove this time"));
    await press(user, "{Tab}");

    expect(listIsOpen()).toBe(false);
    expect(focused()).toBe(timeInput(2));
  });

  it("closes with Shift+Tab in the field, and goes to the days", async () => {
    const { user } = await setup();
    await openTimes(user);

    await press(user, "{Shift>}{Tab}{/Shift}");

    expect(listIsOpen()).toBe(false);
    expect(focused()).toBe(daysField());
  });

  it.each([
    ["the field", "2", "17:42"],
    ["a button", "{Tab}", "17:4"],
  ])("closes with Esc on %s, with the focus in the field, and keeps the text", async (_, keys, text) => {
    const { user, onClose } = await setup();
    await typeTime(user, "17:4");
    await press(user, keys);

    await press(user, "{Escape}");

    expect(listIsOpen()).toBe(false);
    expect(focused()).toBe(timeInput());
    expect(timeTexts()).toEqual([text]);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("acts on the dialog with Esc and a closed list", async () => {
    const { user, onClose } = await setup();
    timeInput().focus();

    await press(user, "{Escape}");

    expect(timeTexts()).toEqual(["09:00"]);
    expect(onClose.mock.calls).toEqual([[null]]);
  });

  it("adds an empty time after this one, and gives it the focus", async () => {
    const { user } = await setup({ schedule: SAVED });

    await addTime(user);

    expect(timeTexts()).toEqual(["09:00", "", "18:00"]);
    expect(focused()).toBe(timeInput(2));
    expect(listIsOpen()).toBe(false);
  });

  it.each([
    ["the time before", 2, ["09:00"]],
    ["the first time", 1, ["18:00"]],
  ])("removes a time, and gives the focus to %s", async (_, position, left) => {
    const { user } = await setup({ schedule: SAVED });
    await openTimes(user, position);

    await click(user, button("Remove this time"));

    expect(timeTexts()).toEqual(left);
    expect(focused()).toBe(timeInput());
    expect(listIsOpen()).toBe(false);
  });

  it("has no Remove for the only time", async () => {
    const { user } = await setup();

    await openTimes(user);

    expect(screen.queryByRole("button", { name: "Remove this time" })).toBeNull();
  });

  it("makes 9:00 into 09:00 when the focus leaves, and not on the way to the list", async () => {
    const { user } = await setup();
    await typeTime(user, " 9:00 ");

    await press(user, "{Tab}");
    expect(timeTexts()).toEqual([" 9:00 "]);

    await press(user, "{Tab}");
    expect(timeTexts()).toEqual(["09:00"]);
  });

  it("shows and says the error of a time that is not valid when the focus leaves, until the text changes", async () => {
    const { user } = await setup();
    await typeTime(user, "24:00");
    expect(screen.queryByText(TIME_ERROR)).toBeNull();

    await click(user, nameInput());

    expect(descriptionOf(timeInput())).toBe(TIME_ERROR);
    expect(timeInput().getAttribute("aria-invalid")).toBe("true");
    expect(announced()).toEqual([TIME_ERROR]);

    await user.type(timeInput(), "0");
    expect(screen.queryByText(TIME_ERROR)).toBeNull();
    expect(timeInput().hasAttribute("aria-invalid")).toBe(false);
  });

  it("gives no error for an empty time that loses the focus", async () => {
    const { user } = await setup();
    await user.clear(timeInput());

    await click(user, nameInput());

    expect(screen.queryByText(TIME_ERROR)).toBeNull();
  });

  it.each([
    ["changes", async (user: UserEvent) => {
      await typeTime(user, "10:00");
    }],
    ["is removed", async (user: UserEvent) => {
      await openTimes(user);
      await click(user, button("Remove this time"));
    }],
  ])("gives the error of a repeated time to the later field, until the other time %s", async (_, change) => {
    const { user } = await setup({ schedule: SAVED });
    await typeTime(user, "9:00", 2);

    await click(user, nameInput());

    expect(descriptionOf(timeInput(2))).toBe(REPEATED_ERROR);
    expect(timeInput().hasAttribute("aria-invalid")).toBe(false);
    expect(announced()).toEqual([REPEATED_ERROR]);

    await change(user);
    expect(screen.queryByText(REPEATED_ERROR)).toBeNull();
  });

  it("keeps the error of a repeated time when the same time is selected again", async () => {
    const { user } = await setup({ schedule: SAVED });
    await typeTime(user, "09:00", 2);
    await click(user, nameInput());

    await openTimes(user, 2);
    await click(user, option("09:00"));

    expect(listIsOpen()).toBe(false);
    expect(descriptionOf(timeInput(2))).toBe(REPEATED_ERROR);
  });

  it("says the same error again when it comes to another field, and shows it one time", async () => {
    const { user } = await setup({ schedule: SAVED });
    await typeTime(user, "24:00");
    await click(user, nameInput());

    await typeTime(user, "25:00", 2);
    await click(user, nameInput());

    expect(announced()).toEqual([TIME_ERROR, TIME_ERROR]);
    expect(screen.getAllByText(TIME_ERROR)).toHaveLength(1);
    expect([timeInput(), timeInput(2)].map(descriptionOf)).toEqual([TIME_ERROR, TIME_ERROR]);
  });
});

describe("a create with errors", () => {
  it("shows all errors, focuses the name, says the others and sends nothing", async () => {
    const { user, sent } = await setup();
    await openDays(user);
    await user.click(button("None"));
    await press(user, "{Escape}");
    await user.clear(timeInput());
    await user.type(nameInput(), "  ");
    await user.click(promptInput());
    useNoticeStore.setState({ announced: [] });

    await click(user, button("Create"));

    expect(sent()).toEqual([]);
    expect(focused()).toBe(nameInput());
    expect([nameInput(), promptInput(), daysField(), timeInput()].map(descriptionOf)).toEqual([
      "Enter a name.",
      "Enter a prompt.",
      DAYS_ERROR,
      TIME_ERROR,
    ]);
    const line = screen.getByText(DAYS_ERROR);
    expect(line.nextElementSibling!.textContent).toBe(TIME_ERROR);
    expect(announced()).toEqual([`Enter a prompt. ${DAYS_ERROR} ${TIME_ERROR}`]);
  });

  it("says also the first error when its field has the focus already", async () => {
    const { user } = await setup();
    await user.type(promptInput(), "Read them");
    await user.click(nameInput());

    await press(user, "{Enter}");

    expect(announced()).toEqual(["Enter a name."]);
  });

  it("focuses the first field that has an error", async () => {
    const { user } = await setup({ schedule: SAVED });
    await user.clear(promptInput());
    await openDays(user);
    await user.click(button("None"));
    await press(user, "{Escape}");
    await typeTime(user, "09:00", 2);
    await press(user, "{Escape}");

    await click(user, button("Save"));
    expect(focused()).toBe(promptInput());

    await user.type(promptInput(), "Read it");
    expect(screen.queryByText("Enter a prompt.")).toBeNull();
    await click(user, button("Save"));
    expect(focused()).toBe(daysField());

    await openDays(user);
    await user.click(button("All"));
    await press(user, "{Escape}");
    useNoticeStore.setState({ announced: [] });
    await click(user, button("Save"));
    expect(focused()).toBe(timeInput(2));
    // The focus reads the only error.
    expect(announced()).toEqual([]);
  });

  it("removes the error of the name when it changes", async () => {
    const { user } = await setup();
    await click(user, button("Create"));

    await user.type(nameInput(), "S");

    expect(screen.queryByText("Enter a name.")).toBeNull();
    expect(screen.getByText("Enter a prompt.")).toBeTruthy();
  });
});

describe("a write that fails", () => {
  const NO_ANSWER
    = "No daemon answered. If the daemon saved it, it is in the list. Look there before you create it again.";

  it("shows the words of a refusal, keeps the values, and sends again", async () => {
    const { user, sent, replies, onClose } = await setup({ replies: { [CREATE]: REFUSED } });
    await fill(user);

    await click(user, button("Create"));

    const title = screen.getByText("The scheduled task was not created");
    expect(title.parentElement!.textContent).toContain("no project SHOP");
    expect(descriptionOf(dialog())).toContain("The scheduled task was not created");
    expect(announced()).toHaveLength(2);
    expect(announced()[1]).toMatch(/^The scheduled task was not created\. .*no project SHOP/);
    expect(nameInput().value).toBe("Sort new issues");
    expect(promptInput().value).toBe("Read them");
    expect(onClose).not.toHaveBeenCalled();

    const second = heldBack();
    replies[CREATE] = second.reply;
    await click(user, button("Create"));
    expect(screen.queryByText("The scheduled task was not created")).toBeNull();

    second.answer(successReply(SAVED));
    await settle();
    expect(sent()).toHaveLength(2);
    expect(onClose.mock.calls).toEqual([["Sort new issues"]]);
  });

  it("removes the failure when another project is selected", async () => {
    const { user } = await setup({ replies: { [CREATE]: REFUSED } });
    await fill(user);
    await click(user, button("Create"));

    await user.click(projectButton());
    await click(user, await screen.findByRole("menuitemradio", { name: "DOCS" }));

    expect(screen.queryByText("The scheduled task was not created")).toBeNull();
  });

  it.each<[string, TransportError]>([
    ["no daemon answered", new TransportError(`no daemon at ${ADDRESS}`)],
    ["another program answered", new TransportError(`${ADDRESS} sent no envelope`, 502)],
  ])("shows a line without the address of the daemon, and keeps the values, when %s", async (_, error) => {
    const { user, replies, onClose } = await setup();
    await fill(user);
    const failed = Promise.reject<TransportReply>(error);
    // The request takes the rejection later than Node reports it.
    failed.catch(() => {});
    replies[CREATE] = failed;

    await click(user, button("Create"));

    const block = screen.getByText("The scheduled task was not created").parentElement!;
    expect(block.textContent).toBe(`The scheduled task was not created${NO_ANSWER}`);
    expect(announced()).toEqual(["Creating…", `The scheduled task was not created. ${NO_ANSWER}`]);
    expect(document.body.textContent).not.toContain(ADDRESS);
    expect(nameInput().value).toBe("Sort new issues");
    expect(promptInput().value).toBe("Read them");
    expect(onClose).not.toHaveBeenCalled();
  });

  it("shows a line, and keeps the values, when the request did not start", async () => {
    const { user, sent, showProjects, onClose } = await setup();
    await fill(user);
    // The client refuses a tag that is not one path component before it sends.
    showProjects([SHOP, { tag: ".." }]);
    await user.click(projectButton());
    await click(user, await screen.findByRole("menuitemradio", { name: ".." }));

    await click(user, button("Create"));

    const line = "The request did not start, so nothing changed.";
    const block = screen.getByText("The scheduled task was not created").parentElement!;
    expect(block.textContent).toBe(`The scheduled task was not created${line}`);
    expect(announced()).toEqual(["Creating…", `The scheduled task was not created. ${line}`]);
    expect(nameInput().value).toBe("Sort new issues");
    expect(promptInput().value).toBe("Read them");
    expect(sent()).toEqual([]);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("sends the saved value of a field again after an edit of it had no answer", async () => {
    const { user, sent, replies, onClose } = await setup({ schedule: SAVED, replies: { [EDIT]: { status: 502 } } });
    await typeTime(user, "10:00");
    await press(user, "{Escape}");
    await click(user, button("Save"));
    await typeTime(user, "09:00");
    await press(user, "{Escape}");
    replies[EDIT] = successReply(SAVED);

    await click(user, button("Save"));

    expect(sent().map(({ body }) => body)).toEqual([{ times: ["10:00", "18:00"] }, { times: ["09:00", "18:00"] }]);
    expect(onClose.mock.calls).toEqual([["Check the log"]]);
  });

  it("keeps the fields of an edit with no answer through a later refusal", async () => {
    const { user, sent, replies } = await setup({ schedule: SAVED, replies: { [EDIT]: { status: 502 } } });
    await user.type(nameInput(), "s");
    await click(user, button("Save"));
    await user.type(nameInput(), "{Backspace}");
    await user.type(promptInput(), "s");
    replies[EDIT] = REFUSED;
    await click(user, button("Save"));
    await user.type(promptInput(), "{Backspace}");

    await click(user, button("Save"));

    expect(sent().map(({ body }) => body)).toEqual([
      { name: "Check the logs" },
      { name: "Check the log", prompt: "Read the logs" },
      { name: "Check the log" },
    ]);
  });

  it("sends nothing for the saved values after a refused edit", async () => {
    const { user, sent, onClose } = await setup({ schedule: SAVED, replies: { [EDIT]: REFUSED } });
    await user.type(nameInput(), "s");
    await click(user, button("Save"));
    await user.type(nameInput(), "{Backspace}");

    await click(user, button("Save"));

    expect(sent()).toHaveLength(1);
    expect(onClose.mock.calls).toEqual([[null]]);
  });

  it("has the words of an edit", async () => {
    const { user } = await setup({ schedule: SAVED, replies: { [EDIT]: REFUSED } });
    await user.type(nameInput(), "s");

    await click(user, button("Save"));

    expect(screen.getByText("The changes were not saved")).toBeTruthy();
    expect(announced()[0]).toBe("Saving…");
  });
});

describe("the discard question", () => {
  it.each<[string, (user: UserEvent) => Promise<void>]>([
    ["Cancel", (user) => user.click(button("Cancel"))],
    ["Esc", (user) => user.keyboard("{Escape}")],
    ["a press outside", (user) => user.click(dialog().parentElement!)],
  ])("does not come on %s when nothing changed", async (_, close) => {
    const { user, onClose } = await setup();

    await close(user);
    await settle();

    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(onClose.mock.calls).toEqual([[null]]);
  });

  it.each<[string, (user: UserEvent) => Promise<void>]>([
    ["a name", (user) => user.type(nameInput(), "S")],
    ["an added empty time", (user) => addTime(user)],
    ["another project", async (user) => {
      await user.click(projectButton());
      await user.click(await screen.findByRole("menuitemradio", { name: "DOCS" }));
    }],
  ])("comes after %s, and Discard closes the dialog", async (_, change) => {
    const { user, sent, onClose } = await setup();
    await change(user);
    await settle();

    await click(user, button("Cancel"));

    const question = screen.getByRole("alertdialog", { name: "Discard your changes?" });
    expect(descriptionOf(question)).toBe("What you wrote is lost. There is no undo.");
    expect(onClose).not.toHaveBeenCalled();

    await click(user, within(question).getByRole("button", { name: "Discard" }));
    expect(onClose.mock.calls).toEqual([[null]]);
    expect(sent()).toEqual([]);
  });

  it.each<[string, (user: UserEvent) => Promise<void>, () => HTMLElement]>([
    ["the field that had it", (user) => user.keyboard("{Escape}"), nameInput],
    ["Cancel when no control had it", async (user) => {
      act(() => {
        dialog().focus();
      });
      await user.keyboard("{Escape}");
    }, () => button("Cancel")],
  ])("gives the focus on Keep editing to %s", async (_, close, target) => {
    const { user, onClose } = await setup();
    await user.type(nameInput(), "S");
    await close(user);
    await settle();

    await click(user, screen.getByRole("button", { name: "Keep editing" }));

    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(focused()).toBe(target());
    expect(nameInput().value).toBe("S");
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("while a write runs", () => {
  it("says so, sends no second create, does not close and keeps the project", async () => {
    const { user, sent, onClose } = await setup({ replies: { [CREATE]: heldBack().reply } });
    await fill(user);
    await click(user, button("Create"));
    expect(button("Creating…").hasAttribute("disabled")).toBe(false);

    await click(user, button("Creating…"));
    await click(user, button("Cancel"));
    await press(user, "{Escape}");
    await user.click(projectButton());
    await user.click(await screen.findByRole("menuitemradio", { name: "DOCS" }));
    await waitFor(() => {
      expect(announced()).toHaveLength(4);
    });

    const cannotCancel = "The scheduled task is being created and cannot be cancelled now.";
    expect(announced()).toEqual([
      "Creating…",
      cannotCancel,
      cannotCancel,
      "The scheduled task is being created. Its project cannot change now.",
    ]);
    expect(projectButton().getAttribute("aria-label")).toBe("Project, Web shop SHOP");
    expect(sent()).toHaveLength(1);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("has the words of an edit, and says a held Esc one time", async () => {
    const { user } = await setup({ schedule: SAVED, replies: { [EDIT]: heldBack().reply } });
    await user.type(nameInput(), "s");
    await click(user, button("Save"));
    expect(button("Saving…")).toBeTruthy();

    await press(user, "{Escape>3/}");

    expect(announced()).toEqual(["Saving…", "The changes are being saved and cannot be cancelled now."]);
  });
});

describe("Command Enter", () => {
  it.each<[string, (user: UserEvent) => Promise<void>]>([
    ["the prompt", (user) => user.click(promptInput())],
    ["the open list of days", async (user) => {
      await openDays(user);
      await press(user, "{ArrowDown}");
    }],
    ["the open list of times", async (user) => {
      timeInput().focus();
      await press(user, "{ArrowDown}{ArrowDown}");
      expect(markedOption()).toBe("09:30");
    }],
    ["the open project menu", async (user) => {
      projectButton().focus();
      await press(user, "{Enter}");
      await press(user, "{Home}");
    }],
  ])("creates from %s, and takes no value of the list", async (_, go) => {
    const { user, sent } = await setup();
    await fill(user);
    await go(user);

    await press(user, "{Meta>}{Enter}{/Meta}");

    expect(sent()).toMatchObject([{
      path: "/projects/SHOP/schedules",
      body: { days: ["mon", "tue", "wed", "thu", "fri"], times: ["09:00"] },
    }]);
    expect(listIsOpen()).toBe(false);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it.each<[string, (user: UserEvent) => Promise<void>, () => HTMLElement]>([
    ["a button of the days", async (user) => {
      await openDays(user);
      await press(user, "{Shift>}{Tab}{/Shift}");
      expect(focused()).toBe(button("Weekend"));
    }, daysField],
    ["Add another time", async (user) => {
      await openTimes(user, 2);
      await press(user, "{Tab}");
      expect(focused()).toBe(button("Add another time"));
    }, () => timeInput(2)],
    ["Remove this time", async (user) => {
      await openTimes(user, 2);
      await press(user, "{Tab}{Tab}");
      expect(focused()).toBe(button("Remove this time"));
    }, () => timeInput(2)],
    ["the open project menu", async (user) => {
      projectButton().focus();
      await press(user, "{Enter}");
      expect(screen.getByRole("menu").contains(focused())).toBe(true);
    }, projectButton],
  ])("returns the focus from %s to its field when the write is refused", async (_, go, field) => {
    const { user, sent } = await setup({ replies: { [CREATE]: REFUSED } });
    await fill(user);
    await addTime(user);
    await typeTime(user, "10:00", 2);
    await press(user, "{Escape}");
    await go(user);

    await press(user, "{Meta>}{Enter}{/Meta}");

    expect(sent()).toHaveLength(1);
    expect(screen.getByText("The scheduled task was not created")).toBeTruthy();
    expect(listIsOpen()).toBe(false);
    expect(focused()).toBe(field());
  });
});

it("gives each required field its state without the native attribute", async () => {
  await setup({ schedule: SAVED });

  for (const field of [nameInput(), promptInput(), daysField(), timeInput(), timeInput(2)]) {
    expect(field.getAttribute("aria-required")).toBe("true");
    expect(field.hasAttribute("required")).toBe(false);
  }
});

// In a browser, an error that shows during a press moves the buttons, and the click is lost.
describe("a press outside the fields", () => {
  it.each<[string, () => HTMLElement]>([
    ["Create", () => button("Create")],
    ["Cancel", () => button("Cancel")],
    ["the scrim", () => dialog().parentElement!],
  ])("keeps the focus in the time, and shows no error, until the release on %s", async (_, target) => {
    const { user } = await setup();
    await typeTime(user, "25:00");
    await press(user, "{Escape}");

    await user.pointer({ keys: "[MouseLeft>]", target: target() });
    await settle();

    expect(focused()).toBe(timeInput());
    expect(screen.queryByText(TIME_ERROR)).toBeNull();
  });

  it.each<[string, () => HTMLElement]>([
    ["the project", projectButton],
    ["the days", daysField],
    ["a text of the dialog", () => within(dialog()).getByRole("heading", { hidden: true })],
  ])("moves the focus from the time at once, and shows and says its error after the release on %s", async (_, target) => {
    const { user } = await setup();
    await typeTime(user, "25:00");
    await press(user, "{Escape}");

    await user.pointer({ keys: "[MouseLeft>]", target: target() });
    await settle();

    expect(focused()).not.toBe(timeInput());
    expect(screen.queryByText(TIME_ERROR)).toBeNull();
    expect(announced()).toEqual([]);

    await user.pointer({ keys: "[/MouseLeft]", target: target() });
    await settle();

    expect(descriptionOf(timeInput())).toBe(TIME_ERROR);
    expect(announced()).toEqual([TIME_ERROR]);
  });

  it("says nothing after the release when the dialog closed during the press", async () => {
    const { user, unmount } = await setup();
    await typeTime(user, "25:00");
    await press(user, "{Escape}");
    await user.pointer({ keys: "[MouseLeft>]", target: within(dialog()).getByRole("heading") });

    unmount();
    await user.pointer({ keys: "[/MouseLeft]", target: document.body });
    await settle();

    expect(announced()).toEqual([]);
  });

  it("closes the list of the days at once, and shows the error of no day after the release", async () => {
    const { user } = await setup();
    await openDays(user);
    await user.click(button("None"));

    await user.pointer({ keys: "[MouseLeft>]", target: button("Cancel") });
    await settle();

    expect(daysField().getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText(DAYS_ERROR)).toBeNull();

    await user.pointer({ keys: "[/MouseLeft]", target: button("Cancel") });
    await settle();

    expect(screen.getByRole("alertdialog", { name: "Discard your changes?" })).toBeTruthy();
    expect(descriptionOf(daysField())).toBe(DAYS_ERROR);
    expect(announced()).toEqual(["Days, Select days", DAYS_ERROR]);
  });
});
