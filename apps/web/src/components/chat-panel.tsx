import { Button } from "@base-ui/react/button";
import {
  AssistantRuntimeProvider,
  useAui,
  useAuiState,
  useExternalStoreRuntime,
  useThreadViewport,
  type AppendMessage,
  type QueueItemState,
} from "@assistant-ui/react";
import {
  Thread,
  type ComposerFiles,
  type ComposerPopoverProps,
  type ThreadComponents,
} from "@kit/components/assistant-ui/elements/thread.aui";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { chatBusy, turnRuns, type Chat, type ChatStatus, type ChatSubagent, type Client, type ProjectChat } from "@tasma/protocol";
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { useChatLog } from "../api/chat-log";
import { chatQuery, type ChatPlace } from "../api/queries";
import { useAdapterComposer, useAttachmentAdapter, type ChatAttachmentAdapter } from "../lib/attachment-adapter";
import { chatOpenRequests, chatRequestOf, type RequestPanelInput } from "../lib/chat-approval";
import type { ChatMessage, ChatUsage } from "../lib/chat-fold";
import type { ChatItemPlace } from "../lib/chat-place";
import {
  chatAgentName,
  chatLimit,
  chatPicker,
  chatRequestEnd,
  chatStateText,
  chatThreadMessage,
  isChatMissing,
  messageFiles,
  messageText,
  withWholeText,
  type ThreadSource,
} from "../lib/chat-messages";
import { COMPOSER_FILES } from "../lib/composer-files";
import { ClockCountdownIcon, WarningIcon, XIcon } from "../lib/icons";
import { CHAT_HEADING_MARK, CHAT_HEADING_SELECTOR, focusInView, KIT_INPUT } from "../lib/focus-in-view";
import { pickerFocusLost } from "../lib/picker-line";
import { pickerShortcutKeyDown } from "../lib/picker-shortcut";
import { sayStartedWords } from "../lib/started-chat";
import { useChatOptionPicks, type ChatOptionPicks } from "../lib/use-chat-option-picks";
import { chatOpenMessageId, chatUserSeq, useChatScroll, type ChatScrollInput } from "../lib/use-chat-scroll";
import { useChatSeen, type SeenWatch } from "../lib/use-chat-seen";
import { useChatThreadFocus } from "../lib/use-chat-thread-focus";
import { useChatWrites } from "../lib/use-chat-writes";
import { useComposerVoice, type ComposerVoice } from "../lib/use-composer-voice";
import { focusDropped, useFocusLost } from "../lib/use-focus-lost";
import { useMentionInput, type MentionInput } from "../lib/use-mention-input";
import { useMinute } from "../lib/use-minute";
import { chatDraft, chatDraftKey, subscribeChatDraft, useChatDraftStore, type ChatDraftPlace } from "../store/chat-drafts";
import { heldFiles, useChatFilesStore } from "../store/chat-files";
import { useUiStore } from "../store/ui";
import { AttachmentRow } from "./attachment-row";
import { ChatOptionMenu, PickerLine } from "./chat-option-menu";
import { ChatRequestPanel } from "./chat-request-panel";
import { ChatDataViews, ChatEmpty, ChatToolGroup, ChatToolView } from "./chat-tool";
import { ChatWorkingLine } from "./chat-working-line";
import { ComposerBelow } from "./composer-below";
import { ContextIndicator } from "./context-indicator";
import { BUTTON_CLASS, ICON_BUTTON_CLASS } from "./control-classes";
import { MentionMenu } from "./mention-menu";
import { SentFiles } from "./sent-files";
import { SlashCommandMenu, type SlashCommandInput } from "./slash-command-menu";
import { Tooltip } from "./tooltip";
import { VoiceActions } from "./voice-input";
import { WorkingAgents } from "./working-agents";

type ChatPanelProps = {
  tag: string;
  task: string;
  chat: number;
  /** The header shows the state. A busy chat shows it also when this is false. */
  marked: boolean;
  onClose: () => void;
  /** Move focus to the panel heading when the panel mounts. A host sets it when the user opens a chat. */
  focusOnMount?: boolean;
};

