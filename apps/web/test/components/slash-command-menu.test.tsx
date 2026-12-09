import {
  AssistantRuntimeProvider,
  useExternalStoreRuntime,
  type AppendMessage,
  type QueueItemState,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { Thread, type ComposerPopoverProps, type ThreadComponents } from "@kit/components/assistant-ui/elements/thread.aui";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { flushSync } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { create } from "zustand";
import { ComposerPopover } from "../../src/components/composer-popover";
import { SlashCommandMenu, type SlashCommandInput } from "../../src/components/slash-command-menu";
import type { ChatCommand } from "../../src/lib/chat-fold";
import { messageText } from "../../src/lib/chat-messages";
import { stubThreadDom } from "../helpers";
import { frame } from "../setup/notice-store";

const COMMANDS: readonly ChatCommand[] = [
  { name: "review", description: "Review the changes of the current branch" },
  { name: "compact", description: "Make the conversation shorter. Keep a summary.", hint: "[instructions]" },
  { name: "context", description: "Show the use of the context window" },
  { name: "init", description: "Write a file of instructions for this project" },
  { name: "security-review", description: "Check the pending changes for security problems" },
  { name: "mcp:docs:search", description: "Search the docs of the shop" },
];

const OPEN_WORDS = "6 commands. /review, Review the changes of the current branch";

const MESSAGES: readonly ThreadMessageLike[] = [
  { id: "u1", role: "user", content: "The totals have a wrong gap." },
  { id: "a1", role: "assistant", content: "I removed the top margin of the totals." },
];

const NO_ITEMS: readonly QueueItemState[] = [];

const useInput = create<SlashCommandInput>(() => ({ agent: "claude", commands: COMMANDS, running: false }));

let sent: string[] = [];

function Menu(props: ComposerPopoverProps): ReactNode {
  return <SlashCommandMenu {...props} {...useInput()} />;
}

function RequestPanel(): ReactNode {
  return <p data-testid="request-panel">No request</p>;
}

const COMPONENTS: ThreadComponents = { ComposerAbove: RequestPanel, ComposerPopover: Menu };

function Chat({ components }: { components: ThreadComponents }): ReactNode {
  const running = useInput((s) => s.running);
  const take = (message: AppendMessage) => {
    sent.push(messageText(message));
  };
  const runtime = useExternalStoreRuntime({
    messages: MESSAGES,
    convertMessage: (message: ThreadMessageLike) => message,
    isRunning: running,
    queue: {
      items: NO_ITEMS,
      steerItems: NO_ITEMS,
      enqueue: take,
      steer: take,
      move: () => undefined,
      edit: () => undefined,
      remove: () => undefined,
    },
    onNew: async () => undefined,
  });

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <Thread autoFocus={false} components={components} />
    </AssistantRuntimeProvider>
  );
}

function field(): HTMLTextAreaElement {
  return screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message input" });
}

function listbox(): HTMLElement | null {
  return screen.queryByRole("listbox", { name: "Commands" });
}

function rows(): HTMLElement[] {
  return within(listbox()!).getAllByRole("option");
}

/** The command text of each row. */
function rowTexts(): string[] {
  return rows().map((row) => row.getAttribute("aria-label")!.split(", ")[0]!);
}

function highlighted(): string {
  return within(listbox()!).getByRole("option", { selected: true }).getAttribute("aria-label")!.split(", ")[0]!;
}

/** The element that the field names in `aria-controls`. */
function controlled(): HTMLElement | null {
  const id = field().getAttribute("aria-controls");
  return id === null ? null : document.getElementById(id);
}

function liveRegion(): HTMLElement {
  return document.querySelector<HTMLElement>('.aui-thread-viewport-footer > p[role="status"]')!;
}

function setInput(input: Partial<SlashCommandInput>): void {
  act(() => {
    useInput.setState(input);
  });
}

async function frames(): Promise<void> {
  await frame();
  await frame();
}

/** A wait longer than the pause in typing after which the live region says the search result. */
async function typingPause(): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, 350);
  });
}

