import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_LINK_SETTINGS } from "../../src/lib/link-settings";
import { browserPreferenceStorage, setPreferenceStorage } from "../../src/store/storage";
import {
  hydrateUiStore,
  revealedColumnKey,
  THEME_PREFERENCE_LABELS,
  THEME_PREFERENCES,
  useFindRequest,
  useUiStore,
} from "../../src/store/ui";

const THEME_KEY = "tasma.theme";
const SIDEBAR_KEY = "tasma.sidebar";
const TASKS_PROJECT_KEY = "tasma.tasks.project";
const CREATE_PROJECT_KEY = "tasma.tasks.createProject";
const SKILL_CHECK_KEY = "tasma.setup.skillCheck";
const CHAT_PROJECT_KEY = "tasma.chats.startProject";
const LINKS_KEY = "tasma.links";

beforeEach(() => {
  window.localStorage.clear();
  setPreferenceStorage(browserPreferenceStorage);
  useUiStore.setState({
    themePreference: "system",
    linkSettings: DEFAULT_LINK_SETTINGS,
    sidebarCollapsed: false,
    lastTasksProject: null,
    lastCreateProject: null,
    skillCheckStopped: false,
    arrivalWords: null,
    boardReturn: null,
    boardRestorePending: false,
    lastBoard: null,
    lastDashboard: null,
    revealedColumns: new Set(),
    editRequest: null,
    startedChat: null,
    chatStartWatch: null,
  });
});

describe("the project of the last new chat", () => {
  it("is stored and hydrated", () => {
    useUiStore.getState().setLastChatProject("SAGA");

    expect(window.localStorage.getItem(CHAT_PROJECT_KEY)).toBe("SAGA");
    useUiStore.setState({ lastChatProject: null });
    expect(hydrateUiStore().lastChatProject).toBe("SAGA");
    expect(useUiStore.getState().lastChatProject).toBe("SAGA");
  });

  it("drops a stored value that is not a tag", () => {
    window.localStorage.setItem(CHAT_PROJECT_KEY, "not a tag");

    expect(hydrateUiStore().lastChatProject).toBeNull();
  });
});

describe("the link settings", () => {
  const SETTINGS = {
    browser: "com.example.browser",
    devBrowser: "com.example.dev-browser",
    devDomains: ["example.test"],
    fileApp: "com.example.editor",
  };

  it("start on the defaults", () => {
    expect(useUiStore.getInitialState().linkSettings).toEqual(DEFAULT_LINK_SETTINGS);
  });

  it("are stored under their own key and hydrated", () => {
    useUiStore.getState().setLinkSettings(SETTINGS);

    expect(useUiStore.getState().linkSettings).toEqual(SETTINGS);
    expect(window.localStorage.getItem(LINKS_KEY)).toBe(JSON.stringify(SETTINGS));
    useUiStore.setState({ linkSettings: DEFAULT_LINK_SETTINGS });
    expect(hydrateUiStore().linkSettings).toEqual(SETTINGS);
    expect(useUiStore.getState().linkSettings).toEqual(SETTINGS);
  });

  it("hydrate to the defaults when nothing is stored", () => {
    expect(hydrateUiStore().linkSettings).toEqual(DEFAULT_LINK_SETTINGS);
  });

  it("hydrate to the defaults from stored text that is not JSON", () => {
    window.localStorage.setItem(LINKS_KEY, "{browser");

    expect(hydrateUiStore().linkSettings).toEqual(DEFAULT_LINK_SETTINGS);
  });

  it("keep the other fields when one stored field is invalid", () => {
    window.localStorage.setItem(LINKS_KEY, JSON.stringify({ ...SETTINGS, devDomains: "example.test" }));

    expect(hydrateUiStore().linkSettings).toEqual({ ...SETTINGS, devDomains: [] });
  });
});

describe("the started chat", () => {
  const STARTED = { tag: "SAGA", chat: 5, focus: false, words: "Chat 5 of SAGA started." };

  it("gives its words one time and stays", () => {
    useUiStore.getState().setStartedChat(STARTED);

    expect(useUiStore.getState().takeStartedWords()).toBe("Chat 5 of SAGA started.");
    expect(useUiStore.getState().takeStartedWords()).toBeNull();
    expect(useUiStore.getState().startedChat).toEqual({ ...STARTED, words: null });
  });

  it("gives no words when no chat started", () => {
    expect(useUiStore.getState().takeStartedWords()).toBeNull();
  });
});

