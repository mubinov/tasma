import { cleanup, createEvent, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SidePanelEdge } from "../../src/components/side-panel-edge";
import { useSidePanelStore } from "../../src/store/side-panel";
import { descriptionOf, stubResizeObservers } from "../helpers";
import { edge, panel, setWidths } from "../side-panel-fixtures";

const focusLost = vi.fn();

function Host(): ReactNode {
  const [drag, setDrag] = useState<number | null>(null);
  return (
    <div>
      <section id="panel" aria-label="Side panel" data-drag={drag}>
        <SidePanelEdge panelId="panel" onDrag={setDrag} onFocusLost={focusLost} />
      </section>
    </div>
  );
}

const savedWidth = () => useSidePanelStore.getState().width;
const dragged = () => panel().getAttribute("data-drag");

let observers: ReturnType<typeof stubResizeObservers>;

beforeEach(() => {
  observers = stubResizeObservers();
  useSidePanelStore.setState({ panels: new Map(), width: null });
  // jsdom has no pointer capture.
  Object.defineProperty(HTMLElement.prototype, "setPointerCapture", { configurable: true, value: vi.fn() });
  return () => {
    Reflect.deleteProperty(HTMLElement.prototype, "setPointerCapture");
  };
});

afterEach(() => {
  cleanup();
  focusLost.mockClear();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function renderEdge(widths = { panel: 500, container: 1000 }) {
  const view = render(<Host />);
  setWidths(widths);
  observers.report(panel());
  return view;
}

function pointer(type: "pointerDown" | "pointerMove" | "pointerUp" | "pointerCancel", clientX: number, init: PointerEventInit = {}): void {
  const buttons = type === "pointerDown" || type === "pointerMove" ? 1 : 0;
  fireEvent[type](edge(), { clientX, button: 0, buttons, pointerId: 1, ...init });
}

describe("the separator", () => {
  it("gives its values in whole pixels, and follows both observed sizes", () => {
    renderEdge();

    expect(edge().getAttribute("aria-orientation")).toBe("vertical");
    expect(edge().getAttribute("aria-controls")).toBe("panel");
    expect(edge().getAttribute("aria-valuemin")).toBe("360");
    expect(edge().getAttribute("aria-valuemax")).toBe("600");
    expect(edge().getAttribute("aria-valuenow")).toBe("500");
    expect(edge().getAttribute("aria-valuetext")).toBe("500 pixels");
    expect(descriptionOf(edge())).toBe("Press Enter for width options");
    expect(edge().tabIndex).toBe(0);

    setWidths({ panel: 360, container: 700 });
    observers.report(panel().parentElement!);
    expect(edge().getAttribute("aria-valuemax")).toBe("360");
    expect(edge().getAttribute("aria-valuenow")).toBe("360");
  });

  it("has the width of a container that is narrower than the panel as its only value", () => {
    renderEdge({ panel: 320, container: 320 });
    useSidePanelStore.setState({ width: 900 });

    expect(edge().getAttribute("aria-valuemin")).toBe("320");
    expect(edge().getAttribute("aria-valuemax")).toBe("320");
    expect(edge().getAttribute("aria-valuenow")).toBe("320");
    for (const key of ["ArrowLeft", "ArrowRight", "Home", "End"]) {
      fireEvent.keyDown(edge(), { key });
    }
    expect(savedWidth()).toBe(900);
  });

  it("shows its instruction in a tooltip on keyboard focus", async () => {
    const user = userEvent.setup();
    renderEdge();
    await user.tab();

    expect(document.activeElement).toBe(edge());
    expect(await screen.findByText("Press Enter for width options", { ignore: "[hidden]" })).toBeTruthy();
  });

  it("stops its observer when it leaves", () => {
    const view = renderEdge();
    const target = panel();
    expect(observers.observed(target)).toBe(true);
    view.unmount();

    expect(observers.observed(target)).toBe(false);
  });
});

describe("the keys", () => {
  it.each([
    ["ArrowLeft", 516],
    ["ArrowRight", 484],
    ["Home", 360],
    ["End", 600],
  ])("%s starts from the shown width and saves %i", (key, width) => {
    renderEdge();
    useSidePanelStore.setState({ width: 900 });
    const event = createEvent.keyDown(edge(), { key });
    fireEvent(edge(), event);

    expect(savedWidth()).toBe(width);
    expect(event.defaultPrevented).toBe(true);
  });

  it("stays inside the limits", () => {
    renderEdge({ panel: 590, container: 1000 });
    fireEvent.keyDown(edge(), { key: "ArrowLeft" });
    expect(savedWidth()).toBe(600);
  });

  it("keeps the saved width when a limit leaves no room", () => {
    renderEdge({ panel: 360, container: 700 });
    useSidePanelStore.setState({ width: 900 });
    for (const key of ["ArrowLeft", "ArrowRight", "Home", "End"]) {
      fireEvent.keyDown(edge(), { key });
    }
    expect(savedWidth()).toBe(900);
  });

  it.each([{ key: "ArrowLeft", metaKey: true }, { key: "ArrowLeft", ctrlKey: true }, { key: "ArrowLeft", altKey: true }, { key: "a" }])(
    "leaves %j to the page",
    (init) => {
      renderEdge();
      const event = createEvent.keyDown(edge(), init);
      fireEvent(edge(), event);

      expect(savedWidth()).toBeNull();
      expect(event.defaultPrevented).toBe(false);
    },
  );
});

describe("a drag", () => {
  it("follows the pointer inside the limits, and saves at release", () => {
    renderEdge();
    pointer("pointerDown", 500);
    pointer("pointerMove", 460);
    expect(dragged()).toBe("540");
    pointer("pointerMove", 100);
    expect(dragged()).toBe("600");
    pointer("pointerMove", 900);
    expect(dragged()).toBe("360");
    pointer("pointerMove", 450);
    expect(savedWidth()).toBeNull();

    pointer("pointerUp", 450);
    fireEvent.click(edge());
    expect(savedWidth()).toBe(550);
    expect(dragged()).toBeNull();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("restores the width from before when the pointer is cancelled", () => {
    renderEdge();
    pointer("pointerDown", 500);
    pointer("pointerMove", 460);
    pointer("pointerCancel", 460);

    expect(dragged()).toBeNull();
    expect(savedWidth()).toBeNull();
    pointer("pointerMove", 400);
    expect(dragged()).toBeNull();
  });

  it("does not start with another button", () => {
    renderEdge();
    pointer("pointerDown", 500, { button: 2, buttons: 2 });
    pointer("pointerMove", 400, { buttons: 2 });

    expect(dragged()).toBeNull();
  });

  it("does not start with a Control-click, which opens no menu", () => {
    renderEdge();
    pointer("pointerDown", 500, { ctrlKey: true });
    pointer("pointerMove", 400, { ctrlKey: true });
    expect(dragged()).toBeNull();

    pointer("pointerUp", 500, { ctrlKey: true });
    fireEvent.click(edge(), { ctrlKey: true });
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("ends and saves at the first move with no button, when the release did not arrive", () => {
    renderEdge();
    pointer("pointerDown", 500);
    pointer("pointerMove", 460);
    pointer("pointerMove", 400, { buttons: 0 });

    expect(dragged()).toBeNull();
    expect(savedWidth()).toBe(540);
    pointer("pointerMove", 380);
    expect(dragged()).toBeNull();
  });
});

describe("the width menu", () => {
  it("opens with a click that moves less than 4 px, also after a drag", async () => {
    renderEdge();
    pointer("pointerDown", 500);
    pointer("pointerMove", 460);
    pointer("pointerUp", 460);
    fireEvent.click(edge());

    pointer("pointerDown", 460);
    pointer("pointerMove", 457);
    pointer("pointerUp", 457);
    fireEvent.click(edge());
    expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual(["Narrow", "Half", "Wide"]);
    expect(screen.getByRole("menu", { name: "Side panel width" })).toBeTruthy();
    expect(savedWidth()).toBe(540);
  });

  it.each([
    ["Narrow", 360],
    ["Half", null],
    ["Wide", 600],
  ])("saves the width of %s and returns the focus to the edge", async (name, width) => {
    const user = userEvent.setup();
    renderEdge();
    useSidePanelStore.setState({ width: 480 });
    edge().focus();
    await user.keyboard("{Enter}");
    await user.click(await screen.findByRole("menuitem", { name }));

    expect(savedWidth()).toBe(width);
    await waitFor(() => {
      expect(document.activeElement).toBe(edge());
    });
  });

  it("reports the focus as lost when the edge leaves with the menu open", async () => {
    const view = renderEdge();
    fireEvent.keyDown(edge(), { key: "Enter" });
    await screen.findByRole("menu");
    view.unmount();

    expect(focusLost).toHaveBeenCalledOnce();
  });
});
