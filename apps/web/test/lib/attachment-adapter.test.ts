import { useExternalStoreRuntime, type Attachment, type ThreadMessageLike } from "@assistant-ui/react";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ChatAttachmentAdapter, useAdapterComposer } from "../../src/lib/attachment-adapter";
import type { ImageCodec } from "../../src/lib/prepare-image";
import { useChatFilesStore, type AttachmentRefusal } from "../../src/store/chat-files";
import { textFile, waitingRead } from "../composer-files";
import { fakeCodec, fileOf, HEIC_BYTES, JPEG_BYTES, PNG_BYTES, sizedFile } from "../image-fixtures";

const PLACE = { tag: "SAGA", task: "SAGA-3", chat: 2 };

const PLACE_KEY = "SAGA/SAGA-3/2";

const NO_MESSAGES: readonly ThreadMessageLike[] = [];

const HEAD = 64 * 1024;

const PDF_BYTES = [...new TextEncoder().encode("%PDF-1.7\n"), 0x00, 0xe2];

const TEXT_HEAD = [...new TextEncoder().encode("abc")];

/** A text file of plain text whose `size` says `size`. */
function sizedText(name: string, size: number): File {
  return sizedFile(name, TEXT_HEAD, size, "text/plain");
}

function setup({ codec = fakeCodec().codec, strict = false }: { codec?: ImageCodec; strict?: boolean } = {}) {
  const adapter = new ChatAttachmentAdapter(PLACE, codec);
  const hook = renderHook(() => {
    const runtime = useExternalStoreRuntime({
      messages: NO_MESSAGES,
      convertMessage: (message: ThreadMessageLike) => message,
      onNew: () => Promise.resolve(),
      adapters: { attachments: adapter },
    });
    useAdapterComposer(adapter, runtime);
    return runtime;
  }, { reactStrictMode: strict });
  const composer = () => hook.result.current.thread.composer;
  const shownNames = new Set<string>();
  composer().subscribe(() => {
    for (const { name } of composer().getState().attachments) {
      shownNames.add(name);
    }
  });

  return {
    adapter,
    hook,
    shownNames,
    attachments: (): readonly Attachment[] => composer().getState().attachments,
    /** Starts the adds of the files in one task, as a drop does, and resolves when all are done. */
    add: (...files: File[]) => Promise.all(files.map((file) => composer().addAttachment(file).catch(() => undefined))),
    remove: (name: string) => {
      const index = composer().getState().attachments.findIndex((attachment) => attachment.name === name);
      return composer().getAttachmentByIndex(index).remove();
    },
  };
}

function refusals(): readonly AttachmentRefusal[] {
  return useChatFilesStore.getState().refusals.get(PLACE_KEY) ?? [];
}

function refused(): [string, string, number][] {
  return refusals().map(({ name, reason, size }) => [name, reason, size]);
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  });
}

beforeEach(() => {
  useChatFilesStore.setState({ held: new Map(), returned: new Map(), restored: new Map(), refusals: new Map() });
});

afterEach(() => {
  cleanup();
});

