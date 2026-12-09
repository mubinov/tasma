import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { ContextIndicator } from "../../src/components/context-indicator";

afterEach(() => {
  cleanup();
});

const ignoreFocusLost = () => {};

it("shows the percentage, with the tokens as the name and the description", () => {
  render(<ContextIndicator usage={{ used: 84_000, size: 200_000 }} onFocusLost={ignoreFocusLost} />);

  const indicator = screen.getByRole("button", { name: "42% context used" });
  expect(indicator.textContent).toBe("42% context");
  expect(indicator.getAttribute("type")).toBe("button");
  expect(screen.getByRole("button", { description: "84k of 200k tokens used" })).toBe(indicator);
});

it.each([
  [158_900, false],
  [159_000, true],
  [450_000, true],
])("takes the signal colour for %i of 200k: %s", (used, high) => {
  render(<ContextIndicator usage={{ used, size: 200_000 }} onFocusLost={ignoreFocusLost} />);

  const indicator = screen.getByRole("button", { name: /context used$/u });
  expect(indicator.classList.contains("text-signal")).toBe(high);
  expect(indicator.classList.contains("text-subtle")).toBe(!high);
});

it("shows the hint on keyboard focus", async () => {
  const user = userEvent.setup();
  render(<ContextIndicator usage={{ used: 18_342, size: 200_000 }} onFocusLost={ignoreFocusLost} />);

  await user.tab();

  expect(document.activeElement).toBe(screen.getByRole("button", { name: "9% context used" }));
  expect(await screen.findByText("18k of 200k tokens used", { selector: ":not([hidden])" })).toBeDefined();
});

it("calls onFocusLost when it goes away with the focus", async () => {
  const user = userEvent.setup();
  const onFocusLost = vi.fn();
  const { rerender } = render(<ContextIndicator usage={{ used: 1, size: 100 }} onFocusLost={onFocusLost} />);

  await user.tab();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "1% context used" }));
  rerender(null);

  expect(onFocusLost).toHaveBeenCalledOnce();
});
