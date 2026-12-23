import { useSuspenseQuery } from "@tanstack/react-query";
import { getRouteApi, Link } from "@tanstack/react-router";
import type { Schedule, ScheduleRun } from "@tasma/protocol";
import { useId, useRef, useState, type ReactNode } from "react";
import { projectsQuery, schedulesQuery } from "../api/queries";
import { clockTime } from "../lib/chat-time";
import { useDocumentTitle } from "../lib/document-title";
import { WarningIcon } from "../lib/icons";
import { firstOrder, keepOrder, scheduleKey } from "../lib/schedule-order";
import { daysAndTimes, nextRunDay, runTime } from "../lib/schedule-text";
import { focusDropped, useFocusLost } from "../lib/use-focus-lost";
import { useMinute } from "../lib/use-minute";
import { usePendingFocus } from "../lib/use-pending-focus";
import { NAVIGATION_BY_PATH } from "../navigation";
import { Diagnostics } from "./diagnostics";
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

/**
 * Returns what to call with a row when it, or its chat link, leaves the page
 * with the focus. A row that stays takes the focus. For a row that leaves, the
 * focus goes to the nearest chat link after it, else before it, else to `<main>`.
 */
function useRowFocusLost(): (row: HTMLLIElement) => void {
  const moveFocus = usePendingFocus();

  return (row) => {
    // Read before the row leaves its list. The other rows that leave are still unknown.
    const list = row.parentElement!;
    const main = row.closest("main");
    const siblings = [...list.children];
    const before = siblings.slice(0, siblings.indexOf(row));

    moveFocus(() => {
      if (!focusDropped()) {
        return;
      }

      if (row.isConnected) {
        row.focus();
        return;
      }

      const rows = list.isConnected ? [...list.children] : [];
      const place = rows.findLastIndex((one) => before.includes(one)) + 1;
      const link = [...rows.slice(place), ...rows.slice(0, place).reverse()]
        .map((one) => one.querySelector("a"))
        .find((one) => one !== null);
      (link ?? main)?.focus();
    });
  };
}

type FocusLost = { onFocusLost: (row: HTMLLIElement) => void };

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
  // `now` can be up to a minute old, and a run is never later than the current time.
  const start = `Last run ${runTime(at, Math.max(now, Date.parse(at)))}, `;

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

type ScheduleRowProps = FocusLost & { schedule: Schedule; now: number };

function ScheduleRow({ schedule, now, onFocusLost }: ScheduleRowProps): ReactNode {
  const { tag, name, next, last } = schedule;
  const ref = useRef<HTMLLIElement>(null);

  useFocusLost(ref, onFocusLost);

  const label = <span className="sr-only">{"Next run "}</span>;

  return (
    <li
      ref={ref}
      tabIndex={-1}
      className="relative grid grid-cols-[6.5rem_minmax(0,1fr)] items-start gap-x-5 px-4 py-3.5 text-sm"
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
          <Tag>{tag}</Tag>
        </div>
        <p className="mt-0.5 text-subtle">{daysAndTimes(schedule)}</p>
        <p className="mt-0.5 text-dim wrap-anywhere">
          <LastRun tag={tag} name={name} last={last} now={now} onFocusLost={onFocusLost} />
        </p>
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

export function SchedulesScreen(): ReactNode {
  const { label: title } = NAVIGATION_BY_PATH["/schedules"];
  const { client } = route.useRouteContext();
  const { data: { data: schedules, diagnostics }, isFetching } = useSuspenseQuery(schedulesQuery(client));
  const { data: { data: projects } } = useSuspenseQuery(projectsQuery(client));
  const rows = useScheduleOrder(schedules, isFetching);
  const onFocusLost = useRowFocusLost();
  const now = useMinute();
  const headingId = useId();

  useDocumentTitle(title);

  return (
    <>
      <TopRow>
        <TopRowTitle id={headingId}>{title}</TopRowTitle>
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
            {rows.map((schedule) => (
              <ScheduleRow key={scheduleKey(schedule)} schedule={schedule} now={now} onFocusLost={onFocusLost} />
            ))}
          </ul>
        </div>
      )}
      {rows.length === 0 && projects.length === 0 && <NoProjects />}
      {rows.length === 0 && projects.length > 0 && diagnostics.length === 0 && (
        <p className={EMPTY_CLASS}>No scheduled tasks yet.</p>
      )}
    </>
  );
}
