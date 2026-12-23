import { Menu } from "@base-ui/react/menu";
import { useMutation, useQuery, useSuspenseInfiniteQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import type { AnyChatListItem, ProjectChatSchedule, ProjectSummary, TaskEntry } from "@tasma/protocol";
import { useId, useReducer, useRef, useState, type ReactNode, type RefObject } from "react";
import {
  closeStepMoveSkipped,
  taskWriteOptions,
  usePendingChatInactive,
  usePendingChatStart,
  usePendingTaskWrites,
} from "../api/mutations";
import {
  chatItemQuery,
  chatListQuery,
  projectQuery,
  taskChatsQuery,
  taskQuery,
  tasksQuery,
  workflowQuery,
  type ChatFilter,
  type ChatPlace,
} from "../api/queries";
import { applyPending, tagOf, type TaskWrite } from "../lib/board";
import type { ChatUsage } from "../lib/chat-fold";
import { chatKey, chatListItems, markableChat, sameChat, type OpenChat } from "../lib/chat-list-announcements";
import { chatAgentName, isChatMissing } from "../lib/chat-messages";
import type { FinalFocus } from "../lib/final-focus";
import { CHAT_HEADING_MARK, focusInView } from "../lib/focus-in-view";
import {
  ArrowClockwiseIcon,
  ArrowRightIcon,
  CalendarDotsIcon,
  CheckCircleIcon,
  CircleNotchIcon,
  DotsThreeVerticalIcon,
  SidebarSimpleIcon,
} from "../lib/icons";
import { statusMoveWrites } from "../lib/order";
import { pastRunTime } from "../lib/schedule-text";
import { actionStep, STEP_ACTION_MARK, stepAction, stepMove, type StepMove } from "../lib/step-action";
import { applyPendingFrontmatter } from "../lib/task-properties";
import { useChatStart } from "../lib/use-chat-start";
import { useFocusLost } from "../lib/use-focus-lost";
import { useMinute } from "../lib/use-minute";
import { usePendingFocus } from "../lib/use-pending-focus";
import { stepMoveFailure } from "../lib/write-failure";
import { useNoticeStore } from "../store/notices";
import { MarkInactiveItem, RenameItem, type RenamedChat } from "./chat-list-item";
import { ChatBody, HeaderStateMark } from "./chat-panel";
import { ChatsLink } from "./chats-link";
import { ContextIndicator } from "./context-indicator";
import { BUTTON_CLASS, CHAT_COLUMN_CLASS, ICON_BUTTON_CLASS, MENU_ITEM_CLASS, POPUP_CLASS, POSITIONER_CLASS } from "./control-classes";
import { NewChat } from "./new-chat";
import { RestartDialog } from "./restart-dialog";
import { StepMoveDialog, type StepMoveRead } from "./step-move-dialog";
import { Tooltip } from "./tooltip";

const route = getRouteApi("/");

const CHAT_MENU_CLASS = `shrink-0 ${ICON_BUTTON_CLASS} aria-disabled:hover:border-line aria-disabled:hover:text-dim`;

type ShowPanel = {
  buttonRef: RefObject<HTMLButtonElement | null>;
  onShow: () => void;
  /** Called when the button leaves with the focus. */
  onFocusLost: () => void;
};

type DashboardChatProps = {
  /** The filter of the list on the screen. */
  filter: ChatFilter;
  open: OpenChat | undefined;
  /** The New chat view shows. */
  newChat: boolean;
  /** The project of the filter of the address. */
  filterProject: string | undefined;
  projects: readonly ProjectSummary[];
  /** The list shows beside this side. */
  listBeside: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** "Show side panel", or null when the open chat has no hidden panel. */
  showPanel: ShowPanel | null;
  /** Called when "Chats" closes the chat or the New chat view. */
  onBack: () => void;
  /** Called at Send of the New chat view. */
  onStart: (tag: string) => void;
  /** Asks to rename the open chat. `button` is the Chat menu button. */
  onRename: (chat: RenamedChat, button: HTMLElement | null) => void;
};

/** The chat side of the dashboard: the New chat view, the open chat, or a short text. */
export function DashboardChat(
  {
    filter, open, newChat, filterProject, projects, listBeside, headingRef,
    showPanel, onBack, onStart, onRename,
  }: DashboardChatProps,
): ReactNode {
  const { client } = route.useRouteContext();
  const { data } = useSuspenseInfiniteQuery(chatListQuery(client, filter));
  const items = chatListItems(data.pages);

  if (newChat) {
    return (
      <NewChat
        filterProject={filterProject}
        projects={projects}
        listBeside={listBeside}
        headingRef={headingRef}
        onBack={onBack}
        onStart={onStart}
      />
    );
  }

  if (open === undefined) {
    return (
      <div className="flex min-w-0 flex-1 items-center justify-center bg-bg px-6">
        {items.length > 0 && <p className="text-base text-subtle">Select a chat in the list.</p>}
      </div>
    );
  }

  return (
    <ChatSide
      open={open}
      listed={items.find((item) => sameChat(item, open))}
      listBeside={listBeside}
      headingRef={headingRef}
      showPanel={showPanel}
      onBack={onBack}
      onRename={onRename}
    />
  );
}

type RestartState = { step: string; restarting: boolean };

type StepItems = { restart: RestartState | null; move: StepMoveRead | null };

const NO_STEP_ITEMS: StepItems = { restart: null, move: null };

/**
 * The step items of the Chat menu of a task chat: the Restart of the chat that
 * "Open <step>" opens, and the move of the task. A pending start or restart of
 * the task allows no second action, so while one is pending only the chat that
 * it replaces has Restart, whatever the reads show: the list can hold the new
 * chat before the answer. A step change must reach the daemon before a start,
 * so while a write of the task is pending no chat has Restart. The move and the
 * workflow read use the task with its pending writes applied, so a sent move
 * takes the item away.
 */
function useStepItems(tag: string, task: string, chat: number): StepItems {
  const { client } = route.useRouteContext();
  const taskRead = useQuery(taskQuery(client, tag, task));
  const pending = usePendingTaskWrites([tag]);
  const frontmatter = taskRead.data && applyPendingFrontmatter(taskRead.data.data.frontmatter, pending.writes);
  const workflow = frontmatter?.workflow;
  const workflowRead = useQuery({ ...workflowQuery(client, workflow ?? ""), enabled: workflow !== undefined });
  const chatsRead = useQuery(taskChatsQuery(client, tag, task));
  const projectRead = useQuery(projectQuery(client, tag));
  const tasksRead = useQuery(tasksQuery(client, tag));
  const starting = usePendingChatStart(task);

  if (starting !== undefined) {
    return { restart: starting.restart === chat ? { step: starting.step, restarting: true } : null, move: null };
  }
  // Not `data` alone: a read that fails again keeps the data of the last one.
  if (frontmatter === undefined || !taskRead.isSuccess || !workflowRead.isSuccess || !chatsRead.isSuccess) {
    return NO_STEP_ITEMS;
  }

  const steps = workflowRead.data?.data;
  const chats = chatsRead.data.data;
  const writing = pending.writes.some((write) => write.id === task);
  const step = writing ? null : actionStep(frontmatter, steps);
  const action = step === null ? null : stepAction(step, chats);
  const restart = action?.kind === "open" && action.chat === chat ? { step: action.step, restarting: false } : null;

  if (!projectRead.isSuccess) {
    return { restart, move: null };
  }

  const { config } = projectRead.data.data;
  const move = stepMove(frontmatter, steps, chats, chat, config.final_statuses);

  if (move?.kind === "move") {
    return { restart, move: { move, writes: () => [{ id: task, change: { step: move.step } }] } };
  }
  if (move === null || !tasksRead.isSuccess) {
    return { restart, move: null };
  }

  const entries = applyPending(tasksRead.data.data.entries, pending.writes);
  const moved: TaskEntry = { id: task, path: "", frontmatter, blocked: false };

  return { restart, move: { move, writes: () => statusMoveWrites({ tag, config }, entries, moved, move.status) } };
}

type RestartAsk = { tag: string; id: string; step: string; chat: number; open: boolean };

/** The log state of the transcript of the chat of `key`. */
type ChatLog = { key: string; busy: boolean; threadShown: boolean; usage: ChatUsage | null };

type ChatSideProps = Pick<DashboardChatProps, "listBeside" | "headingRef" | "showPanel" | "onBack" | "onRename"> & {
  open: OpenChat;
  /** The item of the open chat in the loaded pages. */
  listed: AnyChatListItem | undefined;
};

function chatLine(item: AnyChatListItem): string {
  const agent = chatAgentName(item.agent);

  return "task" in item ? [agent, item.step, `Chat ${String(item.chat)}`].join(" · ") : agent;
}

/** Its own component, so the header does not render again each minute. */
function ScheduleMark({ schedule }: { schedule: ProjectChatSchedule }): ReactNode {
  const now = useMinute();

  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-subtle">
      <CalendarDotsIcon size={14} aria-hidden="true" className="shrink-0" />
      <span className="min-w-0 wrap-anywhere">{`Scheduled task “${schedule.name}”, ${pastRunTime(schedule.at, now)}`}</span>
    </span>
  );
}

