"use client";

import {
  // tasma-edit: the attachment button stands first in the start of the action row
  ComposerAddAttachment,
  // tasma-edit end
  ComposerAttachments,
  UserMessageAttachments,
} from "@kit/components/assistant-ui/elements/attachment.aui";
import { File, getFileHref } from "@kit/components/assistant-ui/elements/file";
import { ThreadFollowupSuggestions } from "@kit/components/assistant-ui/elements/follow-up-suggestions.aui";
import { Image } from "@kit/components/assistant-ui/elements/image";
import { MarkdownText } from "@kit/components/assistant-ui/elements/markdown-text";
import {
  Reasoning,
  ReasoningContent,
  ReasoningRoot,
  ReasoningText,
  ReasoningTrigger,
} from "@kit/components/assistant-ui/elements/reasoning.aui";
import { ToolFallback } from "@kit/components/assistant-ui/elements/tool-fallback.aui";
import {
  ToolGroupContent,
  ToolGroupRoot,
  ToolGroupTrigger,
} from "@kit/components/assistant-ui/elements/tool-group.aui";
import { TooltipIconButton } from "@kit/components/assistant-ui/elements/tooltip-icon-button";
import { Button } from "@kit/components/ui/button";
import { Skeleton } from "@kit/components/ui/skeleton";
import { cn } from "@kit/lib/utils";
import {
  ActionBarMorePrimitive,
  ActionBarPrimitive,
  AuiIf,
  type AssistantState,
  BranchPickerPrimitive,
  ComposerPrimitive,
  ErrorPrimitive,
  groupPartByType,
  MessagePrimitive,
  SuggestionPrimitive,
  ThreadPrimitive,
  type FileMessagePartComponent,
  type ImageMessagePartComponent,
  type TextMessagePartComponent,
  type ToolCallMessagePartComponent,
  useAuiState,
} from "@assistant-ui/react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  AudioLinesIcon,
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  MicIcon,
  MoreHorizontalIcon,
  // tasma-edit: no edit handler, so no Edit button on a user message
  // tasma-edit end
  PhoneIcon,
  // tasma-edit: no reload handler, so no Refresh button on an agent message
  // tasma-edit end
  SquareIcon,
  ThumbsDownIcon,
  ThumbsUpIcon,
} from "lucide-react";
import {
  createContext,
  useContext,
  useLayoutEffect,
  useRef,
  type ComponentType,
  type FC,
  type PropsWithChildren,
} from "react";
// tasma-edit: a user message shows its line breaks as `<br>`, so a copy keeps them
import { ChatUserText } from "../../../../components/chat-user-text";
// tasma-edit end
// tasma-edit: Send shows a spinner while it waits for the last words of a recording
import { CircleNotchIcon } from "@phosphor-icons/react/CircleNotch";
// tasma-edit end
// tasma-edit: a popover above the card, which the message field controls
import { useCallback, useMemo, useState, type RefObject } from "react";
import { flushSync } from "react-dom";
import { isCompositionKey } from "../../../../lib/composition-key";
// tasma-edit end
// tasma-edit: Send that waits for the files that are not ready
import { useAui, type AssistantClient } from "@assistant-ui/react";
import { useId } from "react";
// tasma-edit end
// tasma-edit: the card offers a copy for a file drag
import { offerCopy } from "../../../../lib/file-drag";
// tasma-edit end

export type ThreadGroupPart = MessagePrimitive.GroupedParts.GroupPart;

const reasoningDuration = (timing: ThreadGroupPart["timing"]) =>
  timing?.completedAt === undefined
    ? undefined
    : Math.round((timing.completedAt - timing.startedAt) / 1000);

/**
 * Optional component overrides for the thread. `AssistantMessage` and
 * `Welcome` replace whole sections; the remaining slots override how the
 * assistant message renders tool calls and part groups. Tool UIs registered
 * by name (toolkit `render`, `useAssistantDataUI`) take precedence over
 * `ToolFallback`. When `TaskGroup` is set, tool calls that carry a nested
 * conversation and have no registered UI render through it instead of the
 * tool group; without it they render like any other tool call.
 */
export type ThreadComponents = {
  AssistantMessage?: ComponentType | undefined;
  Welcome?: ComponentType | undefined;
  ToolFallback?: ToolCallMessagePartComponent | undefined;
  ToolGroup?:
    | ComponentType<PropsWithChildren<{ group: ThreadGroupPart }>>
    | undefined;
  ReasoningGroup?:
    | ComponentType<PropsWithChildren<{ group: ThreadGroupPart }>>
    | undefined;
  TaskGroup?: ComponentType<{ group: ThreadGroupPart }> | undefined;
  // tasma-edit: a slot at the start of the composer action row, and a slot above the composer
  ComposerStart?: ComponentType | undefined;
  ComposerAbove?: ComponentType | undefined;
  // tasma-edit end
  // tasma-edit: a slot for the working mark of a running message, which gets the mark as its children
  Indicator?: ComponentType<PropsWithChildren> | undefined;
  // tasma-edit end
  // tasma-edit: a slot before Send or Stop, and a slot under the card
  ComposerActionEnd?: ComponentType | undefined;
  ComposerBelow?: ComponentType | undefined;
  // tasma-edit end
  // tasma-edit: a popover above the card, which the message field controls
  ComposerPopover?: ComponentType<ComposerPopoverProps> | undefined;
  // tasma-edit end
  // tasma-edit: a slot for the row of attachments, in place of the row of the kit
  ComposerAttachmentRow?: ComponentType | undefined;
  // tasma-edit end
  // tasma-edit: a slot for the files of a user message, in place of the attachments of the kit
  UserMessageFiles?: ComponentType | undefined;
  // tasma-edit end
};
// tasma-edit: a popover above the card, which the message field controls
/** The open popover of the `ComposerPopover` slot. */
export type ComposerPopoverState = {
  /** The id of the element that the field controls: the listbox while the popover has rows, else the popover. */
  controlsId: string;
  /** The id of the highlighted row, undefined when the popover has no row. */
  activeId: string | undefined;
  /** Closes the popover. The field calls it inside `flushSync`, so the kit already sees it closed when it takes the key. */
  release: () => void;
};
export type ComposerPopoverProps = {
  /** The card of the composer, which the popover stands above. Its positioned ancestor is the thread footer. */
  card: RefObject<HTMLDivElement | null>;
  /** Gets the state of the popover of a trigger character, null while it is closed. */
  onState: (char: string, state: ComposerPopoverState | null) => void;
};
const ComposerPopoverContext = createContext<{
  card: RefObject<HTMLDivElement | null>;
  popover: ComposerPopoverState | null;
} | null>(null);
// tasma-edit end
// tasma-edit: the host gives the voice input of the composer through `voice` of the runtime extras
export type ComposerVoice = {
  /** The placeholder of the message field, or undefined for the placeholder of the kit. */
  placeholder: string | undefined;
  /** Send waits for the last words of a recording. */
  sendBusy: boolean;
  /** True when the recording took the send, and the kit must not send. */
  onSend: (steer: boolean) => boolean;
  /** True when Escape stopped or cancelled a recording. */
  onEscape: () => boolean;
};
const composerVoice =(s: AssistantState): ComposerVoice | undefined => {
  const extras = s.thread.extras;
  return typeof extras === "object" && extras !== null && "voice" in extras
    ? (extras as { voice: ComposerVoice }).voice
    : undefined;
};
// tasma-edit end
// tasma-edit: a send waits for the files that are not ready, when the host gives `files` through the runtime extras
export type ComposerFiles = {
  /** The tooltip and the description of Send while the composer waits for its files. */
  waitingText: string;
  /** A send was asked while the composer waits for its files, and nothing was sent. */
  onHeld: () => void;
};
const filesOf = (extras: unknown): ComposerFiles | undefined =>
  typeof extras === "object" && extras !== null && "files" in extras
    ? (extras as { files: ComposerFiles }).files
    : undefined;
