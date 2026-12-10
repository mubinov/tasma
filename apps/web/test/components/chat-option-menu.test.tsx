import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ChatOptionMenu } from "../../src/components/chat-option-menu";
import type { ChatOption } from "../../src/lib/chat-fold";
import { AGENT_PICKER, chatPicker } from "../../src/lib/chat-messages";

const MODE: ChatOption = {
  id: "mode",
  name: "Session permission mode",
  category: "mode",
  current: "acceptEdits",
  values: [
    { value: "default", name: "Manual", description: "Always ask before making changes" },
    { value: "acceptEdits", name: "Accept edits", description: "Automatically accept all file edits" },
    { value: "plan", name: "Plan", description: "Create a plan before making changes" },
    { value: "auto", name: "Auto" },
  ],
};

const MODEL: ChatOption = {
  id: "model",
  name: "Model",
  category: "model",
  current: "model-b",
  values: [{ value: "model-a", name: "Model A" }, { value: "model-b", name: "Model B" }],
};

const EFFORT: ChatOption = {
  id: "reasoning_effort",
  name: "Reasoning effort",
  category: "thought_level",
  current: "high",
  values: [{ value: "low", name: "Low" }, { value: "high", name: "High" }],
};

// Above the 600 ms open delay of a hover.
const PAST_HOVER_DELAY = { timeout: 1500 };

type MenuProps = Partial<ComponentProps<typeof ChatOptionMenu>> & { present?: boolean };

function Menu({ present = true, ...props }: MenuProps): ReactNode {
  return present && (
    <ChatOptionMenu
      picker={chatPicker("mode")}
      option={MODE}
      hidden={["plan"]}
      onPick={() => {}}
      onFocusLost={() => {}}
      {...props}
    />
  );
}

function renderMenu(props: MenuProps = {}) {
  const result = render(<Menu {...props} />);

  return { ...result, rerender: (next: MenuProps) => result.rerender(<Menu {...props} {...next} />) };
}

function trigger(): HTMLElement {
  return screen.getByRole("button");
}

function caret(): SVGElement {
  return trigger().querySelector("svg")!;
}

async function openMenu() {
  const user = userEvent.setup();
  await user.click(trigger());

  return { user, menu: await screen.findByRole("menu") };
}

async function openFromKeyboard() {
  const user = userEvent.setup();
  act(() => {
    trigger().focus();
  });
  await user.keyboard("{Enter}");
  const menu = await screen.findByRole("menu");
  await waitFor(() => {
    expect(menu.contains(document.activeElement)).toBe(true);
  });

  return { user, menu };
}

function items(menu: HTMLElement): HTMLElement[] {
  return within(menu).getAllByRole("menuitemradio");
}

/** The tooltips with this text: the elements with it outside a menu and outside the trigger. */
function tooltips(text: string): HTMLElement[] {
  return screen.queryAllByText(text).filter((element) => element.closest('[role="menu"], button') === null);
}

afterEach(() => {
  cleanup();
});

describe("the trigger", () => {
  it("has no visible label, and shows the value, then the word of the picker", () => {
    const { container } = renderMenu();

    expect(container.textContent).toBe("Accept edits mode");
    expect(trigger().textContent).toBe("Accept edits mode");
    expect(trigger().hasAttribute("aria-labelledby")).toBe(false);
  });

  it("is named by its text alone for the mode and the effort", () => {
    renderMenu();
    expect(screen.getByRole("button", { name: "Accept edits mode" })).toBe(trigger());
    cleanup();

    renderMenu({ picker: chatPicker("thought_level"), option: EFFORT, hidden: [] });
    expect(screen.getByRole("button", { name: "High effort" })).toBe(trigger());
  });

  it("shows the value alone and is named by the name of the picker and the value for the model and the agent", () => {
    renderMenu({ picker: chatPicker("model"), option: MODEL, hidden: [] });
    expect(trigger().textContent).toBe("Model B");
    expect(screen.getByRole("button", { name: "Model: Model B" })).toBe(trigger());
    cleanup();

    const agents: ChatOption = { id: "agent", name: "Agent", current: "codex", values: [{ value: "codex", name: "Codex" }] };
    renderMenu({ picker: AGENT_PICKER, option: agents, hidden: [] });
    expect(screen.getByRole("button", { name: "Agent: Codex" })).toBe(trigger());
  });

  it("adds no second word to a value that ends with it", () => {
    renderMenu({ option: { ...MODE, current: "review", values: [{ value: "review", name: "Auto review mode" }] } });

    expect(screen.getByRole("button", { name: "Auto review mode" })).toBe(trigger());
  });

  it("shows a pending value with an ellipsis after the word, and is not disabled", () => {
    renderMenu({ pending: "auto" });

    expect(screen.getByRole("button", { name: "Auto mode…" })).toBe(trigger());
    expect(trigger().hasAttribute("disabled")).toBe(false);
    expect(trigger().hasAttribute("aria-disabled")).toBe(false);
    expect(trigger().hasAttribute("aria-busy")).toBe(false);
  });

  it("shows a pending model with the name of the picker in its name", () => {
    renderMenu({ picker: chatPicker("model"), option: MODEL, hidden: [], pending: "model-a" });

    expect(screen.getByRole("button", { name: "Model: Model A…" })).toBe(trigger());
  });

  it("shows the name of a hidden current value", () => {
    renderMenu({ option: { ...MODE, current: "plan" } });

    expect(screen.getByRole("button", { name: "Plan mode" })).toBe(trigger());
  });

  it("shows the id of a value that the option does not offer", () => {
    renderMenu({ option: { ...MODE, current: "dontAsk" } });

    expect(screen.getByRole("button", { name: "dontAsk mode" })).toBe(trigger());
  });

  it("shows a model id that the list does not offer, in a name that can break anywhere", () => {
    renderMenu({ picker: chatPicker("model"), option: { ...MODEL, current: "model-a-2026-01-01" }, hidden: [] });

    expect(screen.getByRole("button", { name: "Model: model-a-2026-01-01" })).toBe(trigger());
    expect(screen.getByText("model-a-2026-01-01").className).toContain("wrap-anywhere");
  });

  it("is a text button of medium weight with a hover surface and no border", () => {
    renderMenu();

    expect(trigger().className).toContain("font-medium");
    expect(trigger().className).toContain("min-h-7");
    expect(trigger().className).toContain("not-aria-disabled:hover:bg-surface-2");
    expect(trigger().className).not.toMatch(/\bborder\b/);
  });
});

