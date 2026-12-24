import { ContextMenu } from "@base-ui/react/context-menu";
import { Menu } from "@base-ui/react/menu";
import { Link } from "@tanstack/react-router";
import type { AnyChatListItem as Item } from "@tasma/protocol";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { usePendingChatInactive } from "../api/mutations";
import type { ChatPlace } from "../api/queries";
import { chatKey, markableChat, sameChat } from "../lib/chat-list-announcements";
import { chatStateText } from "../lib/chat-messages";
import { fullChatTime, shortChatTime } from "../lib/chat-time";
import { NO_CONTEXT_SELECT_MARK } from "../lib/context-select";
import { BellSlashIcon, CalendarDotsIcon, PencilSimpleIcon, SidebarSimpleIcon } from "../lib/icons";
import { isLinkMenuKey, LINK_MENU_MARK, openBelow } from "../lib/link-menu";
import { useMainChat } from "../lib/main-chat";
import { matchRanges } from "../lib/match-ranges";
import { openInSidePanel } from "../lib/open-in-side-panel";
import { useAfterMenuClose } from "../lib/use-after-menu-close";
import { useChatWrites } from "../lib/use-chat-writes";
import { StateMark } from "./chat-panel";
import { MENU_ITEM_CLASS, POPUP_CLASS, POSITIONER_CLASS, SELECTED_ROW_CLASS } from "./control-classes";

/** A chat of a project with its title, for the rename dialog. */
export type RenamedChat = { tag: string; chat: number; title: string };

type ChatListItemProps = {
  item: Item;
  /** The chat the address opens. */
  selected: boolean;
  now: number;
  tabIndex: number | undefined;
  /** The words of the search, which the id or the tag, the title and the step mark. */
  words: readonly string[];
  /** The heading of the group that starts at the item, above it. */
  band?: Band;
  onRename: (chat: RenamedChat) => void;
  /** Called with false also when the item leaves with its menu open. */
  onMenuOpenChange: (open: boolean) => void;
};

/** The heading of a group of the list: its name and its count of chats on all pages. */
export type Band = { name: "Active" | "Other chats"; count: number };

/**
 * The scroll margin of an item, so a focus that scrolls the item into view keeps it clear of the scroll-to-top button
 * of the list: the `top-2` of the button, its `size-9` and 8px below it.
 */
export const ROW_CLASS = "scroll-mt-13";

/**
 * The scroll margin of an item under a band, so a focus that scrolls the item into view shows the band too, clear of
 * the button. It is the height of `GroupBand`, the line of `text-xs` and the `py-2`, and the margin of `ROW_CLASS`.
 */
export const BANDED_ROW_CLASS = "scroll-mt-[calc(var(--text-xs--line-height)+--spacing(4)+--spacing(13))]";

/** The height of `GroupBand` in pixels, before it is measured. */
export const BAND_HEIGHT = 33;

function GroupBand({ name, count }: Band): ReactNode {
  return (
    <div className="flex items-baseline gap-2 bg-line py-2 pr-3 pl-3.5">
      <h3 className="font-chrome text-xs font-semibold tracking-wider text-subtle uppercase">
        {name}
        {" "}
        <span className="font-normal">
          {count}
          {name === "Active" && <span className="sr-only">{count === 1 ? " chat" : " chats"}</span>}
        </span>
      </h3>
    </div>
  );
}

/** The look of `::highlight(task-find)` in `global.css`, the find matches of the task page. */
const MARK_CLASS = "bg-match text-text underline decoration-dotted decoration-1 decoration-text";

function Marked({ text, words }: { text: string; words: readonly string[] }): ReactNode {
  const parts: ReactNode[] = [];
  let at = 0;

  for (const { start, end } of matchRanges(text, words)) {
    parts.push(text.slice(at, start), <mark key={start} className={MARK_CLASS}>{text.slice(start, end)}</mark>);
    at = end;
  }
  parts.push(text.slice(at));

  return parts;
}

