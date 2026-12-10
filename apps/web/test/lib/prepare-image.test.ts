import { ATTACHMENT_LIMITS } from "@tasma/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BROWSER_CODEC, nameParts, prepareImage, type Encoding } from "../../src/lib/prepare-image";
import {
  BMP_BYTES,
  exifSegment,
  fakeCodec,
  GIF_BYTES,
  HEIC_BYTES,
  JFIF_SEGMENT,
  JPEG_BYTES,
  jpegHead,
  orientationSegment,
  PNG_BYTES,
  sizedFile,
  TIFF_BYTES,
  XMP_SEGMENT,
} from "../image-fixtures";

const LIMIT = ATTACHMENT_LIMITS.image;

async function bytesOf(blob: Blob): Promise<number[]> {
  return [...new Uint8Array(await blob.arrayBuffer())];
}

describe("prepareImage", () => {
  it("keeps an image of an accepted type within the edge and the limit, with its name", async () => {
    const fake = fakeCodec();
    const file = fake.image("photo.png", PNG_BYTES, { width: 1568, height: 900, size: LIMIT });

    const prepared = await prepareImage(file, fake.codec);

    expect(prepared).toEqual({ file, mediaType: "image/png" });
    expect(fake.encodes).toEqual([]);
    expect(fake.closes).toHaveBeenCalledTimes(1);
  });

  it("scales a large photo down to 1568 px on its long edge, with the proportions kept", async () => {
    const fake = fakeCodec();
    const file = fake.image("IMG_0042.jpg", JPEG_BYTES, { width: 6000, height: 4000 });

    const prepared = await prepareImage(file, fake.codec);

    expect(fake.encodes).toEqual([{ width: 1568, height: 1045, type: "image/jpeg", quality: 0.85 }]);
    expect(prepared?.mediaType).toBe("image/jpeg");
    expect(prepared?.file.name).toBe("IMG_0042.jpg");
    expect(prepared?.file.type).toBe("image/jpeg");
    expect((await bytesOf(prepared!.file)).slice(0, 4)).toEqual(JPEG_BYTES);
    expect(prepared?.file.size).toBe(1000);
  });

  it("scales a tall image by its height", async () => {
    const fake = fakeCodec();

    await prepareImage(fake.image("scan.jpg", JPEG_BYTES, { width: 2000, height: 3136 }), fake.codec);

    expect(fake.encodes).toEqual([{ width: 1000, height: 1568, type: "image/jpeg", quality: 0.85 }]);
  });

  it("encodes an image over the limit again at its own size", async () => {
    const fake = fakeCodec();

    const prepared = await prepareImage(fake.image("plot.png", PNG_BYTES, { width: 800, height: 600, size: LIMIT + 1 }), fake.codec);

    expect(fake.encodes).toEqual([{ width: 800, height: 600, type: "image/png", quality: undefined }]);
    expect(prepared?.file.name).toBe("plot.png");
  });

  it.each([
    ["an HEIC photo as JPEG", "IMG_0042.heic", HEIC_BYTES, "image/jpeg", "IMG_0042.jpg"],
    ["a TIFF as PNG", "scan.tif", TIFF_BYTES, "image/png", "scan.png"],
    ["a big-endian TIFF as PNG", "scan.tiff", [0x4d, 0x4d, 0x00, 0x2a], "image/png", "scan.png"],
    ["a BMP as PNG", "icon.bmp", BMP_BYTES, "image/png", "icon.png"],
    ["a scaled GIF as PNG", "loop.gif", GIF_BYTES, "image/png", "loop.png"],
    ["a scaled WebP as JPEG", "photo.webp", [...new TextEncoder().encode("RIFF"), 0, 0, 0, 0, ...new TextEncoder().encode("WEBP")], "image/jpeg", "photo.jpg"],
    ["an image with no extension, with one", "pasted", HEIC_BYTES, "image/jpeg", "pasted.jpg"],
  ])("gives %s, and changes the extension of its name", async (_name, name, head, mediaType, preparedName) => {
    const fake = fakeCodec();

    const prepared = await prepareImage(fake.image(name, head, { width: 3000, height: 2000 }), fake.codec);

    expect(fake.encodes[0]?.type).toBe(mediaType);
    expect(prepared?.mediaType).toBe(mediaType);
    expect(prepared?.file.name).toBe(preparedName);
  });

  it("converts an HEIC photo that is small enough", async () => {
    const fake = fakeCodec();

    const prepared = await prepareImage(fake.image("IMG_7.heic", HEIC_BYTES, { width: 400, height: 300 }), fake.codec);

    expect(fake.encodes).toEqual([{ width: 400, height: 300, type: "image/jpeg", quality: 0.85 }]);
    expect(prepared?.file.name).toBe("IMG_7.jpg");
  });

  it("goes through the JPEG steps for a PNG over the limit, then makes it smaller by a quarter", async () => {
    const fake = fakeCodec({ outputSize: ({ width }) => (width > 1200 ? LIMIT + 1 : LIMIT) });

    const prepared = await prepareImage(fake.image("chart.png", PNG_BYTES, { width: 3136, height: 2000 }), fake.codec);

    expect(fake.encodes).toEqual([
      { width: 1568, height: 1000, type: "image/png", quality: undefined },
      { width: 1568, height: 1000, type: "image/jpeg", quality: 0.85 },
      { width: 1568, height: 1000, type: "image/jpeg", quality: 0.7 },
      { width: 1568, height: 1000, type: "image/jpeg", quality: 0.55 },
      { width: 1176, height: 750, type: "image/jpeg", quality: 0.85 },
    ]);
    expect(prepared?.mediaType).toBe("image/jpeg");
    expect(prepared?.file.name).toBe("chart.jpg");
    expect(prepared?.file.size).toBe(LIMIT);
  });

  it("stops at the first JPEG step that fits", async () => {
    const fake = fakeCodec({ outputSize: ({ quality }) => (quality === 0.7 ? 1000 : LIMIT + 1) });

    await prepareImage(fake.image("IMG_1.jpg", JPEG_BYTES, { width: 4000, height: 3000 }), fake.codec);

    expect(fake.encodes.map(({ quality }) => quality)).toEqual([0.85, 0.7]);
  });

  it("runs all JPEG steps again at each smaller size", async () => {
    const fits = ({ width, quality }: Encoding) => width < 900 && quality === 0.55;
    const fake = fakeCodec({ outputSize: (encode) => (fits(encode) ? 1000 : LIMIT + 1) });

    await prepareImage(fake.image("IMG_1.jpg", JPEG_BYTES, { width: 1568, height: 1568, size: LIMIT + 1 }), fake.codec);

    expect(fake.encodes.map(({ width, quality }) => [width, quality])).toEqual([
      [1568, 0.85],
      [1568, 0.7],
      [1568, 0.55],
      [1176, 0.85],
      [1176, 0.7],
      [1176, 0.55],
      [882, 0.85],
      [882, 0.7],
      [882, 0.55],
    ]);
  });

  describe("a JPEG with an EXIF orientation", () => {
    async function prepareJpeg(head: readonly number[]) {
      const fake = fakeCodec();
      const prepared = await prepareImage(fake.image("IMG_1.jpg", head, { width: 1000, height: 1300 }), fake.codec);
      return { prepared, encodes: fake.encodes };
    }

    it.each([
      ["a turn", jpegHead(orientationSegment(6))],
      ["a turn in big-endian order", jpegHead(orientationSegment(3, "MM"))],
      ["a turn after the JFIF segment", jpegHead(JFIF_SEGMENT, orientationSegment(8))],
      ["a turn after an XMP segment", jpegHead(XMP_SEGMENT, orientationSegment(6))],
      ["a turn after other tags", jpegHead(exifSegment([{ tag: 0x010f, value: 7 }, { tag: 0x0112, value: 6 }]))],
    ])("draws a small one with %s upright, with its name", async (_name, head) => {
      const { prepared, encodes } = await prepareJpeg(head);

      expect(encodes).toEqual([{ width: 1000, height: 1300, type: "image/jpeg", quality: 0.85 }]);
      expect(prepared?.file.name).toBe("IMG_1.jpg");
      expect(prepared?.mediaType).toBe("image/jpeg");
    });

    it.each([
      ["the upright orientation", jpegHead(orientationSegment(1))],
      ["no orientation tag", jpegHead(exifSegment([{ tag: 0x010f, value: 7 }]))],
      ["no EXIF segment", jpegHead(JFIF_SEGMENT, XMP_SEGMENT)],
      ["an EXIF segment cut by the end of the file", jpegHead(orientationSegment(6)).slice(0, 24)],
      ["an IFD offset past the end of the head", jpegHead(exifSegment([]).map((byte, index) => (index === 14 ? 0xff : byte)))],
    ])("keeps a small one with %s", async (_name, head) => {
      const { prepared, encodes } = await prepareJpeg(head);

      expect(encodes).toEqual([]);
      expect(prepared?.mediaType).toBe("image/jpeg");
    });

    it("does not read the orientation of a PNG", async () => {
      const fake = fakeCodec();
      const file = fake.image("plot.png", [...PNG_BYTES, ...orientationSegment(6)], { width: 1000, height: 1300 });

      expect(await prepareImage(file, fake.codec)).toEqual({ file, mediaType: "image/png" });
    });
  });

  it("does not read a file over 50 MB", async () => {
    const fake = fakeCodec();

    expect(await prepareImage(sizedFile("huge.jpg", JPEG_BYTES, 50_000_001), fake.codec)).toBeUndefined();
    expect(fake.decoded).toEqual([]);
  });

  it("reads a file of 50 MB", async () => {
    const fake = fakeCodec();
    const file = sizedFile("big.jpg", JPEG_BYTES, 50_000_000);

    await prepareImage(file, fake.codec);

    expect(fake.decoded).toEqual(["big.jpg"]);
  });

  it("gives nothing for a file that the codec cannot decode", async () => {
    const fake = fakeCodec();

    expect(await prepareImage(new File([new Uint8Array(JPEG_BYTES)], "broken.jpg"), fake.codec)).toBeUndefined();
  });

  it("gives nothing, and closes the image, when the output is not an image", async () => {
    const fake = fakeCodec({ outputHead: () => [...new TextEncoder().encode("plain")] });

    expect(await prepareImage(fake.image("IMG_1.heic", HEIC_BYTES, { width: 10, height: 10 }), fake.codec)).toBeUndefined();
    expect(fake.closes).toHaveBeenCalledTimes(1);
  });

  it("gives nothing when an encode fails", async () => {
    const fake = fakeCodec();
    fake.codec.encode = () => Promise.reject(new Error("The canvas is lost."));

    expect(await prepareImage(fake.image("IMG_1.heic", HEIC_BYTES, { width: 10, height: 10 }), fake.codec)).toBeUndefined();
    expect(fake.closes).toHaveBeenCalledTimes(1);
  });
});

