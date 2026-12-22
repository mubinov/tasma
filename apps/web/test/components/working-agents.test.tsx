import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ChatSubagent } from "@tasma/protocol";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatOptionMenu, PickerLine } from "../../src/components/chat-option-menu";
import { WorkingAgents } from "../../src/components/working-agents";
import { chatPicker } from "../../src/lib/chat-messages";
import { pickerFocusLost } from "../../src/lib/picker-line";
import { stubFocusOptions, stubHitTest } from "../helpers";

const NOW = Date.parse("2026-09-01T10:05:00.000Z");

function agent(id: string, name: string, secondsAgo: number, role?: string): ChatSubagent {
  const startedAt = new Date(NOW - secondsAgo * 1000).toISOString();
  return { id, name, startedAt, ...(role === undefined ? {} : { role }) };
}

const PARSER = agent("child-1", "Read the parser", 72, "Explore");

const PRINTER = agent("child-2", "Read the printer", 5);

const onLineLost = vi.fn();

const MODEL_MENU = {
  picker: chatPicker("model"),
  option: { id: "model", name: "Model", current: "a", values: [{ value: "a", name: "Model A" }] },
  hidden: [],
  onPick: () => {},
  onFocusLost: () => {},
};

type ComposerProps = { working: readonly ChatSubagent[]; picker?: boolean; before?: ReactNode };

/** The message field, and the picker line with `before`, the mode picker when `picker` is set, and the button. */
function Composer({ working, picker = false, before }: ComposerProps): ReactNode {
  const lost = pickerFocusLost(onLineLost);

  return (
    <form>
      <textarea aria-label="Message input" />
      <PickerLine>
        {before}
        {picker && (
          <ChatOptionMenu
            picker={chatPicker("mode")}
            option={{ id: "mode", name: "Mode", current: "auto", values: [{ value: "auto", name: "Auto" }] }}
            hidden={[]}
            onPick={() => {}}
            onFocusLost={lost}
          />
        )}
        {working.length > 0 && <WorkingAgents subagents={working} onFocusLost={lost} />}
      </PickerLine>
    </form>
  );
}

function trigger(): HTMLElement {
  return screen.getByRole("button", { name: /working$/u });
}

async function openPopup(user = userEvent.setup()): Promise<HTMLElement> {
  await user.click(trigger());
  const popup = await screen.findByRole("dialog", { name: "Working agents" });
  await waitFor(() => {
    expect(document.activeElement).toBe(popup);
  });
  return popup;
}

