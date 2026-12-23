import type { ProjectSummary } from "@tasma/protocol";

/** The name and the tag of a project, as a sentence says them. */
export function projectWords({ name, tag }: ProjectSummary): string {
  return name === undefined ? tag : `${name} ${tag}`;
}
