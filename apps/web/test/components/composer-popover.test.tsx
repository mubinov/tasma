import { AssistantRuntimeProvider, useExternalStoreRuntime, type ThreadMessageLike } from "@assistant-ui/react";
import { Thread, type ComposerPopoverProps, type ThreadComponents } from "@kit/components/assistant-ui/elements/thread.aui";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { ComposerPopover } from "../../src/components/composer-popover";
import { stubThreadDom } from "../helpers";

type Person = { name: string; team: string };

/** Two groups, each together, as the search of a trigger with groups gives them. */
const PEOPLE: readonly Person[] = [
  { name: "dana", team: "Design" },
  { name: "lee", team: "Design" },
  { name: "ash", team: "Build" },
  { name: "kim", team: "Build" },
  { name: "max", team: "Build" },
];

const MESSAGES: readonly ThreadMessageLike[] = [{ id: "u1", role: "user", content: "Who reviews the totals?" }];

function People(props: ComposerPopoverProps): ReactNode {
  return (
    <ComposerPopover
      {...props}
      char="@"
      match={(text, caret) => (text.startsWith("@") ? { query: text.slice(1, caret), offset: 0, endOffset: caret } : null)}
      enabled
      closedWords=""
      items={PEOPLE}
      search={(items, query) => items.filter(({ name }) => name.includes(query))}
      keyOf={({ name }) => name}
      rowContent={({ name }) => name}
      label={({ name }) => `@${name}`}
      words={({ name }) => `@${name}`}
      insert={({ name }) => `@${name}`}
      noItems="No one"
      noun="one"
      count={(rows) => `${String(rows.length)} people`}
      listName="People"
      group={({ team }) => team}
    />
  );
}

const COMPONENTS: ThreadComponents = { ComposerPopover: People };

function Chat(): ReactNode {
  const runtime = useExternalStoreRuntime({
    messages: MESSAGES,
    convertMessage: (message: ThreadMessageLike) => message,
    onNew: async () => undefined,
  });

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <Thread autoFocus={false} components={COMPONENTS} />
    </AssistantRuntimeProvider>
  );
}

function field(): HTMLTextAreaElement {
  return screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message input" });
}

function listbox(): HTMLElement {
  return screen.getByRole("listbox", { name: "People" });
}

function highlighted(): string {
  return within(listbox()).getByRole("option", { selected: true }).getAttribute("aria-label")!;
}

async function typed(text: string) {
  render(<Chat />);
  await screen.findByRole("textbox", { name: "Message input" });
  const user = userEvent.setup();
  await user.type(field(), text);
  return user;
}

const TITLE_HEIGHT = 26;

const ROW_HEIGHT = 32;

/**
 * jsdom has no layout: title rows 26px high and rows 32px high, one after the other below a padding of 6px, in a list
 * that shows `visible` pixels. The rows are not the children of the list.
 */
function stubGroupedRows(visible: number): void {
  const scrolled = new WeakMap<Element, number>();
  const heightOf = (element: Element): number => {
    switch (element.getAttribute("role")) {
      case "option":
        return ROW_HEIGHT;
      case "presentation":
        return TITLE_HEIGHT;
      default:
        return 0;
    }
  };
  const lines = (list: Element): Element[] => [...list.querySelectorAll('[role="option"], [role="presentation"]')];
  const getters: Record<string, (this: HTMLElement) => number> = {
    offsetTop() {
      if (heightOf(this) === 0) {
        return 0;
      }
      const all = lines(this.closest('[role="listbox"]')!);
      return 6 + all.slice(0, all.indexOf(this)).reduce((sum, line) => sum + heightOf(line), 0);
    },
    offsetHeight() {
      return heightOf(this);
    },
    clientHeight() {
      return this.getAttribute("role") === "listbox" ? visible : 0;
    },
    scrollHeight() {
      return this.getAttribute("role") === "listbox"
        ? 12 + lines(this).reduce((sum, line) => sum + heightOf(line), 0)
        : 0;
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
});

afterEach(() => {
  cleanup();
});

describe("a trigger with groups", () => {
  it("shows each group with its title row, which names the group and is no option", async () => {
    await typed("@");

    const groups = within(listbox()).getAllByRole("group");
    expect(groups.map((group) => within(group).getAllByRole("option").map((row) => row.getAttribute("aria-label"))))
      .toEqual([["@dana", "@lee"], ["@ash", "@kim", "@max"]]);
    for (const [index, name] of ["Design", "Build"].entries()) {
      const group = within(listbox()).getByRole("group", { name });
      const title = group.firstElementChild!;
      expect(group).toBe(groups[index]);
      expect(title.id).toBe(group.getAttribute("aria-labelledby"));
      expect(title.getAttribute("role")).toBe("presentation");
      expect(title.textContent).toBe(name);
    }
    expect(within(listbox()).getAllByRole("option")).toHaveLength(5);
  });

  it("does not show a group with no row", async () => {
    const user = await typed("@a");

    expect(within(listbox()).getAllByRole("group").map((group) => group.firstElementChild!.textContent)).toEqual(["Design", "Build"]);

    await user.keyboard("s");
    expect(within(listbox()).getAllByRole("group").map((group) => group.firstElementChild!.textContent)).toEqual(["Build"]);
    expect(highlighted()).toBe("@ash");
  });

  it("moves the highlight across the groups, and wraps from the last row to the first", async () => {
    const user = await typed("@");

    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(highlighted()).toBe("@ash");
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowDown}");
    expect(highlighted()).toBe("@dana");
    await user.keyboard("{ArrowUp}");
    expect(highlighted()).toBe("@max");
  });

  it("gives no highlight to a pointer on a title row", async () => {
    await typed("@");
    const title = within(listbox()).getByText("Build");

    fireEvent.mouseMove(title, { clientX: 40, clientY: 90 });
    fireEvent.mouseMove(title, { clientX: 41, clientY: 90 });

    expect(highlighted()).toBe("@dana");
  });

  it("scrolls the title row of a group in with the first row of the group", async () => {
    stubGroupedRows(3 * ROW_HEIGHT);
    const user = await typed("@");
    const list = listbox();
    const buildTitle = 6 + TITLE_HEIGHT + 2 * ROW_HEIGHT;
    const end = 12 + 2 * TITLE_HEIGHT + 5 * ROW_HEIGHT;

    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(highlighted()).toBe("@ash");
    expect(list.scrollTop).toBe(buildTitle + TITLE_HEIGHT + ROW_HEIGHT - 3 * ROW_HEIGHT);

    await user.keyboard("{ArrowDown}{ArrowDown}");
    expect(highlighted()).toBe("@max");
    expect(list.scrollTop).toBe(end - 3 * ROW_HEIGHT);

    await user.keyboard("{ArrowUp}{ArrowUp}");
    expect(highlighted()).toBe("@ash");
    expect(list.scrollTop).toBe(buildTitle);

    await user.keyboard("{ArrowUp}");
    expect(highlighted()).toBe("@lee");
    expect(list.scrollTop).toBe(6 + TITLE_HEIGHT + ROW_HEIGHT);

    await user.keyboard("{ArrowUp}");
    expect(list.scrollTop).toBe(0);
  });

  it("keeps a title row and a row in the least height of the popover", async () => {
    await typed("@");

    expect(listbox().parentElement!.style.maxHeight).toMatch(/^max\(2px \+ 4\.375rem, /u);
  });
});