beforeEach(() => {
  // The animation frames of jsdom, which move the focus into a popup, run on real timers.
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  stubFocusOptions();
  stubHitTest(() => null);
  onLineLost.mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the button", () => {
  it.each([
    [[PARSER], "1 agent"],
    [[PARSER, PRINTER], "2 agents"],
  ])("shows the count, with a name that says that the agents work", (working, text) => {
    render(<Composer working={working} />);

    expect(trigger().textContent).toBe(text);
    expect(screen.getByRole("button", { name: `${text} working` })).toBe(trigger());
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
    expect(trigger().querySelector(".bg-running")?.getAttribute("aria-hidden")).toBe("true");
    expect(trigger().querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");
  });

  it("does not submit the message", async () => {
    const user = userEvent.setup();
    const submitted = vi.fn((event: Event) => {
      event.preventDefault();
    });
    render(<Composer working={[PARSER]} />);
    document.querySelector("form")!.addEventListener("submit", submitted);

    await openPopup(user);

    expect(submitted).not.toHaveBeenCalled();
  });
});

describe("the popup", () => {
  it("lists each agent with its name, its role and its time", async () => {
    render(<Composer working={[PARSER, PRINTER]} />);

    const popup = await openPopup();

    const rows = within(within(popup).getByRole("list", { name: "Working agents" })).getAllByRole("listitem");
    expect(rows.map((row) => [...row.querySelectorAll("span:not([aria-hidden]):not(:has(span))")].map((one) => one.textContent)))
      .toEqual([["Read the parser", "Explore", "1m"], ["Read the printer", "5s"]]);
  });

  it("moves the time while it is open", async () => {
    render(<Composer working={[PRINTER]} />);
    const popup = await openPopup();

    vi.setSystemTime(NOW + 3000);

    expect(await within(popup).findByText("8s", {}, { timeout: 2000 })).toBeTruthy();
  });

  it("runs no clock while it is closed", async () => {
    const user = userEvent.setup();
    const starts = vi.spyOn(globalThis, "setInterval");
    const stops = vi.spyOn(globalThis, "clearInterval");
    const clocks = () => starts.mock.results.filter((_result, index) => starts.mock.calls[index]![1] === 1000);
    render(<Composer working={[PRINTER]} />);
    expect(clocks()).toEqual([]);

    await openPopup(user);
    expect(clocks()).toHaveLength(1);
    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(stops).toHaveBeenCalledWith(clocks()[0]!.value);
    });
  });

  it("shows no negative time for an agent that started after the last tick of the clock", async () => {
    const { rerender } = render(<Composer working={[PRINTER]} />);
    const popup = await openPopup();

    rerender(<Composer working={[PRINTER, agent("child-3", "Read the lexer", -0.9)]} />);

    expect(within(popup).getByText("0s")).toBeTruthy();
  });

  it.each(["{Enter}", " "])("opens with the key %j and closes with Escape, which gives the button the focus back", async (key) => {
    const user = userEvent.setup();
    render(<Composer working={[PARSER]} />);
    act(() => {
      trigger().focus();
    });

    await user.keyboard(key);
    const popup = await screen.findByRole("dialog");
    await waitFor(() => {
      expect(document.activeElement).toBe(popup);
    });
    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    expect(document.activeElement).toBe(trigger());
  });

  it("closes at a press outside", async () => {
    const user = userEvent.setup();
    render(<Composer working={[PARSER]} />);
    await openPopup(user);

    await user.click(document.body);

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
  });

  it("leaves the focus in the message field at a press on it", async () => {
    const user = userEvent.setup();
    render(<Composer working={[PARSER]} />);
    await openPopup(user);

    await user.click(screen.getByRole("textbox"));

    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await act(async () => {});
    expect(document.activeElement).toBe(screen.getByRole("textbox"));
  });

  it("gives the scroll box to the keyboard", async () => {
    const user = userEvent.setup();
    render(<Composer working={[PARSER]} />);
    const popup = await openPopup(user);

    await user.tab();

    expect(document.activeElement).toBe(within(popup).getByRole("list"));
  });
});

describe("the focus when the last agent ends", () => {
  it.each([
    ["the last picker", true, () => screen.getByRole("button", { name: "Auto mode" })],
    ["the message field with no picker", false, () => screen.getByRole("textbox")],
  ])("goes from the button to %s", async (_case, picker, target) => {
    const { rerender } = render(<Composer picker={picker} working={[PARSER]} />);
    act(() => {
      trigger().focus();
    });

    rerender(<Composer picker={picker} working={[]} />);

    await waitFor(() => {
      expect(document.activeElement).toBe(target());
    });
    expect(onLineLost).not.toHaveBeenCalled();
  });

  it("goes from the popup to the last picker, and the popup goes away", async () => {
    const { rerender } = render(<Composer picker working={[PARSER]} />);
    await openPopup();

    rerender(<Composer picker working={[]} />);

    await waitFor(() => {
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Auto mode" }));
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("goes from the popup to the last picker, and not to the button of a menu that was open before", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Composer picker working={[PARSER]} before={<ChatOptionMenu {...MODEL_MENU} />} />);
    await user.click(screen.getByRole("button", { name: /^Model: / }));
    await screen.findByRole("menu");
    await user.keyboard("{Escape}");
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    await openPopup(user);

    rerender(<Composer picker working={[]} before={<ChatOptionMenu {...MODEL_MENU} />} />);
    await waitFor(() => {
      expect(screen.queryByRole("dialog")).toBeNull();
    });
    await act(async () => {});

    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Auto mode" }));
  });

  it("stays in the message field", async () => {
    const { rerender } = render(<Composer picker working={[PARSER]} />);
    screen.getByRole("textbox").focus();

    rerender(<Composer picker working={[]} />);
    await act(async () => {});

    expect(document.activeElement).toBe(screen.getByRole("textbox"));
  });
});
