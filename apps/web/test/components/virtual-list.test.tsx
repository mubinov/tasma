import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PageVirtualList, VirtualList } from "../../src/components/virtual-list";
import { stubFocusVisible, stubReducedMotion, stubResizeObservers, stubScrollIntoView } from "../helpers";

const ROW_HEIGHT = 32;
const rows = Array.from({ length: 500 }, (_, index) => `row ${index}`);

/*
 * jsdom runs no layout, so every element measures zero and the virtualizer
 * decides nothing is on screen. It reads offsetHeight for both the viewport and
 * a row, so the stub answers a row with its real height and everything else
 * with the height its own style declares — which is what makes the window a
 * consequence of the height prop rather than of a constant in this file.
 */
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.tagName === "LI" ? ROW_HEIGHT : Number.parseFloat(this.style.height);
  });
  vi.stubGlobal("scrollTo", () => {});
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderRows(height: number, getKey: (row: string) => string = (row) => row) {
  return render(
    <VirtualList
      items={rows}
      estimateSize={() => ROW_HEIGHT}
      label="Rows"
      height={height}
      getKey={getKey}
      renderItem={(row) => row}
    />,
  );
}

it("renders a window of rows rather than the whole collection", () => {
  renderRows(320);

  const rendered = screen.getAllByRole("listitem");
  expect(rendered.length).toBeGreaterThan(0);
  expect(rendered.length).toBeLessThan(rows.length);
  expect(screen.getByText("row 0")).toBeTruthy();
  expect(screen.getByRole("list")).toBeTruthy();
});

// The height is what bounds the scroll region: without a definite one the
// container grows to its content and every row renders.
it("sizes the window from the height it is given", () => {
  const short = renderRows(320).container.querySelectorAll("li").length;
  cleanup();
  const tall = renderRows(1600).container.querySelectorAll("li").length;

  expect(tall).toBeGreaterThan(short);
  expect(tall).toBeLessThan(rows.length);
});

it("sizes a row it does not render by the estimate of its item", () => {
  render(
    <VirtualList
      items={rows}
      estimateSize={(row) => (row === "row 400" ? 100 : ROW_HEIGHT)}
      label="Rows"
      height={320}
      getKey={(row) => row}
      renderItem={(row) => row}
    />,
  );

  expect(screen.queryByText("row 400")).toBeNull();
  expect(screen.getByRole("list").style.height).toBe(`${String((rows.length - 1) * ROW_HEIGHT + 100)}px`);
});

it("puts the scroll region on the tab order under its own name", () => {
  renderRows(320);

  expect(screen.getByRole("group", { name: "Rows" }).tabIndex).toBe(0);
});

it("states the whole collection's size on a row the window happens to hold", () => {
  renderRows(320);

  const first = screen.getAllByRole("listitem")[0];
  expect(first?.getAttribute("aria-setsize")).toBe("500");
  expect(first?.getAttribute("aria-posinset")).toBe("1");
});

it("keys every row by its item rather than its position", () => {
  const getKey = vi.fn((row: string) => row);

  renderRows(320, getKey);

  expect(getKey).toHaveBeenCalledWith("row 0", 0);
  expect(screen.getByText("row 0")).toBeTruthy();
});

it("names the scroll region by the element that labelledBy names, in place of a label", () => {
  render(
    <>
      <h2 id="rows-heading">Rows</h2>
      <VirtualList items={rows} estimateSize={() => ROW_HEIGHT} labelledBy="rows-heading" height={320} getKey={(row) => row} renderItem={(row) => row} />
    </>,
  );

  const region = screen.getByRole("group", { name: "Rows" });
  expect(region.tabIndex).toBe(0);
  expect(region.getAttribute("aria-label")).toBeNull();
  expect(screen.getByRole("list").getAttribute("aria-labelledby")).toBeNull();
});

it("states the total it is given as the size of the list", () => {
  render(<VirtualList items={rows} estimateSize={() => ROW_HEIGHT} label="Rows" height={320} getKey={(row) => row} renderItem={(row) => row} total={1200} />);

  expect(screen.getAllByRole("listitem")[0]?.getAttribute("aria-setsize")).toBe("1200");
});

it("shows the footer after the rows, inside the scroll region, as no row", () => {
  render(
    <VirtualList
      items={rows}
      estimateSize={() => ROW_HEIGHT}
      label="Rows"
      height={320}
      getKey={(row) => row}
      renderItem={(row) => row}
      footer={<p>The end</p>}
    />,
  );

  const footer = screen.getByText("The end");
  expect(footer.parentElement!.parentElement).toBe(screen.getByRole("group", { name: "Rows" }));
  expect(footer.parentElement!.previousElementSibling).toBe(screen.getByRole("list"));
  expect(footer.closest("li")).toBeNull();
});

/** Gives the element a scroll offset, which jsdom keeps at 0, and a `scrollTo` that moves it. */
function scrollable(element: HTMLElement) {
  let top = 0;
  Object.defineProperty(element, "scrollTop", {
    configurable: true,
    get: () => top,
    set: (value: number) => {
      top = value;
    },
  });
  element.scrollTo = ((options: ScrollToOptions) => {
    top = options.top!;
    element.dispatchEvent(new Event("scroll"));
  }) as typeof element.scrollTo;

  return {
    top: () => top,
    scrollTo(y: number) {
      act(() => {
        top = y;
        element.dispatchEvent(new Event("scroll"));
      });
    },
  };
}

/** The scroll region of the list in `container`. */
function regionOf(container: HTMLElement): HTMLElement {
  return container.querySelector<HTMLElement>("ul")!.parentElement!;
}

describe("onEnd", () => {
  it("is called when the end of the rows is one list height or less below the part in view", () => {
    const onEnd = vi.fn();
    const { container } = render(
      <VirtualList items={rows} estimateSize={() => ROW_HEIGHT} label="Rows" height={320} getKey={(row) => row} renderItem={(row) => row} onEnd={onEnd} />,
    );
    const region = scrollable(container.firstElementChild as HTMLElement);
    expect(onEnd).not.toHaveBeenCalled();

    // 500 rows of 32px: the end is 16000px down, and the part in view ends at the offset and 320px.
    region.scrollTo(16000 - 320 - 321);
    expect(onEnd).not.toHaveBeenCalled();

    region.scrollTo(16000 - 320 - 320);
    expect(onEnd).toHaveBeenCalled();
  });

  it("is called after the first render of a list that ends in view", () => {
    const onEnd = vi.fn();

    render(
      <VirtualList items={rows.slice(0, 3)} estimateSize={() => ROW_HEIGHT} label="Rows" height={320} getKey={(row) => row} renderItem={(row) => row} onEnd={onEnd} />,
    );

    expect(onEnd).toHaveBeenCalled();
  });
});

