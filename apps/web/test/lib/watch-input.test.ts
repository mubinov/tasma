import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { watchInput } from "../../src/lib/watch-input";

const onInput = vi.fn();
let button: HTMLButtonElement;
let stop: () => void;

beforeEach(() => {
  button = document.createElement("button");
  document.body.append(button);
  onInput.mockClear();
  stop = watchInput(window, ["pointerdown", "wheel"], onInput);
});

afterEach(() => {
  stop();
  button.remove();
});

it.each<[string, () => void]>([
  ["a key press", () => fireEvent.keyDown(button, { key: "a" })],
  ["a key press with a modifier key", () => fireEvent.keyDown(button, { key: "ArrowDown", metaKey: true })],
  ["a pointer press", () => fireEvent.pointerDown(button)],
  ["a wheel", () => fireEvent.wheel(button)],
])("reports %s", (_name, input) => {
  input();

  expect(onInput).toHaveBeenCalledOnce();
});

it("reports an input whose element stops the event", () => {
  button.addEventListener("pointerdown", (event) => {
    event.stopPropagation();
  });

  fireEvent.pointerDown(button);

  expect(onInput).toHaveBeenCalledOnce();
});

it.each(["Alt", "CapsLock", "Control", "Fn", "Meta", "Shift"])("does not report the key %s alone", (key) => {
  fireEvent.keyDown(button, { key });

  expect(onInput).not.toHaveBeenCalled();
});

it("does not report the repeat of a held key or an event that it does not watch", () => {
  fireEvent.keyDown(button, { key: "Enter", repeat: true });
  fireEvent.keyUp(button, { key: "Enter" });
  fireEvent.click(button);

  expect(onInput).not.toHaveBeenCalled();
});

it("reports nothing after its end", () => {
  stop();

  fireEvent.keyDown(button, { key: "a" });
  fireEvent.pointerDown(button);
  fireEvent.wheel(button);

  expect(onInput).not.toHaveBeenCalled();
});

it("does not report the click that starts the watch", () => {
  const onClick = vi.fn();
  let end = (): void => {};
  function start(): void {
    end = watchInput(window, ["click"], onClick);
  }
  document.body.addEventListener("click", start, { once: true });

  fireEvent.click(button);
  expect(onClick).not.toHaveBeenCalled();

  fireEvent.click(button);
  expect(onClick).toHaveBeenCalledOnce();
  end();
});
