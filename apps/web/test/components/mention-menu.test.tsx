import {
  AssistantRuntimeProvider,
  useAui,
  useExternalStoreRuntime,
  type AppendMessage,
  type QueueItemState,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { Thread, type ComposerPopoverProps, type ThreadComponents } from "@kit/components/assistant-ui/elements/thread.aui";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useEffect, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { create } from "zustand";
import { MentionMenu } from "../../src/components/mention-menu";
import { SlashCommandMenu } from "../../src/components/slash-command-menu";
import type { ChatCommand } from "../../src/lib/chat-fold";
import { messageText } from "../../src/lib/chat-messages";
import type { MentionInput } from "../../src/lib/use-mention-input";
import { taggedEntry } from "../board-fixtures";
import { stubThreadDom } from "../helpers";

const LONG_TITLE = "Show the delivery date in the order summary of the checkout page";

const TASKS = [
  taggedEntry("SHOP", 7, { title: LONG_TITLE, status: "Done" }),
  taggedEntry("SHOP", 14, { title: "Add a health check route", status: "In Progress" }),
  taggedEntry("SHOP", 9, { title: "Seed data for orders", status: "To Do" }),
];

const OPEN_WORDS = "3 tasks. SHOP-14, Add a health check route, In Progress";

const COMMANDS: readonly ChatCommand[] = [{ name: "review", description: "Review the changes of the current branch" }];

const MESSAGES: readonly ThreadMessageLike[] = [
  { id: "u1", role: "user", content: "The totals have a wrong gap." },
  { id: "a1", role: "assistant", content: "I removed the top margin of the totals." },
];

const NO_ITEMS: readonly QueueItemState[] = [];

/** Invented files, in the order of a walk: the top of the folder first. */
const FILES = [
  "README.md",
  "src/components/order/totals.tsx",
  "src/pages/cart/cart.css",
  "src/pages/checkout/checkout.css",
  "src/pages/checkout/index.tsx",
];

type Input = MentionInput & { running: boolean };

let opens = 0;

function countOpen(): void {
  opens += 1;
}

const START: Input = { tasks: TASKS, files: [], filesShown: false, available: true, running: false, onOpen: countOpen };

const WITH_FILES: Partial<Input> = { files: FILES, filesShown: true };

const useInput = create<Input>(() => START);

/** Writes a text in the composer of the chat as code does. */
const writerRef: { current: ((text: string) => void) | null } = { current: null };

let sent: string[] = [];

function Menus(props: ComposerPopoverProps): ReactNode {
  const { running, ...input } = useInput();

  return (
    <>
      <SlashCommandMenu {...props} agent="claude" commands={COMMANDS} running={running} />
      <MentionMenu {...props} {...input} />
    </>
  );
}

const COMPONENTS: ThreadComponents = { ComposerPopover: Menus };

function Composer(): null {
  const aui = useAui();

  useEffect(() => {
    writerRef.current = (text) => {
      aui.composer.setText(text);
    };
  }, [aui]);
  return null;
}

function Chat(): ReactNode {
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
      <Composer />
      <Thread autoFocus={false} components={COMPONENTS} />
    </AssistantRuntimeProvider>
  );
}

function field(): HTMLTextAreaElement {
  return screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message input" });
}

function listbox(): HTMLElement | null {
  return screen.queryByRole("listbox", { name: "Mentions" });
}

function rows(): HTMLElement[] {
  return within(listbox()!).getAllByRole("option");
}

/** The id of each row. */
function rowIds(): string[] {
  return rows().map((row) => row.getAttribute("aria-label")!.split(", ")[0]!);
}

function highlighted(): string {
  return within(listbox()!).getByRole("option", { selected: true }).getAttribute("aria-label")!.split(", ")[0]!;
}

/** The title of each group, in its order. */
function groupTitles(): string[] {
  return within(listbox()!).getAllByRole("group").map((group) => group.firstElementChild!.textContent);
}

/** The element that the field names in `aria-controls`. */
function controlled(): HTMLElement | null {
  const id = field().getAttribute("aria-controls");
  return id === null ? null : document.getElementById(id);
}

/** The live region of the `@` menu, after the one of the `/` menu. */
function liveRegion(): HTMLElement {
  return document.querySelectorAll<HTMLElement>('.aui-thread-viewport-footer > p[role="status"]')[1]!;
}

/** jsdom fires no `selectionchange` for a move of the caret in a field. */
function caretMoved(): void {
  fireEvent(document, new Event("selectionchange"));
}

/** Writes the text as code does, with no `input` event, and the caret at its end. */
function writeText(text: string): void {
  act(() => {
    writerRef.current!(text);
  });
  caretMoved();
}

