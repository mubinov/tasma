import { act, fireEvent } from "@testing-library/react";
import { onTestFinished, vi } from "vitest";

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

export function endLoad(region: HTMLElement, loaded: boolean): void {
  const picture = loadingPicture(region)!;
  if (loaded) {
    fireEvent.load(picture);
  } else {
    fireEvent.error(picture);
  }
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
