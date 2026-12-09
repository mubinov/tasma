// The start of the chat of the current step of a task: the rule that gives
// back the chat the step already has, starts a new one or restarts the step,
// and the lock that runs the starts of one task one after the other. Also the
// start of a project chat, with the title that its first message gives.

import { openWorkflows, TaskStoreError } from "@tasma/engine";
import type { WorkflowStep } from "@tasma/engine";
import type { AgentFallback, ChatAgent, Diagnostic, ProjectChat, ProjectChatStartInput } from "@tasma/protocol";
import { DaemonError } from "../http/failure.js";
import type { ProjectHost } from "../projects/host.js";
import { taskKey } from "../tasks/serialize.js";
import type { IncomingMessage } from "./files.js";
import { chatName } from "./registry.js";
import type { ChatRegistry, LiveChat } from "./registry.js";
import { ChatStartRefusal } from "./runner.js";
import type { ChatRunner } from "./runner.js";
import { chooseStepAgent } from "./step-agent.js";
import type { StepAgentChoice } from "./step-agent.js";

const TITLE_LENGTH = 200;

type StepStart = { live: LiveChat; started: boolean; diagnostics: Diagnostic[]; fallback?: AgentFallback };

/** The start of a project chat after the check of its body. */
export type ProjectStart = Omit<ProjectChatStartInput, keyof IncomingMessage> & IncomingMessage;

export type StepChats = {
  /**
   * Gives back the latest chat of the task when it is of the step, holds its
   * first message and has not failed. In other cases it starts a new chat.
   * The step is the step of the task, or the first step of its workflow when
   * the task has no step; the task does not change.
   *
   * With `restart`, a new chat always starts. When the latest chat of the task
   * is of the step, its agent stops first, and the step is read again then:
   * the start is refused with `chat-not-current` when the step changed.
   *
   * A new chat runs in `agent`, else in the agent of the step, else in the
   * default agent that the resolver gives; never in the agent of an old chat.
   * `fallback` is set when the new chat runs in the default agent because
   * the agent that the step prefers is not available. Without `restart`, an
   * `agent` that is not the agent of the chat that is given back is refused
   * with `chat-agent-differs`, and no chat ends or starts.
   */
  start(tag: string, task: string, client: string, restart?: boolean, agent?: ChatAgent): Promise<StepStart>;
  /**
   * Each call makes a new chat, whose agent gets `input.text` as its first
   * prompt. A chat with no text takes its title from the name of its first file.
   */
  startProject(tag: string, input: ProjectStart): Promise<LiveChat<ProjectChat>>;
};

function firstMessage(task: string): string {
  return `Run the current step of Tasma task ${task}.`;
}

/** The first line with text, cut at `TITLE_LENGTH` code points so a cut never splits a surrogate pair. */
function titleOf(text: string): string {
  const line = text.trimStart().split(/[\r\n]/, 1)[0]!.trimEnd();
  // A code point takes one or two code units, so the slice holds the first `TITLE_LENGTH` code points.
  return Array.from(line.slice(0, 2 * TITLE_LENGTH)).slice(0, TITLE_LENGTH).join("");
}

async function withDaemonRefusal<T>(start: Promise<T>): Promise<T> {
  try {
    return await start;
  } catch (error) {
    if (error instanceof ChatStartRefusal) throw new DaemonError(error.code, error.message);
    throw error;
  }
}

function continues(live: LiveChat, step: string): boolean {
  const { chat } = live;
  return chat.step === step && chat.seq > 0 && chat.state !== "failed";
}

function notCurrent(message: string): DaemonError {
  return new DaemonError("chat-not-current", message);
}

function movedTo(stopped: LiveChat, step: string): DaemonError {
  const { chat, task } = stopped.chat;
  return notCurrent(`${task} moved to the step "${step}" while the agent of chat ${chat} stopped, so no chat started`);
}

function agentDiffers(open: LiveChat, given: ChatAgent): DaemonError {
  return new DaemonError(
    "chat-agent-differs",
    `${chatName(open)} continues in ${open.chat.agent}, so no ${given} chat started. Restart the step to start a chat in ${given}`,
  );
}

