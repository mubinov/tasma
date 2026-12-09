import { Buffer } from "node:buffer";
import { writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { attachmentPath, readAttachment, writeAttachment } from "@tasma/engine";
import type { ChatFile } from "@tasma/protocol";
import { blocksSize, buildPrompt, PROMPT_BUDGET } from "../../src/chats/prompt.js";
import type { PromptPlace, UnsentMessage } from "../../src/chats/prompt.js";
import { plant, plantChat, plantProjectChat, projectsRoot, taskFile, taskText } from "../helpers.js";

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

const GIF = Buffer.from("GIF89a\u0001\u0000\u0001\u0000", "latin1");

const NOTES = Buffer.from("Plan the spring release.\n");

/** A PNG file with more bytes after its signature, so its blocks are large. */
const LARGE_PNG = Buffer.concat([PNG, Buffer.alloc(3000)]);

/** `reads` holds the name of each file that the place read. */
type World = { root: string; place: PromptPlace; reads: string[] };

/** A tree with the task SAGA-3, its chat 1 and the project chat 1. `task` picks the chat of the place. */
async function world(task: string | undefined = "SAGA-3"): Promise<World> {
  const root = await projectsRoot("SAGA");
  await plant(taskFile(root, "SAGA", "SAGA-3"), taskText("SAGA-3"));
  await plantChat(root, { tag: "SAGA", digits: "3", chat: 1 });
  await plantProjectChat(root, { tag: "SAGA", chat: 1 });
  const reads: string[] = [];
  const place: PromptPlace = {
    options: { project: "SAGA", root },
    task,
    chat: 1,
    read: (...args) => {
      reads.push(args[4]);
      return readAttachment(...args);
    },
  };
  return { root, place, reads };
}

/** Stores the bytes in the chat of the place, and gives the file as the `user` event names it. */
async function stored({ place }: World, name: string, bytes: Buffer, kind: Pick<ChatFile, "kind" | "mediaType">): Promise<ChatFile> {
  const { id, name: storedName } = await writeAttachment(place.options, place.task, place.chat, { name, bytes });
  return { ...kind, id, name: storedName, size: bytes.length } as ChatFile;
}

function image(world: World, name = "shot.png", bytes = PNG): Promise<ChatFile> {
  return stored(world, name, bytes, { kind: "image", mediaType: "image/png" });
}

function notes(world: World, name = "notes.txt"): Promise<ChatFile> {
  return stored(world, name, NOTES, { kind: "text", mediaType: "text/plain" });
}

function uriOf({ place }: World, file: ChatFile): string {
  return pathToFileURL(attachmentPath(place.options, place.task, place.chat, file.id, file.name)).href;
}

function build(world: World, messages: readonly UnsentMessage[], note?: string, budget = PROMPT_BUDGET) {
  return buildPrompt(messages, note, world.place, budget);
}

describe("buildPrompt", () => {
  it.each([["a chat of a task", "SAGA-3"], ["a project chat", undefined]])(
    "gives a text block, an image block with the stored bytes and a link to a text file, in this order, in %s",
    async (_name, task) => {
      const at = await world(task);
      const shot = await image(at);
      const notesFile = await notes(at);

      const prompt = await build(at, [{ text: "Read the notes", files: [shot, notesFile] }]);

      expect(prompt).toEqual({
        blocks: [
          { type: "text", text: "Read the notes" },
          { type: "image", data: PNG.toString("base64"), mimeType: "image/png" },
          { type: "resource_link", uri: uriOf(at, notesFile), name: "notes.txt", mimeType: "text/plain", size: NOTES.length },
        ],
        count: 1,
        faults: [],
      });
    },
  );

  it("takes the media type of an image from its bytes", async () => {
    const at = await world();
    const shot = await image(at, "shot.png", GIF);

    const { blocks } = await build(at, [{ text: "", files: [shot] }]);

    expect(blocks).toEqual([{ type: "image", data: GIF.toString("base64"), mimeType: "image/gif" }]);
  });

  it("gives no text block for a message with files and an empty text", async () => {
    const at = await world();
    const notesFile = await notes(at);

    const { blocks } = await build(at, [{ text: "", files: [notesFile] }]);

    expect(blocks.map(({ type }) => type)).toEqual(["resource_link"]);
  });

  it("gives one text block with the stop note for a message with an empty text", async () => {
    const at = await world();

    const { blocks } = await build(at, [{ text: "" }], "The build in the background was stopped.");

    expect(blocks).toEqual([{ type: "text", text: "The build in the background was stopped." }]);
  });

  it("puts the stop note before the texts, with a blank line", async () => {
    const at = await world();

    const { blocks } = await build(at, [{ text: "Go on" }], "The job was stopped.");

    expect(blocks).toEqual([{ type: "text", text: "The job was stopped.\n\nGo on" }]);
  });

  it("joins the texts of two messages with a blank line, then gives the files of the first and of the second", async () => {
    const at = await world();
    const first = await image(at, "first.png");
    const second = await notes(at, "second.txt");

    const prompt = await build(at, [{ text: "Look at this", files: [first] }, { text: "And read this", files: [second] }]);

    expect(prompt.count).toBe(2);
    expect(prompt.blocks).toEqual([
      { type: "text", text: "Look at this\n\nAnd read this" },
      { type: "image", data: PNG.toString("base64"), mimeType: "image/png" },
      { type: "resource_link", uri: uriOf(at, second), name: "second.txt", mimeType: "text/plain", size: NOTES.length },
    ]);
  });

  it("leaves an empty text out of the join", async () => {
    const at = await world();
    const notesFile = await notes(at);

    const { blocks } = await build(at, [{ text: "Fix the parser" }, { text: "", files: [notesFile] }, { text: "Then the printer" }]);

    expect(blocks[0]).toEqual({ type: "text", text: "Fix the parser\n\nThen the printer" });
  });

  it("encodes a space of the name in the URI, and keeps it in the name", async () => {
    const at = await world();
    const notesFile = await notes(at, "release notes.txt");

    const { blocks } = await build(at, [{ text: "", files: [notesFile] }]);

    expect(blocks).toEqual([expect.objectContaining({ name: "release notes.txt" })]);
    expect((blocks[0] as { uri: string }).uri).toMatch(/\/release%20notes\.txt$/);
  });

  it("gives an image that is absent as a link with its stored values, with one line", async () => {
    const at = await world();
    const shot: ChatFile = { kind: "image", mediaType: "image/png", id: "0b7d3c1e-5a2f-4e6b-8c9d-1f2a3b4c5d6e", name: "gone.png", size: 12 };

    const { blocks, faults } = await build(at, [{ text: "Look", files: [shot] }]);

    expect(blocks).toEqual([
      { type: "text", text: "Look" },
      { type: "resource_link", uri: uriOf(at, shot), name: "gone.png", mimeType: "image/png", size: 12 },
    ]);
    expect(faults).toEqual([expect.stringMatching(/^the image gone\.png goes to the agent as a link: .+/)]);
  });

  it("gives an image whose bytes the agent replaced with text as a link", async () => {
    const at = await world();
    const shot = await image(at);
    await writeFile(attachmentPath(at.place.options, "SAGA-3", 1, shot.id, shot.name), "not an image");

    const { blocks, faults } = await build(at, [{ text: "", files: [shot] }]);

    expect(blocks).toEqual([{ type: "resource_link", uri: uriOf(at, shot), name: "shot.png", mimeType: "image/png", size: PNG.length }]);
    expect(faults).toEqual(["the image shot.png goes to the agent as a link: its bytes are not an image of an accepted type"]);
  });

  it("gives no block for a file whose id is not of the stored form, with one line", async () => {
    const at = await world();
    const odd: ChatFile = { kind: "text", mediaType: "text/plain", id: "../../secrets", name: "notes.txt", size: 3 };

    const { blocks, faults } = await build(at, [{ text: "Read it", files: [odd] }]);

    expect(blocks).toEqual([{ type: "text", text: "Read it" }]);
    expect(faults).toEqual([expect.stringMatching(/^the file notes\.txt of a message does not go to the agent: .+/)]);
  });

  it("gives the images of one message over the budget as links, with no read of an image that its stored size does not fit", async () => {
    const at = await world();
    const shot = await image(at);
    const notesFile = await notes(at);
    const messages = [{ text: "Look", files: [notesFile, shot] }];
    const whole = blocksSize((await build(at, messages)).blocks);
    at.reads.length = 0;

    const prompt = await build(at, messages, undefined, whole - 1);

    expect(prompt).toEqual({
      blocks: [
        { type: "text", text: "Look" },
        { type: "resource_link", uri: uriOf(at, notesFile), name: "notes.txt", mimeType: "text/plain", size: NOTES.length },
        { type: "resource_link", uri: uriOf(at, shot), name: "shot.png", mimeType: "image/png", size: PNG.length },
      ],
      count: 1,
      faults: [],
    });
    expect(at.reads).toEqual([]);
  });

  it("reads no image of a later message that its stored size does not fit", async () => {
    const at = await world();
    const large = await image(at, "large.png", LARGE_PNG);
    const budget = blocksSize((await build(at, [{ text: "One" }, { text: "Two" }])).blocks) + 1000;

    const prompt = await build(at, [{ text: "One" }, { text: "Two", files: [large] }], undefined, budget);

    expect(prompt).toEqual({ blocks: [{ type: "text", text: "One" }], count: 1, faults: [] });
    expect(at.reads).toEqual([]);
  });

  it("reads no more images of a message once the bytes of one are over the budget", async () => {
    const at = await world();
    const first = await image(at, "first.png");
    const second = await image(at, "second.png");
    const files = [first, second];
    const budget = blocksSize((await build(at, [{ text: "", files }])).blocks);
    await writeFile(attachmentPath(at.place.options, "SAGA-3", 1, first.id, first.name), LARGE_PNG);
    at.reads.length = 0;

    const prompt = await build(at, [{ text: "", files }], undefined, budget);

    expect(prompt.blocks).toEqual([
      { type: "resource_link", uri: uriOf(at, first), name: "first.png", mimeType: "image/png", size: PNG.length },
      { type: "resource_link", uri: uriOf(at, second), name: "second.png", mimeType: "image/png", size: PNG.length },
    ]);
    expect(at.reads).toEqual(["first.png"]);
  });

  it("gives the lines of a message only with the prompt that takes it", async () => {
    const at = await world();
    const gone: ChatFile = { kind: "image", mediaType: "image/png", id: "0b7d3c1e-5a2f-4e6b-8c9d-1f2a3b4c5d6e", name: "gone.png", size: 12 };
    const odd: ChatFile = { kind: "text", mediaType: "text/plain", id: "../../secrets", name: "notes.txt", size: 3 };
    const large = await image(at, "large.png", LARGE_PNG);
    const messages = [{ text: "One" }, { text: "Two", files: [odd, gone, large] }];
    const budget = blocksSize((await build(at, [{ text: "One" }, { text: "Two" }])).blocks) + 1000;

    const first = await build(at, messages, undefined, budget);
    const second = await build(at, messages.slice(first.count));

    expect(first.faults).toEqual([]);
    expect(at.reads).toEqual(["gone.png", "gone.png", "large.png"]);
    expect(second.count).toBe(1);
    expect(second.faults).toEqual([
      expect.stringMatching(/^the file notes\.txt of a message does not go to the agent: /),
      expect.stringMatching(/^the image gone\.png goes to the agent as a link: /),
    ]);
  });

  it("takes the messages while they fit in the budget, and stops at the first that does not", async () => {
    const at = await world();
    const first = await image(at, "first.png");
    const second = await image(at, "second.png");
    const messages = [{ text: "One", files: [first] }, { text: "Two" }, { text: "Three", files: [second] }];
    const two = blocksSize((await build(at, messages.slice(0, 2))).blocks);

    const prompt = await build(at, messages, undefined, blocksSize((await build(at, messages)).blocks) - 1);
    const tight = await build(at, messages, undefined, two);
    const short = await build(at, messages, undefined, two - 1);

    expect(prompt.count).toBe(2);
    expect(prompt.blocks).toEqual([
      { type: "text", text: "One\n\nTwo" },
      { type: "image", data: PNG.toString("base64"), mimeType: "image/png" },
    ]);
    expect([tight.count, short.count]).toEqual([2, 1]);
  });

  it("measures a join as the JSON of its blocks, with a note, quotes and texts that are empty", async () => {
    const at = await world();
    const messages: UnsentMessage[] = [{ text: "" }];
    for (let n = 0; n < 3; n++) messages.push({ text: `Message ${n} "quoted" ✓`, files: [await image(at, `shot ${n}.png`)] });

    for (let taken = 1; taken <= messages.length; taken++) {
      const size = blocksSize((await build(at, messages.slice(0, taken), "A note")).blocks);
      expect((await build(at, messages, "A note", size)).count, `${taken} messages`).toBe(taken);
    }
  });
});