function ChatSide({ open, listed, listBeside, headingRef, showPanel, onBack, onRename }: ChatSideProps): ReactNode {
  const { client } = route.useRouteContext();
  const { task, chat } = open;
  const tag = open.task === undefined ? open.tag : tagOf(open.task);
  const read = useQuery({ ...chatItemQuery(client, tag, task, chat), enabled: listed === undefined });
  const missing = isChatMissing(read.error);
  const found = listed ?? (missing ? undefined : read.data?.data);
  // Kept while the item is read again, so the header does not lose its lines.
  const [lastFound, setLastFound] = useState(found);
  const headingId = useId();
  const pendingFocus = usePendingFocus();
  // The menu can go away in a render of `TaskChatMenu` alone, and a pending focus runs only in a commit of this one.
  const [, commitAgain] = useReducer((commits: number) => commits + 1, 0);
  const menuRef = useRef<HTMLButtonElement>(null);
  const [restartAsk, setRestartAsk] = useState<RestartAsk | null>(null);
  const restartFocusRef = useRef<FinalFocus>(null);
  const [log, setLog] = useState<ChatLog | null>(null);
  const openKey = chatKey(open);

  // A transcript reports only after a new read of its record: a log from an earlier visit says nothing of the chat.
  if (log !== null && log.key !== openKey) {
    setLog(null);
  }

  // A log that has not caught up says nothing of the chat.
  const shownLog = log !== null && log.key === openKey && log.threadShown ? log : null;
  const busy = shownLog?.busy ?? null;
  const usage = shownLog?.usage ?? null;

  if (found !== undefined && found !== lastFound) {
    setLastFound(found);
  }

  const item = found ?? (missing || lastFound === undefined || !sameChat(lastFound, open) ? undefined : lastFound);
  const place: ChatPlace = { tag, task, chat };
  const marking = usePendingChatInactive(place);
  const markable = item !== undefined && markableChat(item) && !marking;

  // "Chats", "Open task" and the Chat menu can go away with the focus: after a resize, a live update or a failed read.
  function focusHeading(): void {
    pendingFocus(() => {
      focusInView(headingRef.current);
    });
  }

  function closeRestart(ask: RestartAsk): void {
    restartFocusRef.current = menuRef.current ?? headingRef.current;
    setRestartAsk({ ...ask, open: false });
  }

  function menuFocusLost(): void {
    focusHeading();
    commitAgain();
  }

  return (
    <section aria-labelledby={headingId} className="flex h-full min-w-0 flex-1 flex-col bg-bg">
      <div className="border-b border-line">
        <div className={`${CHAT_COLUMN_CLASS} flex items-start gap-3 px-6 py-3`}>
          <div className="min-w-0 flex-1">
            {!listBeside && <ChatsLink onBack={onBack} onFocusLost={focusHeading} />}
            <h2 ref={headingRef} id={headingId} tabIndex={-1} {...CHAT_HEADING_MARK} className="font-chrome text-base font-semibold">
              <span className="font-mono text-xs font-normal text-dim wrap-anywhere">{task ?? tag}</span>
              {item !== undefined && ` ${item.title}`}
            </h2>
            {item !== undefined && (
              <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                <span className="text-subtle">{chatLine(item)}</span>
                {!("task" in item) && item.schedule !== undefined && <ScheduleMark schedule={item.schedule} />}
                {item.status !== undefined && <HeaderStateMark status={item.status} />}
                {usage !== null && <ContextIndicator usage={usage} onFocusLost={focusHeading} />}
              </p>
            )}
          </div>
          {item !== undefined && task !== undefined && (
            <OpenTaskLink tag={tag} task={task} onFocusLost={focusHeading} />
          )}
          {task === undefined
            ? item !== undefined && (
              <ChatMenu
                key={chatKey({ tag, chat })}
                move={null}
                restart={null}
                markable={markable}
                place={place}
                onRename={() => {
                  onRename({ tag, chat, title: item.title }, menuRef.current);
                }}
                buttonRef={menuRef}
                onFocusLost={menuFocusLost}
              />
            )
            : (
                <TaskChatMenu
                  tag={tag}
                  task={task}
                  chat={chat}
                  markable={markable}
                  busy={busy}
                  buttonRef={menuRef}
                  headingRef={headingRef}
                  onRestart={(step) => {
                    setRestartAsk({ tag, id: task, step, chat, open: true });
                  }}
                  onFocusLost={menuFocusLost}
                />
              )}
          {showPanel !== null && <ShowPanelButton {...showPanel} />}
        </div>
      </div>
      <ChatBody
        tag={tag}
        task={task}
        chat={chat}
        headingRef={headingRef}
        onLog={(next) => {
          setLog(next === null
            ? null
            : { key: openKey, busy: next.busy, threadShown: next.threadShown, usage: next.usage });
        }}
        lineClassName={CHAT_COLUMN_CLASS}
      />
      {restartAsk !== null && (
        <ChatRestartDialog
          ask={restartAsk}
          finalFocus={restartFocusRef}
          onClose={() => {
            closeRestart(restartAsk);
          }}
        />
      )}
    </section>
  );
}