type RovingProps = {
  items?: readonly string[];
  preferredKey?: string;
  focusOnMount?: boolean;
  onEnd?: () => void;
  anchorTop?: boolean;
  footer?: ReactNode;
  height?: number;
  selectedKey?: string;
  /** Renders a button "Top" that calls `goToTop`. */
  toTop?: boolean;
};

function rovingList({
  items = rows,
  preferredKey,
  focusOnMount,
  onEnd,
  anchorTop,
  footer,
  height = 320,
  selectedKey,
  toTop = false,
}: RovingProps = {}) {
  return (
    <>
      <button type="button">Before</button>
      <h2 id="rows-heading">Rows</h2>
      <VirtualList
        items={items}
        estimateSize={() => ROW_HEIGHT}
        labelledBy="rows-heading"
        roving={{ preferredKey, focusOnMount }}
        height={height}
        getKey={(row) => row}
        renderItem={(row, _index, tabIndex) => <a href={`#${row}`} tabIndex={tabIndex}>{row}</a>}
        onEnd={onEnd}
        anchorTop={anchorTop}
        footer={footer}
        selectedKey={selectedKey}
        renderToTop={toTop ? (goToTop) => <button type="button" onClick={goToTop}>Top</button> : undefined}
      />
    </>
  );
}

function link(name: string): HTMLElement {
  return screen.getByRole("link", { name });
}

function tabStops(): string[] {
  return screen.getAllByRole("link").filter((element) => element.tabIndex === 0).map((element) => element.textContent);
}

describe("roving", () => {
  it("names the list by labelledBy, and gives the scroll region no tab stop, role or name", () => {
    const { container } = render(rovingList());
    const region = container.querySelector<HTMLElement>("ul")!.parentElement!;

    expect(screen.getByRole("list", { name: "Rows" })).toBeTruthy();
    expect(region.hasAttribute("tabindex")).toBe(false);
    expect(region.hasAttribute("role")).toBe(false);
    expect(region.hasAttribute("aria-label")).toBe(false);
    expect(region.hasAttribute("aria-labelledby")).toBe(false);
  });

  it("makes the first row the one tab stop, and hands every other row -1", () => {
    render(rovingList());

    expect(tabStops()).toEqual(["row 0"]);
    expect(link("row 1").tabIndex).toBe(-1);
  });

  it("makes the row of preferredKey the tab stop, and the first row when the key is not in the list", () => {
    const { rerender } = render(rovingList({ preferredKey: "row 3" }));
    expect(tabStops()).toEqual(["row 3"]);

    rerender(rovingList({ preferredKey: "gone" }));
    expect(tabStops()).toEqual(["row 0"]);
  });

  it("moves the focus with Down, Up, Home and End, and makes the focused row the tab stop", async () => {
    const user = userEvent.setup();
    render(rovingList());
    link("row 0").focus();

    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(document.activeElement).toBe(link("row 2"));
    expect(tabStops()).toEqual(["row 2"]);

    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(link("row 1"));

    await user.keyboard("{End}");
    expect(document.activeElement).toBe(link("row 499"));

    await user.keyboard("{Home}");
    expect(document.activeElement).toBe(link("row 0"));
  });

  it("keeps the focus on the first row on Up, and on the last row on Down", async () => {
    const user = userEvent.setup();
    render(rovingList({ items: rows.slice(0, 3) }));
    link("row 0").focus();

    await user.keyboard("{ArrowUp}");
    expect(document.activeElement).toBe(link("row 0"));

    link("row 2").focus();
    await user.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(link("row 2"));
  });

  it("calls onEnd on Down on the last row", async () => {
    const user = userEvent.setup();
    const onEnd = vi.fn();
    render(rovingList({ onEnd }));
    link("row 0").focus();
    await user.keyboard("{End}");
    onEnd.mockClear();

    await user.keyboard("{ArrowDown}");

    expect(onEnd).toHaveBeenCalledOnce();
  });

  it("leaves a key with a modifier, and any other key, to the page", () => {
    render(rovingList());
    link("row 0").focus();

    for (const init of [{ key: "ArrowDown", shiftKey: true }, { key: "ArrowDown", altKey: true }, { key: "End", ctrlKey: true }, { key: "Home", metaKey: true }, { key: "a" }]) {
      expect(fireEvent.keyDown(link("row 0"), init)).toBe(true);
    }
    expect(document.activeElement).toBe(link("row 0"));
  });

  it("does nothing for a key or a focus that reaches the list outside a row", () => {
    render(rovingList());

    expect(fireEvent.keyDown(screen.getByRole("list"), { key: "ArrowDown" })).toBe(true);
    fireEvent.focus(screen.getByRole("list"));
    expect(tabStops()).toEqual(["row 0"]);
  });

  it("tabs into the list on its tab stop and out of it in one step", async () => {
    const user = userEvent.setup();
    render(rovingList({ preferredKey: "row 2", footer: <button type="button">After</button> }));
    screen.getByRole("button", { name: "Before" }).focus();

    await user.tab();
    expect(document.activeElement).toBe(link("row 2"));

    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "After" }));
  });

  it("focuses a clicked row that the click does not focus, and makes it the tab stop", () => {
    render(rovingList());

    fireEvent.click(link("row 4"));

    expect(document.activeElement).toBe(link("row 4"));
    expect(tabStops()).toEqual(["row 4"]);
  });

  it("leaves the focus on a clicked row that has it", () => {
    render(rovingList());
    const row = link("row 4");
    row.focus();
    const focus = vi.spyOn(row, "focus");

    fireEvent.click(row);

    expect(focus).not.toHaveBeenCalled();
  });

  it("does nothing for a click on a part of a row outside the element that takes the focus", () => {
    render(
      <>
        <h2 id="rows-heading">Rows</h2>
        <VirtualList
          items={rows}
          estimateSize={() => ROW_HEIGHT}
          labelledBy="rows-heading"
          roving={{}}
          height={320}
          getKey={(row) => row}
          renderItem={(row, _index, tabIndex) => (
            <>
              <span>{`Above ${row}`}</span>
              <a href={`#${row}`} tabIndex={tabIndex}>{row}</a>
            </>
          )}
        />
      </>,
    );

    fireEvent.click(screen.getByText("Above row 4"));

    expect(document.activeElement).toBe(document.body);
    expect(tabStops()).toEqual(["row 0"]);
  });

  it("does nothing for a click outside a row", () => {
    render(rovingList());

    fireEvent.click(screen.getByRole("list"));

    expect(document.activeElement).toBe(document.body);
  });

  it("focuses the row of the tab stop at mount with focusOnMount, and not after a later change of it", () => {
    const { unmount } = render(rovingList({ preferredKey: "row 300", focusOnMount: true }));
    expect(document.activeElement).toBe(link("row 300"));
    unmount();

    const { rerender } = render(rovingList({ preferredKey: "row 3" }));
    rerender(rovingList({ preferredKey: "row 3", focusOnMount: true }));
    expect(document.activeElement).toBe(document.body);
  });

  it("focuses the row of the tab stop at mount once the scroll region has a height and the row renders", () => {
    const list = (height: number) => rovingList({ preferredKey: "row 300", focusOnMount: true, height });
    const observers = stubResizeObservers();
    const { container, rerender } = render(list(0));
    expect(screen.queryAllByRole("listitem")).toEqual([]);
    expect(document.activeElement).toBe(document.body);

    rerender(list(320));
    observers.report(container.querySelector("ul")!.parentElement!);

    expect(document.activeElement).toBe(link("row 300"));
  });

  it("takes no focus at mount with focusOnMount and no rows", () => {
    render(rovingList({ items: [], focusOnMount: true }));

    expect(document.activeElement).toBe(document.body);
  });

  it("keeps the row of the tab stop rendered when the list scrolls away from it", () => {
    const { container } = render(rovingList({ preferredKey: "row 2" }));
    const region = scrollable(container.querySelector<HTMLElement>("ul")!.parentElement!);

    region.scrollTo(8000);

    expect(screen.queryByText("row 0")).toBeNull();
    expect(link("row 2")).toBeTruthy();
  });

  it("moves the tab stop to preferredKey, else to the first row, when the row of the tab stop leaves the list", () => {
    const { rerender } = render(rovingList({ preferredKey: "row 1" }));
    fireEvent.click(link("row 4"));
    screen.getByRole("button", { name: "Before" }).focus();

    rerender(rovingList({ items: rows.filter((row) => row !== "row 4"), preferredKey: "row 1" }));
    expect(tabStops()).toEqual(["row 1"]);

    fireEvent.click(link("row 5"));
    screen.getByRole("button", { name: "Before" }).focus();
    rerender(rovingList({ items: rows.filter((row) => row !== "row 4" && row !== "row 5") }));
    expect(tabStops()).toEqual(["row 0"]);
  });

  it("moves the focus from a focused row that leaves the list to the row after it", () => {
    const { rerender } = render(rovingList());
    link("row 2").focus();

    rerender(rovingList({ items: rows.filter((row) => row !== "row 2") }));

    expect(document.activeElement).toBe(link("row 3"));
    expect(tabStops()).toEqual(["row 3"]);
  });

  it("moves the focus from a focused last row that leaves the list to the row before it", () => {
    const items = rows.slice(0, 3);
    const { rerender } = render(rovingList({ items }));
    link("row 2").focus();

    rerender(rovingList({ items: items.slice(0, 2) }));

    expect(document.activeElement).toBe(link("row 1"));
  });

  it("moves the focus to no row when the focused row leaves with all others", () => {
    const { rerender } = render(rovingList({ items: rows.slice(0, 2) }));
    link("row 1").focus();

    rerender(rovingList({ items: [] }));

    expect(document.activeElement).toBe(document.body);
  });

  it("drops a focus move to a row that leaves the list in the same update", () => {
    const { rerender } = render(rovingList({ items: rows.slice(0, 3) }));
    link("row 0").focus();

    act(() => {
      fireEvent.keyDown(link("row 0"), { key: "ArrowDown" });
      rerender(rovingList({ items: ["row 0", "row 2"] }));
    });

    expect(document.activeElement).toBe(link("row 0"));
    expect(tabStops()).toEqual(["row 0"]);
  });

  it("moves no focus from a focused row that leaves a list without roving", () => {
    const list = (items: readonly string[]) => (
      <VirtualList items={items} estimateSize={() => ROW_HEIGHT} label="Rows" height={320} getKey={(row) => row} renderItem={(row) => <button type="button">{row}</button>} />
    );
    const { rerender } = render(list(rows.slice(0, 3)));
    screen.getByRole("button", { name: "row 1" }).focus();

    rerender(list(["row 0", "row 2"]));

    expect(document.activeElement).toBe(document.body);
  });
});

