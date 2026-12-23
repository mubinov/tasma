import type { ProjectSummary } from "@tasma/protocol";
import { useState } from "react";
import { boardOrder } from "./board";

/**
 * The selected project of a dialog, and the projects of its menu. A selected
 * project that leaves `projects` stays selected, and stays in the menu.
 *
 * @param tag On the first render, the tag of one of `projects`.
 */
export function useSelectedProject<Project extends ProjectSummary>(
  projects: readonly Project[],
  tag: string,
): { selected: Project; menuProjects: readonly Project[] } {
  const current = projects.find((project) => project.tag === tag);
  const [kept, setKept] = useState(current!);
  if (current !== undefined && current !== kept) {
    setKept(current);
  }
  const selected = current ?? kept;
  const menuProjects = current === undefined
    ? boardOrder(projects.map((project) => project.tag), [tag])
        .map((menuTag) => projects.find((project) => project.tag === menuTag) ?? selected)
    : projects;

  return { selected, menuProjects };
}
