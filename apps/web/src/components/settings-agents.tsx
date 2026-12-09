import { Button } from "@base-ui/react/button";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { isAgentReady, type AgentSetup, type ChatAgent, type SetupCheck, type SetupStatus } from "@tasma/protocol";
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { defaultAgentOptions, usePendingDefaultAgent } from "../api/mutations";
import { daemonKeys, userConfigQuery } from "../api/queries";
import { agentTexts } from "../lib/agent-texts";
import { CheckIcon, CircleNotchIcon, QuestionIcon, XIcon, type IconComponent } from "../lib/icons";
import { fullReadsFailing, hasFullAnswer, hasFullFailure, newestSetup, STILL_CANNOT_CHECK_WORDS } from "../lib/setup-steps";
import { focusDropped, useFocusLost } from "../lib/use-focus-lost";
import { useFullSetupRead } from "../lib/use-full-setup-read";
import { useQueryCache } from "../lib/use-query-cache";
import { CONFIG_UNCHECKED_WORDS, DEFAULT_AGENT_UNCHECKED_WORDS, defaultAgentFailure } from "../lib/write-failure";
import { useNoticeStore } from "../store/notices";
import { useUiStore } from "../store/ui";
import { AgentSetupDialog } from "./agent-setup-dialog";
import { AppSelect } from "./app-select";
import { BUTTON_CLASS } from "./control-classes";
import { ConfigSettings } from "./settings-config";
import { CheckAgain, type CheckAgainProps } from "./setup-step";

const CHECKING_WORDS = "Check in progress. This can take up to 15 seconds.";

const CANNOT_CHECK_WORDS = "Tasma cannot check the agents now.";

const COMPLETE_WORDS = "The check is complete.";

const NO_DEFAULT_WORDS = "Tasma cannot read the default agent from your configuration file. "
  + "Run tasma config view in a terminal to see the error.";

type CheckId = "installed" | "loggedIn" | "skill";

type ShownCheck = Exclude<SetupCheck, "not-run">;

const CHECK_IDS: readonly CheckId[] = ["installed", "loggedIn", "skill"];

const CHECK_TEXTS: Record<CheckId, Record<ShownCheck, string>> = {
  installed: { pass: "Installed", fail: "Not installed", unknown: "Tasma cannot check if it is installed" },
  loggedIn: { pass: "Logged in", fail: "Not logged in", unknown: "Tasma cannot check the login" },
  skill: { pass: "Tasma skill installed", fail: "Tasma skill not found", unknown: "Tasma cannot check the skill" },
};

const CHECK_MARKS: Record<ShownCheck, { Icon: IconComponent; color: string }> = {
  pass: { Icon: CheckIcon, color: "" },
  fail: { Icon: XIcon, color: "text-signal" },
  unknown: { Icon: QuestionIcon, color: "text-subtle" },
};

const NOT_READY_WORDS: Record<"installed" | "loggedIn", Record<"fail" | "unknown", string>> = {
  installed: { fail: "it is not installed", unknown: "Tasma cannot check if it is installed" },
  loggedIn: { fail: "it is not logged in", unknown: "Tasma cannot check the login" },
};

/** The agent whose dialog is open, and the control that opened it. */
type OpenDialog = { agent: ChatAgent; opener: HTMLElement };

type CheckLine = { id: CheckId; check: ShownCheck };

/** The checks up to and including the first that does not pass. A check that did not run has no line. */
function checkLines(entry: AgentSetup): CheckLine[] {
  const lines: CheckLine[] = [];

  for (const id of CHECK_IDS) {
    const check = entry[id];

    if (check === "not-run") {
      break;
    }
    lines.push({ id, check });
    if (check !== "pass") {
      break;
    }
  }

  return lines;
}

/** `alone`: the select has no other agent. */
function notReadyWarning(entry: AgentSetup, alone: boolean): string {
  const id = entry.installed === "pass" ? "loggedIn" : "installed";
  const failed = entry[id] === "fail";
  const reason = NOT_READY_WORDS[id][failed ? "fail" : "unknown"];
  // The stored agent can work when a check cannot decide.
  const result = `Step chats with no agent of their own ${failed ? "fail" : "can fail"}`;
  const way = alone ? "set it up." : "set it up or select another agent.";

  return `${agentTexts(entry.agent).name} is the default agent, but ${reason}. ${result} until you ${way}`;
}

/** The dialogs say what the reads change while they are open. */
function sayHere(words: string): void {
  if (useUiStore.getState().modalDialogs === 0) {
    useNoticeStore.getState().announce(words);
  }
}

type FocusLostProps = { onFocusLost: () => void };