describe("keepRendered", () => {
  const list = (keepRendered?: readonly number[]) => (
    <VirtualList
      items={rows}
      estimateSize={() => ROW_HEIGHT}
      label="Rows"
      height={320}
      getKey={(row) => row}
      renderItem={(row) => row}
      keepRendered={keepRendered}
    />
  );

  function renderedIndexes(): number[] {
    return screen.getAllByRole("listitem").map((row) => Number(row.getAttribute("data-index")));
  }

  it("renders the rows of the indexes far from the view, in index order", () => {
    render(list([450, 300, 3]));
    const indexes = renderedIndexes();

    expect(screen.getByText("row 300")).toBeTruthy();
    expect(screen.getByText("row 450")).toBeTruthy();
    expect(indexes).toEqual(indexes.toSorted((one, other) => one - other));
    expect(indexes.filter((index) => index === 3)).toEqual([3]);
  });

  it("renders the rows near the view alone without it", () => {
    const { rerender } = render(list());
    const near = renderedIndexes();

    rerender(list([]));

    expect(renderedIndexes()).toEqual(near);
    expect(Math.max(...near)).toBeLessThan(50);
  });

  it("renders a kept row once when it is the row of the tab stop", () => {
    render(
      <>
        <h2 id="rows-heading">Rows</h2>
        <VirtualList
          items={rows}
          estimateSize={() => ROW_HEIGHT}
          labelledBy="rows-heading"
          roving={{ preferredKey: "row 300" }}
          height={320}
          getKey={(row) => row}
          renderItem={(row, _index, tabIndex) => <a href={`#${row}`} tabIndex={tabIndex}>{row}</a>}
          keepRendered={[300, 400]}
        />
      </>,
    );

    expect(renderedIndexes().filter((index) => index >= 300)).toEqual([300, 400]);
  });
});

