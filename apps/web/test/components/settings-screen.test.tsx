import { cleanup, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { useUiStore } from "../../src/store/ui";
import { FULL, renderWithRouter, setupStatus, stubShell, stubTransport, successReply } from "../helpers";

beforeEach(() => {
  window.localStorage.clear();
  useUiStore.setState({ themePreference: "system" });
});

afterEach(() => {
  cleanup();
  // renderWithRouter stubs scrollTo, which jsdom does not implement.
  vi.unstubAllGlobals();
});

async function renderIn(available: boolean, transport = stubTransport().transport) {
  vi.doMock("../../src/api/app", () => ({ appAvailable: () => available }));
  onTestFinished(() => {
    vi.doUnmock("../../src/api/app");
  });
  vi.resetModules();
  const shell = stubShell(() => Promise.resolve(Response.json([])));
  const { renderWithRouter: render } = await import("../helpers");
  await render("/settings", transport);

  return shell;
}

function tabNames(): string[] {
  return screen.getAllByRole("tab").map((tab) => tab.textContent);
}

it("holds the title and the tab list in the top row, with the title as the one h1", async () => {
  await renderWithRouter("/settings");

  const main = screen.getByRole("main");
  const heading = within(main).getByRole("heading", { level: 1, name: "Settings" });
  const row = heading.parentElement!;

  expect(within(main).getAllByRole("heading")).toEqual([heading]);
  expect(row.children).toHaveLength(2);
  expect(row.lastElementChild).toBe(screen.getByRole("tablist"));
  expect(row.classList.contains("min-h-top-bar")).toBe(true);
});

describe("the tabs", () => {
  it("are named by the h1", async () => {
    await renderWithRouter("/settings");

    const list = screen.getByRole("tablist", { name: "Settings" });

    expect(document.getElementById(list.getAttribute("aria-labelledby")!)!.tagName).toBe("H1");
  });

  it("are Appearance, Chat and Agents in the macOS app, with Appearance active", async () => {
    await renderIn(true);

    expect(tabNames()).toEqual(["Appearance", "Chat", "Agents"]);
    expect(screen.getByRole("tab", { selected: true }).textContent).toBe("Appearance");
  });

  it("are Appearance and Agents outside the macOS app, with Appearance active", async () => {
    await renderIn(false);

    expect(tabNames()).toEqual(["Appearance", "Agents"]);
    expect(screen.getByRole("tab", { selected: true }).textContent).toBe("Appearance");
  });

  it("mark the active tab with a border that no other tab has", async () => {
    const user = userEvent.setup();
    await renderIn(true);

    await user.click(screen.getByRole("tab", { name: "Chat" }));

    const active = screen.getByRole("tab", { selected: true });
    const rest = screen.getAllByRole("tab").filter((tab) => tab !== active);

    expect(active.textContent).toBe("Chat");
    expect(active.hasAttribute("data-active")).toBe(true);
    expect(rest.every((tab) => !tab.hasAttribute("data-active"))).toBe(true);
    expect(active.className).toContain("data-[active]:border-b-2");
    expect(active.className).not.toMatch(/(^|\s)border-b-2/);
  });

  it("select a tab with the arrow keys", async () => {
    const user = userEvent.setup();
    await renderIn(false);

    screen.getByRole("tab", { name: "Appearance" }).focus();
    await user.keyboard("{ArrowRight}");

    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Agents" }));
    expect(screen.getByRole("tab", { selected: true }).textContent).toBe("Agents");
    expect(screen.queryByRole("radiogroup", { name: "Theme" })).toBeNull();
  });

  it("start no setup read until Agents is selected", async () => {
    const user = userEvent.setup();
    const stub = stubTransport({ [FULL]: successReply(setupStatus({ defaultAgent: "claude" })) });
    await renderIn(true, stub.transport);

    await user.click(screen.getByRole("tab", { name: "Chat" }));

    expect(stub.paths.filter((path) => path === FULL)).toEqual([]);

    await user.click(screen.getByRole("tab", { name: "Agents" }));

    await expect.poll(() => stub.paths.filter((path) => path === FULL)).toEqual([FULL]);
    expect(await screen.findByRole("button", { name: "Default agent Claude" })).toBeDefined();
  });
});

it("shows Theme in the Appearance panel", async () => {
  await renderWithRouter("/settings");

  const panel = screen.getByRole("tabpanel", { name: "Appearance" });

  expect(within(panel).getByRole("radiogroup", { name: "Theme" })).toBeDefined();
});

// A label carried by aria-label alone is a group label only screen-reader users
// get, and "System" does not say what it follows without it.
it("names the theme group with a label every user can see", async () => {
  await renderWithRouter("/settings");

  const group = screen.getByRole("radiogroup", { name: "Theme" });
  const label = document.getElementById(group.getAttribute("aria-labelledby")!);

  expect(label?.textContent).toBe("Theme");
  expect(group.getAttribute("aria-label")).toBeNull();
});

it("offers the theme as one radio group rather than three toggles", async () => {
  await renderWithRouter("/settings");

  const group = screen.getByRole("radiogroup", { name: "Theme" });
  const radios = screen.getAllByRole("radio");

  expect(radios.map((radio) => radio.textContent)).toEqual(["System", "Light", "Dark"]);
  expect(radios.every((radio) => group.contains(radio))).toBe(true);
  expect(screen.getByRole("radio", { checked: true }).textContent).toBe("System");
});

// Forced-colors mode replaces every author colour, so a state told apart by
// colour alone disappears there. Only the selected card carries the mark.
it("marks the selected card with an element, not colour alone", async () => {
  await renderWithRouter("/settings");

  const selected = screen.getByRole("radio", { checked: true });
  const rest = screen.getAllByRole("radio").filter((radio) => radio !== selected);

  expect(selected.querySelector("[data-checked]")).not.toBeNull();
  expect(rest.every((radio) => radio.querySelector("[data-checked]") === null)).toBe(true);
});

// Three independent toggles would take three; a radio group rovers the tab
// index across its members and takes one.
it("takes a single tab stop for the whole group", async () => {
  await renderWithRouter("/settings");

  const focusable = screen.getAllByRole("radio").filter((radio) => radio.tabIndex === 0);
  expect(focusable).toHaveLength(1);
});

/*
 * The class on <html> is not asserted here. ThemeSync sits above the router in
 * main.tsx, so this render carries no subscriber; the wired path is proved in
 * test/smoke.test.tsx.
 */
it("switches the theme from the settings screen", async () => {
  await renderWithRouter("/settings");

  await userEvent.click(screen.getByRole("radio", { name: "Light" }));

  expect(useUiStore.getState().themePreference).toBe("light");
  expect(screen.getByRole("radio", { checked: true }).textContent).toBe("Light");
});

describe("the link groups", () => {
  it("are not shown, and request no list, outside the macOS app", async () => {
    const user = userEvent.setup();
    const shell = await renderIn(false);

    await user.click(screen.getByRole("tab", { name: "Agents" }));

    expect(screen.queryByRole("group", { name: "Web links" })).toBeNull();
    expect(screen.queryByRole("group", { name: "File links" })).toBeNull();
    expect(shell.posted().filter((request) => /\/app\/(browsers|editors)$/.test(request))).toEqual([]);
  });

  it("are shown in the Chat panel in the macOS app, and request their lists only there", async () => {
    const user = userEvent.setup();
    const shell = await renderIn(true);

    expect(screen.queryByRole("group", { name: "Web links" })).toBeNull();
    expect(shell.posted().filter((request) => /\/app\/(browsers|editors)$/.test(request))).toEqual([]);

    await user.click(screen.getByRole("tab", { name: "Chat" }));

    const panel = screen.getByRole("tabpanel", { name: "Chat" });
    const web = within(panel).getByRole("group", { name: "Web links" });
    const files = within(panel).getByRole("group", { name: "File links" });

    expect(web.compareDocumentPosition(files) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByRole("radiogroup", { name: "Theme" })).toBeNull();
    expect(await within(files).findByRole("button", { name: "Open files in macOS default app" })).toBeDefined();
    expect(shell.posted().filter((request) => /\/app\/(browsers|editors)$/.test(request)).toSorted())
      .toEqual(["GET /app/browsers", "GET /app/editors"]);
  });
});
