// What a route was asked for in its query, and which entries the front matter of
// a listing keeps. Every route that reads a query reads it here — the task listing its
// filter, the read of one task its options, the read of a task's text its
// selection, the resolution of a project the directory it asks about, the read of
// a file of a project its path and its version, the read of the feed and the
// read of a chat log their cursors, the list of the chats of all projects its
// filter and its cursor, the setup read its mode and its skip flag,
// and every route over the store that takes no query the assertion that none was
// sent — so one set of rules covers them all. The liveness route stands outside them: the server
// answers it ahead of every table and reads no request to answer it.
//
// A route declares the query keys it takes, and a key it does not declare is
// refused rather than passed over: a mistyped `?stauts=To+Do` that silently
// returned the whole listing is a bad failure for an agent, and the usual
// argument for ignoring one — an older daemon meeting a newer client — does not
// apply to a daemon and a client that ship from one repository at one version.

import { isAbsolute } from "node:path";
import type { ListedEntry, TextSelection } from "@tasma/engine";
import type {
  ChatEventsQuery,
  ChatListQuery,
  EventsQuery,
  ProjectFileQuery,
  ProjectQuery,
  SetupQuery,
  TaskFilter,
  TaskReadOptions,
  TaskTextOptions,
} from "@tasma/protocol";
import { DaemonError } from "../http/failure.js";
import { commentIdOf } from "./input.js";

/**
 * The keys each route declares, written as a table over the contract type the
 * route answers. The table is what keeps the two ends in step: a key added to
 * `TaskFilter` that the client would then send fails the typecheck here until
 * this route declares it, rather than reaching a daemon that refuses it.
 */
const LISTING_KEYS = Object.keys({
  status: true,
  priority: true,
  label: true,
  parent: true,
  step: true,
  blocked: true,
  q: true,
} satisfies Record<keyof TaskFilter, true>);

const READ_KEYS = Object.keys({ comments: true } satisfies Record<keyof TaskReadOptions, true>);

const TEXT_KEYS = Object.keys({ collapsed: true, comment: true } satisfies Record<keyof TaskTextOptions, true>);

const RESOLVE_KEYS = Object.keys({ path: true } satisfies Record<keyof ProjectQuery, true>);

const FILE_KEYS = Object.keys({ path: true, version: true } satisfies Record<keyof ProjectFileQuery, true>);

const EVENTS_KEYS = Object.keys({ after: true } satisfies Record<keyof EventsQuery, true>);

const CHAT_EVENTS_KEYS = Object.keys({ after: true } satisfies Record<keyof ChatEventsQuery, true>);

const CHAT_LIST_KEYS = Object.keys({ project: true, q: true, after: true } satisfies Record<keyof ChatListQuery, true>);

const SETUP_KEYS = Object.keys({ mode: true, skipSkill: true } satisfies Record<keyof SetupQuery, true>);

const UNSIGNED_DECIMAL = /^\d+$/;

/**
 * Refuses every key the route does not declare. The key is named, because the
 * refusal is only useful to a caller that mistyped one.
 */
function assertDeclared(query: URLSearchParams, declared: readonly string[]): void {
  for (const key of query.keys()) {
    if (declared.includes(key)) continue;
    throw new DaemonError("malformed-request", `this route declares no query key "${key}"`);
  }
}

/**
 * The one value of a key, refusing a repeat.
 *
 * `URLSearchParams.get` returns the first value, so a caller that sent two would
 * silently have one dropped. `label` is the one repeatable key, by its own
 * docblock, and it is read through `list` instead.
 */
function single(query: URLSearchParams, key: string): string | undefined {
  const values = query.getAll(key);
  if (values.length > 1) {
    throw new DaemonError("malformed-request", `the query states "${key}" more than once, and it takes one value`);
  }
  return values[0];
}

/**
 * A text value, where an empty one reads as no filter at all — the rule an
 * absent key already stands under. The client never sends one, because
 * `buildPath` skips an `undefined`, so this covers a hand-written URL alone.
 */
function text(query: URLSearchParams, key: string): string | undefined {
  const value = single(query, key);
  return value === "" ? undefined : value;
}

/** A repeatable value, dropped altogether when nothing but empty values were sent. */
function list(query: URLSearchParams, key: string): string[] | undefined {
  const values = query.getAll(key).filter((value) => value !== "");
  return values.length === 0 ? undefined : values;
}

function requiredPath(query: URLSearchParams): string {
  const path = text(query, "path");
  if (path === undefined) {
    throw new DaemonError("malformed-request", 'this route requires the query key "path"');
  }
  return path;
}

/** A value written as exactly `true` or `false`, and refused in any other spelling. */
function flag(query: URLSearchParams, key: string): boolean | undefined {
  const value = text(query, key);
  if (value === undefined) return undefined;
  if (value !== "true" && value !== "false") {
    throw new DaemonError("malformed-request", `the query key "${key}" takes exactly "true" or "false"`);
  }
  return value === "true";
}

/** Refuses any query at all, for the routes that declare no key. */
export function assertNoQuery(query: URLSearchParams): void {
  assertDeclared(query, []);
}