describe("a focused row that a new list moves", () => {
  const FIVE = rows.slice(0, 5);
  const MOVED = ["row 1", "row 2", "row 3", "row 0", "row 4"];

  function page(items: readonly string[]) {
    return (
      <>
        {rovingList({ items })}
        <button type="button">After</button>
      </>
    );
  }

  it("keeps the focus on a row with a keyboard focus at its later place, and scrolls the row into view", () => {
    stubFocusVisible(true);
    const scrollIntoView = stubScrollIntoView();
    const { rerender } = render(page(FIVE));
    const row = link("row 0");
    row.focus();

    rerender(page(MOVED));

    expect(document.activeElement).toBe(row);
    expect(row.closest("li")!.getAttribute("data-index")).toBe("3");
    expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: "nearest" });
    expect(scrollIntoView.mock.contexts[0]).toBe(row);
  });

  it("keeps the focus on a row with a keyboard focus at an earlier place far from the view, and scrolls the row into view", () => {
    stubFocusVisible(true);
    const scrollIntoView = stubScrollIntoView();
    const { rerender } = render(rovingList({ preferredKey: "row 300", anchorTop: true }));
    const row = link("row 300");
    row.focus();

    rerender(rovingList({ items: ["row 300", ...rows.filter((one) => one !== "row 300")], anchorTop: true }));

    expect(document.activeElement).toBe(row);
    expect(row.closest("li")!.getAttribute("data-index")).toBe("0");
    expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: "nearest" });
    expect(scrollIntoView.mock.contexts[0]).toBe(row);
  });

  it("scrolls a row with a keyboard focus that changes places with the row after it into view", () => {
    stubFocusVisible(true);
    const scrollIntoView = stubScrollIntoView();
    const { rerender } = render(page(FIVE));
    const row = link("row 0");
    row.focus();

    rerender(page(["row 1", "row 0", "row 2", "row 3", "row 4"]));

    expect(document.activeElement).toBe(row);
    expect(scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: "nearest" });
    expect(scrollIntoView.mock.contexts[0]).toBe(row);
  });

  it("keeps the focus on a row with a pointer focus at its later place, and keeps the view", () => {
    stubFocusVisible(false);
    const scrollIntoView = stubScrollIntoView();
    const { rerender } = render(page(FIVE));
    const row = link("row 0");
    row.focus();

    rerender(page(MOVED));

    expect(document.activeElement).toBe(row);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it.each([
    ["rows come before it", ["new 0", ...FIVE]],
    ["a row before it leaves the list", FIVE.slice(1)],
    ["two rows after it change places", ["row 0", "row 1", "row 3", "row 2", "row 4"]],
    ["a row before it goes past it", ["row 1", "row 2", "row 0", "row 3", "row 4"]],
  ])("does not scroll to a row with a keyboard focus that keeps its place among the other rows when %s", (_case, items) => {
    stubFocusVisible(true);
    const scrollIntoView = stubScrollIntoView();
    const { rerender } = render(page(FIVE));
    const row = link("row 1");
    row.focus();

    rerender(page(items));

    expect(document.activeElement).toBe(row);
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("does not take the focus back after the user moves it out of the list", async () => {
    const user = userEvent.setup();
    const { rerender } = render(page(FIVE));
    const before = screen.getByRole("button", { name: "Before" });
    const after = screen.getByRole("button", { name: "After" });

    await user.click(link("row 0"));
    await user.tab();
    expect(document.activeElement).toBe(after);
    rerender(page(MOVED));
    expect(document.activeElement).toBe(after);

    await user.click(link("row 0"));
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(before);
    rerender(page(FIVE));
    expect(document.activeElement).toBe(before);

    await user.click(link("row 0"));
    await user.click(document.body);
    expect(document.activeElement).toBe(document.body);
    rerender(page(MOVED));
    expect(document.activeElement).toBe(document.body);
  });
});

describe("footer", () => {
  const END = rows.length * ROW_HEIGHT;
  let footerHeight = 16;

  // Of the elements the list measures, only the footer has no height in its style. The region ends past the rows by
  // the footer.
  beforeEach(() => {
    footerHeight = 16;
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
      return this.tagName === "LI" ? ROW_HEIGHT : this.style.height === "" ? footerHeight : Number.parseFloat(this.style.height);
    });
    vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(() => END + footerHeight);
  });

  it("scrolls the region to its end when the footer grows while the end of the rows is in view", () => {
    const { container, rerender } = render(rovingList({ footer: <p /> }));
    const region = scrollable(regionOf(container));
    // The last pixel of the rows is below the part in view.
    region.scrollTo(END - 320 - 1);

    footerHeight = 40;
    rerender(rovingList({ footer: <p>Loading</p> }));

    expect(region.top()).toBe(END + 40);
  });

  it("keeps the offset when the footer grows while the end of the rows is below the part in view", () => {
    const { container, rerender } = render(rovingList({ footer: <p /> }));
    const region = scrollable(regionOf(container));
    region.scrollTo(END - 320 - 2);

    footerHeight = 40;
    rerender(rovingList({ footer: <p>Loading</p> }));

    expect(region.top()).toBe(END - 320 - 2);
  });

  it("keeps the offset when the footer shrinks or keeps its height", () => {
    footerHeight = 40;
    const { container, rerender } = render(rovingList({ footer: <p>Loading</p> }));
    const region = scrollable(regionOf(container));
    region.scrollTo(END - 320);

    rerender(rovingList({ footer: <p>Still loading</p> }));
    footerHeight = 16;
    rerender(rovingList({ footer: <p /> }));

    expect(region.top()).toBe(END - 320);
  });

  it("keeps the offset at mount, with a footer and the end of the rows in view", () => {
    const { container } = render(rovingList({ items: rows.slice(0, 3), footer: <p>Loading</p> }));

    expect(regionOf(container).scrollTop).toBe(0);
  });
});

