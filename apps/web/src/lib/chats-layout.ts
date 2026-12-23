import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { useUiStore, type AutoShrink } from "../store/ui";

export const PANEL_MIN_WIDTH = 360;
export const MAIN_CHAT_MIN_WIDTH = 400;

/** The line of the page frame between the navigation and the screen. */
const FRAME_WIDTH = 1;

const PAIR_WIDTH = MAIN_CHAT_MIN_WIDTH + PANEL_MIN_WIDTH + FRAME_WIDTH;

/** In rem, as the classes of the columns. */
const ICONS_REM = 4;
const WIDE_REM = 15;
const LIST_REM = 18;

/** Which columns fit in the window beside the navigation. */
type Fits = {
  /** The list, the main chat and the panel. */
  all: boolean;
  /** The main chat and the panel. */
  pair: boolean;
};

export type WindowLimits = {
  /** At least the `lg` breakpoint of the theme. */
  large: boolean;
  /** Beside the navigation as icons. */
  icons: Fits;
  /** Beside the wide navigation. */
  wide: Fits;
};

export type ChatsLayout = {
  /** The navigation shows as icons. */
  collapsed: boolean;
  /** The list shows beside the chat side. */
  listBeside: boolean;
  /** The side panel covers the main chat. */
  covered: boolean;
};

/** The state that an open panel gives the automatic shrink of the navigation. */
export function nextAutoShrink({ wide }: WindowLimits, panelOpen: boolean, autoShrink: AutoShrink): AutoShrink {
  return autoShrink === "ready" && panelOpen && !wide.all ? "shrunk" : autoShrink;
}

export function chatsLayout(
  limits: WindowLimits,
  panelOpen: boolean,
  sidebarCollapsed: boolean,
  autoShrink: AutoShrink,
): ChatsLayout {
  const collapsed = sidebarCollapsed || nextAutoShrink(limits, panelOpen, autoShrink) === "shrunk";
  const fits = collapsed ? limits.icons : limits.wide;

  return {
    collapsed,
    listBeside: limits.large && (!panelOpen || fits.all),
    covered: panelOpen && !fits.pair,
  };
}

// Media queries and not a measure: the navigation has a width transition, and a measure during it gives a wrong answer.
function minWidth(rem: number, px: number) {
  const media = `(min-width: calc(${String(rem)}rem + ${String(px)}px))`;

  return {
    subscribe: (onChange: () => void) => {
      const query = window.matchMedia(media);
      query.addEventListener("change", onChange);
      return () => {
        query.removeEventListener("change", onChange);
      };
    },
    read: () => window.matchMedia(media).matches,
  };
}

const LARGE = minWidth(64, 0);
const ICONS_ALL = minWidth(ICONS_REM + LIST_REM, PAIR_WIDTH);
const ICONS_PAIR = minWidth(ICONS_REM, PAIR_WIDTH);
const WIDE_ALL = minWidth(WIDE_REM + LIST_REM, PAIR_WIDTH);
const WIDE_PAIR = minWidth(WIDE_REM, PAIR_WIDTH);

function useMinWidth({ subscribe, read }: ReturnType<typeof minWidth>): boolean {
  return useSyncExternalStore(subscribe, read);
}

/** The columns of the Chats screen, which owns the automatic shrink of the navigation while it is on the page. */
export function useChatsLayout(panelOpen: boolean): ChatsLayout {
  const limits: WindowLimits = {
    large: useMinWidth(LARGE),
    icons: { all: useMinWidth(ICONS_ALL), pair: useMinWidth(ICONS_PAIR) },
    wide: { all: useMinWidth(WIDE_ALL), pair: useMinWidth(WIDE_PAIR) },
  };
  const sidebarCollapsed = useUiStore((state) => state.sidebarCollapsed);
  const autoShrink = useUiStore((state) => state.autoShrink);
  const setAutoShrink = useUiStore((state) => state.setAutoShrink);
  const next = nextAutoShrink(limits, panelOpen, autoShrink);

  // Before the paint, so the sidebar shrinks in the frame of the new columns.
  useLayoutEffect(() => {
    setAutoShrink(next);
  }, [next, setAutoShrink]);

  // Not a layout effect: a Suspense fallback runs the cleanup of those while the screen stays.
  useEffect(() => () => {
    setAutoShrink("ready");
  }, [setAutoShrink]);

  return chatsLayout(limits, panelOpen, sidebarCollapsed, autoShrink);
}
