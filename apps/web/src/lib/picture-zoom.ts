// The calculations of the zoom of a picture. A size is in percent: 100 is the own size of the picture in CSS pixels.

import type { Size } from "./svg-picture";

/** `"fit"` follows the size of the picture area. A number does not. */
export type Zoom = "fit" | number;

const STEPS = [10, 25, 50, 75, 100, 150, 200, 300, 400];
export const LOWEST_STEP = 10;
export const HIGHEST_PERCENT = 400;

/** The largest size at which the whole picture is visible. */
export function fillPercent(picture: Size, area: Size): number {
  return 100 * Math.min(area.width / picture.width, area.height / picture.height);
}

export function fitPercent(picture: Size, area: Size): number {
  return Math.min(100, fillPercent(picture, area));
}

export function lowestPercent(fit: number): number {
  return Math.min(LOWEST_STEP, fit);
}

export function limitedPercent(percent: number, fit: number): number {
  return Math.min(HIGHEST_PERCENT, Math.max(lowestPercent(fit), percent));
}

/** The whole percent at the end of a pinch. The lowest zoom can have a fraction, and stays as it is. */
export function roundedPercent(percent: number, fit: number): number {
  return percent <= lowestPercent(fit) ? lowestPercent(fit) : limitedPercent(Math.round(percent), fit);
}

/** Compares with the whole percent that the user sees, so it skips a step that shows the same number. */
export function nextStep(percent: number, direction: "in" | "out", fit: number): number {
  const seen = Math.round(percent);
  return direction === "in"
    ? STEPS.find((step) => step > seen) ?? HIGHEST_PERCENT
    : STEPS.findLast((step) => step < seen) ?? lowestPercent(fit);
}

/** The lengths of the picture area and of the picture in one direction, in CSS pixels. */
export type Lengths = { area: number; picture: number };

/** The space before a picture that is smaller than the area, which centers it. */
function spaceBefore({ area, picture }: Lengths): number {
  return Math.max(0, (area - picture) / 2);
}

/** The part of the picture under `point`, a place in the area: 0 is the start of the picture and 1 is its end. */
export function partAt(point: number, scroll: number, lengths: Lengths): number {
  return (scroll + point - spaceBefore(lengths)) / lengths.picture;
}

/**
 * The scroll position that puts this part of the picture under `point`. WebKit cuts a fraction, always in the same
 * direction, so it is a whole number.
 */
export function scrollToPart(part: number, point: number, lengths: Lengths): number {
  const scroll = spaceBefore(lengths) + part * lengths.picture - point;
  return Math.round(Math.min(Math.max(0, scroll), Math.max(0, lengths.picture - lengths.area)));
}
