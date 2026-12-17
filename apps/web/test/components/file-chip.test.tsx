import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { FileChip } from "../../src/components/file-chip";
import { itemWords } from "../composer-files";

afterEach(() => {
  cleanup();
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
