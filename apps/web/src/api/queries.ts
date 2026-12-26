import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import {
  buildPath,
  ProtocolError,
  routes,
  type AnyChatListItem,
  type ChatAgent,
  type ChatListPage,
  type ChatListQuery,
  type Client,
  type Diagnostic,
  type Failure,
  type ProjectFileQuery,
  type SetupQuery,
  type Success,
  type Workflow,
} from "@tasma/protocol";

import { listBrowsers } from "./browsers";
import { listEditors } from "./files";
import { APP_PATH_PREFIX, DAEMON_PATH_PREFIX } from "./paths";

/** The chats the dashboard lists. A field that is absent is left out, so the filter of all chats is `{}`. */
export type ChatFilter = Omit<ChatListQuery, "after">;

/** One chat: the tag of its project, the id of its task or `undefined` for a chat of a project, and its number. */
export type ChatPlace = { tag: string; task: string | undefined; chat: number };

/**
 * Two properties a new key has to keep: every key descends from `all`, so one
 * prefix invalidation drops everything the daemon said, and keys nest the way
 * the routes nest, so a write to one project leaves every other project's cache
 * intact. The keys of the workflows screens are the exception: under
 * `workflows()`, a workflow named `list` would share the key of the list, and
 * a read would share the key under which the board's `workflowQuery` stores a
 * different answer shape.
 */
export const daemonKeys = {
  all: ["daemon"] as const,
  health: () => [...daemonKeys.all, "health"] as const,
  projects: () => [...daemonKeys.all, "projects"] as const,
  project: (tag: string) => [...daemonKeys.projects(), tag] as const,
  tasks: (tag: string) => [...daemonKeys.project(tag), "tasks"] as const,
  files: (tag: string) => [...daemonKeys.project(tag), "files"] as const,
  task: (tag: string, id: string) => [...daemonKeys.tasks(tag), id] as const,
  // Under the task, but an exact invalidation of the task does not reach them.
  taskChats: (tag: string, id: string) => [...daemonKeys.task(tag, id), "chats"] as const,
  chat: (tag: string, id: string, chat: number) => [...daemonKeys.taskChats(tag, id), chat] as const,
  projectChat: (tag: string, chat: number) => [...daemonKeys.project(tag), "chats", chat] as const,
  agentCommands: (tag: string, agent: ChatAgent) => [...daemonKeys.project(tag), "agent-commands", agent] as const,
  // "search" is no task id, which is always `<TAG>-<number>`.
  taskSearches: (tag: string) => [...daemonKeys.tasks(tag), "search"] as const,
  taskSearch: (tag: string, q: string) => [...daemonKeys.taskSearches(tag), q] as const,
  workflows: () => [...daemonKeys.all, "workflows"] as const,
  workflow: (name: string) => [...daemonKeys.workflows(), name] as const,
  workflowList: () => [...daemonKeys.all, "workflow-list"] as const,
  workflowRead: (name: string) => [...daemonKeys.all, "workflow-read", name] as const,
  chats: () => [...daemonKeys.all, "chats"] as const,
  chatList: (filter: ChatFilter) => [...daemonKeys.chats(), filter] as const,
  chatItem: (id: string, chat: number) => [...daemonKeys.chats(), id, chat] as const,
  // A tag has no "-", so it is never the id of a task.
  projectChatItem: (tag: string, chat: number) => [...daemonKeys.chats(), tag, chat] as const,
  agentState: () => [...daemonKeys.chats(), "state"] as const,
  agentOptions: (agent: ChatAgent) => [...daemonKeys.all, "agent-options", agent] as const,
  // Not under a project: the list covers the schedules of all projects.
  schedules: () => [...daemonKeys.all, "schedules"] as const,
  setup: () => [...daemonKeys.all, "setup"] as const,
  // Not under `setup()`: the gate reads every entry there, and opens Setup when a check of Claude fails.
  agentSetup: () => [...daemonKeys.all, "agent-setup"] as const,
  config: () => [...daemonKeys.all, "config"] as const,
  // Not under a project or a chat: a write to the tasks of a project does not
  // read a stored file again, and a reset of the feed does.
  attachmentPresence: (path: string) => [...daemonKeys.all, "attachment", "presence", path] as const,
  attachmentText: (path: string) => [...daemonKeys.all, "attachment", "text", path] as const,
  // Not under a project, for the same reason.
  projectFile: (tag: string, path: string) => [...daemonKeys.all, "project-file", tag, path] as const,
};

