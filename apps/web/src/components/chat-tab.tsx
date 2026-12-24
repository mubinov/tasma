import { Link } from "@tanstack/react-router";
import { useRef, type ReactNode } from "react";
import type { ChatPlace } from "../api/queries";
import { chatLine } from "../lib/chat-messages";
import { CHAT_TAB_HEADING_MARK, focusInView } from "../lib/focus-in-view";
import { targetTitle, type PanelTarget } from "../lib/side-panel-targets";
import { useChatItem } from "../lib/use-chat-item";
import { useFocusLost } from "../lib/use-focus-lost";
import { usePendingFocus } from "../lib/use-pending-focus";
import { ChatBody, HeaderStateMark } from "./chat-panel";
import { BUTTON_CLASS } from "./control-classes";
import type { PanelContentProps } from "./side-panel-kinds";

type ChatTarget = Extract<PanelTarget, { kind: "chat" }>;

/** A second chat in the side panel, live beside the main chat. */
export function ChatTab({ target }: PanelContentProps<ChatTarget>): ReactNode {
  const { tag, task, chat } = target.chat;
  const item = useChatItem(target.chat);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const pendingFocus = usePendingFocus();

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 flex-wrap items-start gap-x-3 gap-y-2 border-b border-line px-6 py-3">
        <div className="min-w-0 flex-1 basis-48">
          <h2 ref={headingRef} tabIndex={-1} {...CHAT_TAB_HEADING_MARK} className="font-chrome text-base font-semibold wrap-anywhere">
            <span className="font-mono text-xs font-normal text-dim">{task ?? tag}</span>
            {item !== undefined && ` ${item.title}`}
          </h2>
          {item !== undefined && (
            <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
              <span className="text-subtle wrap-anywhere">{chatLine(item)}</span>
              {item.status !== undefined && <HeaderStateMark status={item.status} />}
            </p>
          )}
        </div>
        {item !== undefined && (
          <MainChatLink
            place={target.chat}
            onFocusLost={() => {
              pendingFocus(() => {
                focusInView(headingRef.current);
              });
            }}
          />
        )}
      </div>
      <ChatBody tag={tag} task={task} chat={chat} headingRef={headingRef} name={targetTitle(target)} nameInStatus />
    </div>
  );
}

function MainChatLink({ place, onFocusLost }: { place: ChatPlace; onFocusLost: () => void }): ReactNode {
  const { tag, task, chat } = place;
  const ref = useRef<HTMLAnchorElement>(null);

  useFocusLost(ref, onFocusLost);

  return (
    <Link
      ref={ref}
      from="/"
      to="/"
      search={(previous) => ({
        ...previous,
        ...(task === undefined ? { task: undefined, tag } : { task, tag: undefined }),
        chat: String(chat),
      })}
      replace
      resetScroll={false}
      onClick={(event) => {
        // A Control-click is a right click on macOS, and the link would follow its address.
        if (event.ctrlKey) {
          event.preventDefault();
        }
      }}
      className={`${BUTTON_CLASS} shrink-0`}
    >
      Open as main chat
    </Link>
  );
}
