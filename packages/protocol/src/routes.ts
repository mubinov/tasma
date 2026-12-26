// Every route the daemon serves, as data both sides read: the client fills a
// template and the daemon's router registers a handler against the same entry,
// so a path is written once.

export type Method = "GET" | "POST" | "PATCH" | "DELETE";

export type Route = {
  method: Method;
  /** The path, with each value the caller supplies written as `{name}`. */
  template: string;
};

export const routes = {
  health: { method: "GET", template: "/health" },
  listProjects: { method: "GET", template: "/projects" },
  createProject: { method: "POST", template: "/projects" },
  readProject: { method: "GET", template: "/projects/{project}" },
  updateProject: { method: "PATCH", template: "/projects/{project}" },
  deleteProject: { method: "DELETE", template: "/projects/{project}" },
  renameProject: { method: "POST", template: "/projects/{project}/rename" },
  listProjectFiles: { method: "GET", template: "/projects/{project}/files" },
  readProjectFile: { method: "GET", template: "/projects/{project}/file" },
  readProjectPicture: { method: "GET", template: "/projects/{project}/file/picture" },
  resolveProject: { method: "GET", template: "/project" },
  listTasks: { method: "GET", template: "/projects/{project}/tasks" },
  createTask: { method: "POST", template: "/projects/{project}/tasks" },
  readTask: { method: "GET", template: "/projects/{project}/tasks/{id}" },
  readTaskText: { method: "GET", template: "/projects/{project}/tasks/{id}/text" },
  updateTask: { method: "PATCH", template: "/projects/{project}/tasks/{id}" },
  deleteTask: { method: "DELETE", template: "/projects/{project}/tasks/{id}" },
  listComments: { method: "GET", template: "/projects/{project}/tasks/{id}/comments" },
  addComment: { method: "POST", template: "/projects/{project}/tasks/{id}/comments" },
  updateComment: { method: "PATCH", template: "/projects/{project}/tasks/{id}/comments/{commentId}" },
  deleteComment: { method: "DELETE", template: "/projects/{project}/tasks/{id}/comments/{commentId}" },
  listChats: { method: "GET", template: "/projects/{project}/tasks/{id}/chats" },
  startChat: { method: "POST", template: "/projects/{project}/tasks/{id}/chats" },
  readChat: { method: "GET", template: "/projects/{project}/tasks/{id}/chats/{chat}" },
  readChatEvents: { method: "GET", template: "/projects/{project}/tasks/{id}/chats/{chat}/events" },
  readChatAttachment: { method: "GET", template: "/projects/{project}/tasks/{id}/chats/{chat}/attachments/{attachment}/{name}" },
  sendChatMessage: { method: "POST", template: "/projects/{project}/tasks/{id}/chats/{chat}/messages" },
  cancelChatTurn: { method: "POST", template: "/projects/{project}/tasks/{id}/chats/{chat}/cancel" },
  answerChatPermission: { method: "POST", template: "/projects/{project}/tasks/{id}/chats/{chat}/permissions/{request}" },
  answerChatQuestion: { method: "POST", template: "/projects/{project}/tasks/{id}/chats/{chat}/questions/{request}" },
  setChatOption: { method: "POST", template: "/projects/{project}/tasks/{id}/chats/{chat}/options" },
  markChatSeen: { method: "POST", template: "/projects/{project}/tasks/{id}/chats/{chat}/seen" },
  markChatInactive: { method: "POST", template: "/projects/{project}/tasks/{id}/chats/{chat}/inactive" },
  listAllChats: { method: "GET", template: "/chats" },
  readAgentState: { method: "GET", template: "/chats/state" },
  readChatItem: { method: "GET", template: "/chats/{id}/{chat}" },
  startProjectChat: { method: "POST", template: "/projects/{project}/chats" },
  readProjectChat: { method: "GET", template: "/projects/{project}/chats/{chat}" },
  readProjectChatEvents: { method: "GET", template: "/projects/{project}/chats/{chat}/events" },
  readProjectChatAttachment: { method: "GET", template: "/projects/{project}/chats/{chat}/attachments/{attachment}/{name}" },
  sendProjectChatMessage: { method: "POST", template: "/projects/{project}/chats/{chat}/messages" },
  cancelProjectChatTurn: { method: "POST", template: "/projects/{project}/chats/{chat}/cancel" },
  answerProjectChatPermission: { method: "POST", template: "/projects/{project}/chats/{chat}/permissions/{request}" },
  answerProjectChatQuestion: { method: "POST", template: "/projects/{project}/chats/{chat}/questions/{request}" },
  setProjectChatOption: { method: "POST", template: "/projects/{project}/chats/{chat}/options" },
  markProjectChatSeen: { method: "POST", template: "/projects/{project}/chats/{chat}/seen" },
  markProjectChatInactive: { method: "POST", template: "/projects/{project}/chats/{chat}/inactive" },
  renameProjectChat: { method: "POST", template: "/projects/{project}/chats/{chat}/title" },
  readProjectChatItem: { method: "GET", template: "/projects/{project}/chats/{chat}/item" },
  readAgentOptions: { method: "GET", template: "/agents/{agent}/options" },
  readAgentCommands: { method: "GET", template: "/projects/{project}/agents/{agent}/commands" },
  listAllSchedules: { method: "GET", template: "/schedules" },
  listSchedules: { method: "GET", template: "/projects/{project}/schedules" },
  createSchedule: { method: "POST", template: "/projects/{project}/schedules" },
  readSchedule: { method: "GET", template: "/projects/{project}/schedules/{schedule}" },
  updateSchedule: { method: "PATCH", template: "/projects/{project}/schedules/{schedule}" },
  deleteSchedule: { method: "DELETE", template: "/projects/{project}/schedules/{schedule}" },
  listWorkflows: { method: "GET", template: "/workflows" },
  createWorkflow: { method: "POST", template: "/workflows" },
  readWorkflow: { method: "GET", template: "/workflows/{workflow}" },
  updateWorkflow: { method: "PATCH", template: "/workflows/{workflow}" },
  deleteWorkflow: { method: "DELETE", template: "/workflows/{workflow}" },
  installWorkflow: { method: "POST", template: "/workflows/{workflow}/install" },
  readUserConfig: { method: "GET", template: "/config" },
  updateUserConfig: { method: "PATCH", template: "/config" },
  readSetup: { method: "GET", template: "/setup" },
  installSkill: { method: "POST", template: "/setup/skill-install" },
  readEvents: { method: "GET", template: "/events" },
} as const satisfies Record<string, Route>;

