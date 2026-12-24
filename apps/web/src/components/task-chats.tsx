import { Link } from "@tanstack/react-router";
import { chatMark } from "@tasma/protocol";
import type { Chat, ChatStatus } from "@tasma/protocol";
import { useId, type ComponentProps, type ReactNode } from "react";
import { flushSync } from "react-dom";
import type { ChatPlace } from "../api/queries";
import { chatStateText } from "../lib/chat-messages";
import { fullChatTime, shortChatTime } from "../lib/chat-time";
import { opensHere } from "../lib/board";
import { chatCovered, focusChatHeading } from "../lib/focus-in-view";
import { openInSidePanel } from "../lib/open-in-side-panel";
import { useMinute } from "../lib/use-minute";
import { useSidePanelStore } from "../store/side-panel";
import { StateMark } from "./chat-panel";
import { SELECTED_ROW_CLASS } from "./control-classes";

/** Where the list shows: on the page of the task, or in the side panel of the main chat. */
type TaskChatsPlace
  = | { kind: "page"; openChat: number | undefined }
    | { kind: "panel"; main: ChatPlace };

type TaskChatsProps = {
  tag: string;
  task: string;
  /** As read, oldest first. */
  chats: readonly Chat[];
  /** The status of the task is not final, so the newest chat can show a mark. */
  stateful: boolean;
  /** From `currentStep`. */
  currentStep: string | undefined;
  /** The level of the heading. */
  level: 2 | 3;
  place: TaskChatsPlace;
};

type ChatRowProps = {
  tag: string;
  task: string;
  chat: Chat;
  mark: ChatStatus | undefined;
  place: TaskChatsPlace;
  now: number;
};

function isOpen(place: TaskChatsPlace, task: string, chat: number): boolean {
  return place.kind === "page"
    ? place.openChat === chat
    : place.main.task === task && place.main.chat === chat;
}

/** Moves the focus to the open chat. Hides a side panel that covers it. */
function showOpenChat(place: TaskChatsPlace): void {
  if (place.kind === "panel" && chatCovered()) {
    // The Chats screen moves the focus to "Show side panel" in the commit of the hide, and the heading takes it after.
    // eslint-disable-next-line @eslint-react/dom-no-flush-sync -- the hide must commit before the focus moves
    flushSync(() => {
      useSidePanelStore.getState().hidePanel(place.main);
    });
  }
  focusChatHeading();
}

function ChatRow({ tag, task, chat, mark, place, now }: ChatRowProps): ReactNode {
  const { step, created } = chat;
  const open = isOpen(place, task, chat.chat);
  const number = String(chat.chat);
  const label = [step, ...(mark === undefined ? [] : [chatStateText(mark, now)]), fullChatTime(created)];
  const link: ComponentProps<"a"> = {
    "aria-label": label.join(", "),
    "aria-current": open ? "page" : undefined,
    "onClick": (event) => {
      if (event.ctrlKey) {
        // A Control-click is a right click on macOS, and the link would follow its address.
        event.preventDefault();
      } else if (open && opensHere(event)) {
        // The address would not change, so the chat would not take focus by itself.
        event.preventDefault();
        showOpenChat(place);
      } else if (place.kind === "panel" && opensHere(event)) {
        event.preventDefault();
        openInSidePanel(place.main, { kind: "chat", chat: { tag, task, chat: chat.chat } });
      }
    },
    "className": `relative flex min-w-0 items-center gap-3 px-3 py-2 text-text hover:bg-surface-2 focus-visible:-outline-offset-2 ${open ? SELECTED_ROW_CLASS : ""}`,
  };
  const content = (
    <>
      <span className="min-w-0 truncate font-mono text-sm">{step}</span>
      <span className="ml-auto flex shrink-0 items-center gap-3 text-xs">
        {mark !== undefined && <StateMark status={mark} now={now} />}
        <time dateTime={created} className="text-dim">{shortChatTime(created, now)}</time>
      </span>
    </>
  );

  if (place.kind === "page") {
    return (
      <Link
        {...link}
        to="/tasks/$project/$task"
        params={{ project: tag, task }}
        search={{ chat: number }}
        resetScroll={false}
      >
        {content}
      </Link>
    );
  }
  return (
    <Link
      {...link}
      from="/"
      to="/"
      search={(previous) => ({ ...previous, task, tag: undefined, chat: number })}
    >
      {content}
    </Link>
  );
}

/** The chats of a task, newest first. Only the newest chat can show a mark. */
export function TaskChats({ tag, task, chats, stateful, currentStep, level, place }: TaskChatsProps): ReactNode {
  const headingId = useId();
  const now = useMinute();
  const Heading = `h${level}` as const;

  if (chats.length === 0) {
    return null;
  }

  return (
    <section aria-labelledby={headingId} data-find-skip="" className="mt-8 max-w-2xl">
      {/* The space separates the words in speech; flex drops it from the layout. */}
      <Heading id={headingId} className="flex items-baseline font-chrome text-lg font-semibold">
        Chats
        {" "}
        <span className="ml-1.5 text-xs-plus font-normal text-dim">{chats.length}</span>
      </Heading>
      {/* The role is stated rather than inherited: list-style: none drops it in WebKit. */}
      <ul role="list" className="mt-2 overflow-hidden rounded-card border border-line bg-surface">
        {chats.toReversed().map((chat, index) => (
          <li key={chat.chat} className={index > 0 ? "border-t border-line" : undefined}>
            <ChatRow
              tag={tag}
              task={task}
              chat={chat}
              mark={stateful && index === 0 ? chatMark(chat, currentStep) : undefined}
              place={place}
              now={now}
            />
          </li>
        ))}
      </ul>
    </section>
  );
}
