import { useEffect, useEffectEvent, useState, type ReactNode, type RefObject } from "react";
import type { Size } from "../lib/svg-picture";

type PictureProps = {
  name: string;
  source: string;
  svg: boolean;
  size: Size | undefined;
  /** The picture has loaded. Until then the element loads it out of view. */
  shown: boolean;
  onEnd: (loaded: boolean) => void;
};

/**
 * One try to load a picture. The width of an SVG comes from its own size. WebKit
 * gives the shown size as the natural size of an `<img>` on the page when the
 * SVG has only a `viewBox`, so an image that is not on the page measures it.
 */
function Picture({ name, source, svg, size, shown, onEnd }: PictureProps): ReactNode {
  const [measured, setMeasured] = useState<Size>();
  const measures = svg && size === undefined;
  const ownSize = size ?? measured;
  const fail = useEffectEvent(() => {
    onEnd(false);
  });

  useEffect(() => {
    if (!measures) {
      return;
    }
    const image = new Image();
    image.onload = () => {
      setMeasured({ width: image.naturalWidth, height: image.naturalHeight });
    };
    image.onerror = () => {
      fail();
    };
    image.src = source;

    return () => {
      image.onload = null;
      image.onerror = null;
    };
  }, [measures, source]);

  if (measures && measured === undefined) {
    return null;
  }

  return (
    <img
      src={source}
      alt={name}
      // Without it, a screen reader can give an SVG as a group of its texts.
      role={svg ? "img" : undefined}
      hidden={!shown}
      // Without it, a large picture can leave an empty frame when it takes the place of the last one.
      decoding="sync"
      style={ownSize && {
        aspectRatio: `${String(ownSize.width)} / ${String(ownSize.height)}`,
        width: `min(${String(ownSize.width)}px, 100cqw, 100cqh * ${String(ownSize.width / ownSize.height)})`,
      }}
      onLoad={() => {
        onEnd(true);
      }}
      onError={() => {
        onEnd(false);
      }}
      className="m-auto block max-h-full max-w-full bg-graphic"
    />
  );
}

type PictureAreaProps = {
  /** The file name, with no folder. */
  name: string;
  /** What stands in the place of a picture that does not show. */
  words: string;
  /** Stands under the words. */
  action?: ReactNode;
  children?: ReactNode;
  regionRef?: RefObject<HTMLDivElement | null> | undefined;
};

/** The place of one picture. It fills its parent, whose size must be definite. */
export function PictureArea({ name, words, action, children, regionRef }: PictureAreaProps): ReactNode {
  return (
    <div
      ref={regionRef}
      role="group"
      aria-label={`${name}, picture`}
      tabIndex={-1}
      className="grid h-full grid-cols-1 grid-rows-1 overflow-hidden bg-bg [container-type:size] focus-visible:-outline-offset-2"
    >
      {words !== "" && (
        <div className="px-3.5 py-4 text-sm text-subtle wrap-anywhere">
          <p>{words}</p>
          {action}
        </div>
      )}
      {children}
    </div>
  );
}

export type PictureViewProps = Omit<PictureAreaProps, "action" | "children"> & {
  /** The address of the picture. Another one is a new version: the last picture shows until the new one has loaded. */
  source: string;
  /** Another number is a new try to load the same `source`. */
  attempt?: number;
  svg?: boolean;
  /** The own size of an SVG, when it is known before the load. */
  size?: Size | undefined;
  /** Gets the end of each try. */
  onEnd: (loaded: boolean) => void;
};

type Try = { serial: number; source: string; size: Size | undefined; attempt: number };

/** One picture, whole and never larger than its own size, in its `PictureArea`. */
export function PictureView(
  { name, source, attempt = 0, svg = false, size, words, onEnd, regionRef }: PictureViewProps,
): ReactNode {
  const [last, setLast] = useState<Try>({ serial: 0, source, size, attempt });
  const [loads, setLoads] = useState(true);
  /** The try whose picture shows. */
  const [shown, setShown] = useState<Try>();

  if (source !== last.source || attempt !== last.attempt) {
    setLast({ serial: last.serial + 1, source, size, attempt });
    setLoads(true);
  }

  function end(loaded: boolean): void {
    setLoads(false);
    setShown(loaded ? last : undefined);
    onEnd(loaded);
  }

  return (
    <PictureArea name={name} words={shown === undefined ? words : ""} regionRef={regionRef}>
      {[shown, loads ? last : undefined].map((one) => one !== undefined && (
        <Picture
          key={one.serial}
          name={name}
          source={one.source}
          svg={svg}
          size={one.size}
          shown={one === shown}
          onEnd={end}
        />
      ))}
    </PictureArea>
  );
}