/**
 * The routes the daemon serves to a caller without the token. A client asks
 * them whether a Tasma daemon holds a port before it has a record to read the
 * token from. None takes a parameter, so a template is the path a client calls.
 */
export const OPEN_ROUTES: readonly Route[] = [routes.health];

/** Which directory a resolution asks about, absolute or starting with `~/`. */
export type ProjectQuery = { path: string };

/**
 * Which file a read gives. `path` is absolute, and can name a file outside the
 * folder of the project. `version` is the version that the caller has, sent back
 * unchanged; an empty value is no value. For the bytes of a picture, `version`
 * has no effect on the answer: it gives each version an address of its own.
 */
export type ProjectFileQuery = { path: string; version?: string };

/**
 * Where a read of the feed starts: after the event `after` names. A read with
 * no `after` answers the current cursor and no events at once. A read whose
 * cursor is the current one holds until the next event or the end of the hold.
 */
export type EventsQuery = { after?: string };

/**
 * Where a read of a chat log starts: after the entry whose `seq` is `after`. An
 * absent `after` is 0, the whole log. A read whose `after` is the `seq` of the
 * last entry holds until the next entry or the end of the hold.
 */
export type ChatEventsQuery = { after?: number };

/**
 * Which chats a list of the chats of all projects gives. `project` keeps the
 * chats of one project. `q` is free text that the daemon splits on whitespace.
 * A chat matches when each word is a case-insensitive substring of one of its
 * fields. The fields of a chat of a task are the id and the title of its task
 * and its step. The fields of a chat of a project are its tag and its title.
 * `after` is the `next` of the page before, passed back unchanged.
 */
export type ChatListQuery = { project?: string; q?: string; after?: string };

/**
 * Which checks a setup read runs. `start`, the default, reads the tree and
 * looks for the skill, and runs a process only when the skill is not in a fixed
 * path. `full` also reads the login shell and asks each agent. `skipSkill`
 * leaves the skill check out. An empty value is no value.
 */
export type SetupQuery = { mode?: "start" | "full"; skipSkill?: boolean };

