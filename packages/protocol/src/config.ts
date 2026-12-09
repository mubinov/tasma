// The user's configuration file, `~/.tasma/config.yml`, read on its own.

/**
 * One key of the user's configuration file: the value it takes, and whether the
 * file sets it (`true`) or the value is the built-in default (`false`).
 */
export type UserSetting<T> = { value: T; set: boolean };

/**
 * The user's configuration file, each key with the value a project that states
 * none takes. `workflows_path` is a resolved absolute path, the built-in
 * `<root>/workflows` where the file names none. `default_agent` is the agent of
 * a new chat that gets no agent from its start or from its step, and `null`
 * where the file names none: a new chat then takes `SetupStatus.defaultAgent`.
 * `continue_after_limit` is `true` when the daemon continues a chat after its
 * usage limit resets, and `false` where the file states none.
 */
export type UserConfig = {
  /** The absolute path of the file. */
  path: string;
  statuses: UserSetting<string[]>;
  default_status: UserSetting<string>;
  final_statuses: UserSetting<string[]>;
  priorities: UserSetting<string[]>;
  workflows_path: UserSetting<string>;
  default_agent: UserSetting<string | null>;
  continue_after_limit: UserSetting<boolean>;
};

/**
 * One change of the user's configuration file. A key present with `null` clears
 * it, and the key then takes its built-in default; an absent key leaves it
 * alone. A list replaces the stored list. `workflows_path` is absolute or starts
 * with `~/`, names a directory, and is stored as given.
 *
 * The daemon checks the result before it writes, and a change it refuses writes
 * nothing: `default_status` and each final status must be among the statuses of
 * the file on its own, the change must not break a project that resolves today,
 * each workflow a project lists must load from a new `workflows_path`,
 * `default_agent` must name an agent that the daemon offers, and
 * `continue_after_limit` must be `true` or `false`.
 */
export type UserConfigChange = {
  statuses?: string[] | null;
  default_status?: string | null;
  final_statuses?: string[] | null;
  priorities?: string[] | null;
  workflows_path?: string | null;
  default_agent?: string | null;
  continue_after_limit?: boolean | null;
};