async function show(input: Partial<SlashCommandInput> = {}, components: ThreadComponents = COMPONENTS) {
  useInput.setState(input);
  render(<Chat components={components} />);
  await screen.findByRole("textbox", { name: "Message input" });
  return userEvent.setup();
}

/** Opens the chat and types the text in the field. */
async function typed(text: string, input: Partial<SlashCommandInput> = {}) {
  const user = await show(input);
  await user.type(field(), text);
  return user;
}

/** jsdom has no layout: rows 32px high below a padding of 6px, in a list that shows `visible` rows. */
function stubRows(visible: number): void {
  const scrolled = new WeakMap<Element, number>();
  const option = (element: HTMLElement) => element.getAttribute("role") === "option";
  const list = (element: HTMLElement) => element.getAttribute("role") === "listbox";
  const getters: Record<string, (this: HTMLElement) => number> = {
    offsetTop() {
      return option(this) ? 6 + [...this.parentElement!.children].indexOf(this) * 32 : 0;
    },
    offsetHeight() {
      return option(this) ? 32 : 0;
    },
    clientHeight() {
      return list(this) ? visible * 32 : 0;
    },
    scrollHeight() {
      return list(this) ? 12 + this.children.length * 32 : 0;
    },
  };
  const names = [...Object.keys(getters), "scrollTop"];
  const saved = names.map((name) => [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)] as const);

  for (const [name, get] of Object.entries(getters)) {
    Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get });
  }
  Object.defineProperty(HTMLElement.prototype, "scrollTop", {
    configurable: true,
    get(this: HTMLElement) {
      return scrolled.get(this) ?? 0;
    },
    set(this: HTMLElement, value: number) {
      scrolled.set(this, value);
    },
  });
  onTestFinished(() => {
    for (const [name, descriptor] of saved) {
      if (descriptor === undefined) {
        Reflect.deleteProperty(HTMLElement.prototype, name);
      } else {
        Object.defineProperty(HTMLElement.prototype, name, descriptor);
      }
    }
  });
}

beforeEach(() => {
  stubThreadDom();
  sent = [];
});

afterEach(() => {
  cleanup();
  useInput.setState({ agent: "claude", commands: COMMANDS, running: false, available: undefined, noCommands: undefined });
});

describe("the / menu opens", () => {
  it("for a / at the start of the focused field, above the card, with the commands in their order", async () => {
    await typed("/");

    expect(rowTexts()).toEqual(["/review", "/compact", "/context", "/init", "/security-review", "/mcp:docs:search"]);
    expect(highlighted()).toBe("/review");
    const box = screen.getByTestId("request-panel").parentElement!;
    expect(box.contains(field())).toBe(true);
    expect(box.contains(listbox())).toBe(false);
    expect(listbox()!.closest(".aui-thread-viewport-footer")).not.toBeNull();
  });

  it("not after other text", async () => {
    const user = await typed(" /");
    expect(listbox()).toBeNull();

    await user.clear(field());
    await user.type(field(), "see /");
    expect(listbox()).toBeNull();
  });

  it("not during a turn, where Enter sends the text of a command as a steer", async () => {
    const user = await show({ running: true });

    await user.type(field(), "/context");
    expect(listbox()).toBeNull();
    expect(field().getAttribute("aria-autocomplete")).toBeNull();

    await user.keyboard("{Enter}");
    expect(sent).toEqual(["/context"]);
  });

  it("not without the focus, and again when the field takes the focus back", async () => {
    await typed("/");

    act(() => {
      field().blur();
    });
    expect(listbox()).toBeNull();

    act(() => {
      field().focus();
    });
    expect(listbox()).not.toBeNull();
  });

  it("with the commands whose name holds the search, those that start with it first", async () => {
    await typed("/RE");

    expect(rowTexts()).toEqual(["/review", "/security-review"]);
    expect(highlighted()).toBe("/review");
  });

  it("with a row that shows the command, the hint and the description, and has its full text as its name", async () => {
    await typed("/comp");

    const [row] = rows();
    expect(row!.getAttribute("aria-label")).toBe("/compact, [instructions], Make the conversation shorter. Keep a summary.");
    expect([...row!.querySelectorAll("span")].map((span) => span.textContent)).toEqual([
      "/compact",
      "[instructions]Make the conversation shorter. Keep a summary.",
      "[instructions]",
      "Make the conversation shorter. Keep a summary.",
    ]);
  });
});

