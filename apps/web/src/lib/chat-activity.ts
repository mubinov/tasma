/** What a running message does now, apart from the clock. */
export type ChatActivity = {
  /** The running tools: their count, and the name and the start of the newest. */
  tools: { count: number; title: string; startedAt: string } | undefined;
  lastAt: string;
  /** The last part is reasoning. */
  reasoning: boolean;
};

/**
 * The text next to the working mark. The title of a running tool has no length
 * limit, so the line clamps it alone and the words around it stay visible.
 * Only the text of a running tool has a title and a tail.
 */
export type ChatActivityText = { lead: string; title: string; tail: string };

/** How long a tool runs, or the message gets no entry, before the text shows the time. */
const TIME_DELAY = 5_000;

/**
 * The text next to the working mark at `now`. `since` is the start of a
 * message with no activity. All times are in ms since the epoch.
 */
export function chatActivityText(
  activity: ChatActivity | undefined,
  since: number | undefined,
  now: number,
): ChatActivityText {
  const tools = activity?.tools;
  if (tools !== undefined) {
    const { count, title } = tools;
    const more = count === 1 ? [] : [`and ${String(count - 1)} more`];
    const ran = now - Date.parse(tools.startedAt);
    const time = ran >= TIME_DELAY ? [`· ${duration(ran)}`] : [];
    return {
      lead: count === 1 ? "Running:" : `Running ${String(count)} tools:`,
      title,
      tail: [...more, ...time].join(" "),
    };
  }

  const start = activity === undefined ? since : Date.parse(activity.lastAt);
  if (start !== undefined && now - start >= TIME_DELAY) {
    return { lead: `Working · ${duration(now - start)}`, title: "", tail: "" };
  }
  return { lead: activity?.reasoning === true ? "Thinking" : "", title: "", tail: "" };
}

/** Rounded down: whole seconds during the first minute, then whole minutes. */
export function duration(ms: number): string {
  const seconds = Math.floor(ms / 1_000);
  if (seconds < 60) {
    return `${String(seconds)}s`;
  }
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) {
    return `${String(minutes)}m`;
  }
  return `${String(Math.floor(minutes / 60))}h ${String(minutes % 60)}m`;
}
