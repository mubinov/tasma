import {
  AssistantRuntimeProvider,
  useAui,
  useAuiState,
  useExternalStoreRuntime,
  type ThreadMessageLike,
} from "@assistant-ui/react";
import { Menu } from "@base-ui/react/menu";
import {
  Thread,
  type ComposerFiles,
  type ComposerPopoverProps,
  type ThreadComponents,
} from "@kit/components/assistant-ui/elements/thread.aui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import type { ChatAgent, ProjectSummary } from "@tasma/protocol";
import { useEffect, useEffectEvent, useId, useRef, useState, type ReactNode, type RefObject } from "react";
import { projectChatStartOptions, usePendingProjectChatStart } from "../api/mutations";
import { agentCommandsQuery, agentOptionsQuery } from "../api/queries";
import { useAdapterComposer, useAttachmentAdapter } from "../lib/attachment-adapter";
import { chatCommands } from "../lib/chat-fold";
import {
  AGENT_PICKER,
  chatAgentName,
  chatPicker,
  messageFiles,
  messageText,
  pendingUserMessage,
  PROJECT_PICKER,
  projectPickerLabel,
  SELECT_PROJECT,
} from "../lib/chat-messages";
import { COMPOSER_FILES } from "../lib/composer-files";
import { CHAT_HEADING_MARK, focusInView, KIT_INPUT, NEW_CHAT_MARK } from "../lib/focus-in-view";
import { pickerFocusLost, type PickerFocusLost } from "../lib/picker-line";
import { pickerShortcutKeyDown } from "../lib/picker-shortcut";
import { useChatThreadFocus } from "../lib/use-chat-thread-focus";
import { useComposerVoice, type ComposerVoice } from "../lib/use-composer-voice";
import { useFocusLost } from "../lib/use-focus-lost";
import { useMentionInput, type MentionInput } from "../lib/use-mention-input";
import { useNewChatAgent } from "../lib/use-new-chat-agent";
import { useNewChatOptionPicks, type NewChatOption, type SpokenWords } from "../lib/use-new-chat-option-picks";
import { usePendingFocus } from "../lib/use-pending-focus";
import { projectChatStartFailure } from "../lib/write-failure";
import { NEW_CHAT_DRAFT } from "../store/chat-drafts";
import { useNoticeStore } from "../store/notices";
import { useUiStore } from "../store/ui";
import { AttachmentRow } from "./attachment-row";
import { ChatOptionMenu, PickerControl, PickerLine } from "./chat-option-menu";
import { ChatDraft, ChatFiles } from "./chat-panel";
import { ChatsLink } from "./chats-link";
import { ComposerBelow } from "./composer-below";
import { CHAT_COLUMN_CLASS, MENU_ITEM_CLASS, MENU_RADIO_ITEM_CLASS } from "./control-classes";
import { MentionMenu } from "./mention-menu";
import { ProjectName } from "./project-select";
import { RadioIndicator } from "./radio-indicator";
import { SentFiles } from "./sent-files";
import { SlashCommandMenu, type SlashCommandInput } from "./slash-command-menu";
import { VoiceActions } from "./voice-input";

const NO_PROJECTS = "No projects yet. Add one on the Projects screen.";

type NewChatProps = {
  /** The project of the Dashboard filter. */
  filterProject: string | undefined;
  projects: readonly ProjectSummary[];
  /** The list shows beside this side. */
  listBeside: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** Called when "Chats" closes the view. */
  onBack: () => void;
  /** Called at Send, with the tag of the project. */
  onStart: (tag: string) => void;
};

/** What the view gives the composer slot through `extras` of the runtime. */
type NewChatExtras = {
  projects: readonly ProjectSummary[];
  /** The project of the view, or the project of the start that waits. */
  selected: string | null;
  waiting: boolean;
  openWords: string;
  onPick: (tag: string) => void;
  /** Called when the picker line leaves with the focus in a picker. */
  onLineLost: () => void;
  /** The agent of the lists, or undefined while it is not known. */
  agent: ChatAgent | undefined;
  /** The agents of the Agent picker. Empty when the picker does not show. */
  agentChoices: readonly ChatAgent[];
  onAgentPick: (agent: ChatAgent) => void;
  /** The words for the last change of the agent that the user did not make. The slot says them as it says `spoken`. */
  moved: { words: string } | null;
  options: readonly NewChatOption[];
  onOptionPick: (option: NewChatOption, value: string) => void;
  /**
   * The words of the option pickers: the picks that the last change of the
   * list dropped, or the effort after a model pick. The slot says them after
   * it renders the line, so after the focus leaves a menu that the change
   * removed.
   */
  spoken: SpokenWords | null;
  /** The `/` menu of the agent of the lists in the selected project. `available` is false while there is no list. */
  commands: SlashCommandInput & { available: boolean };
  /** The `@` menu of the tasks of the selected project. */
  mentions: MentionInput;
  voice: ComposerVoice;
  files: ComposerFiles;
};