/** The composer would send now, and one of its files is not ready. */
const waitsForFiles = ({ canSend, attachments }: Pick<AssistantState["composer"], "canSend" | "attachments">): boolean =>
  canSend && attachments.some(({ status }) => status.type !== "complete");
const composerWaitingText = (s: AssistantState): string | undefined => {
  const files = filesOf(s.thread.extras);
  return files !== undefined && waitsForFiles(s.composer) ? files.waitingText : undefined;
};
/** At a send: true when the composer waits for its files. Then the host is told, and nothing must send. */
export const holdForFiles = (aui: AssistantClient): boolean => {
  const files = filesOf(aui.thread.getState().extras);
  // `send` reads the runtime. The state of the store follows it in a later task.
  if (files === undefined || !waitsForFiles(aui.composer.__internal_getRuntime!().getState())) {
    return false;
  }
  files.onHeld();
  return true;
};
// tasma-edit end

const messageGroupBy = groupPartByType({
  reasoning: ["group-chainOfThought", "group-reasoning"],
  "tool-call": ["group-chainOfThought", "group-tool"],
  "standalone-tool-call": [],
});

type ThreadGroupKey =
  | "group-chainOfThought"
  | "group-reasoning"
  | "group-tool"
  | "group-task";

const TASK_GROUP_PATH: readonly ThreadGroupKey[] = [
  "group-chainOfThought",
  "group-task",
];

const taskAwareGroupBy = (
  part: Parameters<typeof messageGroupBy>[0],
  context?: Parameters<typeof messageGroupBy>[1],
): readonly ThreadGroupKey[] => {
  const path = messageGroupBy(part, context);
  return part.type === "tool-call" &&
    part.messages !== undefined &&
    path.length > 0 &&
    !context?.toolUIs?.[part.toolName]?.length
    ? TASK_GROUP_PATH
    : path;
};

export type ThreadProps = {
  components?: ThreadComponents | undefined;
  autoFocus?: boolean | undefined;
  // tasma-edit: the host sets when the viewport follows new content
  /** Passed to the viewport. Omitted, the viewport keeps the kit default. */
  autoScroll?: boolean | undefined;
  // tasma-edit end
};

const EMPTY_COMPONENTS: ThreadComponents = {};

const ThreadComponentsContext =
  createContext<ThreadComponents>(EMPTY_COMPONENTS);

// Startup exposes a loading placeholder thread; treat it as a new chat so
// the composer mounts centered. Loads after startup keep the docked layout.
const isNewChatView = (s: AssistantState) =>
  s.thread.messages.length === 0 &&
  (!s.thread.isLoading || s.threads.isLoading);

// A switched thread that is still fetching its history: skeleton, not welcome.
const isHistoryLoadingView = (s: AssistantState) =>
  s.thread.messages.length === 0 &&
  s.thread.isLoading &&
  !s.thread.isDisabled &&
  !s.threads.isLoading;

const ThreadHistorySkeleton: FC = () => (
  <div
    data-slot="aui_thread-history-skeleton"
    role="status"
    className="animate-in fade-in fill-mode-both flex flex-col gap-y-6 [animation-delay:150ms] [animation-duration:200ms]"
  >
    <span className="sr-only">Loading conversation</span>
    <Skeleton className="ml-auto h-9 w-2/5 rounded-xl motion-reduce:animate-none" />
    <div className="flex flex-col gap-y-2">
      <Skeleton className="h-4 w-11/12 motion-reduce:animate-none" />
      <Skeleton className="h-4 w-4/5 motion-reduce:animate-none" />
      <Skeleton className="h-4 w-3/5 motion-reduce:animate-none" />
    </div>
    <Skeleton className="ml-auto h-9 w-1/3 rounded-xl motion-reduce:animate-none" />
    <div className="flex flex-col gap-y-2">
      <Skeleton className="h-4 w-10/12 motion-reduce:animate-none" />
      <Skeleton className="h-4 w-2/3 motion-reduce:animate-none" />
    </div>
  </div>
);

