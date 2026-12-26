import { act, fireEvent, screen, within } from "@testing-library/react";
import { onTestFinished, vi } from "vitest";
import type { Size } from "../src/lib/svg-picture";
import type { stubResizeObservers } from "./helpers";

/** The address of an SVG with this text, which has no declaration of its own. */
export function svgAddress(text: string): string {
  return `data:image/svg+xml,${encodeURIComponent(`<?xml version="1.0" encoding="UTF-8"?>${text}`)}`;
}

/** The picture that shows in a region, or null. */
export function shownPicture(region: HTMLElement): HTMLImageElement | null {
  return region.querySelector<HTMLImageElement>("img:not([hidden])");
}

/** The picture that loads out of view, or null. jsdom loads no picture. */
export function loadingPicture(region: HTMLElement): HTMLImageElement | null {
  return region.querySelector<HTMLImageElement>("img[hidden]");
}

/** Ends the running try. `size` is the own size of the picture, which jsdom does not have. */
export function endLoad(region: HTMLElement, loaded: boolean, size: Size = { width: 100, height: 100 }): void {
  const picture = loadingPicture(region)!;
  if (loaded) {
    Object.defineProperty(picture, "naturalWidth", { value: size.width });
    Object.defineProperty(picture, "naturalHeight", { value: size.height });
    fireEvent.load(picture);
  } else {
    fireEvent.error(picture);
  }
}

/** Gives the picture area a size inside its border, and reports it. A panel does this with each new width. */
export function resizeArea(
  region: HTMLElement,
  { width, height }: Size,
  resizes: ReturnType<typeof stubResizeObservers>,
): void {
  Object.defineProperty(region, "clientWidth", { configurable: true, value: width });
  Object.defineProperty(region, "clientHeight", { configurable: true, value: height });
  region.getBoundingClientRect = () => new DOMRect(20, 50, width, height);
  resizes.report(region);
}

/** The bar below the picture, or null. */
export function zoomBar(): HTMLElement | null {
  return screen.queryByRole("group", { name: "Zoom" });
}

export function zoomButton(name: string): HTMLElement {
  return within(zoomBar()!).getByRole("button", { name });
}

/** Sends an event of a pinch, which jsdom does not know. False when a listener prevented its default action. */
export function pinch(
  region: HTMLElement,
  type: "gesturestart" | "gesturechange" | "gestureend",
  scale = 1,
  [clientX, clientY] = [0, 0],
): boolean {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY });
  return fireEvent(region, Object.assign(event, { scale }));
}

type Measure = { src: string; load: (width: number, height: number) => void; fail: () => void };

/** Replaces `Image`, which measures an SVG away from the page, so a test gives each size itself. */
export function stubMeasures(): Measure[] {
  const measures: Measure[] = [];

  class StubImage {
    naturalWidth = 0;
    naturalHeight = 0;
    onload: (() => void) | null = null;
    onerror: (() => void) | null = null;

    set src(src: string) {
      measures.push({
        src,
        load: (width, height) => {
          this.naturalWidth = width;
          this.naturalHeight = height;
          act(() => this.onload?.());
        },
        fail: () => {
          act(() => this.onerror?.());
        },
      });
    }
  }

  const real = globalThis.Image;
  vi.stubGlobal("Image", StubImage);
  onTestFinished(() => {
    vi.stubGlobal("Image", real);
  });
  return measures;
}
