/**
 * Every reason a call on a project can be refused. The code of the index is
 * named here although the index is a layer above the store, for the reason its
 * diagnostic codes are named in `StoreDiagnosticCode`: a caller holds one
 * project and matches one union, whichever of the two layers refused the call.
 */
export type TaskStoreErrorCode
  = | "task-not-found"
    | "task-exists"
    | "comment-not-found"
    | "comment-exists"
    | "chat-not-found"
    | "chat-unreadable"
    | "attachment-not-found"
    | "attachment-unreadable"
    | "project-not-found"
    | "project-invalid"
    | "project-exists"
    | "tag-invalid"
    | "tag-not-generated"
    | "path-invalid"
    | "path-taken"
    | "config-invalid"
    | "config-change-invalid"
    | "status-unknown"
    | "priority-unknown"
    | "label-invalid"
    | "blocked-by-invalid"
    | "blocked-by-unknown"
    | "parent-invalid"
    | "parent-unknown"
    | "workflow-invalid"
    | "workflow-unknown"
    | "workflow-change-invalid"
    | "workflow-exists"
    | "workflow-in-use"
    | "step-unknown"
    | "step-file-unreadable"
    | "schedule-not-found"
    | "schedule-invalid"
    | "schedule-change-invalid"
    | "field-not-writable"
    | "field-required"
    | "id-mismatch"
    | "snapshot-lost"
    // What the index refuses with once it is closed, and no store call does.
    | "index-closed";

/**
 * A store operation that cannot be carried out. Callers match on `code`, never
 * on the message, the way they match a `TaskFormatError`.
 *
 * `TaskParseError` and `TaskSerializeError` are not wrapped in this: a file the
 * format layer refuses keeps reporting the code that layer defined.
 */
export class TaskStoreError extends Error {
  readonly code: TaskStoreErrorCode;
  /** The file or directory the fault concerns, when one path holds it. */
  readonly path: string | undefined;
  /** The explanation alone, without the path the message puts in front of it. */
  readonly description: string;

  constructor(code: TaskStoreErrorCode, description: string, path?: string, cause?: unknown) {
    super(path === undefined ? description : `${path}: ${description}`, { cause });
    this.name = "TaskStoreError";
    this.code = code;
    this.path = path;
    this.description = description;
  }
}

export function fail(code: TaskStoreErrorCode, description: string, path?: string, cause?: unknown): never {
  throw new TaskStoreError(code, description, path, cause);
}

/** `error` as a store refusal; any other fault is thrown again. */
export function asStoreRefusal(error: unknown): TaskStoreError {
  if (error instanceof TaskStoreError) return error;
  throw error;
}

/**
 * The explanation a fault carries, without the class name a string conversion
 * puts in front of it. A message written for a reader states what went wrong,
 * never which class refused the work.
 */
export function causeOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** The code a filesystem fault carries, or `undefined` for anything else. */
export function errnoOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const code = (error as { code?: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

/**
 * The file or directory a fault concerns, or `undefined` for one that names
 * none. A `TaskStoreError` and a fault of the filesystem both carry it under
 * `path`, so a report that forwards either reads it through this.
 */
export function pathOf(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) return undefined;
  const path = (error as { path?: unknown }).path;
  return typeof path === "string" ? path : undefined;
}

/**
 * What a refusal states about a file the YAML parser refused with `error`: the
 * position alone, never the message of the parser. `yaml` appends a frame of the
 * source lines it failed on, and the read of a file the user places follows a
 * link anywhere. A fault with no position leaves the file name alone.
 */
export function yamlFault(error: unknown): string {
  const at = (error as { linePos?: { line: number }[] }).linePos?.[0];
  return `the file is not valid YAML${at === undefined ? "" : ` at line ${at.line}`}`;
}
