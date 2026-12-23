import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppSwitch } from "../../src/components/app-switch";

const LABEL = "Kiln alerts";
const HINT = "Sends a note when a firing ends.";

afterEach(() => {
  cleanup();
});

describe("AppSwitch", () => {
  it("is a switch named by its label and described by its hint", () => {
    render(<AppSwitch label={LABEL} hint={HINT} checked={false} onChange={vi.fn()} />);

    expect(screen.getByRole("switch", { name: LABEL, description: HINT })).toBeDefined();
  });

  it("has no description with no hint", () => {
    render(<AppSwitch label={LABEL} checked={false} onChange={vi.fn()} />);

    expect(screen.getByRole("switch", { name: LABEL }).hasAttribute("aria-describedby")).toBe(false);
  });

  it("gives its ref to the switch", () => {
    const ref = createRef<HTMLElement>();

    render(<AppSwitch ref={ref} label={LABEL} checked={false} onChange={vi.fn()} />);

    expect(ref.current).toBe(screen.getByRole("switch", { name: LABEL }));
  });

  it("shows the value of checked", () => {
    const { rerender } = render(<AppSwitch label={LABEL} checked={false} onChange={vi.fn()} />);
    const control = screen.getByRole("switch", { name: LABEL });

    expect(control.getAttribute("aria-checked")).toBe("false");

    rerender(<AppSwitch label={LABEL} checked onChange={vi.fn()} />);

    expect(control.getAttribute("aria-checked")).toBe("true");
  });

  it.each([false, true])(
    "with checked %s, asks for the other value on a click, a click on the label and Space, and keeps its own",
    async (checked) => {
      const user = userEvent.setup();
      const onChange = vi.fn();
      render(<AppSwitch label={LABEL} checked={checked} onChange={onChange} />);
      const control = screen.getByRole("switch", { name: LABEL });

      await user.click(control);
      expect(onChange.mock.calls).toEqual([[!checked]]);

      await user.click(screen.getByText(LABEL));
      expect(onChange.mock.calls).toEqual([[!checked], [!checked]]);

      control.focus();
      await user.keyboard(" ");
      expect(onChange.mock.calls).toEqual([[!checked], [!checked], [!checked]]);

      expect(control.getAttribute("aria-checked")).toBe(String(checked));
    },
  );

  it("while saving, shows the spinner, says Saving. first, stays in the Tab order and takes no change", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(<AppSwitch label={LABEL} hint={HINT} checked saving onChange={onChange} />);
    const control = screen.getByRole("switch", { name: LABEL, description: `Saving. ${HINT}` });

    expect(control.getAttribute("aria-busy")).toBe("true");
    expect(control.getAttribute("aria-disabled")).toBe("true");
    expect(control.querySelector("svg")?.getAttribute("aria-hidden")).toBe("true");

    await user.tab();
    expect(document.activeElement).toBe(control);

    await user.keyboard(" ");
    await user.click(control);
    await user.click(screen.getByText(LABEL));

    expect(onChange).not.toHaveBeenCalled();
    expect(control.getAttribute("aria-checked")).toBe("true");
  });

  it("with labelHidden, keeps the name, the hint and Saving. for a screen reader only", () => {
    render(<AppSwitch label={LABEL} labelHidden hint={HINT} checked saving onChange={vi.fn()} />);

    expect(screen.getByRole("switch", { name: LABEL, description: `Saving. ${HINT}` })).toBeTruthy();
    const column = screen.getByText(LABEL).parentElement!;
    expect(column.className).toBe("sr-only");
    expect(column.textContent).toBe(`${LABEL}Saving.${HINT}`);
  });

  it("keeps the focus when saving starts and when it ends", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<AppSwitch label={LABEL} checked={false} onChange={vi.fn()} />);
    const control = screen.getByRole("switch", { name: LABEL });

    await user.tab();
    expect(document.activeElement).toBe(control);

    rerender(<AppSwitch label={LABEL} checked saving onChange={vi.fn()} />);

    expect(document.activeElement).toBe(control);
    expect(screen.getByRole("switch", { name: LABEL, description: "Saving." })).toBe(control);

    rerender(<AppSwitch label={LABEL} checked onChange={vi.fn()} />);

    expect(document.activeElement).toBe(control);
    expect(control.hasAttribute("aria-busy")).toBe(false);
    expect(control.hasAttribute("aria-disabled")).toBe(false);
    expect(control.hasAttribute("aria-describedby")).toBe(false);
    expect(control.querySelector("svg")).toBeNull();
  });
});
