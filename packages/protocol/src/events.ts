// The change feed of one daemon run: what changed, never the new content, so a
// client reads the data again after an event.

import type { ChatAgent, ChatStatus } from "./chat.js";

/**
 * One change the daemon found or made, also by a hand edit of the tree. An
 * event can repeat, and one write can bring more events than its own. A hand
 * rename of a project folder comes as `deleted` and `created`. A `task` event
 * comes only from a project the daemon holds. `project` with `changed` also
 * comes when `live` changes. A `schedule` event comes after each write of the
 * schedules of a project and after a hand edit of its `schedules.yml`. A
 * create, a rename or a delete of the project sends only the `project` event as
 * a rule, so a client reads the schedules again on that event too. A `chat`
 * event never carries the text, and a rename or a delete of its project or task
 * sends none. A `project-chat` event reports the same changes for a project
 * chat, and changes to its title. It carries no text. A rename or a delete of
 * its project sends none. An `agent-options` event comes at each write of the
 * stored options of the agent and of its saved defaults; a hand edit of either
 * file sends none. An `agent-commands` event comes at each write of the stored
 * command list of an agent in a project. A list equal to the stored one, a hand
 * edit of the file, and a rename or a delete of the project send none.
 */
export type FeedEvent
  = | { kind: "task"; tag: string; id: string; change: "created" | "changed" | "deleted" }
    | { kind: "project"; tag: string; change: "created" | "changed" | "deleted" }
    | { kind: "project"; tag: string; change: "renamed"; to: string }
    | { kind: "schedule"; tag: string }
    | ({ kind: "chat"; tag: string; task: string; chat: number; step: string } & ChatStatus)
    | ({ kind: "project-chat"; tag: string; chat: number } & ChatStatus)
    | { kind: "config" }
    | { kind: "workflow"; name: string; change: "created" | "changed" | "deleted" }
    | { kind: "agent-options"; agent: ChatAgent }
    | { kind: "agent-commands"; tag: string; agent: ChatAgent };

/**
 * The answer to a read of the feed.
 *
 * `cursor` names the last event the answer covers, and the next read passes it
 * back as `after`. It is opaque: a client compares it with nothing and builds
 * none. `reset` answers a cursor the feed cannot continue from — one of another
 * daemon run, one older than the events the feed keeps, or text that is no
 * cursor — and the client then reads all of its data again.
 */
export type EventsReply
  = | { cursor: string; events: FeedEvent[] }
    | { reset: true; cursor: string };