/**
 * An edit in the order of a browser: the own listeners of the field run, and the microtasks after them, before the
 * listener of React at the root takes the edit. A synthetic dispatch runs no microtask between two listeners.
 */
async function browserInput(value: string, caret = value.length, isComposing = false): Promise<void> {
  const element = field();
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(element, value);
  element.setSelectionRange(caret, caret);
  await act(async () => {
    element.dispatchEvent(new InputEvent("input", { isComposing }));
    await Promise.resolve();
  });
  act(() => {
    element.dispatchEvent(new InputEvent("input", { bubbles: true, isComposing }));
  });
}

/** A wait longer than the pause in typing after which the live region says the search result. */
async function typingPause(): Promise<void> {
  await new Promise((resolve) => {
    setTimeout(resolve, 350);
  });
}

function setInput(input: Partial<Input>): void {
  act(() => {
    useInput.setState(input);
  });
}

async function show(input: Partial<Input> = {}) {
  useInput.setState(input);
  render(<Chat />);
  await screen.findByRole("textbox", { name: "Message input" });
  return userEvent.setup();
}

/** Opens the chat and types the text in the field. */
async function typed(text: string, input: Partial<Input> = {}) {
  const user = await show(input);
  await user.type(field(), text);
  return user;
}

beforeEach(() => {
  stubThreadDom();
  sent = [];
  opens = 0;
});

afterEach(() => {
  cleanup();
  useInput.setState(START);
  writerRef.current = null;
});

describe("the @ menu opens", () => {
  it("for an @ at the start of the field, with all tasks of the project, newest first", async () => {
    await typed("@");

    expect(rowIds()).toEqual(["SHOP-14", "SHOP-9", "SHOP-7"]);
    expect(highlighted()).toBe("SHOP-14");
    expect(listbox()!.closest(".aui-thread-viewport-footer")).not.toBeNull();
  });

  it("for an @ after a space and after a line break, and not after a letter", async () => {
    const user = await typed("see @");
    expect(listbox()).not.toBeNull();

    await user.clear(field());
    await user.type(field(), "see{Shift>}{Enter}{/Shift}@");
    expect(field().value).toBe("see\n@");
    expect(listbox()).not.toBeNull();

    await user.clear(field());
    await user.type(field(), "name@");
    expect(listbox()).toBeNull();
  });

  it("not without the focus, and not when the field takes the focus back", async () => {
    await typed("@");

    act(() => {
      field().blur();
    });
    expect(listbox()).toBeNull();

    act(() => {
      field().focus();
    });
    expect(listbox()).toBeNull();
  });

  it("during a turn", async () => {
    await typed("@", { running: true });

    expect(rowIds()).toEqual(["SHOP-14", "SHOP-9", "SHOP-7"]);
  });

  it("with the tasks whose id or title holds the search", async () => {
    await typed("@ROUTE");

    expect(rowIds()).toEqual(["SHOP-14"]);
  });
});

