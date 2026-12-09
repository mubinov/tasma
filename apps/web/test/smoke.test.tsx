import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";
import { setupStatus, stubSystemTheme } from "./helpers";

// The entry keeps no handle on its root. A root that stays mounted keeps its
// feed loop alive, and the loop reads through the fetch stubs of later tests.
const roots = vi.hoisted((): Root[] => []);

vi.mock("react-dom/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-dom/client")>();

  return {
    ...actual,
    createRoot: (...args: Parameters<typeof actual.createRoot>) => {
      const root = actual.createRoot(...args);
      roots.push(root);
      return root;
    },
  };
});

// The stub is installed once and its handle kept, so a test that changes the
// system appearance mid-run drives the same stub the entry subscribed to.
let system: ReturnType<typeof stubSystemTheme>;

beforeEach(() => {
  vi.resetModules();
  // The entry hydrates from storage, so a preference left by an earlier test
  // would decide this one's starting state.
  window.localStorage.clear();
  // The router scrolls on mount, which jsdom does not implement.
  vi.stubGlobal("scrollTo", () => {});
  // The hash is the app's address bar and hash history reads it when it is
  // created, so every test states where it opens before it imports the entry.
  window.location.hash = "#/";
  // The dashboard at #/ lists the projects and the chats before it renders.
  const replies: Record<string, unknown> = {
    "/daemon/chats": { items: [], total: 0, active: 0 },
    "/daemon/projects": [],
    "/daemon/setup?mode=start": setupStatus(),
  };
  vi.stubGlobal("fetch", (input: string) => {
    const path = Object.keys(replies).find((key) => input.endsWith(key));
    return path === undefined
      ? Promise.reject(new Error(`no stub answers ${input}`))
      : Promise.resolve(Response.json({ ok: true, data: replies[path], diagnostics: [] }));
  });
  system = stubSystemTheme("dark");
});

afterEach(async () => {
  cleanup();
  act(() => {
    for (const root of roots.splice(0)) {
      root.unmount();
    }
  });
  // The history patches window.history until it is destroyed and vi.resetModules()
  // gives every test a new one, so a layer left in place runs its own detached
  // router on the next test's navigation.
  const { router } = await import("../src/router");
  router.history.destroy();
  document.body.innerHTML = "";
  document.documentElement.className = "";
  vi.unstubAllGlobals();
});

it("mounts the shell into #root without throwing", async () => {
  document.body.innerHTML = '<div id="root"></div>';

  await act(async () => {
    await import("../src/main");
  });

  expect(screen.getByRole("navigation")).toBeTruthy();
  expect(screen.getByRole("heading", { level: 1, name: "Chats" })).toBeTruthy();
  expect(document.documentElement.classList.contains("dark")).toBe(true);
});

// The entry resolves the stored preference and writes the class before it
// renders, so a preference disagreeing with the system never paints wrong.
it("starts on the stored preference rather than the system appearance", async () => {
  window.localStorage.setItem("tasma.theme", "light");
  document.body.innerHTML = '<div id="root"></div>';

  await act(async () => {
    await import("../src/main");
  });

  expect(document.documentElement.classList.contains("light")).toBe(true);
});

/*
 * The toggle's state is the only thing this may assert. The collapsed sidebar
 * leaves no artifact on the document the way the theme does, and by the time a
 * mount settles every effect has flushed, so a store hydrated before the first
 * render and one hydrated from an effect paint the same DOM. That hydration
 * happens synchronously is proved in test/store/ui.test.ts; nothing here may
 * assert a width or a class.
 */
it("starts on the stored sidebar state", async () => {
  window.localStorage.setItem("tasma.sidebar", "collapsed");
  document.body.innerHTML = '<div id="root"></div>';

  await act(async () => {
    await import("../src/main");
  });

  expect(screen.getByRole("button", { name: "Expand sidebar" }).getAttribute("aria-expanded")).toBe("false");
});

it("starts with the saved drafts", async () => {
  window.localStorage.setItem("tasma.chats.drafts", JSON.stringify([["new-chat", "Plan the release."]]));
  document.body.innerHTML = '<div id="root"></div>';

  await act(async () => {
    await import("../src/main");
  });
  const { chatDraft, NEW_CHAT_DRAFT } = await import("../src/store/chat-drafts");

  expect(chatDraft(NEW_CHAT_DRAFT)).toBe("Plan the release.");
});

