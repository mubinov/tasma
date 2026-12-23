import { Menu } from "@base-ui/react/menu";
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { useFocusLost } from "../lib/use-focus-lost";
import { useSidePanelStore } from "../store/side-panel";
import { MENU_ITEM_CLASS, POPUP_CLASS, POSITIONER_CLASS } from "./control-classes";
import { Tooltip } from "./tooltip";

export const PANEL_MIN_WIDTH = 360;
export const MAIN_CHAT_MIN_WIDTH = 400;

const KEY_STEP = 16;
/** A pointer that moves less than this makes a click. */
const DRAG_START = 4;

const MENU_HINT = "Press Enter for width options";

type Widths = { shown: number; min: number; max: number };

type Drag = { x: number; from: Widths; width: number | null };

type SidePanelEdgeProps = {
  panelId: string;
  /** The width during a drag, and null when the drag ends. */
  onDrag: (width: number | null) => void;
  /** Called when the edge leaves the page with the focus in its menu. */
  onFocusLost: () => void;
};

/** The edge is a child of the panel, and the panel a child of the container. */
function readWidths(edge: HTMLElement): Widths {
  const panel = edge.parentElement!;
  const container = panel.parentElement!.offsetWidth;
  // The panel is never wider than its container.
  const min = Math.min(PANEL_MIN_WIDTH, container);

  return { shown: panel.offsetWidth, min, max: Math.max(min, container - MAIN_CHAT_MIN_WIDTH) };
}

function limited(width: number, { min, max }: Widths): number {
  return Math.min(max, Math.max(min, width));
}

/** The width that a key asks for, or undefined for a key that does not resize. */
function keyWidth(key: string, { shown, min, max }: Widths): number | undefined {
  switch (key) {
    case "ArrowLeft":
      return shown + KEY_STEP;
    case "ArrowRight":
      return shown - KEY_STEP;
    case "Home":
      return min;
    case "End":
      return max;
    default:
      return undefined;
  }
}

/** The left edge of the side panel: a drag and the arrow keys resize it, and a click or Enter opens the width menu. */
export function SidePanelEdge({ panelId, onDrag, onFocusLost }: SidePanelEdgeProps): ReactNode {
  const edgeId = useId();
  const hintId = useId();
  const edgeRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<Drag | null>(null);
  // The click that ends a drag opens no menu.
  const draggedRef = useRef(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [widths, setWidths] = useState<Widths>({ shown: PANEL_MIN_WIDTH, min: PANEL_MIN_WIDTH, max: PANEL_MIN_WIDTH });
  const setWidth = useSidePanelStore((state) => state.setWidth);

  useFocusLost(edgeRef, onFocusLost, menuOpen);

  useLayoutEffect(() => {
    const edge = edgeRef.current!;
    const panel = edge.parentElement!;
    const observer = new ResizeObserver(() => {
      setWidths(readWidths(edge));
    });
    observer.observe(panel);
    observer.observe(panel.parentElement!);

    return () => {
      observer.disconnect();
    };
  }, []);

  // At a limit the shown width can differ from the saved one, which a resize with no effect must keep.
  function resize(width: number, now: Widths): void {
    const next = limited(width, now);
    if (next !== now.shown) {
      setWidth(next);
    }
  }

  function pressKey(event: KeyboardEvent): void {
    if (event.metaKey || event.ctrlKey || event.altKey) {
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      setMenuOpen(true);
      return;
    }

    const now = readWidths(edgeRef.current!);
    const width = keyWidth(event.key, now);
    if (width !== undefined) {
      event.preventDefault();
      resize(width, now);
    }
  }

  function startDrag(event: PointerEvent): void {
    draggedRef.current = false;
    // macOS treats a Control-click as a right click.
    if (event.button === 0 && !event.ctrlKey) {
      event.currentTarget.setPointerCapture(event.pointerId);
      dragRef.current = { x: event.clientX, from: readWidths(edgeRef.current!), width: null };
    }
  }

  function endDrag(save: boolean): void {
    const drag = dragRef.current;
    dragRef.current = null;
    if (drag?.width == null) {
      return;
    }

    draggedRef.current = true;
    if (save) {
      resize(drag.width, drag.from);
    }
    onDrag(null);
  }

  function moveDrag(event: PointerEvent): void {
    const drag = dragRef.current;
    if (drag === null) {
      return;
    }
    // A native context menu can take the release.
    if (event.buttons === 0) {
      endDrag(true);
      return;
    }

    const moved = drag.x - event.clientX;
    if (drag.width !== null || Math.abs(moved) >= DRAG_START) {
      drag.width = limited(drag.from.shown + moved, drag.from);
      onDrag(drag.width);
    }
  }

  return (
    <>
      <Tooltip content={MENU_HINT} side="right">
        <div
          ref={edgeRef}
          id={edgeId}
          role="separator"
          tabIndex={0}
          aria-orientation="vertical"
          aria-label="Side panel width"
          aria-describedby={hintId}
          aria-controls={panelId}
          aria-valuemin={widths.min}
          aria-valuemax={widths.max}
          aria-valuenow={widths.shown}
          aria-valuetext={`${String(widths.shown)} pixels`}
          onKeyDown={pressKey}
          onPointerDown={startDrag}
          onPointerMove={moveDrag}
          onPointerUp={() => {
            endDrag(true);
          }}
          onPointerCancel={() => {
            endDrag(false);
          }}
          onClick={(event) => {
            setMenuOpen(!draggedRef.current && !event.ctrlKey);
            draggedRef.current = false;
          }}
          // Centred on the border of the panel, which is outside the box that `left` starts from.
          className="absolute inset-y-0 -left-[5px] z-1 w-[9px] cursor-col-resize touch-none outline-hidden select-none after:absolute after:inset-y-0 after:left-[3px] after:w-[3px] hover:after:bg-graphic focus-visible:after:bg-focus"
        />
      </Tooltip>
      <span id={hintId} hidden>{MENU_HINT}</span>
      <Menu.Root highlightItemOnHover={false} open={menuOpen} onOpenChange={setMenuOpen}>
        <Menu.Portal>
          <Menu.Positioner anchor={edgeRef} side="right" align="center" sideOffset={4} className={POSITIONER_CLASS}>
            <Menu.Popup aria-labelledby={edgeId} finalFocus={edgeRef} className={`min-w-40 ${POPUP_CLASS}`}>
              <Menu.Item
                onClick={() => {
                  setWidth(PANEL_MIN_WIDTH);
                }}
                className={MENU_ITEM_CLASS}
              >
                Narrow
              </Menu.Item>
              <Menu.Item
                onClick={() => {
                  setWidth(null);
                }}
                className={MENU_ITEM_CLASS}
              >
                Half
              </Menu.Item>
              <Menu.Item
                onClick={() => {
                  setWidth(readWidths(edgeRef.current!).max);
                }}
                className={MENU_ITEM_CLASS}
              >
                Wide
              </Menu.Item>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </>
  );
}