describe("only an edit of the user", () => {
  it("opens the popover: a caret move into an @ word opens nothing, and typing in it does", async () => {
    const user = await typed("@sh more");
    expect(listbox()).toBeNull();

    await user.keyboard("{ArrowLeft>5/}");
    caretMoved();
    expect(field().selectionStart).toBe(3);
    expect(listbox()).toBeNull();

    await user.keyboard("{Home}{ArrowRight}{ArrowRight}");
    caretMoved();
    expect(listbox()).toBeNull();

    await user.keyboard("{End}");
    caretMoved();
    await user.pointer({ keys: "[MouseLeft]", target: field(), offset: 3 });
    caretMoved();
    expect(listbox()).toBeNull();

    await user.keyboard("o");
    expect(field().value).toBe("@sho more");
    expect(rowIds()).toEqual(["SHOP-14", "SHOP-9", "SHOP-7"]);
  });

  it("keeps the popover closed when the caret leaves the word and comes back", async () => {
    const user = await typed("see @sh");

    await user.keyboard("{Home}");
    caretMoved();
    expect(listbox()).toBeNull();
    await user.keyboard("{End}");
    caretMoved();
    expect(listbox()).toBeNull();

    await user.clear(field());
    await user.type(field(), "@s");
    expect(listbox()).not.toBeNull();
    await user.keyboard("{ArrowLeft}{ArrowLeft}");
    caretMoved();
    expect(listbox()).toBeNull();
    await user.keyboard("{ArrowRight}{ArrowRight}");
    caretMoved();
    expect(listbox()).toBeNull();
  });

  it("keeps the popover open while the caret moves inside the word", async () => {
    const user = await typed("@sho");

    await user.keyboard("{ArrowLeft}");
    caretMoved();

    expect(rowIds()).toEqual(["SHOP-14", "SHOP-9", "SHOP-7"]);
  });

  it("is not a text that code writes: a draft that a failed send puts back opens nothing", async () => {
    const user = await typed("see @xyz");
    expect(controlled()?.textContent).toBe("No task matches @xyz.");

    await user.keyboard("{Enter}");
    expect(sent).toEqual(["see @xyz"]);
    expect(field().value).toBe("");

    writeText("see @xyz");
    expect(field().value).toBe("see @xyz");
    expect(field().selectionStart).toBe(8);
    expect(controlled()).toBeNull();
  });

  it("is not a text that code writes: the words of voice input close the popover and open nothing", async () => {
    const user = await typed("@sh");
    expect(listbox()).not.toBeNull();

    writeText("@shop");
    expect(listbox()).toBeNull();

    await user.clear(field());
    await user.type(field(), "see ");
    writeText("see @shop");
    expect(listbox()).toBeNull();
  });

  it("is not a pick: a pick for @sho does not open the popover for @bar after it", async () => {
    const user = await typed("@sh and @bar");
    expect(controlled()?.textContent).toBe("No task matches @bar.");

    await user.keyboard("{ArrowLeft>9/}");
    caretMoved();
    expect(controlled()).toBeNull();
    await user.keyboard("o");
    expect(highlighted()).toBe("SHOP-14");
    await user.keyboard("{Enter}");
    expect(field().value).toBe("SHOP-14 and @bar");

    await user.keyboard("{End}");
    caretMoved();
    expect(controlled()).toBeNull();
  });

  it("opens the popover at the end of a composition, and not during it", async () => {
    await show();
    act(() => {
      field().focus();
    });

    fireEvent.compositionStart(field());
    fireEvent.input(field(), { target: { value: "@sho" }, isComposing: true });
    expect(field().value).toBe("@sho");
    expect(listbox()).toBeNull();

    fireEvent.compositionEnd(field());
    expect(rowIds()).toEqual(["SHOP-14", "SHOP-9", "SHOP-7"]);
  });

  it("opens nothing at the end of a composition in another element", async () => {
    const user = await typed("@sh more");
    await user.keyboard("{ArrowLeft>5/}");
    caretMoved();

    fireEvent.compositionEnd(document.body);

    expect(document.activeElement).toBe(field());
    expect(listbox()).toBeNull();
  });

  it("keeps the popover open during a composition in the armed word, and says the result only after a pause", async () => {
    await typed("@");
    expect(liveRegion().textContent).toBe(OPEN_WORDS);

    fireEvent.compositionStart(field());
    fireEvent.input(field(), { target: { value: "@r" }, isComposing: true });
    expect(listbox()).not.toBeNull();
    fireEvent.input(field(), { target: { value: "@ro" }, isComposing: true });
    expect(listbox()).not.toBeNull();

    fireEvent.compositionEnd(field());
    expect(rowIds()).toEqual(["SHOP-14"]);
    expect(liveRegion().textContent).toBe(OPEN_WORDS);
    await typingPause();
    expect(liveRegion().textContent).toBe("1 task. SHOP-14, Add a health check route, In Progress");
  });

  it("closes the popover when a composition puts a space in the word", async () => {
    await typed("@s");

    fireEvent.compositionStart(field());
    fireEvent.input(field(), { target: { value: "@s o" }, isComposing: true });

    expect(listbox()).toBeNull();
  });
});

describe("an edit in the order of a browser", () => {
  it("keeps the space that ends the open @ word", async () => {
    await typed("see @sh");
    expect(listbox()).not.toBeNull();

    await browserInput("see @sh ");

    expect(field().value).toBe("see @sh ");
    expect(listbox()).toBeNull();
  });

  it("keeps a Backspace that deletes the @ of the open popover", async () => {
    await typed("see @");

    await browserInput("see ");

    expect(field().value).toBe("see ");
    expect(listbox()).toBeNull();
  });

  it("keeps the first key typed in an @ word that is not armed, and opens the popover", async () => {
    const user = await typed("@sh more");
    await user.keyboard("{ArrowLeft>5/}");
    caretMoved();

    await browserInput("@sho more", 4);

    expect(field().value).toBe("@sho more");
    expect(field().selectionStart).toBe(4);
    expect(rowIds()).toEqual(["SHOP-14", "SHOP-9", "SHOP-7"]);
  });

  it("keeps the popover open for a key in the armed word, and says the result only after a pause", async () => {
    await typed("@");
    expect(liveRegion().textContent).toBe(OPEN_WORDS);

    await browserInput("@r");
    await browserInput("@ro");

    expect(field().value).toBe("@ro");
    expect(rowIds()).toEqual(["SHOP-14"]);
    expect(liveRegion().textContent).toBe(OPEN_WORDS);
    await typingPause();
    expect(liveRegion().textContent).toBe("1 task. SHOP-14, Add a health check route, In Progress");
  });

  it("keeps the text of a composition that puts a space in the armed word", async () => {
    await typed("@s");
    fireEvent.compositionStart(field());

    await browserInput("@s o", 4, true);

    expect(field().value).toBe("@s o");
    expect(listbox()).toBeNull();
  });
});

