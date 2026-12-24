// The continue of a chat that a usage limit stopped, after the limit resets,
// while the setting `continue_after_limit` of the user's file is on. The wall
// clock decides when a chat is due: on macOS a timer does not count the time
// while the Mac sleeps.

import { chatBusy, DAEMON_NAME, isActiveChat, printable } from "@tasma/protocol";
import type { AnyChatListItem, ChatStatus, Diagnostic, FeedEvent } from "@tasma/protocol";
import { causeOf } from "../http/failure.js";
import type { StatedChats } from "./list-routes.js";
import { CONTINUE_CLIENT } from "./registry.js";
import type { AnyLiveChat, ChatRegistry } from "./registry.js";
import type { ChatRunner } from "./runner.js";

export const CONTINUE_TEXT = "The usage limit has reset. Continue the work.";

const MINUTE_MS = 60 * 1000;

/** A reset time from text has no seconds, so a chat continues one minute after it. */
const GRACE_MS = MINUTE_MS;

/** How long after its reset time a chat still continues, when the daemon did not run at that time. */
const WINDOW_MS = 24 * 60 * MINUTE_MS;

export type LimitContinue = {
  /** Reads the chats one time and starts the checks. */
  start(): void;
  /** Takes the limit of a `chat` or `project-chat` event of the feed. */
  note(event: FeedEvent): void;
  /** Stops the checks. */
  close(): void;
};

function line(text: string): string {
  return `${DAEMON_NAME}: ${printable(text)}\n`;
}

function placeOf(item: AnyChatListItem): string {
  return "task" in item ? `${item.tag}\u0000${item.task}\u0000${item.chat}` : `${item.tag}\u0000${item.chat}`;
}

function nameOf(item: AnyChatListItem): string {
  return "task" in item ? `chat ${item.chat} of ${item.task}` : `chat ${item.chat} of project ${item.tag}`;
}

function resetOf(status: ChatStatus | undefined): string | undefined {
  return status !== undefined && "limit" in status ? status.limit?.resetsAt : undefined;
}

/** The reset time of the limit of an active chat. */
function activeResetOf(item: AnyChatListItem): string | undefined {
  return isActiveChat(item.status) ? resetOf(item.status) : undefined;
}

/** The first finding of a scan that left out a chat, or the state of a chat. */
function gapOf(scanned: StatedChats): Diagnostic | undefined {
  return [
    ...scanned.listings.flatMap((listing) => listing.diagnostics),
    ...scanned.stated.flatMap((one) => (one.unread === true ? one.diagnostics : [])),
  ][0];
}

