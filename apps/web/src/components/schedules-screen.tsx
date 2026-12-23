import { Menu } from "@base-ui/react/menu";
import { useMutation, useSuspenseQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import type { ProjectSummary, Schedule, ScheduleRun } from "@tasma/protocol";
import { useId, useRef, useState, type ReactNode } from "react";
import {
  scheduleDeleteOptions,
  scheduleSwitchOptions,
  usePendingScheduleDeletes,
  usePendingScheduleSwitches,
} from "../api/mutations";
import { projectsQuery, schedulesQuery } from "../api/queries";
import { clockTime } from "../lib/chat-time";
import { deleteScheduleWords } from "../lib/delete-words";
import { useDocumentTitle } from "../lib/document-title";
import type { FinalFocus } from "../lib/final-focus";
import { DotsThreeVerticalIcon, PlusIcon, WarningIcon } from "../lib/icons";
import { firstOrder, keepOrder, scheduleKey } from "../lib/schedule-order";
import { daysAndTimes, nextRunDay, pastRunTime } from "../lib/schedule-text";
import { focusDropped, useFocusLost } from "../lib/use-focus-lost";
import { useMinute } from "../lib/use-minute";
import { usePendingFocus } from "../lib/use-pending-focus";
import { scheduleDeleteFailure, scheduleSwitchFailure } from "../lib/write-failure";
import { NAVIGATION_BY_PATH } from "../navigation";
import { useNoticeStore } from "../store/notices";
import { useUiStore } from "../store/ui";
import { AppSwitch } from "./app-switch";
import { ConfirmDialog } from "./confirm-dialog";
import { BUTTON_CLASS, MENU_ITEM_CLASS, POPUP_CLASS, POSITIONER_CLASS } from "./control-classes";
import { Diagnostics } from "./diagnostics";
import { ScheduleDialog } from "./schedule-dialog";
import { Tag } from "./tag";
import { TopRow, TopRowTitle } from "./top-row";

// The route is reached by id rather than imported: the tree in routes.tsx names
// this component, so importing the route back would close a cycle.
const route = getRouteApi("/schedules");

const EMPTY_CLASS = "mt-6 text-base text-subtle";

/**
 * The schedules in the order of the screen. While `fetching`, each answer sorts
 * the whole list, because the first one can be an old answer of the cache. After
 * that, each row keeps its place.
 */
function useScheduleOrder(schedules: readonly Schedule[], fetching: boolean): Schedule[] {
  const [keys, setKeys] = useState<readonly string[] | null>(null);
  const rows = keys === null ? firstOrder(schedules) : keepOrder(schedules, keys);
  const shown = rows.map(scheduleKey);

  if (keys === null ? !fetching : shown.join() !== keys.join()) {
    setKeys(shown);
  }
  return rows;
}

/** Where a row is in the list. It stays known after the row left. */
type RowPlace = {
  main: HTMLElement;
  key: string;
  /** The keys of the rows before it. */
  before: string[];
};

/** The rows on the page, from the top. A row with a pending delete is not among them. */
function rowsIn(main: HTMLElement): HTMLElement[] {
  return [...main.querySelectorAll<HTMLElement>("li[data-schedule]")];
}

function keyOf(row: HTMLElement): string {
  return row.dataset.schedule!;
}

function placeOfRow(row: HTMLElement): RowPlace {
  const main = row.closest("main")!;
  const rows = rowsIn(main);

  return { main, key: keyOf(row), before: rows.slice(0, rows.indexOf(row)).map(keyOf) };
}

/** The row of the place, if the list still shows it. */
function rowAt({ main, key }: RowPlace): HTMLElement | undefined {
  return rowsIn(main).find((row) => keyOf(row) === key);
}

function focusMenuButton(row: HTMLElement): void {
  row.querySelector<HTMLElement>("[aria-haspopup='menu']")!.focus();
}

/** Focuses "New scheduled task", else `<main>` when there are no projects. */
function focusNewButton(main: HTMLElement): void {
  (main.querySelector<HTMLElement>("[data-new-schedule]") ?? main).focus();
}

/** Focuses the menu button of the row after the place, else of the row before it, else "New scheduled task". */
function focusBeside({ main, key, before }: RowPlace): void {
  const rows = rowsIn(main).filter((row) => keyOf(row) !== key);
  const next = rows.findLastIndex((row) => before.includes(keyOf(row))) + 1;
  const row = rows[next] ?? rows[next - 1];

  if (row === undefined) {
    focusNewButton(main);
  } else {
    focusMenuButton(row);
  }
}

/** Focuses the menu button of the row, or the place that it left. */
function focusRow(place: RowPlace): void {
  const row = rowAt(place);

  if (row === undefined) {
    focusBeside(place);
  } else {
    focusMenuButton(row);
  }
}

type FocusLost = {
  /** Called with a row when it, or its chat link, leaves the page with the focus. */
  onFocusLost: (row: HTMLLIElement) => void;
};

type ChatLinkProps = FocusLost & { tag: string; name: string; chat: number };

function ChatLink({ tag, name, chat, onFocusLost }: ChatLinkProps): ReactNode {
  const ref = useRef<HTMLAnchorElement>(null);

  useFocusLost(ref, (link) => {
    onFocusLost(link.closest("li")!);
  });

  return (
    <Link
      ref={ref}
      to="/"
      search={{ tag, chat: String(chat) }}
      aria-label={`chat ${String(chat)}, ${name}`}
      className="underline underline-offset-2 hover:text-text"
    >
      {`chat ${String(chat)}`}
    </Link>
  );
}

type LastRunProps = FocusLost & { tag: string; name: string; last: ScheduleRun | undefined; now: number };

function LastRun({ tag, name, last, now, onFocusLost }: LastRunProps): ReactNode {
  if (last === undefined) {
    return "No run yet";
  }

  const { at, result } = last;
  const start = `Last run ${pastRunTime(at, now)}, `;

  switch (result?.kind) {
    case undefined:
      return `${start}starting…`;
    case "started":
      return (
        <>
          {start}
          <ChatLink tag={tag} name={name} chat={result.chat} onFocusLost={onFocusLost} />
        </>
      );
    case "skipped":
      return `${start}skipped: ${result.reason}`;
    case "failed":
      return (
        <>
          {start}
          <span className="font-medium text-signal">
            <WarningIcon size={14} aria-hidden="true" className="mr-1 inline align-[-2px]" />
            failed:
          </span>
          {` ${result.reason}`}
        </>
      );
  }
}

type ScheduleMenuProps = {
  name: string;
  describedBy: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onEdit: () => void;
  onDelete: () => void;
};

function ScheduleMenu({ name, describedBy, open, onOpenChange, onEdit, onDelete }: ScheduleMenuProps): ReactNode {
  return (
    <Menu.Root highlightItemOnHover={false} open={open} onOpenChange={onOpenChange}>
      <Menu.Trigger
        aria-label={`Menu of ${name}`}
        aria-describedby={describedBy}
        className="inline-flex size-8 items-center justify-center rounded-control border border-transparent text-subtle hover:border-line hover:text-text data-[popup-open]:border-graphic data-[popup-open]:text-text"
      >
        <DotsThreeVerticalIcon size={18} aria-hidden="true" />
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner align="end" sideOffset={4} className={POSITIONER_CLASS}>
          <Menu.Popup className={`min-w-36 ${POPUP_CLASS}`}>
            <Menu.Item onClick={onEdit} className={MENU_ITEM_CLASS}>
              Edit
            </Menu.Item>
            <Menu.Separator className="my-1.5 h-px bg-line" />
            <Menu.Item onClick={onDelete} className={MENU_ITEM_CLASS}>
              Delete
            </Menu.Item>
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

type ScheduleRowProps = FocusLost & {
  schedule: Schedule;
  /** The value that a pending switch write sends. */
  pendingOn: boolean | undefined;
  now: number;
  onSwitch: (on: boolean) => void;
  onEdit: (row: HTMLLIElement) => void;
  onDelete: (row: HTMLLIElement) => void;
};

function ScheduleRow({
  schedule,
  pendingOn,
  now,
  onSwitch,
  onEdit,
  onDelete,
  onFocusLost,
}: ScheduleRowProps): ReactNode {
  const { tag, name, enabled, last } = schedule;
  // The daemon alone knows the next run of a schedule that is turned on.
  const next = pendingOn === false ? undefined : schedule.next;
  const ref = useRef<HTMLLIElement>(null);
  const tagId = useId();
  const [menuOpen, setMenuOpen] = useState(false);

  useFocusLost(ref, onFocusLost, menuOpen);

  const label = <span className="sr-only">{"Next run "}</span>;

  return (
    <li
      ref={ref}
      tabIndex={-1}
      data-schedule={scheduleKey(schedule)}
      className="relative grid grid-cols-[6.5rem_minmax(0,1fr)_5.25rem] items-start gap-x-5 px-4 py-3.5 text-sm"
    >
      <div>
        {next === undefined
          ? (
              <p className="font-chrome text-lg font-medium text-dim">
                {label}
                Off
              </p>
            )
          : (
              <>
                <p className="text-xs-plus text-subtle">
                  {label}
                  {nextRunDay(next, now)}
                </p>
                <p className="font-chrome text-lg font-semibold tabular-nums">{clockTime(new Date(next))}</p>
              </>
            )}
      </div>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="font-chrome text-base font-medium wrap-anywhere">{name}</span>
          <span id={tagId} className="inline-flex">
            <Tag>{tag}</Tag>
          </span>
        </div>
        <p className="mt-0.5 text-subtle">{daysAndTimes(schedule)}</p>
        <p className="mt-0.5 text-dim wrap-anywhere">
          <LastRun tag={tag} name={name} last={last} now={now} onFocusLost={onFocusLost} />
        </p>
      </div>
      <div className="flex items-center justify-end gap-2">
        <AppSwitch
          label={name}
          labelHidden
          hint={tag}
          checked={pendingOn ?? enabled}
          saving={pendingOn !== undefined}
          onChange={onSwitch}
        />
        <ScheduleMenu
          name={name}
          describedBy={tagId}
          open={menuOpen}
          onOpenChange={setMenuOpen}
          onEdit={() => {
            onEdit(ref.current!);
          }}
          onDelete={() => {
            onDelete(ref.current!);
          }}
        />
      </div>
    </li>
  );
}

function NoProjects(): ReactNode {
  const linkRef = useRef<HTMLAnchorElement>(null);

  useFocusLost(linkRef, (link) => {
    link.closest("main")?.focus();
  });

  return (
    <p className={EMPTY_CLASS}>
      No projects yet. Add a project first.
      {" "}
      <Link ref={linkRef} to="/projects" className="underline underline-offset-2">
        Projects
      </Link>
    </p>
  );
}

function NewButton({ onClick }: { onClick: (main: HTMLElement) => void }): ReactNode {
  const ref = useRef<HTMLButtonElement>(null);

  useFocusLost(ref, (button) => {
    button.closest("main")!.focus();
  });

  return (
    <button
      ref={ref}
      type="button"
      data-new-schedule
      onClick={({ currentTarget }) => {
        onClick(currentTarget.closest("main")!);
      }}
      className={`ml-auto ${BUTTON_CLASS}`}
    >
      <PlusIcon size={14} aria-hidden="true" />
      New scheduled task
    </button>
  );
}

/** The delete dialog. A closed one keeps its schedule, so its words stay while it closes. */
type DeleteAsk = Pick<Schedule, "tag" | "id" | "name"> & { open: boolean; place: RowPlace };

/** What the open schedule dialog shows. */
type DialogAsk = {
  schedule: Schedule | null;
  /** The project of `schedule`, or null for a new schedule, which can go to each project. */
  project: ProjectSummary | null;
  startTag: string;
  returnFocus: () => void;
};

export function SchedulesScreen(): ReactNode {
  const { label: title } = NAVIGATION_BY_PATH["/schedules"];
  const { client, queryClient } = route.useRouteContext();
  const { data: { data: schedules, diagnostics }, isFetching } = useSuspenseQuery(schedulesQuery(client));
  const { data: { data: projects } } = useSuspenseQuery(projectsQuery(client));
  const { mutate: sendSwitch } = useMutation(scheduleSwitchOptions(queryClient, client));
  const { mutate: sendDelete } = useMutation(scheduleDeleteOptions(queryClient, client));
  const switches = usePendingScheduleSwitches();
  const deletes = usePendingScheduleDeletes();
  const lastCreateProject = useUiStore((state) => state.lastCreateProject);
  const ordered = useScheduleOrder(schedules, isFetching);
  const rows = ordered.filter((schedule) => !deletes.has(scheduleKey(schedule)));
  const [deleteAsk, setDeleteAsk] = useState<DeleteAsk | null>(null);
  const [dialogAsk, setDialogAsk] = useState<DialogAsk | null>(null);
  // The screen moves the focus itself: the row can leave while the dialog is open.
  const deleteFocusRef = useRef<FinalFocus>("keep");
  const moveFocus = usePendingFocus();
  const now = useMinute();
  const headingId = useId();

  useDocumentTitle(title);

  function rowFocusLost(row: HTMLLIElement): void {
    // Read before the row leaves its list. The other rows that leave are still unknown.
    const place = placeOfRow(row);

    moveFocus(() => {
      if (!focusDropped()) {
        return;
      }

      if (row.isConnected) {
        row.focus();
      } else {
        focusBeside(place);
      }
    });
  }

  function newSchedule(main: HTMLElement): void {
    const last = projects.find((project) => project.tag === lastCreateProject);

    setDialogAsk({
      schedule: null,
      project: null,
      startTag: (last ?? projects[0]!).tag,
      returnFocus: () => {
        focusNewButton(main);
      },
    });
  }

  function editSchedule(schedule: Schedule, row: HTMLLIElement): void {
    const { tag } = schedule;
    const place = placeOfRow(row);

    setDialogAsk({
      schedule,
      // The two lists come from separate reads, so the project can be missing for a moment.
      project: projects.find((project) => project.tag === tag) ?? { tag },
      startTag: tag,
      returnFocus: () => {
        focusRow(place);
      },
    });
  }

  function closeDialog({ schedule, returnFocus }: DialogAsk, saved: string | null): void {
    setDialogAsk(null);
    moveFocus(() => {
      returnFocus();
      if (saved !== null) {
        useNoticeStore.getState().announce(`“${saved}” was ${schedule === null ? "created" : "saved"}.`);
      }
    });
  }

  function cancelDelete(ask: DeleteAsk): void {
    setDeleteAsk({ ...ask, open: false });
    moveFocus(() => {
      focusRow(ask.place);
    });
  }

  function confirmDelete(ask: DeleteAsk): void {
    const { tag, id, name } = ask;
    // Read before the delete is sent, because the pending delete hides the row.
    const row = rowAt(ask.place);
    const place = row === undefined ? ask.place : placeOfRow(row);

    setDeleteAsk({ ...ask, open: false });
    moveFocus(() => {
      focusBeside(place);
    });
    sendDelete({ tag, id, name, failure: scheduleDeleteFailure(name) });
  }

  return (
    <>
      <TopRow>
        <TopRowTitle id={headingId}>{title}</TopRowTitle>
        {projects.length > 0 && <NewButton onClick={newSchedule} />}
      </TopRow>
      <Diagnostics items={diagnostics} subject="the scheduled tasks" className="mt-6" />
      {rows.length > 0 && (
        <div className="mt-6 w-full max-w-3xl">
          {/* WebKit drops the list role of a list with no markers. */}
          <ul
            role="list"
            aria-labelledby={headingId}
            className="divide-y divide-line rounded-card border border-line bg-surface"
          >
            {rows.map((schedule) => {
              const { tag, id, name } = schedule;
              const key = scheduleKey(schedule);

              return (
                <ScheduleRow
                  key={key}
                  schedule={schedule}
                  pendingOn={switches.get(key)}
                  now={now}
                  onSwitch={(on) => {
                    sendSwitch({ tag, id, name, on, failure: scheduleSwitchFailure(name, on) });
                  }}
                  onEdit={(row) => {
                    editSchedule(schedule, row);
                  }}
                  onDelete={(row) => {
                    setDeleteAsk({ tag, id, name, open: true, place: placeOfRow(row) });
                  }}
                  onFocusLost={rowFocusLost}
                />
              );
            })}
          </ul>
        </div>
      )}
      {rows.length === 0 && projects.length === 0 && <NoProjects />}
      {rows.length === 0 && projects.length > 0 && diagnostics.length === 0 && (
        <p className={EMPTY_CLASS}>No scheduled tasks yet.</p>
      )}
      {dialogAsk !== null && (
        <ScheduleDialog
          queryClient={queryClient}
          client={client}
          schedule={dialogAsk.schedule}
          projects={dialogAsk.project === null ? projects : [dialogAsk.project]}
          startTag={dialogAsk.startTag}
          onClose={(saved) => {
            closeDialog(dialogAsk, saved);
          }}
        />
      )}
      {deleteAsk !== null && (
        <ConfirmDialog
          open={deleteAsk.open}
          {...deleteScheduleWords(deleteAsk.name)}
          confirmLabel="Delete"
          onCancel={() => {
            cancelDelete(deleteAsk);
          }}
          onConfirm={() => {
            confirmDelete(deleteAsk);
          }}
          finalFocus={deleteFocusRef}
        />
      )}
    </>
  );
}