describe("the group", () => {
  it("is a group named Tasks by its title row, in a listbox named Mentions, and the title is no option", async () => {
    await typed("@");

    const group = within(listbox()!).getByRole("group", { name: "Tasks" });
    const title = document.getElementById(group.getAttribute("aria-labelledby")!)!;
    expect(title.getAttribute("role")).toBe("presentation");
    expect(title.textContent).toBe("Tasks");
    expect(group.firstElementChild).toBe(title);
    expect(within(group).getAllByRole("option")).toEqual(rows());
    expect(rows().map((row) => row.textContent)).not.toContain("Tasks");
  });

  it("has a title row that takes no highlight from a pointer and inserts nothing at a click", async () => {
    const user = await typed("@");
    const title = within(listbox()!).getByText("Tasks");

    fireEvent.mouseMove(title, { clientX: 40, clientY: 90 });
    fireEvent.mouseMove(title, { clientX: 41, clientY: 90 });
    expect(highlighted()).toBe("SHOP-14");

    await user.click(title);
    expect(field().value).toBe("@");
    expect(listbox()).not.toBeNull();
    expect(document.activeElement).toBe(field());
  });

  it("has rows that show the id, the title and the status, with the full text as their name", async () => {
    await typed("@");

    const row = rows()[2]!;
    expect(row.getAttribute("aria-label")).toBe(`SHOP-7, ${LONG_TITLE}, Done`);
    expect([...row.querySelectorAll("span > span")].map((span) => span.textContent)).toEqual(["SHOP-7", LONG_TITLE, "Done"]);
  });
});

describe("a search that finds more than 50 tasks", () => {
  /** SHOP-1 to SHOP-60, titled `Task <number>`. */
  const MANY = Array.from({ length: 60 }, (_, index) => taggedEntry("SHOP", index + 1));

  function moreLine(): HTMLElement | null {
    return within(listbox()!).queryByText("Type to find more tasks.");
  }

  it("shows the first 50 tasks, then a last line that is no option, and says the count with the line", async () => {
    await typed("@", { tasks: MANY });

    expect(rowIds()).toHaveLength(50);
    expect(rowIds()[0]).toBe("SHOP-60");
    expect(rowIds().at(-1)).toBe("SHOP-11");
    const line = moreLine()!;
    expect(line.getAttribute("role")).toBe("presentation");
    expect(within(listbox()!).getByRole("group", { name: "Tasks" }).lastElementChild).toBe(line);
    expect(rows()).not.toContain(line);
    expect(liveRegion().textContent).toBe("50 tasks, type to find more. SHOP-60, Task 60, Backlog");
  });

  it("wraps from the first row to the last of the 50, and Enter inserts it", async () => {
    const user = await typed("@", { tasks: MANY });

    await user.keyboard("{ArrowUp}");
    expect(highlighted()).toBe("SHOP-11");
    await user.keyboard("{ArrowDown}");
    expect(highlighted()).toBe("SHOP-60");
    await user.keyboard("{ArrowUp}{Enter}");

    expect(field().value).toBe("SHOP-11 ");
  });

  it("has a last line that takes no highlight from a pointer and inserts nothing at a click", async () => {
    const user = await typed("@", { tasks: MANY });
    const line = moreLine()!;

    fireEvent.mouseMove(line, { clientX: 40, clientY: 90 });
    fireEvent.mouseMove(line, { clientX: 41, clientY: 90 });
    expect(highlighted()).toBe("SHOP-60");

    await user.click(line);
    expect(field().value).toBe("@");
    expect(listbox()).not.toBeNull();
    expect(document.activeElement).toBe(field());
  });

  it("shows no last line for a search that finds 50 tasks or fewer", async () => {
    await typed("@1", { tasks: MANY });

    expect(rowIds()).toEqual([
      "SHOP-1",
      "SHOP-51",
      "SHOP-41",
      "SHOP-31",
      "SHOP-21",
      ...Array.from({ length: 10 }, (_, index) => `SHOP-${String(19 - index)}`),
    ]);
    expect(moreLine()).toBeNull();
    await typingPause();
    expect(liveRegion().textContent).toBe("15 tasks. SHOP-1, Task 1, Backlog");
  });

  it("shows no last line for a project of exactly 50 tasks", async () => {
    await typed("@", { tasks: MANY.slice(0, 50) });

    expect(rowIds()).toHaveLength(50);
    expect(moreLine()).toBeNull();
    expect(liveRegion().textContent).toBe("50 tasks. SHOP-50, Task 50, Backlog");
  });
});

