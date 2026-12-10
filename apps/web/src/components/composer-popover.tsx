import {
  ComposerPrimitive,
  defaultDirectiveFormatter,
  unstable_useTriggerPopoverScopeContext as useTriggerPopoverScope,
  useAuiState,
  useThreadViewport,
  type DirectiveFormatter,
  type TriggerAdapter,
  type TriggerItem,
  type TriggerMatch,
  type TriggerMatcher,
} from "@assistant-ui/react";
import type { ComposerPopoverProps } from "@kit/components/assistant-ui/elements/thread.aui";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import { isCompositionKey } from "../lib/composition-key";
import { KIT_INPUT } from "../lib/focus-in-view";

/** What a trigger gives the popover. `T` is one item of its list. */
export type ComposerTrigger<T> = {
  /** The character that opens the popover. */
  char: string;
  /** Where the trigger matches. The popover adds the rules of all triggers: the focus, Escape and `enabled`. */
  match: (text: string, caret: number) => TriggerMatch | null;
  /**
   * The popover opens only for a word that an edit of the user armed. An `input` event arms the word that holds the
   * caret, and the word stays armed while the caret stays in it and the text changes only by edits of the user.
   */
  opensOnEdit?: boolean;
  /** False closes the popover and keeps it closed. */
  enabled: boolean;
  /** What the live region says when `enabled` closes the open popover. */
  closedWords: string;
  /** The list has no item. */
  empty: boolean;
  /** The items that the search finds, in the order of the rows. */
  search: (query: string) => readonly T[];
  /** The name of an item: no two items share it, and a new list keeps the highlight on the item of the same name. */
  keyOf: (item: T) => string;
  /** The content of a row, on one line. */
  rowContent: (item: T) => ReactNode;
  /** The accessible name of a row: its full text. */
  label: (item: T) => string;
  /** What the live region says for a row. */
  words: (item: T) => string;
  /** The text that a pick puts in the field, before one space. */
  insert: (item: T) => string;
  /** The text in place of the list when the list has no item, and what the live region says for it. */
  noItems: string;
  /**
   * The name of one item in the text `No <noun> matches <char><search>.`, which shows when no item matches the search,
   * for example `command`.
   */
  noun: string;
  /** The items of the rows in words, for example `7 commands`. `cut`: the limit cut the group of that title. */
  count: (rows: readonly T[], cut: (group: string | undefined) => boolean) => string;
  /**
   * The most rows of each group, and the last line of a group whose search finds more items than the rows. A list with
   * no `group` is one group, `undefined`. Absent, there is no limit.
   */
  limit?: { rows: number; more: (group: string | undefined) => string };
  /** The name of the listbox. */
  listName: string;
  /** The title of the group of an item. `search` gives the items of a group together. Absent, the list has no group. */
  group?: (item: T) => string;
  /** Called one time at each open of the popover. */
  onOpen?: () => void;
};

type Props<T> = ComposerPopoverProps & ComposerTrigger<T>;

/** What the last commit of the content showed, kept across its remounts at each open and close. */
type Shown = {
  open: boolean;
  query: string;
  rows: readonly TriggerItem[];
  index: number;
  /** The key of the highlighted item. */
  key: string | undefined;
  /** What the live region says for the list as it is. */
  listWords: string;
  enabled: boolean;
  text: string;
  /** What moves the highlight next. */
  mover: "key" | "pointer" | undefined;
  /** The count and the highlighted key before a new list whose highlight an effect puts back. */
  kept: { count: number; key: string | undefined } | undefined;
  /**
   * Puts back the highlight of `kept`. The kit gives its highlight setter the
   * new list in a passive effect, so the call waits for the passive effect of
   * the popover, which runs after that of the kit.
   */
  restore: (() => void) | undefined;
};

type Speech = {
  /** Puts the words in the live region at once. Words that repeat the last ones are said again. */
  say: (words: string) => void;
  /** Puts the words of the list in the region after a pause in typing, as they are at that time. */
  sayLater: () => void;
  /** Cancels the words that wait for the pause. */
  cancelLater: () => void;
};

/** The last pointer position, and whether the move to it changed the position. */
type Pointer = { x: number; y: number; moved: boolean };

/** An `input` event of the field: the text after it, and the offset of the trigger of the word at its caret. */
type Edit = { text: string; offset: number | null; composing: boolean };

