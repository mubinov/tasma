import { fireEvent, screen, waitFor } from "@testing-library/react";
import type userEvent from "@testing-library/user-event";
import { expect, vi } from "vitest";
import { heldFiles } from "../src/store/chat-files";
import type { ChatDraftPlace } from "../src/store/chat-drafts";

/** The bytes of "Build." in base64. */
export const BUILD_BASE64 = "QnVpbGQu";

export function textFile(name: string, content = "Build."): File {
  return new File([content], name, { type: "text/plain" });
}

/**
 * The file, with one read that waits until `release`: the read of its head,
 * before the file shows, or its whole read, while it shows as preparing.
 */
export function waitingRead(file: File, part: "head" | "whole") {
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  const waiting = (blob: Blob): void => {
    const read = blob.arrayBuffer.bind(blob);
    blob.arrayBuffer = async () => {
      await wait;
      return read();
    };
  };
  if (part === "whole") {
    waiting(file);
  } else {
    const slice = file.slice.bind(file);
    file.slice = (...args: Parameters<Blob["slice"]>) => {
      const blob = slice(...args);
      waiting(blob);
      return blob;
    };
  }
  return { file, release };
}

/** The labels of the tiles in the row of the composer, as the kit names them. */
export function tiles(): string[] {
  return [...document.querySelectorAll(".aui-composer-attachments .aui-attachment-tile")]
    .map((tile) => tile.getAttribute("aria-label")!);
}

export function heldNames(place: ChatDraftPlace): string[] {
  return heldFiles(place).map(({ name }) => name);
}

export function pasteFiles(field: HTMLElement, files: readonly File[]): void {
  fireEvent.paste(field, { clipboardData: { files, types: ["Files"] } });
}

/** Pastes a text file into an empty row, and waits until the row shows it ready. */
export async function attach(field: HTMLElement, file: File): Promise<void> {
  pasteFiles(field, [file]);
  await waitFor(() => {
    expect(tiles()).toEqual([`Document attachment ${file.name}`]);
  });
}

export function dropFiles(files: readonly File[]): void {
  fireEvent.drop(document.querySelector('[data-slot="aui_composer-shell"]')!, { dataTransfer: { files, types: ["Files"] } });
}

/** Picks the files in the file input that Attach files opens. */
export async function pickFiles(user: ReturnType<typeof userEvent.setup>, files: File[]): Promise<void> {
  await user.click(screen.getByRole("button", { name: "Attach files" }));
  const input = document.body.querySelector<HTMLInputElement>('input[type="file"]');
  expect(input?.multiple).toBe(true);
  expect(input?.accept).toBe("");
  await user.upload(input!, files);
}

/** jsdom has no object URLs, which the tile of an image reads. */
export function stubObjectUrls(): void {
  vi.stubGlobal("URL", Object.assign(class extends URL {}, {
    createObjectURL: () => "blob:tile",
    revokeObjectURL: () => undefined,
  }));
}
