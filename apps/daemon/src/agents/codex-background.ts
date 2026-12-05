// The commands that Codex runs in the background for one agent process. The
// signal is in the updates of codex-acp: an `execute` tool call that is still
// open after its turn runs in the background, and its update with `completed`
// or `failed` ends it. The mark is in the title of the call only while the
// command parser of Codex keeps the shell comment. The real-Codex case "holds
// the idle stop while a background job runs, and shows its end at once" fails
// when either changes.

import type { AcpObject } from "@tasma/protocol";
import type { BackgroundCommands, BackgroundState, RunningCommand } from "./adapter.js";
import { commandName } from "./background-name.js";

export const CODEX_BACKGROUND_RULE = "Rule of this application: when you start a shell command that you do not wait for, so that it can still run after your reply, end the command line with a shell comment that holds one of two marks. Use `# [job]` when the command ends by itself, for example tests or a build: `npm test # [job]`. Use `# [service]` when the command runs until something stops it, for example a dev server or a watcher: `npm run dev # [service]`. Put nothing after the mark. Give no mark to a command that you wait for. Start a marked command directly, with no `&` and no `nohup`: the tool keeps it running.";

const MARK = /\s#\s*\[(job|service)\]\s*$/;

const END_STATUSES: ReadonlySet<unknown> = new Set(["completed", "failed"]);

/** `listed`: a call of `running()` found it running. */
type Command = RunningCommand & { ended: boolean; listed: boolean };

function described(title: string): RunningCommand {
  const mark = MARK.exec(title);
  if (mark === null) return { mark: undefined, name: commandName(title) };
  return { mark: mark[1] as RunningCommand["mark"], name: commandName(title.slice(0, mark.index)) };
}

/** The background commands of one agent process. */
export function codexBackground(): BackgroundCommands {
  const commands = new Map<string, Command>();

  /** The record of the call that the update ends. */
  function endedBy(update: AcpObject): Command | undefined {
    const { toolCallId } = update;
    if (update.sessionUpdate !== "tool_call_update" || !END_STATUSES.has(update.status) || typeof toolCallId !== "string") return undefined;
    return commands.get(toolCallId);
  }

  return {
    note(update) {
      const { toolCallId } = update;
      if (update.sessionUpdate === "tool_call") {
        if (typeof toolCallId !== "string" || update.kind !== "execute" || END_STATUSES.has(update.status)) return;
        const title = typeof update.title === "string" ? update.title : "";
        commands.set(toolCallId, { ...described(title), ended: false, listed: false });
        return;
      }
      const command = endedBy(update);
      if (command !== undefined) command.ended = true;
    },

    running() {
      const state: BackgroundState = { running: [], jobsEnded: 0 };
      for (const [toolCallId, command] of commands) {
        if (command.ended) {
          commands.delete(toolCallId);
          if (command.listed && command.mark === "job") state.jobsEnded += 1;
        } else {
          command.listed = true;
          state.running.push({ mark: command.mark, name: command.name, toolCallId });
        }
      }
      return Promise.resolve(state);
    },

    commandEnded: (update) => endedBy(update)?.listed === true,
  };
}