/** The rows of one group, and the index of its first row in the list. */
type RowGroup = { title: string; start: number; rows: TriggerItem[] };

/** The items of the rows, and the title of each group whose search finds more items than the rows. */
type Found<T> = { shown: readonly T[]; cut: ReadonlySet<string | undefined> };

const NOTHING_FOUND: Found<never> = { shown: [], cut: new Set() };

const SHOWN_START: Shown = {
  open: false,
  query: "",
  rows: [],
  index: 0,
  key: undefined,
  listWords: "",
  enabled: false,
  text: "",
  mover: undefined,
  kept: undefined,
  restore: undefined,
};

const TYPING_PAUSE = 300;

/** A row, the padding of the list and the border of the popover. */
const MIN_HEIGHT = "calc(2.75rem + 2px)";

/** A group title row, a row, the padding of the list and the border of the popover. */
const GROUPED_MIN_HEIGHT = "calc(4.375rem + 2px)";

const GAP = "0.375rem";

/** A pick puts the label of the item in the field as plain text. */
const FORMATTER: DirectiveFormatter = { ...defaultDirectiveFormatter, serialize: (item) => item.label };

function noCategories(): [] {
  return [];
}

function fieldOf(card: RefObject<HTMLDivElement | null>): HTMLTextAreaElement | null {
  return card.current?.querySelector<HTMLTextAreaElement>(KIT_INPUT) ?? null;
}

function useFieldFocus(card: RefObject<HTMLDivElement | null>): boolean {
  return useSyncExternalStore(
    (change) => {
      const field = fieldOf(card)!;
      field.addEventListener("focus", change);
      field.addEventListener("blur", change);
      return () => {
        field.removeEventListener("focus", change);
        field.removeEventListener("blur", change);
      };
    },
    () => {
      const field = fieldOf(card);
      return field !== null && document.activeElement === field;
    },
  );
}

/** Puts the popover above the card, as wide as the card, while the card moves and changes its size. */
function placeAbove(popover: HTMLElement, card: HTMLElement, viewport: HTMLElement, minHeight: string): () => void {
  const footer = popover.parentElement!;
  const place = (): void => {
    const box = card.getBoundingClientRect();
    const frame = footer.getBoundingClientRect();
    const space = box.top - viewport.getBoundingClientRect().top;
    popover.style.left = `${String(box.left - frame.left - footer.clientLeft)}px`;
    popover.style.width = `${String(box.width)}px`;
    popover.style.bottom = `calc(${String(frame.top + footer.clientTop + footer.clientHeight - box.top)}px + ${GAP})`;
    popover.style.maxHeight = `max(${minHeight}, min(17rem, calc(${String(space)}px - ${GAP})))`;
  };
  const observer = new ResizeObserver(place);

  place();
  for (const element of [card, footer, viewport]) {
    observer.observe(element);
  }
  document.addEventListener("scroll", place, { capture: true, passive: true });
  return () => {
    observer.disconnect();
    document.removeEventListener("scroll", place, { capture: true });
  };
}

/**
 * Scrolls the list so that the row shows in full. The first row of a group takes the title row of the group along,
 * the last row of a cut group takes the last line of the group along, and the first and the last row of the list take
 * the padding of the list along.
 */
function scrollToRow(list: HTMLElement | null, id: string, first: boolean, last: boolean): void {
  if (list === null) {
    return;
  }

  const row = list.ownerDocument.getElementById(id)!;
  const above = row.previousElementSibling as HTMLElement | null;
  const below = row.nextElementSibling as HTMLElement | null;
  const head = above?.getAttribute("role") === "presentation" ? above : row;
  const foot = below?.getAttribute("role") === "presentation" ? below : row;
  const top = first ? 0 : head.offsetTop;
  const bottom = last ? list.scrollHeight : foot.offsetTop + foot.offsetHeight;
  if (top < list.scrollTop) {
    list.scrollTop = top;
  } else if (bottom > list.scrollTop + list.clientHeight) {
    list.scrollTop = bottom - list.clientHeight;
  }
}