export const Thread: FC<ThreadProps> = ({
  components = EMPTY_COMPONENTS,
  autoFocus = true,
  // tasma-edit: the host sets when the viewport follows new content
  autoScroll,
  // tasma-edit end
}) => {
  const isEmpty = useAuiState(isNewChatView);

  return (
    <ThreadComponentsContext.Provider value={components}>
      {/* tasma-edit: the host sets when the viewport follows new content */}
      <ThreadRoot isEmpty={isEmpty} autoFocus={autoFocus} autoScroll={autoScroll} />
      {/* tasma-edit end */}
    </ThreadComponentsContext.Provider>
  );
};

// tasma-edit: the host sets when the viewport follows new content
const ThreadRoot: FC<{ isEmpty: boolean; autoFocus: boolean; autoScroll: boolean | undefined }> = ({
  isEmpty,
  autoFocus,
  autoScroll,
}) => {
// tasma-edit end
  const { Welcome = ThreadWelcome } = useContext(ThreadComponentsContext);

  return (
    <ThreadPrimitive.Root
      className="aui-root aui-thread-root bg-background @container flex h-full flex-col"
      style={{
        ["--thread-max-width" as string]: "44rem",
        ["--composer-bg" as string]:
          "color-mix(in oklab, var(--color-muted) 30%, transparent)",
        ["--composer-radius" as string]: "1rem",
        ["--composer-padding" as string]: "8px",
      }}
    >
      <ThreadPrimitive.Viewport
        // tasma-edit: the view follows the end, the app does the open scroll and the scroll at a message, and reduced motion gets no smooth scroll
        turnAnchor="bottom"
        scrollToBottomOnInitialize={false}
        scrollToBottomOnRunStart={false}
        autoScroll={autoScroll}
        data-slot="aui_thread-viewport"
        className="relative flex flex-1 flex-col overflow-x-auto overflow-y-scroll scroll-smooth motion-reduce:scroll-auto"
        // tasma-edit end
      >
        <div
          className={cn(
            "mx-auto flex w-full max-w-(--thread-max-width) flex-1 flex-col px-4 pt-4",
            isEmpty && "justify-center",
          )}
        >
          <AuiIf condition={isNewChatView}>
            <Welcome />
          </AuiIf>
          <AuiIf condition={isHistoryLoadingView}>
            <ThreadHistorySkeleton />
          </AuiIf>

          <ThreadLoadEarlier />

          <div
            data-slot="aui_message-group"
            className="mb-14 flex flex-col gap-y-6 empty:hidden"
            // tasma-edit: the message list is a silent log; the app announces changes itself
            role="log"
            aria-live="off"
            // tasma-edit end
          >
            <ThreadPrimitive.Messages>
              {() => <ThreadMessage />}
            </ThreadPrimitive.Messages>
          </div>

          <ThreadPrimitive.ViewportFooter
            className={cn(
              "aui-thread-viewport-footer bg-background flex flex-col gap-4 overflow-visible pb-4 md:pb-6",
              // tasma-edit: the footer is the positioned box of the popover above the card, also with no messages
              isEmpty
                ? "relative"
                : "sticky bottom-0 mt-auto rounded-t-(--composer-radius)",
              // tasma-edit end
            )}
          >
            <ThreadScrollToBottom />
            <ThreadFollowupSuggestions />
            {/* tasma-edit: a disabled thread shows no composer, and the slot above the composer shows with it */}
            <AuiIf condition={(s) => !s.thread.isDisabled}>
              <ThreadComposer autoFocus={autoFocus} />
            </AuiIf>
            {/* tasma-edit end */}
            <AuiIf condition={(s) => isNewChatView(s) && s.composer.isEmpty}>
              <ThreadSuggestions />
            </AuiIf>
          </ThreadPrimitive.ViewportFooter>
        </div>
      </ThreadPrimitive.Viewport>
    </ThreadPrimitive.Root>
  );
};

const ThreadMessage: FC = () => {
  const { AssistantMessage: AssistantMessageComponent = AssistantMessage } =
    useContext(ThreadComponentsContext);
  const role = useAuiState((s) => s.message.role);
  const isEditing = useAuiState((s) => s.message.composer.isEditing);
  const isSpoken = useAuiState((s) => s.message.metadata.modality === "voice");

  if (isEditing) return <EditComposer />;
  if (isSpoken) return <SpokenMessage />;
  if (role === "user") return <UserMessage />;
  return <AssistantMessageComponent />;
};

type VoiceRunPosition = "single" | "start" | "middle" | "end";

const useVoiceRunPosition = (): VoiceRunPosition =>
  useAuiState((s) => {
    const before =
      s.thread.messages[s.message.index - 1]?.metadata.modality === "voice";
    const after =
      s.thread.messages[s.message.index + 1]?.metadata.modality === "voice";
    if (before) return after ? "middle" : "end";
    return after ? "start" : "single";
  });

const SpokenText: TextMessagePartComponent = ({ text }) => (
  <p className="aui-spoken-message-text m-0">{text}</p>
);

const SpokenMessage: FC = () => {
  const role = useAuiState((s) => s.message.role);
  const position = useVoiceRunPosition();
  const isSpeaking = useAuiState(
    (s) =>
      s.message.role === "assistant" && s.message.status?.type === "running",
  );
  const opensExchange = position === "start" || position === "single";

  return (
    <MessagePrimitive.Root
      data-slot="aui_spoken-message-root"
      data-role={role}
      data-voice-run={position}
      className={cn(
        "aui-spoken-message bg-muted/40 mx-2 px-3 py-1.5 [contain-intrinsic-size:auto_48px] [content-visibility:auto]",
        position === "single" && "rounded-xl py-2",
        position === "start" && "rounded-t-xl pt-2",
        position === "middle" && "-mt-6",
        position === "end" && "-mt-6 rounded-b-xl pb-2",
      )}
    >
      {opensExchange && (
        <div
          data-slot="aui_spoken-exchange-header"
          className="text-muted-foreground mb-1.5 flex items-center gap-1.5 text-xs"
        >
          <PhoneIcon className="size-3" aria-hidden />
          <span>Voice conversation</span>
        </div>
      )}
      <div
        data-slot="aui_spoken-message-content"
        className="text-foreground flex items-start gap-2 text-sm leading-relaxed"
      >
        <span className="text-muted-foreground mt-1 shrink-0" aria-hidden>
          {role === "user" ? (
            <MicIcon className="size-3.5" />
          ) : (
            <AudioLinesIcon className="size-3.5" />
          )}
        </span>
        <span className="sr-only">
          {role === "user" ? "You said" : "Assistant said"}
        </span>
        <div className="min-w-0 flex-1 wrap-break-word">
          <MessagePrimitive.Parts components={{ Text: SpokenText }} />
          {isSpeaking && (
            <span
              data-slot="aui_spoken-message-indicator"
              role="status"
              className="text-muted-foreground ms-1 animate-pulse font-sans"
              aria-label="Assistant is speaking"
            >
              ●
            </span>
          )}
        </div>
        <SpokenActionBar />
      </div>
    </MessagePrimitive.Root>
  );
};