/** What the panel shows of its transcript and of the log that it reads. `busy` is from `chatBusy`. */
type LogState = { status: ChatStatus; busy: boolean; threadShown: boolean; failures: number; usage: ChatUsage | null };

type RoundProps = ChatPlace & {
  headingRef: RefObject<HTMLHeadingElement | null>;
  onLog: (log: LogState) => void;
  onReset: () => void;
  openPlace: ChatItemPlace | undefined;
  /** The name of the chat, for its announcements. */
  name: string | undefined;
};

type TranscriptProps = RoundProps & { client: Client; record: Chat | ProjectChat };

/** What the transcript knows of `SeenWatch`. The tracker reads the viewport. */
type SeenInput = Omit<SeenWatch, "viewport">;

/** The open place of one round of the transcript. */
type ChatOpening = Pick<ChatScrollInput, "openId" | "place" | "lastId">;

/** What the transcript knows of `ChatScrollInput`. The scroll component reads the rest from the kit. */
type ScrollInput = ChatOpening & Pick<ChatScrollInput, "userSeq" | "ownTurn" | "onFollow">;

/** What `ChatTranscript` gives the composer slots through `extras` of the runtime, from the ready view on. */
type ComposerExtras = ChatOptionPicks & {
  seenWatch: SeenInput;
  scroll: ScrollInput;
  /** Called when the picker line leaves with the focus in a picker. */
  onLineLost: () => void;
  requests: RequestPanelInput;
  voice: ComposerVoice;
  files: ComposerFiles;
  commands: SlashCommandInput;
  mentions: MentionInput;
  subagents: readonly ChatSubagent[];
};

function isComposerExtras(extras: unknown): extras is ComposerExtras {
  return typeof extras === "object" && extras !== null && "pick" in extras;
}

/** It sits inside the thread viewport, so it can read the scroll box of the thread. */
function ChatSeenTracker(watch: SeenInput): null {
  const viewport = useThreadViewport((s) => s.element.viewport);

  useChatSeen({ ...watch, viewport });
  return null;
}

/** It sits inside the thread viewport, so it can read the scroll box and the messages of the thread. */
function ChatScroll(input: ScrollInput): null {
  const viewport = useThreadViewport((s) => s.element.viewport);
  const scrollToBottom = useThreadViewport((s) => s.scrollToBottom);
  const messages = useAuiState((s) => s.thread.messages);
  const atEnd = useThreadViewport((s) => s.isAtBottom);

  useChatScroll({ ...input, viewport, scrollToBottom, messages, atEnd });
  return null;
}

/**
 * The seen tracker and the scroll in the composer. Their data comes through
 * the runtime extras, so `THREAD_COMPONENTS` stays one object: a new one would
 * change the context that every message of the thread reads.
 */
function ChatComposerStart(): ReactNode {
  const extras = useAuiState((s) => s.thread.extras);

  return isComposerExtras(extras) && (
    <>
      <ChatSeenTracker {...extras.seenWatch} />
      <ChatScroll {...extras.scroll} />
    </>
  );
}

/** The lines under the card, then the picker line. */
function ChatComposerBelow(): ReactNode {
  const extras = useAuiState((s) => s.thread.extras);

  return (
    <>
      <ComposerBelow />
      {isComposerExtras(extras) && <ChatPickerLine {...extras} />}
    </>
  );
}

function ChatPickerLine({ picks, pick, onLineLost, subagents }: ComposerExtras): ReactNode {
  const pickerLost = pickerFocusLost(onLineLost);

  return (
    <PickerLine>
      {picks.map(({ category, option, hidden, pending }) => (
        <ChatOptionMenu
          key={category}
          picker={chatPicker(category)}
          option={option}
          hidden={hidden}
          pending={pending}
          onPick={(value) => {
            // A loading picker does not open its menu.
            pick(option!, value);
          }}
          onFocusLost={pickerLost}
        />
      ))}
      {subagents.length > 0 && <WorkingAgents subagents={subagents} onFocusLost={pickerLost} />}
    </PickerLine>
  );
}