describe("the watch of a chat start", () => {
  it("records the time of the answer", () => {
    useUiStore.getState().setChatStartWatch({ tag: "SAGA", snapshot: new Set(["SAGA/1"]), answeredAt: null });

    useUiStore.getState().noteChatStartAnswer(1234);

    expect(useUiStore.getState().chatStartWatch).toEqual({ tag: "SAGA", snapshot: new Set(["SAGA/1"]), answeredAt: 1234 });
  });

  it("records nothing with no watch", () => {
    useUiStore.getState().noteChatStartAnswer(1234);

    expect(useUiStore.getState().chatStartWatch).toBeNull();
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the ui store", () => {
  it("starts on the defaults without reading storage", () => {
    window.localStorage.setItem(THEME_KEY, "light");
    window.localStorage.setItem(SIDEBAR_KEY, "collapsed");

    expect(useUiStore.getState().themePreference).toBe("system");
    expect(useUiStore.getState().sidebarCollapsed).toBe(false);
  });

  it("hydrates from a stored preference", () => {
    window.localStorage.setItem(THEME_KEY, "light");
    expect(hydrateUiStore().themePreference).toBe("light");
    expect(useUiStore.getState().themePreference).toBe("light");
  });

  it("hydrates to the default when nothing is stored", () => {
    expect(hydrateUiStore().themePreference).toBe("system");
  });

  it("ignores a stored value that is not a preference", () => {
    window.localStorage.setItem(THEME_KEY, "sepia");
    expect(hydrateUiStore().themePreference).toBe("system");
  });

  it("hydrates to the default when storage cannot be read", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new Error("storage is not available on this origin");
    });

    expect(hydrateUiStore()).toEqual({
      themePreference: "system",
      sidebarCollapsed: false,
      lastTasksProject: null,
      lastCreateProject: null,
      lastChatProject: null,
      skillCheckStopped: false,
      linkSettings: DEFAULT_LINK_SETTINGS,
    });
  });

  it("persists a new preference", () => {
    useUiStore.getState().setThemePreference("dark");
    expect(useUiStore.getState().themePreference).toBe("dark");
    expect(window.localStorage.getItem(THEME_KEY)).toBe("dark");
  });

  it("applies a new preference even when storage cannot be written", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage is not available on this origin");
    });

    useUiStore.getState().setThemePreference("dark");
    expect(useUiStore.getState().themePreference).toBe("dark");
  });

  it("goes through an injected storage instead of the browser's", () => {
    const written: [string, string][] = [];
    setPreferenceStorage({
      read: (key) => (key === THEME_KEY ? "dark" : "collapsed"),
      write: (key, value) => void written.push([key, value]),
    });

    expect(hydrateUiStore()).toEqual({
      themePreference: "dark",
      sidebarCollapsed: true,
      lastTasksProject: null,
      lastCreateProject: null,
      lastChatProject: null,
      skillCheckStopped: false,
      linkSettings: DEFAULT_LINK_SETTINGS,
    });
    useUiStore.getState().setThemePreference("light");
    useUiStore.getState().setSidebarCollapsed(false);

    expect(written).toEqual([[THEME_KEY, "light"], [SIDEBAR_KEY, "expanded"]]);
    expect(window.localStorage.getItem(THEME_KEY)).toBeNull();
  });
});

/*
 * The collapse state has no <html> artifact the way the theme does, so the
 * no-flash guarantee cannot be asserted from a rendered tree: by the time a
 * mount settles, a store hydrated before render and one hydrated from an effect
 * produce the same DOM. It is proved here instead — hydrateUiStore returns the
 * persisted value with no render involved.
 */
