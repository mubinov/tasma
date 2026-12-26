import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useRef, type ReactNode } from "react";
import { appAvailable } from "../api/app";
import { projectFileQuery, projectPicturePath, projectsQuery, type ChatPlace } from "../api/queries";
import { openFileLink } from "../lib/file-link";
import { pathIn } from "../lib/path-in";
import { targetKey, targetTitle, type FileTarget } from "../lib/side-panel-targets";
import { useFileState } from "../lib/use-file-state";
import { useRemovedFocus } from "../lib/use-removed-focus";
import { useStateAnnouncements } from "../lib/use-state-announcements";
import { reopenNotice } from "../store/notices";
import { panelView, useSidePanelStore, type TabView } from "../store/side-panel";
import { BUTTON_CLASS } from "./control-classes";
import { FileView, type FilePlace } from "./file-view";
import { PictureView, type PicturePlace } from "./picture-view";
import type { PanelContentProps } from "./side-panel-kinds";

const READ_INTERVAL_MS = 2000;

/** Where the tab was when it left the page. A new link to a line gives the tab another target, which jumps. */
function keptPlace(main: ChatPlace, target: FileTarget): FilePlace | undefined {
  const view = panelView(main, targetKey(target));

  // `FileTab` saves the target together with the place.
  return view?.shownTarget === target
    ? { scrollTop: view.scrollTop!, scrollLeft: view.scrollLeft!, source: view.source!, zoom: view.zoom }
    : undefined;
}

/** `keptPlace` for a picture that is not a text. It has no lines, so a new link to a line does not move it. */
function keptPicture(main: ChatPlace, target: FileTarget): PicturePlace | undefined {
  const view = panelView(main, targetKey(target));

  return view?.zoom === undefined
    ? undefined
    : { scrollTop: view.scrollTop!, scrollLeft: view.scrollLeft!, zoom: view.zoom };
}

function hasLine(target: FileTarget): target is FileTarget & { line: number } {
  return target.line !== undefined;
}

/**
 * A text file or a picture in the side panel, for reading. It follows the changes on disk while it is on the page.
 */
export function FileTab({ main, target }: PanelContentProps<FileTarget>): ReactNode {
  const { client } = useRouter().options.context;
  const { tag, path, line } = target;
  const name = targetTitle(target, main);
  const read = useQuery({ ...projectFileQuery(client, tag, path), refetchInterval: READ_INTERVAL_MS }).data;
  const folder = useQuery(projectsQuery(client)).data?.data.find((project) => project.tag === tag)?.path;
  const rootRef = useRef<HTMLDivElement>(null);
  const { state: { words, last }, attempt, onEnd } = useFileState(name, read);
  const file = read?.file;

  useRemovedFocus(rootRef);
  useStateAnnouncements(name, words);

  function save(view: TabView): void {
    useSidePanelStore.getState().saveView(main, targetKey(target), view);
  }

  /** The header, and the state of a file whose last version is below it. */
  function top(viewButton: ReactNode): ReactNode {
    return (
      <>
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
        {last && <p className="shrink-0 border-b border-line px-3.5 py-2 text-sm text-subtle wrap-anywhere">{words}</p>}
      </>
    );
  }

  return (
    <div ref={rootRef} className="h-full">
      {file === undefined && (
        <>
          {top(null)}
          {words !== "" && <p className="px-3.5 py-4 text-sm text-subtle wrap-anywhere">{words}</p>}
        </>
      )}
      {file?.kind === "image" && (
        <div className="flex h-full flex-col">
          {top(null)}
          <div className="min-h-0 flex-1">
            <PictureView
              name={name}
              source={projectPicturePath(tag, path, file.version)}
              attempt={attempt}
              words={last ? "" : words}
              onEnd={onEnd}
              start={keptPicture(main, target)}
              onLeave={(place) => {
                // The place is not one of a text, which the file can become.
                save({ ...place, shownTarget: undefined });
              }}
            />
          </div>
        </div>
      )}
      {file?.kind === "text" && (
        <FileView
          name={name}
          text={file.text}
          target={hasLine(target) ? target : undefined}
          folder={path.slice(0, path.lastIndexOf("/"))}
          tag={tag}
          headingBase={3}
          start={keptPlace(main, target)}
          onLeave={(place) => {
            save({ ...place, shownTarget: target });
          }}
          renderHeader={top}
        />
      )}
    </div>
  );
}
