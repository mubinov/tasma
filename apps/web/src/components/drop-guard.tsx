import { useEffect, type ReactNode } from "react";
import { carriesFiles } from "../lib/file-drag";

const TEXT_INPUT_TYPES = new Set(["text", "search", "url", "email", "tel", "password"]);

/** A field where WebKit puts dropped text. Over any other element it loads a dropped link. */
function takesText(target: EventTarget | null): boolean {
  const textInput = target instanceof HTMLInputElement && TEXT_INPUT_TYPES.has(target.type);
  const field = target instanceof HTMLTextAreaElement || textInput ? target : null;
  // `:disabled`, not the `disabled` property: the property misses a field in a disabled `<fieldset>`.
  return field !== null && !field.matches(":disabled") && !field.readOnly;
}

/**
 * Cancels each drag that no handler of the page took, so WebKit neither loads
 * a dropped file or link nor offers a drop there. A drag of text over a text
 * field keeps the default: the text goes in.
 */
export function DropGuard(): ReactNode {
  useEffect(() => {
    function onDrag(event: DragEvent): void {
      const dataTransfer = event.dataTransfer!;
      if (event.defaultPrevented || (!carriesFiles(dataTransfer) && takesText(event.target))) {
        return;
      }
      event.preventDefault();
      dataTransfer.dropEffect = "none";
    }

    // `dragenter` too: when the element under the pointer changes, WebKit takes
    // the operation of that update from `dragenter` alone.
    document.addEventListener("dragenter", onDrag);
    document.addEventListener("dragover", onDrag);
    document.addEventListener("drop", onDrag);
    return () => {
      document.removeEventListener("dragenter", onDrag);
      document.removeEventListener("dragover", onDrag);
      document.removeEventListener("drop", onDrag);
    };
  }, []);

  return null;
}
