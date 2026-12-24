import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileView, type FileViewProps } from "../../src/components/file-view";
import { codeColorClient } from "../../src/lib/shiki-client";
import { announced, EDGE, LINE, numbered, stubCodeLayout, stubColors } from "../file-view-fixtures";

vi.mock(import("../../src/api/app"), async (importOriginal) => ({ ...(await importOriginal()), appAvailable: () => true }));

let jobs: ReturnType<typeof stubColors>;

beforeEach(() => {
  jobs = stubColors(codeColorClient);
});

afterEach(cleanup);

function setUp(props: Partial<FileViewProps>) {
  stubCodeLayout();
  const view = (changes: Partial<FileViewProps>) => (
    <FileView name="cart.md" text="# Cart" folder="/shop/docs" headingBase={3} {...props} {...changes} />
  );
  const { rerender, container } = render(view({}));
  return {
    container,
    update: (changes: Partial<FileViewProps>) => {
      rerender(view(changes));
    },
  };
}

const source = () => screen.queryByRole("group", { name: "cart.md, source" });
const formatted = () => screen.queryByRole("group", { name: "cart.md, formatted" });

it("shows a code file as source in the language of its name, with no button", () => {
  setUp({ name: "Cart.H", text: "int a;" });

  expect(screen.getByRole("group", { name: "Cart.H, source" }).textContent).toContain("int a;");
  expect(screen.queryByRole("button")).toBeNull();
  expect(jobs).toMatchObject([{ text: "int a;", language: "c" }]);
});

it("shows the colors of a part", () => {
  setUp({ name: "cart.ts", text: "let a" });

  jobs[0]!.send([[{ text: "let", style: { color: "red" } }, { text: " a" }]]);

  expect(screen.getByText("let").style.color).toBe("red");
});

it.each(["cart.md", "CART.MARKDOWN"])("opens %s as formatted text, and asks for no colors", (name) => {
  setUp({ name, text: "# Cart\n\n[rules](rules.md)" });

  const region = screen.getByRole("group", { name: `${name}, formatted` });
  expect(region.tabIndex).toBe(0);
  expect(screen.queryByRole("heading", { level: 3, name: "Cart" })).not.toBeNull();
  expect(screen.getByRole("link", { name: "rules" }).getAttribute("href")).toBe("file:///shop/docs/rules.md");
  expect(jobs).toEqual([]);
});

it("changes the view with one button, which keeps the focus", () => {
  setUp({});
  const button = screen.getByRole("button", { name: "Show source" });
  button.focus();

  fireEvent.click(button);
  expect(source()!.textContent).toContain("# Cart");
  expect(formatted()).toBeNull();
  expect(document.activeElement).toBe(button);
  expect(button.textContent).toBe("Show formatted");

  fireEvent.click(button);
  expect(formatted()).not.toBeNull();
  expect(source()).toBeNull();
  expect(document.activeElement).toBe(button);
});

it("starts each view at the top, and the source with a target at its line with a new jump", async () => {
  setUp({ text: numbered(100), target: { line: 42 } });
  const place = EDGE + 41.5 * LINE - 200;
  expect(source()!.scrollTop).toBe(place);
  source()!.scrollTop = 0;

  fireEvent.click(screen.getByRole("button", { name: "Show formatted" }));
  expect(formatted()!.scrollTop).toBe(0);
  expect(await announced()).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Show source" }));

  expect(source()!.scrollTop).toBe(place);
  expect(await announced()).toHaveLength(2);
});

