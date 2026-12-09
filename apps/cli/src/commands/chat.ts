// The `chat` noun: the start of the chat of a task's current step, which the
// Tasma app shows.

import { parseArgs } from "node:util";
import { ProtocolError } from "@tasma/protocol";
import type { ChatAgent, ChatStart, ChatStartInput, Client, Failure, Success } from "@tasma/protocol";
import { attempt, readOrNothing, refuseAnswer, REFUSED, reportRefusal } from "../failure.js";
import { fieldsOf } from "../output.js";
import { noun, wireText } from "../shell.js";
import type { Io, Options, Target } from "../types.js";
import { readTaskId } from "./task-id.js";
import type { TaskId } from "./task-id.js";
import { HELP_OPTION, readVerb } from "./verb.js";

const START_OPTIONS = {
  restart: { type: "boolean" },
  agent: { type: "string" },
  ...HELP_OPTION,
} as const satisfies Options;

const START_HELP = [
  "Usage: tasma chat start <task-id> [options]",
  "",
  "      --restart        Stop the chat of the current step and start a new chat",
  "      --agent <agent>  The agent of the new chat: claude or codex",
  "  -h, --help           Print this help",
];

/**
 * The route answers after the agent starts. Before that, a restart waits for the
 * old agent to stop, and a start can read the login shell for up to 10 s. With
 * no agent binary on the PATH of the daemon, a start can read it four times:
 * the check of the step agent, the readiness check of each agent, then the
 * launch. Such a start can reach this limit before the answer; its chat usually
 * fails anyway, since no read found a binary.
 */
const START_TIMEOUT_MS = 30_000;

/** The fields of a start answer that this verb reads. `isStartAnswer` checks none of the `unknown` ones. */
type StartAnswer = {
  chat: { chat: number; step: string; state: string; agent: unknown };
  started: boolean;
  fallback?: unknown;
};

function isStartAnswer(answer: unknown): answer is StartAnswer {
  const { chat, started } = fieldsOf(answer);
  const { chat: chatNumber, step, state } = fieldsOf(chat);

  return typeof started === "boolean"
    && typeof chatNumber === "number"
    && typeof step === "string"
    && typeof state === "string";
}

/**
 * The start answer as the wire carried it, and the reason of a failed chat
 * where its log gives one; or the refusal of a start whose agent is not the
 * agent of the chat that the step already has.
 */
type Outcome = { answer: unknown; reason?: string } | { differs: Failure };

/**
 * The reason of the last failure in the log of a chat, or nothing where the read
 * fails or the log gives none. A fault of this read changes nothing that the
 * start did, so it is not reported.
 */
async function failureReason(client: Client, task: TaskId, chatNumber: number): Promise<string | undefined> {
  const reply: unknown = (await readOrNothing(() => client.readChatEvents(task.tag, task.id, chatNumber, 0)))?.data;
  const { entries } = fieldsOf(reply);

  if (!Array.isArray(entries)) return undefined;

  const events: unknown[] = entries;
  const failures = events.map((entry) => fieldsOf(fieldsOf(entry).event)).filter((event) => event.kind === "failed");
  const reason = failures.at(-1)?.reason;

  return typeof reason === "string" ? reason : undefined;
}

/** The note of a start that ran the chat in another agent than the agent of its step, or nothing. */
function fallbackNote(answer: StartAnswer, chatLabel: string): string | undefined {
  const { agent } = answer.chat;
  const { wanted, reason } = fieldsOf(answer.fallback);

  if (typeof agent !== "string" || typeof wanted !== "string" || typeof reason !== "string") return undefined;

  return `tasma: ${chatLabel} runs in ${wireText(agent)}, not in ${wireText(wanted)} that its step names: ${wireText(reason)}\n`;
}

async function start(args: string[], io: Io, target: Target): Promise<number> {
  const parsed = readVerb(io, args, { command: "chat start", help: START_HELP, takes: 1 }, () =>
    parseArgs({ args, strict: true, allowPositionals: true, options: START_OPTIONS }));

  if (typeof parsed === "number") return parsed;

  const task = readTaskId(io, "chat start", parsed.positionals[0]);

  if (typeof task === "number") return task;

  const { restart, agent } = parsed.values;
  const input: ChatStartInput = {
    client: "cli",
    ...(restart === true ? { restart } : {}),
    // The daemon checks the agent.
    ...(agent === undefined ? {} : { agent: agent as ChatAgent }),
  };

  // `print` gets no client, so the log of a failed chat is read here.
  const call = async (client: Client): Promise<Success<Outcome>> => {
    let reply: Success<ChatStart>;

    try {
      reply = await client.startChat(task.tag, task.id, input);
    } catch (error) {
      if (error instanceof ProtocolError && error.failure.code === "chat-agent-differs") {
        return { data: { differs: error.failure }, diagnostics: [] };
      }

      throw error;
    }

    const { data, diagnostics } = reply;
    const answer: unknown = data;

    if (!isStartAnswer(answer) || answer.chat.state !== "failed") return { data: { answer }, diagnostics };

    return { data: { answer, reason: await failureReason(client, task, answer.chat.chat) }, diagnostics };
  };

  const print = (outcome: Outcome, url: string): number => {
    if ("differs" in outcome) {
      const { kind, code, message } = outcome.differs;
      const named = wireText(agent);

      reportRefusal(io, kind, code, message);
      io.stderr.write(
        `tasma: to start a ${named} chat for the step, run tasma chat start ${wireText(task.id)} --restart --agent ${named}\n`,
      );
      return REFUSED;
    }

    const { answer, reason } = outcome;

    if (!isStartAnswer(answer)) return refuseAnswer(io, url, "a chat start");

    const chatNumber = wireText(answer.chat.chat);
    const chatLabel = `chat ${chatNumber} of ${wireText(task.id)}`;
    const note = fallbackNote(answer, chatLabel);

    if (note !== undefined) io.stderr.write(note);

    if (answer.chat.state === "failed") {
      io.stderr.write(`tasma: ${chatLabel} failed at its start${reason === undefined ? "" : `: ${wireText(reason)}`}\n`);
      return REFUSED;
    }

    const step = wireText(answer.chat.step);

    io.stdout.write(`${chatNumber}\n`);
    io.stderr.write(answer.started
      ? `tasma: started ${chatLabel} for step ${step}\n`
      : `tasma: ${chatLabel} is already open for step ${step}\n`);

    return 0;
  };

  return attempt(io, target, call, print, { prove: true, timeoutMs: START_TIMEOUT_MS });
}

export const chat = noun("chat", "Work with the chats of tasks", [
  {
    name: "start",
    summary: "Start the chat of the current step of a task",
    usage: { help: START_HELP, options: START_OPTIONS },
    run: start,
  },
]);
