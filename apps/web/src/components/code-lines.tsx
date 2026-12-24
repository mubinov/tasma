import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { pointAt, samePosition, selectionEnds } from "../lib/code-selection";
import { measureLines, textBetween } from "../lib/code-text";
import {
  drawnLines,
  LINE_REM,
  MIN_NUMBER_WIDTH,
  OVERSCAN,
  remInPixels,
  sameDrawn,
  selectedLines,
  type Drawn,
} from "../lib/drawn-lines";
import { pressedLetter } from "../lib/pressed-letter";
import type { ChatDiffLine } from "../lib/chat-diff";
import type { CodeToken, ColoredLines } from "../lib/use-code-colors";
import { useStartScroll, type ScrollPlace } from "../lib/use-start-scroll";
import { useNoticeStore } from "../store/notices";
import { SelectionKeeper } from "./selection-keeper";

/** The space above the first line and below the last one. */
const EDGE_REM = 0.375;

const JUMP_COLOR_MS = 3000;

const MAX_SPOKEN_LENGTH = 200;

export type CodeLineProps = {
  number?: number | undefined;
  text: string;
  tokens?: readonly CodeToken[] | undefined;
  /** The bar of a jump, or the bar with the jump color. */
  mark?: "bar" | "jump" | undefined;
  /** For a line of a diff. It gives the mark and the fill of the number, which stay at the left edge of the view. */
  change?: ChatDiffLine["kind"];
  /** What a screen reader says before the text. */
  words?: string | undefined;
};

const CHANGE_LOOKS: Record<ChatDiffLine["kind"], { mark: string; className: string }> = {
  context: { mark: "", className: "bg-surface text-dim" },
  added: { mark: "+", className: "bg-added text-text" },
  removed: { mark: "−", className: "bg-removed text-text" },
};

const BAR_CLASS = "after:absolute after:inset-y-0 after:left-0 after:w-[3px] after:bg-text";

const JUMP_CLASS
  = `${BAR_CLASS} before:absolute before:inset-0 before:animate-line-jump before:bg-jump motion-reduce:before:animate-none`;

/** Bidi controls reorder a line, WebKit breaks a line at U+2028 and U+2029, and draws nothing for `\r`. */
const MOVES_CODE = /[\p{Bidi_Control}\r\u2028\u2029]/gu;

/**
 * The text with U+FFFD for each character that can show code in another place
 * than it has in the file. The length stays, because the selection counts
 * columns in the drawn text.
 */
function shownText(text: string): string {
  return text.replaceAll(MOVES_CODE, "\uFFFD");
}

/** One line of code with its number. The parent sets the font, and the width of the number as `--code-number-width`. */
export function CodeLine({ number, text, tokens, mark, change, words }: CodeLineProps): ReactNode {
  const jump = mark === "jump";
  const look = change && CHANGE_LOOKS[change];

  return (
    <div
      dir="ltr"
      className={`relative flex h-5 leading-5 whitespace-pre [tab-size:4] ${jump ? JUMP_CLASS : mark === "bar" ? BAR_CLASS : ""}`}
    >
      {look === undefined
        ? (
            <span
              aria-hidden="true"
              className={`relative box-content w-(--code-number-width) shrink-0 pr-3.5 pl-2 text-right select-none ${jump ? "text-text" : "text-dim"}`}
            >
              {number}
            </span>
          )
        : (
            <span
              aria-hidden="true"
              className={`sticky left-0 z-1 mr-2.5 flex shrink-0 px-2 text-right select-none ${look.className}`}
            >
              <span className="w-(--code-number-width)">{number}</span>
              <span className="w-[2ch]">{look.mark}</span>
            </span>
          )}
      {words !== undefined && words !== "" && <span className="sr-only select-none">{words}</span>}
      <span data-code-text className="relative pr-4">
        {tokens?.map((token, index) => (
          // On the jump color, some token colors are not readable.
          // eslint-disable-next-line @eslint-react/no-array-index-key -- a token has no identity but its place
          <span key={index} style={jump ? undefined : token.style}>{shownText(token.text)}</span>
        )) ?? shownText(text)}
        {/* An empty line has a place for the caret only with a line box. */}
        {text === "" && <br />}
      </span>
    </div>
  );
}

type Target = { line: number };

type Jump = {
  target: Target | undefined;
  /** From 0. `undefined` for a jump to a line after the end of the file. */
  line: number | undefined;
  /** The line has the jump color. */
  colored: boolean;
  /** New for each jump. */
  serial: number;
};

function jumpTo(target: Target | undefined, count: number, serial: number): Jump {
  const line = target !== undefined && target.line <= count ? target.line - 1 : undefined;
  return { target, line, colored: line !== undefined, serial };
}

type CodeLinesProps = {
  /** The file name, with no folder. */
  name: string;
  text: string;
  /** From `useCodeColors`. */
  colors: ColoredLines;
  /** A new object is a new jump, also to the same line. */
  target?: Target | undefined;
  /** The scroll position of the mount. The target of the mount then gives only the bar. */
  start?: ScrollPlace | undefined;
  regionRef: RefObject<HTMLDivElement | null>;
};