type ProjectPickerProps = Pick<NewChatExtras, "projects" | "selected" | "waiting" | "onPick"> & {
  onFocusLost: PickerFocusLost;
};

const NO_MESSAGES: readonly ThreadMessageLike[] = [];

function hasFolder(projects: readonly ProjectSummary[], tag: string | null): boolean {
  return projects.some((project) => project.tag === tag && project.path !== undefined);
}

function preselect(
  projects: readonly ProjectSummary[],
  filterProject: string | undefined,
  last: string | null,
): string | null {
  if (filterProject !== undefined) {
    return hasFolder(projects, filterProject) ? filterProject : null;
  }
  return hasFolder(projects, last) ? last : null;
}

function openWords(selected: string | null, projects: readonly ProjectSummary[]): string {
  if (selected !== null) {
    return `New chat in ${selected}`;
  }
  return projects.length === 0 ? "New chat. No projects yet." : "New chat. Select a project.";
}

function ProjectPicker({ projects, selected, waiting, onPick, onFocusLost }: ProjectPickerProps): ReactNode {
  const project = projects.find(({ tag }) => tag === selected);

  return (
    <PickerControl
      picker={PROJECT_PICKER}
      values={projects.map(({ tag }) => tag)}
      label={projectPickerLabel(project)}
      disabled={waiting}
      value={project === undefined
        ? <span className="text-signal">{SELECT_PROJECT}</span>
        : <ProjectName name={project.name} tag={project.tag} />}
      widthClass="min-w-60"
      onFocusLost={onFocusLost}
    >
      {projects.length === 0
        ? <Menu.Item disabled className={MENU_ITEM_CLASS}>{NO_PROJECTS}</Menu.Item>
        : (
            <Menu.RadioGroup value={selected} onValueChange={onPick}>
              {projects.map(({ tag, name, path }) => (
                <Menu.RadioItem key={tag} value={tag} disabled={path === undefined} closeOnClick className={`${MENU_RADIO_ITEM_CLASS} data-[disabled]:text-dim`}>
                  <RadioIndicator />
                  {path === undefined
                    ? (
                        <span className="flex min-w-0 flex-1 items-center justify-between gap-3">
                          <span className="min-w-0 wrap-anywhere">{name ?? tag}</span>
                          <span className="shrink-0 text-xs-plus">No folder</span>
                        </span>
                      )
                    : <ProjectName name={name} tag={tag} />}
                </Menu.RadioItem>
              ))}
            </Menu.RadioGroup>
          )}
    </PickerControl>
  );
}

/** A sibling after the message field, so its effect runs after the effect with which the field takes the focus. */
function OpenWords({ words }: { words: string }): null {
  const say = useEffectEvent(() => {
    useNoticeStore.getState().announce(words);
  });

  useEffect(() => {
    say();
  }, []);

  return null;
}

/** The lines under the card, then the picker line: the project at the start, the agent settings at the end. */
function NewChatComposerBelow(): ReactNode {
  const {
    projects,
    selected,
    waiting,
    openWords: words,
    onPick,
    onLineLost,
    agent,
    agentChoices,
    onAgentPick,
    moved,
    options,
    onOptionPick,
    spoken,
  } = useAuiState((s) => s.thread.extras) as NewChatExtras;
  const pickerLost = pickerFocusLost(onLineLost);

  useEffect(() => {
    if (moved !== null) {
      useNoticeStore.getState().announce(moved.words);
    }
  }, [moved]);

  useEffect(() => {
    for (const one of spoken?.words ?? []) {
      useNoticeStore.getState().announce(one);
    }
  }, [spoken]);

  return (
    <>
      <ComposerBelow />
      <PickerLine>
        <ProjectPicker
          projects={projects}
          selected={selected}
          waiting={waiting}
          onPick={onPick}
          onFocusLost={pickerLost}
        />
        <OpenWords words={words} />
        <div className="ms-auto flex max-w-full min-w-0 flex-wrap items-center justify-end gap-x-0.5 gap-y-1">
          {agent !== undefined && agentChoices.length > 0 && (
            <ChatOptionMenu
              picker={AGENT_PICKER}
              option={{
                id: "agent",
                name: AGENT_PICKER.name,
                current: agent,
                values: agentChoices.map((choice) => ({ value: choice, name: chatAgentName(choice) })),
              }}
              hidden={[]}
              waiting={waiting}
              onPick={(value) => {
                onAgentPick(value as ChatAgent);
              }}
              onFocusLost={pickerLost}
            />
          )}
          {options.map((option) => (
            <ChatOptionMenu
              key={option.listed.category}
              picker={chatPicker(option.listed.category)}
              option={option.shown}
              hidden={option.hidden}
              waiting={waiting}
              pickShown={option.pickShown}
              onPick={(value) => {
                onOptionPick(option, value);
              }}
              onFocusLost={pickerLost}
            />
          ))}
        </div>
      </PickerLine>
    </>
  );
}