const SpokenActionBar: FC = () => {
  return (
    <ActionBarPrimitive.Root
      hideWhenRunning
      autohide="always"
      className="aui-spoken-action-bar text-muted-foreground flex shrink-0 gap-1"
    >
      <ActionBarPrimitive.Copy render={<TooltipIconButton tooltip="Copy" className="size-6" />}><AuiIf condition={(s) => s.message.isCopied}>
                      <CheckIcon className="animate-in zoom-in-50 fade-in duration-200 ease-out" />
                    </AuiIf><AuiIf condition={(s) => !s.message.isCopied}>
                      <CopyIcon className="animate-in zoom-in-75 fade-in duration-150" />
                    </AuiIf></ActionBarPrimitive.Copy>
    </ActionBarPrimitive.Root>
  );
};

const FOCUSABLE_SELECTOR =
  "a[href], button:not([disabled]), input:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1']):not([disabled])";

const nextFocusable = (start: Element) => {
  for (
    let element = start.nextElementSibling;
    element;
    element = element.nextElementSibling
  ) {
    const target = element.matches(FOCUSABLE_SELECTOR)
      ? element
      : element.querySelector(FOCUSABLE_SELECTOR);
    if (target instanceof HTMLElement) return target;
  }
  return null;
};

const ThreadLoadEarlier: FC = () => {
  const visible = useAuiState(
    (s) => s.thread.hasEarlier || s.thread.isLoadingEarlier,
  );
  const loading = useAuiState((s) => s.thread.isLoadingEarlier);
  const slotRef = useRef<HTMLDivElement>(null);
  const focusedRef = useRef<Element | null>(null);

  // The last page removes the button; a keyboard user on it continues from the
  // next control in tab order rather than from the document body.
  useLayoutEffect(() => {
    const focused = focusedRef.current;
    const slot = slotRef.current;
    if (visible || !focused || focused.isConnected || !slot) return;
    focusedRef.current = null;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    nextFocusable(slot)?.focus();
  }, [visible]);

  return (
    <div
      ref={slotRef}
      className="contents"
      onFocus={(event) => {
        focusedRef.current = event.target;
      }}
    >
      <span role="status" className="sr-only">
        {loading ? "Loading earlier messages" : ""}
      </span>
      {visible && (
        <ThreadPrimitive.LoadEarlier render={<Button variant="ghost" size="sm" data-slot="aui_thread-load-earlier" className="aui-thread-load-earlier text-muted-foreground mb-6 self-center rounded-full" />}><span
                            className={cn(loading && "shimmer motion-reduce:animate-none")}
                          >
                            {loading ? "Loading earlier messages" : "Load earlier messages"}
                          </span></ThreadPrimitive.LoadEarlier>
      )}
    </div>
  );
};

const ThreadScrollToBottom: FC = () => {
  return (
    <ThreadPrimitive.ScrollToBottom render={<TooltipIconButton tooltip="Scroll to bottom" variant="outline" className="aui-thread-scroll-to-bottom dark:border-border dark:bg-background dark:hover:bg-accent absolute -top-12 z-10 self-center rounded-full p-4 disabled:invisible" />}><ArrowDownIcon /></ThreadPrimitive.ScrollToBottom>
  );
};

const ThreadWelcome: FC = () => {
  return (
    <div className="aui-thread-welcome-root mb-6 flex flex-col px-2">
      <p className="aui-thread-welcome-message-inner fade-in slide-in-from-bottom-1 animate-in fill-mode-both text-2xl font-medium tracking-tight duration-200">
        How can I help you today?
      </p>
    </div>
  );
};

// tasma-edit: an empty list of suggestions takes no space, so the first letter in the field does not move the composer
const ThreadSuggestions: FC = () => {
  return (
    <div className="aui-thread-welcome-suggestions flex w-full flex-col empty:hidden">
      <ThreadPrimitive.Suggestions>
        {() => <ThreadSuggestionItem />}
      </ThreadPrimitive.Suggestions>
    </div>
  );
};
// tasma-edit end

const ThreadSuggestionItem: FC = () => {
  return (
    <div className="aui-thread-welcome-suggestion-display fade-in slide-in-from-bottom-2 animate-in fill-mode-both duration-200">
      <SuggestionPrimitive.Trigger send render={<button type="button" className="aui-thread-welcome-suggestion group hover:bg-foreground/[0.03] focus-visible:ring-ring/50 flex w-full items-baseline gap-2.5 rounded-md px-2 py-2 text-start text-sm transition-colors outline-none focus-visible:ring-1 motion-reduce:transition-none" />}><span
                      aria-hidden
                      className="text-muted-foreground/60 group-hover:text-foreground font-mono text-xs transition-colors motion-reduce:transition-none"
                    >
                      {">"}
                    </span><span className="min-w-0 flex-1 truncate">
                      <SuggestionPrimitive.Title className="aui-thread-welcome-suggestion-text-1 text-foreground" />{" "}
                      <SuggestionPrimitive.Description className="aui-thread-welcome-suggestion-text-2 text-muted-foreground empty:hidden" />
                    </span></SuggestionPrimitive.Trigger>
    </div>
  );
};