describe("anchorTop", () => {
  const anchored = (items: readonly string[], selectedKey?: string) =>
    rovingList({ items, anchorTop: true, selectedKey });
  const added = ["new 1", "new 0", ...rows];

  it("shows rows that come first at the top while the list is at its top, with neither the pointer nor the focus in it", () => {
    const { container, rerender } = render(anchored(rows));
    const region = scrollable(regionOf(container));

    rerender(anchored(added));

    expect(region.top()).toBe(0);
    expect(screen.getAllByRole("listitem")[0]?.textContent).toBe("new 1");
  });

  it("keeps the rows in view in place when rows come first while the list is scrolled", () => {
    const { container, rerender } = render(anchored(rows));
    const region = scrollable(regionOf(container));
    region.scrollTo(320);

    rerender(anchored(added));

    expect(region.top()).toBe(320 + 2 * ROW_HEIGHT);
  });

  it("shows rows that come first at the top while the list is at its top and the pointer is in it", () => {
    const { container, rerender } = render(anchored(rows));
    const element = regionOf(container);
    const region = scrollable(element);
    fireEvent.pointerEnter(element);

    rerender(anchored(added));

    expect(region.top()).toBe(0);
    expect(screen.getAllByRole("listitem")[0]?.textContent).toBe("new 1");
  });

  it("keeps the rows in view in place when rows come first while the focus is in the list, and not after the focus leaves", () => {
    const { container, rerender } = render(anchored(rows));
    const region = scrollable(regionOf(container));
    link("row 0").focus();

    rerender(anchored(added));
    expect(region.top()).toBe(2 * ROW_HEIGHT);

    region.scrollTo(0);
    screen.getByRole("button", { name: "Before" }).focus();
    rerender(anchored(["newer", ...added]));
    expect(region.top()).toBe(0);
  });

  it("keeps the rows in view in place when a row comes first to a scrolled list that mounted under the pointer", () => {
    // eslint-disable-next-line @typescript-eslint/unbound-method -- called with the element as `this`
    const matches = Element.prototype.matches;
    vi.spyOn(Element.prototype, "matches").mockImplementation(function (this: Element, selectors: string) {
      return selectors === ":hover" ? this.tagName === "DIV" : matches.call(this, selectors);
    });
    const { container, rerender } = render(anchored(rows, "row 3"));
    const region = scrollable(regionOf(container));
    region.scrollTo(ROW_HEIGHT);

    rerender(anchored(["new 0", ...rows], "row 3"));

    expect(region.top()).toBe(2 * ROW_HEIGHT);
  });

  it("keeps the view when the first row in view goes to a later place while the focus is in the list", () => {
    const { container, rerender } = render(anchored(rows));
    const region = scrollable(regionOf(container));
    stubFocusVisible(false);
    link("row 5").focus();

    rerender(anchored([...rows.slice(1, 11), "row 0", ...rows.slice(11)]));

    expect(region.top()).toBe(0);
  });

  it("keeps the view when the first row in view and the row after it change places while the focus is in the list", () => {
    const { container, rerender } = render(anchored(rows));
    const region = scrollable(regionOf(container));
    stubFocusVisible(false);
    link("row 5").focus();

    rerender(anchored(["row 1", "row 0", ...rows.slice(2)]));

    expect(region.top()).toBe(0);
  });

  it("keeps the rows after the first row in view in place when it goes to a later place and a row comes first while the focus is in the list", () => {
    const { container, rerender } = render(anchored(rows));
    const region = scrollable(regionOf(container));
    stubFocusVisible(false);
    link("row 5").focus();

    rerender(anchored(["new 0", ...rows.slice(1, 11), "row 0", ...rows.slice(11)]));

    expect(region.top()).toBe(0);
    expect(screen.getAllByRole("listitem")[0]?.textContent).toBe("new 0");
  });

  it("moves the rows below the first row in view up when it goes to a later place while the list is scrolled", () => {
    const { container, rerender } = render(anchored(rows));
    const region = scrollable(regionOf(container));
    region.scrollTo(320);

    rerender(anchored([...rows.slice(0, 10), ...rows.slice(11, 21), "row 10", ...rows.slice(21)]));

    expect(region.top()).toBe(320);
  });

  it("keeps the rows in view in place when a row above the view goes past the first row in view", () => {
    const { container, rerender } = render(anchored(rows));
    const region = scrollable(regionOf(container));
    region.scrollTo(320);

    rerender(anchored([...rows.slice(1, 16), "row 0", ...rows.slice(16)]));

    expect(region.top()).toBe(320 - ROW_HEIGHT);
  });

  it("goes to its top again when a row comes first after the pointer leaves", () => {
    const { container, rerender } = render(anchored(rows, "row 3"));
    const element = regionOf(container);
    const region = scrollable(element);
    region.scrollTo(ROW_HEIGHT);
    fireEvent.pointerEnter(element);
    fireEvent.pointerLeave(element);

    rerender(anchored(["new 0", ...rows], "row 3"));

    expect(region.top()).toBe(0);
  });

  it("does not anchor without anchorTop", () => {
    const { container, rerender } = render(rovingList({ items: rows }));
    const region = scrollable(regionOf(container));
    region.scrollTo(320);

    rerender(rovingList({ items: added }));

    expect(region.top()).toBe(320);
  });
});

/*
 * Ten rows of 32px are in view. A list scrolled by one row shows "row 1" to "row 10" whole, and a new row that comes
 * first moves the rows in view down by one row, to the offset 64, when they hold their place.
 */