describe("with a start place", () => {
  const text = numbered(100);
  const start = { scrollTop: 240, scrollLeft: 30, source: false };
  const place = (region: HTMLElement) => [region.scrollTop, region.scrollLeft];

  it("shows the formatted text there, also with a target, and each later view starts as new", async () => {
    setUp({ text, target: { line: 42 }, start });
    expect(place(formatted()!)).toEqual([240, 30]);
    expect(await announced()).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Show source" }));
    expect(place(source()!)).toEqual([EDGE + 41.5 * LINE - 200, 0]);
    expect(await announced()).toEqual(["Line 42 of 100: line 42"]);
    fireEvent.click(screen.getByRole("button", { name: "Show formatted" }));
    expect(place(formatted()!)).toEqual([0, 0]);
  });

  it("shows the source there with no target", () => {
    setUp({ text, start: { ...start, source: true } });
    expect(place(source()!)).toEqual([240, 30]);

    fireEvent.click(screen.getByRole("button", { name: "Show formatted" }));
    fireEvent.click(screen.getByRole("button", { name: "Show source" }));

    expect(place(source()!)).toEqual([0, 0]);
  });

  it("shows a text that is too long for formatted text there as source", () => {
    setUp({ text: "a".repeat(200_001), start });

    expect(place(source()!)).toEqual([240, 30]);
  });

  it("starts at the top when a new text is too long for the formatted text on the page", () => {
    const { update } = setUp({ text, start });

    update({ text: "a".repeat(200_001) });

    expect(place(source()!)).toEqual([0, 0]);
  });
});

it("gives the place and the choice of the view that shows when it leaves", () => {
  const onLeave = vi.fn<NonNullable<FileViewProps["onLeave"]>>();
  const { update } = setUp({ text: numbered(100), onLeave });
  formatted()!.scrollTop = 60;
  update({ target: { line: 42 } });
  source()!.scrollTop = 500;
  source()!.scrollLeft = 20;
  expect(onLeave).not.toHaveBeenCalled();

  cleanup();

  expect(onLeave).toHaveBeenCalledExactlyOnceWith({ scrollTop: 500, scrollLeft: 20, source: true });
});

it("gives the button to the header of the caller, or null when there is none", () => {
  const renderHeader: FileViewProps["renderHeader"] = (button) => <header>{button ?? "no button"}</header>;
  const { update } = setUp({ renderHeader });
  expect(screen.getByRole("button", { name: "Show source" }).parentElement!.tagName).toBe("HEADER");

  update({ name: "cart.ts" });

  expect(screen.queryByText("no button")).not.toBeNull();
});

it("changes to source for a new target, and moves the focus from the formatted text to the source", () => {
  const { update } = setUp({ text: numbered(100) });
  formatted()!.focus();

  update({ target: { line: 42 } });

  expect(document.activeElement).toBe(source());
  expect(source()!.scrollTop).toBe(EDGE + 41.5 * LINE - 200);
});

it("does not change the view when the target goes away, and takes no focus that it did not have", () => {
  const { update } = setUp({ target: { line: 1 } });
  fireEvent.click(screen.getByRole("button", { name: "Show formatted" }));

  update({ target: undefined });
  expect(formatted()).not.toBeNull();
  update({ target: { line: 1 } });

  expect(source()).not.toBeNull();
  expect(document.activeElement).toBe(document.body);
});

it("moves the focus to the formatted text when a new text removes the link that has it", () => {
  const { update } = setUp({ text: "[rules](rules.md)" });
  act(() => {
    screen.getByRole("link", { name: "rules" }).focus();
  });

  update({ text: "No rules" });

  expect(document.activeElement).toBe(formatted());
});

it("shows more than 200,000 characters only as source, and moves the focus from the button that goes away", () => {
  const { update } = setUp({ text: "a".repeat(200_000) });
  screen.getByRole("button", { name: "Show source" }).focus();

  update({ text: "a".repeat(200_001) });
  expect(document.activeElement).toBe(source());
  expect(screen.queryByRole("button")).toBeNull();

  update({ text: "a" });
  expect(document.activeElement).toBe(formatted());
  expect(screen.queryByRole("button", { name: "Show source" })).not.toBeNull();
});

it("shows the metadata at the top as a code block, also when it has a code fence", () => {
  const { container } = setUp({ text: "---\r\ntitle: Cart\r\n````\r\n--- \r\n# Cart" });

  expect(container.querySelector("pre")!.textContent).toBe("title: Cart\n````\n");
  expect(container.querySelector("hr")).toBeNull();
  expect(screen.getAllByRole("heading")).toHaveLength(1);
});