/** The `/` menu and the `@` menu of the composer. */
function ChatComposerPopover(props: ComposerPopoverProps): ReactNode {
  const extras = useAuiState((s) => s.thread.extras);

  return isComposerExtras(extras) && (
    <>
      <SlashCommandMenu {...props} {...extras.commands} />
      <MentionMenu {...props} {...extras.mentions} />
    </>
  );
}

const THREAD_COMPONENTS: ThreadComponents = {
  ToolFallback: ChatToolView,
  ToolGroup: ChatToolGroup,
  Welcome: ChatEmpty,
  ComposerStart: ChatComposerStart,
  ComposerAbove: ChatRequestPanel,
  Indicator: ChatWorkingLine,
  ComposerActionEnd: VoiceActions,
  ComposerBelow: ChatComposerBelow,
  ComposerPopover: ChatComposerPopover,
  ComposerAttachmentRow: AttachmentRow,
  UserMessageFiles: SentFiles,
};

const NO_MESSAGES: readonly ChatMessage[] = [];

const NO_QUEUE_ITEMS: readonly QueueItemState[] = [];

export function StateMark({ status, now }: { status: ChatStatus; now: number }): ReactNode {
  const text = chatStateText(status, now);

  if (chatLimit(status) !== undefined) {
    return (
      <span className="inline-flex items-center gap-1.5">
        <ClockCountdownIcon size={14} aria-hidden="true" className="shrink-0 text-signal" />
        {text}
      </span>
    );
  }
  switch (status.state) {
    case "working":
      return (
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-running" />
          {text}
        </span>
      );
    case "needs-you":
      return (
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-signal" />
          {text}
        </span>
      );
    case "failed":
      return (
        <span className="inline-flex items-center gap-1.5">
          <WarningIcon size={14} aria-hidden="true" className="shrink-0 text-signal" />
          {text}
        </span>
      );
    case "continued-outside":
      return <span className="text-subtle">{text}</span>;
  }
}

/** A `StateMark` on a clock of its own, so a header does not render again each minute. */
export function HeaderStateMark({ status }: { status: ChatStatus }): ReactNode {
  return <StateMark status={status} now={useMinute()} />;
}

function statusText(failed: boolean, missing: boolean, log: LogState | null, name: string | undefined): string {
  if (failed) {
    return missing ? `${name ?? "This chat"} does not exist.` : `${name ?? "The chat"} cannot be read.`;
  }
  if (log !== null && log.failures >= 2) {
    return `${name ?? "The chat"} cannot be read now. Tasma tries again.`;
  }
  return log?.threadShown === true ? "" : `Loading ${name ?? "the chat"}`;
}

/**
 * One chat, live: its record, its state and its transcript. It knows nothing
 * of its host, which places it and closes it.
 */
export function ChatPanel(props: ChatPanelProps): ReactNode {
  // Another chat starts with none of the state of the last one, also in a host that keeps the panel mounted.
  return <ChatPanelBody key={JSON.stringify([props.tag, props.task, props.chat])} {...props} />;
}

function ChatPanelBody({ tag, task, chat, marked, onClose, focusOnMount = false }: ChatPanelProps): ReactNode {
  // Any host can place the panel, so it takes the clients from the router.
  const { client, queryClient } = useRouter().options.context;
  const read = useQuery(chatQuery(client, tag, task, chat), queryClient);
  const record = read.data?.data;
  const [log, setLog] = useState<LogState | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const headingId = useId();
  const takeHeadingFocus = useEffectEvent(() => {
    if (focusOnMount) {
      focusInView(headingRef.current);
    }
  });

  useEffect(() => {
    takeHeadingFocus();
  }, []);

  return (
    <section aria-labelledby={headingId} className="flex h-full min-h-0 flex-col">
      <div className="flex items-start gap-3 border-b border-line px-6 py-3">
        <div className="min-w-0 flex-1">
          <h2
            ref={headingRef}
            id={headingId}
            tabIndex={-1}
            {...CHAT_HEADING_MARK}
            className="font-chrome text-base font-semibold wrap-anywhere"
          >
            {record === undefined ? `Chat ${String(chat)}` : `${chatAgentName(record.agent)} · ${record.step}`}
          </h2>
          <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
            {record !== undefined && <span className="text-subtle">{`Chat ${String(chat)}`}</span>}
            {log?.threadShown === true && (marked || log.busy) && <HeaderStateMark status={log.status} />}
            {log?.threadShown === true && log.usage !== null && (
              <ContextIndicator
                usage={log.usage}
                onFocusLost={() => {
                  focusInView(headingRef.current);
                }}
              />
            )}
          </p>
        </div>
        <Tooltip content="Close the chat">
          <Button type="button" aria-label="Close the chat" onClick={onClose} className={ICON_BUTTON_CLASS}>
            <XIcon size={16} aria-hidden="true" />
          </Button>
        </Tooltip>
      </div>
      <ChatBody tag={tag} task={task} chat={chat} headingRef={headingRef} onLog={setLog} />
    </section>
  );
}

