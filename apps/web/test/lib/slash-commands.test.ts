import { describe, expect, it } from "vitest";
import type { ChatCommand } from "../../src/lib/chat-fold";
import {
  commandLabel,
  commandText,
  commandWords,
  HIDDEN_COMMANDS,
  matchCommand,
  menuCommands,
  searchCommands,
} from "../../src/lib/slash-commands";

function command(name: string, description = `The ${name} command.`, hint?: string): ChatCommand {
  return { name, description, ...(hint === undefined ? {} : { hint }) };
}

function names(commands: readonly ChatCommand[]): string[] {
  return commands.map(({ name }) => name);
}

describe("HIDDEN_COMMANDS and menuCommands", () => {
  const LIST = [
    command("review"),
    command("logout"),
    command("plan"),
    command("plugin"),
    command("remote-control"),
    command("status"),
    command("$planner"),
  ];

  it("hide Claude plugin and remote-control, by the exact name", () => {
    expect(HIDDEN_COMMANDS.claude).toEqual(["plugin", "remote-control"]);
    expect(names(menuCommands("claude", LIST))).toEqual(["review", "logout", "plan", "status", "$planner"]);
  });

  it("hide Codex logout and plan, by the exact name", () => {
    expect(HIDDEN_COMMANDS.codex).toEqual(["logout", "plan"]);
    expect(names(menuCommands("codex", LIST))).toEqual(["review", "plugin", "remote-control", "status", "$planner"]);
  });
});

describe("searchCommands", () => {
  const LIST = [
    command("security-review"),
    command("init"),
    command("review"),
    command("$release-notes"),
    command("Release"),
    command("mcp:docs:search"),
    command("preview"),
  ];

  it("keeps the whole list in its order for an empty search", () => {
    expect(searchCommands(LIST, "")).toBe(LIST);
  });

  it("keeps the names that hold the search, with no regard to case", () => {
    expect(names(searchCommands(LIST, "VIEW"))).toEqual(["security-review", "review", "preview"]);
    expect(names(searchCommands(LIST, "docs:"))).toEqual(["mcp:docs:search"]);
    expect(searchCommands(LIST, "deploy")).toEqual([]);
  });

  it("puts the names that start with the search first, each part in the order of the list", () => {
    expect(names(searchCommands(LIST, "re"))).toEqual(["review", "$release-notes", "Release", "security-review", "preview"]);
  });

  it("counts a name with a leading $ as one that starts with the search", () => {
    expect(names(searchCommands(LIST, "rel"))).toEqual(["$release-notes", "Release"]);
    expect(names(searchCommands(LIST, "$rel"))).toEqual(["$release-notes"]);
  });
});

describe("commandText", () => {
  it("puts / before a name, and leaves a $ name as it is", () => {
    expect(commandText("review")).toBe("/review");
    expect(commandText("mcp:docs:search")).toBe("/mcp:docs:search");
    expect(commandText("$release-notes")).toBe("$release-notes");
  });
});

describe("commandLabel", () => {
  it("joins the command text, the hint and the whole description", () => {
    const description = `Make the conversation shorter. ${"Keep a summary. ".repeat(10).trim()}`;

    expect(commandLabel(command("compact", description, "[instructions]"))).toBe(`/compact, [instructions], ${description}`);
    expect(commandLabel(command("$release-notes", "Write the notes."))).toBe("$release-notes, Write the notes.");
    expect(commandLabel(command("status", ""))).toBe("/status");
  });
});

describe("commandWords", () => {
  it("says the command text, the hint and the first sentence of the description, joined by commas", () => {
    expect(commandWords(command("compact", "Make the conversation shorter. Keep a summary.", "[instructions]")))
      .toBe("/compact, [instructions], Make the conversation shorter.");
    expect(commandWords(command("review", "Review the changes of the current branch")))
      .toBe("/review, Review the changes of the current branch");
    expect(commandWords(command("$release-notes", "Write the notes! Then stop.")))
      .toBe("$release-notes, Write the notes!");
  });

  it("keeps a full stop inside a word, and leaves out an empty description", () => {
    expect(commandWords(command("bump", "Set version 2.0 in package.json now.")))
      .toBe("/bump, Set version 2.0 in package.json now.");
    expect(commandWords(command("status", ""))).toBe("/status");
  });

  it("cuts the description to 100 characters with an ellipsis", () => {
    const long = `${"word ".repeat(30).trim()}.`;
    const words = commandWords(command("long", long));
    const description = words.slice("/long, ".length);

    expect([...description]).toHaveLength(100);
    expect(description).toBe(`${long.slice(0, 99)}…`);
    expect(commandWords(command("exact", "a".repeat(100)))).toBe(`/exact, ${"a".repeat(100)}`);
  });
});

describe("matchCommand", () => {
  it("matches a / at the start, with the text up to the caret as the search and the first word as the span", () => {
    expect(matchCommand("/", 1)).toEqual({ query: "", offset: 0, endOffset: 1 });
    expect(matchCommand("/rev", 4)).toEqual({ query: "rev", offset: 0, endOffset: 4 });
    expect(matchCommand("/review the branch", 3)).toEqual({ query: "re", offset: 0, endOffset: 7 });
    expect(matchCommand("/review\nnext", 7)).toEqual({ query: "review", offset: 0, endOffset: 7 });
    expect(matchCommand("/review\tnext", 1)).toEqual({ query: "", offset: 0, endOffset: 7 });
  });

  it("does not match a / after other text, a caret before or out of the first word, or no /", () => {
    expect(matchCommand(" /rev", 5)).toBeNull();
    expect(matchCommand("see /rev", 8)).toBeNull();
    expect(matchCommand("/rev", 0)).toBeNull();
    expect(matchCommand("/rev ", 5)).toBeNull();
    expect(matchCommand("/rev\nx", 6)).toBeNull();
    expect(matchCommand("rev", 3)).toBeNull();
    expect(matchCommand("", 0)).toBeNull();
  });
});
