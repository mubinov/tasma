import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent, { type UserEvent } from "@testing-library/user-event";
import { afterEach, describe, expect, it } from "vitest";
import { Tooltip } from "../../src/components/tooltip";
import { useNoticeStore } from "../../src/store/notices";
import { frame } from "../setup/notice-store";

// Above the 600 ms open delay of a hover.
const PAST_HOVER_DELAY = { timeout: 1500 };
const PAST_HOVER_MS = 1000;

const AT_ONCE = { timeout: 100 };

const SETTLE_MS = 200;

function settle(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
}

function Example() {
  return (
    <>
      <Tooltip content="Full destination">
        <a href="https://example.com/a" className="link">Example</a>
      </Tooltip>
      <button type="button">After</button>
    </>
  );
}

afterEach(() => {
  cleanup();
});

it("opens on pointer hover after the delay", async () => {
  const user = userEvent.setup();
  render(<Example />);

  await user.hover(screen.getByRole("link", { name: "Example" }));

  expect(await screen.findByText("Full destination", undefined, PAST_HOVER_DELAY)).toBeDefined();
});

// user-event gives a leave event no relatedTarget, and the hover logic reads it to tell a move onto the popup apart.
function movePointer(from: Element, to: Element): void {
  fireEvent.pointerLeave(from, { relatedTarget: to });
  fireEvent.mouseLeave(from, { relatedTarget: to });
  fireEvent.pointerEnter(to);
  fireEvent.mouseEnter(to);
  fireEvent.mouseMove(to);
}

it("stays open while the pointer moves from the trigger onto the popup", async () => {
  const user = userEvent.setup();
  render(<Example />);
  const link = screen.getByRole("link", { name: "Example" });

  await user.hover(link);
  const popup = await screen.findByText("Full destination", undefined, PAST_HOVER_DELAY);
  movePointer(link, popup);

  await settle();
  expect(popup.isConnected).toBe(true);
});

it("closes when the pointer leaves the trigger for the page", async () => {
  const user = userEvent.setup();
  render(<Example />);
  const link = screen.getByRole("link", { name: "Example" });

  await user.hover(link);
  await screen.findByText("Full destination", undefined, PAST_HOVER_DELAY);
  movePointer(link, document.body);

  await waitFor(() => {
    expect(screen.queryByText("Full destination")).toBeNull();
  });
});

it("opens at once on keyboard focus and stays open while the focus stays", async () => {
  const user = userEvent.setup();
  render(<Example />);

  await user.tab();

  expect(document.activeElement).toBe(screen.getByRole("link", { name: "Example" }));
  expect(await screen.findByText("Full destination", undefined, AT_ONCE)).toBeDefined();
  await settle();
  expect(screen.getByText("Full destination")).toBeDefined();
});

it("closes on Escape", async () => {
  const user = userEvent.setup();
  render(<Example />);

  await user.tab();
  await screen.findByText("Full destination");
  await user.keyboard("{Escape}");

  await waitFor(() => {
    expect(screen.queryByText("Full destination")).toBeNull();
  });
});

it("closes when the focus leaves", async () => {
  const user = userEvent.setup();
  render(<Example />);

  await user.tab();
  await screen.findByText("Full destination");
  await user.tab();

  expect(document.activeElement).toBe(screen.getByRole("button", { name: "After" }));
  await waitFor(() => {
    expect(screen.queryByText("Full destination")).toBeNull();
  });
});

it("keeps the element and the attributes of its trigger", () => {
  render(<Example />);

  const link = screen.getByRole("link", { name: "Example" });
  expect(link.tagName).toBe("A");
  expect(link.getAttribute("href")).toBe("https://example.com/a");
  expect(link.classList.contains("link")).toBe(true);
});

it("renders the popup in a portal under the body, outside the render container", async () => {
  const user = userEvent.setup();
  const { container } = render(<Example />);

  await user.tab();
  const popup = await screen.findByText("Full destination");

  expect(container.contains(popup)).toBe(false);
  expect(document.body.contains(popup)).toBe(true);
});

it.each([
  [false, "stays closed"],
  [true, "opens"],
])("asks canOpen at each open, and with %s %s on keyboard focus and on hover", async (allowed) => {
  const user = userEvent.setup();
  let asked = 0;
  render(
    <Tooltip
      content="Full destination"
      canOpen={() => {
        asked += 1;
        return allowed;
      }}
    >
      <a href="https://example.com/a">Example</a>
    </Tooltip>,
  );

  await user.tab();
  await settle();
  expect(screen.queryByText("Full destination") !== null).toBe(allowed);

  await user.tab();
  await waitFor(() => {
    expect(screen.queryByText("Full destination")).toBeNull();
  });
  await user.hover(screen.getByRole("link", { name: "Example" }));
  await new Promise((resolve) => setTimeout(resolve, PAST_HOVER_MS));
  expect(screen.queryByText("Full destination") !== null).toBe(allowed);
  expect(asked).toBe(2);
});

