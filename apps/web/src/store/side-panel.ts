import { create } from "zustand";
import { chatPlaceText, type ChatPlace } from "../api/queries";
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

type SidePanelStore = {
  /** The panel of each main chat that has tabs, by `chatPlaceText`. Never persisted. */
  panels: ReadonlyMap<string, SidePanelState>;
  /** In CSS px, for all chats. `null` is the start width. */
  width: number | null;
  /** Opens the panel on the tab of the target, a new one at the end when the target has none. */
  openTarget: (main: ChatPlace, target: PanelTarget) => void;
  activateTab: (main: ChatPlace, key: string) => void;
  closeTab: (main: ChatPlace, key: string) => void;
  hidePanel: (main: ChatPlace) => void;
  showPanel: (main: ChatPlace) => void;
  setWidth: (width: number | null) => void;
};

/** The target names a place in its content, which an open tab must show. */
function namesPlace(target: PanelTarget): boolean {
  return (target.kind === "file" && target.line !== undefined)
    || (target.kind === "changes" && target.path !== undefined);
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

export function hydrateSidePanel(): void {
  const width = Number(preferenceStorage().read(WIDTH_STORAGE_KEY));

  useSidePanelStore.setState({ width: Number.isSafeInteger(width) && width > 0 ? width : null });
}

/** The panel of the main chat, undefined while it has no tabs. */
export function useSidePanel(main: ChatPlace | undefined): SidePanelState | undefined {
  return useSidePanelStore(({ panels }) => (main === undefined ? undefined : panels.get(chatPlaceText(main))));
}

/** The side panel shows beside the main chat. */
export function usePanelOpen(main: ChatPlace | undefined): boolean {
  return useSidePanel(main)?.open === true;
}
