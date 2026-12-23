import type { Schedule, ScheduleDay } from "@tasma/protocol";
import { clockTime, dayAndYear } from "./chat-time";

type WeekDay = { day: ScheduleDay; short: string; long: string };

export const WEEK: readonly WeekDay[] = [
  { day: "mon", short: "Mon", long: "Monday" },
  { day: "tue", short: "Tue", long: "Tuesday" },
  { day: "wed", short: "Wed", long: "Wednesday" },
  { day: "thu", short: "Thu", long: "Thursday" },
  { day: "fri", short: "Fri", long: "Friday" },
  { day: "sat", short: "Sat", long: "Saturday" },
  { day: "sun", short: "Sun", long: "Sunday" },
];

export const WEEKDAYS: readonly ScheduleDay[] = ["mon", "tue", "wed", "thu", "fri"];

export const WEEKEND: readonly ScheduleDay[] = ["sat", "sun"];

/** "Mon–Wed, Sat": three or more days in a row are a range. */
export function daysText(days: readonly ScheduleDay[]): string {
  const rows: string[][] = [[]];

  for (const { day, short } of WEEK) {
    if (days.includes(day)) {
      rows.at(-1)!.push(short);
    } else {
      rows.push([]);
    }
  }

  return rows.flatMap((row) => (row.length > 2 ? [`${row[0]!}–${row.at(-1)!}`] : row)).join(", ");
}

/** "Every day at 08:00", "Every Mon–Wed, Sat at 09:00, 18:00". */
export function daysAndTimes({ days, times }: Pick<Schedule, "days" | "times">): string {
  const every = days.length === WEEK.length ? "day" : daysText(days);

  return `Every ${every} at ${times.toSorted().join(", ")}`;
}

/** "today", "tomorrow", "yesterday", "Fri 25 Dec", or "Fri 1 Jan 2027" in another year than `now`. */
function runDay(date: Date, now: number): string {
  const today = new Date(now);
  const isDay = (offset: number) => (
    date.toDateString() === new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset).toDateString()
  );

  if (isDay(0)) {
    return "today";
  }
  if (isDay(1)) {
    return "tomorrow";
  }
  if (isDay(-1)) {
    return "yesterday";
  }

  // getDay() counts from Sunday.
  const { short: weekday } = WEEK[(date.getDay() + 6) % 7]!;
  return `${weekday} ${dayAndYear(date, now)}`;
}

/** "today 08:00", "Fri 25 Dec 20:00". */
export function runTime(at: string, now: number): string {
  const date = new Date(at);

  return `${runDay(date, now)} ${clockTime(date)}`;
}

/** The `runTime` of a run that is not in the future. The `now` of a minute clock can be earlier than the run. */
export function pastRunTime(at: string, now: number): string {
  return runTime(at, Math.max(now, Date.parse(at)));
}

/** The day of a run as the start of a line: "Today", "Fri 25 Dec". */
export function nextRunDay(at: string, now: number): string {
  const day = runDay(new Date(at), now);

  return day.charAt(0).toUpperCase() + day.slice(1);
}
