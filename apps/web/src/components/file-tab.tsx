import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef, type ReactNode } from "react";
import { appAvailable } from "../api/app";
import { projectFileQuery, projectsQuery, type ChatPlace, type ProjectFileRead } from "../api/queries";
import { openFileLink } from "../lib/file-link";
import { pathIn } from "../lib/path-in";
import { targetKey, targetTitle, type FileTarget } from "../lib/side-panel-targets";
import { useRemovedFocus } from "../lib/use-removed-focus";
import { reopenNotice, useNoticeStore } from "../store/notices";
import { panelView, useSidePanelStore } from "../store/side-panel";
import { BUTTON_CLASS } from "./control-classes";
import { FileView, type FilePlace } from "./file-view";
import type { PanelContentProps } from "./side-panel-kinds";

const READ_INTERVAL_MS = 2000;

function failureWords(name: string, failure: NonNullable<ProjectFileRead["failure"]>): string {
  switch (failure) {
    case "file-not-found":
      return `${name} does not exist.`;
    case "file-too-large":
      return `${name} is larger than 5 MB.`;
    case "file-not-text":
      return `${name} is not a text file.`;
    case "file-outside-project":
      return `${name} is outside the project folder.`;
    default:
      return `${name} cannot be read.`;
  }
}

function stateWords(name: string, read: ProjectFileRead | undefined): string {
  if (read?.failure === undefined) {
    return "";
  }
  const words = failureWords(name, read.failure);
  return read.file === undefined ? words : `${words} This is the last version.`;
}

/** Announces each new state, also that of the mount, and the end of a state. */
function useStateAnnouncements(name: string, state: string): void {
  const announcedRef = useRef("");

  useEffect(() => {
    const { announce } = useNoticeStore.getState();
    if (state !== "") {
      announce(state);
    } else if (announcedRef.current !== "") {
      announce(`${name} can be read again.`);
    }
    announcedRef.current = state;
  }, [name, state]);
}

/** Where the tab was when it left the page. A new link to a line gives the tab another target, which jumps. */
function keptPlace(main: ChatPlace, target: FileTarget): FilePlace | undefined {
  const view = panelView(main, targetKey(target));

  // `FileTab` saves the target together with the place.
  return view?.shownTarget === target
    ? { scrollTop: view.scrollTop!, scrollLeft: view.scrollLeft!, source: view.source! }
    : undefined;
}

function hasLine(target: FileTarget): target is FileTarget & { line: number } {
  return target.line !== undefined;
}

/** A file of a project in the side panel, for reading. It follows the changes on disk while it is on the page. */
export function FileTab({ main, target }: PanelContentProps<FileTarget>): ReactNode {
  const { client } = useRouter().options.context;
  const { tag, path, line } = target;
  const name = targetTitle(target, main);
  const read = useQuery({ ...projectFileQuery(client, tag, path), refetchInterval: READ_INTERVAL_MS }).data;
  const folder = useQuery(projectsQuery(client)).data?.data.find((project) => project.tag === tag)?.path;
  const rootRef = useRef<HTMLDivElement>(null);
  const state = stateWords(name, read);

  useRemovedFocus(rootRef);
  useStateAnnouncements(name, state);

  function header(viewButton: ReactNode): ReactNode {
    return (
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line px-3.5 py-1.5 text-sm text-dim">
        <span dir="ltr" className="min-w-0 grow basis-48 font-mono text-xs-plus text-text wrap-anywhere">
          {folder === undefined ? path : pathIn(path, folder)}
        </span>
        <span>Read-only</span>
        {viewButton}
        {appAvailable() && read?.failure !== "file-not-found" && (
          <button
            type="button"
            onClick={() => {
              void openFileLink(path, line, reopenNotice);
            }}
            className={BUTTON_CLASS}
          >
            Open in editor
          </button>
        )}
      </div>
    );
  }

  return (
    <div ref={rootRef} className="h-full">
      {read?.file === undefined
        ? (
            <>
              {header(null)}
              {state !== "" && <p className="px-3.5 py-4 text-sm text-subtle wrap-anywhere">{state}</p>}
            </>
          )
        : (
            <FileView
              name={name}
              text={read.file.text}
              target={hasLine(target) ? target : undefined}
              folder={path.slice(0, path.lastIndexOf("/"))}
              tag={tag}
              headingBase={3}
              start={keptPlace(main, target)}
              onLeave={(place) => {
                useSidePanelStore.getState().saveView(main, targetKey(target), { ...place, shownTarget: target });
              }}
              renderHeader={(viewButton) => (
                <>
                  {header(viewButton)}
                  {state !== "" && (
                    <p className="shrink-0 border-b border-line px-3.5 py-2 text-sm text-subtle wrap-anywhere">{state}</p>
                  )}
                </>
              )}
            />
          )}
    </div>
  );
}
