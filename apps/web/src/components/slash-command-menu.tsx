import type { ComposerPopoverProps } from "@kit/components/assistant-ui/elements/thread.aui";
import type { ChatAgent } from "@tasma/protocol";
import type { ReactNode } from "react";
import type { ChatCommand } from "../lib/chat-fold";
import { chatAgentName } from "../lib/chat-messages";
import {
  commandLabel,
  commandText,
  commandWords,
  matchCommand,
  menuCommands,
  searchCommands,
} from "../lib/slash-commands";
import { ComposerPopover } from "./composer-popover";

/** What the menu takes from its host. */
export type SlashCommandInput = {
  agent: ChatAgent;
  /** The list of the agent, with the commands that the menu hides. */
  commands: readonly ChatCommand[];
  /** A turn runs. The menu does not open during a turn. */
  running: boolean;
  /** False turns the trigger off, as a turn does. Absent, the menu is available. */
  available?: boolean;
  /** The text of the popover when the agent has no command. Absent, the text says that the agent sent none yet. */
  noCommands?: string;
};

function commandKey({ name }: ChatCommand): string {
  return name;
}

function commandInsert({ name }: ChatCommand): string {
  return commandText(name);
}

function commandCount(rows: number): string {
  return rows === 1 ? "1 command" : `${String(rows)} commands`;
}

/** The description is cut first, then the hint, then the command text. */
function commandRow({ name, description, hint }: ChatCommand): ReactNode {
  return (
    <>
      <span className="min-w-0 truncate font-mono text-sm text-text">{commandText(name)}</span>
      <span className="flex min-w-0 flex-1 items-center gap-2.5">
        {hint !== undefined && <span className="min-w-0 truncate font-mono text-xs-plus text-dim">{hint}</span>}
        <span className="min-w-0 flex-1 truncate text-subtle">{description}</span>
      </span>
    </>
  );
}

/** The menu of the commands and the skills of the agent, which `/` at the start of the message field opens. */
export function SlashCommandMenu(
  { card, onState, agent, commands, running, available = true, noCommands }: ComposerPopoverProps & SlashCommandInput,
): ReactNode {
  const name = chatAgentName(agent);
  const menu = menuCommands(agent, commands);

  return (
    <ComposerPopover
      card={card}
      onState={onState}
      char="/"
      match={matchCommand}
      enabled={!running && available}
      closedWords={running ? `Commands closed. ${name} is working.` : "Commands closed."}
      items={menu}
      search={searchCommands}
      keyOf={commandKey}
      rowContent={commandRow}
      label={commandLabel}
      words={commandWords}
      insert={commandInsert}
      empty={(query) => {
        if (menu.length === 0) {
          const words = noCommands ?? `${name} has not sent its commands yet.`;
          return { content: words, words };
        }
        return {
          content: (
            <>
              {"No command matches "}
              <code className="font-mono text-xs-plus text-text wrap-anywhere">{`/${query}`}</code>
              .
            </>
          ),
          words: `No command matches /${query}.`,
        };
      }}
      count={commandCount}
      listName="Commands"
    />
  );
}
