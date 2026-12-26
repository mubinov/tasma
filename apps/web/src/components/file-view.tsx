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
import { notShownWords } from "../lib/not-shown-words";
import type { Zoom } from "../lib/picture-zoom";
import { svgPicture } from "../lib/svg-picture";
import { useCodeColors } from "../lib/use-code-colors";
import { focusDropped } from "../lib/use-focus-lost";
import { useStartScroll, type ScrollPlace } from "../lib/use-start-scroll";
import { useStateAnnouncements } from "../lib/use-state-announcements";
import { CodeLines } from "./code-lines";
import { BUTTON_CLASS } from "./control-classes";
import { Markdown } from "./markdown";
import { PictureView, type PictureViewProps } from "./picture-view";

/** The draw of a longer text blocks the page for more than half a second. */
const MAX_FORMATTED_LENGTH = 200_000;

/** The place in the view that shows, and the choice of source. Only a picture has a `zoom`. */
export type FilePlace = ScrollPlace & { source: boolean; zoom?: Zoom | undefined };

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
  /** Draws the row above the view. It gets the button of the other view, or null when there is none. */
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

type SvgFileProps = Pick<FileViewProps, "name" | "text"> & Pick<PictureViewProps, "start" | "onLeave" | "regionRef"> & {
  /** The user agreed to draw this text, also when it can block the window. */
  accepted: boolean;
  onAccept: () => void;
};

function SvgFile({ name, text, accepted, onAccept, start, onLeave, regionRef }: SvgFileProps): ReactNode {
  const [failed, setFailed] = useState(false);
  const picture = svgPicture(text, accepted);
  const { src, size } = typeof picture === "string" ? {} : picture;
  const asks = picture === "complex";
  const failure = failed ? notShownWords(name) : "";
  const words = asks ? `${name} is complex. Tasma can stop responding while it draws the picture.` : failure;
  useStateAnnouncements(name, words, asks);

  // The words of a failure stay until a picture loads or the question takes their place.
  const fails = !asks && (failed || picture === "broken");
  if (fails !== failed) {
    setFailed(fails);
  }

  return (
    <PictureView
      name={name}
      source={src}
      svg
      size={size}
      words={words}
      action={asks && (
        <button type="button" onClick={onAccept} className={`mt-3 ${BUTTON_CLASS}`}>Draw picture</button>
      )}
      onEnd={(loaded) => {
        setFailed(!loaded);
      }}
      start={start}
      onLeave={onLeave}
      regionRef={regionRef}
    />
  );
}

/** The view that a file has beside its source, or nothing. */
function otherView(name: string, text: string): "formatted" | "picture" | undefined {
  if (/\.svg$/i.test(name)) {
    return "picture";
  }
  return /\.(?:md|markdown)$/i.test(name) && text.length <= MAX_FORMATTED_LENGTH ? "formatted" : undefined;
}

/**
 * The text of one file, read-only: source, or formatted text for Markdown, or
 * the picture for an SVG. It fills the height of its parent, which must be
 * definite. Give each file its own `key`: a new `text` with the same `key` is a
 * new version of the same file.
 */
export function FileView(
  { name, text, target, folder, tag, headingBase, start, onLeave, renderHeader }: FileViewProps,
): ReactNode {
  const regionRef = useRef<HTMLDivElement>(null);
  const [lastTarget, setLastTarget] = useState(target);
  const [wantsSource, setWantsSource] = useState(start?.source ?? target !== undefined);
  /** The SVG that the user agreed to draw. Here, because `FocusKeeper` sees only the updates of this component. */
  const [acceptedText, setAcceptedText] = useState<string>();
  const other = otherView(name, text);
  /** The view that shows. */
  const view = wantsSource ? undefined : other;
  const [first, setFirst] = useState({ view, start });

  if (target !== lastTarget) {
    setLastTarget(target);
    if (target !== undefined) {
      setWantsSource(true);
    }
  }

  // The start is for the view of the mount only.
  if (view !== first.view) {
    setFirst({ view, start: undefined });
  }

  const leave = useEffectEvent(() => {
    // A picture gives its place itself.
    if (view !== "picture") {
      // The region of the view that shows now: each view has its own element.
      const { scrollTop, scrollLeft } = regionRef.current!;
      onLeave?.({ scrollTop, scrollLeft, source: wantsSource, zoom: undefined });
    }
  });

  // The cleanup of a layout effect runs before the DOM goes away.
  useLayoutEffect(() => () => {
    leave();
  }, []);

  const viewButton = other !== undefined
    ? (
        <button
          type="button"
          onClick={() => {
            setWantsSource(view !== undefined);
          }}
          className={BUTTON_CLASS}
        >
          {view === undefined ? `Show ${other}` : "Show source"}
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
        {view === "formatted" && (
          <FormattedFile
            name={name}
            text={text}
            folder={folder}
            tag={tag}
            headingBase={headingBase}
            start={first.start}
            regionRef={regionRef}
          />
        )}
        {view === "picture" && (
          <SvgFile
            name={name}
            text={text}
            accepted={text === acceptedText}
            onAccept={() => {
              setAcceptedText(text);
            }}
            start={first.start}
            onLeave={(place) => {
              onLeave?.({ ...place, source: false });
            }}
            regionRef={regionRef}
          />
        )}
        {view === undefined && (
          <FileSource name={name} text={text} target={target} start={first.start} regionRef={regionRef} />
        )}
      </div>
    </FocusKeeper>
  );
}