describe("the sidebar collapse state", () => {
  it("hydrates a stored collapsed state synchronously", () => {
    window.localStorage.setItem(SIDEBAR_KEY, "collapsed");

    expect(hydrateUiStore().sidebarCollapsed).toBe(true);
    expect(useUiStore.getState().sidebarCollapsed).toBe(true);
  });

  it("hydrates to expanded when nothing is stored", () => {
    expect(hydrateUiStore().sidebarCollapsed).toBe(false);
  });

  it("hydrates a stored expanded state", () => {
    window.localStorage.setItem(SIDEBAR_KEY, "expanded");

    useUiStore.setState({ sidebarCollapsed: true });
    expect(hydrateUiStore().sidebarCollapsed).toBe(false);
  });

  // The value is self-describing rather than a serialised boolean, so an
  // unrecognised one is told apart from "expanded" and falls back to it.
  it("ignores a stored value that names no state", () => {
    window.localStorage.setItem(SIDEBAR_KEY, "true");
    expect(hydrateUiStore().sidebarCollapsed).toBe(false);
  });

  it("persists both states under their own key", () => {
    useUiStore.getState().setSidebarCollapsed(true);
    expect(useUiStore.getState().sidebarCollapsed).toBe(true);
    expect(window.localStorage.getItem(SIDEBAR_KEY)).toBe("collapsed");

    useUiStore.getState().setSidebarCollapsed(false);
    expect(useUiStore.getState().sidebarCollapsed).toBe(false);
    expect(window.localStorage.getItem(SIDEBAR_KEY)).toBe("expanded");
    expect(window.localStorage.getItem(THEME_KEY)).toBeNull();
  });

  it("applies a new state even when storage cannot be written", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new Error("storage is not available on this origin");
    });

    useUiStore.getState().setSidebarCollapsed(true);
    expect(useUiStore.getState().sidebarCollapsed).toBe(true);
  });
});

describe("the projects of the last board", () => {
  it("starts on null", () => {
    expect(hydrateUiStore().lastTasksProject).toBeNull();
    expect(useUiStore.getState().lastTasksProject).toBeNull();
  });

  it("persists the board value under its own key and hydrates it back", () => {
    useUiStore.getState().setLastTasksProject("DELTA,SAGA");
    expect(useUiStore.getState().lastTasksProject).toBe("DELTA,SAGA");
    expect(window.localStorage.getItem(TASKS_PROJECT_KEY)).toBe("DELTA,SAGA");

    useUiStore.setState({ lastTasksProject: null });
    expect(hydrateUiStore().lastTasksProject).toBe("DELTA,SAGA");
    expect(useUiStore.getState().lastTasksProject).toBe("DELTA,SAGA");
  });

  it.each([
    { stored: "SAGA", hydrated: "SAGA" },
    { stored: "SAGA,", hydrated: "SAGA" },
    { stored: "DELTA,SAGA", hydrated: "DELTA,SAGA" },
    { stored: "SAGA,DELTA", hydrated: "DELTA,SAGA" },
    { stored: "all", hydrated: "all" },
    { stored: "SAGA,all", hydrated: "all" },
  ])("hydrates the stored value $stored as $hydrated", ({ stored, hydrated }) => {
    window.localStorage.setItem(TASKS_PROJECT_KEY, stored);

    expect(hydrateUiStore().lastTasksProject).toBe(hydrated);
  });

  it.each([
    { stored: "saga" },
    { stored: "" },
    { stored: "SAGA-1" },
    { stored: "../SAGA" },
    { stored: "SAGA,saga" },
    { stored: "," },
  ])(
    "hydrates the stored value \"$stored\", which is no board, as null",
    ({ stored }) => {
      window.localStorage.setItem(TASKS_PROJECT_KEY, stored);

      expect(hydrateUiStore().lastTasksProject).toBeNull();
    },
  );
});

describe("the project of the last create", () => {
  it("starts on null", () => {
    expect(hydrateUiStore().lastCreateProject).toBeNull();
    expect(useUiStore.getState().lastCreateProject).toBeNull();
  });

  it("persists the tag under its own key and hydrates it back", () => {
    useUiStore.getState().setLastCreateProject("SAGA");
    expect(useUiStore.getState().lastCreateProject).toBe("SAGA");
    expect(window.localStorage.getItem(CREATE_PROJECT_KEY)).toBe("SAGA");
    expect(window.localStorage.getItem(TASKS_PROJECT_KEY)).toBeNull();

    useUiStore.setState({ lastCreateProject: null });
    expect(hydrateUiStore().lastCreateProject).toBe("SAGA");
    expect(useUiStore.getState().lastCreateProject).toBe("SAGA");
  });

  it.each([{ stored: "saga" }, { stored: "" }, { stored: "SAGA-1" }, { stored: "DELTA,SAGA" }, { stored: "all" }])(
    "hydrates the stored value \"$stored\", which is no tag, as null",
    ({ stored }) => {
      window.localStorage.setItem(CREATE_PROJECT_KEY, stored);

      expect(hydrateUiStore().lastCreateProject).toBeNull();
    },
  );
});