/** Starts the entry with the Dock available or not. jsdom cannot take the scheme of the app. */
async function startWithDock(available: boolean) {
  vi.doMock("../src/api/dock", async (importOriginal) => ({
    ...await importOriginal<typeof import("../src/api/dock")>(),
    dockAvailable: () => available,
  }));
  onTestFinished(() => {
    vi.doUnmock("../src/api/dock");
  });

  const posted: string[] = [];
  let reads = 0;
  const daemon = fetch;
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => {
    if (input.endsWith("/daemon/chats/state")) {
      reads += 1;
      return Promise.resolve(Response.json({ ok: true, data: { state: "running" }, diagnostics: [] }));
    }

    if (input.startsWith("/app/dock/")) {
      posted.push(`${init?.method ?? "GET"} ${input}`);
      return Promise.resolve(new Response(null, { status: 202 }));
    }

    return daemon(input, init);
  });
  document.body.innerHTML = '<div id="root"></div>';

  await act(async () => {
    await import("../src/main");
  });

  return { posted, reads: () => reads };
}

it("sends the state of the agents to the Dock in the macOS app", async () => {
  const { posted } = await startWithDock(true);

  await waitFor(() => {
    expect(posted).toEqual(["POST /app/dock/running"]);
  });
});

it("sends nothing to the Dock outside the macOS app", async () => {
  const { posted, reads } = await startWithDock(false);

  await waitFor(() => {
    expect(reads()).toBeGreaterThan(0);
  });

  expect(posted).toEqual([]);
});

/** Starts the entry on the light setting, with the window theme available or not. */
async function startWithWindowTheme(available: boolean) {
  vi.doMock("../src/api/window-theme", async (importOriginal) => ({
    ...await importOriginal<typeof import("../src/api/window-theme")>(),
    windowThemeAvailable: () => available,
  }));
  onTestFinished(() => {
    vi.doUnmock("../src/api/window-theme");
  });

  const posted: string[] = [];
  const daemon = fetch;
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => {
    if (input.startsWith("/app/theme")) {
      posted.push(`${init?.method ?? "GET"} ${input}`);
      return Promise.resolve(new Response(null, { status: 202 }));
    }

    return daemon(input, init);
  });
  window.localStorage.setItem("tasma.theme", "light");
  document.body.innerHTML = '<div id="root"></div>';

  await act(async () => {
    await import("../src/main");
  });
  // A send starts after the previous one settles, so a post that would come is in by the next task.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  return posted;
}

// StrictMode runs the effect of the entry twice, so the setting can arrive twice.
it("sends the stored theme setting to the window in the macOS app", async () => {
  const posted = await startWithWindowTheme(true);

  expect(new Set(posted)).toEqual(new Set(["POST /app/theme/light"]));
});

it("sends nothing to the window outside the macOS app", async () => {
  const posted = await startWithWindowTheme(false);

  expect(posted).toEqual([]);
});

const STORED_LINKS = {
  browser: "com.example.browser",
  devBrowser: "com.example.dev-browser",
  devDomains: ["example.test"],
  fileApp: "com.example.editor",
};

/**
 * Starts the entry on stored link settings, in the macOS app or not. In the app
 * the Dock and the window syncs send too; only the link posts are recorded.
 */
async function startWithLinks(available: boolean) {
  vi.doMock("../src/api/app", () => ({ appAvailable: () => available }));
  onTestFinished(() => {
    vi.doUnmock("../src/api/app");
  });

  const posted: { request: string; body: unknown }[] = [];
  const daemon = fetch;
  vi.stubGlobal("fetch", (input: string, init?: RequestInit) => {
    if (input.startsWith("/app/links")) {
      posted.push({ request: `${init?.method ?? "GET"} ${input}`, body: init?.body });
      return Promise.resolve(new Response(null, { status: 204 }));
    }

    return daemon(input, init);
  });
  window.localStorage.setItem("tasma.links", JSON.stringify(STORED_LINKS));
  document.body.innerHTML = '<div id="root"></div>';

  await act(async () => {
    await import("../src/main");
  });
  // A send starts after the previous one settles, so a post that would come is in by the next task.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  return posted;
}

// StrictMode runs the effect of the entry twice, so the settings can arrive twice.
it("sends the stored link settings to the app at start in the macOS app", async () => {
  const posted = await startWithLinks(true);

  expect(new Set(posted.map(({ request }) => request))).toEqual(new Set(["POST /app/links"]));
  expect(new Set(posted.map(({ body }) => body))).toEqual(new Set([JSON.stringify(STORED_LINKS)]));
});