type ChatBodyProps = ChatPlace & {
  /** The heading of the host, where the focus goes when an element of the body that has it goes away. */
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** Gets the log state of the transcript, null while no log runs. */
  onLog?: (log: LogState | null) => void;
  /** Added to the classes of the status line and of its Try again. */
  lineClassName?: string;
  /** The name of the chat, which its announcements then start with. A host gives it while another chat is live too. */
  name?: string | undefined;
  /** The status line also has `name`. */
  nameInStatus?: boolean;
  /** The place that the chat opens at. It counts until the transcript shows for the first time. */
  openPlace?: ChatItemPlace | undefined;
};

/**
 * The status line, the transcript and the announcements of one chat, live,
 * under the header of its host. The host lays it out in a flex column.
 */
export function ChatBody(props: ChatBodyProps): ReactNode {
  return <ChatBodyOfChat key={JSON.stringify([props.tag, props.task, props.chat])} {...props} />;
}

function ChatBodyOfChat(
  { tag, task, chat, headingRef, onLog, lineClassName = "", name, nameInStatus = false, openPlace }: ChatBodyProps,
): ReactNode {
  const { client, queryClient } = useRouter().options.context;
  const read = useQuery(chatQuery(client, tag, task, chat), queryClient);
  // The log state of the current round of the transcript, null until its log runs.
  const [log, setLog] = useState<LogState | null>(null);
  const [round, setRound] = useState(0);
  const [showed, setShowed] = useState(false);
  const missing = isChatMissing(read.error);
  // After the log starts, a failed read of the record shows only when it says that the chat does not exist.
  const failed = read.error !== null && (log === null || missing);

  function changeLog(next: LogState | null): void {
    setLog(next);
    onLog?.(next);
  }

  function restart(): void {
    setShowed(showed || log?.threadShown === true);
    changeLog(null);
    setRound(round + 1);
  }

  return (
    <>
      <p role="status" className={`px-6 py-2 text-sm text-subtle empty:py-0 ${lineClassName}`}>
        {statusText(failed, missing, log, nameInStatus ? name : undefined)}
      </p>
      {failed && !missing && (
        <RetryButton
          headingRef={headingRef}
          className={lineClassName}
          onRetry={() => {
            void read.refetch();
          }}
        />
      )}
      <ChatRound
        key={round}
        tag={tag}
        task={task}
        chat={chat}
        headingRef={headingRef}
        onLog={changeLog}
        onReset={restart}
        openPlace={showed ? undefined : openPlace}
        name={name}
      />
    </>
  );
}

type RetryButtonProps = { headingRef: RefObject<HTMLHeadingElement | null>; className: string; onRetry: () => void };

/** Any read of the record can remove the button, also one the user did not start. Focus then goes to the heading. */
function RetryButton({ headingRef, className, onRetry }: RetryButtonProps): ReactNode {
  const ref = useRef<HTMLButtonElement>(null);

  useFocusLost(ref, () => {
    focusInView(headingRef.current);
  });

  return (
    <div className={`px-6 pb-2 ${className}`}>
      <Button
        ref={ref}
        type="button"
        onClick={() => {
          focusInView(headingRef.current);
          onRetry();
        }}
        className={BUTTON_CLASS}
      >
        Try again
      </Button>
    </div>
  );
}

