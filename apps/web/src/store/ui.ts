import { useEffect, useEffectEvent, useState } from "react";
import { create } from "zustand";
import { ALL_PROJECTS, boardValue, readBoard, splitList } from "../lib/board";
import { DEFAULT_LINK_SETTINGS, type LinkSettings, readLinkSettings } from "../lib/link-settings";
import type { ChatMove } from "../lib/move-to-chats";
import { THEME_PREFERENCES, type ThemePreference } from "../lib/theme-preference";
import { preferenceStorage } from "./storage";

export { THEME_PREFERENCES };
export type { ThemePreference };

export const THEME_PREFERENCE_LABELS: Record<ThemePreference, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
};

const THEME_STORAGE_KEY = "tasma.theme";
const SIDEBAR_STORAGE_KEY = "tasma.sidebar";
const TASKS_PROJECT_STORAGE_KEY = "tasma.tasks.project";
const CREATE_PROJECT_STORAGE_KEY = "tasma.tasks.createProject";
const CHAT_PROJECT_STORAGE_KEY = "tasma.chats.startProject";
const SKILL_CHECK_STORAGE_KEY = "tasma.setup.skillCheck";
const LINKS_STORAGE_KEY = "tasma.links";

const PROJECT_TAG = /^[A-Z0-9]+$/;

const SIDEBAR_COLLAPSED = "collapsed";
const SIDEBAR_EXPANDED = "expanded";

const SKILL_CHECK_STOPPED = "stopped";

function readSidebarState(stored: string | null): boolean | null {
  if (stored === SIDEBAR_COLLAPSED) {
    return true;
  }
  if (stored === SIDEBAR_EXPANDED) {
    return false;
  }
  return null;
}

function isThemePreference(value: unknown): value is ThemePreference {
  return THEME_PREFERENCES.some((preference) => preference === value);
}

/** The address of a board. */
export type LastBoard = {
  /** The board value of the board's address, as `boardValue` gives it. */
  projects: string;
  /** The `labels` of the board's address, absent while no label is selected. */
  labels?: string;
  /** The `q` of the board's address, absent while the address has none. */
  q?: string;
};

/** The address of the Chats screen. */
export type LastDashboard = { project?: string; q?: string; task?: string; tag?: string; chat?: string; new?: "1" };

/** A board as a card open left it: its address, where it was scrolled, and the card that was opened. */
export type BoardReturn = LastBoard & {
  scrollX: number;
  scrollY: number;
  taskId: string;
};

/**
 * The name a final column is held under in `revealedColumns`: the board value
 * and the column's key from `columnKeys`.
 */
export function revealedColumnKey(board: string, columnKey: string): string {
  return `${board}/${columnKey}`;
}

/**
 * The automatic shrink of the navigation to icons on one visit of the Chats
 * screen: it can come, it came, or the user stopped it with "Expand sidebar".
 */
export type AutoShrink = "ready" | "shrunk" | "stopped";

