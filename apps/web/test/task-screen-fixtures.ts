import type { Comment, Diagnostic, Frontmatter, TaskEntry, TransportReply, Workflow } from "@tasma/protocol";
import { screen, within } from "@testing-library/react";
import { stubTransport, successReply } from "./helpers";

/** One task of one invented project, as the task page and its property controls both read it. */
const CONFIG = {
  statuses: ["Backlog", "In Progress", "Done"],
  default_status: "Backlog",
  final_statuses: ["Done"],
  priorities: ["high", "medium", "low"],
  workflows: ["dev"],
  instructions: [],
};

const PROJECT = { tag: "SAGA", name: "Saga", path: "/repos/saga", live: true, config: CONFIG };

/** The project with the workflows `dev` and `docs`. */
export const TWO_WORKFLOWS_PROJECT = { ...PROJECT, config: { ...CONFIG, workflows: ["dev", "docs"] } };

export const WORKFLOW: Workflow = {
  name: "dev",
  file: "/w/dev/workflow.yml",
  instructions: [],
  steps: [
    { name: "research", file: "/w/dev/research.md", owner: "agent" },
    { name: "approve", file: "/w/dev/approve.md", owner: "human" },
  ],
};

/** Its first step has another name than the first step of `WORKFLOW`. */
export const DOCS_WORKFLOW: Workflow = {
  name: "docs",
  file: "/w/docs/workflow.yml",
  instructions: [],
  steps: [
    { name: "outline", file: "/w/docs/outline.md", owner: "agent" },
    { name: "publish", file: "/w/docs/publish.md", owner: "human" },
  ],
};

export const TASK_PATH = "/projects/SAGA/tasks/SAGA-3";

export const LISTING_PATH = "/projects/SAGA/tasks";

export function frontmatter(fields: Partial<Frontmatter> = {}): Frontmatter {
  return {
    id: "SAGA-3",
    title: "Build the parser",
    status: "In Progress",
    created: "2026-09-01T10:00:00Z",
    updated: "2026-09-01T10:00:00Z",
    next_comment_id: 1,
    ...fields,
  };
}

export function comment(id: number, fields: Partial<Comment> = {}): Comment {
  return {
    id,
    title: `Note ${String(id)}`,
    created: "2026-09-02T10:00:00Z",
    body: `Body of note ${String(id)}.`,
    ...fields,
  };
}

type TaskParts = {
  fields?: Partial<Frontmatter>;
  body?: string;
  comments?: Comment[];
  diagnostics?: Diagnostic[];
};

export function task({ fields = {}, body = "", comments = [], diagnostics = [] }: TaskParts = {}): TransportReply {
  return successReply({ frontmatter: frontmatter(fields), body, comments }, diagnostics);
}

export function entry(id: string, status: string, title: string): TaskEntry {
  return { id, path: `/repos/saga/tasks/${id}.md`, blocked: false, frontmatter: frontmatter({ id, status, title }) };
}

export function listing(entries: TaskEntry[] = []): TransportReply {
  return successReply({ entries, excluded: [] });
}

export function daemon(replies: Record<string, TransportReply> = {}) {
  return stubTransport({
    "/projects": successReply([{ tag: "SAGA", name: "Saga", path: "/repos/saga" }]),
    "/projects/SAGA": successReply(PROJECT),
    "/workflows/dev": successReply(WORKFLOW),
    [TASK_PATH]: task(),
    [`${TASK_PATH}/chats`]: successReply([]),
    [LISTING_PATH]: listing(),
    ...replies,
  });
}

export function metaLine(): HTMLElement {
  return screen.getByRole("heading", { level: 1 }).parentElement!.nextElementSibling as HTMLElement;
}

export function sidebar(): HTMLElement {
  return screen.getByRole("complementary", { name: "Task details" });
}

/** The value of a sidebar row. A relation row holds its label in a span, beside its pencil. */
export function field(label: string): HTMLElement {
  const text = within(sidebar()).getByText(label, { selector: "dt, dt > span" });

  return text.closest("dt")!.nextElementSibling as HTMLElement;
}

export function backLink(): HTMLElement {
  return within(screen.getByRole("main")).getByRole("link", { name: "Tasks" });
}

/** The back link while the last list screen shown is Chats. The sidebar holds a link of the same name. */
export function chatsBackLink(): HTMLElement {
  return within(screen.getByRole("main")).getByRole("link", { name: "Chats" });
}

export function topBar(): HTMLElement {
  return within(screen.getByRole("main")).getByRole("link", { name: /^(?:Tasks|Chats)$/ }).parentElement!.parentElement!;
}

export function commentCard(title: string): HTMLElement {
  return screen.getByRole("article", { name: title });
}

/** The fold control of a comment card, which the menu button stands beside. */
export function caret(title: string): HTMLElement {
  return within(commentCard(title)).getByRole("button", { name: /^Comment #\d+ text$/ });
}

/** Absent for a comment with no body, which draws no panel to fold. */
export function noCaret(title: string): HTMLElement | null {
  return within(commentCard(title)).queryByRole("button", { name: /^Comment #\d+ text$/ });
}
