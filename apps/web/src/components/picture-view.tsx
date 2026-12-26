import {
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
  type RefObject,
} from "react";
import { flushSync } from "react-dom";
import { MinusIcon, PlusIcon } from "../lib/icons";
import {
  fillPercent,
  fitPercent,
  HIGHEST_PERCENT,
  limitedPercent,
  LOWEST_STEP,
  lowestPercent,
  nextStep,
  partAt,
  roundedPercent,
  scrollToPart,
  type Lengths,
  type Zoom,
} from "../lib/picture-zoom";
import type { Size } from "../lib/svg-picture";
import type { ScrollPlace } from "../lib/use-start-scroll";
import { useNoticeStore } from "../store/notices";
import { BUTTON_CLASS, ICON_BUTTON_CLASS, LABEL_CLASS } from "./control-classes";
import { Tooltip } from "./tooltip";

/** An event of a pinch on the trackpad. Only WebKit sends it. */
type PinchEvent = UIEvent & { scale: number; clientX: number; clientY: number };

declare global {
  // Declaration merging works on an interface only.
  // eslint-disable-next-line @typescript-eslint/consistent-type-definitions
  interface HTMLElementEventMap {
    gesturestart: PinchEvent;
    gesturechange: PinchEvent;
    gestureend: PinchEvent;
  }
}

/**
 * "fit" and the lowest zoom have container units and not the measured size of the area, so they follow the panel in
 * the same frame.
 */
function pictureWidth({ width, height }: Size, zoom: Zoom): string {
  const widthAt = (percent: number) => `${String(width * percent / 100)}px`;
  const inArea = (highest: number) => `min(${widthAt(highest)}, 100cqw, 100cqh * ${String(width / height)})`;
  if (zoom === "fit") {
    return inArea(100);
  }
  return zoom < LOWEST_STEP ? `max(${widthAt(zoom)}, ${inArea(LOWEST_STEP)})` : widthAt(zoom);
}

function pictureStyle(size: Size, zoom: Zoom): CSSProperties {
  return {
    aspectRatio: `${String(size.width)} / ${String(size.height)}`,
    width: pictureWidth(size, zoom),
  };
}

type PictureProps = {
  name: string;
  source: string;
  svg: boolean;
  size: Size | undefined;
  zoom: Zoom;
  /** The picture has loaded. Until then the element loads it out of view. */
  shown: boolean;
  /** Gets the own size of the picture, or undefined when it did not load. */
  onEnd: (size: Size | undefined) => void;
};

/**
 * One try to load a picture. The width of an SVG comes from its own size. WebKit
 * gives the shown size as the natural size of an `<img>` on the page when the
 * SVG has only a `viewBox`, so an image that is not on the page measures it.
 */
function Picture({ name, source, svg, size, zoom, shown, onEnd }: PictureProps): ReactNode {
  const [measured, setMeasured] = useState<Size>();
  const measures = svg && size === undefined;
  const ownSize = size ?? measured;
  const fail = useEffectEvent(() => {
    onEnd(undefined);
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
      style={ownSize && pictureStyle(ownSize, zoom)}
      onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) => {
        onEnd(ownSize ?? { width: naturalWidth, height: naturalHeight });
      }}
      onError={() => {
        onEnd(undefined);
      }}
      className={`m-auto block shrink-0 bg-graphic ${zoom === "fit" ? "max-h-full max-w-full" : "max-w-none"}`}
    />
  );
}

const STEP_BUTTON_CLASS
  = `${ICON_BUTTON_CLASS} aria-disabled:border-dashed aria-disabled:border-graphic aria-disabled:hover:text-dim`;

const PRESSED_BUTTON_CLASS
  = `${BUTTON_CLASS} aria-pressed:border-text aria-pressed:inset-ring-1 aria-pressed:inset-ring-text aria-pressed:hover:border-text`;

/** From the left and from the top. */
type Point = { x: number; y: number };