describe("nameParts", () => {
  it.each([
    ["image.png", ["image", ".png"]],
    ["archive.tar.gz", ["archive.tar", ".gz"]],
    ["README", ["README", ""]],
    [".env", [".env", ""]],
  ])("splits %s", (name, parts) => {
    expect(nameParts(name)).toEqual(parts);
  });
});

describe("BROWSER_CODEC", () => {
  type Call = [string, ...unknown[]];

  function stubCanvas(blob: Blob | null) {
    const calls: Call[] = [];
    const context = {
      set fillStyle(value: string) {
        calls.push(["fillStyle", value]);
      },
      fillRect: (...args: unknown[]) => calls.push(["fillRect", ...args]),
      drawImage: (...args: unknown[]) => calls.push(["drawImage", ...args]),
    };
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (this: HTMLCanvasElement) {
      calls.push(["size", this.width, this.height]);
      return context as unknown as CanvasRenderingContext2D;
    });
    vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((callback, type, quality) => {
      calls.push(["toBlob", type, quality]);
      callback(blob);
    });
    return calls;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("decodes with the EXIF orientation of the file", async () => {
    const bitmap = { width: 30, height: 40, close: () => undefined };
    const decode = vi.fn(() => Promise.resolve(bitmap));
    vi.stubGlobal("createImageBitmap", decode);
    const file = new File([new Uint8Array(JPEG_BYTES)], "IMG_1.jpg");

    expect(await BROWSER_CODEC.decode(file)).toBe(bitmap);
    expect(decode).toHaveBeenCalledWith(file, { imageOrientation: "from-image" });
  });

  it("draws a JPEG on a white background at the size, and encodes it at the quality", async () => {
    const output = new Blob([new Uint8Array(JPEG_BYTES)]);
    const calls = stubCanvas(output);
    const image = { width: 300, height: 200, close: () => undefined };

    expect(await BROWSER_CODEC.encode(image, 150, 100, "image/jpeg", 0.7)).toBe(output);
    expect(calls).toEqual([
      ["size", 150, 100],
      ["fillStyle", "white"],
      ["fillRect", 0, 0, 150, 100],
      ["drawImage", image, 0, 0, 150, 100],
      ["toBlob", "image/jpeg", 0.7],
    ]);
  });

  it("draws a PNG with no background", async () => {
    const calls = stubCanvas(new Blob([new Uint8Array(PNG_BYTES)]));
    const image = { width: 300, height: 200, close: () => undefined };

    await BROWSER_CODEC.encode(image, 300, 200, "image/png", undefined);

    expect(calls.map(([name]) => name)).toEqual(["size", "drawImage", "toBlob"]);
  });

  it("rejects when the canvas gives no blob", async () => {
    stubCanvas(null);

    await expect(BROWSER_CODEC.encode({ width: 1, height: 1, close: () => undefined }, 1, 1, "image/png", undefined)).rejects.toThrow();
  });
});