/**
 * The `/` menu and the `@` menu of the composer, in the page in each state of the view, so that their live regions and
 * their Escape state stay. The `/` trigger turns on one frame after the mount at the earliest: WebKit can merge a live
 * region and its first words that enter the page in one task, and then says nothing. The `@` menu opens only after an
 * edit, which comes later.
 */
function NewChatComposerPopover(props: ComposerPopoverProps): ReactNode {
  const { commands, mentions } = useAuiState((s) => s.thread.extras) as NewChatExtras;
  const [frameAfterMount, setFrameAfterMount] = useState(false);

  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      setFrameAfterMount(true);
    });
    return () => {
      cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <>
      <SlashCommandMenu {...props} {...commands} available={frameAfterMount && commands.available} />
      <MentionMenu {...props} {...mentions} />
    </>
  );
}

function NoWelcome(): null {
  return null;
}

const NEW_CHAT_COMPONENTS: ThreadComponents = {
  Welcome: NoWelcome,
  ComposerActionEnd: VoiceActions,
  ComposerBelow: NewChatComposerBelow,
  ComposerPopover: NewChatComposerPopover,
  ComposerAttachmentRow: AttachmentRow,
  UserMessageFiles: SentFiles,
};

type NewChatThreadProps = {
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** What Enter says with text in the field and no project, or `null` with a project. */
  noProjectWords: string | null;
};

function NewChatThread({ headingRef, noProjectWords }: NewChatThreadProps): ReactNode {
  const aui = useAui();
  const ref = useRef<HTMLDivElement>(null);
  const focusHeading = (): void => {
    focusInView(headingRef.current);
  };
  const focusEvents = useChatThreadFocus(ref, focusHeading);

  useFocusLost(ref, focusHeading);

  return (
    <div
      ref={ref}
      {...focusEvents}
      onKeyDownCapture={({ key, shiftKey, nativeEvent, target }) => {
        if (
          key === "Enter"
          && !shiftKey
          && !nativeEvent.isComposing
          && noProjectWords !== null
          && !aui.composer.getState().isEmpty
          && (target as Element).matches(KIT_INPUT)
        ) {
          useNoticeStore.getState().announce(noProjectWords);
        }
      }}
      onKeyDown={pickerShortcutKeyDown}
      className="min-h-0 flex-1"
    >
      <Thread components={NEW_CHAT_COMPONENTS} />
    </div>
  );
}

/**
 * The start of a chat of a project, in the place of an open chat. The first
 * message shows as a later message does while the start waits, and the composer
 * is the composer of the kit, with the picker line under the card.
 */
