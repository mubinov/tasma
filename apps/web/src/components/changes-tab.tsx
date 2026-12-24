import { Button } from "@base-ui/react/button";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import type { Client } from "@tasma/protocol";
import { useEffect, useEffectEvent, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { useChatLog } from "../api/chat-log";
import { chatQuery, type ChatPlace } from "../api/queries";
import {
  changeCountWords,
  changeTotals,
  chatFileChanges,
  fileCountWords,
  keptFileChanges,
  lastReply,
  type ChatFileChange,
} from "../lib/chat-changes";
import type { ChatMessage } from "../lib/chat-fold";
import { isChatMissing } from "../lib/chat-messages";
import { tabPanelOf } from "../lib/focus-in-view";
import { fileName } from "../lib/path-in";
import { targetKey } from "../lib/side-panel-targets";
import { useRemovedFocus } from "../lib/use-removed-focus";
import { useNoticeStore } from "../store/notices";
import { panelView, useSidePanelStore, type ChangesFilter, type TabView } from "../store/side-panel";
import { ChangeCounts } from "./change-counts";
import { ChangedFiles, type ChangesTarget } from "./changed-files";
import { BUTTON_CLASS } from "./control-classes";
import type { PanelContentProps } from "./side-panel-kinds";

const FILTER_NAMES: Record<ChangesFilter, string> = { chat: "Whole chat", reply: "Last reply" };

const FILTERS: readonly ChangesFilter[] = ["chat", "reply"];

const NO_EDITS: Record<ChangesFilter, string> = {
  chat: "No edits in this chat. File changes that a command makes do not show here.",
  reply: "No edits in the last reply.",
};

const NO_MESSAGES: readonly ChatMessage[] = [];

const MODIFIER_KEYS: ReadonlySet<string> = new Set(["Alt", "CapsLock", "Control", "Fn", "Meta", "Shift"]);

type LogState = { folder: string; messages: readonly ChatMessage[]; ready: boolean; failures: number };

type StateInput = { missing: boolean; failed: boolean; log: LogState | null; filter: ChangesFilter; empty: boolean };

function stateWords({ missing, failed, log, filter, empty }: StateInput): string {
  if (missing) {
    return "This chat does not exist.";
  }
  if (failed) {
    return "The changes cannot be read.";
  }
  if (log !== null && log.failures >= 2) {
    return "The changes cannot be read now. Tasma tries again.";
  }
  if (log?.ready !== true) {
    return "Loading the changes";
  }
  return empty ? NO_EDITS[filter] : "";
}

/** The files that the messages changed. A file that did not change keeps its identity. */
function useFileChanges(messages: readonly ChatMessage[]): readonly ChatFileChange[] {
  const [last, setLast] = useState<readonly ChatFileChange[]>([]);
  const files = keptFileChanges(last, chatFileChanges(messages));

  if (files !== last) {
    setLast(files);
  }
  return files;
}

/** The edits of the agent in a chat, by file. It follows the chat while it is on the page. */
export function ChangesTab({ main, target }: PanelContentProps<ChangesTarget>): ReactNode {
  const { client } = useRouter().options.context;
  const { chat } = target;
  const key = targetKey(target);
  const rootRef = useRef<HTMLDivElement>(null);
  const read = useQuery(chatQuery(client, chat.tag, chat.task, chat.chat));
  // The log of the current round, null until it runs. A reset of the log starts a new round.
  const [log, setLog] = useState<LogState | null>(null);
  const [round, setRound] = useState(0);
  const [picked, setPicked] = useState<ChangesFilter>(() => panelView(main, key)?.changes ?? "chat");
  const [shownTarget, setShownTarget] = useState(() => panelView(main, key)?.shownTarget);

  const missing = isChatMissing(read.error);
  // After the log starts, a failed read of the record shows only when it says that the chat does not exist.
  const failed = read.error !== null && (log === null || missing);
  const ready = log?.ready === true && !missing;
  const messages = ready ? log.messages : NO_MESSAGES;
  const chatFiles = useFileChanges(messages);
  const replyFiles = useFileChanges(lastReply(messages));

  const wanted = target !== shownTarget ? target.path : undefined;
  const inChat = chatFiles.some(({ path }) => path === wanted);
  // The filter changes in the commit of the jump.
  const widens = inChat && picked === "reply" && !replyFiles.some(({ path }) => path === wanted);
  const filter = widens ? "chat" : picked;
  const files = filter === "chat" ? chatFiles : replyFiles;
  const wantedFile = files.find(({ path }) => path === wanted);
  const empty = files.length === 0;
  const userMessage = messages.findLast(({ role }) => role === "user")?.id ?? "";
  const words = stateWords({ missing, failed, log, filter, empty });

  useRemovedFocus(rootRef);

  function save(change: TabView): void {
    useSidePanelStore.getState().saveView(main, key, change);
  }

  function finishTarget(): void {
    setShownTarget(target);
    save({ shownTarget: target });
  }

  function noteJump({ path, ...counts }: ChatFileChange): void {
    const prefix = widens ? `${FILTER_NAMES[filter]}. ` : "";
    useNoticeStore.getState().announce(`${prefix}${fileName(path)}: ${changeCountWords(counts)}`);
    setPicked(filter);
    save({ changes: filter });
    finishTarget();
  }

  function pickFilter(next: ChangesFilter): void {
    const nextFiles = next === "chat" ? chatFiles : replyFiles;
    setPicked(next);
    save({ changes: next });
    if (nextFiles.length > 0) {
      const totals = changeCountWords(changeTotals(nextFiles));
      useNoticeStore.getState().announce(`${FILTER_NAMES[next]}: ${fileCountWords(nextFiles.length)}, ${totals}`);
    }
  }

  const saveTop = useEffectEvent(() => {
    save({ scrollTop: 0 });
  });

  // The next list that is not empty starts at its top.
  useLayoutEffect(() => {
    if (ready && empty) {
      saveTop();
    }
  }, [ready, empty]);

  const waits = wanted !== undefined;
  const endWait = useEffectEvent(finishTarget);

  useEffect(() => {
    if (!waits) {
      return;
    }
    // The tab panel also takes the focus, so the keys can go to it.
    const tabPanel = tabPanelOf(rootRef.current!);
    const onInput = (): void => {
      endWait();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (!event.repeat && !MODIFIER_KEYS.has(event.key)) {
        endWait();
      }
    };
    tabPanel.addEventListener("wheel", onInput, { capture: true, passive: true });
    tabPanel.addEventListener("pointerdown", onInput, true);
    tabPanel.addEventListener("keydown", onKeyDown, true);

    return () => {
      tabPanel.removeEventListener("wheel", onInput, true);
      tabPanel.removeEventListener("pointerdown", onInput, true);
      tabPanel.removeEventListener("keydown", onKeyDown, true);
    };
  }, [waits]);

  return (
    <div ref={rootRef} className="flex h-full flex-col">
      <ChangesRound
        key={round}
        client={client}
        chat={chat}
        onLog={setLog}
        onReset={() => {
          setLog(null);
          setRound(round + 1);
        }}
      />
      {ready && <ChangesBar filter={filter} files={files} onPick={pickFilter} />}
      <p role="status" className="px-3.5 py-3 text-sm text-subtle empty:p-0">{words}</p>
      {failed && !missing && (
        <div className="px-3.5">
          <Button
            type="button"
            onClick={() => {
              void read.refetch();
            }}
            className={BUTTON_CLASS}
          >
            Try again
          </Button>
        </div>
      )}
      {ready && (
        <ChangedFiles
          main={main}
          target={target}
          folder={log.folder}
          files={files}
          label={`Changes, ${FILTER_NAMES[filter].toLowerCase()}`}
          topKey={filter === "chat" ? filter : `${filter} ${userMessage}`}
          jump={wantedFile?.path ?? null}
          onJump={() => {
            noteJump(wantedFile!);
          }}
        />
      )}
    </div>
  );
}

type ChangesBarProps = {
  filter: ChangesFilter;
  files: readonly ChatFileChange[];
  onPick: (filter: ChangesFilter) => void;
};

function ChangesBar({ filter, files, onPick }: ChangesBarProps): ReactNode {
  const labelId = useId();

  return (
    <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-line px-3.5 py-1.5 text-sm">
      <span id={labelId} className="text-xs-plus text-dim">Show</span>
      <RadioGroup
        aria-labelledby={labelId}
        value={filter}
        onValueChange={onPick}
        className="relative inline-flex rounded-control border border-graphic"
      >
        {FILTERS.map((value) => (
          <Radio.Root
            key={value}
            value={value}
            // The group moves its tab stop only with the focus, and a jump changes the filter with no focus.
            tabIndex={value === filter ? 0 : -1}
            className="relative inline-flex min-h-6.5 cursor-pointer items-center border-graphic px-2.5 text-text not-first-of-type:border-l first-of-type:rounded-l-[inherit] last-of-type:rounded-r-[inherit] hover:bg-surface-2 focus-visible:z-1 data-checked:bg-text data-checked:text-bg"
          >
            {FILTER_NAMES[value]}
          </Radio.Root>
        ))}
      </RadioGroup>
      {files.length > 0 && (
        <span className="ml-auto inline-flex items-center gap-2">
          {fileCountWords(files.length)}
          {" "}
          <ChangeCounts {...changeTotals(files)} />
        </span>
      )}
    </div>
  );
}

type RoundProps = { client: Client; chat: ChatPlace; onLog: (log: LogState) => void; onReset: () => void };

/**
 * One round of the log, which a reset ends. The log starts with a record that
 * was read after the round began: an earlier one can hold an old `seq`.
 */
function ChangesRound({ client, chat, onLog, onReset }: RoundProps): ReactNode {
  const read = useQuery({ ...chatQuery(client, chat.tag, chat.task, chat.chat), refetchOnMount: "always" });
  const [started, setStarted] = useState(false);

  // A failed read also counts as fetched.
  if (!started && read.isFetchedAfterMount && read.isSuccess) {
    setStarted(true);
  }

  return started && (
    <ChangesLog
      client={client}
      chat={chat}
      since={read.data!.data.seq}
      folder={read.data!.data.folder}
      onLog={onLog}
      onReset={onReset}
    />
  );
}

type LogProps = RoundProps & { since: number; folder: string };

/** Reads the log, and gives it to the tab. */
function ChangesLog({ client, chat, since, folder, onLog, onReset }: LogProps): null {
  const { view: { messages }, ready, failures, resets } = useChatLog(client, chat.tag, chat.task, chat.chat, since);
  const report = useEffectEvent(onLog);
  const endRound = useEffectEvent(onReset);

  useLayoutEffect(() => {
    if (resets === 0) {
      report({ folder, messages, ready, failures });
    }
  }, [folder, messages, ready, failures, resets]);

  useEffect(() => {
    if (resets > 0) {
      endRound();
    }
  }, [resets]);

  return null;
}