// tasma-edit: the slot above the composer, and a popover above the card, which the message field controls
/*
 * A host with the slot above the composer is a size container. The slot and the composer leave the bottom padding and
 * some of the log inside its height: the slot gives up its height down to its own minimum, the message field grows to
 * a quarter of that height at most, and when the two still do not fit, they scroll. The popover stands next to that
 * box, so the scroll does not cut it off.
 */
const ThreadComposer: FC<{ autoFocus: boolean }> = ({ autoFocus }) => {
  const { ComposerAbove, ComposerPopover } = useContext(ThreadComponentsContext);
  const composer = <Composer autoFocus={autoFocus} />;

  return (
    <ComposerPrimitive.TriggerPopoverRoot>
      <ComposerPopoverAnchor Popover={ComposerPopover}>
        {ComposerAbove
          ? (
              <div className="flex max-h-[calc(100cqh-clamp(3rem,25cqh,6rem))] flex-col gap-4 overflow-y-auto [&_.aui-composer-input]:max-h-[min(12rem,25cqh)]">
                <ComposerAbove />
                {composer}
              </div>
            )
          : composer}
      </ComposerPopoverAnchor>
    </ComposerPrimitive.TriggerPopoverRoot>
  );
};

/*
 * The popover joins a root of its own. The field reads the root around it, which no popover joins, so the kit puts
 * none of its own combobox attributes on the field, and the field takes those of the open popover from the context.
 * The two roots share the key handlers of the field.
 */
const ComposerPopoverAnchor: FC<PropsWithChildren<{ Popover: ComponentType<ComposerPopoverProps> | undefined }>> = ({
  Popover,
  children,
}) => {
  const card = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<{ char: string; state: ComposerPopoverState } | null>(null);
  const value = useMemo(() => ({ card, popover: open?.state ?? null }), [open]);
  // A closed trigger reports null on each change of the text, which must not close the popover of another trigger.
  const onState = useCallback((char: string, state: ComposerPopoverState | null) => {
    setOpen((last) => {
      if (state === null) {
        return last?.char === char ? null : last;
      }
      return last?.char === char && last.state.controlsId === state.controlsId && last.state.activeId === state.activeId
        ? last
        : { char, state };
    });
  }, []);

  return (
    <ComposerPopoverContext.Provider value={value}>
      {children}
      {Popover && (
        <ComposerPrimitive.TriggerPopoverRoot>
          <Popover card={card} onState={onState} />
        </ComposerPrimitive.TriggerPopoverRoot>
      )}
    </ComposerPopoverContext.Provider>
  );
};

// tasma-edit end
const Composer: FC<{ autoFocus: boolean }> = ({ autoFocus }) => {
  // tasma-edit: a message during a run goes into that run
  const isRunning = useAuiState((s) => s.thread.isRunning);
  // tasma-edit end
  // tasma-edit: the card is the anchor of the popover, and the field controls the open popover
  const { card, popover } = useContext(ComposerPopoverContext)!;
  const emptyPopover = popover?.activeId === undefined ? popover : null;
  // tasma-edit end
  // tasma-edit: the voice input of the host, and a slot under the card
  const voice = useAuiState(composerVoice);
  const hasQueue = useAuiState((s) => s.thread.capabilities.queue);
  const { ComposerBelow } = useContext(ThreadComponentsContext);
  // tasma-edit end
  // tasma-edit: a send with a file that is not ready waits for it, and a slot for the row of attachments
  const aui = useAui();
  const { ComposerAttachmentRow } = useContext(ThreadComponentsContext);
  // tasma-edit end
  return (
    // tasma-edit: a send during a recording waits for its last words, and a send with a file that is not ready waits for it
    <ComposerPrimitive.Root
      className="aui-composer-root relative flex w-full flex-col"
      onSubmit={(event) => {
        if (voice?.onSend(false) === true || holdForFiles(aui)) {
          event.preventDefault();
        }
      }}
    >
    {/* tasma-edit end */}
      {/* tasma-edit: the card is the anchor of the popover, the drop state in Tasma tokens hides the content and keeps its size, a slot for the row of attachments, and the card offers a copy for a file drag */}
      <ComposerPrimitive.AttachmentDropzone onDragEnterCapture={offerCopy} onDragOverCapture={offerCopy} render={<div ref={card} data-slot="aui_composer-shell" className="group/drop relative border-foreground/10 focus-within:border-foreground/25 data-[dragging=true]:border-text flex w-full cursor-text flex-col gap-2 rounded-(--composer-radius) border bg-(--composer-bg) p-(--composer-padding) transition-[border-color] data-[dragging=true]:border-dashed data-[dragging=true]:bg-surface-2 data-[dragging=true]:[&>:not([data-drop-text])]:opacity-0" />}>{ComposerAttachmentRow ? <ComposerAttachmentRow /> : <ComposerAttachments />}<ComposerPrimitive.Input
                      // tasma-edit end
                      // tasma-edit: the field controls the open popover, which has no aria-expanded
                      aria-autocomplete={popover === null ? undefined : "list"}
                      aria-controls={popover?.controlsId}
                      aria-haspopup={popover?.activeId === undefined ? undefined : "listbox"}
                      aria-activedescendant={popover?.activeId}
                      // tasma-edit end
                      // tasma-edit: a message during a run goes into that run, and a recording asks for speech
                      placeholder={voice?.placeholder ?? (isRunning ? "Queue another message" : "Send a message...")}
                      // tasma-edit end
                      // tasma-edit: Escape in the message field never stops a turn
                      cancelOnEscape={false}
                      // tasma-edit end
                      className="aui-composer-input caret-primary placeholder:text-muted-foreground/60 max-h-48 min-h-10 w-full resize-none bg-transparent px-2.5 py-1 text-base leading-6 outline-none"
                      rows={1}
                      autoFocus={autoFocus}
                      enterKeyHint="send"
                      aria-label="Message input"
                      // tasma-edit: Enter, Tab, Up and Down in an open popover with no row, the steer key during a recording waits for its last words and with a file that is not ready waits for it, Escape stops a recording, the drop text, and the slot under the card
                      onKeyDown={(event) => {
                        const { key, shiftKey, metaKey, ctrlKey, defaultPrevented, nativeEvent } = event;
                        if (defaultPrevented || nativeEvent.isComposing) return;
                        // The kit takes Enter, Tab, Up and Down in an open popover also when it has no row, and Up and Down with any modifier.
                        const emptyPopoverKey = emptyPopover !== null && !isCompositionKey(nativeEvent);
                        if (emptyPopoverKey && !shiftKey && key === "Enter") {
                          event.preventDefault();
                          event.currentTarget.form?.requestSubmit();
                        } else if (emptyPopoverKey && ((!shiftKey && key === "Tab") || key === "ArrowUp" || key === "ArrowDown")) {
                          flushSync(emptyPopover.release);
                        } else if (key === "Enter" && shiftKey && (metaKey || ctrlKey) && hasQueue && (voice?.onSend(true) === true || holdForFiles(aui))) {
                          event.preventDefault();
                        } else if (key === "Escape" && voice?.onEscape() === true) {
                          event.preventDefault();
                          event.stopPropagation();
                        }
                      }}
                    />
                    <ComposerAction />
                    <span data-drop-text className="pointer-events-none absolute inset-0 hidden items-center justify-center text-sm text-text group-data-[dragging=true]/drop:flex">Drop images or text files to attach them</span>
                  </ComposerPrimitive.AttachmentDropzone>
                  {ComposerBelow && <ComposerBelow />}
                  {/* tasma-edit end */}
    </ComposerPrimitive.Root>
  );
};

