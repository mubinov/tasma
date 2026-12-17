import type { DragEvent } from "react";

export function carriesFiles(dataTransfer: DataTransfer): boolean {
  return dataTransfer.types.includes("Files");
}

/**
 * Offers a copy for a drag that carries files. With no `dropEffect` set by the
 * page, WebKit takes the operation from the source, and a source that offers a
 * move gets a move, with no copy badge.
 */
export function offerCopy({ dataTransfer }: DragEvent): void {
  if (carriesFiles(dataTransfer)) {
    dataTransfer.dropEffect = "copy";
  }
}
