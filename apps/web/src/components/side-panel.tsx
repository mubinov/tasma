import { Tabs } from "@base-ui/react/tabs";
import { useId, useLayoutEffect, useRef, useState, type ComponentType, type ReactNode, type RefObject } from "react";
import type { ChatPlace } from "../api/queries";
import { MAIN_CHAT_MIN_WIDTH, PANEL_MIN_WIDTH } from "../lib/chats-layout";
import { activeTab, focusTab, SIDE_PANEL_MARK } from "../lib/focus-in-view";
import { SidebarSimpleIcon, XIcon } from "../lib/icons";
import { targetKey, targetTitle, type PanelTarget } from "../lib/side-panel-targets";
import { focusDropped, useFocusLost } from "../lib/use-focus-lost";
import { usePendingFocus } from "../lib/use-pending-focus";
import { neighborTab, useSidePanelStore, type SidePanelState } from "../store/side-panel";
import { ICON_BUTTON_CLASS } from "./control-classes";
import { SidePanelEdge } from "./side-panel-edge";
import { PANEL_KINDS, type PanelContentProps } from "./side-panel-kinds";
import { Tooltip } from "./tooltip";

type SidePanelProps = {
  main: ChatPlace;
  panel: SidePanelState;
  /** The panel fills its container, over the main chat, and has no edge. */
  covers: boolean;
  /** Where the caller finds the active tab. */
  panelRef: RefObject<HTMLElement | null>;
  /** Hide, or the close of the last tab, takes the panel away. */
  onLeave: () => void;
  /** The panel left the page with the focus inside it. */
  onFocusLost: () => void;
};