describe("selectedKey and renderToTop", () => {
  const added = ["new 0", ...rows];
  const list = (items: readonly string[], selectedKey?: string) =>
    rovingList({ items, anchorTop: true, selectedKey, toTop: true });

  function topButton(): HTMLElement | null {
    return screen.queryByRole("button", { name: "Top" });
  }

  function firstRow(): string | null {
    return screen.getAllByRole("listitem")[0]!.textContent;
  }

  /** A list scrolled by one row. `update` gives it a new row that comes first. */
  function scrolledList(selectedKey?: string) {
    const view = render(list(rows, selectedKey));
    const region = scrollable(regionOf(view.container));
    region.scrollTo(ROW_HEIGHT);
    return {
      ...view,
      region,
      update: () => {
        view.rerender(list(added, selectedKey));
      },
    };
  }

  /** A window in the background runs no rendering update, so a scroll of the region fires no `scroll` event. */
  function withoutScrollEvents(element: HTMLElement): void {
    element.scrollTo = ((options: ScrollToOptions) => {
      element.scrollTop = options.top!;
    }) as typeof element.scrollTo;
  }

  /** Gives the element a scroll offset that stays inside its content. A scroll that does not move it fires no event. */
  function clamping(element: HTMLElement) {
    let top = 0;
    const clamp = (value: number) =>
      Math.min(Math.max(value, 0), Math.max(Number.parseFloat(screen.getByRole("list").style.height) - 320, 0));
    Object.defineProperty(element, "scrollTop", {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        top = clamp(value);
      },
    });
    element.scrollTo = ((options: ScrollToOptions) => {
      const next = clamp(options.top!);
      if (next !== top) {
        top = next;
        element.dispatchEvent(new Event("scroll"));
      }
    }) as typeof element.scrollTo;

    return { top: () => top };
  }

  describe("a list at its top", () => {
    it("stays at its top and shows the new rows while the pointer is in the list", () => {
      const { container, rerender } = render(list(rows, "row 2"));
      const region = scrollable(regionOf(container));
      fireEvent.pointerEnter(regionOf(container));

      rerender(list(added, "row 2"));

      expect(region.top()).toBe(0);
      expect(firstRow()).toBe("new 0");
      expect(topButton()).toBeNull();
    });

    it("keeps the rows in view in place while the pointer is in the list when the selected row would not be whole at the top", () => {
      const { container, rerender } = render(list(rows, "row 9"));
      const region = scrollable(regionOf(container));
      fireEvent.pointerEnter(regionOf(container));

      rerender(list(added, "row 9"));

      expect(region.top()).toBe(ROW_HEIGHT);
      expect(topButton()).not.toBeNull();
    });

    it("keeps the rows in view in place while the pointer and a focus with no press are in the list", () => {
      const { container, rerender } = render(list(rows));
      const region = scrollable(regionOf(container));
      fireEvent.pointerEnter(regionOf(container));
      stubFocusVisible(false);
      link("row 5").focus();

      rerender(list(added));

      expect(region.top()).toBe(ROW_HEIGHT);
    });

    it("keeps the rows in view in place when the selected row is whole in view and would not be whole at the top", () => {
      const { container, rerender } = render(list(rows, "row 9"));
      const region = scrollable(regionOf(container));

      rerender(list(added, "row 9"));

      expect(region.top()).toBe(ROW_HEIGHT);
      expect(topButton()).not.toBeNull();
    });

    it("shows the button and counts as scrolled for the next update when the rows that hold their place fire no scroll event", () => {
      const { container, rerender } = render(list(rows, "row 3"));
      const region = scrollable(regionOf(container));
      withoutScrollEvents(regionOf(container));
      stubFocusVisible(false);
      link("row 5").focus();

      rerender(list(added, "row 3"));
      expect(region.top()).toBe(ROW_HEIGHT);
      expect(topButton()).not.toBeNull();

      screen.getByRole("button", { name: "Before" }).focus();
      rerender(list(["new 1", ...added], "row 3"));
      expect(region.top()).toBe(0);
    });

    it("shows no button when the rows that hold their place fit the region, and stays at its top once they do not", () => {
      const few = rows.slice(0, 3);
      const { container, rerender } = render(list(few));
      const region = clamping(regionOf(container));
      stubFocusVisible(false);
      link("row 1").focus();

      rerender(list(["new 0", ...few]));
      expect(region.top()).toBe(0);
      expect(topButton()).toBeNull();

      screen.getByRole("button", { name: "Before" }).focus();
      rerender(list(["new 1", ...added]));
      expect(region.top()).toBe(0);
      expect(firstRow()).toBe("new 1");
    });

    it.each([
      ["no row is selected", added, undefined],
      ["the selected row stays whole in view", added, "row 2"],
      ["the selected row is not whole in view", added, "row 20"],
      ["the selected row leaves the list", ["new 0", ...rows.filter((row) => row !== "row 9")], "row 9"],
    ])("stays at its top and shows the new rows when %s", (_case, items, selectedKey) => {
      const { container, rerender } = render(list(rows, selectedKey));
      const region = scrollable(regionOf(container));

      rerender(list(items, selectedKey));

      expect(region.top()).toBe(0);
      expect(firstRow()).toBe("new 0");
      expect(topButton()).toBeNull();
    });
  });

  describe("a scrolled list", () => {
    it("goes to its top when a new row comes first and the selected row is whole in view, now and at the top", () => {
      const { region, update } = scrolledList("row 3");

      update();

      expect(region.top()).toBe(0);
      expect(firstRow()).toBe("new 0");
      expect(topButton()).toBeNull();
      expect(document.activeElement).toBe(document.body);
    });

    it("is at its top for the next update when the move to the top fires no scroll event", () => {
      const { container, rerender, region, update } = scrolledList("row 3");
      withoutScrollEvents(regionOf(container));

      update();
      expect(region.top()).toBe(0);
      expect(topButton()).toBeNull();

      fireEvent.pointerEnter(regionOf(container));
      rerender(list(["new 1", ...added], "row 3"));
      expect(region.top()).toBe(0);
    });

    it("reads the height of a row that a resize measured before the update", () => {
      const observers = stubResizeObservers();
      const { region, update } = scrolledList("row 8");
      const grown = screen.getByText("row 7").closest("li")!;
      vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(function (this: HTMLElement) {
        return this === grown ? 4 * ROW_HEIGHT : this.tagName === "LI" ? ROW_HEIGHT : Number.parseFloat(this.style.height);
      });

      // "row 8" goes below the view, and the list renders the resize and the update together.
      act(() => {
        observers.report(grown);
        update();
      });

      expect(region.top()).toBe(2 * ROW_HEIGHT);
    });

    it("goes to its top in StrictMode", () => {
      const { container, rerender } = render(list(rows, "row 3"), { reactStrictMode: true });
      const region = scrollable(regionOf(container));
      region.scrollTo(ROW_HEIGHT);

      rerender(list(added, "row 3"));

      expect(region.top()).toBe(0);
      expect(firstRow()).toBe("new 0");
    });

    it("keeps the rows in view in place while the pointer is in the list", () => {
      const { container, rerender, region } = scrolledList("row 3");
      fireEvent.pointerEnter(regionOf(container));

      rerender(list(added, "row 3"));

      expect(region.top()).toBe(2 * ROW_HEIGHT);
    });

    it.each([
      ["no row is selected", added, undefined, 2 * ROW_HEIGHT],
      ["the selected row is not whole in view", added, "row 0", 2 * ROW_HEIGHT],
      ["the selected row would not be whole at the top", added, "row 9", 2 * ROW_HEIGHT],
      ["the selected row leaves the list", ["new 0", ...rows.filter((row) => row !== "row 3")], "row 3", 2 * ROW_HEIGHT],
      ["a row comes at the end", [...rows, "new 0"], "row 3", ROW_HEIGHT],
      ["a row of the list moves to the first place", ["row 5", ...rows.filter((row) => row !== "row 5")], "row 3", 2 * ROW_HEIGHT],
    ])("keeps the rows in view in place when %s", (_case, items, selectedKey, top) => {
      const { rerender, region } = scrolledList(selectedKey);

      rerender(list(items, selectedKey));

      expect(region.top()).toBe(top);
      expect(topButton()).not.toBeNull();
    });
  });

  describe("the inputs that hold the rows in view", () => {
    it("counts the pointer on the button", () => {
      const { region, update } = scrolledList("row 3");
      fireEvent.pointerEnter(topButton()!);

      update();

      expect(region.top()).toBe(2 * ROW_HEIGHT);
    });

    it("counts a keyboard focus on the button", () => {
      const { region, update } = scrolledList("row 3");
      topButton()!.focus();

      update();

      expect(region.top()).toBe(2 * ROW_HEIGHT);
    });

    it.each([true, false])("counts a focus with no press, with :focus-visible %s", (visible) => {
      const { region, update } = scrolledList("row 3");
      stubFocusVisible(visible);
      link("row 3").focus();

      update();

      expect(region.top()).toBe(2 * ROW_HEIGHT);
    });

    it.each([true, false])("does not count a focus that follows a press, with :focus-visible %s, and keeps it", (visible) => {
      const { region, update } = scrolledList("row 3");
      stubFocusVisible(visible);
      fireEvent.pointerDown(link("row 3"));
      link("row 3").focus();

      update();

      expect(region.top()).toBe(0);
      expect(document.activeElement).toBe(link("row 3"));
    });

    it("does not count the focus of a click on a row that the click does not focus", () => {
      const { region, update } = scrolledList("row 3");
      fireEvent.pointerDown(link("row 3"));
      fireEvent.click(link("row 3"));
      expect(document.activeElement).toBe(link("row 3"));

      update();

      expect(region.top()).toBe(0);
    });

    it.each([
      ["a click", (element: HTMLElement) => {
        fireEvent.click(element);
      }],
      ["the exit of the pointer", (element: HTMLElement) => {
        fireEvent.pointerLeave(element);
      }],
    ])("counts a focus after a press that %s ended", (_case, end) => {
      const { container, region, update } = scrolledList("row 3");
      fireEvent.pointerDown(screen.getByRole("list"));
      end(regionOf(container));
      link("row 3").focus();

      update();

      expect(region.top()).toBe(2 * ROW_HEIGHT);
    });

    it("counts a focus with no press that stays active while the window is in the background", () => {
      const { region, update } = scrolledList("row 3");
      link("row 3").focus();
      fireEvent.blur(link("row 3"));

      update();

      expect(region.top()).toBe(2 * ROW_HEIGHT);
    });

    it("keeps the kind of a focus that followed a press when the window comes back from the background", () => {
      const { region, update } = scrolledList("row 3");
      fireEvent.pointerDown(link("row 3"));
      link("row 3").focus();
      fireEvent.blur(link("row 3"));
      fireEvent.focus(link("row 3"));

      update();

      expect(region.top()).toBe(0);
    });

    it("counts a focus with no press on the element that a press focused, after the focus left the list", () => {
      const { region, update } = scrolledList("row 3");
      fireEvent.pointerDown(link("row 3"));
      link("row 3").focus();
      screen.getByRole("button", { name: "Before" }).focus();
      link("row 3").focus();

      update();

      expect(region.top()).toBe(2 * ROW_HEIGHT);
    });

    it("follows the pointer after the button goes away under it", () => {
      const { container, region, rerender, update } = scrolledList("row 3");
      fireEvent.pointerEnter(topButton()!);
      region.scrollTo(0);
      expect(topButton()).toBeNull();

      region.scrollTo(ROW_HEIGHT);
      update();
      expect(region.top()).toBe(2 * ROW_HEIGHT);

      fireEvent.pointerLeave(regionOf(container));
      region.scrollTo(ROW_HEIGHT);
      rerender(list(["new 1", ...added], "row 3"));
      expect(region.top()).toBe(0);
    });
  });

  describe("the button", () => {
    it("shows while the list is not at its top, before the rows in the tab order, over the rows with no height", async () => {
      const user = userEvent.setup();
      const { container } = render(list(rows));
      const region = scrollable(regionOf(container));
      expect(topButton()).toBeNull();

      region.scrollTo(ROW_HEIGHT);

      const wrapper = topButton()!.parentElement!;
      expect(wrapper.nextElementSibling).toBe(screen.getByRole("list"));
      for (const name of ["sticky", "top-2", "z-(--layer-scroll-to-top)", "h-0", "justify-center"]) {
        expect(wrapper.classList.contains(name), name).toBe(true);
      }
      screen.getByRole("button", { name: "Before" }).focus();
      await user.tab();
      expect(document.activeElement).toBe(topButton());
      await user.tab();
      expect(document.activeElement).toBe(link("row 0"));
    });

    it.each([
      { reduce: false, behavior: "smooth" },
      { reduce: true, behavior: "auto" },
    ])("scrolls to the top with behavior $behavior, and focuses the first row once it renders, with no scroll", async ({ reduce, behavior }) => {
      const user = userEvent.setup();
      stubReducedMotion(reduce);
      // The row of the tab stop renders far from the view.
      const { container } = render(rovingList({ preferredKey: "row 300", anchorTop: true, toTop: true }));
      const element = regionOf(container);
      const region = scrollable(element);
      region.scrollTo(8000);
      expect(screen.queryByText("row 0")).toBeNull();
      // The scroll is still on its way.
      const scrollTo = vi.spyOn(element, "scrollTo").mockImplementation(() => {});
      const focus = vi.spyOn(HTMLElement.prototype, "focus");

      await user.click(topButton()!);

      expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 0, behavior });
      expect(document.activeElement).toBe(link("row 0"));
      expect(focus.mock.contexts.at(-1)).toBe(link("row 0"));
      expect(focus).toHaveBeenLastCalledWith({ preventScroll: true });
    });

    it.each([
      ["a press that focuses the button", async (button: HTMLElement) => {
        await userEvent.setup().click(button);
      }],
      ["a press that does not focus the button", async (button: HTMLElement) => {
        fireEvent.pointerDown(button);
        fireEvent.click(button);
      }],
    ])("gives the first row a focus that does not hold the rows after %s", async (_case, press) => {
      const { container, rerender } = render(list(rows));
      const region = scrollable(regionOf(container));
      region.scrollTo(320);

      await press(topButton()!);
      fireEvent.pointerLeave(regionOf(container));
      expect(document.activeElement).toBe(link("row 0"));
      rerender(list(added));

      expect(region.top()).toBe(0);
      expect(firstRow()).toBe("new 0");
    });

    it("gives the first row a focus that holds the rows after the keyboard", async () => {
      const user = userEvent.setup();
      const { container, rerender } = render(list(rows));
      const region = scrollable(regionOf(container));
      region.scrollTo(320);
      topButton()!.focus();

      await user.keyboard("{Enter}");
      expect(document.activeElement).toBe(link("row 0"));
      rerender(list(added));

      expect(region.top()).toBe(ROW_HEIGHT);
    });
  });

  describe("an update while the button scrolls the list to its top", () => {
    /** The pointer stays on the button, and the smooth scroll is on its way, at the offset 160. */
    async function goingToTop() {
      stubReducedMotion(false);
      const view = render(list(rows));
      const element = regionOf(view.container);
      const region = scrollable(element);
      region.scrollTo(320);
      const scrollTo = vi.spyOn(element, "scrollTo").mockImplementation(() => {});
      await userEvent.setup().click(topButton()!);
      region.scrollTo(160);
      return { ...view, element, region, scrollTo };
    }

    it("keeps the offset, so that the scroll goes on", async () => {
      const { rerender, region, scrollTo } = await goingToTop();

      rerender(list(added));

      expect(scrollTo).toHaveBeenCalledExactlyOnceWith({ top: 0, behavior: "smooth" });
      expect(region.top()).toBe(160);
    });

    it("holds the rows in view again once the list is at its top", async () => {
      const { rerender, region, scrollTo } = await goingToTop();
      scrollTo.mockRestore();
      region.scrollTo(0);
      region.scrollTo(160);

      rerender(list(added));

      expect(region.top()).toBe(160 + ROW_HEIGHT);
    });

    it.each([
      ["a wheel", (element: HTMLElement) => {
        fireEvent.wheel(element);
      }],
      ["a key", (element: HTMLElement) => {
        fireEvent.keyDown(element, { key: "PageDown" });
      }],
      ["a press", (element: HTMLElement) => {
        fireEvent.pointerDown(element);
      }],
    ])("holds the rows in view again once the reader takes the scroll with %s", async (_case, take) => {
      const { element, rerender, region, scrollTo } = await goingToTop();
      scrollTo.mockRestore();
      take(element);

      rerender(list(added));

      expect(region.top()).toBe(160 + ROW_HEIGHT);
    });
  });
});

