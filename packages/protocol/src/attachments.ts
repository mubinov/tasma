// The kinds of file that a chat message can carry, and their size limits, so
// the board and the daemon can share one rule.
//
// The package compiles with no DOM and no Node types, so `TextDecoder` is not
// reachable and the UTF-8 check is written here.

export type AttachmentKind
  = | { kind: "image"; mediaType: "image/png" | "image/jpeg" | "image/gif" | "image/webp" }
    | { kind: "text"; mediaType: "text/plain" };

type ImageType = Extract<AttachmentKind, { kind: "image" }>["mediaType"];

/**
 * `count` is the most files of one message. The other values are in bytes: the
 * largest image, the largest text file, and the largest sum of the files of one
 * message.
 */
export const ATTACHMENT_LIMITS = { image: 3_932_160, text: 5_000_000, message: 20_000_000, count: 100 } as const;

function ascii(text: string): number[] {
  return [...text].map((character) => character.charCodeAt(0));
}

/** Each image type with the bytes it starts with, as pairs of an offset and the bytes there. */
const SIGNATURES: readonly { mediaType: ImageType; parts: readonly [number, readonly number[]][] }[] = [
  { mediaType: "image/png", parts: [[0, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]]] },
  { mediaType: "image/jpeg", parts: [[0, [0xff, 0xd8, 0xff]]] },
  { mediaType: "image/gif", parts: [[0, ascii("GIF87a")]] },
  { mediaType: "image/gif", parts: [[0, ascii("GIF89a")]] },
  { mediaType: "image/webp", parts: [[0, ascii("RIFF")], [8, ascii("WEBP")]] },
];

function holds(bytes: Uint8Array, offset: number, part: readonly number[]): boolean {
  return part.every((byte, index) => bytes[offset + index] === byte);
}

/**
 * The length of a UTF-8 sequence that starts with `lead`, and the range of its
 * second byte, by table 3-7 of the Unicode standard. The narrow ranges after
 * E0, ED, F0 and F4 refuse the overlong forms, the surrogates and the code
 * points above U+10FFFF.
 */
function sequenceOf(lead: number): readonly [length: number, low: number, high: number] | undefined {
  if (lead >= 0xc2 && lead <= 0xdf) return [2, 0x80, 0xbf];
  if (lead === 0xe0) return [3, 0xa0, 0xbf];
  if (lead === 0xed) return [3, 0x80, 0x9f];
  if (lead >= 0xe1 && lead <= 0xef) return [3, 0x80, 0xbf];
  if (lead === 0xf0) return [4, 0x90, 0xbf];
  if (lead === 0xf4) return [4, 0x80, 0x8f];
  if (lead >= 0xf1 && lead <= 0xf3) return [4, 0x80, 0xbf];
  return undefined;
}

/** Well-formed UTF-8 by the rule of `TextDecoder("utf-8", { fatal: true })`, with no NUL byte. */
function isText(bytes: Uint8Array): boolean {
  let index = 0;
  while (index < bytes.length) {
    const lead = bytes[index]!;
    if (lead === 0) return false;
    if (lead < 0x80) {
      index++;
      continue;
    }
    const sequence = sequenceOf(lead);
    if (sequence === undefined) return false;
    const [length, low, high] = sequence;
    if (index + length > bytes.length) return false;
    const second = bytes[index + 1]!;
    if (second < low || second > high) return false;
    for (let offset = 2; offset < length; offset++) {
      const next = bytes[index + offset]!;
      if (next < 0x80 || next > 0xbf) return false;
    }
    index += length;
  }
  return true;
}

/** The kind of a file, found from its bytes alone, or `undefined` for a file of no accepted kind. */
export function attachmentKind(bytes: Uint8Array): AttachmentKind | undefined {
  for (const { mediaType, parts } of SIGNATURES) {
    if (parts.every(([offset, part]) => holds(bytes, offset, part))) return { kind: "image", mediaType };
  }
  return isText(bytes) ? { kind: "text", mediaType: "text/plain" } : undefined;
}