/** A wrapper of its own, so the hook mounts and unmounts with the block. */
function CheckAgainBlock({ checking, onCheckAgain, onFocusLost }: CheckAgainProps & FocusLostProps): ReactNode {
  const ref = useRef<HTMLDivElement>(null);

  useFocusLost(ref, onFocusLost);

  return (
    <div ref={ref} className="mt-6">
      <CheckAgain checking={checking} onCheckAgain={onCheckAgain} />
    </div>
  );
}

type SetUpButtonProps = FocusLostProps & {
  name: string;
  describedBy: string;
  onPress: (opener: HTMLElement) => void;
};

function SetUpButton({ name, describedBy, onPress, onFocusLost }: SetUpButtonProps): ReactNode {
  const ref = useRef<HTMLButtonElement>(null);

  useFocusLost(ref, onFocusLost);

  return (
    <Button
      ref={ref}
      type="button"
      aria-describedby={describedBy}
      onClick={(event) => {
        onPress(event.currentTarget);
      }}
      className={`${BUTTON_CLASS} mt-3 self-start`}
    >
      {`Set up ${name}`}
    </Button>
  );
}

type AgentCardProps = FocusLostProps & {
  entry: AgentSetup;
  onSetUp: (agent: ChatAgent, opener: HTMLElement) => void;
};

function AgentCard({ entry, onSetUp, onFocusLost }: AgentCardProps): ReactNode {
  const lastLineId = useId();
  const skillCheckStopped = useUiStore((state) => state.skillCheckStopped);
  const { name } = agentTexts(entry.agent);
  const ready = isAgentReady(entry);
  // The status keeps the skill check of the last read until a read that skips the skill answers.
  const shownEntry: AgentSetup = skillCheckStopped ? { ...entry, skill: "not-run" } : entry;
  const lines = checkLines(shownEntry);
  const needsSetUp = !ready || shownEntry.skill === "fail" || shownEntry.skill === "unknown";

  return (
    <li className="flex flex-col rounded-card border border-line bg-surface px-4 py-3">
      <div className="flex items-center justify-between gap-4">
        <span className="font-chrome text-base font-medium">{name}</span>
        {ready ? <span className="text-sm text-subtle">Ready</span> : <span className="text-sm text-signal">Not ready</span>}
      </div>
      {/* WebKit removes the list role from a list with no list style. */}
      <ul role="list" className="mt-2 flex flex-col gap-1.5">
        {lines.map(({ id, check }, index) => {
          const { Icon, color } = CHECK_MARKS[check];

          return (
            <li key={id} className="flex items-center gap-2">
              <Icon size={16} aria-hidden="true" className={`shrink-0 ${color}`} />
              <span id={index === lines.length - 1 ? lastLineId : undefined} className="text-sm">
                {CHECK_TEXTS[id][check]}
              </span>
            </li>
          );
        })}
      </ul>
      {needsSetUp && (
        <SetUpButton
          name={name}
          describedBy={lastLineId}
          onPress={(opener) => {
            onSetUp(entry.agent, opener);
          }}
          onFocusLost={onFocusLost}
        />
      )}
    </li>
  );
}

type DefaultAgentSelectProps = {
  status: SetupStatus;
  /** The agent of the write that runs. */
  pending: ChatAgent | undefined;
  onChange: (agent: ChatAgent) => void;
};

function DefaultAgentSelect({ status, pending, onChange }: DefaultAgentSelectProps): ReactNode {
  const lineId = useId();
  const { agents, defaultAgent } = status;
  // A read that lands during the write can find the agent of the write not ready.
  const items = agents
    .filter((entry) => isAgentReady(entry) || entry.agent === defaultAgent || entry.agent === pending)
    .map(({ agent }) => ({ id: agent, name: agentTexts(agent).name }));
  const entry = agents.find(({ agent }) => agent === defaultAgent);
  let line: string | undefined;

  if (defaultAgent === undefined) {
    line = NO_DEFAULT_WORDS;
  } else if (entry !== undefined && !isAgentReady(entry)) {
    line = notReadyWarning(entry, items.length === 1);
  }

  return (
    <div className="mt-6 w-full max-w-2xl">
      <AppSelect
        label="Default agent"
        hint={pending === undefined ? "New chats and step chats with no agent of their own use this agent." : "Saving the default agent."}
        apps={items}
        state={defaultAgent === undefined ? "failed" : "ready"}
        failureId={line === undefined ? undefined : lineId}
        value={pending ?? defaultAgent ?? ""}
        onChange={(id) => {
          onChange(id as ChatAgent);
        }}
        disabled={items.length === 1 || pending !== undefined}
      />
      {line !== undefined && <p id={lineId} className="mt-2 text-sm text-signal">{line}</p>}
    </div>
  );
}

type SettingsAgentsProps = {
  /** The Agents tab, which takes focus when the focused control of the panel leaves. */
  tabRef: RefObject<HTMLButtonElement | null>;
};

