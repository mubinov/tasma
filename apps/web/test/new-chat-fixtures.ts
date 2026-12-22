import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect } from "vitest";
import { renderDashboard, startDaemon, type DashboardStub } from "./dashboard-fixtures";
import { spoken } from "./update-fixtures";

export function field(): HTMLTextAreaElement {
  return screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message input" });
}

export function findField(): Promise<HTMLTextAreaElement> {
  return screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Message input" });
}

export function sendButton(): HTMLButtonElement {
  return screen.getByRole<HTMLButtonElement>("button", { name: "Send message" });
}

/** The Project trigger, with a project or with none. */
export const PROJECT_TRIGGER = /^Project: |^Select a project$/;

export function region(): HTMLElement {
  return screen.getByRole("region", { name: "New chat" });
}

export function trigger(name: RegExp | string = PROJECT_TRIGGER): HTMLElement {
  return within(region()).getByRole("button", { name });
}

export async function pickValue(user: ReturnType<typeof userEvent.setup>, name: RegExp | string, value: string) {
  await user.click(trigger(name));
  await user.click(await screen.findByRole("menuitemradio", { name: value }));
  await waitFor(() => {
    expect(screen.queryByRole("menu")).toBeNull();
  });
}

export async function waiting(user: ReturnType<typeof userEvent.setup>) {
  await user.type(field(), "Plan the release{Enter}");
  await waitFor(() => {
    expect(screen.getByText("Plan the release")).toBeTruthy();
  });
}

export function viewHeading(): HTMLElement {
  return screen.getByRole("heading", { level: 2, name: "New chat" });
}

export function listbox(): HTMLElement | null {
  return screen.queryByRole("listbox", { name: "Commands" });
}

export function rowTexts(): string[] {
  return within(listbox()!).getAllByRole("option").map((row) => row.getAttribute("aria-label")!.split(", ")[0]!);
}

export function liveRegion(): HTMLElement {
  return document.querySelector<HTMLElement>('.aui-thread-viewport-footer > p[role="status"]')!;
}

export function posts(stub: DashboardStub) {
  return stub.requests.filter(({ method }) => method === "POST");
}

export function startBody(stub: DashboardStub): unknown {
  return posts(stub).find(({ path }) => path === "/projects/SAGA/chats")?.body;
}

export function words(line: string): string[] {
  return spoken().filter((said) => said === line);
}

export function isDocked(): boolean {
  return document.querySelector(".aui-thread-viewport-footer")!.classList.contains("sticky");
}

/** A project is selected through the filter of the address, so a text is all the view needs. */
export const WITH_PROJECT = "/?new=1&project=SAGA";

export const CLAUDE_COMMANDS = "/projects/SAGA/agents/claude/commands";

export async function open(path: string, stub = startDaemon(), strict = false) {
  const router = await renderDashboard(stub, path, { strict });
  await findField();
  return { stub, router, user: userEvent.setup() };
}
