import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FileView, type FileViewProps } from "../../src/components/file-view";
import { codeColorClient } from "../../src/lib/shiki-client";
import { announced, EDGE, LINE, numbered, stubCodeLayout, stubColors } from "../file-view-fixtures";
import {
  endLoad,
  resizeArea,
  shownPicture,
  stubMeasures,
  svgAddress,
  zoomBar,
  zoomButton,
} from "../picture-fixtures";

vi.mock(import("../../src/api/app"), async (importOriginal) => ({ ...(await importOriginal()), appAvailable: () => true }));

let jobs: ReturnType<typeof stubColors>;

beforeEach(() => {
  jobs = stubColors(codeColorClient);
});

afterEach(cleanup);

function setUp(props: Partial<FileViewProps>) {
  const { resizes } = stubCodeLayout();
  const view = (changes: Partial<FileViewProps>) => (
    <FileView name="cart.md" text="# Cart" folder="/shop/docs" headingBase={3} {...props} {...changes} />
  );
  const { rerender, container } = render(view({}));
  return {
    container,
    resizes,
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

describe("an SVG", () => {
  const TEXT = "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"24\" height=\"12\"/>";
  const BROKEN = "icon.svg cannot be shown.";
  const picture = () => screen.queryByRole("group", { name: "icon.svg, picture" });
  const svgSource = () => screen.queryByRole("group", { name: "icon.svg, source" });

  it.each(["icon.svg", "ICON.SVG"])("opens %s as a picture from its text, and puts no part of the text into the page", (name) => {
    const measures = stubMeasures();
    setUp({ name, text: TEXT });
    const region = screen.getByRole("group", { name: `${name}, picture` });
    measures[0]!.load(24, 12);
    endLoad(region, true);

    expect(shownPicture(region)!.getAttribute("src")).toBe(svgAddress(TEXT));
    expect(region.querySelector("svg")).toBeNull();
    expect(jobs).toEqual([]);
  });

  it("changes the view with one button, which keeps the focus", () => {
    stubMeasures();
    setUp({ name: "icon.svg", text: TEXT });
    const button = screen.getByRole("button", { name: "Show source" });
    button.focus();

    fireEvent.click(button);
    expect(svgSource()!.textContent).toContain(TEXT);
    expect(picture()).toBeNull();
    expect(button.textContent).toBe("Show picture");

    fireEvent.click(button);
    expect(picture()).not.toBeNull();
    expect(svgSource()).toBeNull();
    expect(document.activeElement).toBe(button);
  });

  it("opens at a line in the source, and a new line moves the picture and its focus to the source", () => {
    stubMeasures();
    const { update } = setUp({ name: "icon.svg", text: `<svg xmlns="http://www.w3.org/2000/svg">${numbered(100)}</svg>`, target: { line: 42 } });
    expect(svgSource()!.scrollTop).toBe(EDGE + 41.5 * LINE - 200);
    fireEvent.click(screen.getByRole("button", { name: "Show picture" }));
    picture()!.focus();

    update({ target: { line: 42 } });

    expect(svgSource()!.scrollTop).toBe(EDGE + 41.5 * LINE - 200);
    expect(document.activeElement).toBe(svgSource());
  });

  describe("with a zoom", () => {
    /** An SVG of 24 × 12 that shows. */
    function setUpZoom(props: Partial<FileViewProps> = {}) {
      const measures = stubMeasures();
      const view = setUp({ name: "icon.svg", text: TEXT, ...props });
      const load = () => {
        measures.at(-1)!.load(24, 12);
        endLoad(picture()!, true);
        resizeArea(picture()!, { width: 400, height: 300 }, view.resizes);
      };
      load();
      return { ...view, load };
    }
    const width = () => shownPicture(picture()!)!.style.width;
    const show = (view: string) => {
      fireEvent.click(screen.getByRole("button", { name: `Show ${view}` }));
    };

    it("has the bar below the picture and not below the source, and starts at fit after the source", () => {
      const { load } = setUpZoom();
      fireEvent.click(zoomButton("100%"));
      expect(width()).toBe("24px");

      show("source");
      expect(zoomBar()).toBeNull();
      show("picture");
      load();
      expect(zoomButton("Fit").getAttribute("aria-pressed")).toBe("true");
    });

    it("starts at fit after the source also when it had a start place", () => {
      const { load } = setUpZoom({ start: { scrollTop: 6, scrollLeft: 12, source: false, zoom: 400 } });
      expect([width(), picture()!.scrollLeft, picture()!.scrollTop]).toEqual(["96px", 12, 6]);

      show("source");
      show("picture");
      load();
      expect(zoomButton("Fit").getAttribute("aria-pressed")).toBe("true");
      expect(picture()!.scrollTop).toBe(0);
    });

    it("keeps it after a version that is not well-formed and one that is complex", () => {
      const { update, load } = setUpZoom();
      fireEvent.click(zoomButton("100%"));
      for (const text of ["<svg>", "<svg xmlns=\"http://www.w3.org/2000/svg\"><style/></svg>"]) {
        update({ text });
        expect(zoomBar()).toBeNull();
        update({ text: TEXT });
        load();
        expect(width()).toBe("24px");
      }
    });

    it("gives the focus of the bar to the scroll region when the bar leaves", () => {
      const { update, load } = setUpZoom();
      zoomButton("Zoom in").focus();
      update({ text: "<svg>" });
      expect(document.activeElement).toBe(picture());

      update({ text: TEXT });
      load();
      zoomButton("Zoom in").focus();
      update({ target: { line: 1 } });
      expect(document.activeElement).toBe(svgSource());
    });

    it("gives the place of the picture when it leaves, and none for the source", () => {
      const onLeave = vi.fn<NonNullable<FileViewProps["onLeave"]>>();
      setUpZoom({ onLeave });
      fireEvent.click(zoomButton("100%"));
      picture()!.scrollTop = 6;
      fireEvent.scroll(picture()!);
      show("source");
      expect(onLeave).toHaveBeenLastCalledWith({ scrollTop: 6, scrollLeft: 0, source: false, zoom: 100 });

      cleanup();
      expect(onLeave.mock.lastCall).toStrictEqual([{ scrollTop: 0, scrollLeft: 0, source: true, zoom: undefined }]);
    });
  });

  it("starts in the view that the user chose", () => {
    stubMeasures();
    setUp({ name: "icon.svg", text: TEXT, target: { line: 1 }, start: { scrollTop: 0, scrollLeft: 0, source: false } });

    expect(picture()).not.toBeNull();
  });

  it("has a picture for a text that is too long for formatted text", () => {
    setUp({ name: "icon.svg", text: `<svg xmlns="http://www.w3.org/2000/svg"><desc>${"a".repeat(200_001)}</desc></svg>` });

    expect(picture()).not.toBeNull();
  });

  it("that cannot be shown says it one time, still has its source, and says when it shows again", async () => {
    const measures = stubMeasures();
    const { update } = setUp({ name: "icon.svg", text: `${TEXT}\n` });
    measures[0]!.fail();
    expect(picture()!.textContent).toBe(BROKEN);
    expect(await announced()).toEqual([BROKEN]);

    update({ text: `${TEXT}\n\n` });
    measures[1]!.fail();
    expect(await announced()).toEqual([BROKEN]);
    update({ text: TEXT });
    measures[2]!.load(24, 12);
    endLoad(picture()!, true);
    expect(picture()!.textContent).toBe("");
    expect(await announced()).toEqual([BROKEN, "icon.svg can be read again."]);

    fireEvent.click(screen.getByRole("button", { name: "Show source" }));
    expect(svgSource()!.textContent).toContain(TEXT);
  });

  it("that is not well-formed says it, and keeps the words until the next version loads", async () => {
    const measures = stubMeasures();
    const { update } = setUp({ name: "icon.svg", text: "<svg>" });
    expect(picture()!.textContent).toBe(BROKEN);
    expect(measures).toEqual([]);

    update({ text: TEXT });
    expect(picture()!.textContent).toBe(BROKEN);
    measures[0]!.load(24, 12);
    endLoad(picture()!, true);

    expect(picture()!.textContent).toBe("");
    expect(await announced()).toEqual([BROKEN, "icon.svg can be read again."]);
  });

  describe("that is complex", () => {
    const COMPLEX = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 24 12\"><style>path{fill:red}</style></svg>";
    const QUESTION = "icon.svg is complex. Tasma can stop responding while it draws the picture.";
    const drawButton = () => screen.queryByRole("button", { name: "Draw picture" });

    it("is drawn only after the user agrees, and says the question one time", async () => {
      setUp({ name: "icon.svg", text: COMPLEX });
      expect(picture()!.querySelector("p")!.textContent).toBe(QUESTION);
      expect(picture()!.querySelector("img")).toBeNull();

      fireEvent.click(drawButton()!);
      expect(picture()!.textContent).toBe("");
      endLoad(picture()!, true);

      expect(shownPicture(picture()!)!.getAttribute("src")).toBe(svgAddress(COMPLEX));
      expect(shownPicture(picture()!)!.style.aspectRatio).toBe("24 / 12");
      expect(await announced()).toEqual([QUESTION]);
    });

    it("gives the focus of the button to the picture", () => {
      setUp({ name: "icon.svg", text: COMPLEX });
      drawButton()!.focus();

      fireEvent.click(drawButton()!);

      expect(document.activeElement).toBe(picture());
    });

    it("asks again for a new version, in the place of the last picture", async () => {
      const { update } = setUp({ name: "icon.svg", text: COMPLEX });
      fireEvent.click(drawButton()!);
      endLoad(picture()!, true);
      expect(await announced()).toEqual([QUESTION]);

      update({ text: `${COMPLEX}\n` });

      expect(picture()!.querySelector("img")).toBeNull();
      expect(drawButton()).not.toBeNull();
      expect(await announced()).toEqual([QUESTION, QUESTION]);
      update({ text: `${COMPLEX}\n\n` });
      expect(await announced()).toHaveLength(2);
    });

    it("has its source without the draw", () => {
      setUp({ name: "icon.svg", text: COMPLEX });

      fireEvent.click(screen.getByRole("button", { name: "Show source" }));

      expect(svgSource()!.textContent).toContain(COMPLEX);
      expect(drawButton()).toBeNull();
    });

    it("does not ask again after a look at the source", () => {
      setUp({ name: "icon.svg", text: COMPLEX });
      fireEvent.click(drawButton()!);

      fireEvent.click(screen.getByRole("button", { name: "Show source" }));
      fireEvent.click(screen.getByRole("button", { name: "Show picture" }));

      expect(drawButton()).toBeNull();
      expect(picture()!.querySelector("img")).not.toBeNull();
    });

    it("says that it cannot be shown when the draw fails, with no button", async () => {
      setUp({ name: "icon.svg", text: COMPLEX });
      fireEvent.click(drawButton()!);

      endLoad(picture()!, false);

      expect(picture()!.textContent).toBe(BROKEN);
      expect(await announced()).toEqual([QUESTION, BROKEN]);
    });

    it("takes the place of a failure, which does not come back with a simple version", async () => {
      const measures = stubMeasures();
      const { update } = setUp({ name: "icon.svg", text: "<svg>" });

      update({ text: COMPLEX });
      expect(picture()!.querySelector("p")!.textContent).toBe(QUESTION);
      update({ text: TEXT });
      expect(picture()!.textContent).toBe("");
      measures[0]!.load(24, 12);
      endLoad(picture()!, true);

      expect(await announced()).toEqual([BROKEN, QUESTION]);
    });
  });
});
