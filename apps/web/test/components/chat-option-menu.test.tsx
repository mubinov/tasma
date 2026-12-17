import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ComponentProps, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChatOptionMenu, PickerLine } from "../../src/components/chat-option-menu";
import type { ChatOption } from "../../src/lib/chat-fold";
import { AGENT_PICKER, chatPicker, type PickerCategory } from "../../src/lib/chat-messages";
import { pickerFocusLost } from "../../src/lib/picker-line";
import { pickerShortcutKeyDown } from "../../src/lib/picker-shortcut";
import { holdClosingPopup, stubFocusOptions, stubHitTest } from "../helpers";
import { focusedInMenu, focusOn, menuClosed, pressPickerKey } from "../picker-keys";
import { frame } from "../setup/notice-store";
import { spoken } from "../update-fixtures";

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

describe("the keys of the shortcut", () => {
  it.each([
    ["mode", MODE, "Meta+Shift+M"],
    ["model", MODEL, "Meta+Shift+I"],
    ["thought_level", EFFORT, "Meta+Shift+E"],
  ] as const)("are on the %s trigger in aria-keyshortcuts", (category, option, keys) => {
    renderMenu({ picker: chatPicker(category), option, hidden: [] });

    expect(trigger().getAttribute("aria-keyshortcuts")).toBe(keys);
  });

  it("are not on the agent trigger", () => {
    renderMenu({ picker: AGENT_PICKER, option: { id: "agent", name: "Agent", current: "codex", values: [{ value: "codex", name: "Codex" }] }, hidden: [] });

    expect(trigger().hasAttribute("aria-keyshortcuts")).toBe(false);
  });

  it("show as key caps at the right of the title row, outside the name of the menu", async () => {
    renderMenu({ picker: chatPicker("model"), option: MODEL, hidden: [] });
    const { menu } = await openMenu();

    expect(screen.getByRole("menu", { name: "Model" })).toBe(menu);
    const title = document.getElementById(menu.getAttribute("aria-labelledby")!)!;
    expect(title.textContent).toBe("Model");
    const caps = title.parentElement!.querySelectorAll("kbd");
    expect([...caps].map((cap) => cap.textContent)).toEqual(["⇧", "⌘", "I"]);
    expect(caps[0]!.parentElement!.getAttribute("aria-hidden")).toBe("true");
    expect(caps[0]!.parentElement!.className).toContain("ms-auto");
    expect(title.contains(caps[0]!)).toBe(false);
  });

  it("do not show in the title row of the agent menu", async () => {
    renderMenu({ picker: AGENT_PICKER, option: { id: "agent", name: "Agent", current: "codex", values: [{ value: "codex", name: "Codex" }] }, hidden: [] });
    const { menu } = await openMenu();

    expect(menu.querySelector("kbd")).toBeNull();
  });

  it("show after the name of the picker in the tooltip, hidden from a screen reader", async () => {
    const user = userEvent.setup();
    renderMenu({ picker: chatPicker("thought_level"), option: EFFORT, hidden: [] });

    await user.tab();

    await waitFor(() => {
      expect(tooltips("Effort")).toHaveLength(1);
    });
    const tip = tooltips("Effort")[0]!.parentElement!;
    expect([...tip.querySelectorAll("kbd")].map((cap) => cap.textContent)).toEqual(["⇧", "⌘", "E"]);
    expect(tip.querySelector("kbd")!.parentElement!.getAttribute("aria-hidden")).toBe("true");
  });

  it("do not show in the tooltip of the agent trigger", async () => {
    const user = userEvent.setup();
    renderMenu({ picker: AGENT_PICKER, option: { id: "agent", name: "Agent", current: "codex", values: [{ value: "codex", name: "Codex" }] }, hidden: [] });

    await user.tab();

    await waitFor(() => {
      expect(tooltips("Agent")).toHaveLength(1);
    });
    expect(tooltips("Agent")[0]!.querySelector("kbd")).toBeNull();
    expect(tooltips("Agent")[0]!.textContent).toBe("Agent");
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

  it("calls back once with the checked value when a pick of the shown value counts", async () => {
    const onPick = vi.fn();
    renderMenu({ onPick, pickShown: true });
    const { user, menu } = await openMenu();

    await user.click(within(menu).getByRole("menuitemradio", { name: "Accept edits" }));

    expect(onPick.mock.calls).toEqual([["acceptEdits"]]);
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

describe("the shortcuts of a chat view", () => {
  const OPTIONS = { mode: MODE, model: MODEL, thought_level: EFFORT } as const;

  type ViewPicker = {
    category: PickerCategory;
    option?: ChatOption | null;
    hidden?: readonly string[];
    waiting?: boolean;
  };

  type ViewProps = {
    pickers?: readonly ViewPicker[];
    /** The categories that a pick of `model-a` removes from the line. */
    removes?: readonly PickerCategory[];
    /** Without the picker line, as when the composer does not show. */
    noLine?: boolean;
    dialog?: boolean;
    onPick?: (category: PickerCategory, value: string) => void;
  };

  const ALL: readonly ViewPicker[] = [{ category: "mode" }, { category: "model" }, { category: "thought_level" }];

  beforeEach(() => {
    stubHitTest(() => null);
  });

  /** A chat view: a message of the history, then the composer form with the message field and the picker line. */
  function View({ pickers = ALL, removes = [], noLine = false, dialog = false, onPick = () => {} }: ViewProps) {
    const [removed, setRemoved] = useState<readonly PickerCategory[]>([]);
    const lineLost = pickerFocusLost(() => {});
    const shown = pickers.filter(({ category }) => !removed.includes(category));

    return (
      <div onKeyDown={pickerShortcutKeyDown}>
        <button type="button">Copy message</button>
        {dialog && (
          <div role="dialog" aria-label="Preview">
            <button type="button">Close preview</button>
          </div>
        )}
        <form>
          <textarea aria-label="Message input" defaultValue="Ship the release" />
          {!noLine && (
            <PickerLine>
              {shown.map(({ category, option, hidden = [], waiting }) => (
                <ChatOptionMenu
                  key={category}
                  picker={chatPicker(category)}
                  option={option === undefined ? OPTIONS[category] : option}
                  hidden={hidden}
                  waiting={waiting}
                  onPick={(value) => {
                    onPick(category, value);
                    if (category === "model" && value === "model-a") {
                      setRemoved(removes);
                    }
                  }}
                  onFocusLost={lineLost}
                />
              ))}
            </PickerLine>
          )}
        </form>
      </div>
    );
  }

  function field(): HTMLTextAreaElement {
    return screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message input" });
  }

  function triggerOf(category: PickerCategory): HTMLElement {
    return screen.getByRole("button", { name: { mode: / mode$/, model: /^Model: /, thought_level: / effort$|^Effort, loading$/ }[category] });
  }

  function fromField(): HTMLTextAreaElement {
    const shown = field();
    focusOn(shown);
    act(() => {
      shown.setSelectionRange(5, 8);
    });
    return shown;
  }

  describe("from the message field", () => {
    it.each([
      ["M", "Mode", "Accept edits"],
      ["I", "Model", "Model B"],
      ["E", "Effort", "High"],
    ])("open with %s the menu %s, with the focus on the checked item, and take the press", async (letter, name, item) => {
      render(<View />);
      fromField();

      expect(pressPickerKey(letter)).toBe(false);

      await focusedInMenu(name, item);
    });

    it("focus the first item when the menu does not offer the current value", async () => {
      render(<View pickers={[{ category: "mode", option: { ...MODE, current: "plan" }, hidden: ["plan"] }]} />);
      fromField();

      pressPickerKey("M");

      await focusedInMenu("Mode", "Manual");
    });

    it("focus the menu when it has no item", async () => {
      render(<View pickers={[{ category: "mode", hidden: MODE.values.map(({ value }) => value) }]} />);
      fromField();

      pressPickerKey("M");

      const menu = await screen.findByRole("menu", { name: "Mode" });
      await waitFor(() => {
        expect(document.activeElement).toBe(menu);
      });
    });

    it("close at a fresh press of the same key, and give the focus back to the field with its caret", async () => {
      render(<View />);
      const shown = fromField();
      pressPickerKey("I");
      await focusedInMenu("Model", "Model B");

      expect(pressPickerKey("I")).toBe(false);

      await menuClosed();
      expect(document.activeElement).toBe(shown);
      expect([shown.selectionStart, shown.selectionEnd]).toEqual([5, 8]);
    });

    it("close with Escape with no pick, and give the focus back to the field", async () => {
      const onPick = vi.fn();
      const user = userEvent.setup();
      render(<View onPick={onPick} />);
      const shown = fromField();
      pressPickerKey("M");
      await focusedInMenu("Mode", "Accept edits");

      await user.keyboard("{Escape}");

      await menuClosed();
      expect(document.activeElement).toBe(shown);
      expect([shown.selectionStart, shown.selectionEnd]).toEqual([5, 8]);
      expect(onPick).not.toHaveBeenCalled();
    });

    it("pick with Enter, close, and give the focus back to the field", async () => {
      const onPick = vi.fn();
      const user = userEvent.setup();
      render(<View onPick={onPick} />);
      const shown = fromField();
      pressPickerKey("M");
      await focusedInMenu("Mode", "Accept edits");

      await user.keyboard("{ArrowDown}{Enter}");

      expect(onPick.mock.calls).toEqual([["mode", "plan"]]);
      await menuClosed();
      expect(document.activeElement).toBe(shown);
    });

    it("pick with Space and give the focus back to the field", async () => {
      const onPick = vi.fn();
      const user = userEvent.setup();
      render(<View onPick={onPick} />);
      const shown = fromField();
      pressPickerKey("E");
      await focusedInMenu("Effort", "High");

      await user.keyboard("{ArrowUp} ");

      expect(onPick.mock.calls).toEqual([["thought_level", "low"]]);
      await menuClosed();
      expect(document.activeElement).toBe(shown);
    });

    it("give the focus to the trigger when the list of the menu changes", async () => {
      const { rerender } = render(<View />);
      fromField();
      pressPickerKey("M");
      await focusedInMenu("Mode", "Accept edits");

      rerender(<View pickers={[{ category: "mode", option: { ...MODE, values: MODE.values.slice(1) } }, { category: "model" }]} />);

      await menuClosed();
      await waitFor(() => {
        expect(document.activeElement).toBe(triggerOf("mode"));
      });
    });
  });

  it("open from a message of the history, and give the focus back to it", async () => {
    const user = userEvent.setup();
    render(<View />);
    const message = screen.getByRole("button", { name: "Copy message" });
    focusOn(message);

    pressPickerKey("E");
    await focusedInMenu("Effort", "High");
    await user.keyboard("{Escape}");

    await menuClosed();
    expect(document.activeElement).toBe(message);
  });

  it("open from a picker trigger, and give the focus back to that trigger", async () => {
    const user = userEvent.setup();
    render(<View />);
    focusOn(triggerOf("thought_level"));

    pressPickerKey("M");
    await focusedInMenu("Mode", "Accept edits");
    await user.keyboard("{Escape}");

    await menuClosed();
    expect(document.activeElement).toBe(triggerOf("thought_level"));
  });

  it("close a menu that its trigger opened, and give the focus to that trigger", async () => {
    const user = userEvent.setup();
    render(<View />);
    await user.click(triggerOf("mode"));
    await screen.findByRole("menu", { name: "Mode" });

    expect(pressPickerKey("M")).toBe(false);

    await menuClosed();
    await waitFor(() => {
      expect(document.activeElement).toBe(triggerOf("mode"));
    });
  });

  describe("in an open menu", () => {
    it("close it and move the focus into the menu of another key, and Escape gives the focus to the field", async () => {
      const user = userEvent.setup();
      render(<View />);
      const shown = fromField();
      pressPickerKey("M");
      await focusedInMenu("Mode", "Accept edits");

      expect(pressPickerKey("I")).toBe(false);

      await focusedInMenu("Model", "Model B");
      await user.keyboard("{Escape}");
      await menuClosed();
      expect(document.activeElement).toBe(shown);
    });

    it("give the focus back to the trigger that opened the first menu", async () => {
      const user = userEvent.setup();
      render(<View />);
      await user.click(triggerOf("mode"));
      await screen.findByRole("menu", { name: "Mode" });

      pressPickerKey("E");
      await focusedInMenu("Effort", "High");
      await user.keyboard("{Escape}");

      await menuClosed();
      expect(document.activeElement).toBe(triggerOf("mode"));
    });

    it.each([
      ["absent", [{ category: "mode" }] as const, []],
      ["loading", [{ category: "mode" }, { category: "thought_level", option: null }] as const, ["Effort is loading"]],
      ["waiting", [{ category: "mode" }, { category: "thought_level", waiting: true }] as const, []],
    ])("keep the menu and its focus at the key of a picker that is %s", async (_case, pickers, words) => {
      render(<View pickers={pickers} />);
      fromField();
      pressPickerKey("M");
      const menu = await focusedInMenu("Mode", "Accept edits");
      const item = document.activeElement;

      expect(pressPickerKey("E")).toBe(true);
      await frame();

      expect(screen.getAllByRole("menu")).toEqual([menu]);
      expect(document.activeElement).toBe(item);
      expect(spoken()).toEqual(words);
    });

    it("do not close the menu again at a repeat of the held key", async () => {
      render(<View />);
      fromField();
      pressPickerKey("M");
      const menu = await focusedInMenu("Mode", "Accept edits");

      expect(pressPickerKey("M", { repeat: true })).toBe(true);
      await frame();

      expect(menu.isConnected).toBe(true);
    });
  });

  describe("at a key that opens nothing", () => {
    it.each([
      ["absent", [{ category: "mode" }, { category: "model" }] as const, []],
      ["loading", [{ category: "mode" }, { category: "thought_level", option: null }] as const, ["Effort is loading"]],
      ["waiting", [{ category: "thought_level", waiting: true }] as const, []],
    ])("leave the press of a picker that is %s to the page, and the focus in place", async (_case, pickers, words) => {
      render(<View pickers={pickers} />);
      const shown = fromField();

      expect(pressPickerKey("E")).toBe(true);
      await frame();

      expect(screen.queryByRole("menu")).toBeNull();
      expect(document.activeElement).toBe(shown);
      expect(spoken()).toEqual(words);
    });

    it.each([
      ["Option", { altKey: true }],
      ["Control", { ctrlKey: true }],
      ["no Shift", { shiftKey: false }],
      ["a repeat", { repeat: true }],
    ])("leave a press with %s to the page", async (_case, init) => {
      render(<View />);
      fromField();

      expect(pressPickerKey("M", init)).toBe(true);
      await frame();

      expect(screen.queryByRole("menu")).toBeNull();
    });

    it("leave the press to the page in a view with no picker line", async () => {
      render(<View noLine />);
      fromField();

      expect(pressPickerKey("M")).toBe(true);
      await frame();

      expect(screen.queryByRole("menu")).toBeNull();
    });

    it("leave the press to a dialog of the view", async () => {
      render(<View dialog />);
      focusOn(screen.getByRole("button", { name: "Close preview" }));

      expect(pressPickerKey("M")).toBe(true);
      await frame();

      expect(screen.queryByRole("menu")).toBeNull();
    });
  });

  it("reads a layout with no Latin letters by the place of the key", async () => {
    render(<View />);
    fromField();

    expect(pressPickerKey("M", { key: "Ь" })).toBe(false);

    await focusedInMenu("Mode", "Accept edits");
  });

  describe("while a menu that closed stays in the page for its close motion", () => {
    function item(menu: HTMLElement, name: string): HTMLElement {
      return within(menu).getByRole("menuitemradio", { name });
    }

    it("open it again at the key, with the focus on the checked item, and give the focus back to the field after", async () => {
      const user = userEvent.setup();
      render(<View />);
      const shown = fromField();
      pressPickerKey("M");
      const menu = await focusedInMenu("Mode", "Accept edits");
      const finish = holdClosingPopup(menu);
      await user.keyboard("{ArrowDown}");
      expect(document.activeElement).toBe(item(menu, "Plan"));
      pressPickerKey("M");
      await frame();
      expect(menu.isConnected).toBe(true);
      expect(document.activeElement).toBe(item(menu, "Plan"));

      expect(pressPickerKey("M")).toBe(false);

      await waitFor(() => {
        expect(document.activeElement).toBe(item(menu, "Accept edits"));
      });
      expect(item(menu, "Accept edits").hasAttribute("data-highlighted")).toBe(true);
      await user.keyboard("{Escape}");
      await finish();
      await menuClosed();
      expect(document.activeElement).toBe(shown);
      expect([shown.selectionStart, shown.selectionEnd]).toEqual([5, 8]);
    });

    it("open it again at the key with the focus on its checked item, which the arrows move on from", async () => {
      const user = userEvent.setup();
      render(<View />);
      fromField();
      pressPickerKey("M");
      const menu = await focusedInMenu("Mode", "Accept edits");
      holdClosingPopup(menu);
      pressPickerKey("M");
      await frame();
      expect(menu.isConnected).toBe(true);

      expect(pressPickerKey("M")).toBe(false);

      await waitFor(() => {
        expect(item(menu, "Accept edits").hasAttribute("data-highlighted")).toBe(true);
      });
      expect(document.activeElement).toBe(item(menu, "Accept edits"));
      await user.keyboard("{ArrowDown}");
      expect(document.activeElement).toBe(item(menu, "Plan"));
    });

    it("move to the menu of another key, which keeps the focus when the first menu leaves", async () => {
      const user = userEvent.setup();
      render(<View />);
      const shown = fromField();
      pressPickerKey("M");
      const mode = await focusedInMenu("Mode", "Accept edits");
      const finish = holdClosingPopup(mode);
      await user.keyboard("{Escape}");
      await frame();
      expect(mode.isConnected).toBe(true);

      expect(pressPickerKey("I")).toBe(false);

      const model = await screen.findByRole("menu", { name: "Model" });
      await waitFor(() => {
        expect(document.activeElement).toBe(item(model, "Model B"));
      });
      await finish();
      expect(mode.isConnected).toBe(false);
      expect(document.activeElement).toBe(item(model, "Model B"));
      await user.keyboard("{Escape}");
      await menuClosed();
      expect(document.activeElement).toBe(shown);
    });

    it("leave the focus where a pointer press puts it", async () => {
      const user = userEvent.setup();
      render(<View />);
      fromField();
      pressPickerKey("M");
      const menu = await focusedInMenu("Mode", "Accept edits");
      const finish = holdClosingPopup(menu);
      await user.keyboard("{Escape}");
      await frame();
      const message = screen.getByRole("button", { name: "Copy message" });

      await user.click(message);
      await finish();

      expect(menu.isConnected).toBe(false);
      expect(document.activeElement).toBe(message);
    });

    it.each([
      ["a key", async () => {
        fromField();
        pressPickerKey("M");
      }],
      ["its trigger", async (user: ReturnType<typeof userEvent.setup>) => {
        await user.click(triggerOf("mode"));
      }],
    ])("leave the focus where a pointer press outside puts it, in a menu that %s opened", async (_case, open) => {
      stubFocusOptions();
      const user = userEvent.setup();
      render(<View />);
      await open(user);
      const menu = await screen.findByRole("menu", { name: "Mode" });
      const finish = holdClosingPopup(menu);
      const message = screen.getByRole("button", { name: "Copy message" });

      await user.click(message);
      await finish();

      expect(menu.isConnected).toBe(false);
      expect(document.activeElement).toBe(message);
    });

    it("give the focus back to the field at a pointer press outside on no control", async () => {
      stubFocusOptions();
      const user = userEvent.setup();
      render(<View />);
      const shown = fromField();
      pressPickerKey("M");
      const menu = await focusedInMenu("Mode", "Accept edits");
      const finish = holdClosingPopup(menu);

      await user.click(shown.closest("form")!);
      await finish();

      expect(menu.isConnected).toBe(false);
      expect(document.activeElement).toBe(shown);
    });

    it("leave the focus where Tab puts it", async () => {
      const user = userEvent.setup();
      render(<View />);
      fromField();
      pressPickerKey("M");
      const menu = await focusedInMenu("Mode", "Accept edits");
      const finish = holdClosingPopup(menu);

      await user.tab();
      const tabbed = document.activeElement;
      await finish();

      expect(menu.isConnected).toBe(false);
      expect(tabbed).not.toBe(field());
      expect(menu.contains(tabbed)).toBe(false);
      expect(document.activeElement).toBe(tabbed);
    });
  });

  describe("a pick that removes the trigger that the key started from", () => {
    async function pickModelA(user: ReturnType<typeof userEvent.setup>): Promise<void> {
      await user.click(within(await focusedInMenu("Model", "Model B")).getByRole("menuitemradio", { name: "Model A" }));
      await menuClosed();
    }

    it("gives the focus to the picker in its place", async () => {
      const user = userEvent.setup();
      render(<View removes={["mode"]} />);
      focusOn(triggerOf("mode"));

      pressPickerKey("I");
      await pickModelA(user);

      await waitFor(() => {
        expect(document.activeElement).toBe(triggerOf("model"));
      });
      expect(triggerOf("model").textContent).toBe("Model B");
    });

    it("gives the focus to the picker before it when it was the last", async () => {
      const user = userEvent.setup();
      render(<View removes={["thought_level"]} />);
      focusOn(triggerOf("thought_level"));

      pressPickerKey("I");
      await pickModelA(user);

      await waitFor(() => {
        expect(document.activeElement).toBe(triggerOf("model"));
      });
      expect(screen.queryByRole("button", { name: / effort$/ })).toBeNull();
    });

    it("gives the focus to the message field when no picker stays", async () => {
      const user = userEvent.setup();
      render(<View pickers={[{ category: "model" }, { category: "thought_level" }]} removes={["model", "thought_level"]} />);
      focusOn(triggerOf("thought_level"));

      pressPickerKey("I");
      await pickModelA(user);

      await waitFor(() => {
        expect(document.activeElement).toBe(field());
      });
    });

    it("keeps the place of the first trigger across a move to another menu", async () => {
      const user = userEvent.setup();
      render(<View removes={["thought_level"]} />);
      focusOn(triggerOf("thought_level"));
      pressPickerKey("M");
      await focusedInMenu("Mode", "Accept edits");

      pressPickerKey("I");
      await pickModelA(user);

      await waitFor(() => {
        expect(document.activeElement).toBe(triggerOf("model"));
      });
    });
  });
});