describe("ChatAttachmentAdapter", () => {
  it("accepts every file and decides by its checks, and never sends a file", async () => {
    const adapter = new ChatAttachmentAdapter(PLACE);

    expect(adapter.accept).toBe("*");
    await expect(adapter.send()).rejects.toThrow();
  });

  it("makes a text file ready, unchanged, as a document of plain text", async () => {
    const { add, attachments } = setup();
    const file = textFile("notes.txt");

    await add(file);

    expect(attachments()).toEqual([
      expect.objectContaining({ type: "document", name: "notes.txt", contentType: "text/plain", file, content: [], status: { type: "complete" } }),
    ]);
  });

  it("gives a ready text file the type text/plain, also when the browser typed it as an image", async () => {
    const { add, attachments } = setup();
    const file = new File(['<svg xmlns="http://www.w3.org/2000/svg"/>'], "logo.svg", { type: "image/svg+xml", lastModified: 1_000 });

    await add(file);

    const ready = attachments()[0]!.file!;
    expect(ready.type).toBe("text/plain");
    expect(ready.name).toBe("logo.svg");
    expect(ready.lastModified).toBe(1_000);
    expect(await ready.text()).toBe(await file.text());
  });

  it("keeps the file of a ready image whose type already matches, and types an untyped one by its check", async () => {
    const fake = fakeCodec();
    const { add, attachments } = setup({ codec: fake.codec });
    const typed = fake.image("cart-page.png", PNG_BYTES, { width: 10, height: 10, type: "image/png" });
    const untyped = fake.image("receipt.png", PNG_BYTES, { width: 10, height: 10 });

    await add(typed, untyped);

    const [first, second] = attachments().map(({ file }) => file!);
    expect(first).toBe(typed);
    expect(second).not.toBe(untyped);
    expect(second!.type).toBe("image/png");
    expect(second!.name).toBe("receipt.png");
  });

  it("makes an image ready as the prepared file, with its media type", async () => {
    const fake = fakeCodec();
    const { add, attachments } = setup({ codec: fake.codec });

    await add(fake.image("IMG_0042.heic", HEIC_BYTES, { width: 4000, height: 3000, type: "image/heic" }));

    expect(attachments()).toEqual([
      expect.objectContaining({ type: "image", name: "IMG_0042.jpg", contentType: "image/jpeg", status: { type: "complete" } }),
    ]);
    expect(attachments()[0]?.file?.name).toBe("IMG_0042.jpg");
  });

  it("shows a file as preparing, with the file as given, until it is ready", async () => {
    const { add, attachments } = setup();
    const { file, release } = waitingRead(textFile("notes.txt"), "whole");

    const adding = add(file);
    await flush();

    expect(attachments()).toEqual([
      expect.objectContaining({ type: "document", name: "notes.txt", file, status: { type: "running", reason: "uploading", progress: 0 } }),
    ]);
    release();
    await adding;
    expect(attachments()[0]?.status).toEqual({ type: "complete" });
  });

  it("takes an image that the browser types as an image when its bytes are of no accepted kind", async () => {
    const fake = fakeCodec();
    const { add, attachments } = setup({ codec: fake.codec });

    await add(fake.image("IMG_1.heic", HEIC_BYTES, { width: 100, height: 100, type: "image/heic" }));

    expect(attachments()[0]).toMatchObject({ name: "IMG_1.jpg", status: { type: "complete" } });
  });

  describe("refusals before the row", () => {
    it.each<[string, File, string]>([
      ["a PDF", fileOf("report.pdf", PDF_BYTES, PDF_BYTES.length, "application/pdf"), "kind"],
      ["a file of no kind that the browser does not type as an image", fileOf("IMG_1.heic", HEIC_BYTES), "kind"],
      ["a text file over 5,000,000 bytes", sizedText("big.txt", 5_000_001), "text-size"],
    ])("refuses %s", async (_name, file, reason) => {
      const { add, attachments, shownNames } = setup();

      await add(file);

      expect(refused()).toEqual([[file.name, reason, file.size]]);
      expect(attachments()).toEqual([]);
      expect(shownNames.size).toBe(0);
    });

    it("accepts a text file of 5,000,000 bytes", async () => {
      const { add, attachments } = setup();

      await add(sizedText("big.txt", 5_000_000));

      expect(refused()).toEqual([]);
      expect(attachments()).toHaveLength(1);
    });

    it("refuses a file that cannot be read", async () => {
      const { add, shownNames } = setup();
      const file = textFile("gone.txt");
      file.slice = () => {
        const blob = new Blob([]);
        blob.arrayBuffer = () => Promise.reject(new Error("The file was deleted."));
        return blob;
      };

      await add(file);

      expect(refused()).toEqual([["gone.txt", "unreadable", file.size]]);
      expect(shownNames.size).toBe(0);
    });

    it("refuses a text file that takes the files of the message over 20,000,000 bytes", async () => {
      const { add } = setup();

      await add(sizedText("a.txt", 5_000_000), sizedText("b.txt", 5_000_000));
      await add(sizedText("c.txt", 5_000_000), sizedText("d.txt", 5_000_000));
      await add(sizedText("e.txt", 4));

      expect(refused()).toEqual([["e.txt", "total", 4]]);
    });

    it("refuses the files of one drop that go over the total together, and gives the refusals of the drop one batch", async () => {
      const { add, attachments } = setup();
      const files = ["a", "b", "c", "d", "e", "f"].map((name) => sizedText(`${name}.txt`, 4_500_000));

      await add(...files);
      await add(fileOf("report.pdf", PDF_BYTES));

      expect(attachments().map(({ name }) => name)).toEqual(["a.txt", "b.txt", "c.txt", "d.txt"]);
      expect(refused()).toEqual([["e.txt", "total", 4_500_000], ["f.txt", "total", 4_500_000], ["report.pdf", "kind", PDF_BYTES.length]]);
      const [first, second, third] = refusals();
      expect(first?.batch).toBe(second?.batch);
      expect(third?.batch).not.toBe(first?.batch);
    });

    it("refuses the 101st file of one drop for the count", async () => {
      const { add, attachments } = setup();
      const files = Array.from({ length: 101 }, (_unused, index) => textFile(`note-${String(index)}.txt`));

      await add(...files);

      expect(attachments()).toHaveLength(100);
      expect(refused()).toEqual([["note-100.txt", "count", files[100]!.size]]);
    });

    it("refuses a file for the count when the composer holds 100 files", async () => {
      const { add } = setup();

      await add(...Array.from({ length: 100 }, (_unused, index) => textFile(`note-${String(index)}.txt`)));
      await add(textFile("one-more.txt"));

      expect(refused()).toEqual([["one-more.txt", "count", 6]]);
    });
  });

  describe("a file that is ready", () => {
    it("removes the refusals of the earlier adds, and not those of its own add", async () => {
      const fake = fakeCodec();
      const { add } = setup({ codec: fake.codec });
      await add(fileOf("report.pdf", PDF_BYTES));

      await add(fileOf("slides.pdf", PDF_BYTES), fake.image("a.png", PNG_BYTES, { width: 10, height: 10 }), textFile("notes.txt"));

      expect(refused()).toEqual([["slides.pdf", "kind", PDF_BYTES.length]]);
    });

    it("removes no refusal of a later add", async () => {
      const { add } = setup();
      const { file, release } = waitingRead(textFile("notes.txt"), "whole");
      const adding = add(file);
      await flush();
      await add(fileOf("report.pdf", PDF_BYTES));

      release();
      await adding;

      expect(refused()).toEqual([["report.pdf", "kind", PDF_BYTES.length]]);
    });
  });

  describe("refusals after the row", () => {
    it("refuses an image that cannot be decoded, after it shows", async () => {
      const { add, attachments, shownNames } = setup();
      const file = fileOf("broken.jpg", JPEG_BYTES, 20);

      await add(file);

      expect(shownNames).toEqual(new Set(["broken.jpg"]));
      expect(attachments()[0]?.status).toMatchObject({ type: "incomplete", reason: "error" });
      expect(refused()).toEqual([["broken.jpg", "unreadable", 20]]);
    });

    it("refuses a text file whose whole read fails, after it shows", async () => {
      const { add, shownNames } = setup();
      const file = textFile("gone.txt");
      file.arrayBuffer = () => Promise.reject(new Error("The file was deleted."));

      await add(file);

      expect(shownNames).toEqual(new Set(["gone.txt"]));
      expect(refused()).toEqual([["gone.txt", "unreadable", file.size]]);
    });

    it("refuses a text file with a NUL byte after the head, after it shows", async () => {
      const { add, shownNames } = setup();
      const bytes = new Uint8Array(HEAD + 10).fill(0x61);
      bytes[HEAD + 4] = 0;
      const file = new File([bytes], "log.txt");

      await add(file);

      expect(shownNames).toEqual(new Set(["log.txt"]));
      expect(refused()).toEqual([["log.txt", "kind", HEAD + 10]]);
    });

    it("refuses an image whose prepared size takes the files over the total", async () => {
      const fake = fakeCodec({ outputSize: () => 3_000_001 });
      const { add, shownNames } = setup({ codec: fake.codec });

      await add(sizedText("a.txt", 5_000_000), sizedText("b.txt", 5_000_000), sizedText("c.txt", 5_000_000));
      await add(sizedText("d.txt", 2_000_000));
      await add(fake.image("IMG_1.heic", HEIC_BYTES, { width: 100, height: 100, size: 40, type: "image/heic" }));

      expect(shownNames.has("IMG_1.heic")).toBe(true);
      expect(refused()).toEqual([["IMG_1.heic", "total", 40]]);
    });

    it("counts the prepared size of a ready image in the total", async () => {
      const fake = fakeCodec({ outputSize: () => 3_000_000 });
      const { add } = setup({ codec: fake.codec });

      await add(fake.image("IMG_1.heic", HEIC_BYTES, { width: 100, height: 100, type: "image/heic" }));
      await add(sizedText("a.txt", 5_000_000), sizedText("b.txt", 5_000_000), sizedText("c.txt", 5_000_000));
      await add(sizedText("d.txt", 2_000_001));

      expect(refused()).toEqual([["d.txt", "total", 2_000_001]]);
    });
  });

  describe("a text file longer than the head", () => {
    // The last bytes of the head, and the bytes after it.
    it.each<[string, number[], number[]]>([
      ["a two-byte sequence cut after its lead", [0xc3], [0xa9]],
      ["a three-byte sequence cut after two bytes", [0xe2, 0x82], [0xac]],
      ["a four-byte sequence cut after three bytes", [0xf0, 0x9f, 0x98], [0x80]],
      ["a four-byte sequence that ends with the head", [0xf0, 0x9f, 0x98, 0x80], [0x61]],
      ["a two-byte sequence that ends with the head", [0xc3, 0xa9], [0x61]],
      ["an ASCII byte at the end of the head", [0x61], [0x62]],
    ])("is text with %s", async (_name, end, after) => {
      const { add, attachments } = setup();
      const bytes = new Uint8Array(HEAD + after.length).fill(0x61);
      bytes.set(end, HEAD - end.length);
      bytes.set(after, HEAD);

      await add(new File([bytes], "notes.txt"));

      expect(refused()).toEqual([]);
      expect(attachments()[0]).toMatchObject({ contentType: "text/plain", status: { type: "complete" } });
    });
  });

  describe("names", () => {
    it("gives a name that the composer already has 2, then 3, before its extension", async () => {
      const { add, attachments } = setup();

      await add(textFile("notes.txt"));
      await add(textFile("notes.txt"), textFile("notes.txt"));

      expect(attachments().map(({ name }) => name)).toEqual(["notes.txt", "notes 2.txt", "notes 3.txt"]);
      expect(attachments().map(({ file }) => file?.name)).toEqual(["notes.txt", "notes 2.txt", "notes 3.txt"]);
    });

    it("numbers a name with no extension at its end", async () => {
      const { add, attachments } = setup();

      await add(textFile("README"), textFile("README"));

      expect(attachments().map(({ name }) => name)).toEqual(["README", "README 2"]);
    });

    it("numbers the final names, so a converted image and a JPEG of one name differ", async () => {
      const fake = fakeCodec();
      const { add, attachments } = setup({ codec: fake.codec });

      await add(
        fake.image("IMG_1.heic", HEIC_BYTES, { width: 100, height: 100, type: "image/heic" }),
        fake.image("IMG_1.jpg", JPEG_BYTES, { width: 100, height: 100 }),
      );

      expect(attachments().map(({ name }) => name)).toEqual(["IMG_1.jpg", "IMG_1 2.jpg"]);
    });

    it("gives a refusal the name as the user gave it", async () => {
      const { add } = setup();

      await add(textFile("notes.txt"));
      await add(fileOf("notes.txt", PDF_BYTES));

      expect(refused()).toEqual([["notes.txt", "kind", PDF_BYTES.length]]);
    });
  });

  it("prepares one image at a time", async () => {
    const fake = fakeCodec();
    const { add } = setup({ codec: fake.codec });
    const release = fake.holdDecodes();

    const adding = add(
      fake.image("a.png", PNG_BYTES, { width: 10, height: 10 }),
      fake.image("b.png", PNG_BYTES, { width: 10, height: 10 }),
    );
    await flush();

    expect(fake.decoded).toEqual(["a.png"]);
    release();
    await adding;
    expect(fake.decoded).toHaveLength(2);
  });

  describe("after the composer unmounts", () => {
    it("writes no refusal and prepares no image that waits", async () => {
      const fake = fakeCodec();
      const { add, hook } = setup({ codec: fake.codec });
      const release = fake.holdDecodes();
      const pdf = waitingRead(fileOf("report.pdf", PDF_BYTES), "head");

      void add(
        fake.image("a.png", PNG_BYTES, { width: 10, height: 10 }),
        fake.image("b.png", PNG_BYTES, { width: 10, height: 10 }),
        pdf.file,
      );
      await flush();
      hook.unmount();
      await flush();
      release();
      pdf.release();
      await flush();

      expect(fake.decoded).toEqual(["a.png"]);
      expect(refused()).toEqual([]);
    });

    it("keeps working after an unmount and a mount in one task, as StrictMode does", async () => {
      const fake = fakeCodec();
      const { add, attachments } = setup({ codec: fake.codec, strict: true });

      await add(fake.image("a.png", PNG_BYTES, { width: 10, height: 10 }), fileOf("report.pdf", PDF_BYTES));

      expect(attachments().map(({ name }) => name)).toEqual(["a.png"]);
      expect(refused()).toEqual([["report.pdf", "kind", PDF_BYTES.length]]);
    });
  });

  describe("a file removed before it is ready", () => {
    it("leaves the count at once, and gets no refusal when its read ends", async () => {
      const { add, remove, attachments } = setup();
      const file = textFile("slow.txt");
      let release!: () => void;
      const read = new Promise<void>((resolve) => {
        release = resolve;
      });
      file.arrayBuffer = async () => {
        await read;
        return new Uint8Array([0x00]).buffer;
      };

      await add(...Array.from({ length: 99 }, (_unused, index) => textFile(`note-${String(index)}.txt`)));
      void add(file);
      await flush();
      await remove("slow.txt");
      await add(textFile("one-more.txt"));
      release();
      await flush();

      expect(refused()).toEqual([]);
      expect(attachments()).toHaveLength(100);
    });

    it("is not prepared when it waits, and gets no refusal", async () => {
      const fake = fakeCodec();
      const { add, remove, attachments } = setup({ codec: fake.codec });
      const release = fake.holdDecodes();

      void add(fileOf("broken.png", PNG_BYTES), fake.image("b.png", PNG_BYTES, { width: 10, height: 10 }));
      await flush();
      await remove("broken.png");
      await remove("b.png");
      release();
      await flush();

      expect(fake.decoded).toEqual(["broken.png"]);
      expect(refused()).toEqual([]);
      expect(attachments()).toEqual([]);
    });
  });

  describe("a file that ChatFiles adds back", () => {
    it("writes its attachment id into the restored ids of the place before it shows", async () => {
      const { adapter, add, attachments, hook } = setup();
      const file = textFile("notes.txt");
      const restoredWhenShown: (readonly string[] | undefined)[] = [];
      hook.result.current.thread.composer.subscribe(() => {
        if (restoredWhenShown.length === 0 && hook.result.current.thread.composer.getState().attachments.length > 0) {
          restoredWhenShown.push(useChatFilesStore.getState().restored.get(PLACE_KEY));
        }
      });
      adapter.markRestored(file);

      await add(file);

      const id = attachments()[0]!.id;
      expect(restoredWhenShown).toEqual([[id]]);
      expect(useChatFilesStore.getState().restored.get(PLACE_KEY)).toEqual([id]);
      expect(adapter.restoredId(file)).toBe(id);
    });

    it("marks nothing for a file that the user adds", async () => {
      const { adapter, add } = setup();
      const file = textFile("notes.txt");

      await add(file);

      expect(useChatFilesStore.getState().restored.size).toBe(0);
      expect(adapter.restoredId(file)).toBeUndefined();
    });

    it("removes no refusal when it is ready", async () => {
      const { adapter, add } = setup();
      const file = textFile("notes.txt");
      await add(fileOf("report.pdf", PDF_BYTES));
      adapter.markRestored(file);

      await add(file);

      expect(refused()).toEqual([["report.pdf", "kind", PDF_BYTES.length]]);
    });

    it("marks nothing for a file that the adapter of another composer marked", async () => {
      const { adapter, add } = setup();
      const other = new ChatAttachmentAdapter({ tag: "SAGA", task: undefined, chat: 4 });
      const file = textFile("notes.txt");
      other.markRestored(file);

      await add(file);

      expect(useChatFilesStore.getState().restored.size).toBe(0);
      expect(adapter.restoredId(file)).toBeUndefined();
      expect(other.restoredId(file)).toBeUndefined();
    });
  });
});