/**
 * Which tasks a listing returns. The daemon applies the filter, so a caller
 * receives the matching entries rather than all of them.
 *
 * `status` and `priority` compare case-insensitively, because the store corrects
 * the case of both on write and a stored value is always one of the configured
 * spellings. `label` is repeatable and conjunctive — an entry matches only if it
 * carries every label listed — and each value is lowercased before comparing,
 * the rule the store applies when it stores a label. `parent` and `step` compare
 * exactly. An absent key is not a filter, and an empty `label` array is the same
 * as an absent one.
 *
 * `blocked` keeps the entries whose `blocked` equals the value. It is written as
 * exactly `true` or `false`, and any other spelling is refused with
 * `malformed-request`.
 *
 * `q` is free text. The daemon splits it on whitespace. A task matches when each
 * word is a case-insensitive substring of its id, title, body, or the title or
 * body of a comment (collapsed comments included). A `q` with no words is no
 * filter. No character has a special meaning.
 */
export type TaskFilter = {
  status?: string;
  priority?: string;
  label?: string[];
  parent?: string;
  step?: string;
  blocked?: boolean;
  q?: string;
};

/**
 * What a read of one task may leave out. `comments: false` answers with the
 * frontmatter and the body alone, and the reply then carries no `comments` key
 * at all rather than an empty list.
 */
export type TaskReadOptions = { comments?: boolean };

/**
 * What a text read selects. `collapsed=false` leaves the body of every collapsed
 * comment out and the marker in; `comment=<n>` answers that comment alone,
 * marker and body, whether or not it is collapsed.
 *
 * The two do not combine, and each member states the other's key as `never`
 * because a union on its own admits a property any member of it declares — the
 * request a daemon answers 400 would otherwise compile.
 */
export type TaskTextOptions = { collapsed?: boolean; comment?: never } | { comment?: number; collapsed?: never };

/**
 * What `buildPath` appends to a path, and what a client method may pass as one.
 *
 * Every type written to be passed as one — `ProjectQuery`, `ProjectFileQuery`,
 * `EventsQuery`, `ChatEventsQuery`, `ChatListQuery`, `SetupQuery`,
 * `TaskFilter`, `TaskReadOptions`, `TaskTextOptions` — is a type alias rather
 * than an interface, because only an alias carries the implicit index signature
 * a record of this shape requires.
 */
export type PathQuery = Record<string, string | string[] | boolean | number | undefined>;

const PLACEHOLDER = /\{(\w+)\}/g;

/** Segments a URL resolver removes or climbs out of, so none may reach a path. */
const UNUSABLE_SEGMENTS = ["", ".", ".."];

/**
 * The characters no single path component may hold: the two separators, and the
 * terminator that ends a path for the calls below the store. Percent-encoding
 * hides all three inside a segment, so both ends of the contract test for them —
 * the client before it writes a segment, the daemon after it decodes one.
 */
export const UNSAFE_IN_SEGMENT = /[/\\\0]/;

/**
 * The path of one call: the template with every placeholder filled, and the
 * query appended when any key survives.
 *
 * Written by hand rather than with `URLSearchParams`, which is declared by the
 * DOM library and by the Node types, and this package compiles with neither.
 * `encodeURIComponent` belongs to the ES library, so it is reachable, and every
 * filled segment, every query key and every query value passes through it.
 *
 * Encoding alone does not make a segment safe, in either direction. `.`, `..`
 * and the empty string survive it unchanged, and a URL resolves them away before
 * the request is sent, which retargets the call at another route. A separator is
 * the opposite: encoding hides it inside the segment, where the daemon decodes
 * it and refuses the path component it forges. Both are tested against the raw
 * value, so a call the daemon cannot serve fails where it is written.
 */
export function buildPath(
  route: Route,
  params: Record<string, string | number>,
  query?: PathQuery,
): string {
  const path = route.template.replace(PLACEHOLDER, (_match, name: string) => {
    const value = Object.hasOwn(params, name) ? params[name] : undefined;
    if (value === undefined) {
      throw new Error(`${route.template} has no value for the path parameter "${name}"`);
    }

    const segment = String(value);
    if (UNUSABLE_SEGMENTS.includes(segment) || UNSAFE_IN_SEGMENT.test(segment)) {
      throw new Error(
        `${route.template} cannot take "${segment}" as the path parameter "${name}": it is not one path component`,
      );
    }
    return encodeURIComponent(segment);
  });

  const pairs = Object.entries(query ?? {}).flatMap(([key, value]) => {
    if (value === undefined) return [];
    const values = Array.isArray(value) ? value : [String(value)];
    return values.map((entry) => `${encodeURIComponent(key)}=${encodeURIComponent(entry)}`);
  });

  return pairs.length === 0 ? path : `${path}?${pairs.join("&")}`;
}
