import { useSuspenseInfiniteQuery, useSuspenseQuery } from "@tanstack/react-query";
import { getRouteApi, useRouterState } from "@tanstack/react-router";
import type { AnyChatListItem } from "@tasma/protocol";
import { useDeferredValue, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { chatListQuery, chatPlaceText, projectsQuery, type ChatPlace } from "../api/queries";
import {
  chatKey,
  chatListAnnouncements,
  chatListItems,
  knownChats,
  NEW_CHAT_KEY,
  resultCountWords,
  sameChat,
  type KnownChats,
} from "../lib/chat-list-announcements";
import { useChatsLayout } from "../lib/chats-layout";
import { useDocumentTitle } from "../lib/document-title";
import { activeTab, COVERED_CHAT_MARK, focusInView, focusTab } from "../lib/focus-in-view";
import { mainChatOf, openChatOf } from "../lib/main-chat";
import type { ChatMove } from "../lib/move-to-chats";
import { openInSidePanel } from "../lib/open-in-side-panel";
import { sayStartedWords } from "../lib/started-chat";
import { FILTER_FAILURE_TEXT, filterKey, useChatFilter } from "../lib/use-chat-filter";
import { useCoveredChatFocus } from "../lib/use-covered-chat-focus";
import { focusDropped } from "../lib/use-focus-lost";
import { usePendingFocus } from "../lib/use-pending-focus";
import { useNoticeStore } from "../store/notices";
import { secondChatOf, useSidePanel, useSidePanelStore } from "../store/side-panel";
import { useUiStore, type ChatStartWatch } from "../store/ui";
import { ChatList } from "./chat-list";
import type { RenamedChat } from "./chat-list-item";
import { DashboardChat } from "./dashboard-chat";
import { NAVIGATION_BY_PATH } from "../navigation";
import { RenameChatDialog } from "./rename-chat-dialog";
import { ScreenHeading } from "./screen-heading";
import { SidePanel } from "./side-panel";

const route = getRouteApi("/");

const { label: TITLE } = NAVIGATION_BY_PATH["/"];

// Cancels the padding of `<main>`.
const BESIDE_WIDE_CLASS = "-m-6 -mt-[calc(--spacing(6)+var(--title-band))] -mb-[calc(--spacing(6)+var(--notice-stack-height,0px))] sm:-m-10 sm:-mt-[calc(--spacing(10)+var(--title-band))] sm:-mb-[calc(--spacing(10)+var(--notice-stack-height,0px))]";

// Out of `<main>`, which gets wider while the navigation shrinks. The screen thus has its end width from its first
// frame, and a scroll position that a tab restores there stays correct. The left edge is the width of the navigation.
const BESIDE_ICONS_CLASS = "absolute top-0 right-0 left-[max(--spacing(16),var(--title-controls))]";

function announce(words: string): void {
  useNoticeStore.getState().announce(words);
}

/** Undefined while the main chat has no tabs. */
function panelOpenNow(main: ChatPlace): boolean | undefined {
  return useSidePanelStore.getState().panels.get(chatPlaceText(main))?.open;
}

/** `from` is the row of the chat in the list, or the Chat menu button. */
type RenameAsk = RenamedChat & { from: "row" | HTMLElement | null };

/** A chat of the project of the start that the list did not know at Send. It cannot be told from the new chat. */
function isWatchedChat(item: AnyChatListItem, { tag, snapshot }: ChatStartWatch): boolean {
  return !("task" in item) && item.tag === tag && !snapshot.has(chatKey(item));
}

/**
 * The chats of all projects in a list, and the open chat beside it, with its
 * side panel. A window too narrow for all of them hides the list, and then the
 * panel covers the chat.
 */
export function DashboardScreen(): ReactNode {
  const { client, queryClient } = route.useRouteContext();
  const search = route.useSearch();
  const { project, q, task, tag, chat, new: newMark } = search;
  const open = openChatOf(search);
  const openKey = open === undefined ? undefined : chatKey(open);
  const newChat = newMark === "1";
  const { data: { data: projects } } = useSuspenseQuery(projectsQuery(client));
  const { requested, applied: latestApplied, failures, announceFailure, failed, failedFields, retry }
    = useChatFilter(client, search, projects);
  const applied = useDeferredValue(latestApplied);
  const { data, dataUpdatedAt } = useSuspenseInfiniteQuery(chatListQuery(client, applied));
  const headingRef = useRef<HTMLHeadingElement>(null);
  const main = mainChatOf(search);
  const panel = useSidePanel(main);
  const { collapsed, listBeside, covered } = useChatsLayout(panel?.open === true);
  const chatRef = useRef<HTMLDivElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const showPanelRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const [renaming, setRenaming] = useState<RenameAsk | null>(null);
  useCoveredChatFocus(covered, chatRef);
  const pendingFocus = usePendingFocus();
  const lastResultRef = useRef<{ key: string; items: readonly AnyChatListItem[]; known: KnownChats } | null>(null);
  // The chat that "Chats" closed, for the one mount of the list that follows.
  const [returnKey, setReturnKey] = useState<string>();
  const [shownKey, setShownKey] = useState(openKey);
  const moveId = useRouterState({ select: ({ location }) => location.state.chatMove });
  /** The move from the task page that opened the chat. */
  const [move, setMove] = useState<ChatMove | null>(null);
  const moveWaits = useUiStore(({ chatMove }) => chatMove !== null && chatMove.id === moveId);

  if (openKey !== shownKey) {
    setShownKey(openKey);
    setMove(null);
    if (openKey !== undefined) {
      setReturnKey(undefined);
    }
  }

  // The layout effects open the tab and move the focus to it before the first paint, and after the shell moved the
  // focus to `<main>`. A move opens its tab one time: another visit of the same history entry finds no move in the
  // store.
  useLayoutEffect(() => {
    const { chatMove, setChatMove } = useUiStore.getState();

    if (chatMove !== null && chatMove.id === moveId) {
      setChatMove(null);
      openInSidePanel(chatMove.chat, chatMove.target);
      // eslint-disable-next-line react-hooks/set-state-in-effect -- the chat opens at the place of the move
      setMove(chatMove);
    }
  }, [moveId]);

  useLayoutEffect(() => {
    if (move !== null) {
      focusTab(activeTab(panelRef.current!));
    }
  }, [move]);

  // A start that cleared a filter part says its words here, before the count: a focus in the rows moves to the list.
  function sayWordsBeforeCount(): void {
    const { startedChat } = useUiStore.getState();

    if (startedChat !== null && !startedChat.focus && open !== undefined && sameChat(open, startedChat)) {
      sayStartedWords();
    }
  }

  // The first result after a mount announces nothing, and a result of a new filter its count.
  const announceChanges = useEffectEvent((items: readonly AnyChatListItem[], total: number) => {
    const before = lastResultRef.current;
    const key = filterKey(applied);
    const { chatStartWatch: watch, startedChat, setChatStartWatch } = useUiStore.getState();

    lastResultRef.current = { key, items, known: knownChats(items, before?.key === key ? before.known : undefined) };
    if (watch?.answeredAt != null && dataUpdatedAt >= watch.answeredAt) {
      setChatStartWatch(null);
    }
    if (before === null) {
      return;
    }
    if (before.key !== key) {
      sayWordsBeforeCount();
      announce(resultCountWords(total));
      return;
    }

    const announced = watch === null ? items : items.filter((item) => !isWatchedChat(item, watch));
    const shownChats = [open ?? (newChat ? startedChat : null), secondChatOf(panel)].filter((one) => one != null);

    for (const words of chatListAnnouncements(before.items, announced, shownChats, before.known)) {
      announce(words);
    }
  });

  // A read that gives an equal list keeps `data` and changes only the time.
  useEffect(() => {
    announceChanges(chatListItems(data.pages), data.pages[0]!.data.total);
  }, [data, dataUpdatedAt]);

  function watchStart(startTag: string): void {
    const known = [...lastResultRef.current!.known.values()];
    const snapshot = new Set(known.filter((item) => !("task" in item) && item.tag === startTag).map(chatKey));

    useUiStore.getState().setChatStartWatch({ tag: startTag, snapshot, answeredAt: null });
  }

  const sayFailure = useEffectEvent(() => {
    if (announceFailure) {
      announce(FILTER_FAILURE_TEXT);
    }
  });

  useEffect(() => {
    if (failures > 0) {
      sayFailure();
    }
  }, [failures]);

  useEffect(() => {
    useUiStore.getState().setLastDashboard({
      ...(project === undefined ? {} : { project }),
      ...(q === undefined ? {} : { q }),
      ...(task === undefined ? {} : { task }),
      ...(tag === undefined ? {} : { tag }),
      ...(chat === undefined ? {} : { chat }),
      ...(newMark === undefined ? {} : { new: newMark }),
    });
  }, [project, q, task, tag, chat, newMark]);

  // The row is looked up at the close: the list can mount it again while the dialog is open.
  function renameFocus(ask: RenameAsk): HTMLElement | null {
    const opener = ask.from === "row"
      ? document.querySelector<HTMLElement>(`[data-chat-key="${chatKey(ask)}"]`)
      : ask.from;

    if (opener?.isConnected === true) {
      // The list also renders rows out of view, and the dialog gives the focus back without a scroll.
      opener.scrollIntoView({ block: "nearest" });
      return opener;
    }
    // The New chat view uses the same ref for its heading, and a narrow window shows that view without the list.
    return (open === undefined ? null : headingRef.current) ?? searchRef.current ?? headingRef.current;
  }

  useDocumentTitle(TITLE);

  // `from` is the main chat of the control that left. When the address moved to another chat, the state of `from` did
  // not change, so each of the two gives the heading.
  function focusAfterPanel(from: ChatPlace): void {
    focusInView(panelOpenNow(from) === false ? showPanelRef.current : headingRef.current);
  }

  function focusAfterShowButton(from: ChatPlace): void {
    if (panelOpenNow(from) === true) {
      focusTab(activeTab(panelRef.current!));
    } else {
      focusInView(headingRef.current);
    }
  }

  const showList = listBeside || (open === undefined && !newChat);
  const showChat = listBeside || open !== undefined || newChat;

  return (
    // The line of the page frame paints above the page. The transparent border takes the width of that line at each
    // zoom, so the line never covers the focus ring of a row.
    <div className={`flex h-screen min-h-[30rem] border-l border-transparent pt-(--title-band) ${collapsed ? BESIDE_ICONS_CLASS : BESIDE_WIDE_CLASS}`}>
      <ScreenHeading className="sr-only">{TITLE}</ScreenHeading>
      {showList && (
        <ChatList
          filter={applied}
          requested={requested}
          projects={projects}
          failedFields={failed ? failedFields : null}
          onRetry={retry}
          openKey={openKey}
          returnKey={returnKey}
          onReturned={() => {
            setReturnKey(undefined);
          }}
          className={listBeside ? "w-task-sidebar shrink-0 border-r border-line" : "w-full"}
          searchRef={searchRef}
          onRename={(renamed) => {
            setRenaming({ ...renamed, from: "row" });
          }}
          onFocusLost={() => {
            pendingFocus(() => {
              focusInView(headingRef.current);
            });
          }}
        />
      )}
      {showChat && (
        <div className="relative flex min-w-0 flex-1">
          {/* It keeps its layout under the panel, so its scroll position stays. */}
          <div ref={chatRef} inert={covered} {...(covered ? COVERED_CHAT_MARK : {})} className="isolate flex min-w-0 flex-1">
            <DashboardChat
              filter={applied}
              open={open}
              newChat={newChat}
              filterProject={requested.project}
              projects={projects}
              listBeside={listBeside}
              headingRef={headingRef}
              showPanel={main === undefined || panel?.open !== false
                ? null
                : {
                    buttonRef: showPanelRef,
                    onShow: () => {
                      pendingFocus(() => {
                        focusAfterShowButton(main);
                      });
                      useSidePanelStore.getState().showPanel(main);
                    },
                    onFocusLost: () => {
                      pendingFocus(() => {
                        if (focusDropped()) {
                          focusAfterShowButton(main);
                        }
                      });
                    },
                  }}
              openPlace={move?.place}
              onBack={() => {
                setReturnKey(openKey ?? NEW_CHAT_KEY);
              }}
              onStart={watchStart}
              onRename={(renamed, button) => {
                setRenaming({ ...renamed, from: button });
              }}
            />
          </div>
          {/* Not before the move opens its tab: the tab that was active before announces its state when it mounts. */}
          {main !== undefined && panel?.open === true && !moveWaits && (
            <SidePanel
              key={chatPlaceText(main)}
              main={main}
              panel={panel}
              covers={covered}
              panelRef={panelRef}
              onLeave={() => {
                pendingFocus(() => {
                  focusAfterPanel(main);
                });
              }}
              onFocusLost={() => {
                pendingFocus(() => {
                  if (focusDropped()) {
                    focusAfterPanel(main);
                  }
                });
              }}
            />
          )}
        </div>
      )}
      {renaming !== null && (
        <RenameChatDialog
          queryClient={queryClient}
          client={client}
          tag={renaming.tag}
          chat={renaming.chat}
          title={renaming.title}
          finalFocus={() => renameFocus(renaming)}
          onClose={() => {
            setRenaming(null);
          }}
        />
      )}
    </div>
  );
}
