import { AssistantRuntimeProvider, useExternalStoreRuntime, type ThreadMessageLike } from "@assistant-ui/react";
import { Thread, type ComposerPopoverProps, type ThreadComponents } from "@kit/components/assistant-ui/elements/thread.aui";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { create } from "zustand";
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

/** What a test changes in the trigger. */
type Options = {
  items: readonly Person[];
  grouped: boolean;
  limit?: { rows: number; more: (group: string | undefined) => string };
  onOpen?: () => void;
};

const OPTIONS_START: Options = { items: PEOPLE, grouped: true };

const useOptions = create<Options>(() => OPTIONS_START);

/** The groups that `count` named as cut, at its last call. */
let countedCut: (string | undefined)[] = [];

/** The calls of `search`. */
let searches = 0;

function People(props: ComposerPopoverProps): ReactNode {
  const { items, grouped, limit, onOpen } = useOptions();

  return (
    <ComposerPopover
      {...props}
      char="@"
      match={(text, caret) => (text.startsWith("@") ? { query: text.slice(1, caret), offset: 0, endOffset: caret } : null)}
      enabled
      closedWords=""
      empty={items.length === 0}
      search={(query) => {
        searches += 1;
        return items.filter(({ name }) => name.includes(query));
      }}
      keyOf={({ name }) => name}
      rowContent={({ name }) => name}
      label={({ name }) => `@${name}`}
      words={({ name }) => `@${name}`}
      insert={({ name }) => `@${name}`}
      noItems="No one"
      noun="one"
      count={(rows, cut) => {
        countedCut = [undefined, "Design", "Build"].filter(cut);
        return `${String(rows.length)} people`;
      }}
      limit={limit}
      listName="People"
      group={grouped ? ({ team }) => team : undefined}
      onOpen={onOpen}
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
 * jsdom has no layout: title rows and last lines 26px high and rows 32px high, one after the other below a padding of
 * 6px, in a list that shows `visible` pixels. The rows are not the children of the list.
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
  useOptions.setState(OPTIONS_START, true);
  countedCut = [];
  searches = 0;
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

describe("a limit", () => {
  function more(group: string | undefined): string {
    return `More of ${String(group)}`;
  }

  function group(name: string): HTMLElement {
    return within(listbox()).getByRole("group", { name });
  }

  function names(element: HTMLElement): string[] {
    return within(element).getAllByRole("option").map((row) => row.getAttribute("aria-label")!);
  }

  it("cuts each group at its rows, with the last line of a cut group inside the group, and tells count the cut groups", async () => {
    useOptions.setState({ limit: { rows: 2, more } });
    await typed("@");

    expect(names(group("Design"))).toEqual(["@dana", "@lee"]);
    expect(within(group("Design")).queryByText(/^More of/u)).toBeNull();
    expect(names(group("Build"))).toEqual(["@ash", "@kim"]);
    const line = within(group("Build")).getByText("More of Build");
    expect(line.getAttribute("role")).toBe("presentation");
    expect(group("Build").lastElementChild).toBe(line);
    expect(countedCut).toEqual(["Build"]);
  });

  it("gives each cut group its own last line", async () => {
    useOptions.setState({ limit: { rows: 1, more } });
    await typed("@");

    expect(names(group("Design"))).toEqual(["@dana"]);
    expect(group("Design").lastElementChild!.textContent).toBe("More of Design");
    expect(names(group("Build"))).toEqual(["@ash"]);
    expect(group("Build").lastElementChild!.textContent).toBe("More of Build");
    expect(countedCut).toEqual(["Design", "Build"]);
  });

  it("moves the highlight from the last row of a group to the first row of the next one, past the last line", async () => {
    useOptions.setState({ limit: { rows: 1, more } });
    const user = await typed("@");

    await user.keyboard("{ArrowDown}");
    expect(highlighted()).toBe("@ash");
  });

  it("scrolls the last line of a cut group in with the last row of the group", async () => {
    stubGroupedRows(2 * ROW_HEIGHT);
    useOptions.setState({ items: [...PEOPLE.slice(2), ...PEOPLE.slice(0, 2)], limit: { rows: 2, more } });
    const user = await typed("@");
    const list = listbox();
    const lineEnd = 6 + TITLE_HEIGHT + 2 * ROW_HEIGHT + TITLE_HEIGHT;

    await user.keyboard("{ArrowDown}");
    expect(highlighted()).toBe("@kim");
    expect(group("Build").lastElementChild!.textContent).toBe("More of Build");
    expect(list.scrollTop).toBe(lineEnd - 2 * ROW_HEIGHT);
  });

  it("has a last line that is no option, takes no highlight from a pointer and inserts nothing at a click", async () => {
    useOptions.setState({ limit: { rows: 1, more } });
    const user = await typed("@");
    const line = within(listbox()).getByText("More of Design");

    expect(within(listbox()).getAllByRole("option")).not.toContain(line);
    fireEvent.mouseMove(line, { clientX: 40, clientY: 90 });
    fireEvent.mouseMove(line, { clientX: 41, clientY: 90 });
    expect(highlighted()).toBe("@dana");

    await user.click(line);
    expect(field().value).toBe("@");
    expect(document.activeElement).toBe(field());
  });

  it("tells count no cut group when no group has more items than the rows", async () => {
    useOptions.setState({ limit: { rows: 3, more } });
    await typed("@");

    expect(within(listbox()).queryByText(/^More of/u)).toBeNull();
    expect(countedCut).toEqual([]);
  });

  it("cuts a list with no group as one group, with the last line at the end of the list", async () => {
    useOptions.setState({ grouped: false, limit: { rows: 3, more } });
    await typed("@");

    expect(within(listbox()).queryByRole("group")).toBeNull();
    expect(names(listbox())).toEqual(["@dana", "@lee", "@ash"]);
    expect(listbox().lastElementChild!.textContent).toBe("More of undefined");
    expect(listbox().lastElementChild!.getAttribute("role")).toBe("presentation");
    expect(countedCut).toEqual([undefined]);
  });
});

describe("onOpen", () => {
  it("is called one time at each open, and not when the search or the list changes", async () => {
    let opens = 0;
    useOptions.setState({
      onOpen: () => {
        opens += 1;
      },
    });
    const user = await typed("@");
    expect(opens).toBe(1);

    await user.keyboard("a");
    act(() => {
      useOptions.setState({ items: PEOPLE.slice(1) });
    });
    expect(within(listbox()).getAllByRole("option")).toHaveLength(2);
    expect(opens).toBe(1);

    await user.keyboard("{Escape}");
    await user.clear(field());
    await user.type(field(), "@");
    expect(opens).toBe(2);
  });
});

describe("a closed popover", () => {
  it("runs no search when the list changes", async () => {
    await typed("Who");
    expect(screen.queryByRole("listbox", { name: "People" })).toBeNull();

    searches = 0;
    act(() => {
      useOptions.setState({ items: PEOPLE.slice(1) });
    });
    expect(searches).toBe(0);
  });
});
