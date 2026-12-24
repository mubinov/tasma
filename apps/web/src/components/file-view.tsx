import {
  Component,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { fileLanguage } from "../lib/file-language";
import { withMetadataBlock, type HeadingBase } from "../lib/markdown";
import { useCodeColors } from "../lib/use-code-colors";
import { focusDropped } from "../lib/use-focus-lost";
import { useStartScroll, type ScrollPlace } from "../lib/use-start-scroll";
import { CodeLines } from "./code-lines";
import { BUTTON_CLASS } from "./control-classes";
import { Markdown } from "./markdown";

/** The draw of a longer text blocks the page for more than half a second. */
const MAX_FORMATTED_LENGTH = 200_000;

/** The place in the file, and the choice of source. */
export type FilePlace = ScrollPlace & { source: boolean };

export type FileViewProps = {
  /** The file name, with no folder. */
  name: string;
  text: string;
  /** A new object is a new jump, also to the same line. */
  target?: { line: number } | undefined;
  /** The absolute folder of the file, for the relative links of Markdown. */
  folder: string;
  /** The tag of the project of the file, for file links that open in the side panel. */
  tag?: string | undefined;
  /** The level of the highest heading of formatted Markdown. */
  headingBase: HeadingBase;
  /** The place that the mount shows. The target of the mount is then not a jump. */
  start?: FilePlace | undefined;
  /** Gets the place when the view leaves the page. */
  onLeave?: (place: FilePlace) => void;
  /** Draws the row above the text. It gets the source button, or null when there is none. */
  renderHeader?: (viewButton: ReactNode) => ReactNode;
};

type FocusKeeperProps = { region: RefObject<HTMLElement | null>; children: ReactNode };

/**
 * Moves the focus to the scroll region when a commit removes the element inside
 * the view that has it. A class, because only `getSnapshotBeforeUpdate` can read
 * the focus before the DOM changes.
 */
class FocusKeeper extends Component<FocusKeeperProps> {
  readonly #root: RefObject<HTMLDivElement | null> = { current: null };

  override getSnapshotBeforeUpdate(): boolean {
    return this.#root.current!.contains(document.activeElement);
  }

  override componentDidUpdate(_previous: FocusKeeperProps, _state: unknown, hadFocus: boolean): void {
    if (hadFocus && focusDropped()) {
      this.props.region.current!.focus({ preventScroll: true });
    }
  }

  override render(): ReactNode {
    return <div ref={this.#root} className="flex h-full min-h-0 flex-col">{this.props.children}</div>;
  }
}

type RegionProps = { start: ScrollPlace | undefined; regionRef: RefObject<HTMLDivElement | null> };

type FileSourceProps = Pick<FileViewProps, "name" | "text" | "target"> & RegionProps;

function FileSource({ name, text, target, start, regionRef }: FileSourceProps): ReactNode {
  const colors = useCodeColors(text, fileLanguage(name));

  return <CodeLines name={name} text={text} colors={colors} target={target} start={start} regionRef={regionRef} />;
}

type FormattedFileProps = Pick<FileViewProps, "name" | "text" | "folder" | "tag" | "headingBase"> & RegionProps;

function FormattedFile({ name, text, folder, tag, headingBase, start, regionRef }: FormattedFileProps): ReactNode {
  useStartScroll(regionRef, start);

  return (
    <div
      ref={regionRef}
      role="group"
      aria-label={`${name}, formatted`}
      tabIndex={0}
      className="h-full overflow-auto bg-surface px-5 py-4 text-base focus-visible:-outline-offset-2"
    >
      <Markdown text={withMetadataBlock(text)} base={headingBase} folder={folder} tag={tag} />
    </div>
  );
}

/**
 * The text of one file, read-only: source, or formatted text for Markdown. It
 * fills the height of its parent, which must be definite. Give each file its own
 * `key`: a new `text` with the same `key` is a new version of the same file.
 */
export function FileView(
  { name, text, target, folder, tag, headingBase, start, onLeave, renderHeader }: FileViewProps,
): ReactNode {
  const regionRef = useRef<HTMLDivElement>(null);
  const [lastTarget, setLastTarget] = useState(target);
  const [wantsSource, setWantsSource] = useState(start?.source ?? target !== undefined);
  const canFormat = /\.(?:md|markdown)$/i.test(name) && text.length <= MAX_FORMATTED_LENGTH;
  const formatted = canFormat && !wantsSource;
  const [first, setFirst] = useState({ formatted, start });

  if (target !== lastTarget) {
    setLastTarget(target);
    if (target !== undefined) {
      setWantsSource(true);
    }
  }

  // The start is for the view of the mount only.
  if (formatted !== first.formatted) {
    setFirst({ formatted, start: undefined });
  }

  const leave = useEffectEvent(() => {
    // The region of the view that shows now: each view has its own element.
    const { scrollTop, scrollLeft } = regionRef.current!;
    onLeave?.({ scrollTop, scrollLeft, source: wantsSource });
  });

  // The cleanup of a layout effect runs before the DOM goes away.
  useLayoutEffect(() => () => {
    leave();
  }, []);

  const viewButton = canFormat
    ? (
        <button
          type="button"
          onClick={() => {
            setWantsSource(formatted);
          }}
          className={BUTTON_CLASS}
        >
          {formatted ? "Show source" : "Show formatted"}
        </button>
      )
    : null;

  return (
    <FocusKeeper region={regionRef}>
      {renderHeader === undefined
        ? viewButton !== null && (
          <div className="flex shrink-0 justify-end border-b border-line px-3.5 py-1.5">{viewButton}</div>
        )
        : renderHeader(viewButton)}
      <div className="min-h-0 flex-1">
        {formatted
          ? (
              <FormattedFile
                name={name}
                text={text}
                folder={folder}
                tag={tag}
                headingBase={headingBase}
                start={first.start}
                regionRef={regionRef}
              />
            )
          : <FileSource name={name} text={text} target={target} start={first.start} regionRef={regionRef} />}
      </div>
    </FocusKeeper>
  );
}