describe("the tooltip", () => {
  it("shows the name of the picker on pointer hover", async () => {
    const user = userEvent.setup();
    renderMenu();

    await user.hover(trigger());

    await waitFor(() => {
      expect(tooltips("Mode")).toHaveLength(1);
    }, PAST_HOVER_DELAY);
  });

  it("shows the name of the picker on keyboard focus", async () => {
    const user = userEvent.setup();
    renderMenu({ picker: chatPicker("thought_level"), option: EFFORT, hidden: [] });

    await user.tab();

    expect(document.activeElement).toBe(trigger());
    await waitFor(() => {
      expect(tooltips("Effort")).toHaveLength(1);
    });
  });

  it("does not show while the menu of its trigger is open", async () => {
    renderMenu();
    const shown = trigger();
    const { user, menu } = await openMenu();
    await user.hover(shown);

    await new Promise((resolve) => setTimeout(resolve, 1000));
    expect(menu.isConnected).toBe(true);
    expect(tooltips("Mode")).toEqual([]);
  });
});

describe("a menu that waits", () => {
  it("marks the trigger aria-disabled and does not open at a click or at Enter", async () => {
    renderMenu({ waiting: true });
    const user = userEvent.setup();

    expect(trigger().getAttribute("aria-disabled")).toBe("true");
    expect(trigger().hasAttribute("disabled")).toBe(false);
    await user.click(trigger());
    trigger().focus();
    await user.keyboard("{Enter}");

    expect(screen.queryByRole("menu")).toBeNull();
    expect(trigger().getAttribute("aria-expanded")).not.toBe("true");
  });

  it("opens again once the wait ends", async () => {
    const { rerender } = renderMenu({ waiting: true });
    rerender({ waiting: false });

    expect(trigger().hasAttribute("aria-disabled")).toBe(false);
    await openMenu();
  });

  it("has no aria-disabled without the prop", () => {
    renderMenu();

    expect(trigger().hasAttribute("aria-disabled")).toBe(false);
  });
});

