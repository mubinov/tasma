import type { TriggerMatch } from "@assistant-ui/react";
import type { ChatAgent } from "@tasma/protocol";
import type { ChatCommand } from "./chat-fold";
import { spoken } from "./chat-messages";

/** The commands of each agent that the menu never shows. */
export const HIDDEN_COMMANDS: Readonly<Record<ChatAgent, readonly string[]>> = {
  claude: ["plugin", "remote-control"],
  codex: ["logout", "plan"],
};

const SPOKEN_DESCRIPTION_LIMIT = 100;

const SENTENCE_END = /[.!?](?=\s|$)/u;

const WORD_END = /\s/u;

/** The commands of the menu: the list of the agent without its hidden commands. */
export function menuCommands(agent: ChatAgent, commands: readonly ChatCommand[]): readonly ChatCommand[] {
  const hidden = HIDDEN_COMMANDS[agent];
  return commands.filter(({ name }) => !hidden.includes(name));
}

/**
 * The commands whose name holds the search, with no regard to case. The names
 * that start with the search come first, and a `$` before a name does not
 * count. Each part keeps the order of the list.
 */
export function searchCommands(commands: readonly ChatCommand[], search: string): readonly ChatCommand[] {
  if (search === "") {
    return commands;
  }

  const text = search.toLowerCase();
  const starts: ChatCommand[] = [];
  const holds: ChatCommand[] = [];
  for (const command of commands) {
    const name = command.name.toLowerCase();
    if (name.startsWith(text) || (name.startsWith("$") && name.startsWith(text, 1))) {
      starts.push(command);
    } else if (name.includes(text)) {
      holds.push(command);
    }
  }
  return [...starts, ...holds];
}

/** The text of a command in its row and in the message field. Codex reads a skill as `$<skill>` with no `/`. */
export function commandText(name: string): string {
  return name.startsWith("$") ? name : `/${name}`;
}

/** The accessible name of a row: its full text. */
export function commandLabel({ name, description, hint }: ChatCommand): string {
  return joined([commandText(name), hint, description]);
}

/** What a screen reader says for a row: the command text, the hint, and the first sentence of the description. */
export function commandWords({ name, description, hint }: ChatCommand): string {
  const end = SENTENCE_END.exec(description);
  const sentence = end === null ? description : description.slice(0, end.index + 1);

  return joined([commandText(name), hint, spoken(sentence, SPOKEN_DESCRIPTION_LIMIT)]);
}

function joined(parts: readonly (string | undefined)[]): string {
  return parts.filter((part) => part !== undefined && part !== "").join(", ");
}

/**
 * A `/` at the start of the field, with the caret in its first word. The
 * search is the text from the `/` to the caret, and a pick replaces the whole
 * first word.
 */
export function matchCommand(text: string, caret: number): TriggerMatch | null {
  if (!text.startsWith("/") || caret < 1) {
    return null;
  }

  const space = WORD_END.exec(text);
  const end = space === null ? text.length : space.index;
  return caret > end ? null : { query: text.slice(1, caret), offset: 0, endOffset: end };
}
