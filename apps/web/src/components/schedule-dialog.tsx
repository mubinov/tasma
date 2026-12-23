import { Dialog } from "@base-ui/react/dialog";
import { Field } from "@base-ui/react/field";
import { useMutation, type QueryClient } from "@tanstack/react-query";
import type { Client, ProjectSummary, Schedule, ScheduleChange, ScheduleDay } from "@tasma/protocol";
import { Fragment, useId, useRef, useState, type ReactNode } from "react";
import { failureKind, scheduleCreateOptions, scheduleEditOptions, type WriteError } from "../api/mutations";
import type { FinalFocus } from "../lib/final-focus";
import { WarningIcon } from "../lib/icons";
import { projectWords } from "../lib/project-words";
import { agentErrorText, agentFields, type AgentValues } from "../lib/schedule-agent";
import {
  changeTime,
  draftErrors,
  draftOfSchedule,
  hasErrors,
  isChanged,
  leaveTime,
  newDraft,
  NO_ERRORS,
  normalDraft,
  scheduleChange,
  scheduleInput,
  type DraftErrors,
  type ScheduleDraft,
  type ScheduleField,
  type TimeError,
} from "../lib/schedule-draft";
import { useAfterPress } from "../lib/use-after-press";
import { useFocusEmptiedWhileOpening } from "../lib/use-focus-emptied-while-opening";
import { usePendingFocus } from "../lib/use-pending-focus";
import { useScheduleAgentReads } from "../lib/use-schedule-agent-reads";
import { useSelectedProject } from "../lib/use-selected-project";
import { scheduleCreateFailure, scheduleEditFailure, type ScheduleSaveFailure } from "../lib/write-failure";
import { asSentences, useNoticeStore } from "../store/notices";
import { useModalDialog } from "../store/ui";
import { ConfirmDialog } from "./confirm-dialog";
import {
  BUTTON_CLASS,
  BUTTON_FILLED_CLASS,
  DIALOG_PANEL_MEDIUM_CLASS,
  DIALOG_SCRIM_CLASS,
  DIALOG_VIEWPORT_CLASS,
  FIELD_BORDER_CLASS,
  FIELD_ERROR_CLASS,
  NOTE_SIGNAL_TITLE_CLASS,
  NOTICE_WORDS_CLASS,
  SENTENCE_LINE_CLASS,
  SENTENCE_TRIGGER_CLASS,
} from "./control-classes";
import { ProjectField } from "./project-field";
import { ProjectName } from "./project-select";
import { ScheduleAgentFields, type AgentList } from "./schedule-agent-fields";
import { ScheduleDaysField } from "./schedule-days-field";
import { ScheduleTimeField } from "./schedule-time-field";

const NAME_ERROR = "Enter a name.";

const PROMPT_ERROR = "Enter a prompt.";

const DAYS_ERROR = "Select at least one day.";

const TIME_ERRORS: Record<TimeError, string> = {
  invalid: "Enter a time, for example 09:00.",
  repeated: "This time is already in the list.",
};

const CANNOT_CHANGE_PROJECT = "The scheduled task is being created. Its project cannot change now.";

/** The words that differ between a create and an edit. */
const NEW_WORDS = {
  title: "New scheduled task",
  button: "Create",
  busy: "Creating…",
  cannotCancel: "The scheduled task is being created and cannot be cancelled now.",
  summary: "The scheduled task is created in",
  failure: scheduleCreateFailure,
};

const EDIT_WORDS: typeof NEW_WORDS = {
  title: "Edit scheduled task",
  button: "Save",
  busy: "Saving…",
  cannotCancel: "The changes are being saved and cannot be cancelled now.",
  summary: "The scheduled task is in",
  failure: scheduleEditFailure,
};

const LABEL_CLASS = "mb-1.5 block text-sm text-dim";

const TEXT_CLASS = `block w-full rounded-control bg-surface px-2.5 text-sm text-text placeholder:text-dim ${FIELD_BORDER_CLASS}`;

function announce(words: string): void {
  useNoticeStore.getState().announce(words);
}

/** The texts of the time errors, each one time. */
function timeErrorsOf({ times }: DraftErrors): TimeError[] {
  return [...new Set(times.values())];
}

function errorTexts(errors: DraftErrors): string[] {
  return [
    ...(errors.name ? [NAME_ERROR] : []),
    ...(errors.prompt ? [PROMPT_ERROR] : []),
    ...(errors.days ? [DAYS_ERROR] : []),
    ...timeErrorsOf(errors).map((error) => TIME_ERRORS[error]),
  ];
}

