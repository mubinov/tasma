import { useAuiState } from "@assistant-ui/react";
import type { PropsWithChildren, ReactNode } from "react";
import { chatActivityText, type ChatActivity } from "../lib/chat-activity";
import { hasRequests } from "../lib/chat-approval";
import { chatMessageActivity, chatStateText } from "../lib/chat-messages";
import { useNow } from "../lib/use-minute";

const WORKING_WORDS = chatStateText({ state: "working" });

/**
 * The working mark of a running agent message, which the kit gives as the
 * children, and what the agent does now. The kit placeholder of a reply has no
 * activity, and counts from the message before it.
 */
export function ChatWorkingLine({ children }: PropsWithChildren): ReactNode {
  const activity = useAuiState((s) => chatMessageActivity(s.message.metadata.custom));
  // The kit makes the `createdAt` of its placeholder again on each update.
  const since = useAuiState((s) => {
    const { parentId } = s.message;
    return s.thread.messages.find((message) => message.id === parentId)?.createdAt.getTime();
  });
  const waits = useAuiState((s) => hasRequests(s.thread.extras) && s.thread.extras.requests.items.length > 0);

  // While a request is open, the agent waits for the answer.
  if (activity === undefined && waits) {
    return null;
  }
  return <WorkingLine activity={activity} since={since}>{children}</WorkingLine>;
}

type WorkingLineProps = PropsWithChildren<{ activity: ChatActivity | undefined; since: number | undefined }>;

function WorkingLine({ activity, since, children }: WorkingLineProps): ReactNode {
  const { lead, title, tail } = chatActivityText(activity, since, useNow(1_000));

  return (
    <div className="flex items-baseline gap-2">
      {children}
      {lead === ""
        ? <span className="sr-only">{WORKING_WORDS}</span>
        : (
            <span className="flex min-w-0 flex-wrap items-baseline gap-x-1 text-sm text-subtle">
              <span>{lead}</span>
              {title !== "" && (
                <>
                  {" "}
                  {/* The words after the title wrap to the next line before the title gets narrower than its basis. */}
                  <span className="line-clamp-2 max-w-max grow basis-24 wrap-anywhere">{title}</span>
                </>
              )}
              {tail !== "" && (
                <>
                  {" "}
                  <span>{tail}</span>
                </>
              )}
            </span>
          )}
    </div>
  );
}
