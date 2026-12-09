import { describe, expect, it } from "vitest";
import { ATTACHMENT_LIMITS, attachmentKind } from "@tasma/protocol";

function bytes(...values: number[]): Uint8Array {
  return Uint8Array.from(values);
}

function ascii(text: string): number[] {
  return [...text].map((character) => character.charCodeAt(0));
}

function utf8(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

/** The answer of the rule that the kind check repeats for text: a fatal decoder, and no NUL byte. */
function decodesAsText(input: Uint8Array): boolean {
  if (input.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(input);
    return true;
  } catch {
    return false;
  }
}

function isText(input: Uint8Array): boolean {
  return attachmentKind(input)?.kind === "text";
}

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const WEBP = [...ascii("RIFF"), 0x24, 0x00, 0x00, 0x00, ...ascii("WEBP")];

describe("the limits of attachments", () => {
  it("states the limits of an image, a text file and the files of one message, and the most files of one message", () => {
    expect(ATTACHMENT_LIMITS).toEqual({ image: 3_932_160, text: 5_000_000, message: 20_000_000, count: 100 });
  });
});

describe("the kind of an attachment", () => {
  it.each([
    ["PNG", PNG, "image/png"],
    ["JPEG", [0xff, 0xd8, 0xff], "image/jpeg"],
    ["GIF87a", ascii("GIF87a"), "image/gif"],
    ["GIF89a", ascii("GIF89a"), "image/gif"],
    ["WebP", WEBP, "image/webp"],
  ])("finds a %s image by its first bytes alone", (_name, signature, mediaType) => {
    expect(attachmentKind(bytes(...signature))).toEqual({ kind: "image", mediaType });
    expect(attachmentKind(bytes(...signature, 0x00, 0xff, 0x10))).toEqual({ kind: "image", mediaType });
  });

  it.each([
    ["a PNG signature with its last byte missing", PNG.slice(0, 7)],
    ["a JPEG signature with its last byte missing", [0xff, 0xd8]],
    ["a GIF signature of an unknown version", ascii("GIF88a")],
    ["RIFF with no WEBP", [...ascii("RIFF"), 0x24, 0x00, 0x00, 0x00]],
    ["RIFF with another form type", [...ascii("RIFF"), 0x24, 0x00, 0x00, 0x00, ...ascii("WAVE")]],
  ])("does not take %s for an image", (_name, values) => {
    expect(attachmentKind(bytes(...values))?.kind).not.toBe("image");
  });

  it.each([
    ["ASCII text", utf8("Plan the spring release.\n")],
    ["text with characters of two, three and four bytes", utf8("Größe — 漢字 𝄞\n")],
    ["text that starts with a UTF-8 BOM", bytes(0xef, 0xbb, 0xbf, ...ascii("notes"))],
    ["an empty file", bytes()],
  ])("takes %s for text", (_name, input) => {
    expect(attachmentKind(input)).toEqual({ kind: "text", mediaType: "text/plain" });
  });

  it.each([
    ["a file with a NUL byte", bytes(...ascii("one"), 0x00, ...ascii("two"))],
    ["a UTF-16 file with a little-endian BOM", bytes(0xff, 0xfe, 0x61, 0x00, 0x62, 0x00)],
    ["a UTF-16 file with a big-endian BOM", bytes(0xfe, 0xff, 0x00, 0x61, 0x00, 0x62)],
    // The binary comment line after the header, `%âãÏÓ` in Latin-1, is no UTF-8.
    ["a PDF", bytes(...ascii("%PDF-1.7\n%"), 0xe2, 0xe3, 0xcf, 0xd3, ...ascii("\n1 0 obj\n"))],
  ])("refuses %s", (_name, input) => {
    expect(attachmentKind(input)).toBeUndefined();
  });

  it("takes a PDF of ASCII bytes only for text", () => {
    expect(isText(utf8("%PDF-1.4\n1 0 obj\n<< >>\nendobj\n"))).toBe(true);
  });
});

describe("the UTF-8 rule of the kind check", () => {
  it.each([
    ["the overlong form of two bytes", [0xc0, 0xaf]],
    ["the overlong form of two bytes with the lead C1", [0xc1, 0xbf]],
    ["the overlong form of three bytes", [0xe0, 0x80, 0xaf]],
    ["the overlong form of three bytes at its top", [0xe0, 0x9f, 0xbf]],
    ["the overlong form of four bytes", [0xf0, 0x80, 0x80, 0xaf]],
    ["the overlong form of four bytes at its top", [0xf0, 0x8f, 0xbf, 0xbf]],
    ["the first high surrogate", [0xed, 0xa0, 0x80]],
    ["the last low surrogate", [0xed, 0xbf, 0xbf]],
    ["the last character before the surrogates", [0xed, 0x9f, 0xbf]],
    ["the first character after the surrogates", [0xee, 0x80, 0x80]],
    ["U+FFFF", [0xef, 0xbf, 0xbf]],
    ["U+10000", [0xf0, 0x90, 0x80, 0x80]],
    ["U+10FFFF", [0xf4, 0x8f, 0xbf, 0xbf]],
    ["U+110000", [0xf4, 0x90, 0x80, 0x80]],
    ["the lead F5", [0xf5, 0x80, 0x80, 0x80]],
    ["the lead FF", [0xff]],
    ["a continuation byte with no lead", [0x80]],
    ["a sequence of two bytes cut at the end", [0x61, 0xc3]],
    ["a sequence of three bytes cut at the end", [0x61, 0xe2, 0x82]],
    ["a sequence of four bytes cut at the end", [0x61, 0xf0, 0x9f, 0x98]],
    ["a lead of two bytes with no continuation", [0xc3, 0x61]],
    ["a lead of three bytes with no continuation", [0xe2, 0x61, 0x61]],
    ["a lead of four bytes with no continuation", [0xf0, 0x61, 0x61, 0x61]],
    ["a third byte that is no continuation", [0xe2, 0x82, 0x61]],
    ["a fourth byte that is no continuation", [0xf0, 0x9f, 0x98, 0x61]],
    ["DEL and the last character of one byte", [0x7f]],
  ])("answers as a fatal decoder for %s", (_name, values) => {
    const input = bytes(...values);

    expect(isText(input)).toBe(decodesAsText(input));
  });

  it("answers as a fatal decoder for every lead byte with no continuation", () => {
    for (let lead = 0x01; lead <= 0xff; lead++) {
      for (const input of [bytes(lead), bytes(lead, 0x41)]) {
        expect(isText(input), `the lead ${lead.toString(16)}`).toBe(decodesAsText(input));
      }
    }
  });

  it("answers as a fatal decoder for random bytes", () => {
    // Bytes at the edges of the ranges of table 3-7, so the random inputs reach each of them.
    const edges = [0x00, 0x41, 0x7f, 0x80, 0x8f, 0x90, 0x9f, 0xa0, 0xbf, 0xc0, 0xc1, 0xc2, 0xdf, 0xe0, 0xe1, 0xec, 0xed,
      0xee, 0xef, 0xf0, 0xf1, 0xf3, 0xf4, 0xf5, 0xff];
    let seed = 0x2545f491;
    const next = (): number => {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      return seed >>> 0;
    };
    let texts = 0;

    for (let round = 0; round < 20_000; round++) {
      const length = next() % 9;
      const values = Array.from({ length }, () => (next() % 2 === 0 ? edges[next() % edges.length]! : next() % 256));
      const input = bytes(...values);
      const expected = decodesAsText(input);
      if (expected) texts++;

      expect(isText(input), values.map((value) => value.toString(16)).join(" ")).toBe(expected);
    }
    expect(texts).toBeGreaterThan(1000);
  });
});
