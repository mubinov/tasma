import { afterEach, describe, expect, it } from "vitest";
import { AGENT_PICKER, chatPicker, PROJECT_PICKER } from "../../src/lib/chat-messages";
import { PICKER_LINE_MARK, PICKER_TRIGGER_MARK } from "../../src/lib/picker-line";
import { originFocus, pickerKeyShortcuts, shortcutLetter, shortcutOrigin } from "../../src/lib/picker-shortcut";

type Press = Parameters<typeof shortcutLetter>[0];

/** Command and Shift with the key at the place `code`, which types `key`. */
function press(key: string, code: string, changes: Partial<Press> = {}): Press {
  return { key, code, metaKey: true, shiftKey: true, altKey: false, ctrlKey: false, ...changes };
}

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

afterEach(() => {
  document.body.replaceChildren();
});

describe("shortcutLetter", () => {
  it("reads the pressed letter with Command and Shift", () => {
    expect(shortcutLetter(press("m", "KeyM"))).toBe("M");
    expect(shortcutLetter(press("Ш", "KeyI"))).toBe("I");
    expect(shortcutLetter(press("!", "Digit1"))).toBeNull();
  });

  it.each([
    ["no Command", { metaKey: false }],
    ["no Shift", { shiftKey: false }],
    ["Option", { altKey: true }],
    ["Control", { ctrlKey: true }],
  ])("reads no letter with %s", (_case, changes) => {
    expect(shortcutLetter(press("M", "KeyM", changes))).toBeNull();
  });
});

describe("pickerKeyShortcuts", () => {
  it("gives the shortcut of mode, model and effort", () => {
    expect(pickerKeyShortcuts(chatPicker("mode"))).toBe("Meta+Shift+M");
    expect(pickerKeyShortcuts(chatPicker("model"))).toBe("Meta+Shift+I");
    expect(pickerKeyShortcuts(chatPicker("thought_level"))).toBe("Meta+Shift+E");
  });

  it("gives none for the project and the agent", () => {
    expect(pickerKeyShortcuts(PROJECT_PICKER)).toBeUndefined();
    expect(pickerKeyShortcuts(AGENT_PICKER)).toBeUndefined();
  });
});

describe("originFocus", () => {
  it("gives back the element of the origin while it is in the page", () => {
    const { field, triggers: [, model] } = composer("Mode", "Model");

    expect(originFocus(shortcutOrigin(field))).toBe(field);
    expect(originFocus(shortcutOrigin(model!))).toBe(model);
  });

  it("gives the picker that takes the place of a trigger that left", () => {
    const { triggers: [mode, model] } = composer("Mode", "Model", "Effort");
    const origin = shortcutOrigin(mode!);

    mode!.remove();

    expect(originFocus(origin)).toBe(model);
  });

  it("gives the picker before a last trigger that left", () => {
    const { triggers: [, model, effort] } = composer("Mode", "Model", "Effort");
    const origin = shortcutOrigin(effort!);

    effort!.remove();

    expect(originFocus(origin)).toBe(model);
  });

  it("gives the message field when the line has no trigger anymore", () => {
    const { field, triggers: [effort] } = composer("Effort");
    const origin = shortcutOrigin(effort!);

    effort!.remove();

    expect(originFocus(origin)).toBe(field);
  });

  it("gives the default of the menu when the line left with the trigger", () => {
    const { form, triggers: [mode] } = composer("Mode", "Model");
    const origin = shortcutOrigin(mode!);

    form.remove();

    expect(originFocus(origin)).toBe(true);
  });

  it("gives the default of the menu for an element that is no trigger and left", () => {
    const { field } = composer("Mode");
    const origin = shortcutOrigin(field);

    field.remove();

    expect(originFocus(origin)).toBe(true);
  });
});
