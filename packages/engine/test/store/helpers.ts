import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { onTestFinished } from "vitest";
import {
  type ChatInput,
  openProject,
  type Project,
  type ProjectChatInput,
  type StoreDiagnostic,
  TaskStoreError,
} from "@tasma/engine";

export const PROJECT = "SAGA";

export const TIMESTAMP = "2026-01-01T00:00:00+03:00";

/** A temp `<root>` with no project directory in it, removed when the test ends. */
export async function bareRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "tasma-store-"));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  return root;
}

/** The same, holding the `projects/<PROJ>/` directory every operation needs. */
export async function tempRoot(project: string = PROJECT): Promise<string> {
  const root = await bareRoot();
  await mkdir(join(root, "projects", project), { recursive: true });
  return root;
}

/**
 * The same, holding one project directory per tag, for a caller that reads the
 * whole tree rather than one project of it.
 */
export async function projectsRoot(...tags: string[]): Promise<string> {
  const root = await bareRoot();
  for (const tag of tags) await mkdir(projectDir(root, tag), { recursive: true });
  return root;
}

export function projectDir(root: string, project: string = PROJECT): string {
  return join(root, "projects", project);
}

export function tasksDir(root: string, project: string = PROJECT): string {
  return join(projectDir(root, project), "tasks");
}

export function chatsDir(root: string, project: string = PROJECT): string {
  return join(projectDir(root, project), "chats");
}

/** The directory of one chat: the digits of the task id as written, then the chat number. */
export function chatDir(root: string, digits: string, chat: number, project: string = PROJECT): string {
  return join(chatsDir(root, project), digits, String(chat));
}

/** The directory of the chats of a project that belong to no task. */
export function projectChatsDir(root: string, project: string = PROJECT): string {
  return join(chatsDir(root, project), "project");
}

/** The directory of one chat of a project that belongs to no task. */
export function projectChatDir(root: string, chat: number, project: string = PROJECT): string {
  return join(projectChatsDir(root, project), String(chat));
}

/** What a create of a chat states, for a test that does not care which chat it makes. */
export const CHAT_INPUT: ChatInput = { step: "build", agent: "claude", folder: "/srv/saga" };

/** The same for a chat of a project that belongs to no task. */
export const PROJECT_CHAT_INPUT: ProjectChatInput = { title: "Plan the spring release", agent: "codex", folder: "/srv/saga" };

export function userConfig(root: string): string {
  return join(root, "config.yml");
}

export function projectConfig(root: string, project: string = PROJECT): string {
  return join(projectDir(root, project), "config.yml");
}

export function statePath(root: string, project: string = PROJECT): string {
  return join(projectDir(root, project), "state.yml");
}

/** The name one task file stands under in a temp tree. */
export function taskFile(root: string, id: string, project: string = PROJECT): string {
  return join(tasksDir(root, project), `${id}.md`);
}

/** A handle on the temp project, which is what almost every test calls through. */
export function project(root: string): Project {
  return openProject({ project: PROJECT, root });
}

/** Writes a file, creating the directories above it. */
export async function plant(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text, "utf8");
}

/**
 * One project of a tree: its directory, its `tasks/` and one file per entry of
 * `tasks`, keyed by the name each stands under. What the project states about
 * itself is planted separately, so a test decides whether it states anything.
 */
export async function plantProject(root: string, tag: string, tasks: Record<string, string> = {}): Promise<void> {
  await mkdir(tasksDir(root, tag), { recursive: true });
  for (const [name, text] of Object.entries(tasks)) {
    await plant(join(tasksDir(root, tag), name), text);
  }
}

export function read(path: string): Promise<string> {
  return readFile(path, "utf8");
}

/** A task file as a hand edit or an earlier write leaves it. `extra` holds further frontmatter lines. */
export function taskText(id: string, extra = ""): string {
  return `---
id: ${id}
title: Planted
status: To Do
created: "${TIMESTAMP}"
updated: "${TIMESTAMP}"
next_comment_id: 1
${extra}---

Body.
`;
}

/** Runs a call and returns the `TaskStoreError` it must reject with. */
export async function storeError(call: Promise<unknown>): Promise<TaskStoreError> {
  try {
    await call;
  } catch (error) {
    if (error instanceof TaskStoreError) return error;
    throw error;
  }
  throw new Error("the call did not reject");
}

/** The same for a call that throws as it stands, rather than rejecting. */
export function storeFault(build: () => unknown): TaskStoreError {
  try {
    build();
  } catch (error) {
    if (error instanceof TaskStoreError) return error;
    throw error;
  }
  throw new Error("the call did not throw");
}

/** The codes of a diagnostic array, which is what a test asserts on. */
export function codes(diagnostics: StoreDiagnostic[]): string[] {
  return diagnostics.map((diagnostic) => diagnostic.code);
}

/**
 * A real directory under a temp tree, created with everything above it. A
 * resolution checks both the directory it is given and the folder every project
 * declares against the filesystem, so no test states a path that stands for
 * nothing.
 */
export async function folderIn(root: string, ...segments: string[]): Promise<string> {
  const path = join(root, ...segments);
  await mkdir(path, { recursive: true });
  return path;
}

export function schedulesPath(root: string, project: string = PROJECT): string {
  return join(projectDir(root, project), "schedules.yml");
}

export function scheduleRunsPath(root: string, project: string = PROJECT): string {
  return join(projectDir(root, project), "schedule-runs.json");
}