/**
 * One round of the transcript, which a reset of the log ends. Its log starts
 * with a record read after the round began: a cached record, or one read
 * before a reset, can hold an old `seq`.
 */
function ChatRound(props: RoundProps): ReactNode {
  const { client, queryClient } = useRouter().options.context;
  const { tag, task, chat } = props;
  const read = useQuery({ ...chatQuery(client, tag, task, chat), refetchOnMount: "always" }, queryClient);
  const [started, setStarted] = useState(false);

  // A failed read also counts as fetched.
  if (!started && read.isFetchedAfterMount && read.isSuccess) {
    setStarted(true);
  }

  return started && <ChatTranscript {...props} client={client} record={read.data!.data} />;
}

function ChatTranscript(
  { client, tag, task, chat, record, headingRef, onLog, onReset, openPlace, name }: TranscriptProps,
): ReactNode {
  const { view, ready: caughtUp, failures, resets } = useChatLog(client, tag, task, chat, record.seq);
  const ready = caughtUp && resets === 0;
  const { status, ownTurn, subagents } = view.fold;
  const running = turnRuns(view.fold);
  const statusKey = JSON.stringify(status);
  const busy = chatBusy(view.fold);
  const { usage } = view;
  const { agent, folder } = record;
  const [opening, setOpening] = useState<ChatOpening | null>(null);
  const [autoScroll, setAutoScroll] = useState(false);
  const [runtimeReady, setRuntimeReady] = useState(false);
  const [gateOpen, setGateOpen] = useState(false);
  const threadShown = ready && gateOpen;

  // One time per round: a later change of `seen`, `busy` or the messages does not move the open place.
  if (ready && opening === null) {
    setOpening({
      openId: chatOpenMessageId(view.messages, record.seen, busy),
      place: openPlace,
      lastId: view.messages.at(-1)?.id,
    });
  }

  // The open scroll to a place needs the whole text on the page, which holds the item and the content under it.
  const threadMessages = opening?.place === undefined || gateOpen ? view.messages : withWholeText(view.messages);
  const mentions = useMentionInput(tag, folder);
  const place = { tag, task, chat };
  const writes = useChatWrites(place);
  const attachments = useAttachmentAdapter(place);
  // The message shows from its `user` event; a failed send puts its text and its files back.
  const sendQueued = (message: AppendMessage) => {
    writes.send(messageText(message), messageFiles(message)).catch(() => undefined);
  };
  const voice = useComposerVoice(place);
  const optionPicks = useChatOptionPicks({ tag, task, chat, view, agent, ready, write: writes.pick, name });
  const extras: ComposerExtras | undefined = opening === null
    ? undefined
    : {
        ...optionPicks,
        seenWatch: { tag, task, chat, seq: view.seq, seen: record.seen, busy },
        scroll: { ...opening, userSeq: chatUserSeq(view.messages), ownTurn, onFollow: setAutoScroll },
        onLineLost: () => {
          focusInView(headingRef.current);
        },
        requests: {
          agent,
          place,
          folder,
          items: chatOpenRequests(view),
          resultOf: (id) => {
            const request = chatRequestOf(view, id);
            return request && chatRequestEnd(request);
          },
        },
        voice,
        files: COMPOSER_FILES,
        commands: { agent, commands: view.commands, running },
        mentions,
        subagents,
      };
  const runtime = useExternalStoreRuntime({
    // One view for the whole log: a message that the kit first sees as running shows its text only
    // after the open scroll.
    messages: ready ? threadMessages : NO_MESSAGES,
    convertMessage: (message: ThreadSource) => chatThreadMessage(message, folder, agent, place),
    // The whole turn, also while it waits at a request: the kit shows Stop when the message input is empty.
    // Stop also ends the subagents, so it shows while they work. A job wait shows no Stop.
    isRunning: ready && (running || subagents.length > 0),
    // With a queue, the kit sends each message here and never to `onNew`, also during a turn.
    queue: {
      items: NO_QUEUE_ITEMS,
      steerItems: NO_QUEUE_ITEMS,
      enqueue: sendQueued,
      steer: sendQueued,
      move: () => undefined,
      edit: () => undefined,
      remove: () => undefined,
    },
    onNew: (message) => writes.send(messageText(message), messageFiles(message)),
    onCancel: () => writes.cancel(),
    // The kit form of the request panel shows its controls only while the runtime has this handler.
    onRespondToToolApproval: (options) => writes.answer(chatRequestOf(view, options.approvalId), options),
    adapters: { attachments },
    extras,
  });
  useAdapterComposer(attachments, runtime);
  const report = useEffectEvent(() => {
    onLog({ status, busy, threadShown, failures, usage });
  });
  const endRound = useEffectEvent(onReset);

  // The thread mounts after the runtime took the ready view, so the first `isRunning` of a busy chat
  // is no run start for its listeners. The kit delivers an event in a microtask, to the listeners at
  // that time. This microtask comes after that delivery.
  useEffect(() => {
    if (ready) {
      queueMicrotask(() => {
        setRuntimeReady(true);
      });
    }
  }, [ready]);

  // A layout effect: the status line of the host goes away in the frame where the thread shows.
  useLayoutEffect(() => {
    report();
  }, [statusKey, busy, threadShown, failures, usage?.used, usage?.size]);

  useEffect(() => {
    if (resets > 0) {
      endRound();
    }
  }, [resets]);

  return (
    <AssistantRuntimeProvider runtime={runtime}>
      <ChatDataViews />
      <ChatDraft place={place} />
      <ChatFiles place={place} adapter={attachments} />
      {ready && opening !== null && runtimeReady && (
        <ChatThreadGate
          lastId={opening.lastId}
          onShow={() => {
            setGateOpen(true);
          }}
        >
          <ChatThread place={place} headingRef={headingRef} autoScroll={autoScroll} />
        </ChatThreadGate>
      )}
    </AssistantRuntimeProvider>
  );
}