type MarkInactiveItemProps = {
  place: ChatPlace;
  actionsRef: RefObject<Menu.Root.Actions | null>;
  /** The right-click menu has no name, so there it names the chat. */
  label?: string;
};

export function MarkInactiveItem({ place, actionsRef, label }: MarkInactiveItemProps): ReactNode {
  const { markInactive } = useChatWrites(place);

  return (
    <Menu.Item
      aria-label={label}
      onClick={() => {
        // Base UI returns the focus when the popup unmounts, after its exit transition, and the mark can take the
        // trigger away before that. A controlled root mounts the popup again unless the close commits first.
        // eslint-disable-next-line @eslint-react/dom-no-flush-sync -- the close must commit before the unmount
        flushSync(() => {
          actionsRef.current?.close();
        });
        actionsRef.current?.unmount();
        void markInactive();
      }}
      className={MENU_ITEM_CLASS}
    >
      <BellSlashIcon size={14} aria-hidden="true" className="shrink-0" />
      Mark as not active
    </Menu.Item>
  );
}

type RenameItemProps = {
  onRename: () => void;
  /** The right-click menu has no name, so there it names the chat. */
  label?: string;
};

export function RenameItem({ onRename, label }: RenameItemProps): ReactNode {
  return (
    <Menu.Item aria-label={label} onClick={onRename} className={MENU_ITEM_CLASS}>
      <PencilSimpleIcon size={14} aria-hidden="true" className="shrink-0" />
      Rename
    </Menu.Item>
  );
}

