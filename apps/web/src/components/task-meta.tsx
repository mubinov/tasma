import type { Config, Frontmatter } from "@tasma/protocol";
import type { ReactNode } from "react";
import { isTopPriority, type StepView } from "../lib/board";
import { StepMark } from "./step-view";

type TaskMetaProps = {
  /** With the pending writes applied. */
  frontmatter: Frontmatter;
  config: Config;
  view: StepView;
  /** After the step. */
  children?: ReactNode;
};

/** The line under the title of a task: its status, its priority and its step. */
export function TaskMeta({ frontmatter: { status, priority }, config, view, children }: TaskMetaProps): ReactNode {
  return (
    <div data-find-scope="header" className="mt-2.5 flex flex-wrap items-center gap-x-3.5 gap-y-2 text-sm text-subtle">
      <span className="inline-flex min-h-5.5 items-center rounded-control border border-line bg-surface-2 px-2 text-text">
        {status}
      </span>
      {priority !== undefined && (
        <span className={isTopPriority(priority, config.priorities) ? "font-medium text-text" : undefined}>
          {priority}
        </span>
      )}
      {view.kind !== "none" && (
        <span className="inline-flex items-center gap-2">
          <StepMark view={view} />
        </span>
      )}
      {children}
    </div>
  );
}