type TaskChatMenuProps = {
  tag: string;
  task: string;
  chat: number;
  markable: boolean;
  /** Whether the agent of the chat works, null while the transcript of the chat does not show. */
  busy: boolean | null;
  buttonRef: RefObject<HTMLButtonElement | null>;
  headingRef: RefObject<HTMLHeadingElement | null>;
  onRestart: (step: string) => void;
  onFocusLost: () => void;
};

type MoveAsk = { id: string; chat: number; move: StepMove; open: boolean };

function movedWords(id: string, move: StepMove): string {
  return move.kind === "move" ? `${id} is on the step ${move.step}.` : `${id} is ${move.status}.`;
}

/** Its own component so that a chat of a project reads no task, no workflow and no chat list of a task. */
function TaskChatMenu(
  { tag, task, chat, markable, busy, buttonRef, headingRef, onRestart, onFocusLost }: TaskChatMenuProps,
): ReactNode {
  const { client, queryClient } = route.useRouteContext();
  const { restart, move: moveRead } = useStepItems(tag, task, chat);
  const { mutateAsync: write } = useMutation(taskWriteOptions(queryClient, client));
  const [moveAsk, setMoveAsk] = useState<MoveAsk | null>(null);
  const moveFocusRef = useRef<FinalFocus>(null);

  function closeMove(ask: MoveAsk): void {
    moveFocusRef.current = buttonRef.current ?? headingRef.current;
    setMoveAsk({ ...ask, open: false });
  }

  // Awaited also after an unmount: the announcement goes to the global notice store.
  async function sendMove(id: string, move: StepMove, writes: TaskWrite[]): Promise<void> {
    closeStepMoveSkipped(id);
    try {
      await write({ id, writes, failure: stepMoveFailure(id, move) });
    } catch {
      // The factory opened the failure notice.
      return;
    }
    useNoticeStore.getState().announce(movedWords(id, move));
  }

  return (
    <>
      {(moveRead !== null || restart !== null || markable) && (
        <ChatMenu
          key={chatKey({ task, chat })}
          move={moveRead === null
            ? null
            : {
                move: moveRead.move,
                busy,
                onMove: () => {
                  setMoveAsk({ id: task, chat, move: moveRead.move, open: true });
                },
              }}
          restart={restart === null
            ? null
            : {
                ...restart,
                onRestart: () => {
                  onRestart(restart.step);
                },
              }}
          markable={markable}
          place={{ tag, task, chat }}
          buttonRef={buttonRef}
          onFocusLost={onFocusLost}
        />
      )}
      {moveAsk !== null && (
        <StepMoveDialog
          open={moveAsk.open}
          id={moveAsk.id}
          chat={moveAsk.chat}
          asked={moveAsk.move}
          live={moveRead}
          busy={busy}
          onCancel={() => {
            closeMove(moveAsk);
          }}
          onConfirm={(live) => {
            closeMove(moveAsk);
            void sendMove(moveAsk.id, live.move, live.writes());
          }}
          finalFocus={moveFocusRef}
        />
      )}
    </>
  );
}