export function NewChat({ filterProject, projects, listBeside, headingRef, onBack, onStart }: NewChatProps): ReactNode {
  const router = useRouter();
  const { client, queryClient } = router.options.context;
  const { mutateAsync: start } = useMutation(projectChatStartOptions(queryClient, client, router), queryClient);
  const pending = usePendingProjectChatStart();
  const [picked, setPicked] = useState(() => preselect(projects, filterProject, useUiStore.getState().lastChatProject));
  // A project that leaves the list, or loses its folder, while the view is open is not selected.
  const selected = pending?.start.tag ?? (hasFolder(projects, picked) ? picked : null);
  const waiting = pending !== undefined;
  const { agent, sent: sentAgent, choices, moved, pick: pickAgent } = useNewChatAgent({
    waiting: pending === undefined ? null : pending.start.agent,
  });
  // "claude" only fills the key: no read runs without an agent, but the cache can still give the Claude list.
  const { data: agentOptions } = useQuery(
    { ...agentOptionsQuery(client, agent ?? "claude"), enabled: agent !== undefined },
    queryClient,
  );
  const { options, spoken, changed, pick } = useNewChatOptionPicks({
    agent,
    configOptions: agent === undefined ? undefined : agentOptions?.data.options,
    efforts: agent === undefined ? undefined : agentOptions?.data.efforts,
    sent: pending === undefined ? null : (pending.start.options ?? {}),
  });
  const listsKnown = selected !== null && agent !== undefined;
  // An empty tag and "claude" only fill the key: no read runs without a project and an agent.
  const commandsAgent = agent ?? "claude";
  const { data: agentCommands } = useQuery(
    { ...agentCommandsQuery(client, selected ?? "", commandsAgent), enabled: listsKnown },
    queryClient,
  );
  const commandList = listsKnown ? agentCommands?.data.commands : undefined;
  const mentions = useMentionInput(selected);
  const headingId = useId();
  const pendingFocus = usePendingFocus();
  const voice = useComposerVoice(NEW_CHAT_DRAFT);
  const attachments = useAttachmentAdapter(NEW_CHAT_DRAFT);

  function focusHeading(): void {
    pendingFocus(() => {
      focusInView(headingRef.current);
    });
  }

  const extras: NewChatExtras = {
    projects,
    selected,
    waiting,
    openWords: openWords(selected, projects),
    onPick: setPicked,
    // It runs in a microtask after the commit, and no render follows to run a pending move.
    onLineLost: () => {
      focusInView(headingRef.current);
    },
    agent,
    agentChoices: choices,
    onAgentPick: pickAgent,
    moved,
    options,
    onOptionPick: pick,
    spoken,
    commands: {
      agent: commandsAgent,
      commands: chatCommands(commandList ?? []),
      running: waiting,
      available: commandList !== undefined,
      noCommands: `No commands yet. ${chatAgentName(commandsAgent)} sends its commands after the first chat in this project.`,
    },
    mentions,
    voice,
    files: COMPOSER_FILES,
  };
  const runtime = useExternalStoreRuntime({
    messages: pending === undefined
      ? NO_MESSAGES
      : [pendingUserMessage("new-chat-first", pending.start.text, pending.start.files)],
    convertMessage: (message: ThreadMessageLike) => message,
    isRunning: waiting,
    isSendDisabled: selected === null || waiting,
    // The factory puts the text and the files back, so the failure is not a `MessageNotSentError`, which the kit
    // would put back too.
    onNew: async (message) => {
      const tag = selected!;

      onStart(tag);
      await start({
        start: {
          tag,
          text: messageText(message),
          files: messageFiles(message),
          ...(sentAgent === undefined ? {} : { agent: sentAgent }),
          ...(changed === undefined ? {} : { options: changed }),
        },
        failure: projectChatStartFailure(tag),
      });
    },
    adapters: { attachments },
    extras,
  });
  useAdapterComposer(attachments, runtime);
  const noProjectWords = selected !== null
    ? null
    : (projects.length === 0 ? NO_PROJECTS : "Select a project to send the message.");

  return (
    <section
      aria-labelledby={headingId}
      {...NEW_CHAT_MARK}
      className="flex h-full min-w-0 flex-1 flex-col bg-bg"
    >
      <div className="border-b border-line">
        <div className={`${CHAT_COLUMN_CLASS} flex items-start gap-3 px-6 py-3`}>
          <div className="min-w-0 flex-1">
            {!listBeside && <ChatsLink onBack={onBack} onFocusLost={focusHeading} />}
            <h2 ref={headingRef} id={headingId} tabIndex={-1} {...CHAT_HEADING_MARK} className="font-chrome text-base font-semibold">
              New chat
            </h2>
            {agent !== undefined && (
              <p className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                <span className="text-subtle">{chatAgentName(agent)}</span>
              </p>
            )}
          </div>
        </div>
      </div>
      <AssistantRuntimeProvider runtime={runtime}>
        <ChatDraft place={NEW_CHAT_DRAFT} />
        <ChatFiles place={NEW_CHAT_DRAFT} adapter={attachments} />
        <NewChatThread headingRef={headingRef} noProjectWords={noProjectWords} />
      </AssistantRuntimeProvider>
    </section>
  );
}
