import { describe, expect, it } from "vitest";
import { pictureType } from "../../src/files/picture.js";

/** Bytes from text, where each character is one byte. */
function head(text: string): Uint8Array {
  return Buffer.from(text, "latin1");
}

describe("pictureType", () => {
  it.each([
    ["PNG", "\x89PNG\r\n\x1a\n\0\0\0\rIHDR", "image/png"],
    ["JPEG", "\xff\xd8\xff\xe0\0\x10JFIF\0\x01\x01\0\0", "image/jpeg"],
    ["GIF 87a", "GIF87a\x01\0\x01\0\0\0\0,\0\0", "image/gif"],
    ["GIF 89a", "GIF89a\x01\0\x01\0\0\0\0,\0\0", "image/gif"],
    ["WebP", "RIFF\x24\0\0\0WEBPVP8 ", "image/webp"],
    ["HEIC of the brand heic", "\0\0\0\x18ftypheic\0\0\0\0", "image/heic"],
    ["HEIC of the brand heix", "\0\0\0\x18ftypheix\0\0\0\0", "image/heic"],
    ["HEIC of the brand mif1", "\0\0\0\x18ftypmif1\0\0\0\0", "image/heic"],
    ["AVIF of the brand avif", "\0\0\0\x20ftypavif\0\0\0\0", "image/avif"],
    ["AVIF of the brand avis", "\0\0\0\x20ftypavis\0\0\0\0", "image/avif"],
    ["TIFF, little endian", "II*\0\x08\0\0\0\0\0\0\0\0\0\0\0", "image/tiff"],
    ["TIFF, big endian", "MM\0*\0\0\0\x08\0\0\0\0\0\0\0\0", "image/tiff"],
    ["BMP", "BM\x46\0\0\0\0\0\0\0\x36\0\0\0\x28\0", "image/bmp"],
    ["ICO", "\0\0\x01\0\x01\0\x10\x10\0\0\x01\0\x20\0\x68\x04", "image/x-icon"],
  ])("finds %s", (_name, text, mediaType) => {
    expect(pictureType(head(text))).toBe(mediaType);
  });

  it.each([
    ["a text that starts with BM", "BM is a file type"],
    ["an SVG", "<svg xmlns=\"http"],
    ["an MP4 file", "\0\0\0\x20ftypisom\0\0\x02\0"],
    ["a brand with no zero byte at the start", "\x01\0\0\x18ftypheic\0\0\0\0"],
    ["a cursor file", "\0\0\x02\0\x01\0\x10\x10\0\0\x01\0\x20\0\x68\x04"],
    ["a PDF", "%PDF-1.7\n%\xe2\xe3\xcf\xd3\n"],
    ["the start of a BMP, which ends before its zero bytes", "BM\x46\0\0\0\0\0"],
    ["the start of a HEIC, which ends in its brand", "\0\0\0\x18ftyphe"],
    ["an empty file", ""],
  ])("finds no picture in %s", (_name, text) => {
    expect(pictureType(head(text))).toBeUndefined();
  });

  it("finds a picture in a file of fewer than 16 bytes", () => {
    expect(pictureType(head("II*\0"))).toBe("image/tiff");
  });
});