type UiState = {
  themePreference: ThemePreference;
  setThemePreference: (preference: ThemePreference) => void;
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
  /** Never persisted, and never changes `sidebarCollapsed`. */
  autoShrink: AutoShrink;
  setAutoShrink: (autoShrink: AutoShrink) => void;
  linkSettings: LinkSettings;
  setLinkSettings: (settings: LinkSettings) => void;
  /** The board value of the last board shown: one tag, a comma list of tags, or `all`. */
  lastTasksProject: string | null;
  setLastTasksProject: (board: string) => void;
  /** The tag of the project of the last task created from a board. */
  lastCreateProject: string | null;
  setLastCreateProject: (tag: string) => void;
  /** The tag of the project of the last chat started from the Dashboard. */
  lastChatProject: string | null;
  setLastChatProject: (tag: string) => void;
  /** The chat that a start from the New chat view opens, until the address leaves it. Never persisted. */
  startedChat: StartedChat | null;
  setStartedChat: (started: StartedChat | null) => void;
  /** Reads the words of the started chat and clears them, so they are said once. */
  takeStartedWords: () => string | null;
  /** Never persisted. */
  chatStartWatch: ChatStartWatch | null;
  setChatStartWatch: (watch: ChatStartWatch | null) => void;
  noteChatStartAnswer: (answeredAt: number) => void;
  /** What the next board visit puts back. Never persisted: a reload has no board behind the page. */
  boardReturn: BoardReturn | null;
  /** Whether a board that matches `boardReturn` still has to put itself back. One board visit consumes it. */
  boardRestorePending: boolean;
  setBoardReturn: (record: BoardReturn) => void;
  endBoardRestore: () => void;
  /**
   * The address of the last board shown. A task page's back link leads there
   * while `lastDashboard` is null. Never persisted.
   */
  lastBoard: LastBoard | null;
  /** Also clears `lastDashboard`: the board is then the later of the two list screens. */
  setLastBoard: (board: LastBoard) => void;
  /**
   * The address of the last Chats screen shown, while Chats is the later of
   * Chats and the board, with no key that has no value. A task page's back
   * link leads there. Never persisted.
   */
  lastDashboard: LastDashboard | null;
  setLastDashboard: (address: LastDashboard) => void;
  /** The last move from a task page to the Chats screen, until that screen takes it. Never persisted. */
  chatMove: ChatMove | null;
  setChatMove: (move: ChatMove | null) => void;
  /** The final columns "Show all" has opened, by `revealedColumnKey`. Never persisted: a reload folds them again. */
  revealedColumns: ReadonlySet<string>;
  revealColumn: (board: string, columnKey: string) => void;
  /** A card menu's request to open a task page with its editor open. Never persisted: a reload opens it in reading. */
  editRequest: EditRequest | null;
  requestEdit: (tag: string, id: string) => void;
  /** Reads the request and clears it, so one request opens one editor. */
  takeEditRequest: () => EditRequest | null;
  /**
   * Open modal dialogs. An editor whose write lands behind one moves no focus:
   * the caret would leave the dialog for the page under it. A count rather than
   * a flag, since a page can hold several dialogs and a flag owned by two
   * breaks on the first close.
   */
  modalDialogs: number;
  openModalDialog: () => void;
  closeModalDialog: () => void;
  /** The last focus move a write gave up because a modal dialog stood open. */
  droppedFocus: (() => void) | null;
  dropFocus: (move: () => void) => void;
  /** Reads the dropped move and clears it, so one move runs once. */
  takeDroppedFocus: () => (() => void) | null;
  /** An editor of the task page holds unsaved text, which a restart would lose. */
  unsavedPage: boolean;
  setUnsavedPage: (unsaved: boolean) => void;
  /** The update dialog that is open, if any. */
  updateDialog: UpdateDialog | null;
  openUpdateDialog: (dialog: UpdateDialog) => void;
  closeUpdateDialog: () => void;
  /**
   * Counts the Cmd+F presses on a screen that has a find. A screen reacts to a
   * change after it mounts, never to the value it mounts with.
   */
  findRequest: number;
  requestFind: () => void;
  /** The mounted callers of `useFindRequest`. */
  findTargets: number;
  addFindTarget: () => void;
  removeFindTarget: () => void;
  /** The setup screen no longer opens for a skill it does not find. */
  skillCheckStopped: boolean;
  setSkillCheckStopped: (stopped: boolean) => void;
  /** What the app says after focus is on the page that the setup screen closed to. Never persisted. */
  arrivalWords: string | null;
  setArrivalWords: (words: string) => void;
  /** Reads the words and clears them, so they are said once. */
  takeArrivalWords: () => string | null;
  /** A key went down in the page since it loaded, other than a key with Cmd, Option or Control. Never persisted. */
  keyPressed: boolean;
  noteKeyPress: () => void;
};

export type EditRequest = { tag: string; id: string };

/**
 * `focus`: the chat takes the focus when its composer shows.
 * `words`: what announces the start, `null` after one speaker said them.
 */
export type StartedChat = { tag: string; chat: number; focus: boolean; words: string | null };

/**
 * The start in progress of a project chat, for the announcements of the list.
 * `snapshot` holds the `chatKey` of each chat of the tag that the list knew at
 * Send, and `answeredAt` the time of the answer.
 */
export type ChatStartWatch = { tag: string; snapshot: ReadonlySet<string>; answeredAt: number | null };

/**
 * One of the three update dialogs, and where focus goes when it closes: the
 * sidebar item that opened it, or `null` for where focus was when it opened.
 */