const ComposerAction: FC = () => {
  // tasma-edit: a slot at the start of the composer action row
  const { ComposerStart } = useContext(ThreadComponentsContext);
  // tasma-edit end
  // tasma-edit: a slot before Send or Stop, and Send that waits for the last words of a recording
  const { ComposerActionEnd } = useContext(ThreadComponentsContext);
  const voice = useAuiState(composerVoice);
  // tasma-edit end
  // tasma-edit: Send that waits for the files that are not ready
  const aui = useAui();
  const waitingText = useAuiState(composerWaitingText);
  const waitingId = useId();
  // tasma-edit end
  // The stop control only cancels the send while no run it could stop is going.
  const isSending = useAuiState(
    (s) =>
      s.composer.submission !== undefined &&
      !(s.thread.isRunning && s.thread.capabilities.cancel),
  );

  return (
    <div className="aui-composer-action-wrapper relative flex items-center justify-between">
      {/* tasma-edit: the attachment button, then the start slot, in one row at the start, so Send and Stop stay at the right end */}
      <div className="flex min-w-0 items-center"><ComposerAddAttachment />{ComposerStart && <ComposerStart />}</div>
      {/* tasma-edit end */}
      <div className="flex items-center gap-1.5">
        <AuiIf condition={(s) => s.thread.capabilities.dictation}>
          <AuiIf condition={(s) => s.composer.dictation == null}>
            <ComposerPrimitive.Dictate render={<TooltipIconButton tooltip="Voice input" side="bottom" type="button" variant="ghost" size="icon" className="aui-composer-dictate text-muted-foreground hover:text-foreground size-7 rounded-full" aria-label="Start voice input" />}><MicIcon className="aui-composer-dictate-icon size-4" /></ComposerPrimitive.Dictate>
          </AuiIf>
          <AuiIf condition={(s) => s.composer.dictation != null}>
            <ComposerPrimitive.StopDictation render={<TooltipIconButton tooltip="Stop dictation" side="bottom" type="button" variant="ghost" size="icon" className="aui-composer-stop-dictation text-destructive size-7 rounded-full" aria-label="Stop voice input" />}><SquareIcon className="aui-composer-stop-dictation-icon size-3.5 animate-pulse fill-current" /></ComposerPrimitive.StopDictation>
          </AuiIf>
        </AuiIf>
        {/* tasma-edit: a slot before Send or Stop */}
        {ComposerActionEnd && <ComposerActionEnd />}
        {/* tasma-edit end */}
        {/* tasma-edit: one button, Stop while a run goes and the field is empty, else Send, which waits for the last words of a recording and for the files that are not ready */}
        <AuiIf
          condition={(s) =>
            s.composer.canCancel &&
            s.composer.isEmpty &&
            (s.thread.voice === undefined ||
              s.composer.submission !== undefined)
          }
        >
          <ComposerPrimitive.Cancel render={<Button type="button" variant="default" size="icon" className="aui-composer-cancel size-7 rounded-full" aria-label={isSending ? "Cancel sending" : "Stop generating"} />}><SquareIcon className="aui-composer-cancel-icon size-3.5 fill-current" /></ComposerPrimitive.Cancel>
        </AuiIf>
        <AuiIf
          condition={(s) =>
            !s.composer.canCancel ||
            !s.composer.isEmpty ||
            (s.thread.voice !== undefined &&
              s.composer.submission === undefined)
          }
        >
          <ComposerPrimitive.Send
            render={<TooltipIconButton tooltip={waitingText ?? "Send message"} side="bottom" type="button" variant="default" size="icon" className="aui-composer-send size-7 rounded-full aria-disabled:opacity-50 aria-disabled:hover:bg-primary aria-disabled:active:scale-100 aria-disabled:active:not-aria-[haspopup]:translate-y-0" aria-label="Send message" />}
            aria-busy={voice?.sendBusy === true || undefined}
            aria-disabled={waitingText !== undefined || undefined}
            aria-describedby={waitingText === undefined ? undefined : waitingId}
            onClick={(event) => {
              if (voice?.onSend(false) === true || holdForFiles(aui)) {
                event.preventDefault();
              }
            }}
          >
            {voice?.sendBusy === true
              ? <CircleNotchIcon className="aui-composer-send-icon size-4 animate-spin motion-reduce:animate-none" />
              : <ArrowUpIcon className="aui-composer-send-icon size-4" />}
          </ComposerPrimitive.Send>
          {waitingText !== undefined && <span id={waitingId} hidden>{waitingText}</span>}
        </AuiIf>
        {/* tasma-edit end */}
      </div>
    </div>
  );
};