/** The scroll region of a text with line numbers. It fills its parent, and draws only the lines near the view. */
export function CodeLines({ name, text, colors, target, start, regionRef }: CodeLinesProps): ReactNode {
  const { lines, columns } = measureLines(text);
  const count = lines.length;
  const contentRef = useRef<HTMLDivElement>(null);
  const [drawn, setDrawn] = useState<Drawn>({ first: 0, last: OVERSCAN, ends: [] });
  /** The target that is not a jump. */
  const [startTarget] = useState(start && target);
  const [jump, setJump] = useState<Jump>(() => (startTarget === undefined
    ? jumpTo(target, count, 0)
    : { target, line: startTarget.line - 1, colored: false, serial: 0 }));
  const announce = useNoticeStore((state) => state.announce);

  if (target !== undefined && target !== jump.target) {
    setJump(jumpTo(target, count, jump.serial + 1));
  }

  function draw(): void {
    const region = regionRef.current!;
    const rem = remInPixels();
    const top = region.scrollTop - EDGE_REM * rem;
    const first = Math.max(0, Math.floor(top / (LINE_REM * rem)) - OVERSCAN);
    const last = Math.ceil((top + region.clientHeight) / (LINE_REM * rem)) + OVERSCAN;
    const next = { first, last, ends: selectedLines(contentRef.current!) };
    setDrawn((current) => (sameDrawn(current, next) ? current : next));
  }

  const drawAfterCommit = useEffectEvent(draw);

  const scrollToTarget = useEffectEvent(({ line }: Target) => {
    const region = regionRef.current!;
    const rem = remInPixels();
    region.scrollLeft = 0;

    if (line > count) {
      region.scrollTop = count * LINE_REM * rem;
      announce(`Line ${String(line)} is after the end. The file has ${String(count)} ${count === 1 ? "line" : "lines"}.`);
      return;
    }
    region.scrollTop = (EDGE_REM + (line - 0.5) * LINE_REM) * rem - region.clientHeight / 2;
    const spoken = lines[line - 1]!.trim().slice(0, MAX_SPOKEN_LENGTH);
    announce(`Line ${String(line)} of ${String(count)}: ${spoken === "" ? "empty" : spoken}`);
  });

  useStartScroll(regionRef, start);

  useLayoutEffect(() => {
    if (target !== undefined && target !== startTarget) {
      scrollToTarget(target);
    }
  }, [target, startTarget]);

  // After the effects of the start and of the target, which move the scroll. A shorter text also moves it.
  useLayoutEffect(() => {
    drawAfterCommit();
  }, [target, text]);

  useEffect(() => {
    const resizes = new ResizeObserver(() => {
      drawAfterCommit();
    });
    resizes.observe(regionRef.current!);
    const onSelectionChange = (): void => {
      drawAfterCommit();
    };
    document.addEventListener("selectionchange", onSelectionChange);

    return () => {
      resizes.disconnect();
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, [regionRef]);

  useEffect(() => {
    if (!jump.colored) {
      return;
    }
    const timer = setTimeout(() => {
      setJump((current) => ({ ...current, colored: false }));
    }, JUMP_COLOR_MS);

    return () => {
      clearTimeout(timer);
    };
  }, [jump]);

  function selectAll(event: KeyboardEvent): void {
    if (!event.metaKey || event.shiftKey || event.altKey || event.ctrlKey || pressedLetter(event) !== "A") {
      return;
    }
    event.preventDefault();
    const content = contentRef.current!;
    const last = count - 1;
    // Both ends need an element before the selection can hold them.
    // eslint-disable-next-line @eslint-react/dom-no-flush-sync -- the selection is set in the same event
    flushSync(() => {
      setDrawn((current) => ({ ...current, ends: [0, last] }));
    });
    document.getSelection()!.setBaseAndExtent(
      ...pointAt(content, { line: 0, column: 0 })!,
      ...pointAt(content, { line: last, column: lines[last]!.length })!,
    );
  }

  function copy(event: ClipboardEvent): void {
    const { anchor, focus } = selectionEnds(contentRef.current!);
    if (anchor === undefined || focus === undefined || samePosition(anchor, focus)) {
      return;
    }
    event.preventDefault();
    event.clipboardData.setData("text/plain", textBetween(text, anchor, focus));
  }

  const numberWidth = Math.max(MIN_NUMBER_WIDTH, String(count).length);

  return (
    <div
      ref={regionRef}
      role="group"
      aria-label={`${name}, source`}
      tabIndex={0}
      onScroll={draw}
      onKeyDown={selectAll}
      onCopy={copy}
      className="h-full overflow-auto bg-surface focus-visible:-outline-offset-2"
    >
      <SelectionKeeper content={contentRef} text={text}>
        <div
          ref={contentRef}
          style={{
            "--code-number-width": `${String(numberWidth)}ch`,
            "height": `${String(count * LINE_REM + 2 * EDGE_REM)}rem`,
            // The last 2.375rem are the padding of the number and of the text.
            "width": `calc(${String(numberWidth + columns)}ch + 2.375rem)`,
          } as CSSProperties}
          className="relative min-w-full font-mono text-xs-plus text-text"
        >
          {drawnLines(drawn, count).map((line) => {
            const marked = line === jump.line;

            return (
              <div
                // A new element starts the animation again for a second jump to one line.
                key={marked ? `${String(line)}-${String(jump.serial)}` : line}
                data-line={line}
                style={{ top: `${String(line * LINE_REM + EDGE_REM)}rem` }}
                className="absolute inset-x-0"
              >
                <CodeLine
                  number={line + 1}
                  text={lines[line]!}
                  tokens={colors[line]}
                  mark={marked ? (jump.colored ? "jump" : "bar") : undefined}
                  words={marked ? `Line ${String(line + 1)} ` : undefined}
                />
              </div>
            );
          })}
        </div>
      </SelectionKeeper>
    </div>
  );
}
