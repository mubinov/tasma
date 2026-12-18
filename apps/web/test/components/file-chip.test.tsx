import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ComponentProps, ReactNode } from "react";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { FileChip } from "../../src/components/file-chip";
import { itemWords } from "../composer-files";
import { stubFocusVisible } from "../helpers";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function chip(): HTMLElement {
  return screen.getByText("cart.css").closest("div")!;
}

it("shows a ready file with no control: its icon, its name, its kind and size, and the padding of 12px at the end", () => {
  render(<FileChip name="cart.css" size={3_000} />);

  expect(itemWords(chip())).toBe("cart.css Text · 3 KB");
  expect(chip().classList.contains("pe-3")).toBe(true);
  expect(chip().querySelector("svg.animate-spin")).toBeNull();
});

it("keeps 32px at the end for a control, and centres the control on its height, 4px from the end", () => {
  render(<FileChip name="cart.css" size={3_000}><button type="button">Remove cart.css</button></FileChip>);

  expect(chip().classList.contains("pe-8")).toBe(true);
  const end = screen.getByRole("button", { name: "Remove cart.css" }).parentElement!;
  expect(end.parentElement).toBe(chip());
  expect([...end.classList]).toEqual(["absolute", "inset-y-0", "end-1", "flex", "items-center"]);
});

describe("a chip that opens its file", () => {
  it("is a button named Open <name>, described by its kind and size, that calls onOpen", async () => {
    const onOpen = vi.fn();
    render(<FileChip name="cart.css" size={3_000} onOpen={onOpen} />);
    const button = screen.getByRole("button", { name: "Open cart.css" });

    expect(button.getAttribute("type")).toBe("button");
    expect(document.getElementById(button.getAttribute("aria-describedby")!)!.textContent).toBe("Text · 3 KB");
    expect(button.classList.contains("hover:border-graphic")).toBe(true);
    await userEvent.setup().click(button);
    expect(onOpen).toHaveBeenCalledOnce();
  });

  it("keeps the tooltip with the full name on keyboard focus", async () => {
    render(<FileChip name="cart.css" size={3_000} onOpen={() => undefined} />);

    stubFocusVisible(true);
    act(() => {
      screen.getByRole("button", { name: "Open cart.css" }).focus();
    });
    await waitFor(() => {
      expect(screen.getAllByText("cart.css")).toHaveLength(2);
    });
  });
});

describe("the chip of a missing file", () => {
  it.each([["image", "Image"], ["text", "Text"]] as const)("says %s · not available, keeps the whole name, and is no button", (missing, kind) => {
    const name = "order-summary-delivery-date-of-the-checkout-page.test.tsx";
    render(<FileChip name={name} missing={missing} />);
    const chip = screen.getByText(name).closest("div")!;

    expect(itemWords(chip)).toBe(`${name} ${kind} · not available`);
    expect(screen.getByText(name).classList.contains("truncate")).toBe(false);
    expect(screen.getByText(name).classList.contains("wrap-anywhere")).toBe(true);
    expect(chip.tabIndex).toBe(-1);
    expect(chip.classList.contains("w-full")).toBe(true);
    expect(chip.classList.contains("max-w-60")).toBe(true);
    expect(screen.queryByRole("button")).toBeNull();
  });

  it("shows no tooltip on hover", async () => {
    render(<FileChip name="cart.css" missing="text" />);

    await userEvent.setup().hover(screen.getByText("cart.css"));
    await new Promise((resolve) => {
      setTimeout(resolve, 800);
    });
    expect(screen.getAllByText("cart.css")).toHaveLength(1);
  });
});

it("takes the props of one mode at a time: a plain chip, a chip that opens, or a missing file", () => {
  type Props = ComponentProps<typeof FileChip>;

  expectTypeOf<{ name: string; missing: "text"; onOpen: () => void }>().not.toExtend<Props>();
  expectTypeOf<{ name: string; missing: "text"; size: number }>().not.toExtend<Props>();
  expectTypeOf<{ name: string; size: number; onOpen: () => void; children: ReactNode }>().not.toExtend<Props>();
  expectTypeOf<{ name: string; size: number; onOpen: () => void; preparing: boolean }>().not.toExtend<Props>();
  expectTypeOf<{ name: string; size: number; preparing: boolean; children: ReactNode }>().toExtend<Props>();
});
