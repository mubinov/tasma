// A project and the configuration it resolved to.

export type Config = {
  statuses: string[];
  default_status: string;
  /**
   * The statuses that end a task, always present: the last of `statuses` when no
   * configuration file states the key. It is what decides whether a blocker
   * still blocks.
   */
  final_statuses: string[];
  priorities: string[];
  /** The workflows a task of this project may name. Empty when the project declares none. */
  workflows: string[];
  /** The documents that apply to every task of this project, as resolved absolute paths. */
  instructions: string[];
  /**
   * The workflows directory the user named, as a resolved absolute path, and
   * absent when no file named one. It is user-level alone: the workflows tree is
   * one shared thing per machine.
   */
  workflows_path?: string;
};

/** One project of a listing: what identifies it, and what it calls itself. */
export type ProjectSummary = {
  /** The project tag, which is also the name of its directory and its path segment on every route. */
  tag: string;
  /** The project's display name. Absent when it declares none, or when its configuration cannot be read. */
  name?: string;
  /** The project's repository, as a resolved absolute path. Absent under the same two conditions as the name. */
  path?: string;
};

/**
 * What a create states. `path` is the repository the project stands for,
 * absolute or starting with `~/`; `name` defaults to the last folder name of the
 * path it resolves to. `tag` is used as given when present, and generated from
 * the same folder name otherwise. The path must not be the folder of another
 * project, compared by real path, and the daemon refuses it as `path-taken`.
 */
export type ProjectInput = { path: string; name?: string; tag?: string };

/**
 * One change of a project's own `config.yml`. A key present with `null` clears
 * the field and an absent key leaves it alone, so `{ name: null }` deletes the
 * name and the reader falls back to the tag. Every other cleared key takes its
 * value from `~/.tasma/config.yml` or from the built-in default. A list replaces
 * the stored list. `path` cannot be cleared: every project states one. `tag` is
 * no field here. A stated `path` must not be the folder of another project,
 * compared by real path, and the daemon refuses it as `path-taken`.
 *
 * The daemon checks the result before it writes, and a change it refuses
 * writes nothing: `default_status` and each final status must be among the
 * statuses, each workflow must load, and each instruction must be absolute or
 * `~/` and name a regular file.
 */
export type ProjectChange = {
  name?: string | null;
  path?: string;
  statuses?: string[] | null;
  default_status?: string | null;
  final_statuses?: string[] | null;
  priorities?: string[] | null;
  workflows?: string[] | null;
  instructions?: string[] | null;
};

/**
 * The whole body of a rename: the tag the project takes. It follows the rule a
 * create applies, and a tag already taken is refused rather than numbered, so a
 * caller is never given a tag it did not ask for. The answer is the project
 * under its new tag, which is how a caller holding the old one learns it.
 */
export type ProjectRename = { tag: string };

/** The files of the folder of a project that the rules of `.gitignore` keep. */
export type ProjectFiles = {
  /** The `path` of the project that the daemon read; a chat stores the same path in `folder`. */
  folder: string;
  /** Relative to `folder`, with `/` between names: breadth first, by code unit in a folder. */
  files: string[];
  /**
   * `files` stops before the last file: the folder holds more files than the
   * cap, or their paths take more bytes than the limit, or the walk ended at
   * its time limit or at a stop of the daemon and `files` is empty.
   */
  truncated: boolean;
};

/**
 * One file, at any path of the disk: its text, or that it is a picture, whose
 * bytes have a route of their own. The bytes of the file decide the kind, and an
 * SVG is a text. `version` is an opaque string. `changed` is false when the file
 * still has the version that the caller sent.
 */
export type ProjectFile
  = | { changed: true; version: string; kind: "text"; text: string }
    | { changed: true; version: string; kind: "image" }
    | { changed: false; version: string };

export type Project = ProjectSummary & {
  config: Config;
  /**
   * False when the index stopped following the disk, so what a listing of this
   * project answers may be older than the files under it. A read of the project
   * repairs the index, so the field states whether the repair worked.
   */
  live: boolean;
};