type ThreadGateProps = { lastId: string | undefined; onShow: () => void; children: ReactNode };

/**
 * The kit thread with no messages shows its new-chat layout, so the thread
 * mounts only when the kit holds `lastId`. `onShow` stays in a layout effect:
 * from a passive effect, a frame of the thread can paint before the open scroll.
 */
function ChatThreadGate({ lastId, onShow, children }: ThreadGateProps): ReactNode {
  const holds = useAuiState((s) => lastId === undefined || s.thread.messages.some(({ id }) => id === lastId));
  const show = useEffectEvent(onShow);

  useLayoutEffect(() => {
    if (holds) {
      show();
    }
  }, [holds]);

  return holds ? children : null;
}

type ChatFilesProps = {
  place: ChatDraftPlace;
  /** The adapter of the composer, which marks the files that this component adds. */
  adapter: ChatAttachmentAdapter;
};

/**
 * Keeps the files of the composer and the held files of the place the same,
 * both ways, from the mount on, and adds the files that go back to the place.
 * A file that failed while it was prepared leaves the composer.
 */
export function ChatFiles({ place, adapter }: ChatFilesProps): null {
  const aui = useAui();
  // The files that this component adds, until each add ends, and whether each showed.
  // StrictMode runs the mount effect twice.
  const addingRef = useRef(new Map<File, boolean>());
  // The `writeHeld` of the effect that runs now: an add that ends after the unmount writes nothing.
  const writeHeldRef = useRef<(() => void) | undefined>(undefined);

  useEffect(() => {
    const adding = addingRef.current;
    const key = chatDraftKey(place);
    const removing = new Set<string>();
    const shown = () => aui.composer.getState().attachments;
    // A file that this component adds is held from the start of its add until it shows. After that only the
    // composer holds it: the user can remove it before its add ends.
    const writeHeld = (): void => {
      const attachments = shown();
      const ids = new Set(attachments.map(({ id }) => id));
      for (const file of adding.keys()) {
        if (ids.has(adapter.restoredId(file) ?? "")) {
          adding.set(file, true);
        }
      }
      const unshown = [...adding].filter(([, showed]) => !showed).map(([file]) => file);
      useChatFilesStore.getState().setHeld(place, [...attachments.map(({ file }) => file!), ...unshown]);
    };
    writeHeldRef.current = writeHeld;
    const add = (files: readonly File[]): void => {
      const shownFiles = new Set(shown().map(({ file }) => file));
      for (const file of files.filter((one) => !shownFiles.has(one) && !adding.has(one))) {
        adding.set(file, false);
        adapter.markRestored(file);
        void aui.composer.addAttachment(file).catch(() => undefined).finally(() => {
          adding.delete(file);
          writeHeldRef.current?.();
        });
      }
      writeHeld();
    };

    add(heldFiles(place));
    add(useChatFilesStore.getState().takeReturned(place));
    const stopStore = useChatFilesStore.subscribe((state, before) => {
      if (state.returned.has(key)) {
        add(useChatFilesStore.getState().takeReturned(place));
      }
      // Only another place empties the held files while the composer holds files: they moved with a start of New chat.
      // An add that showed and left is not held, so it does not count.
      const composerHasFiles = shown().length > 0 || [...adding.values()].includes(false);
      if (!state.held.has(key) && before.held.has(key) && composerHasFiles) {
        adding.clear();
        void aui.composer.clearAttachments();
      }
    });
    const stopComposer = aui.subscribe(() => {
      for (const { id, status } of shown()) {
        if (status.type === "incomplete" && !removing.has(id)) {
          removing.add(id);
          void aui.composer.attachment({ id }).remove();
        }
      }
      writeHeld();
    });
    return () => {
      writeHeldRef.current = undefined;
      stopStore();
      stopComposer();
    };
  }, [aui, place, adapter]);

  return null;
}