describe("pressable", () => {
  const HINT = "84k of 200k tokens used";

  function PressableExample() {
    return (
      <>
        <Tooltip content={HINT} pressable={{ spoken: HINT }}>
          <button type="button">42% context</button>
        </Tooltip>
        <button type="button">After</button>
      </>
    );
  }

  function trigger(): HTMLElement {
    return screen.getByRole("button", { name: "42% context" });
  }

  function announced(): string[] {
    return useNoticeStore.getState().announced.map(({ words }) => words);
  }

  async function hold(user: UserEvent): Promise<HTMLElement> {
    await user.click(trigger());
    return screen.findByText(HINT, undefined, AT_ONCE);
  }

  it("opens and holds the hint on a click, and closes it on a second click", async () => {
    const user = userEvent.setup();
    render(<PressableExample />);

    const popup = await hold(user);
    movePointer(trigger(), document.body);
    await settle();
    expect(popup.isConnected).toBe(true);

    await user.click(trigger());
    await waitFor(() => {
      expect(screen.queryByText(HINT)).toBeNull();
    });
  });

  it("keeps the hint closed past the hover delay after a second click and a pointer move", async () => {
    const user = userEvent.setup();
    render(<PressableExample />);

    await user.hover(trigger());
    await screen.findByText(HINT, undefined, PAST_HOVER_DELAY);
    await user.click(trigger());
    await user.click(trigger());
    await user.pointer({ target: trigger(), coords: { clientX: 3, clientY: 3 } });

    await new Promise((resolve) => setTimeout(resolve, PAST_HOVER_MS));
    expect(screen.queryByText(HINT)).toBeNull();
  });

  it.each([["Enter", "{Enter}"], ["Space", " "]])("holds and releases the hint with %s on the focused trigger", async (_name, key) => {
    const user = userEvent.setup();
    render(<PressableExample />);

    await user.tab();
    await screen.findByText(HINT, undefined, AT_ONCE);
    await user.keyboard(key);
    await waitFor(() => {
      expect(announced()).toEqual([HINT]);
    });
    expect(screen.getByText(HINT)).toBeDefined();

    await user.keyboard(key);
    await waitFor(() => {
      expect(screen.queryByText(HINT)).toBeNull();
    });
    expect(document.activeElement).toBe(trigger());
  });

  it("closes a held hint on Escape", async () => {
    const user = userEvent.setup();
    render(<PressableExample />);

    await hold(user);
    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(screen.queryByText(HINT)).toBeNull();
    });
  });

  it("closes a held hint on a press outside the trigger and the hint", async () => {
    const user = userEvent.setup();
    render(<PressableExample />);

    await hold(user);
    await user.click(document.body);

    await waitFor(() => {
      expect(screen.queryByText(HINT)).toBeNull();
    });
  });

  it("closes a held hint when the focus leaves the trigger", async () => {
    const user = userEvent.setup();
    render(<PressableExample />);

    await hold(user);
    await user.tab();

    expect(document.activeElement).toBe(screen.getByRole("button", { name: "After" }));
    await waitFor(() => {
      expect(screen.queryByText(HINT)).toBeNull();
    });
  });

  it("keeps a held hint and the focus of the trigger on a press on the hint", async () => {
    const user = userEvent.setup();
    render(<PressableExample />);

    const popup = await hold(user);
    await user.click(popup);

    await settle();
    expect(popup.isConnected).toBe(true);
    expect(document.activeElement).toBe(trigger());
  });

  it("opens on hover a hint that closes when the pointer leaves", async () => {
    const user = userEvent.setup();
    render(<PressableExample />);

    await user.hover(trigger());
    await screen.findByText(HINT, undefined, PAST_HOVER_DELAY);
    movePointer(trigger(), document.body);

    await waitFor(() => {
      expect(screen.queryByText(HINT)).toBeNull();
    });
  });

  it("keeps a hover hint while the pointer moves from the trigger onto the hint", async () => {
    const user = userEvent.setup();
    render(<PressableExample />);

    await user.hover(trigger());
    const popup = await screen.findByText(HINT, undefined, PAST_HOVER_DELAY);
    movePointer(trigger(), popup);

    await settle();
    expect(popup.isConnected).toBe(true);
  });

  it("announces the hint once on a click on a closed hint", async () => {
    const user = userEvent.setup();
    render(<PressableExample />);

    await hold(user);

    await waitFor(() => {
      expect(announced()).toEqual([HINT]);
    });
    await frame();
    expect(announced()).toEqual([HINT]);
  });

  it("announces nothing on focus, and the hint once on Enter after it", async () => {
    const user = userEvent.setup();
    render(<PressableExample />);

    await user.tab();
    await screen.findByText(HINT, undefined, AT_ONCE);
    await frame();
    expect(announced()).toEqual([]);

    await user.keyboard("{Enter}");
    await waitFor(() => {
      expect(announced()).toEqual([HINT]);
    });
  });

  it("announces nothing on a press that closes the hint", async () => {
    const user = userEvent.setup();
    render(<PressableExample />);

    await hold(user);
    await waitFor(() => {
      expect(announced()).toEqual([HINT]);
    });
    await user.click(trigger());

    await frame();
    expect(announced()).toEqual([HINT]);
  });
});