const MessageError: FC = () => {
  return (
    <MessagePrimitive.Error>
      <ErrorPrimitive.Root className="aui-message-error-root border-destructive bg-destructive/10 text-destructive dark:bg-destructive/5 mt-2 rounded-md border p-3 text-sm dark:text-red-200">
        <ErrorPrimitive.Message className="aui-message-error-message line-clamp-2" />
      </ErrorPrimitive.Root>
    </MessagePrimitive.Error>
  );
};

const AssistantMessage: FC = () => {
  const {
    ToolFallback: ToolFallbackComponent = ToolFallback,
    ToolGroup,
    ReasoningGroup,
    TaskGroup: TaskGroupComponent,
    // tasma-edit: a slot for the working mark of a running message, which gets the mark as its children
    Indicator,
    // tasma-edit end
  } = useContext(ThreadComponentsContext);
  const groupBy = TaskGroupComponent ? taskAwareGroupBy : messageGroupBy;

  const ACTION_BAR_PT = "pt-1.5";
  // Keep the action bar inside the contained root's paint box, then cancel its reserved space in flow.
  const ACTION_BAR_HEIGHT = `min-h-7.5 ${ACTION_BAR_PT}`;

  return (
    <MessagePrimitive.Root
      data-slot="aui_assistant-message-root"
      data-role="assistant"
      // tasma-edit: a message out of view keeps its real height, so a scroll position in the chat is exact
      className="fade-in slide-in-from-bottom-1 animate-in relative -mb-7.5 pb-7.5 duration-150"
      // tasma-edit end
    >
      <div
        data-slot="aui_assistant-message-content"
        className="text-foreground px-2 leading-relaxed wrap-break-word"
      >
        {/* tasma-edit: the working mark shows on its own line under the last part, whatever that part is */}
        <MessagePrimitive.GroupedParts groupBy={groupBy} indicator="always">
          {/* tasma-edit end */}
          {({ part, children }) => {
            switch (part.type) {
              case "group-chainOfThought":
                return <div data-slot="aui_chain-of-thought">{children}</div>;
              case "group-task":
                return TaskGroupComponent ? (
                  <TaskGroupComponent group={part} />
                ) : null;
              case "group-tool":
                if (ToolGroup) {
                  return <ToolGroup group={part}>{children}</ToolGroup>;
                }
                return (
                  <ToolGroupRoot variant="ghost">
                    <ToolGroupTrigger
                      count={part.indices.length}
                      active={part.status.type === "running"}
                    />
                    <ToolGroupContent>{children}</ToolGroupContent>
                  </ToolGroupRoot>
                );
              case "group-reasoning": {
                if (ReasoningGroup) {
                  return (
                    <ReasoningGroup group={part}>{children}</ReasoningGroup>
                  );
                }
                const running = part.status.type === "running";
                return (
                  <ReasoningRoot streaming={running}>
                    <ReasoningTrigger
                      active={running}
                      duration={reasoningDuration(part.timing)}
                    />
                    <ReasoningContent aria-busy={running}>
                      <ReasoningText>{children}</ReasoningText>
                    </ReasoningContent>
                  </ReasoningRoot>
                );
              }
              case "text":
                return <MarkdownText />;
              case "reasoning":
                return <Reasoning {...part} />;
              case "tool-call":
                return part.toolUI ?? <ToolFallbackComponent {...part} />;
              case "data":
                return part.dataRendererUI;
              case "file":
                return (
                  <div data-slot="aui_assistant-message-file" className="py-1">
                    <MessageFile {...part} />
                  </div>
                );
              case "image":
                return (
                  <div data-slot="aui_assistant-message-image" className="py-1">
                    <Image {...part} />
                  </div>
                );
              case "indicator":
                // tasma-edit: a slot for the working mark of a running message, which gets the mark as its children
                if (Indicator) {
                  return (
                    <Indicator>
                      <span
                        data-slot="aui_assistant-message-indicator"
                        className="animate-pulse font-sans motion-reduce:animate-none"
                        aria-hidden="true"
                      >
                        {"●"}
                      </span>
                    </Indicator>
                  );
                }
                // tasma-edit end
                return (
                  <span
                    data-slot="aui_assistant-message-indicator"
                    className="animate-pulse font-sans"
                    aria-label="Assistant is working"
                  >
                    {"●"}
                  </span>
                );
              default:
                return null;
            }
          }}
        </MessagePrimitive.GroupedParts>
        <MessageError />
      </div>

      <div
        data-slot="aui_assistant-message-footer"
        className={cn("ms-2 flex items-center", ACTION_BAR_HEIGHT)}
      >
        <BranchPicker />
        <AssistantActionBar />
      </div>
    </MessagePrimitive.Root>
  );
};

const AssistantActionBar: FC = () => {
  return (
    <ActionBarPrimitive.Root
      hideWhenRunning
      autohide="not-last"
      className="aui-assistant-action-bar-root text-muted-foreground animate-in fade-in col-start-3 row-start-2 -ms-1 flex gap-1 duration-200"
    >
      <ActionBarPrimitive.Copy render={<TooltipIconButton tooltip="Copy" />}><AuiIf condition={(s) => s.message.isCopied}>
                      <CheckIcon className="animate-in zoom-in-50 fade-in duration-200 ease-out" />
                    </AuiIf><AuiIf condition={(s) => !s.message.isCopied}>
                      <CopyIcon className="animate-in zoom-in-75 fade-in duration-150" />
                    </AuiIf></ActionBarPrimitive.Copy>
      <AuiIf condition={(s) => s.thread.capabilities.feedback}>
        <ActionBarPrimitive.FeedbackPositive render={<TooltipIconButton tooltip="Helpful" className="data-[submitted=true]:bg-accent data-[submitted=true]:text-accent-foreground" />}><ThumbsUpIcon /></ActionBarPrimitive.FeedbackPositive>
        <ActionBarPrimitive.FeedbackNegative render={<TooltipIconButton tooltip="Not helpful" className="data-[submitted=true]:bg-accent data-[submitted=true]:text-accent-foreground" />}><ThumbsDownIcon /></ActionBarPrimitive.FeedbackNegative>
      </AuiIf>
      {/* tasma-edit: no reload handler, so no Refresh button on an agent message */}
      {/* tasma-edit end */}
      <ActionBarMorePrimitive.Root>
        <ActionBarMorePrimitive.Trigger render={<TooltipIconButton tooltip="More" className="data-[state=open]:bg-accent" />}><MoreHorizontalIcon /></ActionBarMorePrimitive.Trigger>
        <ActionBarMorePrimitive.Content
          side="bottom"
          align="start"
          sideOffset={6}
          className="aui-action-bar-more-content bg-popover text-popover-foreground data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95 data-[state=open]:animate-in data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=closed]:animate-out data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2 z-50 min-w-[8rem] overflow-hidden rounded-xl border p-1.5"
        >
          <ActionBarPrimitive.ExportMarkdown render={<ActionBarMorePrimitive.Item className="aui-action-bar-more-item hover:bg-accent hover:text-accent-foreground focus:bg-accent focus:text-accent-foreground flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1.5 text-sm outline-none select-none" />}><DownloadIcon className="size-4" />Export as Markdown
                              </ActionBarPrimitive.ExportMarkdown>
        </ActionBarMorePrimitive.Content>
      </ActionBarMorePrimitive.Root>
    </ActionBarPrimitive.Root>
  );
};