describe("a pick", () => {
  it("by Enter replaces the whole word with the id and one space, keeps the text after it, and puts the caret after the space", async () => {
    const user = await typed("see @shxyz more");

    await user.keyboard("{ArrowLeft>8/}");
    caretMoved();
    await user.keyboard("o");
    expect(field().value).toBe("see @shoxyz more");
    await user.keyboard("{Enter}");

    expect(field().value).toBe("see SHOP-14 more");
    expect(field().selectionStart).toBe("see SHOP-14 ".length);
    expect(field().selectionEnd).toBe("see SHOP-14 ".length);
    expect(listbox()).toBeNull();
    expect(sent).toEqual([]);
    expect(document.activeElement).toBe(field());
  });

  it("by Down and Tab inserts the second task", async () => {
    const user = await typed("@");

    await user.keyboard("{ArrowDown}{Tab}");

    expect(field().value).toBe("SHOP-9 ");
    expect(document.activeElement).toBe(field());
  });

  it("by Up wraps to the last task, and Enter inserts it", async () => {
    const user = await typed("@");

    await user.keyboard("{ArrowUp}");
    expect(highlighted()).toBe("SHOP-7");
    await user.keyboard("{Enter}");

    expect(field().value).toBe("SHOP-7 ");
  });

  it("by a click keeps the focus in the field", async () => {
    const user = await typed("@");

    await user.click(rows()[1]!);

    expect(field().value).toBe("SHOP-9 ");
    expect(document.activeElement).toBe(field());
  });
});

describe("Escape", () => {
  it("closes the popover with the text kept, and it stays closed while the user types more in the same word", async () => {
    const user = await typed("@s");

    await user.keyboard("{Escape}");
    expect(listbox()).toBeNull();
    expect(field().value).toBe("@s");

    await user.keyboard("h");
    expect(field().value).toBe("@sh");
    expect(listbox()).toBeNull();
  });

  it("keeps the popover closed for its @ only: a new @ later in the text opens it", async () => {
    const user = await typed("@s");

    await user.keyboard("{Escape} @");

    expect(field().value).toBe("@s @");
    expect(rowIds()).toEqual(["SHOP-14", "SHOP-9", "SHOP-7"]);
  });

  it("with a mouse button down on the field out of the word closes the popover, which a caret back in the word does not open", async () => {
    const user = await typed("see @sh");

    await user.pointer({ keys: "[MouseLeft>]", target: field(), offset: 1 });
    expect(listbox()).not.toBeNull();
    await user.keyboard("{Escape}");
    await user.pointer({ keys: "[/MouseLeft]", target: field() });
    caretMoved();
    expect(listbox()).toBeNull();

    await user.keyboard("{End}");
    caretMoved();
    expect(listbox()).toBeNull();
  });

  it("does not keep the popover closed for an @ that the user deletes and types again", async () => {
    const user = await typed("@s");

    await user.keyboard("{Escape}{Backspace}{Backspace}@");

    expect(field().value).toBe("@");
    expect(listbox()).not.toBeNull();
  });
});

