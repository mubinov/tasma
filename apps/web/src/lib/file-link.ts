import { appAvailable } from "../api/app";
import { browseFile, browseFileOutsideRepository, FileActionError, openFile, revealFile } from "../api/files";
import { reopenNotice, type ShowNotice } from "../store/notices";
import { fileOpenFailure, fileRevealFailure } from "./write-failure";

/** Each segment encoded, so a `#` or a `?` in a file name stays in the path. */
export function fileUrl(path: string): string {
  return `file://${path.split("/").map(encodeURIComponent).join("/")}`;
}

export function isHtmlPage(path: string): boolean {
  return /\.html?$/i.test(path);
}

function statusOf(error: unknown): number | null {
  return error instanceof FileActionError ? error.status : null;
}

/** Opens the file at the absolute `path`, and gives the notice of a failure to `fail`. It never rejects. */
export async function openFileLink(path: string, line: number | undefined, fail: ShowNotice): Promise<void> {
  try {
    await openFile(path, line);
  } catch (error) {
    fail(fileOpenFailure(path, statusOf(error)));
  }
}

/** Opens the page at `path` in the browser, and gives the notice of a failure to `fail`. It never rejects. */
export async function browseFileLink(path: string, fail: ShowNotice): Promise<void> {
  try {
    await browseFile(path);
  } catch (error) {
    fail(fileOpenFailure(path, statusOf(error)));
  }
}

/**
 * The first part of a click on a file link: a link with no line to an HTML page outside a git repository opens the page
 * in the browser. True when the click is complete: the page is open, or the notice of a failure is on the screen. It
 * never rejects.
 */
export async function openPageOfClick(path: string, line: number | undefined): Promise<boolean> {
  if (line !== undefined || !isHtmlPage(path) || !appAvailable()) {
    return false;
  }
  try {
    return await browseFileOutsideRepository(path);
  } catch (error) {
    reopenNotice(fileOpenFailure(path, statusOf(error)));
    return true;
  }
}

/** Shows the file at the absolute `path` in Finder, and gives the notice of a failure to `fail`. It never rejects. */
export async function revealFileLink(path: string, fail: ShowNotice): Promise<void> {
  try {
    await revealFile(path);
  } catch (error) {
    fail(fileRevealFailure(path, statusOf(error)));
  }
}