/** The zoom at the start of a pinch, and the part of the picture under the pointer. */
type PinchStart = { percent: number; part: Point };

type ZoomBarProps = {
  /** The own size of the picture. */
  size: Size;
  zoom: Zoom;
  onZoom: (zoom: Zoom) => void;
  area: Size;
  /** Gets each new size of the area. The first one comes before the first paint. */
  onArea: (area: Size) => void;
  areaRef: RefObject<HTMLDivElement | null>;
  /** The place in the picture that the mount shows. */
  placeRef: RefObject<ScrollPlace>;
};

/** The controls of the picture that shows in the area, and the pinch on it. It is on the page only with a picture. */
function ZoomBar({ size, zoom, onZoom, area, onArea, areaRef, placeRef }: ZoomBarProps): ReactNode {
  const labelId = useId();
  const fit = fitPercent(size, area);
  // A number can be below the lowest zoom of now, which changes with the panel and with the version of the file.
  const percentOf = (one: Zoom) => (one === "fit" ? fit : limitedPercent(one, fit));
  const percent = percentOf(zoom);

  useLayoutEffect(() => {
    const region = areaRef.current!;
    region.scrollTop = placeRef.current.scrollTop;
    region.scrollLeft = placeRef.current.scrollLeft;

    const observer = new ResizeObserver(() => {
      // The scroll bars of a zoomed picture are inside this size, because "fit" has none.
      const { width, height } = region.getBoundingClientRect();
      const border = 2 * region.clientLeft;
      // eslint-disable-next-line @eslint-react/dom-no-flush-sync -- no frame shows the percentage of the last size
      flushSync(() => {
        onArea({ width: width - border, height: height - border });
      });
    });
    observer.observe(region);

    return () => {
      observer.disconnect();
    };
  }, [areaRef, placeRef, onArea]);

  /** The lengths across and down. */
  function lengthsAt(one: Zoom): { across: Lengths; down: Lengths } {
    const { clientWidth, clientHeight } = areaRef.current!;
    const scale = percentOf(one) / 100;
    return {
      across: { area: clientWidth, picture: size.width * scale },
      down: { area: clientHeight, picture: size.height * scale },
    };
  }

  /** The part of the picture under a place in the area. */
  function partUnder({ x, y }: Point): Point {
    const { scrollLeft, scrollTop } = areaRef.current!;
    const { across, down } = lengthsAt(zoom);
    return { x: partAt(x, scrollLeft, across), y: partAt(y, scrollTop, down) };
  }

  /** Puts `part` of the picture under `point`, a place in the area. */
  function zoomTo(next: Zoom, part: Point, point: Point): void {
    // eslint-disable-next-line @eslint-react/dom-no-flush-sync -- the scroll position needs the new size of the picture
    flushSync(() => {
      onZoom(next);
    });
    const region = areaRef.current!;
    const { across, down } = lengthsAt(next);
    region.scrollLeft = scrollToPart(part.x, point.x, across);
    region.scrollTop = scrollToPart(part.y, point.y, down);
  }

  function announce(next: Zoom): void {
    const suffix = next === "fit" ? ", fit" : "";
    useNoticeStore.getState().announce(`Zoom ${String(Math.round(percentOf(next)))}%${suffix}`);
  }

  function press(next: Zoom): void {
    const { clientWidth, clientHeight } = areaRef.current!;
    const center = { x: clientWidth / 2, y: clientHeight / 2 };
    zoomTo(next, partUnder(center), center);
    announce(next);
  }

  function pointer({ clientX, clientY }: PinchEvent): Point {
    const region = areaRef.current!;
    const { left, top } = region.getBoundingClientRect();
    return { x: clientX - left - region.clientLeft, y: clientY - top - region.clientTop };
  }

  // Each event of a pinch uses the part of the start: a part from the last scroll position adds its rounding each time.
  const startPinch = useEffectEvent((event: PinchEvent): PinchStart => ({ percent, part: partUnder(pointer(event)) }));

  const pinch = useEffectEvent((event: PinchEvent, start: PinchStart) => {
    const next = limitedPercent(start.percent * event.scale, fit);
    // A turn of two fingers also sends these events, and must not end "fit".
    if (next !== percent) {
      zoomTo(next, start.part, pointer(event));
    }
  });

  const endPinch = useEffectEvent((event: PinchEvent, start: PinchStart) => {
    if (zoom === "fit") {
      announce(zoom);
      return;
    }
    const next = roundedPercent(percent, fit);
    zoomTo(next, start.part, pointer(event));
    announce(next);
  });

  useEffect(() => {
    const region = areaRef.current!;
    // Undefined for a pinch that began before the picture showed.
    let start: PinchStart | undefined;

    function onStart(event: PinchEvent): void {
      event.preventDefault();
      start = startPinch(event);
    }

    function onChange(event: PinchEvent): void {
      event.preventDefault();
      if (start !== undefined) {
        pinch(event, start);
      }
    }

    function onEnd(event: PinchEvent): void {
      event.preventDefault();
      if (start !== undefined) {
        endPinch(event, start);
      }
    }

    region.addEventListener("gesturestart", onStart);
    region.addEventListener("gesturechange", onChange);
    region.addEventListener("gestureend", onEnd);

    return () => {
      region.removeEventListener("gesturestart", onStart);
      region.removeEventListener("gesturechange", onChange);
      region.removeEventListener("gestureend", onEnd);
    };
  }, [areaRef]);

  function stepButton(direction: "in" | "out", atLimit: boolean, icon: ReactNode): ReactNode {
    const name = `Zoom ${direction}`;
    return (
      <Tooltip content={name}>
        <button
          type="button"
          aria-label={name}
          // `disabled` would drop the focus resting here.
          aria-disabled={atLimit || undefined}
          onClick={() => {
            if (!atLimit) {
              press(nextStep(percent, direction, fit));
            }
          }}
          className={STEP_BUTTON_CLASS}
        >
          {icon}
        </button>
      </Tooltip>
    );
  }

  function zoomButton(value: Zoom, text: string): ReactNode {
    return (
      <button
        type="button"
        aria-pressed={zoom === value}
        onClick={() => {
          press(value);
        }}
        className={PRESSED_BUTTON_CLASS}
      >
        {text}
      </button>
    );
  }

  return (
    <div
      role="group"
      aria-labelledby={labelId}
      className="flex shrink-0 flex-wrap items-center justify-center gap-1.5 border-t border-line px-3.5 py-1.5"
    >
      <span id={labelId} className={`mr-1.5 ${LABEL_CLASS}`}>Zoom</span>
      {stepButton("out", percent <= lowestPercent(fit), <MinusIcon size={16} aria-hidden="true" />)}
      <span className="min-w-[5ch] text-center text-sm tabular-nums">{`${String(Math.round(percent))}%`}</span>
      {stepButton("in", percent >= HIGHEST_PERCENT, <PlusIcon size={16} aria-hidden="true" />)}
      <span className="ml-1.5 inline-flex gap-1.5">
        {zoomButton("fit", "Fit")}
        {zoomButton(100, "100%")}
      </span>
    </div>
  );
}

