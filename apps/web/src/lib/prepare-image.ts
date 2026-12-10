import { ATTACHMENT_LIMITS, attachmentKind, type AttachmentKind } from "@tasma/protocol";

export type ImageMediaType = Extract<AttachmentKind, { kind: "image" }>["mediaType"];

export type OutputType = "image/png" | "image/jpeg";

export type DecodedImage = { readonly width: number; readonly height: number; close: () => void };

/** The browser calls of the preparation: decode a file, and draw an image at a size and encode it. */
export type ImageCodec = {
  decode: (blob: Blob) => Promise<DecodedImage>;
  encode: (
    image: DecodedImage,
    width: number,
    height: number,
    type: OutputType,
    quality: number | undefined,
  ) => Promise<Blob>;
};

export type PreparedImage = { file: File; mediaType: ImageMediaType };

const LONG_EDGE = 1568;

const LARGEST_SOURCE = 50_000_000;

const JPEG_QUALITIES = [0.85, 0.7, 0.55] as const;

const SHRINK = 0.75;

const SIGNATURE_BYTES = 16;

/** The EXIF segment is one of the first segments of a JPEG, and a segment holds at most 64 KiB. */
const SOURCE_HEAD_BYTES = 128 * 1024;

const EXIF_MARK = [0x45, 0x78, 0x69, 0x66, 0x00, 0x00];

const ORIENTATION_TAG = 0x0112;

const UPRIGHT = 1;

export const BROWSER_CODEC: ImageCodec = {
  decode: (blob) => createImageBitmap(blob, { imageOrientation: "from-image" }),
  encode: (image, width, height, type, quality) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext("2d")!;
    // JPEG has no alpha: transparent pixels become black without a background.
    if (type === "image/jpeg") {
      context.fillStyle = "white";
      context.fillRect(0, 0, width, height);
    }
    context.drawImage(image, 0, 0, width, height);
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => {
        if (blob === null) {
          reject(new Error("The canvas gave no image."));
        } else {
          resolve(blob);
        }
      }, type, quality);
    });
  },
};

/** The name before its extension, and the extension with its dot, or "" when it has none. */
export function nameParts(name: string): [base: string, extension: string] {
  const dot = name.lastIndexOf(".");
  return dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ""];
}

async function headOf(blob: Blob, bytes: number): Promise<Uint8Array> {
  return new Uint8Array(await blob.slice(0, bytes).arrayBuffer());
}

function holds(bytes: Uint8Array, start: readonly number[], at = 0): boolean {
  return start.every((byte, index) => bytes[at + index] === byte);
}

/** The orientation in the first IFD of a TIFF block. A read past the end of the block throws. */
function tiffOrientation(tiff: Uint8Array): number {
  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const little = holds(tiff, [0x49, 0x49]);
  const ifd = view.getUint32(4, little);
  const count = view.getUint16(ifd, little);
  for (let index = 0; index < count; index += 1) {
    const entry = ifd + 2 + index * 12;
    if (view.getUint16(entry, little) === ORIENTATION_TAG) {
      return view.getUint16(entry + 8, little);
    }
  }
  return UPRIGHT;
}

/** The EXIF orientation of a JPEG from its head: upright without one, and for an EXIF segment it cannot read. */
function jpegOrientation(head: Uint8Array): number {
  const view = new DataView(head.buffer, head.byteOffset, head.byteLength);
  // The segments after the start mark, while they are APPn segments.
  for (let at = 2; at + 4 <= head.length && head[at] === 0xff && (head[at + 1]! & 0xf0) === 0xe0;) {
    const end = at + 2 + view.getUint16(at + 2);
    if (head[at + 1] === 0xe1 && holds(head, EXIF_MARK, at + 4)) {
      try {
        return tiffOrientation(head.subarray(at + 4 + EXIF_MARK.length, end));
      } catch {
        return UPRIGHT;
      }
    }
    at = end;
  }
  return UPRIGHT;
}