describe("the preference list", () => {
  it("labels every preference exactly once", () => {
    expect(Object.keys(THEME_PREFERENCE_LABELS).sort()).toEqual([...THEME_PREFERENCES].sort());
  });
});

describe("the restore a card open asks for", () => {
  const RECORD = { projects: "SAGA", labels: "web,infra", scrollX: 40, scrollY: 1200, taskId: "SAGA-7" };

  it("starts on null, with no restore to make", () => {
    expect(useUiStore.getState().boardReturn).toBeNull();
    expect(useUiStore.getState().boardRestorePending).toBe(false);
  });

  it("keeps the record when the restore it asked for is over", () => {
    useUiStore.getState().setBoardReturn(RECORD);
    expect(useUiStore.getState().boardReturn).toEqual(RECORD);
    expect(useUiStore.getState().boardRestorePending).toBe(true);

    useUiStore.getState().endBoardRestore();
    expect(useUiStore.getState().boardReturn).toEqual(RECORD);
    expect(useUiStore.getState().boardRestorePending).toBe(false);
  });

  it("asks for a restore again when a later open writes a record", () => {
    useUiStore.getState().setBoardReturn(RECORD);
    useUiStore.getState().endBoardRestore();
    useUiStore.getState().setBoardReturn(RECORD);

    expect(useUiStore.getState().boardRestorePending).toBe(true);
  });

  it("keeps the search text of the board's address", () => {
    useUiStore.getState().setBoardReturn({ ...RECORD, q: "parser error" });

    expect(useUiStore.getState().boardReturn?.q).toBe("parser error");
  });

  it("replaces the record a later open writes", () => {
    useUiStore.getState().setBoardReturn(RECORD);
    useUiStore.getState().setBoardReturn({ projects: "DELTA", scrollX: 0, scrollY: 0, taskId: "DELTA-1" });

    expect(useUiStore.getState().boardReturn).toEqual({ projects: "DELTA", scrollX: 0, scrollY: 0, taskId: "DELTA-1" });
  });

  it("writes nothing to storage, and is no part of what a reload hydrates", () => {
    const written: [string, string][] = [];
    setPreferenceStorage({ read: () => null, write: (key, value) => void written.push([key, value]) });

    useUiStore.getState().setBoardReturn(RECORD);
    useUiStore.getState().endBoardRestore();
    useUiStore.getState().setLastBoard({ projects: "DELTA,SAGA", labels: "web" });

    expect(written).toEqual([]);
    expect(hydrateUiStore()).toEqual({
      themePreference: "system",
      sidebarCollapsed: false,
      lastTasksProject: null,
      lastCreateProject: null,
      lastChatProject: null,
      skillCheckStopped: false,
      linkSettings: DEFAULT_LINK_SETTINGS,
    });
    expect(useUiStore.getState().lastBoard).toEqual({ projects: "DELTA,SAGA", labels: "web" });
  });
});

describe("the last board shown", () => {
  const RECORD = { projects: "SAGA", labels: "web", scrollX: 40, scrollY: 1200, taskId: "SAGA-7" };

  it("starts on null", () => {
    expect(useUiStore.getInitialState().lastBoard).toBeNull();
    expect(useUiStore.getState().lastBoard).toBeNull();
  });

  it("is replaced by each write, and leaves the restore record and its pending flag as they are", () => {
    useUiStore.getState().setBoardReturn(RECORD);
    useUiStore.getState().endBoardRestore();

    useUiStore.getState().setLastBoard({ projects: "all", q: "parser" });
    useUiStore.getState().setLastBoard({ projects: "DELTA,SAGA", labels: "infra" });

    expect(useUiStore.getState().lastBoard).toEqual({ projects: "DELTA,SAGA", labels: "infra" });
    expect(useUiStore.getState().boardReturn).toEqual(RECORD);
    expect(useUiStore.getState().boardRestorePending).toBe(false);
  });

  it("does not end a restore that is pending", () => {
    useUiStore.getState().setBoardReturn(RECORD);

    useUiStore.getState().setLastBoard({ projects: "DELTA" });

    expect(useUiStore.getState().boardRestorePending).toBe(true);
  });
});