/** The words of a polite live region. `listWords` gives the words of the list as they are when they are said. */
function useLiveRegion(listWords: () => string): { live: string; speech: Speech } {
  const [live, setLive] = useState("");
  const liveRef = useRef("");
  const laterRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const frameRef = useRef(0);

  useEffect(() => () => {
    clearTimeout(laterRef.current);
    cancelAnimationFrame(frameRef.current);
  }, []);

  function setWords(words: string): void {
    liveRef.current = words;
    setLive(words);
  }

  const speech: Speech = {
    say: (words) => {
      clearTimeout(laterRef.current);
      cancelAnimationFrame(frameRef.current);
      if (words !== liveRef.current) {
        setWords(words);
        return;
      }
      // A polite region does not say the same words twice, and WebKit can merge a clear and a fill of one frame.
      setWords("");
      frameRef.current = requestAnimationFrame(() => {
        frameRef.current = requestAnimationFrame(() => {
          setWords(words);
        });
      });
    },
    sayLater: () => {
      clearTimeout(laterRef.current);
      laterRef.current = setTimeout(() => {
        speech.say(listWords());
      }, TYPING_PAUSE);
    },
    cancelLater: () => {
      clearTimeout(laterRef.current);
    },
  };

  return { live, speech };
}

/**
 * The last pointer position. A row takes the highlight only from a move that changed the position: a scroll, the open
 * or a new list under a still pointer also raises a move. The first move after the mount counts as still.
 */
function usePointer(): RefObject<Pointer | null> {
  const pointerRef = useRef<Pointer | null>(null);

  useEffect(() => {
    const pointerMove = ({ clientX: x, clientY: y }: MouseEvent): void => {
      const last = pointerRef.current;
      pointerRef.current = { x, y, moved: last !== null && (last.x !== x || last.y !== y) };
    };

    document.addEventListener("mousemove", pointerMove, { capture: true, passive: true });
    return () => {
      document.removeEventListener("mousemove", pointerMove, { capture: true });
    };
  }, []);

  return pointerRef;
}

/** The items of the rows: the first `limit.rows` items of each group. `cut` holds the title of each group with more. */
function limitRows<T>(
  found: readonly T[],
  limit: ComposerTrigger<T>["limit"],
  group: ComposerTrigger<T>["group"],
): Found<T> {
  const cut = new Set<string | undefined>();
  if (limit === undefined) {
    return { shown: found, cut };
  }

  const shown: T[] = [];
  const counts = new Map<string | undefined, number>();
  for (const item of found) {
    const title = group?.(item);
    const count = counts.get(title) ?? 0;
    if (count < limit.rows) {
      shown.push(item);
      counts.set(title, count + 1);
    } else {
      cut.add(title);
    }
  }
  return { shown, cut };
}

/** The rows in their groups. A group is a run of rows with one title. */
function groupsOf(rows: readonly TriggerItem[], titleOf: (row: TriggerItem) => string): RowGroup[] {
  const groups: RowGroup[] = [];

  rows.forEach((row, index) => {
    const title = titleOf(row);
    const last = groups.at(-1);
    if (last?.title === title) {
      last.rows.push(row);
    } else {
      groups.push({ title, start: index, rows: [row] });
    }
  });
  return groups;
}

/**
 * Puts the caret of the field after the space that a pick of `label` inserts. The kit moves only the caret that it
 * tracks, and a change of the text puts the caret of the field at its end.
 */
function usePickCaret(
  card: RefObject<HTMLDivElement | null>,
  text: string,
  match: ComposerTrigger<unknown>["match"],
): (label: string) => void {
  const caretRef = useRef<number | null>(null);

  useLayoutEffect(() => {
    const caret = caretRef.current;
    if (caret !== null) {
      caretRef.current = null;
      fieldOf(card)!.setSelectionRange(caret, caret);
    }
  }, [card, text]);

  return (label) => {
    const field = fieldOf(card)!;
    const { value } = field;
    // The kit picks at the caret that it tracks, which does not follow the field while a mouse button is down.
    const word = match(value, field.selectionStart);
    if (word === null) {
      return;
    }

    const caret = word.offset + label.length + 1;
    // The kit keeps the text after the word when it starts with a space. A pick of the word that the field holds then
    // changes no text, and the caret effect does not run.
    if (value.slice(word.offset, word.endOffset) === label && value.startsWith(" ", word.endOffset)) {
      field.setSelectionRange(caret, caret);
    } else {
      caretRef.current = caret;
    }
  };
}