/** Keeps the composer text and the draft of the place the same, both ways, from the mount on. */
export function ChatDraft({ place }: { place: ChatDraftPlace }): null {
  const aui = useAui();

  useEffect(() => {
    const fill = (draft: string): void => {
      if (draft !== aui.composer.getState().text) {
        aui.composer.setText(draft);
      }
    };

    fill(chatDraft(place));
    const stopDraft = subscribeChatDraft(place, fill);
    const stopComposer = aui.subscribe(() => {
      useChatDraftStore.getState().setDraft(place, aui.composer.getState().text);
    });
    return () => {
      stopDraft();
      stopComposer();
    };
  }, [aui, place]);

  return null;
}

/** The focus and the words of a start from the New chat view, when the composer of its chat shows. */
function useStartedChat(
  { tag, task, chat }: ChatPlace,
  threadRef: RefObject<HTMLElement | null>,
): void {
  // StrictMode runs the effect again after the cleanup of `useFocusLost` moved the focus to the heading.
  const focusAgainRef = useRef(false);
  const take = useEffectEvent(() => {
    const ui = useUiStore.getState();
    const started = ui.startedChat;
    const taken = task === undefined && started?.tag === tag && started.chat === chat;
    const focus = taken ? started.focus : focusAgainRef.current;

    focusAgainRef.current = taken && started.focus;
    if (focus && (focusDropped() || document.activeElement!.matches(CHAT_HEADING_SELECTOR))) {
      focusInView(threadRef.current!.querySelector<HTMLElement>(KIT_INPUT));
    }
    if (taken) {
      sayStartedWords();
      ui.setStartedChat(null);
    }
  });

  useEffect(() => {
    take();
  }, []);
}

/** The kit thread. When a reset removes it with focus inside, focus moves to the panel heading. */
function ChatThread(
  { place, headingRef, autoScroll }: {
    place: ChatPlace;
    headingRef: RefObject<HTMLHeadingElement | null>;
    autoScroll: boolean;
  },
): ReactNode {
  const ref = useRef<HTMLDivElement>(null);
  const focusHeading = (): void => {
    focusInView(headingRef.current);
  };
  const focusEvents = useChatThreadFocus(ref, focusHeading);

  useFocusLost(ref, focusHeading);
  useStartedChat(place, ref);

  // The size container that the composer and the request panel take their height limits from.
  return (
    <div ref={ref} {...focusEvents} onKeyDown={pickerShortcutKeyDown} className="min-h-0 flex-1 [container-type:size]">
      <Thread autoFocus={false} components={THREAD_COMPONENTS} autoScroll={autoScroll} />
    </div>
  );
}