describe("the / menu closes", () => {
  it("on a space, a line break and a blur, with the text kept", async () => {
    const user = await typed("/re");

    await user.keyboard(" ");
    expect(listbox()).toBeNull();
    expect(field().value).toBe("/re ");

    await user.keyboard("{Backspace}");
    expect(listbox()).not.toBeNull();
    await user.keyboard("{Shift>}{Enter}{/Shift}");
    expect(listbox()).toBeNull();
    expect(field().value).toBe("/re\n");
    expect(sent).toEqual([]);
  });

  it("when the caret leaves the first word, and opens when it comes back", async () => {
    const user = await typed("/re more");

    expect(listbox()).toBeNull();
    await user.keyboard("{ArrowLeft>5/}");
    expect(listbox()).not.toBeNull();
    expect(rowTexts()).toEqual(["/review", "/security-review"]);

    await user.keyboard("{Home}");
    expect(listbox()).toBeNull();
  });

  it("at once when a turn starts, with no key after it", async () => {
    await typed("/re");

    setInput({ running: true });

    expect(listbox()).toBeNull();
    expect(field().value).toBe("/re");
  });
});

describe("a pick", () => {
  it("by Down and Enter inserts the command and one space, and sends nothing", async () => {
    const user = await typed("/");

    await user.keyboard("{ArrowDown}{Enter}");

    expect(field().value).toBe("/compact ");
    expect(listbox()).toBeNull();
    expect(sent).toEqual([]);
    expect(document.activeElement).toBe(field());
  });

  it("by Up wraps to the last row, and Tab inserts it", async () => {
    const user = await typed("/");

    await user.keyboard("{ArrowUp}");
    expect(highlighted()).toBe("/mcp:docs:search");
    await user.keyboard("{Tab}");

    expect(field().value).toBe("/mcp:docs:search ");
    expect(document.activeElement).toBe(field());
  });

  it("by a click keeps the focus in the field, whose rows take no focus", async () => {
    const user = await typed("/");

    for (const row of rows()) {
      expect(row.tagName).toBe("DIV");
      expect(row.hasAttribute("tabindex")).toBe(false);
    }
    await user.click(rows()[3]!);

    expect(field().value).toBe("/init ");
    expect(document.activeElement).toBe(field());
  });

  it("is not lost to a press on the list outside the rows or on the empty text, which keeps the focus in the field", async () => {
    const user = await typed("/");

    await user.pointer({ keys: "[MouseLeft]", target: listbox()! });
    expect(document.activeElement).toBe(field());
    expect(listbox()).not.toBeNull();

    await user.keyboard("xyz");
    await user.pointer({ keys: "[MouseLeft]", target: controlled()!.querySelector("p")! });
    expect(document.activeElement).toBe(field());
    expect(controlled()?.textContent).toBe("No command matches /xyz.");
  });

  it("replaces the whole first word and puts the caret after the inserted space", async () => {
    const user = await typed("/rexyz the branch");

    await user.keyboard("{ArrowLeft>14/}");
    expect(highlighted()).toBe("/review");
    await user.keyboard("{Enter}");

    expect(field().value).toBe("/review the branch");
    expect(field().selectionStart).toBe("/review ".length);
    expect(field().selectionEnd).toBe("/review ".length);
  });

  it("of the command that the first word holds keeps the text, and the caret stays after the space", async () => {
    const user = await typed("/review the branch");

    await user.keyboard("{ArrowLeft>14/}");
    await user.keyboard("{Enter}");
    expect(field().value).toBe("/review the branch");
    expect(field().selectionStart).toBe("/review ".length);

    await user.keyboard("x");
    expect(field().value).toBe("/review xthe branch");
    expect(field().selectionStart).toBe("/review x".length);
  });

  it("with a mouse button down on the field out of the first word inserts at the caret of the kit, and says it", async () => {
    const user = await typed("/re the branch");

    await user.keyboard("{ArrowLeft>11/}");
    await user.pointer({ keys: "[MouseLeft>]", target: field(), offset: "/re the".length });
    expect(field().selectionStart).toBe("/re the".length);
    await user.keyboard("{Enter}");
    await user.pointer({ keys: "[/MouseLeft]", target: field() });

    expect(field().value).toBe("/review the branch");
    expect(liveRegion().textContent).toBe("Inserted /review");
  });
});