export function readTaskFilter(query: URLSearchParams): TaskFilter {
  assertDeclared(query, LISTING_KEYS);
  return {
    status: text(query, "status"),
    priority: text(query, "priority"),
    label: list(query, "label"),
    parent: text(query, "parent"),
    step: text(query, "step"),
    blocked: flag(query, "blocked"),
    q: text(query, "q"),
  };
}

export function readTaskOptions(query: URLSearchParams): TaskReadOptions {
  assertDeclared(query, READ_KEYS);
  return { comments: flag(query, "comments") };
}

/**
 * What a text read selects, as the engine takes it: the wire carries the two
 * keys side by side so they can travel in a query, while the engine takes one
 * selection or the other, so a request that states both is refused here.
 */
export function readTextSelection(query: URLSearchParams): TextSelection {
  assertDeclared(query, TEXT_KEYS);
  const collapsed = flag(query, "collapsed");
  const comment = text(query, "comment");
  if (comment === undefined) return { collapsed };
  if (collapsed !== undefined) {
    throw new DaemonError("malformed-request", 'the query key "comment" does not combine with "collapsed"');
  }
  return { comment: commentIdOf(comment) };
}

/**
 * The directory a resolution asks about, which is the one key that route takes
 * and a key it cannot answer without. An empty value reads as an absent one, so
 * `?path=` is refused the same way a missing key is.
 */
export function readProjectQuery(query: URLSearchParams): string {
  assertDeclared(query, RESOLVE_KEYS);
  return requiredPath(query);
}

/** Which file a read gives, and the version that the caller has. An empty version reads as none. */
export function readProjectFileQuery(query: URLSearchParams): ProjectFileQuery {
  assertDeclared(query, FILE_KEYS);
  const path = requiredPath(query);
  if (!isAbsolute(path) || path.includes("\0")) {
    throw new DaemonError("malformed-request", 'the query key "path" takes an absolute path with no NUL character');
  }
  return { path, version: text(query, "version") };
}

/** The cursor a read of the feed starts after. `?after=` reads as no cursor, the rule of `text`. */
export function readEventsQuery(query: URLSearchParams): EventsQuery {
  assertDeclared(query, EVENTS_KEYS);
  return { after: text(query, "after") };
}

/** The `seq` a read of a chat log starts after. No `after` and `?after=` read as 0, the whole log. */
export function readChatEventsQuery(query: URLSearchParams): Required<ChatEventsQuery> {
  assertDeclared(query, CHAT_EVENTS_KEYS);
  const value = text(query, "after");
  if (value === undefined) return { after: 0 };
  const after = Number(value);
  if (!UNSIGNED_DECIMAL.test(value) || !Number.isSafeInteger(after)) {
    throw new DaemonError("malformed-request", 'the query key "after" takes a decimal integer from 0 to 2^53 - 1');
  }
  return { after };
}

/** What a list of the chats of all projects keeps, and where its page starts. An empty value reads as none. */
export function readChatListQuery(query: URLSearchParams): ChatListQuery {
  assertDeclared(query, CHAT_LIST_KEYS);
  return { project: text(query, "project"), q: text(query, "q"), after: text(query, "after") };
}

/** Which checks a setup read runs. An empty value reads as none, so `?mode=` is start mode. */
export function readSetupQuery(query: URLSearchParams): Required<SetupQuery> {
  assertDeclared(query, SETUP_KEYS);
  const mode = text(query, "mode") ?? "start";
  if (mode !== "start" && mode !== "full") {
    throw new DaemonError("malformed-request", 'the query key "mode" takes exactly "start" or "full"');
  }
  return { mode, skipSkill: flag(query, "skipSkill") ?? false };
}

/**
 * Whether a stored value equals what the filter asked for, without regard to
 * case. `status` and `priority` compare this way because the store corrects the
 * case of both on write, so a stored value is always one of the configured
 * spellings.
 */
function sameText(stored: string | undefined, wanted: string): boolean {
  return stored?.toLowerCase() === wanted.toLowerCase();
}

function matches(entry: ListedEntry, filter: TaskFilter): boolean {
  const { status, priority, parent, step, labels } = entry.frontmatter;
  if (filter.status !== undefined && !sameText(status, filter.status)) return false;
  if (filter.priority !== undefined && !sameText(priority, filter.priority)) return false;
  if (filter.parent !== undefined && parent !== filter.parent) return false;
  if (filter.step !== undefined && step !== filter.step) return false;
  if (filter.blocked !== undefined && entry.blocked !== filter.blocked) return false;
  if (filter.label !== undefined) {
    const carried = new Set(labels ?? []);
    // Conjunctive: an entry matches only if it carries every label listed, each
    // lowercased first, the rule the store applies when it stores one.
    if (!filter.label.every((label) => carried.has(label.toLowerCase()))) return false;
  }
  return true;
}

/**
 * The entries the front-matter keys of a filter keep, in the order the listing
 * gave them. `q` is not one of them: `searchEntries` in `search.ts` applies it
 * to what this function returns.
 *
 * `entries` are what `resolveBlocked` returned over the **complete** listing.
 * Resolving over a filtered listing would make each out-of-subset blocker read
 * as unresolvable, and an `IndexEntry` carries no flag, so this function cannot
 * run before that call.
 */
export function selectEntries(entries: readonly ListedEntry[], filter: TaskFilter): ListedEntry[] {
  return entries.filter((entry) => matches(entry, filter));
}