/**
 * The popover of a trigger in the message field, above the card. The focus
 * stays in the field, which controls the popover through the `ComposerPopover`
 * slot of the kit: the keys of the kit move the highlight and pick a row. A
 * polite live region says the list, the highlight and a pick.
 */
export function ComposerPopover<T>(props: Props<T>): ReactNode {
  const { card, onState, char, match, opensOnEdit = false, enabled, search, keyOf, insert, limit, group } = props;
  const text = useAuiState((s) => s.composer.text);
  const viewport = useThreadViewport((s) => s.element.viewport);
  const focused = useFieldFocus(card);
  // The offset of the trigger that Escape closed.
  const [escaped, setEscaped] = useState<number | null>(null);
  const [released, setReleased] = useState(false);
  // The offset of the trigger of the armed word.
  const [armed, setArmed] = useState<number | null>(null);
  const editRef = useRef<Edit | null>(null);
  const shownRef = useRef<Shown>(SHOWN_START);
  const pointerRef = usePointer();
  const pickCaret = usePickCaret(card, text, match);
  const { live, speech } = useLiveRegion(() => shownRef.current.listWords);
  const escape = useEffectEvent((field: HTMLTextAreaElement) => {
    setEscaped(match(field.value, field.selectionStart)?.offset ?? null);
  });

  // Escape closes the popover for the trigger at its offset until the field no longer has the trigger there.
  if (escaped !== null && !text.startsWith(char, escaped)) {
    setEscaped(null);
  }
  if (!focused && (released || armed !== null)) {
    setReleased(false);
    setArmed(null);
  }

  const matcher: TriggerMatcher = (value, _char, caret) => {
    if (!enabled || !focused || released) {
      return null;
    }

    const word = match(value, caret);
    return word === null || word.offset === escaped || (opensOnEdit && word.offset !== armed) ? null : word;
  };
  const adapter: TriggerAdapter = {
    categories: noCategories,
    categoryItems: noCategories,
    search: (query) =>
      limitRows(search(query), limit, group)
        .shown
        .map((item) => ({ id: keyOf(item), type: char, label: insert(item) })),
  };

  useEffect(() => {
    const { restore } = shownRef.current;
    if (restore !== undefined) {
      shownRef.current.restore = undefined;
      restore();
    }
  });

  useEffect(() => {
    const field = fieldOf(card)!;
    // The kit closes the popover on Escape in a capture listener of the document. The browser runs the microtasks after
    // each listener of a key that the user presses, so that close commits before the key reaches the field.
    let openAtKey = false;
    const keyDownFirst = (): void => {
      openAtKey = shownRef.current.open;
    };
    const keyDown = (event: KeyboardEvent): void => {
      if (isCompositionKey(event) || !openAtKey) {
        return;
      }
      if (event.key === "Escape") {
        escape(field);
      } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
        shownRef.current.mover = "key";
      }
    };

    window.addEventListener("keydown", keyDownFirst, { capture: true });
    field.addEventListener("keydown", keyDown);
    return () => {
      window.removeEventListener("keydown", keyDownFirst, { capture: true });
      field.removeEventListener("keydown", keyDown);
      onState(char, null);
    };
  }, [card, onState, char]);

  // A change of the text that the last `input` event made arms the word at its caret, and any other change disarms it.
  // A composition arms no word, and keeps armed the word that holds the caret. The release ends here, not in the
  // render, or one commit holds the new text with the old armed word.
  useLayoutEffect(() => {
    const edit = editRef.current;
    editRef.current = null;
    setArmed((last) => (edit?.text === text && (!edit.composing || edit.offset === last) ? edit.offset : null));
    setReleased(false);
  }, [text]);

  useEffect(() => {
    if (!opensOnEdit) {
      return undefined;
    }

    const field = fieldOf(card)!;
    const offsetAtCaret = (): number | null => match(field.value, field.selectionStart)?.offset ?? null;
    // The own listeners of the field run before React takes the edit, and a render there writes the old text back.
    const input = (event: Event): void => {
      editRef.current = { text: field.value, offset: offsetAtCaret(), composing: (event as InputEvent).isComposing };
    };
    // Browsers do not agree on an `input` event after the end of a composition. The document hears it after React.
    const compositionEnd = (event: Event): void => {
      if (event.target === field) {
        setArmed(offsetAtCaret());
      }
    };
    const selectionChange = (): void => {
      if (document.activeElement === field) {
        const offset = offsetAtCaret();
        setArmed((last) => (offset === last ? last : null));
      }
    };

    field.addEventListener("input", input);
    document.addEventListener("compositionend", compositionEnd);
    document.addEventListener("selectionchange", selectionChange);
    return () => {
      field.removeEventListener("input", input);
      document.removeEventListener("compositionend", compositionEnd);
      document.removeEventListener("selectionchange", selectionChange);
    };
  }, [card, opensOnEdit, match]);

  return (
    <>
      <ComposerPrimitive.TriggerPopover
        char={char}
        matcher={matcher}
        adapter={adapter}
        ref={(popover: HTMLDivElement) =>
          placeAbove(popover, card.current!, viewport!, group === undefined ? MIN_HEIGHT : GROUPED_MIN_HEIGHT)}
        // The popover is a box with no role. The listbox inside it holds the rows, and with no row it is not there.
        render={<div role={undefined} aria-label={undefined} aria-activedescendant={undefined} />}
        className="absolute z-20 flex flex-col overflow-hidden rounded-card border border-line bg-surface shadow-float"
        // The field keeps the focus, and the popover stays open until the click.
        onMouseDown={(event) => {
          event.preventDefault();
        }}
      >
        <ComposerPrimitive.TriggerPopover.Directive
          formatter={FORMATTER}
          onInserted={(item) => {
            pickCaret(item.label);
            speech.say(`Inserted ${item.label}`);
          }}
        />
        <PopoverContent
          {...props}
          text={text}
          speech={speech}
          shownRef={shownRef}
          pointerRef={pointerRef}
          release={() => {
            setReleased(true);
          }}
        />
      </ComposerPrimitive.TriggerPopover>
      <p role="status" className="sr-only">{live}</p>
    </>
  );
}