describe("Escape", () => {
  it("closes the popover with the text kept, and it stays closed for the same /", async () => {
    const user = await typed("/re");

    await user.keyboard("{Escape}");
    expect(listbox()).toBeNull();
    expect(field().value).toBe("/re");

    await user.keyboard("v{Backspace}{Backspace}{Backspace}");
    expect(field().value).toBe("/");
    expect(listbox()).toBeNull();

    await user.keyboard("{Backspace}/");
    expect(listbox()).not.toBeNull();
  });

  it("opens again after a send", async () => {
    const user = await typed("/xyz");

    await user.keyboard("{Escape}{Enter}");
    expect(sent).toEqual(["/xyz"]);

    await user.keyboard("/");
    expect(listbox()).not.toBeNull();
  });

  it("keeps the popover closed for the same / when the close of the kit commits before the key reaches the field", async () => {
    const user = await typed("/re");
    const commit = (): void => {
      // eslint-disable-next-line @eslint-react/dom-no-flush-sync -- the microtasks after each listener of a user key
      flushSync(() => undefined);
    };
    document.addEventListener("keydown", commit, { capture: true });
    onTestFinished(() => {
      document.removeEventListener("keydown", commit, { capture: true });
    });

    await user.keyboard("{Escape}");
    expect(listbox()).toBeNull();

    await user.keyboard("v{ArrowLeft}");
    expect(field().value).toBe("/rev");
    expect(listbox()).toBeNull();
  });

  it("that ends a composition goes to the composition, and the popover stays open", async () => {
    await typed("/re");

    fireEvent.keyDown(field(), { key: "Escape", keyCode: 229 });

    expect(listbox()).not.toBeNull();
  });
});