export function createStepChats(options: {
  root?: string;
  host: ProjectHost;
  chats: ChatRegistry;
  runner: Pick<ChatRunner, "start" | "end" | "startProjectChat">;
  /** The default agent of a new chat, asked at each new chat that needs it. */
  agent: () => Promise<ChatAgent>;
  offered: readonly ChatAgent[];
  unavailable: (agent: ChatAgent) => Promise<string | undefined>;
}): StepChats {
  const { root, host, chats, runner, agent, offered, unavailable } = options;
  /** The last start of each task that runs or waits. */
  const locks = new Map<string, Promise<void>>();

  /**
   * Not a turn of the write queue: a start can wait seconds for the login
   * shell, and a turn would hold every write to the task for that time.
   */
  async function locked<T>(key: string, work: () => Promise<T>): Promise<T> {
    const run = (locks.get(key) ?? Promise.resolve()).then(work);
    const settled = run.then(() => undefined, () => undefined);
    locks.set(key, settled);
    try {
      return await run;
    } finally {
      if (locks.get(key) === settled) locks.delete(key);
    }
  }

  async function stepOf(
    tag: string,
    task: string,
  ): Promise<{ step: string; entry: WorkflowStep; diagnostics: Diagnostic[] }> {
    const { index } = await host.open(tag);
    const read = await index.readTask(task);
    const { workflow: name, step } = read.task.frontmatter;
    if (name === undefined) throw new DaemonError("task-has-no-workflow", `task ${task} has no workflow`);

    const { config, diagnostics: configFindings } = await index.config();
    const workflows = openWorkflows({ root, path: config.workflows_path });
    // The engine makes the same check on a workflow that a write names, but does not export it.
    if (!config.workflows.includes(name)) {
      throw new TaskStoreError("workflow-unknown", `this project declares no workflow "${name}"`, workflows.pathsOf(name).directory);
    }
    const { workflow, diagnostics: workflowFindings } = await workflows.read(name);
    const diagnostics = [...read.diagnostics, ...configFindings, ...workflowFindings];

    // The loader refuses a workflow with no steps.
    if (step === undefined) {
      const first = workflow.steps[0]!;
      return { step: first.name, entry: first, diagnostics };
    }
    const entry = workflow.steps.find((one) => one.name === step);
    if (entry === undefined) {
      throw new DaemonError("step-stale", `task ${task} carries the step "${step}", which the workflow "${name}" does not declare`);
    }
    return { step, entry, diagnostics };
  }

  async function launch(
    tag: string,
    task: string,
    step: string,
    client: string,
    choice: StepAgentChoice,
    diagnostics: Diagnostic[],
  ): Promise<StepStart> {
    const text = firstMessage(task);
    const live = await withDaemonRefusal(runner.start({ tag, task, step, text, client, ...choice }));
    return { live, started: true, diagnostics, fallback: choice.fallback };
  }

  async function startOf(
    tag: string,
    task: string,
    client: string,
    restart = false,
    given?: ChatAgent,
  ): Promise<StepStart> {
    const { step, entry, diagnostics: stepFindings } = await stepOf(tag, task);
    const choiceOfNew = () => chooseStepAgent({ given, step: entry, offered, unavailable, defaultAgent: agent });
    const listed = await chats.list(tag, task);
    const latest = listed.chats.at(-1);
    if (restart && latest?.chat.step === step) {
      // Chosen before the end, so a refused agent leaves the old chat running.
      const choice = await choiceOfNew();
      await runner.end(latest, { client });
      // The agent of the old chat can move the task to another step before it stops.
      const now = await stepOf(tag, task);
      if (now.step !== step) throw movedTo(latest, now.step);
      return launch(tag, task, step, client, choice, [...now.diagnostics, ...listed.diagnostics]);
    }

    const diagnostics = [...stepFindings, ...listed.diagnostics];
    if (!restart && latest !== undefined && continues(latest, step)) {
      if (given !== undefined && given !== latest.chat.agent) throw agentDiffers(latest, given);
      return { live: latest, started: false, diagnostics };
    }
    return launch(tag, task, step, client, await choiceOfNew(), diagnostics);
  }

  return {
    start: (tag, task, client, restart, given) =>
      locked(taskKey(tag, task), () => startOf(tag, task, client, restart, given)),

    async startProject(tag, { text, client, options, agent: given, files }) {
      // The runner answers `project-invalid` for a tag with an invalid form.
      await host.open(tag);
      // A body with no text has a file, whose name has a character that is not whitespace.
      const title = titleOf(text) || titleOf(files![0]!.name);
      return withDaemonRefusal(runner.startProjectChat({
        tag,
        title,
        agent: given ?? await agent(),
        text,
        client,
        ...(options === undefined ? {} : { options }),
        ...(files === undefined ? {} : { files }),
      }));
    },
  };
}