type MoveItem = { move: StepMove; busy: boolean | null; onMove: () => void };

type ChatMenuProps = {
  /** Absent for a chat of a task. */
  onRename?: () => void;
  /** "Move to <step>" or "Complete task", or null when the chat has no move. */
  move: MoveItem | null;
  /** "Restart <step>", or null when the chat has no Restart. */
  restart: (RestartState & { onRestart: () => void }) | null;
  markable: boolean;
  place: ChatPlace;
  buttonRef: RefObject<HTMLButtonElement | null>;
  onFocusLost: () => void;
};

function moveHint(busy: boolean | null): string | null {
  if (busy === null) {
    return "Available when the chat shows";
  }
  return busy ? "Available when the agent stops" : null;
}

/** Disabled while the agent of the chat is not known to be idle, with the reason under its text. */
function MoveMenuItem({ move, busy, onMove }: MoveItem): ReactNode {
  const text = move.kind === "move" ? `Move to ${move.step}` : "Complete task";
  const hint = moveHint(busy);
  const Icon = move.kind === "move" ? ArrowRightIcon : CheckCircleIcon;

  return (
    <Menu.Item
      disabled={hint !== null}
      aria-label={hint === null ? undefined : `${text}. ${hint}`}
      onClick={onMove}
      className={`${MENU_ITEM_CLASS} data-[disabled]:text-subtle`}
    >
      <Icon size={14} aria-hidden="true" className="shrink-0" />
      <span className="min-w-0">
        <span className="block wrap-anywhere">{text}</span>
        {hint !== null && <span className="block text-xs text-subtle">{hint}</span>}
      </span>
    </Menu.Item>
  );
}