describe("with no row", () => {
  it("Enter sends the message as the field holds it", async () => {
    const user = await typed("/deploy");

    await user.keyboard("{Enter}");

    expect(sent).toEqual(["/deploy"]);
    expect(field().value).toBe("");
  });

  it("Tab moves the focus to the next control, and the popover opens again with the focus", async () => {
    const user = await typed("/deploy");

    await user.tab();
    expect(document.activeElement).not.toBe(field());
    expect(field().value).toBe("/deploy");
    expect(controlled()).toBeNull();

    await user.click(field());
    await user.keyboard("{End}");
    expect(controlled()?.textContent).toBe("No command matches /deploy.");
  });

  it("Up and Down close the popover until the next change of the text, and the kit does not take them", async () => {
    const user = await typed("/zzz");

    expect(fireEvent.keyDown(field(), { key: "ArrowDown" })).toBe(true);
    expect(controlled()).toBeNull();
    expect(fireEvent.keyDown(field(), { key: "ArrowDown" })).toBe(true);

    await user.keyboard("z");
    expect(controlled()?.textContent).toBe("No command matches /zzzz.");
    expect(fireEvent.keyDown(field(), { key: "ArrowUp", metaKey: true })).toBe(true);
    expect(controlled()).toBeNull();
  });

  it("Enter and Tab that end a composition go to the composition", async () => {
    await typed("/deploy");

    fireEvent.keyDown(field(), { key: "Enter", keyCode: 229 });
    fireEvent.keyDown(field(), { key: "Tab", keyCode: 229 });

    expect(sent).toEqual([]);
    expect(field().value).toBe("/deploy");
    expect(controlled()?.textContent).toBe("No command matches /deploy.");
  });

  it("says that no command matches, with the search in the mono font, in a box that is not a listbox", async () => {
    await typed("/deploy");

    const popover = controlled()!;
    expect(popover.textContent).toBe("No command matches /deploy.");
    expect(popover.querySelector("code")?.textContent).toBe("/deploy");
    expect(popover.hasAttribute("role")).toBe(false);
    expect(popover.hasAttribute("aria-label")).toBe(false);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("says that the agent has not sent its commands", async () => {
    await typed("/", { agent: "codex", commands: [] });

    expect(controlled()?.textContent).toBe("Codex has not sent its commands yet.");
  });
});

describe("the highlight", () => {
  it("is on the first row at the open and after each change of the search", async () => {
    const user = await typed("/");

    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(highlighted()).toBe("/context");
    await user.keyboard("i");

    expect(rowTexts()).toEqual(["/init", "/review", "/security-review"]);
    expect(highlighted()).toBe("/init");
  });

  it("stays on the same command for a new list that holds it, and goes to the first row for one that does not", async () => {
    const user = await typed("/");

    await user.keyboard("{ArrowDown}{ArrowDown}");
    setInput({ commands: [{ name: "doctor", description: "Check the setup" }, ...COMMANDS] });
    expect(highlighted()).toBe("/context");

    setInput({ commands: COMMANDS.filter(({ name }) => name !== "context") });
    expect(highlighted()).toBe("/review");
  });

  it("follows a pointer that moves, and not a pointer that stays still", async () => {
    await typed("/");

    fireEvent.mouseMove(rows()[2]!, { clientX: 40, clientY: 90 });
    expect(highlighted()).toBe("/context");

    fireEvent.mouseMove(rows()[4]!, { clientX: 40, clientY: 90 });
    expect(highlighted()).toBe("/context");
  });

  it("does not follow a pointer that stood still where the popover opened", async () => {
    const user = await show();

    await user.click(field());
    fireEvent.mouseMove(document.body, { clientX: 40, clientY: 90 });
    await user.keyboard("/");
    fireEvent.mouseMove(rows()[2]!, { clientX: 40, clientY: 90 });

    expect(highlighted()).toBe("/review");
  });

  it("does not follow the first pointer move after the mount", async () => {
    const user = await show();

    act(() => {
      field().focus();
    });
    await user.keyboard("/");
    fireEvent.mouseMove(rows()[2]!, { clientX: 40, clientY: 90 });
    expect(highlighted()).toBe("/review");

    fireEvent.mouseMove(rows()[2]!, { clientX: 41, clientY: 90 });
    expect(highlighted()).toBe("/context");
  });

  it("does not follow a pointer that moved outside the rows while the popover was open, and then stood still", async () => {
    const user = await typed("/rev");

    fireEvent.mouseMove(document.body, { clientX: 40, clientY: 90 });
    await user.keyboard("{Backspace}{Backspace}");
    fireEvent.mouseMove(rows()[2]!, { clientX: 40, clientY: 90 });

    expect(rowTexts()).toEqual(["/review", "/security-review", "/mcp:docs:search"]);
    expect(highlighted()).toBe("/review");
  });

  it("scrolls into the list for a key, a search and a new list, and not for the pointer", async () => {
    stubRows(3);
    const user = await typed("/");
    const list = listbox()!;

    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
    expect(list.scrollTop).toBe(6 + 4 * 32 - 3 * 32);

    await user.keyboard("{ArrowUp}{ArrowUp}{ArrowUp}{ArrowUp}");
    expect(highlighted()).toBe("/mcp:docs:search");
    expect(list.scrollTop).toBe(12 + 6 * 32 - 3 * 32);

    await user.keyboard("{ArrowDown}");
    expect(list.scrollTop).toBe(0);

    fireEvent.mouseMove(rows()[5]!, { clientX: 1, clientY: 1 });
    expect(list.scrollTop).toBe(0);

    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(list.scrollTop).toBe(0);
    list.scrollTop = 60;
    setInput({ commands: [...COMMANDS] });
    expect(highlighted()).toBe("/compact");
    expect(list.scrollTop).toBe(38);

    await user.keyboard("e");
    expect(listbox()!.scrollTop).toBe(0);
  });
});

describe("the attributes", () => {
  it("of the field point to the listbox and the highlighted row while it is open, with no aria-expanded", async () => {
    const user = await typed("/");

    const input = field();
    expect(input.getAttribute("aria-autocomplete")).toBe("list");
    expect(input.getAttribute("aria-haspopup")).toBe("listbox");
    expect(controlled()).toBe(listbox());
    await user.keyboard("{ArrowDown}");
    expect(document.getElementById(input.getAttribute("aria-activedescendant")!)?.getAttribute("aria-label"))
      .toMatch(/^\/compact, /);
    expect(input.hasAttribute("aria-expanded")).toBe(false);
    expect(within(listbox()!).queryByRole("group")).toBeNull();
    expect(rows().map((row) => row.getAttribute("aria-selected"))).toEqual(["false", "true", "false", "false", "false", "false"]);
  });

  it("of the field point to the box with no row, with no haspopup and no active row", async () => {
    await typed("/deploy");

    const input = field();
    expect(input.getAttribute("aria-autocomplete")).toBe("list");
    expect(controlled()?.textContent).toBe("No command matches /deploy.");
    expect(input.hasAttribute("aria-haspopup")).toBe(false);
    expect(input.hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("of the field are gone while it is closed", async () => {
    const user = await typed("/");

    await user.keyboard(" ");

    for (const name of ["aria-autocomplete", "aria-controls", "aria-haspopup", "aria-activedescendant", "aria-expanded"]) {
      expect(field().hasAttribute(name)).toBe(false);
    }
  });
});

describe("the live region", () => {
  it("is in the page before the open, and says the count and the highlighted row at the open", async () => {
    const user = await show();
    expect(liveRegion().textContent).toBe("");

    await user.type(field(), "/");

    expect(liveRegion().textContent).toBe(OPEN_WORDS);
  });

  it("says one command, and says the count again at each open", async () => {
    const words = "1 command. /init, Write a file of instructions for this project";
    const user = await typed("/init");

    await user.keyboard(" {Backspace}");
    expect(liveRegion().textContent).toBe(words);

    await user.keyboard(" {Backspace}");
    expect(liveRegion().textContent).toBe("");
    await frames();
    expect(liveRegion().textContent).toBe(words);
  });

  it("says the row for Up and Down, with the first sentence of its description", async () => {
    const user = await typed("/");

    await user.keyboard("{ArrowDown}");

    expect(liveRegion().textContent).toBe("/compact, [instructions], Make the conversation shorter.");
  });

  it("says nothing for a pointer and for a key in a composition", async () => {
    await typed("/");

    fireEvent.mouseMove(rows()[2]!, { clientX: 5, clientY: 5 });
    fireEvent.keyDown(field(), { key: "ArrowDown", isComposing: true });

    expect(highlighted()).toBe("/context");
    expect(liveRegion().textContent).toBe(OPEN_WORDS);
  });

  it("cuts a long description at 100 characters", async () => {
    const description = `${"Check the long description of a command ".repeat(4).trim()}.`;
    await typed("/", { commands: [{ name: "long", description }] });

    expect(liveRegion().textContent).toBe(`1 command. /long, ${description.slice(0, 99)}…`);
  });

  it("says the search result only after a pause of 300 ms in typing", async () => {
    const user = await typed("/");

    await user.keyboard("re");
    expect(liveRegion().textContent).toBe(OPEN_WORDS);

    await typingPause();
    expect(liveRegion().textContent).toBe("2 commands. /review, Review the changes of the current branch");

    await user.keyboard("x");
    await typingPause();
    expect(liveRegion().textContent).toBe("No command matches /rex.");
  });

  it("drops the words that wait for the pause at a key, a pick and a close", async () => {
    const user = await typed("/");

    await user.keyboard("r{ArrowDown}");
    await user.keyboard("e{Escape}");
    await typingPause();

    expect(liveRegion().textContent).toBe("/security-review, Check the pending changes for security problems");
  });

  it("says the inserted text at a pick", async () => {
    const user = await typed("/");

    await user.keyboard("{ArrowDown}{Enter}");

    expect(liveRegion().textContent).toBe("Inserted /compact");
  });

  it("says a new list that changes the count or the row, and nothing for one that changes neither", async () => {
    const user = await typed("/", { commands: [] });
    expect(liveRegion().textContent).toBe("Claude has not sent its commands yet.");

    setInput({ commands: COMMANDS });
    expect(liveRegion().textContent).toBe(OPEN_WORDS);

    await user.keyboard("{ArrowDown}{ArrowDown}");
    setInput({ commands: [...COMMANDS] });
    await frames();
    expect(liveRegion().textContent).toBe("/context, Show the use of the context window");

    setInput({ commands: [{ name: "doctor", description: "Check the setup" }, ...COMMANDS] });
    expect(liveRegion().textContent).toBe("7 commands. /context, Show the use of the context window");
  });

  it("says that the commands closed for a turn that this field did not start, and nothing for a send", async () => {
    const user = await typed("/xyz");
    await typingPause();

    await user.keyboard("{Enter}");
    setInput({ running: true });
    expect(liveRegion().textContent).toBe("No command matches /xyz.");

    setInput({ running: false });
    await user.type(field(), "/re");
    setInput({ running: true });
    expect(liveRegion().textContent).toBe("Commands closed. Claude is working.");
  });
});

describe("a host that gives the list", () => {
  it("opens nothing while the list is not available, and the field has no popover attributes", async () => {
    await typed("/re", { available: false });

    expect(listbox()).toBeNull();
    expect(field().hasAttribute("aria-controls")).toBe(false);
  });

  it("opens at once when the list comes, and closes when it goes, which the live region says", async () => {
    await typed("/re", { available: false });

    setInput({ available: true });
    expect(rowTexts()).toEqual(["/review", "/security-review"]);

    setInput({ available: false });
    expect(listbox()).toBeNull();
    expect(liveRegion().textContent).toBe("Commands closed.");
    expect(field().value).toBe("/re");
  });

  it("says its own text for an empty list", async () => {
    await typed("/", { commands: [], noCommands: "No commands yet." });

    expect(controlled()?.textContent).toBe("No commands yet.");
    expect(liveRegion().textContent).toBe("No commands yet.");
  });
});

describe("a second trigger in the slot", () => {
  type Person = { name: string };
  const PEOPLE: readonly Person[] = [{ name: "dana" }, { name: "lee" }];

  function People(props: ComposerPopoverProps): ReactNode {
    return (
      <ComposerPopover
        {...props}
        char="@"
        match={(text, caret) => (text.startsWith("@") ? { query: text.slice(1, caret), offset: 0, endOffset: caret } : null)}
        enabled
        closedWords=""
        items={PEOPLE}
        search={(items, query) => items.filter(({ name }) => name.includes(query)).map((item) => ({ ...item }))}
        keyOf={({ name }) => name}
        rowContent={({ name }) => name}
        label={({ name }) => `@${name}`}
        words={({ name }) => `@${name}`}
        insert={({ name }) => `@${name}`}
        noItems="No one"
        noun="one"
        count={(rows) => `${String(rows.length)} people`}
        listName="People"
      />
    );
  }

  function Menus(props: ComposerPopoverProps): ReactNode {
    return (
      <>
        <Menu {...props} />
        <People {...props} />
      </>
    );
  }

  it("leaves the field on the open popover of the first, and picks an item that its search gives as a new object", async () => {
    const user = await show({}, { ComposerAbove: RequestPanel, ComposerPopover: Menus });

    await user.type(field(), "/re");
    expect(controlled()).toBe(listbox());
    expect(field().getAttribute("aria-activedescendant")).toBe(rows()[0]!.id);

    await user.clear(field());
    await user.type(field(), "@le");
    expect(controlled()).toBe(screen.getByRole("listbox", { name: "People" }));
    await user.keyboard("{Enter}");
    expect(field().value).toBe("@lee ");
  });
});