const MessageFile: FileMessagePartComponent = (part) => {
  const image = part.mimeType.toLowerCase().startsWith("image/")
    ? getFileHref(part.data, part.mimeType, part.sourceType)
    : null;
  if (!image) return <File {...part} />;
  return (
    <Image
      type="image"
      image={image}
      status={part.status}
      {...(part.filename !== undefined && { filename: part.filename })}
    />
  );
};

const UserFilePart: FileMessagePartComponent = (part) => (
  <div data-slot="aui_user-message-file" className="py-1">
    <MessageFile {...part} />
  </div>
);

const UserImagePart: ImageMessagePartComponent = (part) => (
  <div data-slot="aui_user-message-image" className="py-1">
    <Image {...part} />
  </div>
);

const UserMessage: FC = () => {
  // tasma-edit: a slot for the files of a user message, in place of the attachments of the kit
  const { UserMessageFiles } = useContext(ThreadComponentsContext);
  // tasma-edit end
  return (
    <MessagePrimitive.Root
      data-slot="aui_user-message-root"
      // tasma-edit: a message out of view keeps its real height, so a scroll position in the chat is exact
      className="fade-in slide-in-from-bottom-1 animate-in grid auto-rows-auto grid-cols-[minmax(72px,1fr)_auto] content-start gap-y-2 px-2 duration-150 [&:where(>*)]:col-start-2"
      // tasma-edit end
      data-role="user"
    >
      {/* tasma-edit: a slot for the files of a user message, in place of the attachments of the kit */}
      {UserMessageFiles ? <UserMessageFiles /> : <UserMessageAttachments />}
      {/* tasma-edit end */}

      <div className="aui-user-message-content-wrapper relative col-start-2 min-w-0">
        <div className="aui-user-message-content peer bg-muted text-foreground rounded-(--composer-radius) px-4 py-2 wrap-break-word empty:hidden">
          <MessagePrimitive.Parts
            // tasma-edit: a user message shows its line breaks as `<br>`, so a copy keeps them
            components={{ Text: ChatUserText, File: UserFilePart, Image: UserImagePart }}
            // tasma-edit end
          />
        </div>
        {/* tasma-edit: no edit handler, so no Edit button on a user message */}
        {/* tasma-edit end */}
      </div>

      <BranchPicker
        data-slot="aui_user-branch-picker"
        className="col-span-full col-start-1 -me-1 justify-end"
      />
    </MessagePrimitive.Root>
  );
};

// tasma-edit: no edit handler, so no Edit button on a user message
// tasma-edit end

const EditComposer: FC = () => {
  return (
    <MessagePrimitive.Root
      data-slot="aui_edit-composer-wrapper"
      className="flex flex-col px-2 [contain-intrinsic-size:auto_200px] [content-visibility:auto]"
    >
      <ComposerPrimitive.Root className="aui-edit-composer-root border-foreground/10 focus-within:border-foreground/25 ms-auto flex w-full max-w-[85%] cursor-text flex-col rounded-(--composer-radius) border bg-(--composer-bg) transition-[border-color]">
        <ComposerPrimitive.Input
          className="aui-edit-composer-input text-foreground min-h-14 w-full resize-none bg-transparent px-4 pt-3 pb-1 text-base outline-none"
          autoFocus
        />
        <div className="aui-edit-composer-footer mx-2.5 mb-2.5 flex items-center gap-1.5 self-end">
          <ComposerPrimitive.Cancel render={<Button variant="ghost" size="sm" className="h-8 px-3" />}>Cancel
                              </ComposerPrimitive.Cancel>
          <ComposerPrimitive.Send render={<Button size="sm" className="h-8 px-3" />}>Update
                              </ComposerPrimitive.Send>
        </div>
      </ComposerPrimitive.Root>
    </MessagePrimitive.Root>
  );
};

const BranchPicker: FC<BranchPickerPrimitive.Root.Props> = ({
  className,
  ...rest
}) => {
  return (
    <BranchPickerPrimitive.Root
      hideWhenSingleBranch
      className={cn(
        "aui-branch-picker-root text-muted-foreground -ms-2 me-2 inline-flex items-center text-xs",
        className,
      )}
      {...rest}
    >
      <BranchPickerPrimitive.Previous render={<TooltipIconButton tooltip="Previous" />}><ChevronLeftIcon /></BranchPickerPrimitive.Previous>
      <span className="aui-branch-picker-state font-medium">
        <BranchPickerPrimitive.Number /> / <BranchPickerPrimitive.Count />
      </span>
      <BranchPickerPrimitive.Next render={<TooltipIconButton tooltip="Next" />}><ChevronRightIcon /></BranchPickerPrimitive.Next>
    </BranchPickerPrimitive.Root>
  );
};