describe("the last Chats address shown", () => {
  it("starts on null", () => {
    expect(useUiStore.getInitialState().lastDashboard).toBeNull();
    expect(useUiStore.getState().lastDashboard).toBeNull();
  });

  it("is replaced by each write, and leaves the last board as it is", () => {
    useUiStore.getState().setLastBoard({ projects: "DELTA", q: "parser" });

    useUiStore.getState().setLastDashboard({ project: "SAGA", task: "SAGA-3", chat: "2" });
    useUiStore.getState().setLastDashboard({ q: "parser", tag: "DELTA", chat: "1" });

    expect(useUiStore.getState().lastDashboard).toStrictEqual({ q: "parser", tag: "DELTA", chat: "1" });
    expect(useUiStore.getState().lastBoard).toEqual({ projects: "DELTA", q: "parser" });
  });

  it("is cleared by a write of the last board", () => {
    useUiStore.getState().setLastDashboard({ project: "SAGA" });

    useUiStore.getState().setLastBoard({ projects: "SAGA" });

    expect(useUiStore.getState().lastDashboard).toBeNull();
  });

  it("writes nothing to storage, and is no part of what a reload hydrates", () => {
    const written: [string, string][] = [];
    setPreferenceStorage({ read: () => null, write: (key, value) => void written.push([key, value]) });

    useUiStore.getState().setLastDashboard({ project: "SAGA", new: "1" });

    expect(written).toEqual([]);
    expect(hydrateUiStore()).not.toHaveProperty("lastDashboard");
    expect(useUiStore.getState().lastDashboard).toStrictEqual({ project: "SAGA", new: "1" });
  });
});

describe("the final columns Show all has opened", () => {
  it("starts empty", () => {
    expect([...useUiStore.getState().revealedColumns]).toEqual([]);
  });

  it("names a column by the board value and the column key", () => {
    expect(revealedColumnKey("DELTA,SAGA", "done")).toBe("DELTA,SAGA/done");
  });

  it("keys a revealed column by its board and its column key", () => {
    useUiStore.getState().revealColumn("SAGA", "done");

    expect(useUiStore.getState().revealedColumns.has(revealedColumnKey("SAGA", "done"))).toBe(true);
    expect(useUiStore.getState().revealedColumns.has(revealedColumnKey("SAGA", "done#2"))).toBe(false);
    expect(useUiStore.getState().revealedColumns.has(revealedColumnKey("DELTA", "done"))).toBe(false);
  });

  it("keeps the columns revealed before", () => {
    useUiStore.getState().revealColumn("SAGA", "done");
    useUiStore.getState().revealColumn("DELTA", "done");
    useUiStore.getState().revealColumn("SAGA", "done");

    expect([...useUiStore.getState().revealedColumns].sort()).toEqual([
      revealedColumnKey("DELTA", "done"),
      revealedColumnKey("SAGA", "done"),
    ]);
  });

  it("writes nothing to storage, and hydrates to none", () => {
    const written: [string, string][] = [];
    setPreferenceStorage({ read: () => null, write: (key, value) => void written.push([key, value]) });

    useUiStore.getState().revealColumn("SAGA", "done");

    expect(written).toEqual([]);
    hydrateUiStore();
    expect(useUiStore.getState().revealedColumns.has(revealedColumnKey("SAGA", "done"))).toBe(true);
  });
});

describe("the request to open a task page with its editor open", () => {
  it("starts empty", () => {
    expect(useUiStore.getState().editRequest).toBeNull();
  });

  it("is read once: the second read finds nothing", () => {
    useUiStore.getState().requestEdit("SAGA", "SAGA-3");

    expect(useUiStore.getState().takeEditRequest()).toEqual({ tag: "SAGA", id: "SAGA-3" });
    expect(useUiStore.getState().takeEditRequest()).toBeNull();
  });

  it("keeps the last request where one follows another", () => {
    useUiStore.getState().requestEdit("SAGA", "SAGA-3");
    useUiStore.getState().requestEdit("SAGA", "SAGA-4");

    expect(useUiStore.getState().takeEditRequest()).toEqual({ tag: "SAGA", id: "SAGA-4" });
  });

  it("writes nothing to storage, so a reload opens the page in reading", () => {
    useUiStore.getState().requestEdit("SAGA", "SAGA-3");

    expect(window.localStorage.length).toBe(0);
  });
});

