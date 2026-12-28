// What one agent configures for its chats, so that the ACP client in `acp.ts`
// holds nothing of any one agent.

import type { AcpObject, ChatAgent, ChatLimit } from "@tasma/protocol";

/** The flag that runs the daemon binary as the ACP server of one agent: `tasma-daemon --agent <name>`. */
export const AGENT_MODE = "--agent";

/** The reason for an agent that no adapter of the daemon serves. */
export function cannotRun(agent: string): string {
  return `Tasma cannot run ${agent} yet`;
}

export type AgentEnv = Record<string, string | undefined>;

export type AgentLaunch = { command: string; args: string[]; env: AgentEnv };

/**
 * `missing` when the agent binary is not on the `PATH` of the environment, so
 * that another environment can be tried, and `failed` for any other reason the
 * agent cannot run. Each text is the reason for the log.
 */
export type LaunchResult = AgentLaunch | { missing: string } | { failed: string };

/**
 * A command that the agent started in the background and that still runs.
 * `toolCallId`: the open ACP tool call that runs the command, when the agent
 * keeps one open for it.
 */
export type RunningCommand = { mark: "job" | "service" | undefined; name: string; toolCallId?: string };

/** `jobsEnded`: the `job` commands that this check found ended. A later check does not count them again. */
export type BackgroundState = { running: RunningCommand[]; jobsEnded: number };

export type BackgroundCommands = {
  /**
   * Reads one session update of the agent, before `filterUpdate` drops a part
   * of it. `subagent` is true for an update of a subagent.
   */
  note(update: AcpObject, subagent?: boolean): void;
  /**
   * A command that it cannot check counts as not running. The runner calls it
   * only while no prompt is open, so a command that is open at a call runs in
   * the background.
   */
  running(): Promise<BackgroundState>;
  /**
   * Whether the update marks the end of an own turn of the agent. With no
   * member, the runner tracks no own turn of the agent.
   */
  ownTurnEnded?(update: AcpObject): boolean;
  /** Whether the update ended a command that a call of `running()` found running. The runner calls it after `note`. */
  commandEnded?(update: AcpObject): boolean;
  /**
   * Drops the commands that subagents started, also from a call of `running()`
   * that has not ended. Only for an agent with `cancelStopsSubagents`: its
   * cancel ends these commands, also those of a subagent that ended before.
   */
  dropSubagentCommands?(): void;
};

/** What a limit watch gives for one update: a limit message, other output of the main agent, or nothing. */
export type LimitSignal = ChatLimit | "output" | undefined;

export type LimitWatch = {
  /** Reads one session update, before `filterUpdate` drops a part of it. */
  update?(update: AcpObject): LimitSignal;
  /** The limit when the error that a request of the agent ended with is a usage limit. */
  failure(error: unknown): ChatLimit | undefined;
  /** Whether a prompt that is not a command and ends with no error, not cancelled, shows that the agent is free. */
  turnEndFrees?: boolean;
};

export type AgentAdapter = {
  agent: ChatAgent;
  /** Gives a result rather than throwing when the agent cannot run here. */
  launch(env: AgentEnv): LaunchResult;
  /** Whether the agent is logged in: `undefined` when it cannot tell. */
  loggedIn(env: AgentEnv, signal: AbortSignal): Promise<boolean | undefined>;
  /** The fixed paths that hold the tasma skill of this agent in `env`. Never a wide search. */
  skillFiles(env: AgentEnv): string[];
  /** Whether the agent itself lists the tasma skill: `false` with no binary, `undefined` when it cannot tell. */
  skillListed(env: AgentEnv, signal: AbortSignal): Promise<boolean | undefined>;
  /** The name of the agent for `npx skills add -a`. */
  skillsAgent: string;
  /**
   * Runs the ACP server of the agent in this process, over its stdin and
   * stdout. Only an agent whose ACP server is code of the daemon has it.
   */
  serve?(): Promise<void>;
  /** The reason a chat fails with when the agent refuses with `auth_required` (-32000). */
  notLoggedIn: string;
  /** The reason a chat fails with when the agent no longer has the session of the chat. */
  sessionGone: string;
  /** The reason a project chat fails with when the agent no longer has the session of the chat. */
  projectSessionGone: string;
  /**
   * Whether the reason of a failed `session/resume` means that the agent no
   * longer has the session. Only an agent that answers a resume of a missing
   * session with an error other than `resource_not_found` (-32002) needs it.
   */
  sessionLost?(reason: string): boolean;
  /**
   * An invalid request (-32600) as the answer to a prompt that starts with a
   * command means that the agent refused the command. Without it, the refusal
   * can have another cause, for example an image that the model does not take.
   */
  refusesCommands?: true;
  /** Gives the update as the log keeps it: a new object when it changes anything. */
  filterUpdate(update: AcpObject): AcpObject;
  /** The `_meta` of `session/new` and `session/resume` of a step chat. */
  sessionMeta?: AcpObject;
  /** The `_meta` of `session/new` and `session/resume` of a project chat. */
  projectSessionMeta?(tag: string): AcpObject;
  /**
   * The text that `session/new` and `session/resume` of a step chat append to
   * the system prompt, in the standard ACP field `systemPrompt`.
   */
  stepSystemPrompt?: string;
  /**
   * The text that `session/new` and `session/resume` of a project chat append
   * to the system prompt, in the standard ACP field `systemPrompt`.
   */
  projectSystemPrompt?(tag: string): string;
  /**
   * The `_meta` of `session/new` of a refresh of the options: a session with no
   * message that the agent must not keep. An adapter with no value gets no refresh.
   */
  optionsSessionMeta?: AcpObject;
  /** The background commands of one agent process. `log` takes each line for the log of the daemon. */
  backgroundCommands?(log: (cause: string) => void): BackgroundCommands;
  /** The `description` of a subagent of the agent is its role. Without it, it can be a prompt. */
  subagentRoles?: true;
  /** The agent starts an own turn by itself after its last background subagent ends. */
  continuesAfterSubagents?: true;
  /** A cancel of the session also stops its subagents. Without it, the runner cancels each subagent. */
  cancelStopsSubagents?: true;
  /** One watch for each agent process. */
  limits?(): LimitWatch;
  /**
   * The runner sends `session/close` before it ends the process of a chat with
   * an open session. Only an agent whose background commands can outlive its
   * process has it.
   */
  closeBeforeEnd?: true;
};
