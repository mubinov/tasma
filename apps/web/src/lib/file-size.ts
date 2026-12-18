import type { AttachmentKind } from "@tasma/protocol";

/** The size in tenths of the unit, rounded up, with no `.0`. */
function inTenths(bytes: number, unit: number, name: string): string {
  const count = Math.ceil(bytes / (unit / 10));
  const tenth = count % 10;

  return `${String(Math.floor(count / 10))}${tenth === 0 ? "" : `.${String(tenth)}`} ${name}`;
}

/**
 * A size in decimal units, always rounded up, so a file over a limit never
 * shows the limit as its size. A value that rounds up to 1,000 of its unit
 * takes the next unit.
 */
export function fileSize(bytes: number): string {
  if (bytes < 1_000) {
    return `${String(bytes)} ${bytes === 1 ? "byte" : "bytes"}`;
  }
  if (bytes <= 999_000) {
    return `${String(Math.ceil(bytes / 1_000))} KB`;
  }
  return bytes <= 999_900_000 ? inTenths(bytes, 1_000_000, "MB") : inTenths(bytes, 1_000_000_000, "GB");
}

const KIND_WORDS = { image: "Image", text: "Text" } as const;

/** `<Kind> · <size>`, or `<Kind> · not available` for a stored file that is missing. */
export function fileMeta(kind: AttachmentKind["kind"], size: number | "missing"): string {
  return `${KIND_WORDS[kind]} · ${size === "missing" ? "not available" : fileSize(size)}`;
}
