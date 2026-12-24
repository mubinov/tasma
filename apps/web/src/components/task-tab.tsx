import { Button } from "@base-ui/react/button";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { currentStep, type Chat, type Comment, type Project, type Task } from "@tasma/protocol";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { projectQuery, taskChatsQuery, taskQuery } from "../api/queries";
import { isFinalStatus, stepView, tagOf } from "../lib/board";
import { isChatMissing } from "../lib/chat-messages";
import { targetKey, type PanelTarget } from "../lib/side-panel-targets";
import { subjectWords } from "../lib/unsaved-words";
import { useKeptScroll } from "../lib/use-kept-scroll";
import { useLiveTask } from "../lib/use-live-task";
import { useRemovedFocus } from "../lib/use-removed-focus";
import { useNoticeStore } from "../store/notices";
import { panelView, useSidePanelStore } from "../store/side-panel";
import { CommentFold, CommentFoldButton, CommentMeta } from "./comment-card";
import { BUTTON_CLASS } from "./control-classes";
import { TaskPageLink } from "./link-menu";
import { Markdown } from "./markdown";
import type { PanelContentProps } from "./side-panel-kinds";
import { TaskChats } from "./task-chats";
import { TaskMeta } from "./task-meta";

type TaskTarget = Extract<PanelTarget, { kind: "task" }>;

/** `stale` shows the data of an earlier read. */
type ReadState = "loading" | "missing" | "failed" | "stale" | "read";

function stateWords(task: string, state: ReadState): string {
  switch (state) {
    case "loading":
      return `Loading ${task}`;
    case "missing":
      return `${task} does not exist.`;
    case "failed":
      return `${task} cannot be read.`;
    case "stale":
      return `${task} cannot be read now. This is the last version.`;
    case "read":
      return "";
  }
}

/**
 * A screen reader can stay silent for a live region that enters the page with
 * its text. The text of the mount is thus outside the region, and the spoken
 * region of the shell announces it.
 */
function StateLine({ text }: { text: string }): ReactNode {
  const [initial] = useState(text);
  const [changed, setChanged] = useState(false);
  const className = "px-5 pt-4.5 text-sm text-subtle wrap-anywhere";
  const live = changed ? text : "";

  if (!changed && text !== initial) {
    setChanged(true);
  }

  useEffect(() => {
    if (initial !== "") {
      useNoticeStore.getState().announce(initial);
    }
  }, [initial]);

  return (
    <>
      {!changed && initial !== "" && <p className={className}>{initial}</p>}
      <p role="status" className={live === "" ? undefined : className}>{live}</p>
    </>
  );
}

/** A task in the side panel, for reading. */
export function TaskTab({ main, target }: PanelContentProps<TaskTarget>): ReactNode {
  const { client } = useRouter().options.context;
  const id = target.task;
  const tag = tagOf(id);
  const taskRead = useQuery(taskQuery(client, tag, id));
  const projectRead = useQuery(projectQuery(client, tag));
  const chatsRead = useQuery(taskChatsQuery(client, tag, id));
  const reads = [taskRead, projectRead, chatsRead];
  const needed = [taskRead, projectRead];
  const rootRef = useRef<HTMLDivElement>(null);
  // A new read clears the error of a query with no data, so the last state that a read ended in is kept here.
  const [ended, setEnded] = useState<ReadState>("loading");
  const task = taskRead.data?.data;
  const project = projectRead.data?.data;
  let state = ended;

  useRemovedFocus(rootRef);

  if (reads.every((read) => !read.isPending)) {
    if (needed.some((read) => isChatMissing(read.error))) {
      state = "missing";
    } else if (task === undefined || project === undefined) {
      state = "failed";
    } else {
      state = needed.some((read) => read.isError) ? "stale" : "read";
    }
  }
  if (state !== ended) {
    setEnded(state);
  }

  function tryAgain(): void {
    setEnded("loading");
    for (const read of reads) {
      if (read.isError) {
        void read.refetch();
      }
    }
  }

  return (
    <div ref={rootRef}>
      {/*
        The scroll padding keeps a focused element and its ring clear of the bar. WebKit applies it to the controls of
        the bar too, so there is none while the bar holds the focus. A change of the min-height of the scroll container
        stops the scroll that WebKit's scroll anchoring makes for a change of the scroll padding.
      */}
      <div className="sticky top-0 z-(--layer-top-bar) flex h-12 items-center justify-between gap-3 border-b border-line bg-surface px-5 text-sm text-dim [[role=tabpanel]:has(&:focus-within)]:min-h-px [[role=tabpanel]:has(&:not(:focus-within))]:scroll-pt-14">
        <span>Task</span>
        {state !== "missing" && <TaskPageLink task={id} className={BUTTON_CLASS}>Open task page</TaskPageLink>}
      </div>
      <StateLine text={stateWords(id, state)} />
      {state === "failed" && (
        <Button type="button" onClick={tryAgain} className={`mx-5 mt-3 ${BUTTON_CLASS}`}>
          Try again
        </Button>
      )}
      {(state === "read" || state === "stale") && task !== undefined && project !== undefined && (
        <TaskContent main={main} target={target} task={task} project={project} chats={chatsRead.data?.data ?? []} />
      )}
    </div>
  );
}

