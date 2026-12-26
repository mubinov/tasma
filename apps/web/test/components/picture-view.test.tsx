import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PictureView, type PicturePlace, type PictureViewProps } from "../../src/components/picture-view";
import type { Size } from "../../src/lib/svg-picture";
import { stubResizeObservers } from "../helpers";
import {
  endLoad,
  loadingPicture,
  pinch,
  resizeArea,
  shownPicture,
  stubMeasures,
  svgAddress,
  zoomBar,
  zoomButton,
} from "../picture-fixtures";
import { frame, recordAnnounced } from "../setup/notice-store";

let resizes: ReturnType<typeof stubResizeObservers>;

beforeEach(() => {
  resizes = stubResizeObservers();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const FAILED = "chart.png cannot be shown.";

function setUp(props: Partial<PictureViewProps> = {}) {
  const onEnd = vi.fn<(loaded: boolean) => void>();
  const view = (changes: Partial<PictureViewProps>) => (
    <PictureView name="chart.png" source="/one" words="" onEnd={onEnd} {...props} {...changes} />
  );
  const { rerender } = render(view({}));
  const region = screen.getByRole("group");
  return {
    onEnd,
    region,
    update: (changes: Partial<PictureViewProps>) => {
      rerender(view(changes));
    },
  };
}

const sources = (region: HTMLElement) => [...region.querySelectorAll("img")].map((one) => one.getAttribute("src"));

it("shows the picture when it has loaded, with the names, in an area in the Tab order", () => {
  const { region, onEnd } = setUp();
  expect(region.getAttribute("aria-label")).toBe("chart.png, picture");
  expect(region.tabIndex).toBe(0);
  expect(shownPicture(region)).toBeNull();
  expect(region.textContent).toBe("");
  expect(onEnd).not.toHaveBeenCalled();

  endLoad(region, true);

  const picture = screen.getByRole("img", { name: "chart.png" });
  expect(picture.getAttribute("src")).toBe("/one");
  expect(picture.hasAttribute("role")).toBe(false);
  expect(onEnd.mock.calls).toEqual([[true]]);
});

it("keeps the last picture until the new version has loaded, and shows the element that loaded it", () => {
  const { region, update } = setUp();
  endLoad(region, true);
  const first = shownPicture(region);

  update({ source: "/two" });
  expect(shownPicture(region)).toBe(first);
  const second = loadingPicture(region);
  expect(second!.getAttribute("src")).toBe("/two");

  endLoad(region, true);
  expect(shownPicture(region)).toBe(second);
  expect(sources(region)).toEqual(["/two"]);
});

it("shows the words in the place of a picture that does not load, until a new version loads", () => {
  const { region, update, onEnd } = setUp({ words: FAILED });
  expect(region.textContent).toBe(FAILED);
  endLoad(region, true);
  expect(region.textContent).toBe("");
  update({ source: "/two" });
  endLoad(region, false);
  expect(region.textContent).toBe(FAILED);
  expect(sources(region)).toEqual([]);

  update({ source: "/three" });
  expect(region.textContent).toBe(FAILED);
  endLoad(region, false);
  expect(region.textContent).toBe(FAILED);

  update({ source: "/four" });
  endLoad(region, true);
  expect(region.textContent).toBe("");
  expect(sources(region)).toEqual(["/four"]);
  expect(onEnd.mock.calls).toEqual([[true], [false], [false], [true]]);
});

it("loads the same address again for a new attempt", () => {
  const { region, update } = setUp();
  endLoad(region, false);
  expect(loadingPicture(region)).toBeNull();

  update({ attempt: 1 });
  expect(loadingPicture(region)!.getAttribute("src")).toBe("/one");
  endLoad(region, true);

  expect(region.textContent).toBe("");
  expect(shownPicture(region)).not.toBeNull();
});

it("drops a try that has not ended for a new version", () => {
  const { region, update } = setUp();
  update({ source: "/two" });

  expect(sources(region)).toEqual(["/two"]);
});

describe("an SVG", () => {
  const SRC = svgAddress("<svg/>");
  const OTHER = svgAddress("<svg><g/></svg>");

  it("gets its size from an image that is not on the page", () => {
    const measures = stubMeasures();
    const { region, onEnd } = setUp({ name: "icon.svg", source: SRC, svg: true });
    expect(measures.map(({ src }) => src)).toEqual([SRC]);
    expect(sources(region)).toEqual([]);

    measures[0]!.load(24, 12);
    expect(loadingPicture(region)!.getAttribute("src")).toBe(SRC);
    expect(onEnd).not.toHaveBeenCalled();
    endLoad(region, true);

    expect(shownPicture(region)!.getAttribute("role")).toBe("img");
    expect(shownPicture(region)!.style.aspectRatio).toBe("24 / 12");
    expect(shownPicture(region)!.style.width).toBe("min(24px, 100cqw, 100cqh*2)");
    expect(onEnd.mock.calls).toEqual([[true]]);
  });

  it("loads one time when its size is known", () => {
    const measures = stubMeasures();
    const { region } = setUp({ name: "icon.svg", source: SRC, svg: true, size: { width: 1200, height: 600 } });
    endLoad(region, true);

    expect(measures).toEqual([]);
    expect(shownPicture(region)!.getAttribute("src")).toBe(SRC);
    expect(shownPicture(region)!.style.width).toBe("min(1200px, 100cqw, 100cqh*2)");
  });

  it("ends its try when it cannot be drawn", () => {
    const measures = stubMeasures();
    const { region, onEnd } = setUp({ name: "icon.svg", source: SRC, svg: true });

    measures[0]!.fail();

    expect(sources(region)).toEqual([]);
    expect(onEnd.mock.calls).toEqual([[false]]);
  });

  it("keeps the size of the last picture until the new version has loaded", () => {
    const measures = stubMeasures();
    const { region, update } = setUp({ name: "icon.svg", source: SRC, svg: true, size: { width: 24, height: 12 } });
    endLoad(region, true);

    update({ source: OTHER, size: undefined });
    measures[0]!.load(50, 50);
    expect(shownPicture(region)!.style.aspectRatio).toBe("24 / 12");
    endLoad(region, true);

    expect(shownPicture(region)!.style.aspectRatio).toBe("50 / 50");
  });

  it("takes the end of one measure in StrictMode, where the effect runs twice", () => {
    const measures = stubMeasures();
    const onEnd = vi.fn<(loaded: boolean) => void>();
    render(<StrictMode><PictureView name="icon.svg" source={SRC} svg words="" onEnd={onEnd} /></StrictMode>);
    expect(measures).toHaveLength(2);

    for (const measure of measures) {
      measure.fail();
    }

    expect(onEnd.mock.calls).toEqual([[false]]);
  });
});

it("removes the picture when the file has none, and shows the action below the words", () => {
  const action = <button type="button">Draw picture</button>;
  const { region, update, onEnd } = setUp({ words: FAILED });
  endLoad(region, true);
  update({ source: undefined, action });

  expect(sources(region)).toEqual([]);
  expect(region.textContent).toBe(`${FAILED}Draw picture`);
  expect(zoomBar()).toBeNull();
  expect(onEnd.mock.calls).toEqual([[true]]);

  update({ source: "/two" });
  endLoad(region, true);
  expect(sources(region)).toEqual(["/two"]);
});

describe("the zoom", () => {
  const AREA = { width: 400, height: 300 };
  /** "Fit" is 40% of it, which is 400 × 240. */
  const PICTURE = { width: 1000, height: 600 };

  /** WebKit cuts the fraction of a scroll position, and jsdom keeps it. */
  function cutScroll(region: HTMLElement): void {
    for (const side of ["scrollLeft", "scrollTop"] as const) {
      let position = region[side];
      Object.defineProperty(region, side, {
        get: () => position,
        set: (next: number) => {
          position = Math.trunc(next);
        },
      });
    }
  }

  /** A picture that has loaded in an area of 400 × 300, which is at 20, 50 in the window. */
  function setUpZoom({ picture = PICTURE, ...props }: Partial<PictureViewProps> & { picture?: Size } = {}) {
    const spoken = recordAnnounced();
    const view = setUp(props);
    const { region } = view;
    cutScroll(region);
    endLoad(region, true, picture);
    resizeArea(region, AREA, resizes);
    return {
      ...view,
      spoken,
      resize: (size: Size) => {
        resizeArea(region, size, resizes);
      },
    };
  }

  const percentage = () => /^Zoom(\d+%)/.exec(zoomBar()!.textContent)![1];
  const width = (region: HTMLElement) => shownPicture(region)!.style.width;
  const pressed = () => ["Fit", "100%"].filter((name) => zoomButton(name).getAttribute("aria-pressed") === "true");
  const atLimit = (name: string) => zoomButton(name).getAttribute("aria-disabled") === "true";

  function press(...names: string[]): void {
    for (const name of names) {
      fireEvent.click(zoomButton(name));
    }
  }

  /** The user moves the picture in its area. */
  function scroll(region: HTMLElement, left: number, top: number): void {
    region.scrollLeft = left;
    region.scrollTop = top;
    fireEvent.scroll(region);
  }

  const place = (region: HTMLElement) => [region.scrollLeft, region.scrollTop];

  it("has a bar only while a picture shows", () => {
    const { region, update } = setUp({ words: FAILED });
    expect(zoomBar()).toBeNull();
    endLoad(region, true);
    expect(zoomBar()).not.toBeNull();

    update({ source: "/two" });
    expect(zoomBar()).not.toBeNull();
    endLoad(region, false);
    expect(zoomBar()).toBeNull();

    update({ source: "/three" });
    expect(zoomBar()).toBeNull();
    endLoad(region, true);
    expect(zoomBar()).not.toBeNull();
  });

  it("has the area and then the four buttons in the Tab order", async () => {
    const { region } = setUpZoom();
    const user = userEvent.setup();
    const order = [region, ...["Zoom out", "Zoom in", "Fit", "100%"].map(zoomButton)];

    for (const element of order) {
      await user.tab();
      expect(document.activeElement).toBe(element);
    }
  });

  it("shows the name of an icon button in a tooltip", async () => {
    setUpZoom();
    const user = userEvent.setup();
    await user.hover(zoomButton("Zoom in"));

    expect(await screen.findByText("Zoom in")).toBeTruthy();
  });

  it("starts at fit, and goes to the next step with each button", () => {
    const { region } = setUpZoom();
    expect([percentage(), width(region), pressed()]).toEqual(["40%", `min(1000px, 100cqw, 100cqh*${String(1000 / 600)})`, ["Fit"]]);

    press("Zoom in");
    expect([percentage(), width(region), pressed()]).toEqual(["50%", "500px", []]);
    press("Zoom in", "Zoom in");
    expect([percentage(), width(region), pressed()]).toEqual(["100%", "1000px", ["100%"]]);
    press("Zoom out");
    expect([percentage(), width(region), pressed()]).toEqual(["75%", "750px", []]);
    press("100%");
    expect([percentage(), width(region), pressed()]).toEqual(["100%", "1000px", ["100%"]]);
    press("Fit");
    expect([percentage(), pressed()]).toEqual(["40%", ["Fit"]]);
    press("Zoom out");
    expect([percentage(), width(region), pressed()]).toEqual(["25%", "250px", []]);
  });

  it("does not mark 100% for a small picture at fit, which shows at 100%", () => {
    setUpZoom({ picture: { width: 24, height: 24 } });
    expect([percentage(), pressed()]).toEqual(["100%", ["Fit"]]);

    press("100%");
    expect([percentage(), pressed()]).toEqual(["100%", ["100%"]]);
  });

  it("follows the size of the area only at fit, and does not announce it", async () => {
    const { region, resize, spoken } = setUpZoom();
    resize({ width: 800, height: 300 });
    expect(percentage()).toBe("50%");

    press("100%");
    await frame();
    resize({ width: 200, height: 300 });
    await frame();
    expect([percentage(), width(region)]).toEqual(["100%", "1000px"]);
    expect(spoken).toEqual(["Zoom 100%"]);
    press("Fit");
    expect(percentage()).toBe("20%");
  });

  it("can scroll only a picture that is larger than the area, and the words", () => {
    const { region, resize, update } = setUpZoom({ picture: { width: 200, height: 150 } });
    const scrolls = () => region.classList.contains("overflow-auto");
    expect(scrolls()).toBe(false);

    press("Zoom in", "Zoom in");
    expect([percentage(), scrolls()]).toEqual(["200%", false]);
    press("Zoom in");
    expect([percentage(), scrolls()]).toEqual(["300%", true]);

    resize({ width: 700, height: 440 });
    expect(scrolls()).toBe(true);
    resize({ width: 600, height: 450 });
    expect(scrolls()).toBe(false);

    press("Fit");
    update({ source: "/two" });
    endLoad(region, false);
    expect(scrolls()).toBe(true);
  });

  it("stops at each limit, where the button keeps the focus and a press does nothing", async () => {
    const { region, spoken } = setUpZoom();
    expect([atLimit("Zoom in"), atLimit("Zoom out")]).toEqual([false, false]);

    zoomButton("Zoom in").focus();
    press("100%", "Zoom in", "Zoom in", "Zoom in", "Zoom in");
    await frame();
    expect([percentage(), atLimit("Zoom in"), atLimit("Zoom out")]).toEqual(["400%", true, false]);
    spoken.length = 0;
    press("Zoom in");
    await frame();
    expect([width(region), document.activeElement, spoken]).toEqual(["4000px", zoomButton("Zoom in"), []]);

    zoomButton("Zoom out").focus();
    press("Fit", "Zoom out", "Zoom out");
    await frame();
    expect([percentage(), atLimit("Zoom in"), atLimit("Zoom out")]).toEqual(["10%", false, true]);
    spoken.length = 0;
    press("Zoom out");
    await frame();
    expect([width(region), document.activeElement, spoken]).toEqual(["100px", zoomButton("Zoom out"), []]);
  });

  it("has the size of fit as the lowest zoom when it is lower than 10%", () => {
    const { region } = setUpZoom({ picture: { width: 10_000, height: 100 } });
    expect([percentage(), atLimit("Zoom out")]).toEqual(["4%", true]);

    press("Zoom in");
    expect([percentage(), atLimit("Zoom out")]).toEqual(["10%", false]);
    press("Zoom out");
    expect([percentage(), atLimit("Zoom out"), pressed()]).toEqual(["4%", true, []]);
    expect(width(region)).toBe("max(400px, min(1000px, 100cqw, 100cqh*100))");
  });

  it("announces the zoom after each press", async () => {
    const { spoken } = setUpZoom();
    for (const name of ["Zoom in", "Zoom out", "100%", "Fit"]) {
      press(name);
      await frame();
    }

    expect(spoken).toEqual(["Zoom 50%", "Zoom 25%", "Zoom 100%", "Zoom 40%, fit"]);
  });

  it("keeps the center of the visible area in its place for a press", () => {
    const { region } = setUpZoom();
    press("100%");
    expect(place(region)).toEqual([300, 150]);

    scroll(region, 100, 50);
    // The center is at 300, 200 in the picture, and then at 600, 400.
    press("Zoom in", "Zoom in");
    expect(place(region)).toEqual([400, 250]);
    press("Zoom out", "Zoom out", "Zoom out", "Zoom out", "Zoom out");
    expect([percentage(), ...place(region)]).toEqual(["25%", 0, 0]);
  });

  it("does not move the picture with each press in and out", () => {
    const { region, resize } = setUpZoom();
    resize({ width: 401, height: 301 });
    press("100%");
    scroll(region, 100, 50);
    for (let round = 0; round < 20; round++) {
      press("Zoom in", "Zoom out");
    }

    expect([percentage(), ...place(region)]).toEqual(["100%", 100, 50]);
  });

  it("is not below the lowest zoom when a new version or another panel makes the size of fit larger", () => {
    const { region, update, resize } = setUpZoom({ picture: { width: 100, height: 6000 } });
    press("Zoom in", "Zoom out");
    expect([percentage(), atLimit("Zoom out"), pressed()]).toEqual(["5%", true, []]);
    expect(width(region)).toBe(`max(5px, min(10px, 100cqw, 100cqh*${String(100 / 6000)}))`);

    resize({ width: 400, height: 420 });
    expect([percentage(), atLimit("Zoom out")]).toEqual(["7%", true]);

    update({ source: "/two" });
    endLoad(region, true, { width: 100, height: 600 });
    expect([percentage(), atLimit("Zoom out"), pressed()]).toEqual(["10%", true, []]);
    pinch(region, "gesturestart");
    pinch(region, "gesturechange", 1.5);
    expect(percentage()).toBe("15%");
  });

  describe("with a pinch", () => {
    it("keeps the point under the pointer in its place, and announces only the end", async () => {
      const { region, spoken } = setUpZoom();
      press("100%");
      scroll(region, 100, 50);
      await frame();
      spoken.length = 0;

      expect(pinch(region, "gesturestart", 1, [120, 250])).toBe(false);
      // The pointer is at 100, 200 in the area, which is 200, 250 in the picture.
      expect(pinch(region, "gesturechange", 1.5, [120, 250])).toBe(false);
      expect([percentage(), width(region), ...place(region)]).toEqual(["150%", "1500px", 200, 175]);
      pinch(region, "gesturechange", 2, [120, 250]);
      expect([percentage(), ...place(region)]).toEqual(["200%", 300, 300]);
      await frame();
      expect(spoken).toEqual([]);

      expect(pinch(region, "gestureend", 2, [120, 250])).toBe(false);
      await frame();
      expect([percentage(), ...place(region)]).toEqual(["200%", 300, 300]);
      expect(spoken).toEqual(["Zoom 200%"]);
    });

    it("keeps the point in its place through many small events", () => {
      const { region } = setUpZoom();
      // The pointer is at 100, 90 in the area. The picture is 30 px from its top, so this is 100, 60 in the picture.
      const pointer: [number, number] = [120, 140];
      pinch(region, "gesturestart", 1, pointer);
      for (let event = 1; event <= 120; event++) {
        pinch(region, "gesturechange", 1 + event / 80, pointer);
      }

      expect([percentage(), ...place(region)]).toEqual(["100%", 150, 60]);
      pinch(region, "gestureend", 2.5, pointer);
      expect([percentage(), ...place(region)]).toEqual(["100%", 150, 60]);
    });

    it("takes each value from the size of fit, and a whole percent at the end", async () => {
      const { region, spoken } = setUpZoom();
      pinch(region, "gesturestart");
      pinch(region, "gesturechange", 1.511);
      expect([percentage(), width(region), pressed()]).toEqual(["60%", "604.4px", []]);

      pinch(region, "gestureend", 1.511);
      await frame();
      expect([percentage(), width(region)]).toEqual(["60%", "600px"]);
      expect(spoken).toEqual(["Zoom 60%"]);
    });

    it("stops at both limits, and keeps a limit that is not a whole percent", async () => {
      const { region, spoken } = setUpZoom({ picture: { width: 12_000, height: 100 } });
      pinch(region, "gesturestart");
      pinch(region, "gesturechange", 1000);
      pinch(region, "gestureend", 1000);
      await frame();
      expect([percentage(), atLimit("Zoom in")]).toEqual(["400%", true]);

      pinch(region, "gesturestart");
      pinch(region, "gesturechange", 0.0001);
      pinch(region, "gestureend", 0.0001);
      await frame();
      expect([percentage(), atLimit("Zoom out")]).toEqual(["3%", true]);
      expect(Number.parseFloat(width(region).replace("max(", ""))).toBeCloseTo(400);
      expect(spoken).toEqual(["Zoom 400%", "Zoom 3%"]);
    });

    it("stays at fit for a turn of two fingers, which has the scale 1", () => {
      const { region, resize } = setUpZoom();
      pinch(region, "gesturestart");
      pinch(region, "gesturechange");
      pinch(region, "gestureend");
      expect(pressed()).toEqual(["Fit"]);

      resize({ width: 200, height: 300 });
      expect(percentage()).toBe("20%");
    });

    it("does nothing when it began before the picture showed, and with no picture", () => {
      const { region, update } = setUp();
      expect(pinch(region, "gesturestart")).toBe(true);
      endLoad(region, true, PICTURE);
      resizeArea(region, AREA, resizes);
      expect(pinch(region, "gesturechange", 2)).toBe(false);
      expect(pinch(region, "gestureend", 2)).toBe(false);
      expect([percentage(), pressed()]).toEqual(["40%", ["Fit"]]);

      update({ source: "/two" });
      endLoad(region, false);
      expect(pinch(region, "gesturechange", 2)).toBe(true);
    });
  });

  describe("and the place", () => {
    it("stay for a new version, also after one that did not load", () => {
      const { region, update } = setUpZoom();
      press("Zoom in", "Zoom in", "Zoom in");
      scroll(region, 120, 60);
      update({ source: "/two" });
      endLoad(region, true, PICTURE);
      expect([percentage(), ...place(region)]).toEqual(["100%", 120, 60]);

      update({ source: "/three" });
      endLoad(region, false);
      // The area has nothing to scroll now.
      scroll(region, 0, 0);
      update({ source: "/four" });
      endLoad(region, true, PICTURE);
      expect([percentage(), width(region), ...place(region)]).toEqual(["100%", "1000px", 120, 60]);
    });

    it("start at the given ones when the picture has loaded, and come back at the end", () => {
      const onLeave = vi.fn<(place: PicturePlace) => void>();
      const { region } = setUp({ start: { scrollTop: 60, scrollLeft: 120, zoom: 150 }, onLeave });
      expect(place(region)).toEqual([0, 0]);
      endLoad(region, true, PICTURE);
      expect([percentage(), width(region), ...place(region)]).toEqual(["150%", "1500px", 120, 60]);
      scroll(region, 200, 80);
      expect(onLeave).not.toHaveBeenCalled();

      cleanup();
      expect(onLeave.mock.calls).toEqual([[{ scrollTop: 80, scrollLeft: 200, zoom: 150 }]]);
    });

    it("are the given ones when the view leaves before the picture has loaded", () => {
      const onLeave = vi.fn<(place: PicturePlace) => void>();
      const start = { scrollTop: 60, scrollLeft: 120, zoom: 150 };
      setUp({ start, onLeave });

      cleanup();
      expect(onLeave.mock.calls).toEqual([[start]]);
    });
  });

  it("of an SVG with only a viewBox has the same 100% after each change", () => {
    const measures = stubMeasures();
    const { region } = setUp({ name: "icon.svg", source: svgAddress("<svg viewBox=\"0 0 24 12\"/>"), svg: true });
    measures[0]!.load(24, 12);
    // WebKit gives the shown size here.
    endLoad(region, true, { width: 300, height: 150 });
    resizeArea(region, AREA, resizes);
    press("100%");
    expect(width(region)).toBe("24px");

    press("Zoom in", "Zoom in", "Zoom out", "Fit", "100%");
    expect([percentage(), width(region)]).toEqual(["100%", "24px"]);
    expect(measures).toHaveLength(1);
  });
});