describe("with no row", () => {
  it("Up, Down and Down with a modifier close the popover until the next change of the text, and the kit does not take them", async () => {
    const user = await typed("see @xyz");

    for (const key of [{ key: "ArrowDown" }, { key: "ArrowUp" }, { key: "ArrowDown", shiftKey: true }, { key: "ArrowUp", altKey: true }]) {
      expect(controlled()?.textContent).toMatch(/^No task matches @xyz/u);
      expect(fireEvent.keyDown(field(), key)).toBe(true);
      expect(controlled()).toBeNull();
      expect(field().hasAttribute("aria-autocomplete")).toBe(false);

      await user.keyboard("z{Backspace}");
    }
  });

  it("keeps the popover closed after Down for a text that code writes in the word, and says nothing again", async () => {
    const user = await typed("fix @zzz");
    await typingPause();
    expect(liveRegion().textContent).toBe("No task matches @zzz.");

    await user.keyboard("{ArrowDown}");
    expect(controlled()).toBeNull();
    writeText("fix @zzzz");

    expect(controlled()).toBeNull();
    expect(liveRegion().textContent).toBe("No task matches @zzz.");
  });

  it("Enter sends the message as the field holds it", async () => {
    const user = await typed("see @xyz");

    await user.keyboard("{Enter}");

    expect(sent).toEqual(["see @xyz"]);
  });

  it("says that no task matches, with the search in the mono font, in a box that is not a listbox", async () => {
    await typed("@invoice");

    const popover = controlled()!;
    expect(popover.textContent).toBe("No task matches @invoice.");
    expect(popover.querySelector("code")?.textContent).toBe("@invoice");
    expect(screen.queryByRole("listbox")).toBeNull();
    await typingPause();
    expect(liveRegion().textContent).toBe("No task matches @invoice.");
  });

  it("says that the project has no tasks", async () => {
    await typed("@", { tasks: [] });

    expect(controlled()?.textContent).toBe("This project has no tasks yet.");
    expect(liveRegion().textContent).toBe("This project has no tasks yet.");
  });
});

describe("a host that gives the list", () => {
  it("opens nothing while the list is not available: the field has no popover attributes, and Enter sends", async () => {
    const user = await typed("@sh", { available: false });

    expect(listbox()).toBeNull();
    expect(field().hasAttribute("aria-controls")).toBe(false);
    expect(field().hasAttribute("aria-autocomplete")).toBe(false);

    await user.keyboard("{Enter}");
    expect(sent).toEqual(["@sh"]);
  });

  it("opens when the list comes while the word holds the caret, and closes when the list goes, which the live region says", async () => {
    await typed("@sh", { available: false });

    setInput({ available: true });
    expect(rowIds()).toEqual(["SHOP-14", "SHOP-9", "SHOP-7"]);
    expect(liveRegion().textContent).toBe(OPEN_WORDS);

    setInput({ available: false });
    expect(listbox()).toBeNull();
    expect(liveRegion().textContent).toBe("Mentions closed.");
    expect(field().value).toBe("@sh");
  });

  it("keeps the highlight on the same task in a new list", async () => {
    const user = await typed("@");

    await user.keyboard("{ArrowDown}");
    setInput({ tasks: [...TASKS, taggedEntry("SHOP", 15, { title: "Retry a failed payment" })] });

    expect(rowIds()).toEqual(["SHOP-15", "SHOP-14", "SHOP-9", "SHOP-7"]);
    expect(highlighted()).toBe("SHOP-9");
  });
});

describe("the live region", () => {
  it("says the count and the highlighted row at the open", async () => {
    await typed("@");

    expect(liveRegion().textContent).toBe(OPEN_WORDS);
  });

  it("says the search result after a pause in typing, with one task", async () => {
    await typed("@route");

    expect(liveRegion().textContent).toBe(OPEN_WORDS);
    await typingPause();
    expect(liveRegion().textContent).toBe("1 task. SHOP-14, Add a health check route, In Progress");
  });

  it("says the row for Up and Down", async () => {
    const user = await typed("@");

    await user.keyboard("{ArrowDown}");
    expect(liveRegion().textContent).toBe("SHOP-9, Seed data for orders, To Do");

    await user.keyboard("{ArrowDown}");
    expect(liveRegion().textContent).toBe(`SHOP-7, ${LONG_TITLE}, Done`);
  });

  it("cuts a long title at 100 characters", async () => {
    const title = `${LONG_TITLE} ${LONG_TITLE}`;
    await typed("@", { tasks: [taggedEntry("SHOP", 3, { title, status: "Done" })] });

    expect(liveRegion().textContent).toBe(`1 task. SHOP-3, ${title.slice(0, 99)}…, Done`);
  });

  it("says the inserted id at a pick", async () => {
    const user = await typed("@");

    await user.keyboard("{Enter}");

    expect(liveRegion().textContent).toBe("Inserted SHOP-14");
  });
});

describe("/ and @ in one field", () => {
  it("open the / menu only for a / at the start", async () => {
    await typed("/rev");

    expect(controlled()).toBe(screen.getByRole("listbox", { name: "Commands" }));
    expect(listbox()).toBeNull();
  });

  it("open the @ menu only for an @ word later in a message that starts with /", async () => {
    await typed("/review @sho");

    expect(screen.queryByRole("listbox", { name: "Commands" })).toBeNull();
    expect(controlled()).toBe(listbox());
    expect(field().getAttribute("aria-activedescendant")).toBe(rows()[0]!.id);
  });
});