export function ChatListItem(
  { item, selected, now, tabIndex, words, band, onRename, onMenuOpenChange }: ChatListItemProps,
): ReactNode {
  const { tag, title, chat, created, status } = item;
  const ofTask = "task" in item;
  const schedule = ofTask ? undefined : item.schedule;
  const owner = ofTask ? item.task : tag;
  const place: ChatPlace = { tag, task: ofTask ? item.task : undefined, chat };
  const marking = usePendingChatInactive(place);
  const markable = markableChat(item) && !marking;
  const main = useMainChat();
  const panelOwner = main !== undefined && !sameChat(main, place) ? main : undefined;
  const hasMenu = !ofTask || markable || panelOwner !== undefined;
  const itemsKey = `${String(panelOwner !== undefined)} ${String(markable)}`;
  const [menuOpen, setMenuOpen] = useState(false);
  const [shownKey, setShownKey] = useState(itemsKey);
  const { afterFocusReturn, menuOpened, menuClosed } = useAfterMenuClose();
  const menuActionsRef = useRef<ContextMenu.Root.Actions>(null);
  const label = [
    `${owner} ${title}`,
    ofTask ? item.step : `Chat ${String(chat)}`,
    ...(schedule === undefined ? [] : [`Scheduled task ${schedule.name}`]),
    ...(status === undefined ? [] : [chatStateText(status, now)]),
    fullChatTime(created),
  ];

  // A disabled root does not dismiss its open popup, and an item that comes or goes moves the highlight.
  if (itemsKey !== shownKey) {
    setShownKey(itemsKey);
    setMenuOpen(false);
  }

  const tellMenuOpen = useEffectEvent(onMenuOpenChange);

  useEffect(() => {
    if (!menuOpen) {
      return;
    }
    tellMenuOpen(true);
    return () => {
      tellMenuOpen(false);
    };
  }, [menuOpen]);

  return (
    <>
      {band !== undefined && <GroupBand {...band} />}
      {/* Disabled, the root leaves `contextmenu` alone, and the shell empties WebKit's link menu: none opens. */}
      <ContextMenu.Root
        actionsRef={menuActionsRef}
        highlightItemOnHover={false}
        disabled={!hasMenu}
        open={menuOpen}
        onOpenChange={(next) => {
          setMenuOpen(next);
          if (next) {
            menuOpened();
          }
        }}
        onOpenChangeComplete={(next) => {
          if (!next) {
            menuClosed();
          }
        }}
      >
        <ContextMenu.Trigger
          render={(
            <Link
              from="/"
              to="/"
              search={(previous) => ({
                ...previous,
                ...(ofTask ? { task: item.task, tag: undefined } : { task: undefined, tag }),
                chat: String(chat),
              })}
              replace
              resetScroll={false}
              tabIndex={tabIndex}
              aria-label={label.join(", ")}
              aria-current={selected ? "page" : undefined}
              data-chat-key={chatKey(item)}
              {...NO_CONTEXT_SELECT_MARK}
              {...(hasMenu ? { ...LINK_MENU_MARK, "aria-keyshortcuts": "Control+Enter" } : {})}
              onKeyDown={(event) => {
                if (isLinkMenuKey(event)) {
                  event.preventDefault();
                  if (hasMenu) {
                    openBelow(event.currentTarget);
                  }
                }
              }}
              onClick={(event) => {
                // A Control-click is a right click on macOS, and the link would follow its address.
                if (event.ctrlKey) {
                  event.preventDefault();
                }
              }}
              className={`relative block border-b border-line py-2.5 pr-3 pl-3.5 text-text hover:bg-surface-2 focus-visible:-outline-offset-2 data-[popup-open]:bg-surface-2 data-[popup-open]:inset-ring-1 data-[popup-open]:inset-ring-graphic ${band === undefined ? ROW_CLASS : BANDED_ROW_CLASS} ${selected ? SELECTED_ROW_CLASS : ""}`}
            >
              <span className="flex min-w-0 items-center gap-2">
                <span className="min-w-0 font-mono text-xs text-dim wrap-anywhere"><Marked text={owner} words={words} /></span>
                <time dateTime={created} className="ml-auto shrink-0 text-xs text-dim">{shortChatTime(created, now)}</time>
              </span>
              <span className="mt-0.5 block truncate text-sm font-medium text-text"><Marked text={title} words={words} /></span>
              {/* The minimum height keeps a row with no step, no schedule and no state at three lines. */}
              <span className="mt-0.5 flex min-h-(--text-xs--line-height) min-w-0 items-center gap-2">
                {ofTask && <span className="min-w-0 truncate text-xs text-subtle"><Marked text={item.step} words={words} /></span>}
                {schedule !== undefined && (
                  <span className="flex min-w-0 items-center gap-1.5 text-xs text-subtle">
                    <CalendarDotsIcon size={14} aria-hidden="true" className="shrink-0" />
                    <span className="truncate">{schedule.name}</span>
                  </span>
                )}
                {status !== undefined && (
                  <span className="ml-auto flex shrink-0 text-xs">
                    <StateMark status={status} now={now} />
                  </span>
                )}
              </span>
            </Link>
          )}
        />
        <ContextMenu.Portal>
          <ContextMenu.Positioner className={POSITIONER_CLASS}>
            <ContextMenu.Popup className={`min-w-52 ${POPUP_CLASS}`}>
              {panelOwner !== undefined && (
                <Menu.Item
                  aria-label={`Open in side panel, chat ${String(chat)} of ${owner}`}
                  onClick={() => {
                    afterFocusReturn(() => {
                      openInSidePanel(panelOwner, { kind: "chat", chat: place });
                    });
                  }}
                  className={MENU_ITEM_CLASS}
                >
                  <SidebarSimpleIcon size={14} aria-hidden="true" className="shrink-0 -scale-x-100" />
                  Open in side panel
                </Menu.Item>
              )}
              {!ofTask && (
                <RenameItem
                  onRename={() => {
                    onRename({ tag, chat, title });
                  }}
                  label={`Rename, chat ${String(chat)} of ${tag}`}
                />
              )}
              {markable && (
                <MarkInactiveItem
                  place={place}
                  actionsRef={menuActionsRef}
                  label={`Mark as not active, chat ${String(chat)} of ${owner}`}
                />
              )}
            </ContextMenu.Popup>
          </ContextMenu.Positioner>
        </ContextMenu.Portal>
      </ContextMenu.Root>
    </>
  );
}