/** The texts of the day and time errors that `before` does not have for the same field. */
function freshTexts(before: DraftErrors, { days, times }: DraftErrors): string[] {
  const fresh = [...times].filter(([key, error]) => before.times.get(key) !== error);

  return [
    ...(days && !before.days ? [DAYS_ERROR] : []),
    ...new Set(fresh.map(([, error]) => TIME_ERRORS[error])),
  ];
}

/** The open list: the one of a field, or of the time with this key. */
type OpenList = "days" | "project" | AgentList | number;

type ScheduleDialogProps = {
  queryClient: QueryClient;
  client: Client;
  /** The schedule to edit, as it was when the dialog opened, or null for a new one. */
  schedule: Schedule | null;
  /** The projects that a new schedule can go to. For an edit, the one project of the schedule. */
  projects: readonly ProjectSummary[];
  /** The project the dialog opens on. One of `projects`. */
  startTag: string;
  /** Moves the focus. `saved` is the name of the schedule after a write, else null. */
  onClose: (saved: string | null) => void;
};

/** The dialog that creates or edits a schedule. The caller mounts it only while it is open. */
export function ScheduleDialog({
  queryClient,
  client,
  schedule,
  projects,
  startTag,
  onClose,
}: ScheduleDialogProps): ReactNode {
  const { mutateAsync: create } = useMutation(scheduleCreateOptions(queryClient, client));
  const { mutateAsync: edit } = useMutation(scheduleEditOptions(queryClient, client));
  const words = schedule === null ? NEW_WORDS : EDIT_WORDS;
  const [tag, setTag] = useState(startTag);
  const { selected, menuProjects } = useSelectedProject(projects, tag);
  const [first] = useState(() => (schedule === null ? newDraft() : draftOfSchedule(schedule)));
  const [draft, setDraft] = useState(first);
  const [errors, setErrors] = useState(NO_ERRORS);
  // Two events of one key press or one click both land before the render, so the handlers read from these.
  const draftRef = useRef(first);
  const errorsRef = useRef(NO_ERRORS);
  const tagRef = useRef(startTag);
  const nextKeyRef = useRef(first.times.length);
  const sendingRef = useRef(false);
  /** The fields of an edit whose answer was lost: the daemon can hold the sent value or the first one. */
  const unsureRef = useRef<ReadonlySet<ScheduleField>>(new Set());
  const [sending, setSending] = useState(false);
  const reads = useScheduleAgentReads(queryClient, client, draft.agent);
  const [openList, setOpenList] = useState<OpenList | null>(null);
  const projectWordsRef = useRef<string | null>(null);
  const [failure, setFailure] = useState<ScheduleSaveFailure | null>(null);
  const [discardAsked, setDiscardAsked] = useState(false);
  const discardFocusRef = useRef<FinalFocus>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const promptRef = useRef<HTMLTextAreaElement>(null);
  const daysRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const moveFocus = usePendingFocus();
  const afterPress = useAfterPress();
  const summaryId = useId();
  const failureId = useId();
  const errorId = useId();
  const timeErrors = timeErrorsOf(errors);

  useFocusEmptiedWhileOpening(true);
  useModalDialog(true);

  function timeErrorId(error: TimeError): string {
    return `${errorId}-${error}`;
  }

  function show(nextDraft: ScheduleDraft, nextErrors: DraftErrors): void {
    draftRef.current = nextDraft;
    errorsRef.current = nextErrors;
    setDraft(nextDraft);
    setErrors(nextErrors);
  }

  function change(fields: Partial<Pick<ScheduleDraft, "name" | "prompt" | "days">>): void {
    const cleared = Object.fromEntries(Object.keys(fields).map((field) => [field, false]));

    show({ ...draftRef.current, ...fields }, { ...errorsRef.current, ...cleared });
  }

  function changeDays(days: ScheduleDay[]): void {
    // A button can set the days that are set already, and their error stays.
    if (days.join() !== draftRef.current.days.join()) {
      change({ days });
    }
  }

  function changeAgent(values: AgentValues): void {
    show({ ...draftRef.current, ...values }, errorsRef.current);
  }

  function changeText(key: number, text: string): void {
    const { current: before } = draftRef;
    if (before.times.some((time) => time.key === key && time.text === text)) {
      return;
    }

    const next = { ...before, times: before.times.map((time) => (time.key === key ? { key, text } : time)) };
    show(next, { ...errorsRef.current, times: changeTime(next, key, errorsRef.current.times) });
  }

  function timeInput(key: number): HTMLInputElement {
    return formRef.current!.querySelector<HTMLInputElement>(`[data-time-key="${String(key)}"]`)!;
  }

  function addTime(after: number): void {
    const { current: before } = draftRef;
    const key = nextKeyRef.current;
    nextKeyRef.current += 1;

    show(
      { ...before, times: before.times.flatMap((time) => (time.key === after ? [time, { key, text: "" }] : [time])) },
      errorsRef.current,
    );
    setOpenList(null);
    moveFocus(() => {
      timeInput(key).focus();
    });
  }

  function removeTime(key: number): void {
    const { current: before } = draftRef;
    const place = before.times.findIndex((time) => time.key === key);
    const next = { ...before, times: before.times.filter((time) => time.key !== key) };

    show(next, { ...errorsRef.current, times: changeTime(next, key, errorsRef.current.times) });
    setOpenList(null);
    moveFocus(() => {
      timeInput(next.times[Math.max(place - 1, 0)]!.key).focus();
    });
  }

  /** Shows errors that come with no move of the focus to their field, and says the new ones. */
  function showErrors(next: DraftErrors, nextDraft: ScheduleDraft): void {
    const fresh = freshTexts(errorsRef.current, next);

    show(nextDraft, next);
    if (fresh.length > 0) {
      announce(fresh.join(" "));
    }
  }

  function leave(key: number): void {
    const { current: before } = draftRef;
    const normal = normalDraft(before);
    const times = before.times.map((time, index) => (time.key === key ? normal.times[index]! : time));
    const next = { ...before, times };

    showErrors({ ...errorsRef.current, times: leaveTime(next, key, errorsRef.current.times) }, next);
  }

  function leaveDays(): void {
    const { current: now } = draftRef;

    showErrors({ ...errorsRef.current, days: now.days.length === 0 }, now);
  }

  /** Two lists can report in one click: the one that closes and the one that opens. */
  function changeOpen(list: OpenList, open: boolean): void {
    setOpenList((current) => {
      if (open) {
        return list;
      }
      return current === list ? null : current;
    });
  }

  /** The words are said once the menu has closed: a live message in the same commit as a focus move loses to it. */
  function pickProject(next: string): void {
    if (sendingRef.current) {
      projectWordsRef.current = CANNOT_CHANGE_PROJECT;
      return;
    }

    tagRef.current = next;
    setTag(next);
    setFailure(null);
  }

  function sayProjectWords(): void {
    const said = projectWordsRef.current;
    projectWordsRef.current = null;
    if (said !== null) {
      announce(said);
    }
  }

  /** Cancel, Esc and a press on the scrim. */
  function requestClose(): void {
    if (sendingRef.current) {
      announce(words.cannotCancel);
      return;
    }
    if (!isChanged(first, draftRef.current) && tagRef.current === startTag) {
      onClose(null);
      return;
    }

    // A press on a text of the dialog puts the focus on the popup itself, and not on a control.
    const focused = document.activeElement;
    const popup = popupRef.current;
    discardFocusRef.current = focused instanceof HTMLElement && focused !== popup && popup?.contains(focused) === true
      ? focused
      : cancelRef.current;
    setDiscardAsked(true);
  }

  function discard(): void {
    discardFocusRef.current = "keep";
    setDiscardAsked(false);
    onClose(null);
  }

  /** With no error in `found`, the error is one of the agent fields. */
  function firstWithError(found: DraftErrors): HTMLElement {
    if (found.name) {
      return nameRef.current!;
    }
    if (found.prompt) {
      return promptRef.current!;
    }
    if (found.days) {
      return daysRef.current!;
    }
    return found.times.size > 0
      ? timeInput([...found.times.keys()][0]!)
      : formRef.current!.querySelector<HTMLElement>("[data-agent-list][aria-invalid]")!;
  }

  function refuse(found: DraftErrors, agentError: string | null): void {
    // After the render, so the description of the field has its error when the focus arrives.
    moveFocus(() => {
      const field = firstWithError(found);
      const texts = [...errorTexts(found), ...(agentError === null ? [] : [agentError])];
      // A field that gets the focus is read with its error. One that has the focus already is not.
      const said = document.activeElement === field ? texts : texts.slice(1);

      field.focus();
      if (said.length > 0) {
        announce(said.join(" "));
      }
    });
  }

  async function send(sent: ScheduleDraft, fields: ScheduleChange): Promise<void> {
    if (schedule === null) {
      await create({ tag: tagRef.current, input: scheduleInput(sent) });
    } else {
      await edit({ tag: schedule.tag, id: schedule.id, change: fields });
    }
  }

  async function submit(): Promise<void> {
    if (sendingRef.current) {
      return;
    }

    const sent = normalDraft(draftRef.current);
    const found = draftErrors(sent);
    const agentError = agentErrorText(sent, agentFields(sent, reads.lists));

    // Closing the time list this way returns no focus, so a focus on one of its buttons would go to the page.
    if (typeof openList === "number") {
      timeInput(openList).focus();
    }

    show(sent, found);
    setOpenList(null);
    setFailure(null);
    if (hasErrors(found) || agentError !== null) {
      refuse(found, agentError);
      return;
    }

    const fields = scheduleChange(first, sent, unsureRef.current);
    const names = Object.keys(fields) as ScheduleField[];
    if (schedule !== null && names.length === 0) {
      onClose(null);
      return;
    }

    sendingRef.current = true;
    setSending(true);
    announce(words.busy);

    try {
      await send(sent, fields);
    } catch (error) {
      const shown = words.failure(error as WriteError);
      const kind = failureKind((error as WriteError).cause);

      if (kind === "unanswered" || kind === "address") {
        unsureRef.current = new Set(names);
      }

      sendingRef.current = false;
      setSending(false);
      setFailure(shown);
      announce(asSentences([shown.title, (shown.line ?? shown.words)!]));
      return;
    }

    onClose(sent.name);
  }

  return (
    <Dialog.Root
      open
      onOpenChange={(_open, details) => {
        details.cancel();
        // A held Esc acts on its first press alone, so the wait is said once.
        if (details.reason !== "escape-key" || !details.event.repeat) {
          requestClose();
        }
      }}
    >
      <Dialog.Portal>
        {/* The viewport draws above the scrim by DOM order alone, so it must stay after it. */}
        <Dialog.Backdrop className={DIALOG_SCRIM_CLASS} />
        <Dialog.Viewport
          className={DIALOG_VIEWPORT_CLASS}
          // As on the buttons below.
          onMouseDown={(event) => {
            if (event.target === event.currentTarget) {
              event.preventDefault();
            }
          }}
        >
          <Dialog.Popup
            ref={popupRef}
            initialFocus={nameRef}
            finalFocus={false}
            // A value here replaces the one Base UI sets rather than joining it.
            aria-describedby={failure === null ? summaryId : `${summaryId} ${failureId}`}
            className={DIALOG_PANEL_MEDIUM_CLASS}
          >
            <Dialog.Title className="font-chrome text-lg font-semibold">{words.title}</Dialog.Title>
            {/* The first focus is in Name, far from the project. */}
            <p id={summaryId} className="sr-only">{`${words.summary} ${projectWords(selected)}.`}</p>
            <form
              ref={formRef}
              onSubmit={(event) => {
                event.preventDefault();
                void submit();
              }}
              // In the capture phase, so an open list, whose keys arrive here through its portal, takes no value.
              onKeyDownCapture={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  event.stopPropagation();
                  formRef.current!.requestSubmit();
                }
              }}
            >
              <div className="mt-4 flex flex-col gap-4">
                <Field.Root name="name" invalid={errors.name}>
                  <Field.Label className={LABEL_CLASS}>Name</Field.Label>
                  <Field.Control
                    ref={nameRef}
                    // Required to a screen reader alone: the native attribute
                    // would put the browser's own bubble in place of the line.
                    aria-required="true"
                    placeholder="Required"
                    value={draft.name}
                    onValueChange={(name) => {
                      change({ name });
                    }}
                    className={`h-8 ${TEXT_CLASS}`}
                  />
                  {errors.name && <Field.Error match className={FIELD_ERROR_CLASS}>{NAME_ERROR}</Field.Error>}
                </Field.Root>
                <Field.Root name="prompt" invalid={errors.prompt}>
                  <Field.Label className={LABEL_CLASS}>Prompt</Field.Label>
                  <Field.Control
                    render={<textarea ref={promptRef} />}
                    aria-required="true"
                    placeholder="What the agent must do"
                    value={draft.prompt}
                    onValueChange={(prompt) => {
                      change({ prompt });
                    }}
                    className={`h-24 resize-none py-1.5 ${TEXT_CLASS}`}
                  />
                  {errors.prompt && <Field.Error match className={FIELD_ERROR_CLASS}>{PROMPT_ERROR}</Field.Error>}
                </Field.Root>
                <div className="flex flex-col gap-2.5 rounded-card bg-surface-2 px-4 py-3.5 text-sm text-subtle">
                  <div>
                    <div className={SENTENCE_LINE_CLASS}>
                      <span>Run every</span>
                      <ScheduleDaysField
                        days={draft.days}
                        invalid={errors.days}
                        describedBy={errors.days ? errorId : undefined}
                        triggerRef={daysRef}
                        open={openList === "days"}
                        onOpenChange={(open) => {
                          changeOpen("days", open);
                          if (!open) {
                            afterPress(leaveDays);
                          }
                        }}
                        onChange={changeDays}
                        onSet={announce}
                      />
                      <span>at</span>
                      {draft.times.map(({ key, text }, index) => {
                        const error = errors.times.get(key);

                        return (
                          <Fragment key={key}>
                            {index > 0 && <span>and</span>}
                            <ScheduleTimeField
                              timeKey={key}
                              name={index === 0 ? "Time" : `Time ${String(index + 1)}`}
                              text={text}
                              invalid={error !== undefined}
                              describedBy={error === undefined ? undefined : timeErrorId(error)}
                              open={openList === key}
                              onOpenChange={(open) => {
                                changeOpen(key, open);
                              }}
                              onChange={(next) => {
                                changeText(key, next);
                              }}
                              onLeave={() => {
                                afterPress(() => {
                                  leave(key);
                                });
                              }}
                              onAdd={() => {
                                addTime(key);
                              }}
                              onRemove={draft.times.length === 1
                                ? undefined
                                : () => {
                                    removeTime(key);
                                  }}
                            />
                          </Fragment>
                        );
                      })}
                    </div>
                    {errors.days && <p id={errorId} className={FIELD_ERROR_CLASS}>{DAYS_ERROR}</p>}
                    {timeErrors.map((error) => (
                      <p key={error} id={timeErrorId(error)} className={FIELD_ERROR_CLASS}>{TIME_ERRORS[error]}</p>
                    ))}
                  </div>
                  <div className={SENTENCE_LINE_CLASS}>
                    <span>in the project</span>
                    {schedule === null
                      ? (
                          <ProjectField
                            triggerName={{ "aria-label": `Project, ${projectWords(selected)}` }}
                            menuName={{ "aria-label": "Project" }}
                            className={SENTENCE_TRIGGER_CLASS}
                            align="start"
                            open={openList === "project"}
                            onOpenChange={(open) => {
                              changeOpen("project", open);
                            }}
                            projects={menuProjects}
                            selected={selected}
                            onPick={pickProject}
                            onClosed={sayProjectWords}
                          />
                        )
                      : (
                          <span className="inline-flex min-h-8 min-w-0 items-center text-text">
                            <ProjectName name={selected.name} tag={selected.tag} />
                          </span>
                        )}
                  </div>
                  <ScheduleAgentFields
                    values={draft}
                    reads={reads}
                    openList={openList}
                    onOpenChange={changeOpen}
                    onChange={changeAgent}
                    moveFocus={moveFocus}
                  />
                </div>
              </div>
              {failure !== null && (
                <div id={failureId} className="mt-5 flex gap-3">
                  <WarningIcon size={20} aria-hidden="true" className="mt-px shrink-0 text-signal" />
                  <div className="min-w-0 flex-1">
                    <p className={NOTE_SIGNAL_TITLE_CLASS}>{failure.title}</p>
                    {failure.line !== undefined && <p className="mt-0.5 text-sm text-subtle">{failure.line}</p>}
                    {failure.words !== undefined && <p className={NOTICE_WORDS_CLASS}>{failure.words}</p>}
                  </div>
                </div>
              )}
              <div
                className="mt-6 flex justify-end gap-2"
                // A press keeps the focus in the field, so "Keep editing" returns there.
                onMouseDown={(event) => {
                  event.preventDefault();
                }}
              >
                <button
                  ref={cancelRef}
                  type="button"
                  onClick={() => {
                    requestClose();
                  }}
                  className={BUTTON_CLASS}
                >
                  Cancel
                </button>
                {/* The wait shows in the label, never in `disabled`. */}
                <button type="submit" className={BUTTON_FILLED_CLASS}>{sending ? words.busy : words.button}</button>
              </div>
            </form>
            {/* Inside the popup, so Base UI nests it and Esc reaches it alone; outside the form, so its keys do
                not submit. */}
            <ConfirmDialog
              open={discardAsked}
              title="Discard your changes?"
              description="What you wrote is lost. There is no undo."
              cancelLabel="Keep editing"
              confirmLabel="Discard"
              onCancel={() => {
                setDiscardAsked(false);
              }}
              onConfirm={discard}
              finalFocus={discardFocusRef}
            />
          </Dialog.Popup>
        </Dialog.Viewport>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