/** The tabs of the main chat, at its right or over it. The caller gives it a key of the main chat. */
export function SidePanel({ main, panel, covers, panelRef, onLeave, onFocusLost }: SidePanelProps): ReactNode {
  const { tabs, active } = panel;
  const panelId = useId();
  const pendingFocus = usePendingFocus();
  const [dragWidth, setDragWidth] = useState<number | null>(null);
  const savedWidth = useSidePanelStore((state) => state.width);
  const activateTab = useSidePanelStore((state) => state.activateTab);
  const closeTab = useSidePanelStore((state) => state.closeTab);
  const hidePanel = useSidePanelStore((state) => state.hidePanel);
  const width = dragWidth ?? savedWidth;

  // The edge leaves in the middle of a drag, and does not end it.
  if (covers && dragWidth !== null) {
    setDragWidth(null);
  }

  useFocusLost(panelRef, onFocusLost);

  useLayoutEffect(() => {
    // The item, with its close button.
    activeTab(panelRef.current!).parentElement!.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [panelRef, active]);

  function close(key: string): void {
    const neighbor = neighborTab(tabs, key);

    if (neighbor === undefined) {
      onLeave();
    } else {
      const id = tabId(panelId, neighbor);
      pendingFocus(() => {
        focusTab(document.getElementById(id)!);
      });
    }
    closeTab(main, key);
  }

  return (
    <section
      ref={panelRef}
      id={panelId}
      aria-label="Side panel"
      {...SIDE_PANEL_MARK}
      style={covers
        ? undefined
        : { width: `clamp(${String(PANEL_MIN_WIDTH)}px, ${width === null ? "50%" : `${String(width)}px`}, 100% - ${String(MAIN_CHAT_MIN_WIDTH)}px)` }}
      className={`isolate bg-surface ${covers ? "absolute inset-0" : "relative max-w-full shrink-0 border-l border-line"}`}
    >
      {!covers && <SidePanelEdge panelId={panelId} onDrag={setDragWidth} onFocusLost={onFocusLost} />}
      <Tabs.Root
        value={active}
        onValueChange={(key: string) => {
          activateTab(main, key);
        }}
        className="flex h-full flex-col"
      >
        <div className="flex h-10 shrink-0 items-stretch border-b border-line bg-surface-2 pl-3">
          <Tabs.List aria-label="Side panel tabs" className="relative flex min-w-0 flex-1 overflow-x-auto [scrollbar-width:thin]">
            {tabs.map((target) => {
              const key = targetKey(target);

              return (
                <PanelTab
                  key={key}
                  id={tabId(panelId, target)}
                  main={main}
                  target={target}
                  onClose={() => {
                    close(key);
                  }}
                />
              );
            })}
          </Tabs.List>
          <Tooltip content="Hide side panel">
            <button
              type="button"
              aria-label="Hide side panel"
              onClick={() => {
                onLeave();
                hidePanel(main);
              }}
              className={`mx-1 shrink-0 self-center ${ICON_BUTTON_CLASS}`}
            >
              <SidebarSimpleIcon size={16} aria-hidden="true" className="-scale-x-100" />
            </button>
          </Tooltip>
        </div>
        <PanelContent
          key={active}
          main={main}
          target={tabs.find((tab) => targetKey(tab) === active)!}
          onFocusLost={() => {
            pendingFocus(() => {
              if (focusDropped()) {
                focusTab(activeTab(panelRef.current!));
              }
            });
          }}
        />
      </Tabs.Root>
    </section>
  );
}

/** The panel names itself with this id in `aria-labelledby`, where a space separates two ids. */
function tabId(panelId: string, target: PanelTarget): string {
  return `${panelId}-${encodeURIComponent(targetKey(target))}`;
}

const CLOSE_HINT = "Press Delete to close";

type PanelTabProps = { id: string; main: ChatPlace; target: PanelTarget; onClose: () => void };

/** A tab list can hold only tabs, so the close button is not in the accessibility tree. Delete is its key. */
function PanelTab({ id, main, target, onClose }: PanelTabProps): ReactNode {
  const hintId = useId();
  const title = targetTitle(target, main);
  const path = target.kind === "file" ? target.path : null;

  return (
    <div
      role="presentation"
      className="flex max-w-52 min-w-28 items-center gap-1 border-t-2 border-r border-t-transparent border-r-line pr-1 text-subtle has-aria-selected:border-t-text has-aria-selected:bg-surface has-aria-selected:text-text"
    >
      <Tooltip
        content={(
          <>
            <div>{path ?? title}</div>
            <div className="text-subtle">{CLOSE_HINT}</div>
          </>
        )}
      >
        <Tabs.Tab
          id={id}
          value={targetKey(target)}
          aria-describedby={hintId}
          aria-keyshortcuts="Delete"
          onKeyDown={(event) => {
            if (event.key === "Delete" || event.key === "Backspace") {
              event.preventDefault();
              onClose();
            }
          }}
          className="h-full min-w-0 flex-1 truncate pb-0.5 pl-2.5 text-left text-xs-plus focus-visible:-outline-offset-2 aria-selected:font-semibold"
        >
          {title}
        </Tabs.Tab>
      </Tooltip>
      <span id={hintId} hidden>{`${path === null ? "" : `${path}. `}${CLOSE_HINT}`}</span>
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        // A press must not focus an element that the accessibility tree does not have.
        onMouseDown={(event) => {
          event.preventDefault();
        }}
        onClick={onClose}
        className="inline-flex size-6 shrink-0 items-center justify-center rounded-control text-dim hover:bg-line hover:text-text"
      >
        <XIcon size={12} />
      </button>
    </div>
  );
}

type PanelContentFrameProps = PanelContentProps & { onFocusLost: () => void };

function PanelContent({ main, target, onFocusLost }: PanelContentFrameProps): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  // The key of the map is the kind of the target, which the type of the lookup loses.
  const Content = PANEL_KINDS[target.kind] as ComponentType<PanelContentProps> | undefined;

  useFocusLost(ref, onFocusLost);

  return (
    <Tabs.Panel ref={ref} value={targetKey(target)} className="min-h-0 flex-1 overflow-auto focus-visible:-outline-offset-2">
      {Content !== undefined && <Content main={main} target={target} />}
    </Tabs.Panel>
  );
}
