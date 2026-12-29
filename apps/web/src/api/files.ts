import { appAvailable } from "./app";
import { APP_PATH_PREFIX, BROWSE_FILE_ROUTE, EDITORS_ROUTE, OPEN_FILE_ROUTE, REVEAL_FILE_ROUTE } from "./paths";

/** A code editor installed on this Mac. `id` is its bundle id. */
export type Editor = { id: string; name: string };

/**
 * Not in the macOS app, no answer, a refusal, or an answer that the app does not send.
 * `status` is the status of a refusal, and null in the other cases.
 */
export class FileActionError extends Error {
  readonly status: number | null;

  constructor(message: string, status: number | null, cause?: unknown) {
    super(message, { cause });
    this.name = "FileActionError";
    this.status = status;
  }
}

const BROWSE_PURPOSE = "request to open a page in the browser";

const UNKNOWN_LIST = "The app answered the editor list request with a reply it does not send.";

async function request(route: string, init: RequestInit, purpose: string): Promise<Response> {
  if (!appAvailable()) {
    throw new FileActionError("Files open only in the macOS app.", null);
  }

  try {
    return await fetch(`${APP_PATH_PREFIX}${route}`, init);
  } catch (error) {
    throw new FileActionError(`The app did not answer the ${purpose}.`, null, error);
  }
}

function isEditor(entry: unknown): entry is Editor {
  return typeof entry === "object" && entry !== null
    && "id" in entry && typeof entry.id === "string"
    && "name" in entry && typeof entry.name === "string";
}

/** The code editors of the app's list that are installed on this Mac, sorted by name. */
export async function listEditors(): Promise<Editor[]> {
  const response = await request(EDITORS_ROUTE, { method: "GET" }, "editor list request");

  if (response.status !== 200) {
    throw new FileActionError(`The app refused the editor list request with status ${response.status}.`, response.status);
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    throw new FileActionError(UNKNOWN_LIST, null, error);
  }

  if (!Array.isArray(body) || !body.every(isEditor)) {
    throw new FileActionError(UNKNOWN_LIST, null);
  }

  return body;
}

type FileRequest = { path: string; line?: number; outsideRepository?: true };

async function send(route: string, body: FileRequest, purpose: string): Promise<void> {
  const response = await request(route, { method: "POST", body: JSON.stringify(body) }, purpose);

  if (response.status !== 204) {
    throw new FileActionError(`The app refused the ${purpose} with status ${response.status}.`, response.status);
  }
}

/** Opens the file at the absolute `path` in the app that the link settings choose, at `line` when the app reads one. */
export function openFile(path: string, line?: number): Promise<void> {
  return send(OPEN_FILE_ROUTE, { path, line }, "request to open a file");
}

/** Shows the file at the absolute `path` in Finder. */
export function revealFile(path: string): Promise<void> {
  return send(REVEAL_FILE_ROUTE, { path }, "request to show a file in Finder");
}

/** Opens the HTML page at the absolute `path` in the browser. A file that the app does not open shows in Finder. */
export function browseFile(path: string): Promise<void> {
  return send(BROWSE_FILE_ROUTE, { path }, BROWSE_PURPOSE);
}

/**
 * Opens the HTML page at the absolute `path` in the browser. False when nothing opened: the page is in a git
 * repository, the browser cannot open it, or it does not exist.
 */
export async function browseFileOutsideRepository(path: string): Promise<boolean> {
  try {
    await send(BROWSE_FILE_ROUTE, { path, outsideRepository: true }, BROWSE_PURPOSE);
    return true;
  } catch (error) {
    if (error instanceof FileActionError && (error.status === 404 || error.status === 409)) {
      return false;
    }
    throw error;
  }
}
