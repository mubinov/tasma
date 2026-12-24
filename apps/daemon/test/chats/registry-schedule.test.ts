import { appendFile, chmod, readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import type { ProjectChatInput } from "@tasma/engine";
import type { ChatEvent, FeedEvent, ProjectChat } from "@tasma/protocol";
import { createChatRegistry } from "../../src/chats/registry.js";
import type { AnyLiveChat, ChatRegistry, LiveChat } from "../../src/chats/registry.js";
import { createProjectHost } from "../../src/projects/host.js";
import { WriteQueue } from "../../src/tasks/serialize.js";
import {
  logOf,
  plant,
  projectChatFolder,
  projectLogFile,
  projectsRoot,
  taskFile,
  taskText,
  TIMESTAMP,
} from "../helpers.js";

const INPUT: ProjectChatInput = { title: "Sort the inbox", agent: "claude", folder: "/srv/alpha" };

const SCHEDULED: ProjectChatInput = {
  ...INPUT,
  schedule: { id: 3, name: "Morning inbox", at: "2026-03-04T08:00:00+02:00" },
};

const PROMPT = { text: "Sort the new letters", client: "schedule" };

const TURN_END: ChatEvent = { kind: "turn-end", stopReason: "end_turn" };
const TURN_STOPPED: ChatEvent = { kind: "turn-end", stopReason: "cancelled" };
const JOB: ChatEvent = { kind: "background", job: true, ownTurn: false };
const OWN_TURN: ChatEvent = { kind: "background", job: false, ownTurn: true };
const BACKGROUND_END: ChatEvent = { kind: "background", job: false, ownTurn: false };
const OWN_TURN_STOPPED: ChatEvent = { ...BACKGROUND_END, stopReason: "cancelled" };
const SUBAGENTS: ChatEvent = {
  kind: "subagents",
  subagents: [{ id: "child-1", name: "Read the letters", startedAt: "2026-03-04T06:00:00.000Z" }],
};
const SUBAGENTS_END: ChatEvent = { kind: "subagents", subagents: [] };
const SUBAGENTS_STOPPED: ChatEvent = { ...SUBAGENTS_END, stopReason: "cancelled" };
const PERMISSION: ChatEvent = { kind: "permission", request: "r-1", permission: { toolCall: { toolCallId: "c-1" } } };
const PERMISSION_ANSWER: ChatEvent = {
  kind: "permission-resolved",
  request: "r-1",
  outcome: { outcome: "selected", optionId: "allow" },
  client: "app",
};
const QUESTION: ChatEvent = { kind: "question", request: "q-1", question: { message: "Which folder?" } };
const LIMIT: ChatEvent = { kind: "limit", resetsAt: "2026-03-04T12:00:00+02:00" };
const CONTINUE: ChatEvent = { kind: "user", text: "Continue", client: "tasma" };
const PERSON: ChatEvent = { kind: "user", text: "Sort the old letters too", client: "app" };

type World = { chats: ChatRegistry; events: FeedEvent[]; errors: string[] };

/** A second call over the same tree is a restart. */
async function world(root: string, onPublish?: () => void): Promise<World> {
  const host = createProjectHost({ root });
  const events: FeedEvent[] = [];
  const errors: string[] = [];
  const chats = createChatRegistry({
    root,
    host,
    writes: new WriteQueue(),
    publish: (event) => {
      events.push(event);
      onPublish?.();
    },
    stderr: { write: (text) => errors.push(text) },
  });
  onTestFinished(async () => {
    chats.close();
    await host.close();
  });
  return { chats, events, errors };
}

async function appendAll(live: AnyLiveChat, events: readonly ChatEvent[]): Promise<void> {
  for (const event of events) await live.append(event);
}

/** A scheduled chat whose log holds the prompt of the run and then `events`. */
async function scheduled(events: readonly ChatEvent[]): Promise<LiveChat<ProjectChat>> {
  const { chats } = await world(await projectsRoot("ALPHA"));
  const live = await chats.createProjectChat("ALPHA", SCHEDULED, PROMPT);
  await appendAll(live, events);
  return live;
}

describe("the mark of a scheduled chat whose agent finishes the work", () => {
  it.each<[string, ChatEvent[]]>([
    ["the turn ends normally", [TURN_END]],
    ["the own turn after a job ends", [JOB, TURN_END, OWN_TURN, BACKGROUND_END]],
    ["the own turn after a subagent ends", [SUBAGENTS, TURN_END, OWN_TURN, SUBAGENTS_END, BACKGROUND_END]],
    ["the user stops a turn", [TURN_STOPPED]],
    ["the last subagent ends after the stop of a turn", [SUBAGENTS, TURN_STOPPED, SUBAGENTS_END]],
    ["the last subagent ends after the stop of an own turn", [TURN_END, OWN_TURN, SUBAGENTS, OWN_TURN_STOPPED, SUBAGENTS_END]],
    ["the user stops the subagents after the turn", [SUBAGENTS, TURN_END, SUBAGENTS_STOPPED]],
    ["a job ends after the stop of a turn", [JOB, TURN_STOPPED, BACKGROUND_END]],
    ["the turn ends after an answer to a permission", [PERMISSION, PERMISSION_ANSWER, TURN_END]],
    ["the turn ends after the continue of a usage limit", [LIMIT, TURN_STOPPED, CONTINUE, TURN_END]],
  ])("is the seq of the last entry when %s", async (_case, events) => {
    const { chat } = await scheduled(events);

    expect(chat).toMatchObject({ state: "needs-you", seq: events.length + 1, inactive: events.length + 1 });
  });

  it.each<[string, ChatEvent[]]>([
    ["the agent works", []],
    ["a permission waits", [PERMISSION]],
    ["a question waits after the turn", [SUBAGENTS, QUESTION, { ...TURN_END, requests: ["q-1"] }, SUBAGENTS_END]],
    ["a job runs after the turn", [JOB, TURN_END]],
    ["a subagent works after the turn", [SUBAGENTS, TURN_END]],
    ["a subagent works after a stop", [SUBAGENTS, TURN_STOPPED]],
    ["an own turn runs", [JOB, TURN_END, OWN_TURN]],
    ["a job ends after the turn and the agent does not continue", [JOB, TURN_END, BACKGROUND_END]],
    ["a subagent ends after the turn and the agent does not continue", [SUBAGENTS, TURN_END, SUBAGENTS_END]],
    ["a job ends after an own turn that ended", [JOB, TURN_END, { ...JOB, ownTurn: true }, JOB, BACKGROUND_END]],
    ["a job ends after an own turn that followed a stop", [
      JOB, TURN_STOPPED, { ...JOB, ownTurn: true }, JOB, BACKGROUND_END,
    ]],
    ["a job ends after a stop, a continue and a normal end", [
      LIMIT, TURN_STOPPED, CONTINUE, JOB, TURN_END, BACKGROUND_END,
    ]],
    ["the run is interrupted", [{ kind: "interrupted" }]],
    ["the run is interrupted after a stop", [SUBAGENTS, TURN_STOPPED, { kind: "interrupted" }]],
    ["the turn ends at the token limit", [{ kind: "turn-end", stopReason: "max_tokens" }]],
    ["the agent refuses", [{ kind: "turn-end", stopReason: "refusal" }]],
    ["the agent fails", [{ kind: "failed", reason: "The agent stopped" }]],
    ["the turn ends at a usage limit", [LIMIT, TURN_END]],
  ])("is absent when %s", async (_case, events) => {
    const { chat } = await scheduled(events);

    expect(chat).not.toHaveProperty("inactive");
  });

  it("is passed when the agent continues, and is written again when it finishes again", async () => {
    const live = await scheduled([TURN_END, OWN_TURN]);
    expect(live.chat).toMatchObject({ state: "working", stateSeq: 3, inactive: 2 });

    await live.append(BACKGROUND_END);

    expect(live.chat).toMatchObject({ state: "needs-you", stateSeq: 4, inactive: 4 });
  });

  it("is absent for a chat that no schedule started and for a chat of a task", async () => {
    const root = await projectsRoot("ALPHA");
    await plant(taskFile(root, "ALPHA", "ALPHA-1"), taskText("ALPHA-1"));
    const { chats } = await world(root);
    const ofProject = await chats.createProjectChat("ALPHA", INPUT, PROMPT);
    const ofTask = await chats.create("ALPHA", "ALPHA-1", { step: "dev:build", agent: "claude", folder: "/srv/alpha" }, PROMPT);

    await ofProject.append(TURN_END);
    await ofTask.append(TURN_END);

    expect(ofProject.chat).not.toHaveProperty("inactive");
    expect(ofTask.chat).not.toHaveProperty("inactive");
  });

  it("does not move after a message of a person, also after a restart", async () => {
    const root = await projectsRoot("ALPHA");
    const live = await (await world(root)).chats.createProjectChat("ALPHA", SCHEDULED, PROMPT);
    await appendAll(live, [TURN_END, PERSON, TURN_END]);
    expect(live.chat).toMatchObject({ state: "needs-you", stateSeq: 4, inactive: 2 });

    const restarted = await (await world(root)).chats.getProjectChat("ALPHA", 1);
    await appendAll(restarted, [CONTINUE, TURN_END]);

    expect(restarted.chat).toMatchObject({ state: "needs-you", stateSeq: 6, inactive: 2 });
  });

  it("is written when the subagents end after a stop that a new open of the log finds", async () => {
    const root = await projectsRoot("ALPHA");
    const live = await (await world(root)).chats.createProjectChat("ALPHA", SCHEDULED, PROMPT);
    await live.append(SUBAGENTS);
    const log = projectLogFile(root, "ALPHA", 1);
    await chmod(log, 0o400);
    await expect(live.append(TURN_STOPPED)).rejects.toMatchObject({ code: "EACCES" });
    await chmod(log, 0o600);
    await appendFile(log, `${JSON.stringify({ seq: 3, at: TIMESTAMP, event: TURN_STOPPED })}\n`);

    await live.append(SUBAGENTS_END);

    expect(live.chat).toMatchObject({ state: "needs-you", seq: 4, inactive: 4 });
  });

  it("is in the chat and in its record when the one feed event of the end goes out", async () => {
    const root = await projectsRoot("ALPHA");
    const marks: (number | undefined)[] = [];
    const { chats, events } = await world(root, () => {
      marks.push(chats.loadedProjectChat("ALPHA", 1)?.chat.inactive);
    });
    const live = await chats.createProjectChat("ALPHA", SCHEDULED, PROMPT);
    const published = events.length;

    await live.append(TURN_END);

    expect(events.slice(published)).toEqual([{ kind: "project-chat", tag: "ALPHA", chat: 1, state: "needs-you" }]);
    expect(marks.slice(published)).toEqual([2]);
    const record = await readFile(join(projectChatFolder(root, "ALPHA", 1), "chat.json"), "utf8");
    expect(JSON.parse(record)).toMatchObject({ inactive: 2 });
  });

  it("is absent when its write fails: the entry stays in the log, and stderr has one line", async () => {
    const root = await projectsRoot("ALPHA");
    const { chats, errors } = await world(root);
    const live = await chats.createProjectChat("ALPHA", SCHEDULED, PROMPT);
    const folder = projectChatFolder(root, "ALPHA", 1);
    await chmod(folder, 0o500);
    onTestFinished(() => chmod(folder, 0o700));

    await expect(live.append(TURN_END)).resolves.toMatchObject({ seq: 2 });

    expect(await logOf(live)).toEqual([{ kind: "user", ...PROMPT }, TURN_END]);
    expect(live.chat).toMatchObject({ state: "needs-you", stateSeq: 2 });
    expect(live.chat).not.toHaveProperty("inactive");
    expect(errors).toEqual([expect.stringMatching(/^tasma-daemon: chat 1 of project ALPHA: .*EACCES.*\n$/)]);
  });
});