describe("the Files group", () => {
  /** The accessible name of each row. */
  function labels(): string[] {
    return rows().map((row) => row.getAttribute("aria-label")!);
  }

  it("shows above the Tasks group, each a group named by its title row", async () => {
    await typed("@", WITH_FILES);

    expect(groupTitles()).toEqual(["Files", "Tasks"]);
    const files = within(listbox()!).getByRole("group", { name: "Files" });
    expect(within(files).getAllByRole("option").map((row) => row.getAttribute("aria-label"))).toEqual([
      "README.md",
      "totals.tsx, src/components/order/",
      "cart.css, src/pages/cart/",
      "checkout.css, src/pages/checkout/",
      "index.tsx, src/pages/checkout/",
    ]);
    expect(rowIds().slice(5)).toEqual(["SHOP-14", "SHOP-9", "SHOP-7"]);
    expect(highlighted()).toBe("README.md");
    expect(liveRegion().textContent).toBe("5 files, 3 tasks. README.md");
  });

  it("has rows with a hidden icon, the name, and the folder in its own direction", async () => {
    await typed("@", WITH_FILES);

    const [readme, , , checkout] = rows();
    expect(checkout!.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
    const [name, folder] = checkout!.querySelectorAll("span > span");
    expect(name!.textContent).toBe("checkout.css");
    expect(folder!.textContent).toBe("src/pages/checkout/");
    expect(folder!.querySelector("bdi")!.getAttribute("dir")).toBe("ltr");
    expect([...readme!.querySelectorAll("span > span")].map((span) => span.textContent)).toEqual(["README.md"]);
  });

  it("finds the files by the name and by the folder, the names first", async () => {
    await typed("@check", WITH_FILES);

    expect(labels()).toEqual([
      "checkout.css, src/pages/checkout/",
      "index.tsx, src/pages/checkout/",
      "SHOP-14, Add a health check route, In Progress",
      `SHOP-7, ${LONG_TITLE}, Done`,
    ]);
  });

  it("finds the files by the path alone for a search with a /, and shows no group with no row", async () => {
    await typed("@pages/c", WITH_FILES);

    expect(groupTitles()).toEqual(["Files"]);
    expect(labels()).toEqual([
      "cart.css, src/pages/cart/",
      "checkout.css, src/pages/checkout/",
      "index.tsx, src/pages/checkout/",
    ]);
  });

  it("is a pick by Enter that replaces the whole word with the path and one space, with the caret after the space", async () => {
    const user = await typed("see @chxyz more", WITH_FILES);

    await user.keyboard("{ArrowLeft>8/}");
    caretMoved();
    await user.keyboard("e");
    expect(highlighted()).toBe("checkout.css");
    await user.keyboard("{Enter}");

    expect(field().value).toBe("see src/pages/checkout/checkout.css more");
    expect(field().selectionStart).toBe("see src/pages/checkout/checkout.css ".length);
    expect(field().selectionEnd).toBe("see src/pages/checkout/checkout.css ".length);
    expect(liveRegion().textContent).toBe("Inserted src/pages/checkout/checkout.css");
    expect(sent).toEqual([]);
  });

  it("is a pick by Down and Tab, and by a click", async () => {
    const user = await typed("@check", WITH_FILES);

    await user.keyboard("{ArrowDown}{Tab}");
    expect(field().value).toBe("src/pages/checkout/index.tsx ");

    await user.clear(field());
    await user.type(field(), "@check");
    await user.click(rows()[0]!);
    expect(field().value).toBe("src/pages/checkout/checkout.css ");
    expect(document.activeElement).toBe(field());
  });

  it("inserts a path with a space as it is", async () => {
    const user = await typed("@not", { files: ["docs/release notes.md"], filesShown: true });

    await user.keyboard("{Enter}");

    expect(field().value).toBe("docs/release notes.md ");
  });

  it("shows a file and a task with the same text as two rows", async () => {
    await typed("@", { files: ["SHOP-14"], filesShown: true });

    expect(labels()).toEqual([
      "SHOP-14",
      "SHOP-14, Add a health check route, In Progress",
      "SHOP-9, Seed data for orders, To Do",
      `SHOP-7, ${LONG_TITLE}, Done`,
    ]);
  });

  it("says that no file or task matches, also with no file", async () => {
    await typed("@invoice", WITH_FILES);
    expect(controlled()?.textContent).toBe("No file or task matches @invoice.");
    await typingPause();
    expect(liveRegion().textContent).toBe("No file or task matches @invoice.");

    cleanup();
    await typed("@invoice", { files: [], filesShown: true });
    expect(controlled()?.textContent).toBe("No file or task matches @invoice.");
  });

  it("says that the project has no files or tasks", async () => {
    await typed("@", { tasks: [], files: [], filesShown: true });

    expect(controlled()?.textContent).toBe("This project has no files or tasks yet.");
    expect(liveRegion().textContent).toBe("This project has no files or tasks yet.");
  });

  it("shows alone with no task", async () => {
    await typed("@", { tasks: [], ...WITH_FILES });

    expect(groupTitles()).toEqual(["Files"]);
    expect(liveRegion().textContent).toBe("5 files. README.md");
  });

  it("comes while the popover is open, with the highlight kept and the new count said", async () => {
    const user = await typed("@");
    await user.keyboard("{ArrowDown}");

    setInput(WITH_FILES);

    expect(groupTitles()).toEqual(["Files", "Tasks"]);
    expect(highlighted()).toBe("SHOP-9");
    expect(liveRegion().textContent).toBe("5 files, 3 tasks. SHOP-9, Seed data for orders, To Do");
  });

  it("reads the files again at each open", async () => {
    const user = await typed("@", WITH_FILES);
    expect(opens).toBe(1);

    await user.keyboard("s{Escape} @");

    expect(listbox()).not.toBeNull();
    expect(opens).toBe(2);
  });
});

describe("a task that the search names", () => {
  const NAMED: Partial<Input> = { files: ["icon-14.png", "docs/shop-14-notes.md"], filesShown: true };

  for (const [search, count] of [["@14", "1 task, 2 files"], ["@shop-14", "1 task, 1 file"]] as const) {
    it(`puts the Tasks group first for ${search}, and Enter inserts the task`, async () => {
      const user = await typed(search, NAMED);

      expect(groupTitles()).toEqual(["Tasks", "Files"]);
      expect(highlighted()).toBe("SHOP-14");
      await typingPause();
      expect(liveRegion().textContent).toBe(`${count}. SHOP-14, Add a health check route, In Progress`);
      await user.keyboard("{Enter}");
      expect(field().value).toBe("SHOP-14 ");
    });
  }

  it("keeps the Files group first for a search that names no task", async () => {
    await typed("@1", NAMED);

    expect(groupTitles()).toEqual(["Files", "Tasks"]);
    expect(highlighted()).toBe("icon-14.png");
  });
});

describe("a search that finds more than 50 files", () => {
  /** `page-1.tsx` to `page-51.tsx` under `src/pages/`. */
  const MANY_FILES = Array.from({ length: 51 }, (_, index) => `src/pages/page-${String(index + 1)}.tsx`);

  /** SHOP-1 to SHOP-60, titled `Task <number>`. */
  const MANY_TASKS = Array.from({ length: 60 }, (_, index) => taggedEntry("SHOP", index + 1));

  function group(name: string): HTMLElement {
    return within(listbox()!).getByRole("group", { name });
  }

  it("shows the first 50 files with a last line in the Files group, and says the cut after the files", async () => {
    await typed("@", { files: MANY_FILES, filesShown: true, tasks: [TASKS[0]!] });

    expect(within(group("Files")).getAllByRole("option")).toHaveLength(50);
    const line = within(group("Files")).getByText("Type to find more files.");
    expect(line.getAttribute("role")).toBe("presentation");
    expect(group("Files").lastElementChild).toBe(line);
    expect(within(group("Tasks")).queryByText("Type to find more tasks.")).toBeNull();
    expect(liveRegion().textContent).toBe("50 files, type to find more, 1 task. page-1.tsx, src/pages/");
  });

  it("cuts each group at 50 rows with its own last line", async () => {
    await typed("@", { files: MANY_FILES, filesShown: true, tasks: MANY_TASKS });

    expect(rows()).toHaveLength(100);
    expect(group("Files").lastElementChild!.textContent).toBe("Type to find more files.");
    expect(group("Tasks").lastElementChild!.textContent).toBe("Type to find more tasks.");
    expect(liveRegion().textContent).toBe("50 files, type to find more, 50 tasks, type to find more. page-1.tsx, src/pages/");
  });

  it("moves the highlight from the last file to the first task with Down", async () => {
    const user = await typed("@", { files: MANY_FILES, filesShown: true, tasks: MANY_TASKS });

    await user.keyboard("{ArrowDown>49/}");
    expect(highlighted()).toBe("page-50.tsx");
    await user.keyboard("{ArrowDown}");
    expect(highlighted()).toBe("SHOP-60");
  });
});
