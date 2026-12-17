import { cleanup, createEvent, fireEvent, render, screen, type RenderResult } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { DropGuard } from "../../src/components/drop-guard";

afterEach(cleanup);

const DRAGS = ["dragEnter", "dragOver", "drop"] as const;

type Drag = (typeof DRAGS)[number];

type Transfer = { files: File[]; types: string[]; dropEffect: string };

function fileDrag(): Transfer {
  return { files: [new File(["Plan."], "roadmap.txt", { type: "text/plain" })], types: ["Files"], dropEffect: "move" };
}

function textDrag(): Transfer {
  return { files: [], types: ["text/plain", "text/uri-list"], dropEffect: "move" };
}

/** The guard, then a page of plain elements and fields in a render of its own. */
function renderPage(): RenderResult {
  const guard = render(<DropGuard />);
  render(
    <>
      <p>Release notes</p>
      <textarea aria-label="Summary" />
      <input aria-label="Owner" />
      <input type="checkbox" aria-label="Shipped" />
      <input aria-label="Version" disabled />
      <textarea aria-label="Changelog" readOnly />
      <fieldset disabled>
        <textarea aria-label="Reason" />
      </fieldset>
    </>,
  );
  return guard;
}

/** Fires `drag` on `target`, and answers whether it was canceled and its `dropEffect` after the handlers. */
function fire(target: Element, drag: Drag, dataTransfer: Transfer): { prevented: boolean; dropEffect: string } {
  const event = createEvent[drag](target, { dataTransfer });
  fireEvent(target, event);
  return { prevented: event.defaultPrevented, dropEffect: dataTransfer.dropEffect };
}

const STOPPED = { prevented: true, dropEffect: "none" };
const LEFT = { prevented: false, dropEffect: "move" };

describe("the drop guard", () => {
  it.each(DRAGS)("stops a %s of files over a plain element and over a text field", (drag) => {
    renderPage();

    expect(fire(screen.getByText("Release notes"), drag, fileDrag())).toEqual(STOPPED);
    expect(fire(screen.getByLabelText("Summary"), drag, fileDrag())).toEqual(STOPPED);
  });

  it.each(DRAGS)("stops a %s with no files over an element that takes no text", (drag) => {
    renderPage();

    for (const target of [
      screen.getByText("Release notes"),
      screen.getByLabelText("Shipped"),
      screen.getByLabelText("Version"),
      screen.getByLabelText("Changelog"),
      screen.getByLabelText("Reason"),
    ]) {
      expect(fire(target, drag, textDrag())).toEqual(STOPPED);
    }
  });

  it.each(DRAGS)("leaves a %s with no files over a text area and over an input with no type", (drag) => {
    renderPage();

    expect(fire(screen.getByLabelText("Summary"), drag, textDrag())).toEqual(LEFT);
    expect(fire(screen.getByLabelText("Owner"), drag, textDrag())).toEqual(LEFT);
  });

  it.each(DRAGS)("leaves a %s that a handler of the page already took", (drag) => {
    renderPage();
    const target = screen.getByText("Release notes");
    target.addEventListener(drag.toLowerCase(), (event) => {
      event.preventDefault();
      (event as DragEvent).dataTransfer!.dropEffect = "copy";
    });

    expect(fire(target, drag, fileDrag())).toEqual({ prevented: true, dropEffect: "copy" });
  });

  it.each(DRAGS)("stops no %s after it unmounts", (drag) => {
    renderPage().unmount();

    expect(fire(screen.getByText("Release notes"), drag, fileDrag())).toEqual(LEFT);
  });
});
