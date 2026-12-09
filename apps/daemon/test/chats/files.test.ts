import { Buffer } from "node:buffer";
import { describe, expect, it } from "vitest";
import { ATTACHMENT_LIMITS } from "@tasma/protocol";
import { FILE_NAME_LIMIT, readFiles } from "../../src/chats/files.js";
import { DaemonError } from "../../src/http/failure.js";

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const TEXT = "Plan the spring release.\n";

function base64(bytes: Uint8Array | string): string {
  return Buffer.from(bytes).toString("base64");
}

function image(size: number): Uint8Array {
  const bytes = new Uint8Array(size);
  bytes.set(PNG);
  return bytes;
}

function text(size: number): string {
  return "a".repeat(size);
}

function refusal(value: unknown): DaemonError {
  try {
    readFiles(value);
  } catch (error) {
    if (error instanceof DaemonError) return error;
    throw error;
  }
  throw new Error("the files were not refused");
}

const SHAPE = '"files" takes a list of files, each an object with the keys "name" and "data"';

describe("readFiles", () => {
  it("gives each file with its name, its bytes and its kind, in order", () => {
    const files = readFiles([
      { name: "chart.png", data: base64(Uint8Array.from(PNG)) },
      { name: "notes.txt", data: base64(TEXT) },
    ]);

    expect(files.map(({ name, bytes, kind }) => ({ name, bytes: Buffer.from(bytes).toString(), kind }))).toEqual([
      { name: "chart.png", bytes: Buffer.from(PNG).toString(), kind: { kind: "image", mediaType: "image/png" } },
      { name: "notes.txt", bytes: TEXT, kind: { kind: "text", mediaType: "text/plain" } },
    ]);
  });

  it("finds the kind from the bytes, not from the name", () => {
    const [file] = readFiles([{ name: "photo.png", data: base64(TEXT) }]);

    expect(file!.kind).toEqual({ kind: "text", mediaType: "text/plain" });
  });

  it("takes an empty data as a text file of 0 bytes", () => {
    const [file] = readFiles([{ name: "empty.txt", data: "" }]);

    expect(file!.bytes).toHaveLength(0);
    expect(file!.kind).toEqual({ kind: "text", mediaType: "text/plain" });
  });

  it("gives no files for an empty list", () => {
    expect(readFiles([])).toEqual([]);
  });

  it.each<[string, unknown]>([
    ["an object", { name: "notes.txt", data: "" }],
    ["a string", "notes.txt"],
    ["null", null],
  ])("refuses %s in the place of a list as a malformed request", (_name, value) => {
    expect(refusal(value)).toMatchObject({ code: "malformed-request", message: SHAPE });
  });

  it.each<[string, unknown]>([
    ["an extra key", { name: "notes.txt", data: "", size: 0 }],
    ["no data", { name: "notes.txt" }],
    ["no name", { data: "" }],
    ["null", null],
    ["a string", "notes.txt"],
    ["a list", ["notes.txt", ""]],
  ])("refuses a file with %s as a malformed request", (_name, file) => {
    expect(refusal([file])).toMatchObject({ code: "malformed-request", message: SHAPE });
  });

  it.each<[string, unknown]>([
    ["an empty name", ""],
    ["a name of whitespace alone", " \t\n"],
    ["a name that is not a string", 7],
  ])("refuses %s as a malformed request", (_name, name) => {
    expect(refusal([{ name: "notes.txt", data: "" }, { name, data: "" }])).toMatchObject({
      code: "malformed-request",
      message: 'file 2: "name" takes a string with at least one character that is not whitespace',
    });
  });

  it("takes a name at its limit and refuses one code unit more as a malformed request", () => {
    const name = `${"a".repeat(FILE_NAME_LIMIT - 4)}.txt`;

    expect(readFiles([{ name, data: "" }])[0]!.name).toBe(name);
    expect(refusal([{ name: "notes.txt", data: "" }, { name: `a${name}`, data: base64(TEXT) }])).toMatchObject({
      code: "malformed-request",
      message: `file 2: "name" is over the limit of ${FILE_NAME_LIMIT} UTF-16 code units`,
    });
  });

  it("refuses a name over its limit before it looks at its characters", () => {
    expect(refusal([{ name: " ".repeat(FILE_NAME_LIMIT + 1), data: "" }])).toMatchObject({
      code: "malformed-request",
      message: `file 1: "name" is over the limit of ${FILE_NAME_LIMIT} UTF-16 code units`,
    });
  });

  it.each<[string, unknown]>([
    ["data that is not a string", 7],
    ["a character outside the alphabet", "YW*j"],
    ["missing padding", "YQ"],
    ["whitespace", "YW Jj"],
    ["a line break", "YWJj\n"],
    ["the URL-safe alphabet", "-_8="],
    ["padding bits that are not zero", "YR=="],
  ])("refuses %s as a malformed request", (_name, data) => {
    expect(refusal([{ name: "notes.txt", data: base64(TEXT) }, { name: "notes.txt", data }])).toMatchObject({
      code: "malformed-request",
      message: 'file 2: "data" takes the bytes of the file in base64',
    });
  });

  it.each<[string, Uint8Array]>([
    ["binary bytes", Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0xff, 0xfe])],
    ["UTF-16 text", Uint8Array.from([0xff, 0xfe, 0x61, 0x00])],
    ["a NUL byte", Buffer.from("one\u0000two")],
  ])("refuses a file with %s as of a refused kind", (_name, bytes) => {
    expect(refusal([{ name: "report.pdf", data: base64(bytes) }])).toMatchObject({
      code: "attachment-refused",
      message: "file 1 (report.pdf) is not an image (PNG, JPEG, GIF or WebP) or a UTF-8 text file",
    });
  });

  it("names a file in a refusal with each control character escaped", () => {
    const { message } = refusal([{ name: "a\u001b[2Jb.bin", data: base64(Uint8Array.from([0xff])) }]);

    expect(message).toBe("file 1 (a\\u001b[2Jb.bin) is not an image (PNG, JPEG, GIF or WebP) or a UTF-8 text file");
  });

  it("takes an image at its limit and refuses one byte more", () => {
    const limit = ATTACHMENT_LIMITS.image;

    expect(readFiles([{ name: "chart.png", data: base64(image(limit)) }])[0]!.bytes).toHaveLength(limit);
    expect(refusal([{ name: "notes.txt", data: "" }, { name: "chart.png", data: base64(image(limit + 1)) }]))
      .toMatchObject({
        code: "attachment-refused",
        message: `file 2 (chart.png) is an image of ${limit + 1} bytes, over the limit of ${limit} bytes`,
      });
  });

  it("takes a text file at its limit and refuses one byte more", () => {
    const limit = ATTACHMENT_LIMITS.text;

    expect(readFiles([{ name: "notes.txt", data: base64(text(limit)) }])[0]!.bytes).toHaveLength(limit);
    expect(refusal([{ name: "notes.txt", data: base64(text(limit + 1)) }])).toMatchObject({
      code: "attachment-refused",
      message: `file 1 (notes.txt) is a text file of ${limit + 1} bytes, over the limit of ${limit} bytes`,
    });
  });

  it("takes files of the limit of a message together and refuses one byte more", () => {
    const limit = ATTACHMENT_LIMITS.message;
    const full = Array.from({ length: limit / ATTACHMENT_LIMITS.text }, (_, index) => ({
      name: `part-${index + 1}.txt`,
      data: base64(text(ATTACHMENT_LIMITS.text)),
    }));

    expect(readFiles(full).reduce((sum, file) => sum + file.bytes.length, 0)).toBe(limit);
    expect(refusal([...full, { name: "extra.txt", data: base64("a") }])).toMatchObject({
      code: "attachment-refused",
      message: `the files of the message are ${limit + 1} bytes together, over the limit of ${limit} bytes`,
    });
  });

  it("takes the most files of a message and refuses one more before it decodes a file", () => {
    const most = Array.from({ length: ATTACHMENT_LIMITS.count }, (_, index) => ({ name: `${index}.txt`, data: "" }));

    expect(readFiles(most)).toHaveLength(ATTACHMENT_LIMITS.count);
    expect(refusal([...most, { name: "bad.txt", data: "YQ" }])).toMatchObject({
      code: "attachment-refused",
      message: `the message has ${ATTACHMENT_LIMITS.count + 1} files, over the limit of ${ATTACHMENT_LIMITS.count} files`,
    });
  });

  it("names the first file that fails when a later one fails too", () => {
    expect(refusal([{ name: "first.bin", data: base64(Uint8Array.from([0xff])) }, { name: "", data: "YQ" }]))
      .toMatchObject({ code: "attachment-refused", message: expect.stringContaining("file 1 (first.bin)") as string });
  });
});