export type UpdateDialog = { kind: "update" | "restart" | "failure"; returnTo: HTMLElement | null };

// Starts on the defaults and reads nothing: importing a module must not touch
// storage. hydrateUiStore loads the persisted values.
export const useUiStore = create<UiState>((set, get) => ({
  themePreference: "system",
  setThemePreference: (preference) => {
    preferenceStorage().write(THEME_STORAGE_KEY, preference);
    set({ themePreference: preference });
  },
  sidebarCollapsed: false,
  setSidebarCollapsed: (collapsed) => {
    preferenceStorage().write(SIDEBAR_STORAGE_KEY, collapsed ? SIDEBAR_COLLAPSED : SIDEBAR_EXPANDED);
    set({ sidebarCollapsed: collapsed });
  },
  autoShrink: "ready",
  setAutoShrink: (autoShrink) => {
    set({ autoShrink });
  },
  linkSettings: DEFAULT_LINK_SETTINGS,
  setLinkSettings: (settings) => {
    preferenceStorage().write(LINKS_STORAGE_KEY, JSON.stringify(settings));
    set({ linkSettings: settings });
  },
  lastTasksProject: null,
  setLastTasksProject: (board) => {
    preferenceStorage().write(TASKS_PROJECT_STORAGE_KEY, board);
    set({ lastTasksProject: board });
  },
  lastCreateProject: null,
  setLastCreateProject: (tag) => {
    preferenceStorage().write(CREATE_PROJECT_STORAGE_KEY, tag);
    set({ lastCreateProject: tag });
  },
  lastChatProject: null,
  setLastChatProject: (tag) => {
    preferenceStorage().write(CHAT_PROJECT_STORAGE_KEY, tag);
    set({ lastChatProject: tag });
  },
  startedChat: null,
  setStartedChat: (started) => {
    set({ startedChat: started });
  },
  takeStartedWords: () => {
    const started = get().startedChat;
    if (started === null) {
      return null;
    }

    set({ startedChat: { ...started, words: null } });
    return started.words;
  },
  chatStartWatch: null,
  setChatStartWatch: (watch) => {
    set({ chatStartWatch: watch });
  },
  noteChatStartAnswer: (answeredAt) => {
    set(({ chatStartWatch }) => ({ chatStartWatch: chatStartWatch && { ...chatStartWatch, answeredAt } }));
  },
  boardReturn: null,
  boardRestorePending: false,
  setBoardReturn: (record) => {
    set({ boardReturn: record, boardRestorePending: true });
  },
  endBoardRestore: () => {
    set({ boardRestorePending: false });
  },
  lastBoard: null,
  setLastBoard: (board) => {
    set({ lastBoard: board, lastDashboard: null });
  },
  lastDashboard: null,
  setLastDashboard: (address) => {
    set({ lastDashboard: address });
  },
  chatMove: null,
  setChatMove: (move) => {
    set({ chatMove: move });
  },
  revealedColumns: new Set<string>(),
  revealColumn: (board, columnKey) => {
    set(({ revealedColumns }) => ({
      revealedColumns: new Set(revealedColumns).add(revealedColumnKey(board, columnKey)),
    }));
  },
  editRequest: null,
  requestEdit: (tag, id) => {
    set({ editRequest: { tag, id } });
  },
  takeEditRequest: () => {
    const request = get().editRequest;
    if (request !== null) {
      set({ editRequest: null });
    }

    return request;
  },
  modalDialogs: 0,
  openModalDialog: () => {
    set((state) => ({ modalDialogs: state.modalDialogs + 1 }));
  },
  closeModalDialog: () => {
    // Floored: one unmatched close would otherwise leave the count negative,
    // which reads as "no dialog is open" for the rest of the session.
    set((state) => ({ modalDialogs: Math.max(0, state.modalDialogs - 1) }));
  },
  droppedFocus: null,
  dropFocus: (move) => {
    set({ droppedFocus: move });
  },
  takeDroppedFocus: () => {
    const move = get().droppedFocus;
    if (move !== null) {
      set({ droppedFocus: null });
    }

    return move;
  },
  unsavedPage: false,
  setUnsavedPage: (unsaved) => {
    set({ unsavedPage: unsaved });
  },
  updateDialog: null,
  openUpdateDialog: (dialog) => {
    set({ updateDialog: dialog });
  },
  closeUpdateDialog: () => {
    set({ updateDialog: null });
  },
  findRequest: 0,
  requestFind: () => {
    set((state) => ({ findRequest: state.findRequest + 1 }));
  },
  findTargets: 0,
  addFindTarget: () => {
    set((state) => ({ findTargets: state.findTargets + 1 }));
  },
  removeFindTarget: () => {
    set((state) => ({ findTargets: Math.max(0, state.findTargets - 1) }));
  },
  skillCheckStopped: false,
  setSkillCheckStopped: (stopped) => {
    preferenceStorage().write(SKILL_CHECK_STORAGE_KEY, stopped ? SKILL_CHECK_STOPPED : "");
    set({ skillCheckStopped: stopped });
  },
  arrivalWords: null,
  setArrivalWords: (words) => {
    set({ arrivalWords: words });
  },
  takeArrivalWords: () => {
    const words = get().arrivalWords;
    if (words !== null) {
      set({ arrivalWords: null });
    }

    return words;
  },
  keyPressed: false,
  noteKeyPress: () => {
    set({ keyPressed: true });
  },
}));

