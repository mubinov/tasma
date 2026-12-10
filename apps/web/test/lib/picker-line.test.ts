import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PICKER_LINE_MARK, PICKER_TRIGGER_MARK, pickerFocusLost } from "../../src/lib/picker-line";
import { stubHitTest } from "../helpers";

/** A composer form with the message field, and a picker line with a trigger for each name. */
function composer(...names: readonly string[]) {
  const form = document.createElement("form");
  const field = document.createElement("textarea");
  field.setAttribute("aria-label", "Message input");
  const line = document.createElement("div");
  for (const [name, value] of Object.entries(PICKER_LINE_MARK)) {
    line.setAttribute(name, value);
  }
  const triggers = names.map((name) => {
    const trigger = document.createElement("button");
    trigger.type = "button";
    trigger.textContent = name;
    for (const [attribute, value] of Object.entries(PICKER_TRIGGER_MARK)) {
      trigger.setAttribute(attribute, value);
    }
    return trigger;
  });
  line.append(...triggers);
  form.append(field, line);
  document.body.append(form);

  return { form, field, line, triggers };
}

/**
 * Removes the focused trigger as React does: the handler runs while it is in
 * the page, then it leaves. `inCommit` runs in the same commit, before the
 * microtask of the handler.
 */
async function leave(trigger: HTMLElement, onLineLost = vi.fn(), inCommit: () => void = () => {}): Promise<void> {
  trigger.focus();
  pickerFocusLost(onLineLost)(trigger);
  trigger.remove();
  inCommit();
  await Promise.resolve();
}

beforeEach(() => {
  stubHitTest(() => null);
});

afterEach(() => {
  document.body.replaceChildren();
});

it("gives the focus to the picker that takes the place of the one that left", async () => {
  const { triggers: [mode, model] } = composer("Mode", "Model", "Effort");

  await leave(mode!);

  expect(document.activeElement).toBe(model);
});

it("gives the focus to the last picker when the one that left was the last", async () => {
  const { triggers: [, model, effort] } = composer("Mode", "Model", "Effort");

  await leave(effort!);

  expect(document.activeElement).toBe(model);
});

it("gives the focus to the message field when the line has no picker anymore", async () => {
  const { field, triggers: [effort] } = composer("Effort");

  await leave(effort!);

  expect(document.activeElement).toBe(field);
});

it("calls onLineLost, and moves no focus itself, when the line leaves with the picker", async () => {
  const { form, triggers: [mode] } = composer("Mode", "Model");
  const onLineLost = vi.fn();

  await leave(mode!, onLineLost, () => {
    form.remove();
  });

  expect(onLineLost).toHaveBeenCalledOnce();
  expect(document.activeElement).toBe(document.body);
});

it("leaves the focus where an effect of the same commit put it", async () => {
  const { field, triggers: [mode] } = composer("Mode", "Model");
  const onLineLost = vi.fn();

  await leave(mode!, onLineLost, () => {
    field.focus();
  });

  expect(document.activeElement).toBe(field);
  expect(onLineLost).not.toHaveBeenCalled();
});
