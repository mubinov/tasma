import { useRouter } from "@tanstack/react-router";
import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type CSSProperties,
  type ReactNode,
} from "react";
import {
  changedLines,
  changesSize,
  changesTextBetween,
  editTexts,
  editTokens,
  keepsChangedLines,
  type ChangedLine,
  type ChangesPosition,
  type EditLines,
} from "../lib/changed-lines";
import type { ChatFileChange } from "../lib/chat-changes";
import { positionAt, samePosition } from "../lib/code-selection";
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
import { fileLanguage } from "../lib/file-language";
import { openFileInPanel } from "../lib/open-file-in-panel";
import { fileName, pathIn } from "../lib/path-in";
import { targetKey, type PanelTarget } from "../lib/side-panel-targets";
import { useCodeColors, type CodeToken } from "../lib/use-code-colors";
import { useKeptScroll } from "../lib/use-kept-scroll";
import { panelView, useSidePanelStore } from "../store/side-panel";
import { ChangeCounts } from "./change-counts";
import { CodeLine } from "./code-lines";
import { SelectionKeeper } from "./selection-keeper";
import type { PanelContentProps } from "./side-panel-kinds";

export type ChangesTarget = Extract<PanelTarget, { kind: "changes" }>;

type EditTokens = ReturnType<typeof editTokens>;

type ChangedFilesProps = PanelContentProps<ChangesTarget> & {
  /** The folder of the chat. */
  folder: string;
  files: readonly ChatFileChange[];
  /** The accessible name of the scroll region. */
  label: string;
  /** A new value moves the region to its top, also when it is new since the last visit of the tab. */
  topKey: string;
  /** The path of the file to move to the top of the region, null for none. */
  jump: string | null;
  /** The region showed the file of `jump`. */
  onJump: () => void;
};

/** The edits by file, in one scroll region. The colors stay while the region has no files. */
export function ChangedFiles(props: ChangedFilesProps): ReactNode {
  // The edits that came near the view, with the language of their file.
  const [asked, setAsked] = useState<ReadonlyMap<EditLines, string>>(() => new Map());
  const [colors, setColors] = useState<ReadonlyMap<EditLines, EditTokens>>(() => new Map());

  function ask(edits: ReadonlyMap<EditLines, string>): void {
    setAsked((current) => {
      const known = [...edits.keys()].every((edit) => current.has(edit));
      return known ? current : new Map([...current, ...edits]);
    });
  }

  return (
    <>
      {[...asked].map(([edit, language], index) => (
        <EditColors
          // An edit never leaves the map, and a new one goes to its end.
          // eslint-disable-next-line @eslint-react/no-array-index-key
          key={index}
          edit={edit}
          language={language}
          onColors={(tokens) => {
            setColors((current) => new Map(current).set(edit, tokens));
          }}
        />
      ))}
      {props.files.length > 0 && <FilesRegion {...props} colors={colors} onNear={ask} />}
    </>
  );
}

type EditColorsProps = { edit: EditLines; language: string; onColors: (tokens: EditTokens) => void };

/** Asks for the colors of one edit while it is mounted. */
function EditColors({ edit, language, onColors }: EditColorsProps): null {
  const { before, after } = editTexts(edit);
  const beforeColors = useCodeColors(before, language);
  const afterColors = useCodeColors(after, language);
  const report = useEffectEvent(() => {
    onColors(editTokens(edit, beforeColors, afterColors));
  });

  useLayoutEffect(() => {
    if (beforeColors.length > 0 || afterColors.length > 0) {
      report();
    }
  }, [beforeColors, afterColors]);

  return null;
}

/** The line at the top of the view, under the header of its file. The tops are in the content of the region. */
type TopPlace = {
  path: string;
  sectionTop: number;
  /**
   * Absent for a file with no lines. `top` does not count the height of the
   * header: a header that grows moves its lines down and covers the same ones.
   */
  line?: { edit: EditLines; place: number; top: number };
};

function linesOf(section: Element): HTMLElement | null {
  return section.querySelector<HTMLElement>("[data-changed-lines]");
}

function itself(region: HTMLElement): HTMLElement {
  return region;
}

function clamp(value: number, from: number, to: number): number {
  return Math.min(Math.max(value, from), to);
}

type FilesRegionProps = ChangedFilesProps & {
  colors: ReadonlyMap<EditLines, EditTokens>;
  /** Gets the edits near the view, with the language of their file. */
  onNear: (edits: ReadonlyMap<EditLines, string>) => void;
};