/** The Agents tab of Settings. It reads the setup status while it is open. */
export function SettingsAgents({ tabRef }: SettingsAgentsProps): ReactNode {
  const { queryClient, client } = useRouter().options.context;
  const status = useQueryCache(queryClient, newestSetup);
  const fullAnswered = useQueryCache(queryClient, hasFullAnswer);
  const fullFailed = useQueryCache(queryClient, hasFullFailure);
  const readFailing = useQueryCache(queryClient, fullReadsFailing);
  const readNow = useFullSetupRead(client, false);
  const config = useQuery(userConfigQuery(client));
  // A fetch of a query with no data resets its status and its error, and not the count.
  const configAnswered = config.data !== undefined || config.errorUpdateCount > 0;
  const write = useMutation(defaultAgentOptions(queryClient, client));
  const pending = usePendingDefaultAgent();
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const [checking, setChecking] = useState(false);
  const focusLostRef = useRef(false);
  const mountedRef = useRef(false);
  // From the words about a failed read until a read answers.
  const failureSaidRef = useRef(false);

  useEffect(() => {
    mountedRef.current = true;

    return () => {
      mountedRef.current = false;
    };
  }, []);

  // The callback of a write runs before the cache tells the tab of the read that the write started, so a failed read
  // after a write is said once, in the words of the write.
  useEffect(() => {
    if (!readFailing) {
      failureSaidRef.current = false;
    } else if (!failureSaidRef.current) {
      failureSaidRef.current = true;
      sayHere(CANNOT_CHECK_WORDS);
    }
  }, [readFailing]);

  // After the commit that removed the control: the hook calls back while it is still on the page.
  useLayoutEffect(() => {
    if (!focusLostRef.current) {
      return;
    }
    focusLostRef.current = false;
    if (focusDropped()) {
      tabRef.current!.focus();
    }
  });

  function focusLost(): void {
    focusLostRef.current = true;
  }

  async function checkAgain(): Promise<void> {
    if (checking) {
      return;
    }

    setChecking(true);
    const { isError } = await readNow();
    setChecking(false);
    if (mountedRef.current) {
      sayHere(isError ? STILL_CANNOT_CHECK_WORDS : COMPLETE_WORDS);
    }
  }

  function selectAgent(agent: ChatAgent): void {
    write.mutate({ agent, failure: defaultAgentFailure(agent) }, {
      onSuccess: () => {
        if (fullReadsFailing(queryClient)) {
          failureSaidRef.current = true;
          sayHere(DEFAULT_AGENT_UNCHECKED_WORDS);
        }
      },
    });
  }

  function configSaved(): void {
    // The tab reads the configuration, so the query is in the cache.
    const { errorUpdatedAt, dataUpdatedAt } = queryClient.getQueryState(daemonKeys.config())!;

    if (errorUpdatedAt > dataUpdatedAt) {
      sayHere(CONFIG_UNCHECKED_WORDS);
    }
  }

  const checkAgainBlock = (
    <CheckAgainBlock checking={checking} onCheckAgain={() => void checkAgain()} onFocusLost={focusLost} />
  );

  if (!fullAnswered && fullFailed) {
    return checkAgainBlock;
  }
  if (!fullAnswered || !configAnswered) {
    return (
      <p className="mt-6 flex items-center gap-2 text-sm text-subtle">
        <CircleNotchIcon size={16} aria-hidden="true" className="shrink-0 animate-spin motion-reduce:animate-none" />
        {CHECKING_WORDS}
      </p>
    );
  }

  // A full answer is in the cache, so a status is.
  const shown = status!;

  return (
    <>
      {readFailing && checkAgainBlock}
      <p className="mt-6 max-w-2xl text-sm text-subtle">Tasma runs workflow steps and chats with these coding agents.</p>
      {/* WebKit removes the list role from a list with no list style. */}
      <ul role="list" className="mt-2 grid w-full max-w-2xl grid-cols-1 gap-3 md:grid-cols-2">
        {shown.agents.map((entry) => (
          <AgentCard
            key={entry.agent}
            entry={entry}
            onSetUp={(agent, opener) => {
              setDialog({ agent, opener });
            }}
            onFocusLost={focusLost}
          />
        ))}
      </ul>
      <DefaultAgentSelect status={shown} pending={pending} onChange={selectAgent} />
      <div className="mt-6 w-full max-w-2xl">
        <ConfigSettings onSaved={configSaved} />
      </div>
      {dialog !== null && (
        <AgentSetupDialog
          agent={dialog.agent}
          opener={dialog.opener}
          focusFallback={() => {
            // Null while Settings unmounts, which unmounts the dialog with it.
            tabRef.current?.focus();
          }}
          onClose={() => {
            setDialog(null);
          }}
        />
      )}
    </>
  );
}