describe("PageVirtualList", () => {
  const LIST_TOP = 200;

  /*
   * The window virtualizer reads the viewport from the window and the list's top
   * from its box. jsdom has no layout, so the box is stubbed as a list 200px down
   * the page that moves up as the page scrolls.
   */
  beforeEach(() => {
    vi.stubGlobal("innerHeight", 320);
    vi.stubGlobal("scrollY", 0);
    placeListAt(LIST_TOP);
  });

  /** Puts the list's top `top` pixels down the page. */
  function placeListAt(top: number) {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      () => ({ top: top - window.scrollY }) as DOMRect,
    );
  }

  function scrollPageTo(y: number) {
    act(() => {
      vi.stubGlobal("scrollY", y);
      window.dispatchEvent(new Event("scroll"));
    });
  }

  /** A list whose row at `at` draws something and holds no item of its own. */
  function decorationAt(at: number) {
    return {
      itemIndex: (_row: string, index: number): number | null => {
        if (index === at) {
          return null;
        }

        return index > at ? index - 1 : index;
      },
      itemCount: rows.length - 1,
    };
  }

  function renderPageRows(
    estimateSize: (row: string, index: number) => number = () => ROW_HEIGHT,
    decoration: ReturnType<typeof decorationAt> | undefined = undefined,
  ) {
    return render(
      <>
        <h2 id="rows-heading">Rows</h2>
        <PageVirtualList
          rows={rows}
          estimateSize={estimateSize}
          getKey={(row) => row}
          renderRow={(row) => row}
          labelledBy="rows-heading"
          gap={8}
          {...decoration}
        />
      </>,
    );
  }

  function positions(): number[] {
    return screen.getAllByRole("listitem").map((row) => Number(row.getAttribute("aria-posinset")));
  }

  it("renders a window of rows, named by the heading, each with its size and position", () => {
    renderPageRows();

    const rendered = within(screen.getByRole("list", { name: "Rows" })).getAllByRole("listitem");
    expect(rendered.length).toBeGreaterThan(0);
    expect(rendered.length).toBeLessThan(rows.length);
    expect(rendered[0]?.getAttribute("aria-setsize")).toBe("500");
    expect(positions()[0]).toBe(1);
    expect(screen.getByText("row 0")).toBeTruthy();
  });

  it("hides a row that holds no item, and counts and numbers the list without it", () => {
    renderPageRows(() => ROW_HEIGHT, decorationAt(2));

    const rendered = [...screen.getByRole("list", { name: "Rows" }).querySelectorAll("li")];
    expect(rendered[2]?.getAttribute("aria-hidden")).toBe("true");
    expect(rendered[2]?.getAttribute("aria-posinset")).toBeNull();
    expect(rendered[0]?.getAttribute("aria-setsize")).toBe("499");
    expect(rendered.slice(0, 5).map((row) => row.getAttribute("data-index"))).toEqual(["0", "1", null, "2", "3"]);
    expect(rendered.slice(0, 5).map((row) => row.getAttribute("aria-posinset"))).toEqual(["1", "2", null, "3", "4"]);
  });

  // The virtualizer reads a measured row back by this attribute, so a row that
  // holds no item has to carry its own index as well as no item index.
  it("numbers every row for the virtualizer, the row that holds no item included", () => {
    renderPageRows(() => ROW_HEIGHT, decorationAt(2));

    const rendered = [...screen.getByRole("list", { name: "Rows" }).querySelectorAll("li")];
    expect(rendered.slice(0, 5).map((row) => row.getAttribute("data-row-index"))).toEqual(["0", "1", "2", "3", "4"]);
  });

  it("hands the virtualizer a row index it can read back off every row it measures", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    renderPageRows(() => ROW_HEIGHT, decorationAt(2));

    expect(warn).not.toHaveBeenCalled();
  });

  it("places each row below the list's top, one gap apart", () => {
    renderPageRows();

    const [first, second] = screen.getAllByRole("listitem");
    expect(first?.style.transform).toBe("translateY(0px)");
    expect(second?.style.transform).toBe(`translateY(${String(ROW_HEIGHT + 8)}px)`);
  });

  // Memoized by the compiler, the component keeps the first window after a scroll.
  it("follows the page scroll", () => {
    renderPageRows();

    scrollPageTo(8000);

    expect(Math.min(...positions())).toBeGreaterThan(100);
    expect(screen.queryByText("row 0")).toBeNull();
  });

  it("sizes a row it has not measured by the estimate for its item", () => {
    const estimateSize = vi.fn((row: string) => (row === "row 499" ? 100 : ROW_HEIGHT));

    renderPageRows(estimateSize);

    expect(estimateSize).toHaveBeenCalledWith("row 499", 499);
    expect(screen.getByRole("list").style.height).toBe(`${String(499 * ROW_HEIGHT + 100 + 499 * 8)}px`);
  });

  it("scrolls the page to the row it is asked to, which then renders", async () => {
    // The page is as tall as the list below its top.
    vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(LIST_TOP + rows.length * (ROW_HEIGHT + 8));
    vi.stubGlobal("scrollTo", ({ top }: ScrollToOptions) => {
      vi.stubGlobal("scrollY", top);
      window.dispatchEvent(new Event("scroll"));
    });
    const list = (scrollToIndex?: number) => (
      <>
        <h2 id="rows-heading">Rows</h2>
        <PageVirtualList
          rows={rows}
          estimateSize={() => ROW_HEIGHT}
          getKey={(row) => row}
          renderRow={(row) => row}
          labelledBy="rows-heading"
          gap={8}
          scrollToIndex={scrollToIndex}
        />
      </>
    );
    const { rerender } = render(list());
    expect(screen.queryByText("row 300")).toBeNull();

    rerender(list(300));

    await vi.waitFor(() => {
      expect(screen.getByText("row 300")).toBeTruthy();
    });
    expect(window.scrollY).toBeGreaterThan(LIST_TOP + 290 * (ROW_HEIGHT + 8));
  });

  it("makes each row a focus target that is not a tab stop", () => {
    renderPageRows();

    expect(screen.getAllByRole("listitem").every((row) => row.tabIndex === -1)).toBe(true);
  });

  it("measures the list's top again when the window is resized", () => {
    renderPageRows();

    // The list moves 8000px further down the page with no render of the list.
    placeListAt(LIST_TOP + 8000);
    act(() => {
      window.dispatchEvent(new Event("resize"));
    });
    scrollPageTo(8000);

    expect(positions()[0]).toBe(1);
  });

  it("measures the list's top again when the body changes size, and stops when unmounted", () => {
    // The virtualizer observes its rows too; only the observer of the body is kept.
    let report = () => {};
    const disconnect = vi.fn();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        callback: () => void;
        body = false;

        constructor(callback: () => void) {
          this.callback = callback;
        }

        observe(target: Element) {
          if (target === document.body) {
            this.body = true;
            report = this.callback;
          }
        }

        unobserve() {}

        disconnect() {
          if (this.body) {
            disconnect();
          }
        }
      },
    );
    const { unmount } = renderPageRows();

    placeListAt(LIST_TOP + 8000);
    act(() => {
      report();
    });
    scrollPageTo(8000);

    expect(positions()[0]).toBe(1);

    unmount();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(() => {
      report();
    }).not.toThrow();
  });
});