type Source = {
  /** The accepted image type of the file. */
  mediaType: ImageMediaType | undefined;
  /** A changed image of the file goes as PNG. */
  asPng: boolean;
  /** A JPEG with an EXIF orientation: its bytes show upright only to a reader that applies the tag. */
  turned: boolean;
};

function sourceOf(head: Uint8Array): Source {
  const kind = attachmentKind(head.subarray(0, SIGNATURE_BYTES));
  const mediaType = kind?.kind === "image" ? kind.mediaType : undefined;
  const tiffOrBmp = holds(head, [0x49, 0x49, 0x2a, 0x00])
    || holds(head, [0x4d, 0x4d, 0x00, 0x2a])
    || holds(head, [0x42, 0x4d]);

  return {
    mediaType,
    asPng: mediaType === "image/png" || mediaType === "image/gif" || tiffOrBmp,
    turned: mediaType === "image/jpeg" && jpegOrientation(head) !== UPRIGHT,
  };
}

export type Encoding = { width: number; height: number; type: OutputType; quality: number | undefined };

/** The encodings to try in order, until one fits the image limit. */
function* encodings(width: number, height: number, asPng: boolean): Generator<Encoding, never> {
  yield { width, height, type: asPng ? "image/png" : "image/jpeg", quality: asPng ? undefined : JPEG_QUALITIES[0] };
  let qualities: readonly number[] = asPng ? JPEG_QUALITIES : JPEG_QUALITIES.slice(1);
  let size = { width, height };
  for (;;) {
    for (const quality of qualities) {
      yield { ...size, type: "image/jpeg", quality };
    }
    size = {
      width: Math.max(1, Math.round(size.width * SHRINK)),
      height: Math.max(1, Math.round(size.height * SHRINK)),
    };
    qualities = JPEG_QUALITIES;
  }
}

async function encoded(image: DecodedImage, asPng: boolean, codec: ImageCodec): Promise<Blob> {
  const scale = Math.min(1, LONG_EDGE / Math.max(image.width, image.height));
  const width = Math.max(1, Math.round(image.width * scale));
  const height = Math.max(1, Math.round(image.height * scale));

  const tries = encodings(width, height, asPng);

  for (;;) {
    const { width: w, height: h, type, quality } = tries.next().value;
    const blob = await codec.encode(image, w, h, type, quality);
    if (blob.size <= ATTACHMENT_LIMITS.image) {
      return blob;
    }
  }
}

async function prepared(file: File, image: DecodedImage, codec: ImageCodec): Promise<PreparedImage | undefined> {
  const source = sourceOf(await headOf(file, SOURCE_HEAD_BYTES));

  if (
    source.mediaType !== undefined
    && !source.turned
    && Math.max(image.width, image.height) <= LONG_EDGE
    && file.size <= ATTACHMENT_LIMITS.image
  ) {
    return { file, mediaType: source.mediaType };
  }

  const blob = await encoded(image, source.asPng, codec);
  const kind = attachmentKind(await headOf(blob, SIGNATURE_BYTES));
  if (kind?.kind !== "image") {
    return undefined;
  }
  const name = kind.mediaType === source.mediaType
    ? file.name
    : `${nameParts(file.name)[0]}${kind.mediaType === "image/png" ? ".png" : ".jpg"}`;
  return {
    file: new File([blob], name, { type: kind.mediaType, lastModified: file.lastModified }),
    mediaType: kind.mediaType,
  };
}

/**
 * The image to send for an image file: unchanged when it is of an accepted
 * type and fits the long edge and the image limit, else drawn again within
 * both. Nothing for a file that is too large to read or that cannot be decoded.
 */
export async function prepareImage(file: File, codec: ImageCodec = BROWSER_CODEC): Promise<PreparedImage | undefined> {
  if (file.size > LARGEST_SOURCE) {
    return undefined;
  }
  try {
    const image = await codec.decode(file);
    try {
      return await prepared(file, image, codec);
    } finally {
      image.close();
    }
  } catch {
    return undefined;
  }
}