/** Runs `onRequest` after each Cmd+F press that comes after the caller mounts. */
export function useFindRequest(onRequest: () => void): void {
  const request = useUiStore((state) => state.findRequest);
  const [requestAtMount] = useState(request);
  const run = useEffectEvent(onRequest);

  useEffect(() => {
    useUiStore.getState().addFindTarget();

    return () => {
      useUiStore.getState().removeFindTarget();
    };
  }, []);

  useEffect(() => {
    if (request !== requestAtMount) {
      run();
    }
  }, [request, requestAtMount]);
}

/** Counts a dialog while it is open. */
export function useModalDialog(open: boolean): void {
  useEffect(() => {
    if (!open) {
      return;
    }

    useUiStore.getState().openModalDialog();

    return () => {
      useUiStore.getState().closeModalDialog();
    };
  }, [open]);
}

export type HydratedUi = {
  themePreference: ThemePreference;
  sidebarCollapsed: boolean;
  lastTasksProject: string | null;
  lastCreateProject: string | null;
  lastChatProject: string | null;
  skillCheckStopped: boolean;
  linkSettings: LinkSettings;
};

function readStoredLinks(stored: string | null): LinkSettings {
  if (stored === null) {
    return DEFAULT_LINK_SETTINGS;
  }

  try {
    return readLinkSettings(JSON.parse(stored));
  } catch {
    return DEFAULT_LINK_SETTINGS;
  }
}

function readStoredBoard(stored: string | null): string | null {
  const value = stored ?? "";
  const parts = splitList(value);

  if (parts.length === 0 || !parts.every((part) => part === ALL_PROJECTS || PROJECT_TAG.test(part))) {
    return null;
  }
  return boardValue(readBoard(value));
}

function readStoredTag(stored: string | null): string | null {
  return stored !== null && PROJECT_TAG.test(stored) ? stored : null;
}

export function hydrateUiStore(): HydratedUi {
  const stored = preferenceStorage().read(THEME_STORAGE_KEY);
  const themePreference = isThemePreference(stored) ? stored : "system";
  const sidebarCollapsed = readSidebarState(preferenceStorage().read(SIDEBAR_STORAGE_KEY)) ?? false;
  const lastTasksProject = readStoredBoard(preferenceStorage().read(TASKS_PROJECT_STORAGE_KEY));
  const lastCreateProject = readStoredTag(preferenceStorage().read(CREATE_PROJECT_STORAGE_KEY));
  const lastChatProject = readStoredTag(preferenceStorage().read(CHAT_PROJECT_STORAGE_KEY));
  const skillCheckStopped = preferenceStorage().read(SKILL_CHECK_STORAGE_KEY) === SKILL_CHECK_STOPPED;
  const linkSettings = readStoredLinks(preferenceStorage().read(LINKS_STORAGE_KEY));
  const hydrated = {
    themePreference,
    sidebarCollapsed,
    lastTasksProject,
    lastCreateProject,
    lastChatProject,
    skillCheckStopped,
    linkSettings,
  };

  useUiStore.setState(hydrated);
  return hydrated;
}
