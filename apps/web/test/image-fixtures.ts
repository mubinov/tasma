import { vi } from "vitest";
import type { DecodedImage, Encoding, ImageCodec } from "../src/lib/prepare-image";

export const PNG_BYTES = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export const JPEG_BYTES = [0xff, 0xd8, 0xff, 0xe0];

export const GIF_BYTES = [...new TextEncoder().encode("GIF89a")];

export const TIFF_BYTES = [0x49, 0x49, 0x2a, 0x00];

export const BMP_BYTES = [0x42, 0x4d, 0x00, 0x00];

/** The start of an HEIC file: a box with no fixed signature, and a NUL byte, so it is no text. */
export const HEIC_BYTES = [0x00, 0x00, 0x00, 0x18, ...new TextEncoder().encode("ftypheic")];

type ExifEntry = { tag: number; value: number };

const ORIENTATION_TAG = 0x0112;

/** The APP0 segment of a JFIF file. */
export const JFIF_SEGMENT = [0xff, 0xe0, 0x00, 0x10, ...new TextEncoder().encode("JFIF"), 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00];

/** An APP1 segment of XMP, which holds no orientation. */
export const XMP_SEGMENT = [0xff, 0xe1, 0x00, 0x09, ...new TextEncoder().encode("http://")];

/** An APP1 segment with a TIFF block whose first IFD holds `entries`, in the byte order of the TIFF. */
export function exifSegment(entries: readonly ExifEntry[], order: "II" | "MM" = "II"): number[] {
  const little = order === "II";
  const tiff = new DataView(new ArrayBuffer(8 + 2 + entries.length * 12 + 4));
  tiff.setUint8(0, order.charCodeAt(0));
  tiff.setUint8(1, order.charCodeAt(1));
  tiff.setUint16(2, 42, little);
  tiff.setUint32(4, 8, little);
  tiff.setUint16(8, entries.length, little);
  entries.forEach(({ tag, value }, index) => {
    const entry = 10 + index * 12;
    tiff.setUint16(entry, tag, little);
    tiff.setUint16(entry + 2, 3, little);
    tiff.setUint32(entry + 4, 1, little);
    tiff.setUint16(entry + 8, value, little);
  });
  const data = [...new TextEncoder().encode("Exif"), 0x00, 0x00, ...new Uint8Array(tiff.buffer)];
  const length = data.length + 2;
  return [0xff, 0xe1, length >> 8, length & 0xff, ...data];
}

export function orientationSegment(orientation: number, order: "II" | "MM" = "II"): number[] {
  return exifSegment([{ tag: ORIENTATION_TAG, value: orientation }], order);
}

/** The start of a JPEG file with the segments, and then the start of a DQT segment. */
export function jpegHead(...segments: readonly (readonly number[])[]): number[] {
  return [0xff, 0xd8, ...segments.flat(), 0xff, 0xdb, 0x00, 0x43];
}

/** A file that starts with `head` and has `size` bytes in all. */
export function fileOf(name: string, head: readonly number[], size = head.length, type = ""): File {
  const bytes = new Uint8Array(Math.max(size, head.length));
  bytes.set(head);
  return new File([bytes], name, { type });
}

/** A file whose `size` says `size`, with few bytes, for a size check that reads nothing. */
export function sizedFile(name: string, head: readonly number[], size: number, type = ""): File {
  const file = fileOf(name, head, head.length, type);
  Object.defineProperty(file, "size", { value: size });
  return file;
}

type Box = { width: number; height: number };

/**
 * A codec over the image files that `image` makes. `outputSize` gives the byte
 * size of each encode; `outputHead` its first bytes, a PNG or a JPEG by default.
 */
export function fakeCodec({
  outputSize = () => 1000,
  outputHead,
}: { outputSize?: (encode: Encoding) => number; outputHead?: (encode: Encoding) => readonly number[] } = {}) {
  const boxes = new WeakMap<Blob, Box>();
  const encodes: Encoding[] = [];
  // The names of the decoded files.
  const decoded: string[] = [];
  const closes = vi.fn();
  let decodeWait: Promise<void> = Promise.resolve();

  const codec: ImageCodec = {
    decode: async (blob) => {
      decoded.push((blob as File).name);
      await decodeWait;
      const box = boxes.get(blob);
      if (box === undefined) {
        throw new Error("The codec cannot read the file.");
      }
      const image: DecodedImage = { ...box, close: closes };
      return image;
    },
    encode: async (_image, width, height, type, quality) => {
      const encode = { width, height, type, quality };
      encodes.push(encode);
      const head = outputHead?.(encode) ?? (type === "image/png" ? PNG_BYTES : JPEG_BYTES);
      return new Blob([fileOf("", head, outputSize(encode))]);
    },
  };

  return {
    codec,
    encodes,
    decoded,
    closes,
    /** A file that the codec decodes to an image of `width` × `height` pixels. */
    image(name: string, head: readonly number[], { width, height, size = head.length, type = "" }: Box & { size?: number; type?: string }): File {
      const file = fileOf(name, head, size, type);
      boxes.set(file, { width, height });
      return file;
    },
    /** Makes each decode wait until `release` runs. */
    holdDecodes(): () => void {
      let release!: () => void;
      decodeWait = new Promise((resolve) => {
        release = resolve;
      });
      return release;
    },
  };
}