function FilesRegion(
  { main, target, folder, files, label, topKey, jump, onJump, colors, onNear }: FilesRegionProps,
): ReactNode {
  const texts = files.map((file) => changedLines(file.edits));
  const regionRef = useRef<HTMLDivElement>(null);
  const topPlaceRef = useRef<TopPlace | null>(null);
  const [drawn, setDrawn] = useState<ReadonlyMap<string, Drawn>>(() => new Map());

  useKeptScroll(main, target, regionRef, itself);

  function sections(): Element[] {
    return [...regionRef.current!.firstElementChild!.children];
  }

  /** The top of an element in the content of the region, which a scroll does not change. */
  function topOf(element: Element): number {
    const region = regionRef.current!;
    return element.getBoundingClientRect().top - region.getBoundingClientRect().top + region.scrollTop;
  }

  function topPlace(lineHeight: number): TopPlace {
    const { scrollTop } = regionRef.current!;
    const tops = sections().map(topOf);
    // The first file that starts in the view, or that has a line under its pinned header.
    // A bounce past the last line finds none, and -1 is then the last file.
    const index = tops.findIndex((top, file) => scrollTop <= top || scrollTop < top + texts[file]!.length * lineHeight);
    const sectionTop = tops.at(index)!;
    const lines = texts.at(index)!;
    const place = { path: files.at(index)!.path, sectionTop };
    if (lines.length === 0) {
      return place;
    }
    const line = clamp(Math.floor((scrollTop - sectionTop) / lineHeight), 0, lines.length - 1);
    const { edit, place: placeInEdit } = lines[line]!;
    return { ...place, line: { edit, place: placeInEdit, top: sectionTop + line * lineHeight } };
  }

  /** Moves the scroll by the distance that the line at the top of the view moved. */
  function keepTopPlace(): void {
    const before = topPlaceRef.current;
    const index = files.findIndex(({ path }) => path === before?.path);
    if (before === null || index < 0) {
      return;
    }
    const sectionTop = topOf(sections()[index]!);
    const first = texts[index]!.findIndex(({ edit }) => edit === before.line?.edit);
    const moved = before.line === undefined || first < 0
      ? sectionTop - before.sectionTop
      : sectionTop + (first + before.line.place) * LINE_REM * remInPixels() - before.line.top;
    if (moved !== 0) {
      regionRef.current!.scrollTop += moved;
    }
  }

  function draw(): void {
    const { scrollTop, clientHeight } = regionRef.current!;
    const lineHeight = LINE_REM * remInPixels();
    const next = new Map<string, Drawn>();
    const near = new Map<EditLines, string>();

    sections().forEach((section, index) => {
      const content = linesOf(section);
      if (content === null) {
        return;
      }
      const { path } = files[index]!;
      const lines = texts[index]!;
      const top = scrollTop - topOf(content);
      const first = clamp(Math.floor(top / lineHeight) - OVERSCAN, 0, lines.length);
      const last = clamp(Math.ceil((top + clientHeight) / lineHeight) + OVERSCAN, 0, lines.length);
      next.set(path, { first, last, ends: selectedLines(content) });
      const language = fileLanguage(fileName(path));
      for (const { edit } of lines.slice(first, last)) {
        near.set(edit, language);
      }
    });

    setDrawn((current) => {
      const same = current.size === next.size
        && [...next].every(([path, lines]) => current.has(path) && sameDrawn(current.get(path)!, lines));
      return same ? current : next;
    });
    onNear(near);
    topPlaceRef.current = topPlace(lineHeight);
  }

  const showAfterCommit = useEffectEvent(() => {
    const region = regionRef.current!;
    const key = targetKey(target);

    if (panelView(main, key)?.topKey === topKey) {
      keepTopPlace();
    } else {
      useSidePanelStore.getState().saveView(main, key, { topKey });
      region.scrollTop = 0;
      region.scrollLeft = 0;
      const selection = document.getSelection()!;
      if (region.contains(selection.anchorNode) || region.contains(selection.focusNode)) {
        selection.removeAllRanges();
      }
    }
    if (jump !== null) {
      region.scrollTop = topOf(sections()[files.findIndex(({ path }) => path === jump)]!);
      region.scrollLeft = 0;
      onJump();
    }
    draw();
  });

  // After the effect of `useKeptScroll`, which sets the scroll of the last visit.
  useLayoutEffect(() => {
    showAfterCommit();
  }, [files, topKey, jump]);

  const drawAfterResize = useEffectEvent(() => {
    // Another width can wrap the path of a file above the view into more lines.
    keepTopPlace();
    draw();
  });
  const drawSelection = useEffectEvent(draw);

  useEffect(() => {
    const resizes = new ResizeObserver(() => {
      drawAfterResize();
    });
    resizes.observe(regionRef.current!);
    const onSelectionChange = (): void => {
      drawSelection();
    };
    document.addEventListener("selectionchange", onSelectionChange);

    return () => {
      resizes.disconnect();
      document.removeEventListener("selectionchange", onSelectionChange);
    };
  }, []);

  /**
   * The place of an end of the selection, or `undefined` for an end before the
   * region. WebKit puts the end of a selection of full lines at the next text
   * of the page, which is in the header of the next file or after the region.
   */
  function placeOf(node: Node, offset: number): ChangesPosition | undefined {
    const range = document.createRange();
    range.selectNode(regionRef.current!);
    if (range.comparePoint(node, offset) < 0) {
      return undefined;
    }
    let place: ChangesPosition | undefined;
    for (const [file, section] of sections().entries()) {
      const content = linesOf(section);
      if (content === null) {
        continue;
      }
      range.selectNodeContents(content);
      const side = range.comparePoint(node, offset);
      if (side < 0) {
        return { file, line: 0, column: 0 };
      }
      if (side === 0) {
        const position = positionAt(content, node, offset);
        return position && { ...position, file };
      }
      const line = texts[file]!.length - 1;
      place = { file, line, column: texts[file]![line]!.text.length };
    }
    return place;
  }

  function copy(event: ClipboardEvent): void {
    const { anchorNode, anchorOffset, focusNode, focusOffset } = document.getSelection()!;
    if (anchorNode === null || focusNode === null) {
      return;
    }
    const start = placeOf(anchorNode, anchorOffset);
    const end = placeOf(focusNode, focusOffset);
    if (start === undefined || end === undefined || (start.file === end.file && samePosition(start, end))) {
      return;
    }
    event.preventDefault();
    event.clipboardData.setData("text/plain", changesTextBetween(texts, start, end));
  }

  const { columns, lastNumber } = changesSize(texts);
  const numberWidth = Math.max(MIN_NUMBER_WIDTH, String(lastNumber).length);

  return (
    // The pinned headers and numbers draw over an outline of the region, so the ring is on the box around it.
    <div className="relative min-h-0 flex-1 after:pointer-events-none after:absolute after:inset-0 after:border-focus has-[>:focus-visible]:after:border-2">
      <div
        ref={regionRef}
        role="group"
        aria-label={label}
        tabIndex={0}
        onScroll={draw}
        onCopy={copy}
        className="isolate @container h-full overflow-auto bg-surface [overflow-anchor:none] focus-visible:outline-hidden"
      >
        <div
          style={{
            "--code-number-width": `${String(numberWidth)}ch`,
            // The column of the mark takes 2ch, and the last 2.625rem are the space around the number and the text.
            "width": `calc(${String(numberWidth + 2 + columns)}ch + 2.625rem)`,
          } as CSSProperties}
          className="min-w-full font-mono text-xs-plus text-text"
        >
          {files.map((file, index) => (
            <ChangedFile
              key={file.path}
              main={main}
              tag={target.chat.tag}
              folder={folder}
              file={file}
              lines={texts[index]!}
              drawn={drawn.get(file.path)}
              colors={colors}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

type ChangedFileProps = Pick<ChangedFilesProps, "main" | "folder"> & Pick<FilesRegionProps, "colors"> & {
  tag: string;
  file: ChatFileChange;
  lines: readonly ChangedLine[];
  drawn: Drawn | undefined;
};

function ChangedFile({ main, tag, folder, file, lines, drawn, colors }: ChangedFileProps): ReactNode {
  const { context } = useRouter().options;
  const { path, edits } = file;
  const contentRef = useRef<HTMLDivElement>(null);

  return (
    <section className="border-line not-first:border-t">
      <div className="sticky top-0 left-0 z-3 flex w-[100cqw] items-baseline gap-2.5 border-b border-line bg-surface-2 px-3.5 py-1.5">
        <h3 className="min-w-0 flex-1">
          <button
            type="button"
            dir="ltr"
            onClick={() => {
              void openFileInPanel(context, main, { kind: "file", tag, path });
            }}
            className="min-h-6 min-w-6 text-left wrap-anywhere underline decoration-graphic underline-offset-3 hover:decoration-text"
          >
            {pathIn(path, folder)}
          </button>
        </h3>
        <ChangeCounts additions={file.additions} deletions={file.deletions} />
      </div>
      {lines.length > 0 && (
        <SelectionKeeper content={contentRef} text={edits} keepsLines={keepsChangedLines}>
          <div
            ref={contentRef}
            data-changed-lines
            style={{ height: `${String(lines.length * LINE_REM)}rem` }}
            className="relative"
          >
            {drawn !== undefined && drawnLines(drawn, lines.length).map((index) => {
              const { kind, text, number, words, edit, place, separated } = lines[index]!;
              const tokens: readonly CodeToken[] | undefined = colors.get(edit)?.[place];

              return (
                <div
                  key={index}
                  data-line={index}
                  style={{ top: `${String(index * LINE_REM)}rem` }}
                  className={`absolute inset-x-0 ${separated ? "before:absolute before:inset-x-0 before:top-0 before:z-2 before:h-px before:bg-graphic" : ""}`}
                >
                  <CodeLine number={number} text={text} tokens={tokens} change={kind} words={words} />
                </div>
              );
            })}
          </div>
        </SelectionKeeper>
      )}
    </section>
  );
}