describe("a list that loads", () => {
  function renderLoading() {
    return renderMenu({ picker: chatPicker("thought_level"), option: null, hidden: [] });
  }

  it("shows a spinner and the name of the picker in the dim colour, with no caret", () => {
    renderLoading();

    expect(trigger().textContent).toBe("Effort");
    expect(trigger().querySelectorAll("svg")).toHaveLength(1);
    expect(trigger().querySelector("svg")!.getAttribute("class")).toContain("motion-reduce:animate-none");
    expect(trigger().className).toContain("text-dim");
    expect(trigger().className).toContain("font-normal");
  });

  it("is aria-disabled, is named Effort, loading, and does not open at a click or at Enter", async () => {
    renderLoading();
    const user = userEvent.setup();

    expect(screen.getByRole("button", { name: "Effort, loading" })).toBe(trigger());
    expect(trigger().getAttribute("aria-disabled")).toBe("true");
    await user.click(trigger());
    act(() => {
      trigger().focus();
    });
    await user.keyboard("{Enter}");

    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("has no tooltip on keyboard focus", async () => {
    const user = userEvent.setup();
    renderLoading();

    await user.tab();

    expect(document.activeElement).toBe(trigger());
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(tooltips("Effort")).toEqual([]);
  });

  it("keeps the trigger element and its focus when the list comes", () => {
    const { rerender } = renderLoading();
    const loading = trigger();
    act(() => {
      loading.focus();
    });

    rerender({ option: EFFORT });

    expect(trigger()).toBe(loading);
    expect(document.activeElement).toBe(loading);
    expect(screen.getByRole("button", { name: "High effort" })).toBe(loading);
  });
});

describe("the menu", () => {
  it("is named by the title row, which shows the name of the picker and is hidden from a screen reader", async () => {
    renderMenu();
    const { menu } = await openMenu();

    expect(screen.getByRole("menu", { name: "Mode" })).toBe(menu);
    const title = document.getElementById(menu.getAttribute("aria-labelledby")!)!;
    expect(title.textContent).toBe("Mode");
    expect(title.closest('[aria-hidden="true"]')).not.toBeNull();
    expect(menu.firstElementChild?.getAttribute("aria-hidden")).toBe("true");
  });

  it("names the effort menu by the name of the picker, not by the name that the agent sends", async () => {
    renderMenu({ picker: chatPicker("thought_level"), option: EFFORT, hidden: [] });

    await openMenu();

    expect(screen.getByRole("menu", { name: "Effort" })).toBeTruthy();
  });

  it("lists the names and the descriptions without the hidden values, and no title among the items", async () => {
    renderMenu();
    const { menu } = await openMenu();

    expect(items(menu).map((item) => item.textContent)).toEqual([
      "ManualAlways ask before making changes",
      "Accept editsAutomatically accept all file edits",
      "Auto",
    ]);
  });

  it("names each item by its name alone, with the description as its description", async () => {
    renderMenu();
    const { menu } = await openMenu();

    const manual = within(menu).getByRole("menuitemradio", { name: "Manual" });
    expect(manual.getAttribute("aria-describedby")).not.toBeNull();
    expect(document.getElementById(manual.getAttribute("aria-describedby")!)?.textContent)
      .toBe("Always ask before making changes");
    expect(within(menu).getByRole("menuitemradio", { name: "Auto" }).hasAttribute("aria-describedby")).toBe(false);
  });

  it("has the available height and scrolls", async () => {
    renderMenu();
    const { menu } = await openMenu();

    expect(menu.className).toContain("max-h-(--available-height)");
    expect(menu.className).toContain("overflow-y-auto");
  });

  it("checks the current value", async () => {
    renderMenu();
    const { menu } = await openMenu();

    expect(items(menu).map((item) => item.getAttribute("aria-checked"))).toEqual(["false", "true", "false"]);
  });

  it("checks the pending value", async () => {
    renderMenu({ pending: "auto" });
    const { menu } = await openMenu();

    expect(items(menu).map((item) => item.getAttribute("aria-checked"))).toEqual(["false", "false", "true"]);
  });

  it("checks no item when the current value is hidden", async () => {
    renderMenu({ option: { ...MODE, current: "plan" } });
    const { menu } = await openMenu();

    expect(items(menu).map((item) => item.getAttribute("aria-checked"))).toEqual(["false", "false", "false"]);
  });

  it("marks the trigger open while the menu is open", async () => {
    renderMenu();
    await openMenu();

    expect(trigger().getAttribute("aria-expanded")).toBe("true");
    expect(trigger().className).toContain("aria-expanded:bg-surface-2");
    expect(caret().getAttribute("class")).toContain("group-aria-expanded/picker:rotate-180");
  });
});

describe("the open look", () => {
  /** The variants of the classes of `element` that end in `utility`. */
  function variants(element: Element, utility: string): string[] {
    return element.getAttribute("class")!.split(" ")
      .filter((name) => name.endsWith(`:${utility}`))
      .map((name) => name.slice(0, -utility.length - 1));
  }

  it("keys the surface and the turned caret on the open menu alone", () => {
    renderMenu();

    expect(variants(trigger(), "bg-surface-2")).toEqual(["not-aria-disabled:hover", "aria-expanded"]);
    expect(variants(caret(), "rotate-180")).toEqual(["group-aria-expanded/picker"]);
    expect(variants(caret(), "text-text")).toEqual(["group-aria-expanded/picker"]);
  });

  it("does not show while the tooltip shows on keyboard focus", async () => {
    const user = userEvent.setup();
    renderMenu();

    await user.tab();

    await waitFor(() => {
      expect(tooltips("Mode")).toHaveLength(1);
    });
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
  });

  it("does not show while the tooltip shows on hover of an aria-disabled trigger", async () => {
    const user = userEvent.setup();
    renderMenu({ waiting: true });

    await user.hover(trigger());

    await waitFor(() => {
      expect(tooltips("Mode")).toHaveLength(1);
    }, PAST_HOVER_DELAY);
    expect(trigger().getAttribute("aria-disabled")).toBe("true");
    expect(trigger().getAttribute("aria-expanded")).toBe("false");
  });
});

describe("an open menu whose list changes", () => {
  it("closes, and gives the focus to its trigger", async () => {
    const { rerender } = renderMenu();
    await openFromKeyboard();

    rerender({ option: { ...MODE, values: MODE.values.slice(1) } });

    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger());
    });
  });

  it("closes when a value comes in another place", async () => {
    const { rerender } = renderMenu();
    await openMenu();

    rerender({ option: { ...MODE, values: [MODE.values[1]!, MODE.values[0]!, ...MODE.values.slice(2)] } });

    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
  });

  it("stays open when the agent sends the same list again in new arrays", async () => {
    const { rerender } = renderMenu();
    const { menu } = await openFromKeyboard();

    rerender({ option: { ...MODE, values: MODE.values.map((value) => ({ ...value })) } });

    expect(menu.isConnected).toBe(true);
    expect(menu.contains(document.activeElement)).toBe(true);
  });

  it("stays open and moves the check when only the current value, a name or a description changes", async () => {
    const { rerender } = renderMenu();
    const { menu } = await openFromKeyboard();

    rerender({
      option: {
        ...MODE,
        current: "auto",
        values: MODE.values.map((value) => (value.value === "default" ? { ...value, name: "Ask", description: "Ask first" } : value)),
      },
    });

    expect(menu.isConnected).toBe(true);
    expect(items(menu).map((item) => item.textContent)).toEqual([
      "AskAsk first",
      "Accept editsAutomatically accept all file edits",
      "Auto",
    ]);
    expect(items(menu).map((item) => item.getAttribute("aria-checked"))).toEqual(["false", "false", "true"]);
  });

  it("stays open when a hidden value leaves the list", async () => {
    const { rerender } = renderMenu();
    const { menu } = await openMenu();

    rerender({ option: { ...MODE, values: MODE.values.filter(({ value }) => value !== "plan") } });

    expect(menu.isConnected).toBe(true);
  });
});