export function createLimitContinue(options: {
  chats: Pick<ChatRegistry, "get" | "getProjectChat">;
  runner: Pick<ChatRunner, "message">;
  /** The chats of all projects with their state, as the chat list reads them. */
  scan: () => Promise<StatedChats>;
  /** Reads the setting. */
  enabled: () => Promise<boolean>;
  now?: () => number;
  tickMs?: number;
  stderr?: { write(text: string): unknown };
}): LimitContinue {
  const { chats, runner, scan, enabled, now = Date.now, tickMs = MINUTE_MS } = options;
  const stderr = options.stderr ?? process.stderr;
  /** The reset times that a check looks at. */
  const due = new Set<number>();
  /** The reset times added since the check that runs began; that check does not remove them. */
  let added = new Set<number>();
  /** The reset time that each chat, by its place, was continued for in this daemon run. */
  const continued = new Map<string, number>();
  let timer: ReturnType<typeof setInterval> | undefined;
  let checking = false;
  let closed = false;
  let settingFailed = false;
  let scanFailed = false;

  function add(resetsAt: string | undefined): void {
    if (resetsAt === undefined) return;
    const time = Date.parse(resetsAt);
    if (Number.isNaN(time)) return;
    due.add(time);
    added.add(time);
  }

  /** A call that fails after `close` fails because the daemon closes, so it gives no line. */
  function report(text: string): void {
    if (!closed) stderr.write(line(text));
  }

  async function isOn(): Promise<boolean> {
    try {
      const on = await enabled();
      settingFailed = false;
      return on;
    } catch (error) {
      if (!settingFailed) report(`continue_after_limit cannot be read, so no chat continues after its usage limit: ${causeOf(error)}`);
      settingFailed = true;
      return false;
    }
  }

  function reportScanFault(text: string): void {
    if (!scanFailed) report(text);
    scanFailed = true;
  }

  async function readChats(): Promise<StatedChats | undefined> {
    try {
      return await scan();
    } catch (error) {
      reportScanFault(`the chats to continue after a usage limit cannot be read: ${causeOf(error)}`);
      return undefined;
    }
  }

  function continuable(item: AnyChatListItem, resetsAt: string, at: number): boolean {
    const time = Date.parse(resetsAt);
    const continuedFor = continued.get(placeOf(item));
    return item.busy !== true
      && at - time >= GRACE_MS
      && at - time < WINDOW_MS
      && (continuedFor === undefined || continuedFor < time);
  }

  async function continueChat(item: AnyChatListItem, resetsAt: string): Promise<void> {
    const reportFailure = (error: unknown) =>
      report(`${nameOf(item)} does not continue after its usage limit: ${causeOf(error)}`);
    let live: AnyLiveChat;
    try {
      live = "task" in item ? await chats.get(item.tag, item.task, item.chat) : await chats.getProjectChat(item.tag, item.chat);
    } catch (error) {
      reportFailure(error);
      return;
    }
    if (closed || resetOf(live.fold.status) !== resetsAt || chatBusy(live.fold)) return;
    continued.set(placeOf(item), Date.parse(resetsAt));
    try {
      await runner.message(live, { text: CONTINUE_TEXT, client: CONTINUE_CLIENT });
    } catch (error) {
      reportFailure(error);
    }
  }

  async function checkAt(at: number): Promise<void> {
    for (const time of due) {
      if (at - time > WINDOW_MS + GRACE_MS) due.delete(time);
    }
    const taken = [...due].filter((time) => at - time >= GRACE_MS);
    if (taken.length === 0) return;
    if (!(await isOn()) || closed) return;
    const scanned = await readChats();
    if (scanned === undefined || closed) return;
    const fault = gapOf(scanned);
    if (fault === undefined) {
      scanFailed = false;
    } else {
      reportScanFault(
        `the chats to continue after a usage limit cannot all be read, so the next check reads them again: ${fault.path}: ${fault.message}`,
      );
    }
    const sends = scanned.stated.flatMap(({ found: item }) => {
      const resetsAt = activeResetOf(item);
      return resetsAt !== undefined && continuable(item, resetsAt, at) ? [continueChat(item, resetsAt)] : [];
    });
    await Promise.all(sends);
    if (fault !== undefined) return;
    for (const time of taken) {
      if (!added.has(time)) due.delete(time);
    }
  }

  async function check(): Promise<void> {
    if (checking || closed) return;
    checking = true;
    added = new Set();
    try {
      await checkAt(now());
    } finally {
      checking = false;
    }
  }

  async function startScan(): Promise<void> {
    const scanned = await readChats();
    if (closed) return;
    const at = now();
    for (const { found: item } of scanned?.stated ?? []) {
      const resetsAt = activeResetOf(item);
      if (resetsAt !== undefined && at - Date.parse(resetsAt) < WINDOW_MS) add(resetsAt);
    }
    await check();
  }

  return {
    start() {
      timer = setInterval(() => void check(), tickMs);
      timer.unref();
      void startScan();
    },
    note(event) {
      if ((event.kind === "chat" || event.kind === "project-chat") && "limit" in event) add(event.limit?.resetsAt);
    },
    close() {
      closed = true;
      clearInterval(timer);
    },
  };
}
