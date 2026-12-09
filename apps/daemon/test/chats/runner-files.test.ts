import { Buffer } from "node:buffer";
import { existsSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { describe, expect, it } from "vitest";
import { RequestError } from "@agentclientprotocol/sdk";
import type { ContentBlock } from "@agentclientprotocol/sdk";
import type { ChatEvent, ChatFile } from "@tasma/protocol";
import { blocksSize } from "../../src/chats/prompt.js";
import { faultLine } from "../../src/chats/registry.js";
import type { UserMessage } from "../../src/chats/runner.js";
import { logOf, logUntil, stillPending, storeFile, until } from "../helpers.js";
import { forever, SESSION } from "../agents/fake-agent.js";
import type { FakeProcess } from "../agents/fake-agent.js";
import {
  attachmentsOf,
  fakeAdapter,
  foldersOf,
  gate,
  heldReads,
  heldTurns,
  imageOf,
  linkOf,
  NEXT,
  PNG,
  projectFoldersOf,
  START,
  world,
} from "./runner-world.js";
import type { WorldOptions } from "./runner-world.js";

const NOTES = Buffer.from("The parser reads tokens.\n");

const LAST = { text: "Then the tests", client: "web" } as const;

const CANCEL = { client: "web" } as const;

const PROMPT_REQUIRED = { outcome: "promptRequired", reason: "noRunningTurn" } as const;

/** A New chat whose first message has an image. */
const PROJECT_START = {
  tag: "ALPHA",
  title: "Plan the release",
  agent: "claude",
  text: "Look at this",
  client: "app",
  files: [{ name: "shot.png", bytes: PNG, kind: { kind: "image", mediaType: "image/png" } }],
} as const;

const TURN_END: ChatEvent = { kind: "turn-end", stopReason: "end_turn" };

const CANCELLED_END: ChatEvent = { kind: "turn-end", stopReason: "cancelled" };

function text(words: string): ContentBlock {
  return { type: "text", text: words };
}

function promptsOf(fake: FakeProcess | undefined): ContentBlock[][] {
  return (fake?.prompts ?? []).map(({ prompt }) => prompt);
}

/** A message whose files are stored in chat 1 of ALPHA-1: an image, and a text file when `notes` is true. */
async function filed(root: string, words: string, notes = true): Promise<UserMessage & { files: ChatFile[] }> {
  const files = [await storeFile(root, "shot.png", PNG)];
  if (notes) files.push(await storeFile(root, "notes.txt", NOTES));
  return { text: words, client: "web", files };
}

/** A chat of ALPHA-1 whose first turn has ended, so the chat has an answer. */
async function answered(options: WorldOptions = {}) {
  const setup = await world(options);
  const live = await setup.runner.start(START);
  await logUntil(live, "turn-end");
  return { ...setup, live };
}

describe("the files of a message", () => {
  it("go in the prompt as a text block, an image block with the stored bytes and a link to the text file, in this order", async () => {
    const { root, runner, processes, live } = await answered();
    const message = await filed(root, "Read the notes");

    await runner.message(live, message);
    await logUntil(live, "turn-end");

    expect(promptsOf(processes[0])[1]).toEqual([text("Read the notes"), imageOf(), linkOf(root, message.files[1]!)]);
  });

  it("go in a steer with the same blocks as in a prompt", async () => {
    const { script, finish } = heldTurns();
    const { root, runner, processes } = await world({ script });
    const live = await runner.start(START);
    await until(() => processes[0]?.prompts.length === 1, "the first turn started");
    const message = await filed(root, "Look at this");

    await runner.message(live, message);
    await until(() => processes[0]?.steers.length === 1, "the agent got the steer");
    finish();
    await logUntil(live, "turn-end");

    expect(processes[0]?.steers[0]?.prompt).toEqual([text("Look at this"), imageOf(), linkOf(root, message.files[1]!)]);
    expect(processes[0]?.prompts).toHaveLength(1);
  });

  it("give an image that is gone as a link, with one line on the error output", async () => {
    const { root, runner, processes, live, errors } = await answered();
    const message = await filed(root, "Look at this", false);
    const [shot] = message.files;
    await rm(attachmentsOf(root, START.task), { recursive: true });

    await runner.message(live, message);
    await logUntil(live, "turn-end");

    expect(promptsOf(processes[0])[1]).toEqual([text("Look at this"), linkOf(root, shot!)]);
    expect(errors).toEqual([expect.stringMatching(/^tasma-daemon: chat 1 of ALPHA-1: the image shot\.png goes to the agent as a link: /)]);
  });

  it("go in the first prompt of a New chat", async () => {
    const { root, runner, processes } = await world();

    const live = await runner.startProjectChat(PROJECT_START);
    await logUntil(live, "turn-end");

    expect(promptsOf(processes[0])).toEqual([[text("Look at this"), imageOf()]]);
    expect(processes[0]?.newSession).toMatchObject(projectFoldersOf(root));
  });

  it("go again after a restart of the daemon during their turn, with the next message", async () => {
    const first = await answered({
      script: { prompt: async ({ prompt }) => (prompt.length > 1 ? forever() : { stopReason: "end_turn" }) },
    });
    const message = await filed(first.root, "Read the notes");
    await first.runner.message(first.live, message);
    await until(() => first.processes[0]?.prompts.length === 2, "the agent got the message");
    await first.runner.close();

    const second = await world({ over: first });
    const live = await second.chats.get("ALPHA", "ALPHA-1", 1);
    await second.runner.message(live, NEXT);
    await logUntil(live, "turn-end");

    expect(second.processes[0]?.resumes).toMatchObject([{ sessionId: SESSION, ...foldersOf(first.root) }]);
    expect(promptsOf(second.processes[0])).toEqual([
      [text(`Read the notes\n\n${NEXT.text}`), imageOf(), linkOf(first.root, message.files[1]!)],
    ]);
  });
});

describe("the budget of a prompt", () => {
  /**
   * A chat whose first prompt is held until `finish`, with a second message
   * that joined the start, and a budget that the first message and the image
   * of the second do not fit in together.
   */
  async function overBudget() {
    const { script, finish } = heldTurns();
    const session = gate();
    const setup = await world({
      promptBudget: blocksSize([text(`Look at this\n\n${NEXT.text}`), imageOf()]),
      script: {
        ...script,
        newSession: async (_params, fake) => {
          await session.opened;
          return { sessionId: SESSION, configOptions: fake.configOptions };
        },
      },
    });
    const live = await setup.runner.start({ ...START, text: "Plan the work of the week, ".repeat(4) });
    const second = await filed(setup.root, "Look at this", false);
    await setup.runner.message(live, second);
    session.open();
    await until(() => setup.processes[0]?.prompts.length === 1, "the first prompt was sent");
    return { ...setup, live, finish, second };
  }

  it("takes the messages that do not fit as the next prompt of the same turn, and a message meanwhile after them", async () => {
    const { runner, processes, live, finish } = await overBudget();

    await runner.message(live, NEXT);
    await sleep(20);
    finish();
    await until(() => processes[0]?.prompts.length === 2, "the second prompt was sent");
    finish();
    const log = await logUntil(live, "turn-end");

    expect(promptsOf(processes[0])).toEqual([
      [text("Plan the work of the week, ".repeat(4))],
      [text(`Look at this\n\n${NEXT.text}`), imageOf()],
    ]);
    expect(processes[0]?.steers).toEqual([]);
    expect(log.filter((event) => event.kind === "turn-end")).toEqual([TURN_END]);
  });

  it("drops the messages that do not fit at a cancel of the first prompt", async () => {
    const { runner, processes, live } = await overBudget();

    await runner.cancel(live, CANCEL);
    const log = await logUntil(live, "turn-end");
    await sleep(20);

    expect(processes[0]?.prompts).toHaveLength(1);
    expect(log.at(-1)).toEqual(CANCELLED_END);
  });
});

describe("the build of a prompt", () => {
  it("sends no cancel and no prompt at a cancel while an image is read, and ends the turn as cancelled", async () => {
    const reads = heldReads();
    const { root, runner, processes, live } = await answered({ readAttachment: reads.read });
    await runner.message(live, await filed(root, "Look at this"));
    await until(() => reads.started() === 1, "the read of the image started");

    await runner.cancel(live, CANCEL);
    reads.release();
    const log = await logUntil(live, "turn-end");

    expect(log.at(-1)).toEqual(CANCELLED_END);
    expect(processes[0]?.cancels).toEqual([]);
    expect(processes[0]?.prompts).toHaveLength(1);
  });

  it("writes no line for an image that is gone of a message that a cancel drops during the build", async () => {
    const reads = heldReads();
    const { root, runner, processes, live, errors } = await answered({ readAttachment: reads.read });
    const message = await filed(root, "Look at this", false);
    await rm(attachmentsOf(root, START.task), { recursive: true });
    await runner.message(live, message);
    await until(() => reads.started() === 1, "the read of the image started");

    await runner.cancel(live, CANCEL);
    reads.release();
    await logUntil(live, "turn-end");

    expect(processes[0]?.prompts).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it("sends only a message after a cancel during the build, in the same turn, in a chat with an answer", async () => {
    const reads = heldReads();
    const { root, runner, processes, live } = await answered({ readAttachment: reads.read });
    await runner.message(live, await filed(root, "Look at this"));
    await until(() => reads.started() === 1, "the read of the image started");

    await runner.cancel(live, CANCEL);
    await runner.message(live, NEXT);
    reads.release();
    const log = await logUntil(live, "turn-end");

    expect(promptsOf(processes[0]).slice(1)).toEqual([[text(NEXT.text)]]);
    expect(processes[0]?.cancels).toEqual([]);
    expect(log.slice(-1)).toEqual([TURN_END]);
  });

  /** A New chat whose first prompt waits for the read of its image. */
  async function newChat() {
    const reads = heldReads();
    const setup = await world({ readAttachment: reads.read });
    const live = await setup.runner.startProjectChat(PROJECT_START);
    await until(() => reads.started() === 1, "the read of the image started");
    return { ...setup, live, reads };
  }

  it("sends the first message and a message after a cancel during the build, in a New chat with no answer", async () => {
    const { runner, processes, live, reads } = await newChat();

    await runner.cancel(live, CANCEL);
    await runner.message(live, NEXT);
    reads.release();
    await logUntil(live, "turn-end");

    expect(promptsOf(processes[0])).toEqual([[text(`Look at this\n\n${NEXT.text}`), imageOf()]]);
    expect(processes[0]?.cancels).toEqual([]);
  });

  it("ends the turn of a New chat as cancelled at a cancel during the build, and sends the first message with the next", async () => {
    const { runner, processes, live, reads } = await newChat();

    await runner.cancel(live, CANCEL);
    reads.release();
    expect((await logUntil(live, "turn-end")).at(-1)).toEqual(CANCELLED_END);
    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");

    expect(promptsOf(processes[0])).toEqual([[text(`Look at this\n\n${NEXT.text}`), imageOf()]]);
  });

  it("ends the turn as cancelled at a cancel, a message and a second cancel during one build", async () => {
    const { runner, processes, live, reads } = await newChat();

    await runner.cancel(live, CANCEL);
    await runner.message(live, NEXT);
    await runner.cancel(live, CANCEL);
    reads.release();

    expect((await logUntil(live, "turn-end")).at(-1)).toEqual(CANCELLED_END);
    expect(processes[0]?.prompts).toEqual([]);
    expect(processes[0]?.cancels).toEqual([]);
  });

  it("lets an end wait for the build, with no cancel and no prompt, and resolves it once the build ends the turn", async () => {
    const reads = heldReads();
    const { root, runner, processes, live } = await answered({ readAttachment: reads.read });
    await runner.message(live, await filed(root, "Look at this"));
    await until(() => reads.started() === 1, "the read of the image started");

    const end = runner.end(live, CANCEL);
    expect(await stillPending(end)).toBe(true);
    reads.release();
    await end;

    expect((await logOf(live)).at(-1)).toEqual(CANCELLED_END);
    expect(processes[0]?.cancels).toEqual([]);
    expect(processes[0]?.prompts).toHaveLength(1);
  });

  it("sends no steer for a message during the build, and sends it in the next prompt after the messages of the build", async () => {
    const reads = heldReads();
    const { root, runner, processes } = await world({ readAttachment: reads.read });
    const live = await runner.start(START);
    await logUntil(live, "turn-end");
    await runner.stop(live);
    const message = await filed(root, "Look at this", false);
    await runner.message(live, message);
    await until(() => reads.started() === 1, "the read of the image started");

    await runner.message(live, NEXT);
    reads.release();
    await logUntil(live, "turn-end");

    expect(promptsOf(processes[1])).toEqual([[text("Look at this"), imageOf()], [text(NEXT.text)]]);
    expect(processes[1]?.steers).toEqual([]);
  });

  it("sends no steer during the prompt of a build that a message joined, so the agent gets the messages in their order", async () => {
    const reads = heldReads();
    const { script, finish } = heldTurns();
    const { root, runner, processes } = await world({ script, readAttachment: reads.read });
    const live = await runner.start(START);
    await until(() => processes[0]?.prompts.length === 1, "the first turn started");
    finish();
    await logUntil(live, "turn-end");
    await runner.message(live, await filed(root, "Look at this", false));
    await until(() => reads.started() === 1, "the read of the image started");
    await runner.message(live, NEXT);
    reads.release();
    await until(() => processes[0]?.prompts.length === 2, "the prompt of the build was sent");

    await runner.message(live, LAST);
    await sleep(20);
    finish();
    await until(() => processes[0]?.prompts.length === 3, "the next prompt was sent");
    finish();
    await logUntil(live, "turn-end");

    expect(promptsOf(processes[0]).slice(1)).toEqual([
      [text("Look at this"), imageOf()],
      [text(`${NEXT.text}\n\n${LAST.text}`)],
    ]);
    expect(processes[0]?.steers).toEqual([]);
  });

  it("sends no prompt when the daemon stops during the build, and leaves the turn to the close", async () => {
    const reads = heldReads();
    const { root, runner, processes, live } = await answered({ readAttachment: reads.read });
    await runner.message(live, await filed(root, "Look at this"));
    await until(() => reads.started() === 1, "the read of the image started");

    runner.stopStarts();
    reads.release();
    await sleep(20);
    expect(processes[0]?.prompts).toHaveLength(1);
    await runner.close();

    expect((await logOf(live)).at(-1)).toEqual({ kind: "interrupted" });
    expect(processes[0]?.prompts).toHaveLength(1);
  });

  it("sends no prompt when the agent exits during the build", async () => {
    const reads = heldReads();
    const { root, runner, processes, live } = await answered({ readAttachment: reads.read });
    await runner.message(live, await filed(root, "Look at this"));
    await until(() => reads.started() === 1, "the read of the image started");

    processes[0]?.exit({ code: 1, signal: null });
    await logUntil(live, "failed");
    reads.release();
    await sleep(20);

    expect(processes[0]?.prompts).toHaveLength(1);
    expect((await logOf(live)).at(-1)).toEqual({ kind: "failed", reason: "The agent process ended with exit code 1" });
  });
});

describe("the steers of a run", () => {
  it("drop a steer whose blocks were made after a cancel", async () => {
    const reads = heldReads();
    const { script } = heldTurns();
    const { root, runner, processes } = await world({ script, readAttachment: reads.read });
    const live = await runner.start(START);
    await until(() => processes[0]?.prompts.length === 1, "the first turn started");
    await runner.message(live, await filed(root, "Look at this", false));
    await until(() => reads.started() === 1, "the read of the image started");

    await runner.cancel(live, CANCEL);
    reads.release();
    const log = await logUntil(live, "turn-end");

    expect(log.at(-1)).toEqual(CANCELLED_END);
    expect(processes[0]?.steers).toEqual([]);
    expect(processes[0]?.prompts).toHaveLength(1);
  });

  it("drop a steer whose blocks were made after the run became quiet", async () => {
    const reads = heldReads();
    const { script } = heldTurns();
    const { root, runner, processes } = await world({
      adapter: { ...fakeAdapter().adapter, agent: "codex", closeBeforeEnd: true },
      script: { ...script, close: () => forever() },
      readAttachment: reads.read,
      closeLimitMs: 100,
    });
    const live = await runner.start({ ...START, agent: "codex" });
    await until(() => processes[0]?.prompts.length === 1, "the first turn started");
    await runner.message(live, await filed(root, "Look at this", false));
    await until(() => reads.started() === 1, "the read of the image started");

    const closed = runner.close();
    await until(() => processes[0]?.closes.length === 1, "the agent got session/close");
    reads.release();
    await sleep(20);

    expect(processes[0]?.steers).toEqual([]);
    await closed;
  });

  it("write the line of an image that is gone once, when the agent does not take the steer and the message goes in the next prompt", async () => {
    const { script, finish } = heldTurns();
    const steer = async () => PROMPT_REQUIRED;
    const { root, runner, processes, errors } = await world({ script: { ...script, steer } });
    const live = await runner.start(START);
    await until(() => processes[0]?.prompts.length === 1, "the first turn started");
    const message = await filed(root, "Look at this", false);
    await rm(attachmentsOf(root, START.task), { recursive: true });

    await runner.message(live, message);
    await until(() => processes[0]?.steers.length === 1, "the agent got the steer");
    finish();
    await until(() => processes[0]?.prompts.length === 2, "the next prompt was sent");
    finish();
    await logUntil(live, "turn-end");

    expect(promptsOf(processes[0])[1]).toEqual([text("Look at this"), linkOf(root, message.files[0]!)]);
    expect(errors).toEqual([expect.stringMatching(/^tasma-daemon: chat 1 of ALPHA-1: the image shot\.png goes to the agent as a link: /)]);
  });

  it("write the line of an image that is gone when the agent takes the steer", async () => {
    const { script, finish } = heldTurns();
    const { root, runner, processes, errors } = await world({ script });
    const live = await runner.start(START);
    await until(() => processes[0]?.prompts.length === 1, "the first turn started");
    const message = await filed(root, "Look at this", false);
    await rm(attachmentsOf(root, START.task), { recursive: true });

    await runner.message(live, message);
    await until(() => errors.length === 1, "the line was written");
    finish();
    await logUntil(live, "turn-end");

    expect(processes[0]?.steers.map(({ prompt }) => prompt)).toEqual([[text("Look at this"), linkOf(root, message.files[0]!)]]);
    expect(processes[0]?.prompts).toHaveLength(1);
    expect(errors).toEqual([expect.stringMatching(/^tasma-daemon: chat 1 of ALPHA-1: the image shot\.png goes to the agent as a link: /)]);
  });

  it("reach the agent in message order when the first has an image to read", async () => {
    const reads = heldReads();
    const { script, finish } = heldTurns();
    const { root, runner, processes } = await world({ script, readAttachment: reads.read });
    const live = await runner.start(START);
    await until(() => processes[0]?.prompts.length === 1, "the first turn started");

    await runner.message(live, await filed(root, "Look at this", false));
    await runner.message(live, NEXT);
    await sleep(20);
    expect(processes[0]?.steers).toEqual([]);
    reads.release();
    await until(() => processes[0]?.steers.length === 2, "the agent got both steers");
    finish();
    await logUntil(live, "turn-end");

    expect(processes[0]?.steers.map(({ prompt }) => prompt)).toEqual([[text("Look at this"), imageOf()], [text(NEXT.text)]]);
  });
});

describe("the attachments folder of a session", () => {
  it("goes in session/new and session/resume, and exists", async () => {
    const { root, runner, processes, live } = await answered();
    expect(existsSync(attachmentsOf(root, START.task))).toBe(true);
    await runner.stop(live);
    await rm(attachmentsOf(root, START.task), { recursive: true });

    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");

    expect(processes[0]?.newSession).toMatchObject(foldersOf(root));
    expect(processes[1]?.resumes).toMatchObject([foldersOf(root)]);
    expect(existsSync(attachmentsOf(root, START.task))).toBe(true);
  });

  it("is left out of the session, with one line on the error output, when it cannot be made", async () => {
    const { root, runner, processes, live, errors } = await answered();
    await runner.stop(live);
    await rm(attachmentsOf(root, START.task), { recursive: true });
    await writeFile(attachmentsOf(root, START.task), "not a folder");

    await runner.message(live, NEXT);
    await logUntil(live, "turn-end");

    expect(processes[1]?.resumes).toHaveLength(1);
    expect(processes[1]?.resumes[0]).not.toHaveProperty("additionalDirectories");
    const cause = `${attachmentsOf(root, START.task)}: the name of the attachments of this chat holds no directory`;
    expect(errors).toEqual([faultLine(live.chat, cause)]);
  });
});

describe("a refusal of a prompt", () => {
  it("fails the chat with the data of the refusal when the data is a string", async () => {
    const { root, runner, live } = await answered({
      script: {
        async prompt(params) {
          if (params.prompt.some((block) => block.type === "image")) {
            throw RequestError.invalidRequest("The current model does not support image input");
          }
          return { stopReason: "end_turn" };
        },
      },
    });

    await runner.message(live, await filed(root, "Look at this", false));

    expect((await logUntil(live, "failed")).at(-1)).toEqual({
      kind: "failed",
      reason: "The current model does not support image input",
    });
  });
});