describe("picking a value", () => {
  it("calls back once with another value, and closes the menu", async () => {
    const onPick = vi.fn();
    renderMenu({ onPick });
    const { user, menu } = await openMenu();

    await user.click(within(menu).getByRole("menuitemradio", { name: "Auto" }));

    expect(onPick.mock.calls).toEqual([["auto"]]);
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
  });

  it("closes the menu and calls nothing for the checked value", async () => {
    const onPick = vi.fn();
    renderMenu({ onPick });
    const { user, menu } = await openMenu();

    await user.click(within(menu).getByRole("menuitemradio", { name: "Accept edits" }));

    expect(onPick).not.toHaveBeenCalled();
    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
  });

  it("opens, moves and picks from the keyboard, and gives focus back to the trigger", async () => {
    const onPick = vi.fn();
    renderMenu({ onPick });
    const { user, menu } = await openFromKeyboard();

    while (document.activeElement?.getAttribute("aria-labelledby") !== within(menu).getByText("Manual").id) {
      await user.keyboard("{ArrowDown}");
    }
    await user.keyboard("{Enter}");

    expect(onPick.mock.calls).toEqual([["default"]]);
    await waitFor(() => {
      expect(document.activeElement).toBe(trigger());
    });
  });

  it("closes with Escape and gives focus back to the trigger", async () => {
    const onPick = vi.fn();
    renderMenu({ onPick });
    const { user } = await openFromKeyboard();

    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(screen.queryByRole("menu")).toBeNull();
    });
    expect(document.activeElement).toBe(trigger());
    expect(onPick).not.toHaveBeenCalled();
  });

  it("moves to an item by the first letters of its name", async () => {
    renderMenu();
    const { user, menu } = await openFromKeyboard();

    await user.keyboard("au");

    await waitFor(() => {
      expect(document.activeElement).toBe(within(menu).getByRole("menuitemradio", { name: "Auto" }));
    });
  });
});

describe("leaving the page", () => {
  it("reports the loss with the trigger when the trigger holds focus", () => {
    const onFocusLost = vi.fn();
    const { rerender } = renderMenu({ onFocusLost });
    const shown = trigger();

    act(() => {
      shown.focus();
    });
    rerender({ present: false });

    expect(onFocusLost.mock.calls).toEqual([[shown]]);
  });

  it("reports the loss while its open menu holds focus", async () => {
    const onFocusLost = vi.fn();
    const { rerender } = renderMenu({ onFocusLost });
    await openFromKeyboard();

    rerender({ present: false });

    expect(onFocusLost).toHaveBeenCalledOnce();
  });
});