type ContentProps<T> = Props<T> & {
  text: string;
  speech: Speech;
  shownRef: RefObject<Shown>;
  pointerRef: RefObject<Pointer | null>;
  release: () => void;
};

/** The rows or the empty text of the open popover, and what the live region says for each change of the list. */
function PopoverContent<T>(
  {
    char,
    onState,
    enabled,
    closedWords,
    empty,
    search,
    keyOf,
    rowContent,
    label,
    words,
    noItems,
    noun,
    count,
    limit,
    listName,
    group,
    onOpen,
    text,
    speech,
    shownRef,
    pointerRef,
    release,
  }: ContentProps<T>,
): ReactNode {
  // eslint-disable-next-line @typescript-eslint/no-deprecated -- the kit gives the state of a popover only by this hook
  const scope = useTriggerPopoverScope();
  const { open, items: rows, highlightedIndex, query, popoverId } = scope;
  const listRef = useRef<HTMLDivElement>(null);
  const listId = `${popoverId}-list`;
  const optionId = (index: number): string => `${popoverId}-option-${String(index)}`;
  const titleId = (index: number): string => `${popoverId}-group-${String(index)}`;
  // The rows of the kit are the items of `shown`: the adapter gives them from the same search.
  const found: Found<T> = open ? limitRows(search(query), limit, group) : NOTHING_FOUND;
  const byKey = new Map(found.shown.map((item) => [keyOf(item), item]));
  const itemOf = (row: TriggerItem): T => byKey.get(row.id)!;
  const { cut } = found;
  const isCut = (title: string | undefined): boolean => cut.has(title);
  const scrollTo = (index: number): void => {
    scrollToRow(listRef.current, optionId(index), index === 0, index === rows.length - 1);
  };
  const noRows = (): { content: ReactNode; words: string } => {
    if (empty) {
      return { content: noItems, words: noItems };
    }

    const search = `${char}${query}`;
    return {
      content: (
        <>
          {`No ${noun} matches `}
          <code className="font-mono text-xs-plus text-text wrap-anywhere">{search}</code>
          .
        </>
      ),
      words: `No ${noun} matches ${search}.`,
    };
  };

  useLayoutEffect(() => {
    const last = shownRef.current;
    const highlighted = rows[highlightedIndex];
    const key = open ? highlighted?.id : undefined;
    const listWords = highlighted === undefined
      ? noRows().words
      : `${count(rows.map(itemOf), isCut)}. ${words(itemOf(highlighted))}`;
    const shown: Shown = {
      open,
      query,
      rows,
      index: highlightedIndex,
      key,
      listWords,
      enabled,
      text,
      mover: undefined,
      kept: open ? last.kept : undefined,
      restore: open ? last.restore : undefined,
    };
    shownRef.current = shown;
    onState(
      char,
      open
        ? {
            controlsId: highlighted === undefined ? popoverId : listId,
            activeId: highlighted === undefined ? undefined : optionId(highlightedIndex),
            release,
          }
        : null,
    );

    // A new list from the agent is said only when it changes the count or the highlighted row.
    const sayNewList = (before: { count: number; key: string | undefined }): void => {
      if (rows.length !== before.count || key !== before.key) {
        speech.say(listWords);
      }
      scrollTo(highlightedIndex);
    };

    if (!open) {
      if (last.open) {
        speech.cancelLater();
        if (last.enabled && !enabled && last.text === text) {
          speech.say(closedWords);
        }
      }
    } else if (!last.open) {
      onOpen?.();
      speech.say(listWords);
      scrollTo(highlightedIndex);
    } else if (query !== last.query) {
      speech.sayLater();
      scrollTo(highlightedIndex);
    } else if (rows !== last.rows) {
      const kept = rows.findIndex((row) => row.id === last.key);
      // The kit puts the highlight of a new list on the first row.
      if (kept > 0) {
        shown.kept = { count: last.rows.length, key: last.key };
        shown.restore = () => {
          scope.highlightIndex(kept);
        };
      } else {
        sayNewList({ count: last.rows.length, key: last.key });
      }
    } else if (highlightedIndex !== last.index) {
      if (last.kept !== undefined) {
        shown.kept = undefined;
        sayNewList(last.kept);
      } else if (last.mover === "key") {
        speech.say(words(itemOf(rows[highlightedIndex]!)));
        scrollTo(highlightedIndex);
      }
    }
  });

  if (!open) {
    return null;
  }
  if (rows.length === 0) {
    return <p className="p-3.5 text-sm text-subtle">{noRows().content}</p>;
  }

  const option = (row: TriggerItem, index: number): ReactNode => {
    const item = itemOf(row);
    return (
      <div
        key={row.id}
        id={optionId(index)}
        role="option"
        aria-selected={index === highlightedIndex}
        aria-label={label(item)}
        data-highlighted={index === highlightedIndex ? "" : undefined}
        className="flex min-h-8 cursor-default items-center gap-2.5 overflow-hidden rounded-control px-2 py-1 text-sm hover:bg-surface-2 data-[highlighted]:bg-surface-2 data-[highlighted]:outline-2 data-[highlighted]:-outline-offset-2 data-[highlighted]:outline-focus"
        onMouseMove={() => {
          if (pointerRef.current?.moved === true) {
            shownRef.current.mover = "pointer";
            scope.highlightIndex(index);
          }
        }}
        onClick={() => {
          scope.selectItem(row);
        }}
      >
        {rowContent(item)}
      </div>
    );
  };

  const moreLine = (title: string | undefined): ReactNode =>
    limit !== undefined && isCut(title) && (
      <div role="presentation" className="px-2 py-1 text-xs-plus text-dim">{limit.more(title)}</div>
    );

  return (
    <div
      ref={listRef}
      id={listId}
      role="listbox"
      aria-label={listName}
      className="relative min-h-0 overflow-y-auto overscroll-contain p-1.5"
    >
      {group === undefined
        ? (
            <>
              {rows.map(option)}
              {moreLine(undefined)}
            </>
          )
        : groupsOf(rows, (row) => group(itemOf(row))).map(({ title, start, rows: groupRows }, groupIndex) => (
            <div key={title} role="group" aria-labelledby={titleId(groupIndex)}>
              <div
                id={titleId(groupIndex)}
                role="presentation"
                className={`px-2 pb-0.5 font-chrome text-xs-plus font-medium text-dim ${groupIndex === 0 ? "pt-1.5" : "mt-1 border-t border-line pt-2"}`}
              >
                {title}
              </div>
              {groupRows.map((row, offset) => option(row, start + offset))}
              {moreLine(title)}
            </div>
          ))}
    </div>
  );
}
