// The media type of a picture that the side panel shows, found from the first
// bytes of the file. The name of the file has no effect.

import { attachmentKind } from "@tasma/protocol";

/** Each signature fits in this many bytes. */
export const HEAD_BYTES = 16;

type Signature = { mediaType: string; parts: readonly (readonly [offset: number, bytes: string])[] };

/**
 * The formats that a chat message does not accept. A character is one byte. Each
 * signature has a NUL byte, so no text file matches it.
 */
const SIGNATURES: readonly Signature[] = [
  { mediaType: "image/heic", parts: [[0, "\0"], [4, "ftypheic"]] },
  { mediaType: "image/heic", parts: [[0, "\0"], [4, "ftypheix"]] },
  { mediaType: "image/heic", parts: [[0, "\0"], [4, "ftypmif1"]] },
  { mediaType: "image/avif", parts: [[0, "\0"], [4, "ftypavif"]] },
  { mediaType: "image/avif", parts: [[0, "\0"], [4, "ftypavis"]] },
  { mediaType: "image/tiff", parts: [[0, "II*\0"]] },
  { mediaType: "image/tiff", parts: [[0, "MM\0*"]] },
  { mediaType: "image/bmp", parts: [[0, "BM"], [6, "\0\0\0\0"]] },
  { mediaType: "image/x-icon", parts: [[0, "\0\0\x01\0"]] },
];

/** The media type of the picture that starts with `head`, or `undefined` for each other file. */
export function pictureType(head: Uint8Array): string | undefined {
  const known = attachmentKind(head);
  if (known?.kind === "image") return known.mediaType;
  const text = Buffer.from(head).toString("latin1");
  return SIGNATURES.find(({ parts }) => parts.every(([offset, bytes]) => text.startsWith(bytes, offset)))?.mediaType;
}
