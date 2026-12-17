import { afterEach, describe, expect, it, vi } from "vitest";
import { attachmentNotes } from "../../src/lib/attachment-notes";
import type { AttachmentRefusal, RefusalReason } from "../../src/store/chat-files";

let serial = 0;

type RefusalOptions = { size?: number; batch?: number };

function refusal(name: string, reason: RefusalReason, options: RefusalOptions = {}): AttachmentRefusal {
  const { size = 1_000, batch = 1 } = options;
  serial += 1;
  return { id: `attachment-${String(serial)}`, name, reason, size, batch };
}

function texts(refusals: readonly AttachmentRefusal[]): string[] {
  return attachmentNotes(refusals).map(({ text }) => text);
}

describe("attachmentNotes", () => {
  afterEach(() => {
    vi.doUnmock("@tasma/protocol");
    vi.resetModules();
  });

  it("gives no line with no refusal", () => {
    expect(attachmentNotes([])).toEqual([]);
  });

  it.each<[RefusalReason, number, string]>([
    ["kind", 1_000, "report.pdf was not added. Tasma accepts images and text files."],
    ["text-size", 12_000_000, "report.pdf was not added. It is 12 MB, and a text file can be 5 MB at most."],
    ["total", 1_000, "report.pdf was not added. The files of one message can be 20 MB at most."],
    ["count", 1_000, "report.pdf was not added. One message can have 100 files at most."],
    ["unreadable", 1_000, "report.pdf was not added. Tasma could not read it."],
  ])("writes the line of one file refused for %s", (reason, size, text) => {
    expect(texts([refusal("report.pdf", reason, { size })])).toEqual([text]);
  });

  it("rounds the size of a text file over the limit up", () => {
    expect(texts([refusal("server.log", "text-size", { size: 5_000_001 })])).toEqual([
      "server.log was not added. It is 5.1 MB, and a text file can be 5 MB at most.",
    ]);
  });

  it.each<[RefusalReason, string]>([
    ["kind", "3 files were not added. Tasma accepts images, and text files of 5 MB at most."],
    ["total", "3 files were not added. The files of one message can be 20 MB at most."],
    ["count", "3 files were not added. One message can have 100 files at most."],
    ["unreadable", "3 files were not added. Tasma could not read them."],
  ])("writes the line of more than one file refused for %s", (reason, text) => {
    expect(texts([refusal("a.pdf", reason), refusal("b.pdf", reason), refusal("c.pdf", reason)])).toEqual([text]);
  });

  it("puts a kind and a text size of one add in one line", () => {
    expect(texts([refusal("report.pdf", "kind"), refusal("server.log", "text-size", { size: 12_000_000 })])).toEqual([
      "2 files were not added. Tasma accepts images, and text files of 5 MB at most.",
    ]);
  });

  it("gives one line for each group of one add, in group order, with the ids of its refusals", () => {
    const image = refusal("cart-page.png", "unreadable");
    const pdf = refusal("report.pdf", "kind");
    const over = refusal("notes.txt", "count");
    const large = refusal("export.csv", "total");

    expect(attachmentNotes([image, pdf, over, large])).toEqual([
      { key: "1:kind", ids: [pdf.id], text: "report.pdf was not added. Tasma accepts images and text files." },
      { key: "1:total", ids: [large.id], text: "export.csv was not added. The files of one message can be 20 MB at most." },
      { key: "1:count", ids: [over.id], text: "notes.txt was not added. One message can have 100 files at most." },
      { key: "1:unreadable", ids: [image.id], text: "cart-page.png was not added. Tasma could not read it." },
    ]);
  });

  it("gives each add its own lines, in the order of the adds", () => {
    const first = refusal("report.pdf", "kind", { batch: 2 });
    const second = refusal("slides.pdf", "kind", { batch: 3 });

    expect(attachmentNotes([first, second]).map(({ key, ids }) => [key, ids])).toEqual([
      ["2:kind", [first.id]],
      ["3:kind", [second.id]],
    ]);
  });

  it("takes the numbers from the limits", async () => {
    vi.resetModules();
    vi.doMock("@tasma/protocol", async (importOriginal) => ({
      ...await importOriginal<typeof import("@tasma/protocol")>(),
      ATTACHMENT_LIMITS: { image: 1_000_000, text: 2_000_000, message: 8_000_000, count: 20 },
    }));
    const notes = await import("../../src/lib/attachment-notes");
    const lines = (reason: RefusalReason, count: number) => notes.attachmentNotes(
      Array.from({ length: count }, (_, index) => refusal(`file-${String(index)}.txt`, reason, { size: 3_000_000 })),
    ).map(({ text }) => text);

    expect([
      ...lines("text-size", 1),
      ...lines("kind", 2),
      ...lines("total", 1),
      ...lines("count", 1),
    ]).toEqual([
      "file-0.txt was not added. It is 3 MB, and a text file can be 2 MB at most.",
      "2 files were not added. Tasma accepts images, and text files of 2 MB at most.",
      "file-0.txt was not added. The files of one message can be 8 MB at most.",
      "file-0.txt was not added. One message can have 20 files at most.",
    ]);
  });
});