describe("what an update restart reads", () => {
  it("starts with no unsaved text and no update dialog", () => {
    const state = useUiStore.getInitialState();

    expect(state.unsavedPage).toBe(false);
    expect(state.updateDialog).toBeNull();
  });

  it("holds the unsaved flag, and the dialog until it closes", () => {
    const store = useUiStore.getState();
    const item = document.createElement("button");

    store.setUnsavedPage(true);
    expect(useUiStore.getState().unsavedPage).toBe(true);
    store.setUnsavedPage(false);
    expect(useUiStore.getState().unsavedPage).toBe(false);

    store.openUpdateDialog({ kind: "restart", returnTo: item });
    expect(useUiStore.getState().updateDialog).toEqual({ kind: "restart", returnTo: item });

    store.closeUpdateDialog();
    expect(useUiStore.getState().updateDialog).toBeNull();
  });
});

describe("the Cmd+F request", () => {
  it("starts at zero and counts each press", () => {
    useUiStore.setState({ findRequest: 0 });

    useUiStore.getState().requestFind();
    useUiStore.getState().requestFind();

    expect(useUiStore.getState().findRequest).toBe(2);
  });

  it("runs a screen's find for each press after the screen mounts, never for a press before it", () => {
    useUiStore.setState({ findRequest: 0 });
    useUiStore.getState().requestFind();
    const onRequest = vi.fn();
    const { unmount } = renderHook(() => {
      useFindRequest(onRequest);
    });
    expect(onRequest).not.toHaveBeenCalled();

    act(() => {
      useUiStore.getState().requestFind();
    });
    act(() => {
      useUiStore.getState().requestFind();
    });

    expect(onRequest).toHaveBeenCalledTimes(2);
    unmount();
  });

  it("counts each mounted find as a find target", () => {
    useUiStore.setState({ findTargets: 0 });
    const first = renderHook(() => {
      useFindRequest(() => {});
    });
    const second = renderHook(() => {
      useFindRequest(() => {});
    });
    expect(useUiStore.getState().findTargets).toBe(2);

    first.unmount();
    expect(useUiStore.getState().findTargets).toBe(1);

    second.unmount();
    expect(useUiStore.getState().findTargets).toBe(0);
  });
});

describe("the stored skill check choice", () => {
  it("starts as not stopped", () => {
    expect(useUiStore.getState().skillCheckStopped).toBe(false);
  });

  it("stores the choice and reads it at start", () => {
    useUiStore.getState().setSkillCheckStopped(true);

    expect(useUiStore.getState().skillCheckStopped).toBe(true);
    expect(window.localStorage.getItem(SKILL_CHECK_KEY)).toBe("stopped");

    useUiStore.setState({ skillCheckStopped: false });

    expect(hydrateUiStore().skillCheckStopped).toBe(true);
    expect(useUiStore.getState().skillCheckStopped).toBe(true);
  });

  it("reads any other stored value as not stopped", () => {
    window.localStorage.setItem(SKILL_CHECK_KEY, "true");

    expect(hydrateUiStore().skillCheckStopped).toBe(false);
  });

  it("reads no stored value as not stopped", () => {
    expect(hydrateUiStore().skillCheckStopped).toBe(false);
  });

  it("reads the skill check as not stopped after the choice is taken back", () => {
    useUiStore.getState().setSkillCheckStopped(true);
    useUiStore.getState().setSkillCheckStopped(false);

    expect(hydrateUiStore().skillCheckStopped).toBe(false);
  });
});

describe("the words after the setup screen closes", () => {
  it("gives the words one time", () => {
    useUiStore.getState().setArrivalWords("Setup is complete.");

    expect(useUiStore.getState().takeArrivalWords()).toBe("Setup is complete.");
    expect(useUiStore.getState().takeArrivalWords()).toBeNull();
  });

  it("does not store the words over a restart", () => {
    const written: [string, string][] = [];
    setPreferenceStorage({ read: () => null, write: (key, value) => void written.push([key, value]) });

    useUiStore.getState().setArrivalWords("Setup is complete.");

    expect(written).toEqual([]);
  });
});