/** The key of the record read of a chat: under its task, or under its project when it has no task. */
export function chatRecordKey({ tag, task, chat }: ChatPlace) {
  return task === undefined ? daemonKeys.projectChat(tag, chat) : daemonKeys.chat(tag, task, chat);
}

/** One text for each chat, for the keys of a map: `<tag>/<task>/<chat>`, or `<tag>/<chat>` for a chat of a project. */
export function chatPlaceText({ tag, task, chat }: ChatPlace): string {
  return task === undefined ? `${tag}/${String(chat)}` : `${tag}/${task}/${String(chat)}`;
}

/**
 * The query function returns the whole `Success<T>`: unwrapping to `.data` here
 * would drop the diagnostics, the only signal a hand edit changed a file.
 */
export function healthQuery(client: Client) {
  return queryOptions({
    queryKey: daemonKeys.health(),
    queryFn: () => client.readHealth(),
  });
}

export function projectsQuery(client: Client) {
  return queryOptions({
    queryKey: daemonKeys.projects(),
    queryFn: () => client.listProjects(),
  });
}

export function projectQuery(client: Client, tag: string) {
  return queryOptions({
    queryKey: daemonKeys.project(tag),
    queryFn: () => client.readProject(tag),
  });
}

export function schedulesQuery(client: Client) {
  return queryOptions({
    queryKey: daemonKeys.schedules(),
    queryFn: () => client.listSchedules(),
  });
}

export function tasksQuery(client: Client, tag: string) {
  return queryOptions({
    queryKey: daemonKeys.tasks(tag),
    queryFn: () => client.listTasks(tag),
  });
}

export function filesQuery(client: Client, tag: string) {
  return queryOptions({
    queryKey: daemonKeys.files(tag),
    queryFn: () => client.listProjectFiles(tag),
  });
}

export type ProjectFileRead = {
  /** The last good read: a text, or a picture, whose bytes `projectPicturePath` names. */
  file: { version: string; kind: "text"; text: string } | { version: string; kind: "image" } | undefined;
  /** Why the last read gave no file. */
  failure: Failure["code"] | "no-answer" | undefined;
};

/** The address of a picture. Each version has its own, so a changed picture loads again. */
export function projectPicturePath(tag: string, path: string, version: string): string {
  const query = { path, version } satisfies ProjectFileQuery;
  return DAEMON_PATH_PREFIX + buildPath(routes.readProjectPicture, { project: tag }, query);
}

/**
 * A failed read is an answer, not an error: the query keeps the last good read
 * beside the failure, and an equal failure gives an equal result.
 */
export function projectFileQuery(client: Client, tag: string, path: string) {
  const queryKey = daemonKeys.projectFile(tag, path);

  return queryOptions({
    queryKey,
    queryFn: async ({ client: queryClient }): Promise<ProjectFileRead> => {
      const last = queryClient.getQueryData<ProjectFileRead>(queryKey)?.file;

      try {
        const { data } = await client.readProjectFile(tag, path, last?.version);
        if (!data.changed) {
          return { file: last, failure: undefined };
        }
        const { version, kind } = data;
        return { file: kind === "text" ? { version, kind, text: data.text } : { version, kind }, failure: undefined };
      } catch (error) {
        return { file: last, failure: error instanceof ProtocolError ? error.failure.code : "no-answer" };
      }
    },
    staleTime: 0,
  });
}

export function taskSearchQuery(client: Client, tag: string, q: string) {
  return queryOptions({
    queryKey: daemonKeys.taskSearch(tag, q),
    queryFn: () => client.listTasks(tag, { q }),
  });
}