/** The place in a picture, for a later mount. */
export type PicturePlace = ScrollPlace & { zoom: Zoom };

export type PictureViewProps = {
  /** The file name, with no folder. */
  name: string;
  /**
   * The address of the picture. Another one is a new version: the last picture shows until the new one has loaded.
   * Undefined when the file has no picture to load, which also removes the last picture.
   */
  source: string | undefined;
  /** Another number is a new try to load the same `source`. */
  attempt?: number;
  svg?: boolean;
  /** The own size of an SVG, when it is known before the load. */
  size?: Size | undefined;
  /** What stands in the place of a picture that does not show. */
  words: string;
  /** Stands under the words. */
  action?: ReactNode;
  /** Gets the end of each try. */
  onEnd: (loaded: boolean) => void;
  /** The place that the first picture shows. */
  start?: ScrollPlace & Partial<PicturePlace> | undefined;
  /** Gets the last place of a picture when the view leaves the page. */
  onLeave?: ((place: PicturePlace) => void) | undefined;
  /** The scroll region of the picture. */
  regionRef?: RefObject<HTMLDivElement | null> | undefined;
};

type Try = { serial: number; source: string | undefined; size: Size | undefined; attempt: number };

/**
 * One picture with its zoom. It fills its parent, whose size must be definite. A new version keeps the zoom and the
 * place, also after a version that did not load.
 */
