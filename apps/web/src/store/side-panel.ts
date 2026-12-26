import { create } from "zustand";
import { chatPlaceText, type ChatPlace } from "../api/queries";
import type { Zoom } from "../lib/picture-zoom";
import { targetKey, type PanelTarget } from "../lib/side-panel-targets";
import { preferenceStorage } from "./storage";

const WIDTH_STORAGE_KEY = "tasma.chats.sidePanelWidth";

export type SidePanelState = {
  /** Never empty. */
  tabs: readonly PanelTarget[];
  /** The `targetKey` of the active tab. */
  active: string;
  open: boolean;
};

/** The edits that the tab of the changes shows. */
export type ChangesFilter = "chat" | "reply";

/** What a tab keeps while its content is not on the page. */
export type TabView = {
  scrollTop?: number;
  scrollLeft?: number;
  /** The zoom of the picture that `scrollTop` and `scrollLeft` belong to. A text has none. */
  zoom?: Zoom | undefined;
  /** The user or a jump chose the source of a file that also has another view: Markdown or an SVG. */
  source?: boolean;
  /** The open state of each comment that the user opened or closed, by comment id. */
  comments?: ReadonlyMap<number, boolean>;
  changes?: ChangesFilter;
  /** The list of changes that `scrollTop` belongs to. */
  topKey?: string;
  /** The last target whose place the tab showed. */
  shownTarget?: PanelTarget | undefined;
};

type SidePanelStore = {
  /** The panel of each main chat that has tabs, by `chatPlaceText`. Never persisted. */
  panels: ReadonlyMap<string, SidePanelState>;
  /** By `viewKey`. Never persisted, and read only with `panelView`: a component must not render for a scroll. */
  views: ReadonlyMap<string, TabView>;
  /** In CSS px, for all chats. `null` is the start width. */
  width: number | null;
  /** Opens the panel on the tab of the target, a new one at the end when the target has none. */
  openTarget: (main: ChatPlace, target: PanelTarget) => void;
  activateTab: (main: ChatPlace, key: string) => void;
  closeTab: (main: ChatPlace, key: string) => void;
  hidePanel: (main: ChatPlace) => void;
  showPanel: (main: ChatPlace) => void;
  /** Does nothing for a tab that the panel does not have: the content of a tab leaves after the close. */
  saveView: (main: ChatPlace, key: string, change: TabView) => void;
  setWidth: (width: number | null) => void;
};

/** The target names a place in its content, which an open tab must show. */
function namesPlace(target: PanelTarget): boolean {
  return (target.kind === "file" && target.line !== undefined)
    || (target.kind === "changes" && target.path !== undefined);
}

function viewKey(main: ChatPlace, key: string): string {
  return `${chatPlaceText(main)} ${key}`;
}

/** The tab that takes the place of a closed one: the next, or the previous when there is no next. */
export function neighborTab(tabs: readonly PanelTarget[], key: string): PanelTarget | undefined {
  const index = tabs.findIndex((tab) => targetKey(tab) === key);

  return tabs[index + 1] ?? tabs[index - 1];
}

// Starts on the defaults and reads nothing: importing a module must not touch
// storage. hydrateSidePanel loads the saved width.
export const useSidePanelStore = create<SidePanelStore>((set) => {
  function change(main: ChatPlace, next: (panel: SidePanelState) => SidePanelState | undefined): void {
    set(({ panels }) => {
      const key = chatPlaceText(main);
      const panel = panels.get(key);
      if (panel === undefined) {
        return {};
      }

      const changed = new Map(panels);
      const after = next(panel);
      if (after === undefined) {
        changed.delete(key);
      } else {
        changed.set(key, after);
      }
      return { panels: changed };
    });
  }

  return {
    panels: new Map(),
    views: new Map(),
    width: null,
    openTarget: (main, target) => {
      set(({ panels }) => {
        const place = chatPlaceText(main);
        const active = targetKey(target);
        const before = panels.get(place)?.tabs ?? [];
        const known = before.some((tab) => targetKey(tab) === active);
        // A copy also for an equal target, so its content sees a new request.
        const placed = known && namesPlace(target)
          ? before.map((tab) => (targetKey(tab) === active ? { ...target } : tab))
          : before;
        const tabs = known ? placed : [...before, target];

        return { panels: new Map(panels).set(place, { tabs, active, open: true }) };
      });
    },
    activateTab: (main, key) => {
      change(main, (panel) => ({ ...panel, active: key }));
    },
    closeTab: (main, key) => {
      change(main, (panel) => {
        const neighbor = neighborTab(panel.tabs, key);

        return neighbor && {
          ...panel,
          tabs: panel.tabs.filter((tab) => targetKey(tab) !== key),
          active: panel.active === key ? targetKey(neighbor) : panel.active,
        };
      });
      set(({ views }) => {
        const kept = new Map(views);
        kept.delete(viewKey(main, key));
        return { views: kept };
      });
    },
    saveView: (main, key, change) => {
      set(({ panels, views }) => {
        if (panels.get(chatPlaceText(main))?.tabs.some((tab) => targetKey(tab) === key) !== true) {
          return {};
        }

        const view = viewKey(main, key);
        return { views: new Map(views).set(view, { ...views.get(view), ...change }) };
      });
    },
    hidePanel: (main) => {
      change(main, (panel) => ({ ...panel, open: false }));
    },
    showPanel: (main) => {
      change(main, (panel) => ({ ...panel, open: true }));
    },
    setWidth: (width) => {
      // A page zoom gives fractions.
      const whole = width === null ? null : Math.round(width);
      preferenceStorage().write(WIDTH_STORAGE_KEY, whole === null ? "" : String(whole));
      set({ width: whole });
    },
  };
});

/** What the tab kept, undefined before its first save. */
export function panelView(main: ChatPlace, key: string): TabView | undefined {
  return useSidePanelStore.getState().views.get(viewKey(main, key));
}

export function hydrateSidePanel(): void {
  const width = Number(preferenceStorage().read(WIDTH_STORAGE_KEY));

  useSidePanelStore.setState({ width: Number.isSafeInteger(width) && width > 0 ? width : null });
}

/** The panel of the main chat, undefined while it has no tabs. */
export function useSidePanel(main: ChatPlace | undefined): SidePanelState | undefined {
  return useSidePanelStore(({ panels }) => (main === undefined ? undefined : panels.get(chatPlaceText(main))));
}

/** The chat of the active tab of an open panel, which is live beside the main chat. */
export function secondChatOf(panel: SidePanelState | undefined): ChatPlace | undefined {
  const target = panel?.open === true ? panel.tabs.find((tab) => targetKey(tab) === panel.active) : undefined;

  return target?.kind === "chat" ? target.chat : undefined;
}

/** The side panel shows beside the main chat. */
export function usePanelOpen(main: ChatPlace | undefined): boolean {
  return useSidePanel(main)?.open === true;
}