/**
 * The rename of a chat of a project, the step action of the dashboard, the
 * move of the task to its next step and the mark as not active. Base UI's menu
 * trigger has no `focusableWhenDisabled`, so a waiting trigger stays enabled,
 * which keeps the focus on it, and refuses to open.
 */
function ChatMenu({ onRename, move, restart, markable, place, buttonRef, onFocusLost }: ChatMenuProps): ReactNode {
  const [open, setOpen] = useState(false);
  const restarting = restart?.restarting === true;
  const itemsKey = `${String(move !== null)} ${String(restart !== null)} ${String(markable)}`;
  const [shownKey, setShownKey] = useState(itemsKey);
  const actionsRef = useRef<Menu.Root.Actions>(null);

  // An item that comes or goes while the menu is open moves the items below it,
  // so the highlight must not move to an item that the user did not choose.
  if (itemsKey !== shownKey) {
    setShownKey(itemsKey);
    setOpen(false);
  }

  useFocusLost(buttonRef, onFocusLost, open);

  return (
    <Menu.Root
      actionsRef={actionsRef}
      highlightItemOnHover={false}
      open={open}
      onOpenChange={(next) => {
        setOpen(next && !restarting);
      }}
    >
      {/* A tooltip that the end of the wait finds open must not keep saying that it waits. */}
      <Tooltip content={restarting ? `Restarting ${restart.step}` : "Chat menu"} canOpen={() => restarting}>
        <Menu.Trigger
          ref={buttonRef}
          {...STEP_ACTION_MARK}
          aria-label={restarting ? "Chat menu, restarting" : "Chat menu"}
          aria-disabled={restarting || undefined}
          className={CHAT_MENU_CLASS}
        >
          {restarting
            ? <CircleNotchIcon size={16} aria-hidden="true" className="animate-spin motion-reduce:animate-none" />
            : <DotsThreeVerticalIcon size={16} aria-hidden="true" />}
        </Menu.Trigger>
      </Tooltip>
      <Menu.Portal>
        <Menu.Positioner align="end" sideOffset={4} className={POSITIONER_CLASS}>
          <Menu.Popup className={`max-w-(--available-width) min-w-52 ${POPUP_CLASS}`}>
            {onRename !== undefined && <RenameItem onRename={onRename} />}
            {move !== null && <MoveMenuItem {...move} />}
            {restart !== null && (
              <Menu.Item onClick={restart.onRestart} className={MENU_ITEM_CLASS}>
                <ArrowClockwiseIcon size={14} aria-hidden="true" className="shrink-0" />
                <span className="min-w-0 wrap-anywhere">{`Restart ${restart.step}`}</span>
              </Menu.Item>
            )}
            {markable && <MarkInactiveItem place={place} actionsRef={actionsRef} />}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

type ChatRestartDialogProps = {
  ask: RestartAsk;
  finalFocus: RefObject<FinalFocus>;
  onClose: () => void;
};

/** Asks about the chat of its `ask`, also when another chat opens under the dialog. */
function ChatRestartDialog({ ask, finalFocus, onClose }: ChatRestartDialogProps): ReactNode {
  const { tag, id, step, chat, open } = ask;
  const start = useChatStart(tag, id);

  return (
    <RestartDialog
      open={open}
      tag={tag}
      id={id}
      step={step}
      chat={chat}
      onCancel={onClose}
      onConfirm={(agent) => {
        onClose();
        start(step, "dashboard", chat, agent);
      }}
      finalFocus={finalFocus}
    />
  );
}

function ShowPanelButton({ buttonRef, onShow, onFocusLost }: ShowPanel): ReactNode {
  useFocusLost(buttonRef, onFocusLost);

  return (
    <Tooltip content="Show side panel">
      <button
        ref={buttonRef}
        type="button"
        aria-label="Show side panel"
        onClick={onShow}
        className={`shrink-0 ${ICON_BUTTON_CLASS}`}
      >
        <SidebarSimpleIcon size={16} aria-hidden="true" className="-scale-x-100" />
      </button>
    </Tooltip>
  );
}

function OpenTaskLink({ tag, task, onFocusLost }: { tag: string; task: string; onFocusLost: () => void }): ReactNode {
  const ref = useRef<HTMLAnchorElement>(null);

  useFocusLost(ref, onFocusLost);

  return (
    <Link ref={ref} to="/tasks/$project/$task" params={{ project: tag, task }} className={`${BUTTON_CLASS} shrink-0`}>
      Open task
    </Link>
  );
}