type TaskContentProps = PanelContentProps<TaskTarget> & {
  task: Task;
  project: Project;
  chats: readonly Chat[];
};

function TaskContent({ main, target, task, project, chats }: TaskContentProps): ReactNode {
  const { client } = useRouter().options.context;
  const { frontmatter, body, comments = [] } = task;
  const { id, title } = frontmatter;
  const { config, path: folder } = project;
  const tag = tagOf(target.task);
  const { frontmatter: live, workflow } = useLiveTask(client, tag, frontmatter);
  const final = isFinalStatus(live.status, config.final_statuses);
  const contentRef = useRef<HTMLDivElement>(null);
  const commentsId = useId();

  useKeptScroll(main, target, contentRef);

  return (
    <div ref={contentRef} className="px-5 pt-4.5 pb-7">
      {/* The title comes first in the DOM, so it is read before the id shown above it. */}
      <div className="flex flex-col-reverse gap-1">
        <h2 className="font-chrome text-xl font-semibold wrap-anywhere">{title}</h2>
        <p className="font-mono text-sm text-dim">{id}</p>
      </div>
      <TaskMeta frontmatter={live} config={config} view={stepView(live, final, workflow)} />
      <TaskChats
        tag={tag}
        task={target.task}
        chats={chats}
        stateful={!final}
        currentStep={currentStep(live, workflow)}
        level={3}
        place={{ kind: "panel", main }}
      />
      {body.trim() !== "" && (
        <div className="mt-8 max-w-2xl">
          <Markdown text={body} base={3} title={title} folder={folder} tag={tag} />
        </div>
      )}
      {comments.length > 0 && (
        <section aria-labelledby={commentsId} className="mt-8 max-w-2xl">
          {/* The space separates the words in speech; flex drops it from the layout. */}
          <h3 id={commentsId} className="flex items-baseline font-chrome text-lg font-semibold">
            Comments
            {" "}
            <span className="ml-1.5 text-xs-plus font-normal text-dim">{comments.length}</span>
          </h3>
          {/* The role is stated rather than inherited: list-style: none drops it in WebKit. */}
          <ol role="list">
            {comments.map((comment) => {
              const hasText = comment.body.trim() !== "";

              // The open state starts again when a read gives the comment text or takes it away.
              return (
                <li key={`${String(comment.id)} ${String(hasText)}`}>
                  <TabComment main={main} target={target} comment={comment} hasText={hasText} folder={folder} />
                </li>
              );
            })}
          </ol>
        </section>
      )}
    </div>
  );
}

type TabCommentProps = PanelContentProps<TaskTarget> & {
  comment: Comment;
  hasText: boolean;
  folder: string | undefined;
};

function TabComment({ main, target, comment, hasText, folder }: TabCommentProps): ReactNode {
  const { id, title, author, created, body, collapsed } = comment;
  const tab = targetKey(target);
  const titleId = useId();
  const words = subjectWords({ kind: "comment", id });
  const [startOpen] = useState(() => hasText && (panelView(main, tab)?.comments?.get(id) ?? collapsed !== true));

  function keepOpenState(open: boolean): void {
    const comments = new Map(panelView(main, tab)?.comments).set(id, open);
    useSidePanelStore.getState().saveView(main, tab, { comments });
  }

  return (
    <CommentFold
      id={id}
      titleId={titleId}
      startOpen={startOpen}
      onOpenChange={keepOpenState}
      findActive={false}
      revealRequest={undefined}
      text={hasText ? body : null}
      base={5}
      folder={folder}
      tag={tagOf(target.task)}
      header={(
        <div className="px-4 py-3 group-data-open/comment:border-b group-data-open/comment:border-line group-data-open/comment:pb-2">
          <div className="flex items-center gap-1">
            <h4 id={titleId} className="mr-2 min-w-0 flex-1 font-chrome text-base font-medium wrap-anywhere">
              {title.trim() === "" ? words : title}
            </h4>
            {hasText && <CommentFoldButton words={words} titleId={titleId} />}
          </div>
          <CommentMeta id={id} author={author} created={created} />
        </div>
      )}
    />
  );
}