export function PictureView(
  { name, source, attempt = 0, svg = false, size, words, action, onEnd, start, onLeave, regionRef }: PictureViewProps,
): ReactNode {
  const ownRef = useRef<HTMLDivElement>(null);
  const areaRef = regionRef ?? ownRef;
  const [last, setLast] = useState<Try>({ serial: 0, source, size, attempt });
  const [loads, setLoads] = useState(true);
  /** The try whose picture shows. */
  const [shown, setShown] = useState<Try & { size: Size }>();
  const [zoom, setZoom] = useState<Zoom>(start?.zoom ?? "fit");
  /** The size inside the border, also when scroll bars take a part of it. */
  const [area, setArea] = useState<Size>({ width: 0, height: 0 });
  /** The area loses its scroll position with the picture. */
  const placeRef = useRef<ScrollPlace>(start ?? { scrollTop: 0, scrollLeft: 0 });

  if (source !== last.source || attempt !== last.attempt) {
    setLast({ serial: last.serial + 1, source, size, attempt });
    setLoads(true);
    if (source === undefined) {
      setShown(undefined);
    }
  }

  // WebKit can keep two scroll bars that are there only for each other, so a picture that fits must have none.
  const fits = shown !== undefined && (zoom === "fit" || zoom <= fillPercent(shown.size, area));

  function end(ownSize: Size | undefined): void {
    setLoads(false);
    setShown(ownSize && { ...last, size: ownSize });
    onEnd(ownSize !== undefined);
  }

  const leave = useEffectEvent(() => {
    const { scrollTop, scrollLeft } = placeRef.current;
    onLeave?.({ scrollTop, scrollLeft, zoom });
  });

  useLayoutEffect(() => () => {
    leave();
  }, []);

  return (
    <div className="flex h-full flex-col">
      <div
        ref={areaRef}
        role="group"
        aria-label={`${name}, picture`}
        tabIndex={0}
        onScroll={({ currentTarget: { scrollTop, scrollLeft } }) => {
          // The event of an area that lost its picture comes after the picture left.
          if (shown !== undefined) {
            placeRef.current = { scrollTop, scrollLeft };
          }
        }}
        // The focus ring is in the border, where no picture is behind it. In WebKit, a grid keeps the space of a scroll
        // bar that has left, so this is a flex box.
        className={`flex min-h-32 flex-1 border-4 border-bg bg-bg [container-type:size] focus-visible:-outline-offset-3 ${
          fits ? "overflow-hidden" : "overflow-auto"
        }`}
      >
        {shown === undefined && words !== "" && (
          <div className="px-3.5 py-4 text-sm text-subtle wrap-anywhere">
            <p>{words}</p>
            {action}
          </div>
        )}
        {[shown, loads ? last : undefined].map((one) => one?.source !== undefined && (
          <Picture
            key={one.serial}
            name={name}
            source={one.source}
            svg={svg}
            size={one.size}
            zoom={zoom}
            shown={one === shown}
            onEnd={end}
          />
        ))}
      </div>
      {shown !== undefined && (
        <ZoomBar
          size={shown.size}
          zoom={zoom}
          onZoom={setZoom}
          area={area}
          onArea={setArea}
          areaRef={areaRef}
          placeRef={placeRef}
        />
      )}
    </div>
  );
}
