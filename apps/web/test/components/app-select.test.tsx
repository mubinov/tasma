import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppSelect } from "../../src/components/app-select";

const APPS = [
  { id: "ember", name: "Ember" },
  { id: "flint", name: "Flint" },
];

afterEach(() => {
  cleanup();
});

describe("AppSelect", () => {
  it("has no empty item and no separator with no empty label", async () => {
    const user = userEvent.setup();
    render(<AppSelect label="Kiln" apps={APPS} state="ready" value="flint" onChange={vi.fn()} />);

    await user.click(screen.getByRole("button", { name: "Kiln Flint" }));
    const menu = await screen.findByRole("menu");

    expect(within(menu).getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual(["Ember", "Flint"]);
    expect(within(menu).queryByRole("separator")).toBeNull();
  });

  it("refuses to open while disabled, keeps the focus and the value, and shows no caret", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<AppSelect label="Kiln" apps={APPS} state="ready" value="flint" onChange={vi.fn()} />);
    const trigger = screen.getByRole("button", { name: "Kiln Flint" });

    expect(trigger.querySelector("svg")).not.toBeNull();

    rerender(<AppSelect label="Kiln" apps={APPS} state="ready" value="flint" onChange={vi.fn()} disabled />);
    await user.click(trigger);

    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute("aria-disabled")).toBe("true");
    expect(trigger.hasAttribute("disabled")).toBe(false);
    expect(trigger.querySelector("svg")).toBeNull();
    expect(trigger.querySelector("span")!.className).not.toContain("text-dim");
  });
});