it("sends no link settings outside the macOS app", async () => {
  const posted = await startWithLinks(false);

  expect(posted).toEqual([]);
});

/*
 * The theme subscription sits above the router and outside the error boundary,
 * because either one replaces the tree below it when a screen throws. Once the
 * entry writes the first class the document stops following prefers-color-scheme
 * on its own, so without a live subscription the palette freezes until reload.
 */
it("follows the system appearance for as long as it runs", async () => {
  document.body.innerHTML = '<div id="root"></div>';

  await act(async () => {
    await import("../src/main");
  });
  expect(document.documentElement.classList.contains("dark")).toBe(true);

  await act(async () => {
    system.set("light");
  });

  expect(document.documentElement.classList.contains("light")).toBe(true);
  expect(document.documentElement.classList.contains("dark")).toBe(false);
});

/*
 * The control writes only to the store; what puts the class on <html> is the
 * subscription the entry mounts, so only a mount of the entry proves the two
 * are wired to each other.
 */
it("switches the theme through the wired entry path", async () => {
  const user = userEvent.setup();
  document.body.innerHTML = '<div id="root"></div>';
  window.location.hash = "#/settings";

  await act(async () => {
    await import("../src/main");
  });
  await act(async () => {
    await user.click(screen.getByRole("radio", { name: "Light" }));
  });

  expect(document.documentElement.classList.contains("light")).toBe(true);
  expect(document.documentElement.classList.contains("dark")).toBe(false);
});

/*
 * The one test that proves main.tsx, the provider, the router context, the
 * loader, the transport and the proxy path are wired to each other: everything
 * between the entry module and the daemon runs, and only fetch is stubbed.
 */
it("lists the daemon's projects through the wired entry path", async () => {
  document.body.innerHTML = '<div id="root"></div>';
  window.location.hash = "#/projects";
  vi.stubGlobal("fetch", (input: string) => {
    const envelope = (data: unknown) => Promise.resolve(Response.json({ ok: true, data, diagnostics: [] }));

    if (input.endsWith("/daemon/projects")) {
      return envelope([{ tag: "SAGA", name: "saga" }]);
    }
    return input.endsWith("/daemon/setup?mode=start")
      ? envelope(setupStatus())
      : Promise.reject(new Error(`no stub answers ${input}`));
  });

  await act(async () => {
    await import("../src/main");
  });

  const row = screen.getByRole("list", { name: "Projects" }).querySelector("a");

  expect(screen.getByRole("heading", { level: 1, name: "Projects" })).toBeTruthy();
  expect(row?.getAttribute("href")).toBe("/#/projects/SAGA");
  expect(row?.textContent).toBe("sagaSAGA");
});

it("reads the change feed through the wired entry path", async () => {
  document.body.innerHTML = '<div id="root"></div>';
  const requested: string[] = [];
  vi.stubGlobal("fetch", (input: string) => {
    requested.push(input);
    if (input.endsWith("/daemon/events")) {
      return Promise.resolve(Response.json({ ok: true, data: { cursor: "smoke-7", events: [] }, diagnostics: [] }));
    }
    // A read with a cursor is held. A stub that answers it at once makes the
    // loop read again with no wait, without end.
    if (input.includes("/daemon/events?after=")) {
      return new Promise(() => {});
    }
    return Promise.reject(new Error(`no stub answers ${input}`));
  });

  await act(async () => {
    await import("../src/main");
  });

  await waitFor(() => {
    expect(requested).toContain("/daemon/events?after=smoke-7");
  });
});

it("notes a key press from the entry, for a screen that mounts after it", async () => {
  document.body.innerHTML = '<div id="root"></div>';

  await act(async () => {
    await import("../src/main");
  });
  const { useUiStore } = await import("../src/store/ui");

  expect(useUiStore.getState().keyPressed).toBe(false);
  fireEvent.keyDown(window, { key: "Tab" });
  expect(useUiStore.getState().keyPressed).toBe(true);
});

it("records the last input mode from the entry", async () => {
  document.body.innerHTML = '<div id="root"></div>';

  await act(async () => {
    await import("../src/main");
  });

  fireEvent.keyDown(window, { key: "Tab" });
  expect(document.documentElement.getAttribute("data-input")).toBe("keyboard");
  fireEvent.pointerDown(window);
  expect(document.documentElement.getAttribute("data-input")).toBe("pointer");
});

it("fails loudly when the document carries no #root", async () => {
  await expect(import("../src/main")).rejects.toThrow("#root");
});
