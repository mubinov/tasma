import { cleanup, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PictureView, type PictureViewProps } from "../../src/components/picture-view";
import { endLoad, loadingPicture, shownPicture, stubMeasures, svgAddress } from "../picture-fixtures";

afterEach(cleanup);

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

it("shows the picture when it has loaded, with the names, and out of the Tab order", () => {
  const { region, onEnd } = setUp();
  expect(region.getAttribute("aria-label")).toBe("chart.png, picture");
  expect(region.tabIndex).toBe(-1);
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