export function taskQuery(client: Client, tag: string, id: string) {
  return queryOptions({
    queryKey: daemonKeys.task(tag, id),
    queryFn: () => client.readTask(tag, id),
  });
}

export function taskChatsQuery(client: Client, tag: string, id: string) {
  return queryOptions({
    queryKey: daemonKeys.taskChats(tag, id),
    queryFn: () => client.listChats(tag, id),
  });
}

/** `id` is the id of the task, or `undefined` for a chat of the project. */
export function chatQuery<Id extends string | undefined>(client: Client, tag: string, id: Id, chat: number) {
  return queryOptions({
    queryKey: chatRecordKey({ tag, task: id, chat }),
    queryFn: () => client.readChat(tag, id, chat),
  });
}

export function chatListQuery(client: Client, filter: ChatFilter) {
  return infiniteQueryOptions({
    queryKey: daemonKeys.chatList(filter),
    queryFn: ({ pageParam }) => client.listAllChats(pageParam === undefined ? filter : { ...filter, after: pageParam }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: (page: Success<ChatListPage>) => page.data.next,
  });
}

/** `id` is the id of the task, or `undefined` for a chat of the project. */
export function chatItemQuery(client: Client, tag: string, id: string | undefined, chat: number) {
  return queryOptions({
    queryKey: id === undefined ? daemonKeys.projectChatItem(tag, chat) : daemonKeys.chatItem(id, chat),
    queryFn: (): Promise<Success<AnyChatListItem>> => (
      id === undefined ? client.readProjectChatItem(tag, chat) : client.readChatItem(id, chat)
    ),
  });
}

export function agentStateQuery(client: Client) {
  return queryOptions({
    queryKey: daemonKeys.agentState(),
    queryFn: () => client.readAgentState(),
  });
}

export function agentOptionsQuery(client: Client, agent: ChatAgent) {
  return queryOptions({
    queryKey: daemonKeys.agentOptions(agent),
    queryFn: () => client.readAgentOptions(agent),
  });
}

export function agentCommandsQuery(client: Client, tag: string, agent: ChatAgent) {
  return queryOptions({
    queryKey: daemonKeys.agentCommands(tag, agent),
    queryFn: () => client.readAgentCommands(tag, agent),
  });
}

/**
 * Answers `null`, with no request, for a name no URL segment can carry: a task
 * file names its workflow as free text, and the client throws a plain `Error`
 * for such a name. Answers `null` for a refusal too, since a workflow that does
 * not resolve says something about the task files that name it, not about the
 * board. Any other error is thrown.
 */
export function workflowQuery(client: Client, name: string) {
  return queryOptions({
    queryKey: daemonKeys.workflow(name),
    queryFn: async (): Promise<Success<Workflow> | null> => {
      try {
        buildPath(routes.readWorkflow, { workflow: name });
      } catch {
        return null;
      }

      try {
        return await client.readWorkflow(name);
      } catch (error) {
        if (error instanceof ProtocolError) {
          return null;
        }
        throw error;
      }
    },
  });
}

export function workflowsQuery(client: Client) {
  return queryOptions({
    queryKey: daemonKeys.workflowList(),
    queryFn: () => client.listWorkflows(),
  });
}

/**
 * An entry stays for the whole session: the gate reads the start status again
 * when the cache holds no entry. Each answer of a full read also goes into the
 * entry of `agentSetupQuery`.
 */
export function setupQuery(client: Client, query: SetupQuery) {
  return queryOptions({
    queryKey: [...daemonKeys.setup(), query.mode, query.skipSkill],
    queryFn: async ({ client: queryClient }) => {
      const answer = await client.readSetup(query);

      if (query.mode === "full") {
        queryClient.setQueryData(agentSetupQuery(client).queryKey, answer);
      }
      return answer;
    },
    gcTime: Infinity,
  });
}

/**
 * The agents of New chat and of the step controls, with their readiness, which
 * only the full read checks. New chat reads again at each mount and shows the
 * last answer of the session meanwhile; the step controls read at the moments
 * of `use-start-agents.ts`. The library does not read again on a focus of the
 * window, so the New chat pickers do not change while the user types.
 */
export function agentSetupQuery(client: Client) {
  return queryOptions({
    queryKey: daemonKeys.agentSetup(),
    queryFn: () => client.readSetup({ mode: "full", skipSkill: true }),
    staleTime: 0,
    gcTime: Infinity,
    refetchOnWindowFocus: false,
  });
}

export function userConfigQuery(client: Client) {
  return queryOptions({
    queryKey: daemonKeys.config(),
    queryFn: () => client.readUserConfig(),
  });
}

export const UPDATE_STATES = ["none", "available", "installing", "ready", "failed"] as const;

export type UpdateState = (typeof UPDATE_STATES)[number];

/**
 * What the app says about an update of itself. In `none` the version and the
 * release page are empty; the progress counts only in `installing` and the
 * error only in `failed`.
 */
export type Update = {
  state: UpdateState;
  current: string;
  version: string;
  releaseUrl: string;
  progress: number;
  error: string;
};

/** The keys of what the app answers itself, apart from everything the daemon said. */
export const appKeys = {
  update: () => ["app", "update"] as const,
  browsers: () => ["app", "browsers"] as const,
  editors: () => ["app", "editors"] as const,
};

function stringOrEmpty(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/**
 * The update an answer states, or `null` for an answer of another shape. Every
 * state but `none` names its version and its release page.
 */
export function readUpdate(value: unknown): Update | null {
  if (typeof value !== "object" || value === null) {
    return null;
  }

  const answer = value as Record<string, unknown>;
  const state = UPDATE_STATES.find((known) => known === answer.state);
  const named = state === "none" || (typeof answer.version === "string" && typeof answer.releaseUrl === "string");
  if (state === undefined || typeof answer.current !== "string" || !named) {
    return null;
  }

  return {
    state,
    current: answer.current,
    version: stringOrEmpty(answer.version),
    releaseUrl: stringOrEmpty(answer.releaseUrl),
    progress: typeof answer.progress === "number" ? answer.progress : 0,
    error: stringOrEmpty(answer.error),
  };
}

/**
 * Answers `null` where no app answers: in a browser during development the path
 * reaches the dev server, which serves its page.
 */
export function updateQuery() {
  return queryOptions({
    queryKey: appKeys.update(),
    queryFn: async (): Promise<Update | null> => {
      try {
        const response = await fetch(`${APP_PATH_PREFIX}/update`);

        return response.ok ? readUpdate(await response.json()) : null;
      } catch {
        return null;
      }
    },
  });
}

export function browsersQuery() {
  return queryOptions({ queryKey: appKeys.browsers(), queryFn: listBrowsers });
}

export function editorsQuery() {
  return queryOptions({ queryKey: appKeys.editors(), queryFn: listEditors });
}

export type WorkflowRead
  = | { ok: true; workflow: Workflow; diagnostics: Diagnostic[] }
    | { ok: false; failure: Failure; status: number };

/** The engine accepts a blank `title`, which would render as nothing, so a blank title falls back to the name. */
export function workflowTitle(read: WorkflowRead | undefined, name: string): string {
  const title = read?.ok === true ? read.workflow.title : undefined;
  return title === undefined || title.trim() === "" ? name : title;
}

/**
 * A refusal is an answer, not an error: a file broken by hand is what the
 * workflows screens show, and the query keeps showing it across a refetch.
 */
export function workflowReadQuery(client: Client, name: string) {
  return queryOptions({
    queryKey: daemonKeys.workflowRead(name),
    queryFn: async (): Promise<WorkflowRead> => {
      try {
        const { data, diagnostics } = await client.readWorkflow(name);
        return { ok: true, workflow: data, diagnostics };
      } catch (error) {
        if (error instanceof ProtocolError) {
          return { ok: false, failure: error.failure, status: error.status };
        }
        throw error;
      }
    },
  });
}
